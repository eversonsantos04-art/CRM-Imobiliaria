-- Fase 3 do modulo financeiro: contratos de aluguel, cobrancas e repasses.
-- Execute uma vez, depois de 008_finance_schema.sql e 009_finance_sales.sql.
-- Todos os dados sao gravados atomicamente pelas funcoes abaixo; nao execute em producao
-- sem revisar este arquivo e validar primeiro num projeto de desenvolvimento.

begin;

alter table public.finance_leases
  add column if not exists property_status_before text
    check (property_status_before is null or property_status_before in ('disponivel', 'reservado'));
alter table public.finance_leases
  add column if not exists annual_adjustment_percent numeric(7,4) not null default 0
    check (annual_adjustment_percent between 0 and 100);

alter table public.finance_remittances drop constraint if exists finance_remittances_status_check;
alter table public.finance_remittances add constraint finance_remittances_status_check
  check (status in ('pendente', 'agendado', 'repassado', 'cancelado'));

create unique index if not exists finance_one_commission_per_lease_idx
  on public.finance_commissions(lease_id) where lease_id is not null;

create or replace view public.finance_commissions_overview with (security_barrier = true) as
select c.id, c.sale_id, c.lease_id, c.agent_id, c.agent_name_snapshot,
  c.basis_entry_id, c.base_amount, c.commission_amount, c.status,
  c.payable_entry_id, c.created_at, e.due_date as basis_due_date, pe.due_date as payable_due_date,
  coalesce(s.contract_date, l.start_date) as contract_date,
  coalesce(s.property_id, l.property_id) as property_id,
  coalesce(ps.internal_code, pl.internal_code) as internal_code,
  coalesce(ps.title, pl.title) as property_title,
  coalesce(cb.name, ct.name) as buyer_name
from public.finance_commissions c
join public.finance_entries e on e.id = c.basis_entry_id
left join public.finance_entries pe on pe.id = c.payable_entry_id
left join public.finance_sales s on s.id = c.sale_id
left join public.finance_leases l on l.id = c.lease_id
left join public.properties ps on ps.id = s.property_id
left join public.properties pl on pl.id = l.property_id
left join public.clients cb on cb.id = s.buyer_client_id
left join public.clients ct on ct.id = l.tenant_client_id
where (select public.can_manage_finance())
   or ((select public.is_active_user()) and c.agent_id = (select auth.uid()));
revoke all on public.finance_commissions_overview from public, anon;
grant select on public.finance_commissions_overview to authenticated;

create or replace function public.generate_finance_rent_charges(
  p_lease_id uuid,
  p_horizon_months integer default 12
)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_lease public.finance_leases%rowtype;
  v_settings public.finance_settings%rowtype;
  v_rule public.finance_commission_rules%rowtype;
  v_period_start date;
  v_period_end date;
  v_due_date date;
  v_month date;
  v_last_month date;
  v_days_in_month integer;
  v_days_charged integer;
  v_years integer;
  v_monthly_rent numeric(14,2);
  v_amount numeric(14,2);
  v_entry_id uuid;
  v_first_entry_id uuid;
  v_base numeric(14,2);
  v_commission numeric(14,2);
  v_created integer := 0;
begin
  if not (select public.can_manage_finance()) then
    raise exception 'Somente admin ou financeiro pode gerar cobrancas de aluguel.' using errcode = '42501';
  end if;
  if p_horizon_months is null or p_horizon_months < 1 or p_horizon_months > 24 then
    raise exception 'O horizonte de cobrancas deve ficar entre 1 e 24 meses.' using errcode = '22023';
  end if;
  select * into v_lease from public.finance_leases where id = p_lease_id for update;
  if not found or v_lease.status <> 'ativo' then
    raise exception 'Selecione um contrato de aluguel ativo.' using errcode = '22023';
  end if;
  v_month := date_trunc('month', v_lease.start_date)::date;
  v_last_month := (date_trunc('month', greatest(v_lease.start_date, current_date))
    + make_interval(months => p_horizon_months - 1))::date;
  if v_lease.end_date is not null then
    v_last_month := least(v_last_month, date_trunc('month', v_lease.end_date)::date);
  end if;
  if v_last_month < v_month then return 0; end if;
  if (extract(year from v_last_month) - extract(year from v_month)) * 12
       + extract(month from v_last_month) - extract(month from v_month) > 360 then
    raise exception 'O contrato excede o limite de 360 cobrancas mensais.' using errcode = '22023';
  end if;
  select * into v_settings from public.finance_settings where id = 1;

  for v_month in select generate_series(v_month, v_last_month, interval '1 month')::date loop
    v_period_start := greatest(v_month, v_lease.start_date);
    v_period_end := least((v_month + interval '1 month - 1 day')::date,
      coalesce(v_lease.end_date, (v_month + interval '1 month - 1 day')::date));
    if v_period_end < v_period_start then continue; end if;
    if exists (select 1 from public.finance_rent_charges c where c.lease_id = v_lease.id and c.period_start = v_period_start) then
      continue;
    end if;

    v_years := greatest(0, extract(year from age(v_period_start, v_lease.start_date))::integer);
    v_monthly_rent := round(v_lease.monthly_rent * power(1 + v_lease.annual_adjustment_percent / 100, v_years), 2);
    v_days_in_month := extract(day from (v_month + interval '1 month - 1 day'))::integer;
    v_days_charged := (v_period_end - v_period_start) + 1;
    v_amount := round(v_monthly_rent * v_days_charged / v_days_in_month, 2);
    v_due_date := make_date(extract(year from v_month)::integer, extract(month from v_month)::integer,
      least(v_lease.due_day, v_days_in_month));
    v_due_date := greatest(v_due_date, v_period_start);

    insert into public.finance_entries(direction, entry_type, description, amount, due_date,
      late_fee_percent_snapshot, monthly_interest_percent_snapshot, agent_id, property_id, client_id, created_by)
    values ('entrada', 'cobranca_aluguel', 'Aluguel ' || (select p.internal_code from public.properties p where p.id = v_lease.property_id)
        || ' · ' || to_char(v_month, 'YYYY-MM'), v_amount, v_due_date,
      coalesce(v_settings.default_late_fee_percent, 0), coalesce(v_settings.default_monthly_interest_percent, 0),
      v_lease.agent_id, v_lease.property_id, v_lease.tenant_client_id, (select auth.uid()))
    returning id into v_entry_id;
    insert into public.finance_rent_charges(lease_id, entry_id, period_start, period_end)
      values (v_lease.id, v_entry_id, v_period_start, v_period_end);
    v_created := v_created + 1;
    if v_first_entry_id is null then v_first_entry_id := v_entry_id; end if;
  end loop;

  if not exists (select 1 from public.finance_commissions c where c.lease_id = v_lease.id) then
    select * into v_rule from public.finance_commission_rules r
      where r.agent_id = v_lease.agent_id and r.business_type = 'aluguel' and r.active for share;
    if not found then
      raise exception 'Cadastre uma regra de comissao de aluguel para o corretor.' using errcode = '22023';
    end if;
    select c.entry_id, c.period_start into v_first_entry_id, v_period_start from public.finance_rent_charges c
      where c.lease_id = v_lease.id order by c.period_start limit 1;
    if v_first_entry_id is not null then
      v_years := greatest(0, extract(year from age(v_period_start, v_lease.start_date))::integer);
      v_monthly_rent := round(v_lease.monthly_rent * power(1 + v_lease.annual_adjustment_percent / 100, v_years), 2);
      v_base := case when v_rule.calculation_type = 'fixo' then v_monthly_rent
        when v_rule.percentage_base = 'aluguel_anual' then v_monthly_rent * 12 else v_monthly_rent end;
      v_commission := case when v_rule.calculation_type = 'fixo' then round(v_rule.calculation_value, 2)
        else round(v_base * v_rule.calculation_value / 100, 2) end;
      insert into public.finance_commissions(sale_id, lease_id, agent_id, basis_entry_id, commission_rule_id,
        calculation_type_snapshot, calculation_value_snapshot, base_amount, commission_amount, created_by)
      values (null, v_lease.id, v_lease.agent_id, v_first_entry_id, v_rule.id,
        v_rule.calculation_type, v_rule.calculation_value, v_base, v_commission, (select auth.uid()));
    end if;
  end if;
  return v_created;
end;
$$;
revoke all on function public.generate_finance_rent_charges(uuid, integer) from public, anon;
grant execute on function public.generate_finance_rent_charges(uuid, integer) to authenticated;

create or replace function public.create_finance_lease(
  p_property_id uuid,
  p_tenant_client_id uuid,
  p_owner_client_id uuid,
  p_agent_id uuid,
  p_start_date date,
  p_end_date date,
  p_monthly_rent numeric,
  p_due_day smallint,
  p_rent_admin_percent numeric default null,
  p_annual_adjustment boolean default true,
  p_adjustment_index text default 'IPCA',
  p_annual_adjustment_percent numeric default 0
)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_property public.properties%rowtype;
  v_lease_id uuid;
  v_admin_percent numeric(7,4);
begin
  if not (select public.can_manage_finance()) then
    raise exception 'Somente admin ou financeiro pode registrar contratos.' using errcode = '42501';
  end if;
  if p_start_date is null or p_monthly_rent is null or p_monthly_rent <= 0
     or p_monthly_rent <> round(p_monthly_rent, 2) or p_due_day not between 1 and 31
     or p_end_date is not null and p_end_date < p_start_date
     or p_tenant_client_id = p_owner_client_id then
    raise exception 'Confira partes, datas, valor do aluguel e vencimento.' using errcode = '22023';
  end if;
  v_admin_percent := coalesce(p_rent_admin_percent, (select s.default_rent_admin_percent from public.finance_settings s where s.id = 1));
  if v_admin_percent is null or v_admin_percent < 0 or v_admin_percent >= 100 then
    raise exception 'A taxa de administracao deve ser maior ou igual a zero e menor que 100%%.' using errcode = '22023';
  end if;
  if p_annual_adjustment and (nullif(trim(p_adjustment_index), '') is null
      or p_annual_adjustment_percent < 0 or p_annual_adjustment_percent > 100) then
    raise exception 'Informe o indice e o percentual anual de reajuste.' using errcode = '22023';
  end if;
  select * into v_property from public.properties where id = p_property_id for update;
  if not found or v_property.status not in ('disponivel', 'reservado') or v_property.purpose not in ('aluguel', 'ambos') then
    raise exception 'Selecione um imovel disponivel para aluguel.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.client_roles where client_id = p_tenant_client_id and role = 'locatario')
     or not exists (select 1 from public.client_roles where client_id = p_owner_client_id and role = 'proprietario')
     or exists (select 1 from public.clients where id in (p_tenant_client_id, p_owner_client_id) and anonymized_at is not null) then
    raise exception 'Selecione um locatario e um proprietario ativos.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.profiles where id = p_agent_id and role = 'corretor' and disabled_at is null) then
    raise exception 'Selecione um corretor ativo.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.finance_commission_rules where agent_id = p_agent_id and business_type = 'aluguel' and active) then
    raise exception 'Cadastre uma regra de comissao de aluguel nas configuracoes.' using errcode = '22023';
  end if;

  insert into public.finance_leases(property_id, tenant_client_id, owner_client_id, agent_id, start_date, end_date,
    monthly_rent, due_day, rent_admin_percent, annual_adjustment, adjustment_index, annual_adjustment_percent,
    status, created_by, property_status_before)
  values (p_property_id, p_tenant_client_id, p_owner_client_id, p_agent_id, p_start_date, p_end_date,
    p_monthly_rent, p_due_day, v_admin_percent, coalesce(p_annual_adjustment, false),
    case when coalesce(p_annual_adjustment, false) then trim(p_adjustment_index) else null end,
    case when coalesce(p_annual_adjustment, false) then coalesce(p_annual_adjustment_percent, 0) else 0 end,
    'ativo', (select auth.uid()), v_property.status)
  returning id into v_lease_id;
  update public.properties set status = 'alugado', updated_at = now() where id = p_property_id;
  perform public.generate_finance_rent_charges(v_lease_id, 12);
  return v_lease_id;
end;
$$;
revoke all on function public.create_finance_lease(uuid, uuid, uuid, uuid, date, date, numeric, smallint, numeric, boolean, text, numeric) from public, anon;
grant execute on function public.create_finance_lease(uuid, uuid, uuid, uuid, date, date, numeric, smallint, numeric, boolean, text, numeric) to authenticated;

create or replace function public.close_finance_lease(p_lease_id uuid, p_cancel boolean default false)
returns void
language plpgsql security definer set search_path = '' as $$
declare v_lease public.finance_leases%rowtype;
begin
  if not (select public.can_manage_finance()) then
    raise exception 'Somente admin ou financeiro pode encerrar contratos.' using errcode = '42501';
  end if;
  select * into v_lease from public.finance_leases where id = p_lease_id for update;
  if not found or v_lease.status <> 'ativo' then
    raise exception 'Este contrato nao esta ativo.' using errcode = '22023';
  end if;
  if p_cancel and exists (
    select 1 from public.finance_rent_charges c join public.finance_payments p on p.entry_id = c.entry_id
    where c.lease_id = p_lease_id and p.reversed_at is null
  ) then
    raise exception 'O contrato ja teve recebimentos. Encerre-o para preservar o historico.' using errcode = '22023';
  end if;
  update public.finance_leases set status = case when p_cancel then 'cancelado' else 'encerrado' end, updated_at = now()
    where id = p_lease_id;
  update public.finance_entries e set status = 'cancelada', updated_at = now()
    from public.finance_rent_charges c where c.lease_id = p_lease_id and c.entry_id = e.id and e.status = 'aberta';
  update public.finance_commissions set status = 'cancelada', updated_at = now()
    where lease_id = p_lease_id and status = 'prevista'
      and not exists (select 1 from public.finance_payments p where p.entry_id = finance_commissions.basis_entry_id and p.reversed_at is null);
  update public.properties p set status = v_lease.property_status_before, updated_at = now()
    where p.id = v_lease.property_id and p.status = 'alugado' and v_lease.property_status_before is not null;
end;
$$;
revoke all on function public.close_finance_lease(uuid, boolean) from public, anon;
grant execute on function public.close_finance_lease(uuid, boolean) to authenticated;

create or replace function public.schedule_finance_remittance(p_remittance_id uuid, p_due_date date)
returns void
language plpgsql security definer set search_path = '' as $$
declare v_remittance public.finance_remittances%rowtype;
begin
  if not (select public.can_manage_finance()) then raise exception 'Acesso negado.' using errcode = '42501'; end if;
  if p_due_date is null or p_due_date < current_date then raise exception 'Escolha uma data de repasse valida.' using errcode = '22023'; end if;
  select * into v_remittance from public.finance_remittances where id = p_remittance_id for update;
  if not found or v_remittance.status <> 'pendente' then raise exception 'Somente repasses pendentes podem ser agendados.' using errcode = '22023'; end if;
  update public.finance_entries set due_date = p_due_date, updated_at = now()
    where id = v_remittance.entry_id and status = 'aberta';
  if not found then raise exception 'O lancamento do repasse nao esta aberto.' using errcode = '22023'; end if;
  update public.finance_remittances set status = 'agendado', updated_at = now() where id = p_remittance_id;
end;
$$;
revoke all on function public.schedule_finance_remittance(uuid, date) from public, anon;
grant execute on function public.schedule_finance_remittance(uuid, date) to authenticated;

create or replace function public.add_finance_remittance_deduction(
  p_remittance_id uuid, p_description text, p_amount numeric, p_proof_path text default null
)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_remittance public.finance_remittances%rowtype; v_total_deductions numeric(14,2); v_net numeric(14,2); v_id uuid;
begin
  if not (select public.can_manage_finance()) then raise exception 'Acesso negado.' using errcode = '42501'; end if;
  if nullif(trim(p_description), '') is null or length(p_description) > 240 or p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'Informe a descricao e um valor de desconto valido.' using errcode = '22023';
  end if;
  select * into v_remittance from public.finance_remittances where id = p_remittance_id for update;
  if not found or v_remittance.status not in ('pendente', 'agendado') then
    raise exception 'Nao e possivel alterar descontos de um repasse ja realizado ou cancelado.' using errcode = '22023';
  end if;
  insert into public.finance_remittance_deductions(remittance_id, description, amount, proof_path, created_by)
  values (p_remittance_id, trim(p_description), p_amount, p_proof_path, (select auth.uid())) returning id into v_id;
  select coalesce(sum(amount), 0) into v_total_deductions from public.finance_remittance_deductions where remittance_id = p_remittance_id;
  v_net := v_remittance.gross_amount - v_remittance.administration_fee - v_total_deductions;
  if v_net <= 0 then raise exception 'Os descontos precisam ser menores que o valor liquido do aluguel.' using errcode = '22023'; end if;
  update public.finance_remittances set deductions_amount = v_total_deductions, net_amount = v_net, updated_at = now()
    where id = p_remittance_id;
  update public.finance_entries set amount = v_net, updated_at = now() where id = v_remittance.entry_id and status = 'aberta';
  if not found then raise exception 'O lancamento do repasse nao esta aberto.' using errcode = '22023'; end if;
  return v_id;
end;
$$;
revoke all on function public.add_finance_remittance_deduction(uuid, text, numeric, text) from public, anon;
grant execute on function public.add_finance_remittance_deduction(uuid, text, numeric, text) to authenticated;

create or replace function public.guard_finance_source_payment_reversal()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.reversed_at is null and new.reversed_at is not null then
    if exists (select 1 from public.finance_commissions c where c.basis_entry_id = old.entry_id and c.status = 'paga') then
      raise exception 'Estorne primeiro a comissao antes de reverter o recebimento.' using errcode = '22023';
    end if;
    if exists (select 1 from public.finance_rent_charges rc join public.finance_remittances r on r.lease_id = rc.lease_id and r.period_start = rc.period_start
      where rc.entry_id = old.entry_id and r.status = 'repassado') then
      raise exception 'Estorne primeiro o repasse ao proprietario antes de reverter o aluguel.' using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.sync_finance_commission_payment()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_entry public.finance_entries%rowtype;
  v_commission public.finance_commissions%rowtype;
  v_payable_entry_id uuid;
  v_paid_date date;
  v_label text;
begin
  if tg_op = 'INSERT' and new.reversed_at is null then
    select * into v_entry from public.finance_entries where id = new.entry_id;
    if v_entry.entry_type = 'comissao' then
      update public.finance_commissions set status = 'paga' where payable_entry_id = v_entry.id and status = 'a_pagar';
    else
      for v_commission in select * from public.finance_commissions where basis_entry_id = v_entry.id and status = 'prevista' for update loop
        if v_commission.commission_amount > 0 then
          v_paid_date := (new.paid_at at time zone 'America/Sao_Paulo')::date;
          v_label := case when v_commission.sale_id is not null then 'Comissao da venda ' else 'Comissao da locacao ' end;
          insert into public.finance_entries(direction, entry_type, description, amount, due_date, agent_id, property_id, client_id, created_by)
          values ('saida', 'comissao', v_label || coalesce((select p.internal_code from public.properties p where p.id = v_entry.property_id), ''),
            v_commission.commission_amount, v_paid_date, v_commission.agent_id, v_entry.property_id, v_entry.client_id, new.created_by)
          returning id into v_payable_entry_id;
          update public.finance_commissions set status = 'a_pagar', payable_entry_id = v_payable_entry_id where id = v_commission.id;
        end if;
      end loop;
    end if;
  elsif tg_op = 'UPDATE' and old.reversed_at is null and new.reversed_at is not null then
    select * into v_entry from public.finance_entries where id = new.entry_id;
    if v_entry.entry_type = 'comissao' then
      update public.finance_commissions set status = 'a_pagar' where payable_entry_id = v_entry.id and status = 'paga';
    else
      for v_commission in select * from public.finance_commissions where basis_entry_id = v_entry.id and status = 'a_pagar' for update loop
        if v_commission.payable_entry_id is not null then
          update public.finance_entries set status = 'cancelada', updated_at = now() where id = v_commission.payable_entry_id and status = 'aberta';
        end if;
        update public.finance_commissions set status = 'prevista', payable_entry_id = null where id = v_commission.id;
      end loop;
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.sync_finance_rent_remittance_payment()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_entry public.finance_entries%rowtype;
  v_charge public.finance_rent_charges%rowtype;
  v_lease public.finance_leases%rowtype;
  v_remittance public.finance_remittances%rowtype;
  v_remittance_entry uuid;
  v_fee numeric(14,2);
  v_deductions numeric(14,2);
  v_net numeric(14,2);
  v_period_start date;
  v_period_end date;
begin
  select * into v_entry from public.finance_entries where id = new.entry_id;
  if tg_op = 'INSERT' and new.reversed_at is null then
    if v_entry.entry_type = 'cobranca_aluguel' then
      select * into v_charge from public.finance_rent_charges where entry_id = v_entry.id;
      if not found then return new; end if;
      select * into v_lease from public.finance_leases where id = v_charge.lease_id;
      v_fee := round(new.principal_amount * v_lease.rent_admin_percent / 100, 2);
      select coalesce(sum(d.amount), 0) into v_deductions from public.finance_remittance_deductions d
        join public.finance_remittances r on r.id = d.remittance_id where r.lease_id = v_lease.id and r.period_start = v_charge.period_start;
      v_net := new.total_amount - v_fee - v_deductions;
      if v_net <= 0 then raise exception 'O valor liquido do repasse precisa ser maior que zero.' using errcode = '22023'; end if;
      select * into v_remittance from public.finance_remittances where lease_id = v_lease.id and period_start = v_charge.period_start for update;
      if found then
        v_remittance_entry := v_remittance.entry_id;
        update public.finance_entries set amount = v_net, due_date = (new.paid_at at time zone 'America/Sao_Paulo')::date + 5,
          status = 'aberta', paid_at = null, updated_at = now() where id = v_remittance_entry and status in ('aberta', 'cancelada');
        update public.finance_remittances set gross_amount = new.total_amount, administration_fee = v_fee,
          deductions_amount = v_deductions, net_amount = v_net, status = 'pendente', transferred_at = null, updated_at = now()
          where id = v_remittance.id;
      else
        insert into public.finance_entries(direction, entry_type, description, amount, due_date, agent_id, property_id, client_id, created_by)
        values ('saida', 'repasse_proprietario', 'Repasse de aluguel ' || (select p.internal_code from public.properties p where p.id = v_lease.property_id),
          v_net, (new.paid_at at time zone 'America/Sao_Paulo')::date + 5, v_lease.agent_id, v_lease.property_id, v_lease.owner_client_id, new.created_by)
        returning id into v_remittance_entry;
        insert into public.finance_remittances(lease_id, entry_id, period_start, period_end, gross_amount,
          administration_fee, deductions_amount, net_amount, status, created_by)
        values (v_lease.id, v_remittance_entry, v_charge.period_start, v_charge.period_end,
          new.total_amount, v_fee, v_deductions, v_net, 'pendente', new.created_by);
      end if;
      perform public.generate_finance_rent_charges(v_lease.id, 12);
    elsif v_entry.entry_type = 'repasse_proprietario' then
      update public.finance_remittances set status = 'repassado', transferred_at = new.paid_at, updated_at = now()
        where entry_id = v_entry.id and status in ('pendente', 'agendado');
    end if;
  elsif tg_op = 'UPDATE' and old.reversed_at is null and new.reversed_at is not null then
    if v_entry.entry_type = 'cobranca_aluguel' then
      select * into v_charge from public.finance_rent_charges where entry_id = v_entry.id;
      if found then
        update public.finance_entries e set status = 'cancelada', updated_at = now()
          from public.finance_remittances r where r.lease_id = v_charge.lease_id and r.period_start = v_charge.period_start
          and r.entry_id = e.id and r.status in ('pendente', 'agendado') and e.status = 'aberta';
        update public.finance_remittances set status = 'cancelado', transferred_at = null, updated_at = now()
          where lease_id = v_charge.lease_id and period_start = v_charge.period_start and status in ('pendente', 'agendado');
      end if;
    elsif v_entry.entry_type = 'repasse_proprietario' then
      update public.finance_remittances set status = 'pendente', transferred_at = null, updated_at = now()
        where entry_id = v_entry.id and status = 'repassado';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists finance_payments_rent_remittance_sync on public.finance_payments;
create trigger finance_payments_rent_remittance_sync after insert or update of reversed_at on public.finance_payments
for each row execute function public.sync_finance_rent_remittance_payment();

create or replace view public.finance_leases_overview with (security_barrier = true) as
select l.id, l.property_id, p.internal_code, p.title as property_title, l.tenant_client_id,
  t.name as tenant_name, l.owner_client_id, o.name as owner_name, l.agent_id, l.agent_name_snapshot,
  l.start_date, l.end_date, l.monthly_rent, l.due_day, l.rent_admin_percent, l.annual_adjustment,
  l.adjustment_index, l.annual_adjustment_percent, l.status, l.created_at,
  coalesce(max(c.period_end), l.start_date - 1) as generated_through,
  count(c.id)::integer as charge_count
from public.finance_leases l
join public.properties p on p.id = l.property_id
join public.clients t on t.id = l.tenant_client_id
join public.clients o on o.id = l.owner_client_id
left join public.finance_rent_charges c on c.lease_id = l.id
where (select public.can_manage_finance()) or ((select public.is_active_user()) and l.agent_id = (select auth.uid()))
group by l.id, p.internal_code, p.title, t.name, o.name;
revoke all on public.finance_leases_overview from public, anon;
grant select on public.finance_leases_overview to authenticated;

create or replace view public.finance_rent_charges_overview with (security_barrier = true) as
select c.id, c.lease_id, c.entry_id, c.period_start, c.period_end, e.amount, e.due_date, e.status,
  e.display_status, e.paid_at, e.property_id, p.internal_code, p.title as property_title,
  l.agent_id, l.agent_name_snapshot, l.tenant_client_id, t.name as tenant_name,
  r.id as remittance_id, r.status as remittance_status, r.net_amount as remittance_net
from public.finance_rent_charges c
join public.finance_leases l on l.id = c.lease_id
join public.finance_entries_with_status e on e.id = c.entry_id
join public.properties p on p.id = l.property_id
join public.clients t on t.id = l.tenant_client_id
left join public.finance_remittances r on r.lease_id = c.lease_id and r.period_start = c.period_start
where (select public.can_manage_finance()) or ((select public.is_active_user()) and l.agent_id = (select auth.uid()));
revoke all on public.finance_rent_charges_overview from public, anon;
grant select on public.finance_rent_charges_overview to authenticated;

create or replace view public.finance_remittances_overview with (security_barrier = true) as
select r.id, r.lease_id, r.entry_id, r.period_start, r.period_end, r.gross_amount,
  r.administration_fee, r.deductions_amount, r.net_amount, r.status, r.proof_path, r.transferred_at,
  e.due_date, e.status as entry_status, p.internal_code, p.title as property_title,
  o.name as owner_name, t.name as tenant_name,
  coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'description', d.description, 'amount', d.amount, 'proof_path', d.proof_path)
    order by d.created_at) from public.finance_remittance_deductions d where d.remittance_id = r.id), '[]'::jsonb) as deductions
from public.finance_remittances r
join public.finance_leases l on l.id = r.lease_id
join public.finance_entries e on e.id = r.entry_id
join public.properties p on p.id = l.property_id
join public.clients o on o.id = l.owner_client_id
join public.clients t on t.id = l.tenant_client_id
where (select public.can_manage_finance());
revoke all on public.finance_remittances_overview from public, anon;
grant select on public.finance_remittances_overview to authenticated;

commit;
