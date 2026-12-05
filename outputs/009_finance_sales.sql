-- Fase 2 do modulo financeiro: vendas, parcelas, comissoes e baixas integrais.
-- Execute uma vez, depois de 008_finance_schema.sql.
begin;

alter table public.finance_sales add column property_status_before text
  check (property_status_before is null or property_status_before in ('disponivel', 'reservado'));
create unique index finance_one_contracted_sale_per_property_idx on public.finance_sales(property_id)
  where status in ('contratada', 'concluida');

create or replace view public.finance_entries_with_status with (security_invoker = true) as
select e.*,
  case
    when e.status = 'paga' then 'paga'
    when e.status = 'cancelada' then 'cancelada'
    when e.due_date < (now() at time zone 'America/Sao_Paulo')::date then 'atrasada'
    else 'a_vencer'
  end as display_status
from public.finance_entries e;

create view public.finance_sales_overview with (security_barrier = true) as
select s.id, s.property_id, s.buyer_client_id, s.agent_id, s.agent_name_snapshot,
  s.total_amount, s.contract_date, s.status, s.notes, s.created_at,
  p.internal_code, p.title as property_title, c.name as buyer_name,
  coalesce(jsonb_agg(jsonb_build_object(
    'entry_id', e.id,
    'installment_type', si.installment_type,
    'installment_number', si.installment_number,
    'amount', e.amount,
    'due_date', e.due_date,
    'status', e.status,
    'display_status', case when e.status = 'paga' then 'paga' when e.status = 'cancelada' then 'cancelada' when e.due_date < (now() at time zone 'America/Sao_Paulo')::date then 'atrasada' else 'a_vencer' end,
    'paid_at', e.paid_at
  ) order by si.installment_number) filter (where si.id is not null), '[]'::jsonb) as installments
from public.finance_sales s
join public.properties p on p.id = s.property_id
join public.clients c on c.id = s.buyer_client_id
left join public.finance_sale_installments si on si.sale_id = s.id
left join public.finance_entries e on e.id = si.entry_id
where (select public.can_manage_finance())
   or ((select public.is_active_user()) and s.agent_id = (select auth.uid()))
group by s.id, p.internal_code, p.title, c.name;
revoke all on public.finance_sales_overview from public, anon;
grant select on public.finance_sales_overview to authenticated;

create view public.finance_commissions_overview with (security_barrier = true) as
select c.id, c.sale_id, c.lease_id, c.agent_id, c.agent_name_snapshot,
  c.basis_entry_id, c.base_amount, c.commission_amount, c.status,
  c.payable_entry_id, c.created_at, e.due_date as basis_due_date, pe.due_date as payable_due_date,
  s.contract_date, s.property_id, p.internal_code, p.title as property_title,
  cl.name as buyer_name
from public.finance_commissions c
join public.finance_entries e on e.id = c.basis_entry_id
left join public.finance_entries pe on pe.id = c.payable_entry_id
left join public.finance_sales s on s.id = c.sale_id
left join public.properties p on p.id = s.property_id
left join public.clients cl on cl.id = s.buyer_client_id
where (select public.can_manage_finance())
   or ((select public.is_active_user()) and c.agent_id = (select auth.uid()));
revoke all on public.finance_commissions_overview from public, anon;
grant select on public.finance_commissions_overview to authenticated;

create or replace function public.create_finance_sale_with_installments(
  p_property_id uuid,
  p_buyer_client_id uuid,
  p_agent_id uuid,
  p_total_amount numeric,
  p_contract_date date,
  p_signal_amount numeric,
  p_signal_due_date date,
  p_installments jsonb,
  p_notes text default null
)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_sale_id uuid;
  v_settings public.finance_settings%rowtype;
  v_property public.properties%rowtype;
  v_rule public.finance_commission_rules%rowtype;
  v_entry_id uuid;
  v_total_commission numeric(14,2);
  v_allocated numeric(14,2) := 0;
  v_installment_count integer;
  v_installment_number integer := 1;
  v_index integer := 0;
  v_remaining numeric(14,2);
  v_schedule_total numeric(14,2) := 0;
  v_item jsonb;
  v_amount numeric(14,2);
  v_due_date date;
  v_commission_share numeric(14,2);
  v_row record;
begin
  if not (select public.can_manage_finance()) then
    raise exception 'Somente admin ou financeiro pode registrar vendas.' using errcode = '42501';
  end if;
  if p_total_amount is null or p_total_amount <= 0 or p_total_amount <> round(p_total_amount, 2)
     or p_signal_amount is null or p_signal_amount < 0 or p_signal_amount <> round(p_signal_amount, 2)
     or p_signal_amount > p_total_amount or p_contract_date is null then
    raise exception 'Confira o valor total, o sinal e a data do contrato.' using errcode = '22023';
  end if;
  if p_notes is not null and length(p_notes) > 2000 then
    raise exception 'As observações devem ter no máximo 2.000 caracteres.' using errcode = '22023';
  end if;
  if p_installments is not null and jsonb_typeof(p_installments) <> 'array' then
    raise exception 'A lista de parcelas está em formato inválido.' using errcode = '22023';
  end if;
  v_installment_count := jsonb_array_length(coalesce(p_installments, '[]'::jsonb));
  if v_installment_count > 360 then
    raise exception 'O contrato pode ter no máximo 360 parcelas.' using errcode = '22023';
  end if;
  if p_signal_amount > 0 and (p_signal_due_date is null or p_signal_due_date < p_contract_date) then
    raise exception 'Informe vencimento do sinal igual ou posterior à data do contrato.' using errcode = '22023';
  end if;

  v_remaining := p_total_amount - p_signal_amount;
  if v_remaining = 0 and v_installment_count <> 0 then
    raise exception 'Não informe parcelas quando o sinal cobre o valor total.' using errcode = '22023';
  elsif v_remaining > 0 and v_installment_count = 0 then
    raise exception 'Informe ao menos uma parcela para o valor restante.' using errcode = '22023';
  end if;
  for v_item in select value from jsonb_array_elements(coalesce(p_installments, '[]'::jsonb)) loop
    begin
      v_amount := (v_item->>'amount')::numeric;
      v_due_date := (v_item->>'due_date')::date;
    exception when others then
      raise exception 'Confira o valor e o vencimento de cada parcela.' using errcode = '22023';
    end;
    if v_amount is null or v_amount <= 0 or v_amount <> round(v_amount, 2)
       or v_due_date is null or v_due_date < p_contract_date then
      raise exception 'As parcelas devem ter valor positivo em centavos e vencimento após o contrato.' using errcode = '22023';
    end if;
    v_schedule_total := v_schedule_total + v_amount;
  end loop;
  if round(v_schedule_total, 2) <> v_remaining then
    raise exception 'A soma do sinal e das parcelas deve ser igual ao valor da venda.' using errcode = '22023';
  end if;

  select * into v_property from public.properties where id = p_property_id for update;
  if not found or v_property.status not in ('disponivel', 'reservado') or v_property.purpose not in ('venda', 'ambos') then
    raise exception 'Selecione um imóvel ativo para venda.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.client_roles r where r.client_id = p_buyer_client_id and r.role = 'comprador')
     or exists (select 1 from public.clients c where c.id = p_buyer_client_id and c.anonymized_at is not null) then
    raise exception 'Selecione um cliente ativo cadastrado como comprador.' using errcode = '22023';
  end if;
  select * into v_rule from public.finance_commission_rules r
  where r.agent_id = p_agent_id and r.business_type = 'venda' and r.active for share;
  if not found then
    raise exception 'Cadastre uma regra de comissão de venda para o corretor antes de registrar a venda.' using errcode = '22023';
  end if;
  if v_rule.calculation_type = 'percentual' and v_rule.percentage_base <> 'valor_venda' then
    raise exception 'A regra percentual de venda deve usar o valor total da venda como base.' using errcode = '22023';
  end if;
  select * into v_settings from public.finance_settings where id = 1;

  insert into public.finance_sales(property_id, buyer_client_id, agent_id, total_amount, contract_date, notes, created_by, property_status_before)
  values (p_property_id, p_buyer_client_id, p_agent_id, p_total_amount, p_contract_date, nullif(trim(p_notes), ''), (select auth.uid()), v_property.status)
  returning id into v_sale_id;
  update public.properties set status = 'vendido', updated_at = now() where id = p_property_id;

  if p_signal_amount > 0 then
    insert into public.finance_entries(direction, entry_type, description, amount, due_date,
      late_fee_percent_snapshot, monthly_interest_percent_snapshot, agent_id, property_id, client_id, created_by)
    values ('entrada', 'sinal_venda', 'Sinal da venda ' || v_property.internal_code, p_signal_amount, p_signal_due_date,
      coalesce(v_settings.default_late_fee_percent, 0), coalesce(v_settings.default_monthly_interest_percent, 0),
      p_agent_id, p_property_id, p_buyer_client_id, (select auth.uid()))
    returning id into v_entry_id;
    insert into public.finance_sale_installments(sale_id, entry_id, installment_type, installment_number)
    values (v_sale_id, v_entry_id, 'sinal', v_installment_number);
    v_installment_number := v_installment_number + 1;
  end if;

  for v_item in select value from jsonb_array_elements(coalesce(p_installments, '[]'::jsonb)) loop
    v_amount := (v_item->>'amount')::numeric;
    v_due_date := (v_item->>'due_date')::date;
    insert into public.finance_entries(direction, entry_type, description, amount, due_date,
      late_fee_percent_snapshot, monthly_interest_percent_snapshot, agent_id, property_id, client_id, created_by)
    values ('entrada', 'parcela_venda', 'Parcela ' || (v_installment_number - case when p_signal_amount > 0 then 1 else 0 end) || ' da venda ' || v_property.internal_code,
      v_amount, v_due_date, coalesce(v_settings.default_late_fee_percent, 0), coalesce(v_settings.default_monthly_interest_percent, 0),
      p_agent_id, p_property_id, p_buyer_client_id, (select auth.uid()))
    returning id into v_entry_id;
    insert into public.finance_sale_installments(sale_id, entry_id, installment_type, installment_number)
    values (v_sale_id, v_entry_id, 'parcela', v_installment_number);
    v_installment_number := v_installment_number + 1;
  end loop;

  if v_rule.calculation_type = 'percentual' then
    v_total_commission := round(p_total_amount * v_rule.calculation_value / 100, 2);
  else
    v_total_commission := round(v_rule.calculation_value, 2);
  end if;
  select count(*) into v_installment_count from public.finance_sale_installments where sale_id = v_sale_id;
  for v_row in
    select e.id, e.amount from public.finance_sale_installments si
    join public.finance_entries e on e.id = si.entry_id
    where si.sale_id = v_sale_id order by si.installment_number
  loop
    v_index := v_index + 1;
    if v_index = v_installment_count then
      v_commission_share := v_total_commission - v_allocated;
    else
      v_commission_share := round(v_total_commission * v_row.amount / p_total_amount, 2);
      v_allocated := v_allocated + v_commission_share;
    end if;
    if v_commission_share > 0 then
      insert into public.finance_commissions(sale_id, agent_id, basis_entry_id, commission_rule_id,
        calculation_type_snapshot, calculation_value_snapshot, base_amount, commission_amount, created_by)
      values (v_sale_id, p_agent_id, v_row.id, v_rule.id, v_rule.calculation_type,
        v_rule.calculation_value, v_row.amount, v_commission_share, (select auth.uid()));
    end if;
  end loop;
  return v_sale_id;
end;
$$;
revoke all on function public.create_finance_sale_with_installments(uuid,uuid,uuid,numeric,date,numeric,date,jsonb,text) from public, anon;
grant execute on function public.create_finance_sale_with_installments(uuid,uuid,uuid,numeric,date,numeric,date,jsonb,text) to authenticated;

create or replace function public.record_finance_full_payment(
  p_entry_id uuid,
  p_paid_at timestamptz default now(),
  p_payment_method text default null
)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_entry public.finance_entries%rowtype;
  v_days_late integer;
  v_late_fee numeric(14,2) := 0;
  v_interest numeric(14,2) := 0;
  v_payment_id uuid;
begin
  if not (select public.can_manage_finance()) then
    raise exception 'Somente admin ou financeiro pode registrar pagamentos.' using errcode = '42501';
  end if;
  if p_paid_at is null or p_paid_at > now() + interval '5 minutes'
     or p_payment_method is not null and length(p_payment_method) > 80 then
    raise exception 'Confira a data e a forma do pagamento.' using errcode = '22023';
  end if;
  select * into v_entry from public.finance_entries where id = p_entry_id for update;
  if not found or v_entry.status <> 'aberta' then
    raise exception 'Este lançamento não está aberto para pagamento.' using errcode = '22023';
  end if;
  v_days_late := greatest(0, ((p_paid_at at time zone 'America/Sao_Paulo')::date - v_entry.due_date));
  if v_days_late > 0 then
    v_late_fee := round(v_entry.amount * v_entry.late_fee_percent_snapshot / 100, 2);
    v_interest := round(v_entry.amount * v_entry.monthly_interest_percent_snapshot * v_days_late / 3000, 2);
  end if;
  insert into public.finance_payments(entry_id, principal_amount, late_fee_amount, interest_amount,
    paid_at, payment_method, created_by)
  values (v_entry.id, v_entry.amount, v_late_fee, v_interest, p_paid_at, nullif(trim(p_payment_method), ''), (select auth.uid()))
  returning id into v_payment_id;
  return v_payment_id;
end;
$$;
revoke all on function public.record_finance_full_payment(uuid,timestamptz,text) from public, anon;
grant execute on function public.record_finance_full_payment(uuid,timestamptz,text) to authenticated;

create or replace function public.guard_finance_source_payment_reversal()
returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.reversed_at is null and new.reversed_at is not null and exists (
    select 1 from public.finance_commissions c
    where c.basis_entry_id = old.entry_id and c.status = 'paga'
  ) then
    raise exception 'Estorne primeiro o pagamento da comissão antes de reverter o recebimento da venda.' using errcode = '22023';
  end if;
  return new;
end;
$$;
create trigger finance_payments_commission_reversal_guard before update of reversed_at on public.finance_payments
for each row execute function public.guard_finance_source_payment_reversal();

create or replace function public.sync_finance_commission_payment()
returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_entry public.finance_entries%rowtype;
  v_commission public.finance_commissions%rowtype;
  v_payable_entry_id uuid;
  v_paid_date date;
begin
  if tg_op = 'INSERT' and new.reversed_at is null then
    select * into v_entry from public.finance_entries where id = new.entry_id;
    if v_entry.entry_type = 'comissao' then
      update public.finance_commissions set status = 'paga'
      where payable_entry_id = v_entry.id and status = 'a_pagar';
    else
      for v_commission in select * from public.finance_commissions where basis_entry_id = v_entry.id and status = 'prevista' for update loop
        if v_commission.commission_amount > 0 then
          v_paid_date := (new.paid_at at time zone 'America/Sao_Paulo')::date;
          insert into public.finance_entries(direction, entry_type, description, amount, due_date,
            agent_id, property_id, client_id, created_by)
          values ('saida', 'comissao', 'Comissão da venda ' || coalesce((select p.internal_code from public.properties p where p.id = v_entry.property_id), ''),
            v_commission.commission_amount, v_paid_date, v_commission.agent_id, v_entry.property_id, v_entry.client_id, new.created_by)
          returning id into v_payable_entry_id;
          update public.finance_commissions set status = 'a_pagar', payable_entry_id = v_payable_entry_id
          where id = v_commission.id;
        end if;
      end loop;
    end if;
  elsif tg_op = 'UPDATE' and old.reversed_at is null and new.reversed_at is not null then
    select * into v_entry from public.finance_entries where id = new.entry_id;
    if v_entry.entry_type = 'comissao' then
      update public.finance_commissions set status = 'a_pagar'
      where payable_entry_id = v_entry.id and status = 'paga';
    else
      for v_commission in select * from public.finance_commissions where basis_entry_id = v_entry.id and status = 'a_pagar' for update loop
        if v_commission.payable_entry_id is not null then
          update public.finance_entries set status = 'cancelada', updated_at = now()
          where id = v_commission.payable_entry_id and status = 'aberta';
        end if;
        update public.finance_commissions set status = 'prevista', payable_entry_id = null
        where id = v_commission.id;
      end loop;
    end if;
  end if;
  return new;
end;
$$;
create trigger finance_payments_commission_sync after insert or update of reversed_at on public.finance_payments
for each row execute function public.sync_finance_commission_payment();

create or replace function public.cancel_finance_sale(p_sale_id uuid)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not (select public.can_manage_finance()) then
    raise exception 'Somente admin ou financeiro pode cancelar vendas.' using errcode = '42501';
  end if;
  perform 1 from public.finance_sales where id = p_sale_id and status = 'contratada';
  if not found then raise exception 'Venda não encontrada ou já encerrada.' using errcode = '22023'; end if;
  -- Lock the receivable rows before the sale row; payment flow locks entries first too.
  perform 1 from public.finance_sale_installments si
  join public.finance_entries e on e.id = si.entry_id
  where si.sale_id = p_sale_id for update of e;
  perform 1 from public.finance_sales where id = p_sale_id and status = 'contratada' for update;
  if not found then raise exception 'A venda foi atualizada durante o cancelamento.' using errcode = '22023'; end if;
  if exists (
    select 1 from public.finance_sale_installments si join public.finance_entries e on e.id = si.entry_id
    where si.sale_id = p_sale_id and e.status = 'paga'
  ) then
    raise exception 'Reverta os recebimentos e as comissões pagas antes de cancelar a venda.' using errcode = '22023';
  end if;
  update public.finance_sales set status = 'cancelada', updated_at = now() where id = p_sale_id;
  update public.properties p set status = s.property_status_before, updated_at = now()
  from public.finance_sales s where s.id = p_sale_id and p.id = s.property_id
    and p.status = 'vendido' and s.property_status_before is not null;
  update public.finance_entries e set status = 'cancelada', updated_at = now()
  from public.finance_sale_installments si where si.sale_id = p_sale_id and si.entry_id = e.id and e.status = 'aberta';
  update public.finance_commissions set status = 'cancelada', updated_at = now()
  where sale_id = p_sale_id and status = 'prevista';
end;
$$;
revoke all on function public.cancel_finance_sale(uuid) from public, anon;
grant execute on function public.cancel_finance_sale(uuid) to authenticated;

create or replace function public.sync_finance_sale_completion()
returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_sale_id uuid;
begin
  if tg_op = 'INSERT' and new.reversed_at is null then
    select si.sale_id into v_sale_id
    from public.finance_sale_installments si where si.entry_id = new.entry_id;
    if v_sale_id is not null and not exists (
      select 1 from public.finance_sale_installments si
      join public.finance_entries e on e.id = si.entry_id
      where si.sale_id = v_sale_id and e.status <> 'paga'
    ) then
      update public.finance_sales set status = 'concluida', updated_at = now()
      where id = v_sale_id and status = 'contratada';
    end if;
  elsif tg_op = 'UPDATE' and old.reversed_at is null and new.reversed_at is not null then
    select si.sale_id into v_sale_id
    from public.finance_sale_installments si where si.entry_id = new.entry_id;
    if v_sale_id is not null then
      update public.finance_sales set status = 'contratada', updated_at = now()
      where id = v_sale_id and status = 'concluida';
    end if;
  end if;
  return new;
end;
$$;
create trigger finance_payments_z_sale_completion after insert or update of reversed_at on public.finance_payments
for each row execute function public.sync_finance_sale_completion();

commit;
