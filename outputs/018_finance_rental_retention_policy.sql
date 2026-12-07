-- Retencao da imobiliaria no primeiro aluguel e taxa dos meses seguintes.
-- Contratos novos recebem os percentuais vigentes como snapshot; historico nao e reescrito.
-- Comissao de corretor continua opcional e manual por corretor afiliado.

begin;

alter table public.finance_settings
  add column if not exists default_first_rent_admin_percent numeric(7,4) not null default 100
    check (default_first_rent_admin_percent between 0 and 100);

create table public.finance_agent_rental_settings (
  agent_id uuid primary key references public.profiles(id) on delete cascade,
  first_rent_admin_percent numeric(7,4)
    check (first_rent_admin_percent is null or first_rent_admin_percent between 0 and 100),
  rent_admin_percent numeric(7,4)
    check (rent_admin_percent is null or rent_admin_percent between 0 and 100),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.finance_agent_rental_settings enable row level security;
revoke all on public.finance_agent_rental_settings from public, anon;
grant select, insert, update on public.finance_agent_rental_settings to authenticated;
create policy finance_agent_rental_settings_manage on public.finance_agent_rental_settings for all to authenticated
  using ((select public.can_manage_finance())) with check ((select public.can_manage_finance()));
create trigger finance_agent_rental_settings_touch_updated_at before update on public.finance_agent_rental_settings
  for each row execute function public.touch_updated_at();
create trigger audit_finance_agent_rental_settings after insert or update or delete on public.finance_agent_rental_settings
  for each row execute function public.write_audit_log();

alter table public.finance_leases
  add column if not exists first_rent_admin_percent numeric(7,4)
    check (first_rent_admin_percent between 0 and 100);

-- Preserva nos contratos existentes a taxa que já estava configurada para eles.
-- Contratos novos passam a usar 100% no primeiro aluguel por padrão.
update public.finance_leases
set first_rent_admin_percent = rent_admin_percent
where first_rent_admin_percent is null;

alter table public.finance_leases
  alter column first_rent_admin_percent set default 100,
  alter column first_rent_admin_percent set not null;

update public.finance_settings
set default_first_rent_admin_percent = 100,
    default_rent_admin_percent = 10,
    updated_at = now()
where id = 1;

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

  -- Corretor afiliado recebe comissao apenas quando ha regra manual ativa.
  if not exists (select 1 from public.finance_commissions c where c.lease_id = v_lease.id) then
    select * into v_rule from public.finance_commission_rules r
      where r.agent_id = v_lease.agent_id and r.business_type = 'aluguel' and r.active for share;
    select c.entry_id, c.period_start into v_first_entry_id, v_period_start from public.finance_rent_charges c
      where c.lease_id = v_lease.id order by c.period_start limit 1;
    if found and v_rule.id is not null then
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
  v_settings public.finance_settings%rowtype;
  v_agent_rental_settings public.finance_agent_rental_settings%rowtype;
  v_lease_id uuid;
  v_admin_percent numeric(7,4);
  v_first_admin_percent numeric(7,4);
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
  select * into v_settings from public.finance_settings where id = 1;
  select * into v_agent_rental_settings from public.finance_agent_rental_settings s where s.agent_id = p_agent_id;
  v_admin_percent := coalesce(v_agent_rental_settings.rent_admin_percent, p_rent_admin_percent, v_settings.default_rent_admin_percent);
  v_first_admin_percent := coalesce(v_agent_rental_settings.first_rent_admin_percent, v_settings.default_first_rent_admin_percent);
  if v_admin_percent is null or v_admin_percent < 0 or v_admin_percent > 100
     or v_first_admin_percent is null or v_first_admin_percent < 0 or v_first_admin_percent > 100 then
    raise exception 'Confira as taxas de retencao configuradas para a imobiliaria.' using errcode = '22023';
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

  insert into public.finance_leases(property_id, tenant_client_id, owner_client_id, agent_id, start_date, end_date,
    monthly_rent, due_day, rent_admin_percent, first_rent_admin_percent, annual_adjustment, adjustment_index, annual_adjustment_percent,
    status, created_by, property_status_before)
  values (p_property_id, p_tenant_client_id, p_owner_client_id, p_agent_id, p_start_date, p_end_date,
    p_monthly_rent, p_due_day, v_admin_percent, v_first_admin_percent, coalesce(p_annual_adjustment, false),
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
  v_rate numeric(7,4);
  v_first_charge boolean;
begin
  select * into v_entry from public.finance_entries where id = new.entry_id;
  if tg_op = 'INSERT' and new.reversed_at is null then
    if v_entry.entry_type = 'cobranca_aluguel' then
      select * into v_charge from public.finance_rent_charges where entry_id = v_entry.id;
      if not found then return new; end if;
      select * into v_lease from public.finance_leases where id = v_charge.lease_id;
      select not exists (select 1 from public.finance_rent_charges c
        where c.lease_id = v_lease.id and c.period_start < v_charge.period_start) into v_first_charge;
      v_rate := case when v_first_charge then v_lease.first_rent_admin_percent else v_lease.rent_admin_percent end;
      v_fee := round((case when v_first_charge then new.total_amount else new.principal_amount end) * v_rate / 100, 2);
      select coalesce(sum(d.amount), 0) into v_deductions from public.finance_remittance_deductions d
        join public.finance_remittances r on r.id = d.remittance_id where r.lease_id = v_lease.id and r.period_start = v_charge.period_start;
      v_net := new.total_amount - v_fee - v_deductions;
      if v_net < 0 then raise exception 'Descontos excedem o valor disponivel para repasse.' using errcode = '22023'; end if;
      select * into v_remittance from public.finance_remittances where lease_id = v_lease.id and period_start = v_charge.period_start for update;
      if v_net = 0 then
        if found then
          if v_remittance.status = 'repassado' then
            raise exception 'Ja existe um repasse concluido para este periodo.' using errcode = '22023';
          end if;
          update public.finance_entries set status = 'cancelada', updated_at = now()
            where id = v_remittance.entry_id and status in ('aberta', 'cancelada');
          update public.finance_remittances set status = 'cancelado', transferred_at = null, updated_at = now()
            where id = v_remittance.id;
        end if;
      elsif found then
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
  count(c.id)::integer as charge_count,
  l.first_rent_admin_percent
from public.finance_leases l
join public.properties p on p.id = l.property_id
join public.clients t on t.id = l.tenant_client_id
join public.clients o on o.id = l.owner_client_id
left join public.finance_rent_charges c on c.lease_id = l.id
where (select public.can_manage_finance()) or ((select public.is_active_user()) and l.agent_id = (select auth.uid()))
group by l.id, p.internal_code, p.title, t.name, o.name;
revoke all on public.finance_leases_overview from public, anon;
grant select on public.finance_leases_overview to authenticated;

commit;
