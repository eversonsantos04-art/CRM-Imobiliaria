-- Fase 1 do modulo financeiro: tabelas, relacoes, RLS e auditoria.
-- Execute uma vez no SQL Editor do mesmo projeto Supabase do CRM,
-- depois das migracoes 001 e 006 (e das demais que ja estiverem instaladas).
-- Nao execute num projeto vazio nem mais de uma vez.

begin;

-- O modulo financeiro e um perfil proprio; a auditoria geral continua admin-only.
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role in ('admin', 'corretor', 'financeiro'));

create or replace function public.is_finance_user()
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.role = 'financeiro' and p.disabled_at is null
  );
$$;

create or replace function public.can_manage_finance()
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid())
      and p.role in ('admin', 'financeiro') and p.disabled_at is null
  );
$$;

revoke all on function public.is_finance_user() from public, anon;
revoke all on function public.can_manage_finance() from public, anon;
grant execute on function public.is_finance_user() to authenticated;
grant execute on function public.can_manage_finance() to authenticated;

drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select to authenticated
using (
  (select public.is_active_user())
  and (id = (select auth.uid()) or (select public.is_admin()) or (select public.is_finance_user()))
);

create table public.finance_settings (
  id smallint primary key default 1 check (id = 1),
  default_rent_admin_percent numeric(7,4) not null default 10 check (default_rent_admin_percent between 0 and 100),
  default_late_fee_percent numeric(7,4) not null default 0 check (default_late_fee_percent >= 0),
  default_monthly_interest_percent numeric(7,4) not null default 0 check (default_monthly_interest_percent >= 0),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);
insert into public.finance_settings(id) values (1) on conflict (id) do nothing;

create table public.finance_commission_rules (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.profiles(id) on delete cascade,
  business_type text not null check (business_type in ('venda', 'aluguel')),
  calculation_type text not null check (calculation_type in ('percentual', 'fixo')),
  calculation_value numeric(14,4) not null check (calculation_value > 0),
  percentage_base text check (percentage_base in ('valor_venda', 'aluguel_mensal', 'aluguel_anual')),
  active boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (agent_id, business_type),
  check (calculation_type <> 'percentual' or (calculation_value <= 100 and percentage_base is not null))
);

create table public.finance_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  direction text not null default 'saida' check (direction in ('entrada', 'saida')),
  active boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
insert into public.finance_categories(name, direction) values
  ('Aluguel do escritório', 'saida'), ('Marketing', 'saida'), ('Salários', 'saida'),
  ('Impostos', 'saida'), ('Software', 'saida'), ('Outras despesas', 'saida')
on conflict (name) do nothing;

create table public.finance_cost_centers (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  active boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
insert into public.finance_cost_centers(name) values ('Geral') on conflict (name) do nothing;

-- Lancamento comum para compromissos previstos e movimentos pagos.
create table public.finance_entries (
  id uuid primary key default gen_random_uuid(),
  direction text not null check (direction in ('entrada', 'saida')),
  entry_type text not null check (entry_type in (
    'sinal_venda', 'parcela_venda', 'cobranca_aluguel', 'comissao', 'repasse_proprietario', 'despesa_operacional'
  )),
  description text not null,
  amount numeric(14,2) not null check (amount > 0),
  due_date date not null,
  status text not null default 'aberta' check (status in ('aberta', 'paga', 'cancelada')),
  late_fee_percent_snapshot numeric(7,4) not null default 0 check (late_fee_percent_snapshot >= 0),
  monthly_interest_percent_snapshot numeric(7,4) not null default 0 check (monthly_interest_percent_snapshot >= 0),
  agent_id uuid references public.profiles(id) on delete set null,
  property_id uuid references public.properties(id) on delete set null,
  client_id uuid references public.clients(id) on delete set null,
  category_id uuid references public.finance_categories(id) on delete set null,
  cost_center_id uuid references public.finance_cost_centers(id) on delete set null,
  paid_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (entry_type in ('sinal_venda', 'parcela_venda', 'cobranca_aluguel') and direction = 'entrada')
    or (entry_type in ('comissao', 'repasse_proprietario', 'despesa_operacional') and direction = 'saida')
  ),
  check ((status = 'paga') = (paid_at is not null))
);

create table public.finance_payments (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null references public.finance_entries(id) on delete restrict,
  principal_amount numeric(14,2) not null check (principal_amount > 0),
  late_fee_amount numeric(14,2) not null default 0 check (late_fee_amount >= 0),
  interest_amount numeric(14,2) not null default 0 check (interest_amount >= 0),
  total_amount numeric(14,2) generated always as (principal_amount + late_fee_amount + interest_amount) stored,
  paid_at timestamptz not null,
  payment_method text,
  reference_note text,
  reversed_at timestamptz,
  reversal_reason text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  check ((reversed_at is null) or (reversal_reason is not null and length(trim(reversal_reason)) > 0))
);
create unique index finance_payments_one_active_per_entry_idx
  on public.finance_payments(entry_id) where reversed_at is null;

create table public.finance_sales (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete restrict,
  buyer_client_id uuid not null references public.clients(id) on delete restrict,
  agent_id uuid references public.profiles(id) on delete set null,
  agent_name_snapshot text not null default '',
  total_amount numeric(14,2) not null check (total_amount > 0),
  contract_date date not null,
  status text not null default 'contratada' check (status in ('contratada', 'concluida', 'cancelada')),
  notes text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index finance_sales_agent_date_idx on public.finance_sales(agent_id, contract_date desc);
create index finance_sales_property_idx on public.finance_sales(property_id, contract_date desc);

create table public.finance_sale_installments (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.finance_sales(id) on delete restrict,
  entry_id uuid not null unique references public.finance_entries(id) on delete restrict,
  installment_type text not null check (installment_type in ('sinal', 'parcela')),
  installment_number smallint not null check (installment_number > 0),
  created_at timestamptz not null default now(),
  unique (sale_id, installment_number)
);
create unique index finance_sale_one_signal_idx on public.finance_sale_installments(sale_id)
  where installment_type = 'sinal';

create table public.finance_leases (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete restrict,
  tenant_client_id uuid not null references public.clients(id) on delete restrict,
  owner_client_id uuid not null references public.clients(id) on delete restrict,
  agent_id uuid references public.profiles(id) on delete set null,
  agent_name_snapshot text not null default '',
  start_date date not null,
  end_date date,
  monthly_rent numeric(14,2) not null check (monthly_rent > 0),
  due_day smallint not null check (due_day between 1 and 31),
  rent_admin_percent numeric(7,4) not null default 10 check (rent_admin_percent between 0 and 100),
  annual_adjustment boolean not null default true,
  adjustment_index text,
  status text not null default 'ativo' check (status in ('ativo', 'encerrado', 'cancelado')),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_date is null or end_date >= start_date),
  check (not annual_adjustment or adjustment_index is not null)
);
create index finance_leases_agent_status_idx on public.finance_leases(agent_id, status);
create unique index finance_one_active_lease_per_property_idx on public.finance_leases(property_id)
  where status = 'ativo';

create table public.finance_rent_charges (
  id uuid primary key default gen_random_uuid(),
  lease_id uuid not null references public.finance_leases(id) on delete restrict,
  entry_id uuid not null unique references public.finance_entries(id) on delete restrict,
  period_start date not null,
  period_end date not null,
  created_at timestamptz not null default now(),
  check (period_end >= period_start),
  unique (lease_id, period_start)
);

create table public.finance_remittances (
  id uuid primary key default gen_random_uuid(),
  lease_id uuid not null references public.finance_leases(id) on delete restrict,
  entry_id uuid not null unique references public.finance_entries(id) on delete restrict,
  period_start date not null,
  period_end date not null,
  gross_amount numeric(14,2) not null check (gross_amount >= 0),
  administration_fee numeric(14,2) not null default 0 check (administration_fee >= 0),
  deductions_amount numeric(14,2) not null default 0 check (deductions_amount >= 0),
  net_amount numeric(14,2) not null check (net_amount >= 0),
  status text not null default 'pendente' check (status in ('pendente', 'agendado', 'repassado')),
  proof_path text,
  transferred_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (period_end >= period_start),
  check (net_amount = gross_amount - administration_fee - deductions_amount),
  check ((status = 'repassado') = (transferred_at is not null)),
  unique (lease_id, period_start)
);

create table public.finance_remittance_deductions (
  id uuid primary key default gen_random_uuid(),
  remittance_id uuid not null references public.finance_remittances(id) on delete restrict,
  description text not null,
  amount numeric(14,2) not null check (amount > 0),
  proof_path text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.finance_expense_rules (
  id uuid primary key default gen_random_uuid(),
  description text not null,
  amount numeric(14,2) not null check (amount > 0),
  category_id uuid not null references public.finance_categories(id) on delete restrict,
  cost_center_id uuid references public.finance_cost_centers(id) on delete set null,
  recurrence text not null check (recurrence in ('semanal', 'mensal', 'anual')),
  recurrence_interval smallint not null default 1 check (recurrence_interval > 0),
  starts_on date not null,
  ends_on date,
  active boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_on is null or ends_on >= starts_on)
);

create table public.finance_expenses (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null unique references public.finance_entries(id) on delete restrict,
  category_id uuid not null references public.finance_categories(id) on delete restrict,
  cost_center_id uuid references public.finance_cost_centers(id) on delete set null,
  recurrence_rule_id uuid references public.finance_expense_rules(id) on delete set null,
  attachment_path text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.finance_commissions (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid references public.finance_sales(id) on delete restrict,
  lease_id uuid references public.finance_leases(id) on delete restrict,
  agent_id uuid references public.profiles(id) on delete set null,
  agent_name_snapshot text not null default '',
  basis_entry_id uuid not null unique references public.finance_entries(id) on delete restrict,
  commission_rule_id uuid references public.finance_commission_rules(id) on delete set null,
  calculation_type_snapshot text not null check (calculation_type_snapshot in ('percentual', 'fixo')),
  calculation_value_snapshot numeric(14,4) not null check (calculation_value_snapshot > 0),
  base_amount numeric(14,2) not null check (base_amount >= 0),
  commission_amount numeric(14,2) not null check (commission_amount >= 0),
  status text not null default 'prevista' check (status in ('prevista', 'a_pagar', 'paga', 'cancelada')),
  payable_entry_id uuid unique references public.finance_entries(id) on delete restrict,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((sale_id is not null) <> (lease_id is not null)),
  check (calculation_type_snapshot <> 'percentual' or calculation_value_snapshot <= 100),
  check (status <> 'paga' or payable_entry_id is not null)
);

create or replace function public.snapshot_finance_agent_name()
returns trigger
language plpgsql security definer set search_path = '' as $$
declare current_name text;
begin
  if new.agent_id is not null and (tg_op = 'INSERT' or new.agent_id is distinct from old.agent_id) then
    select p.full_name into current_name from public.profiles p where p.id = new.agent_id;
    new.agent_name_snapshot := coalesce(nullif(trim(current_name), ''), 'Corretor');
  end if;
  return new;
end;
$$;
create trigger finance_sales_snapshot_agent before insert or update of agent_id on public.finance_sales
for each row execute function public.snapshot_finance_agent_name();
create trigger finance_leases_snapshot_agent before insert or update of agent_id on public.finance_leases
for each row execute function public.snapshot_finance_agent_name();
create trigger finance_commissions_snapshot_agent before insert or update of agent_id on public.finance_commissions
for each row execute function public.snapshot_finance_agent_name();

create or replace function public.validate_finance_agent()
returns trigger
language plpgsql security definer set search_path = '' as $$
declare agent_role text; agent_disabled_at timestamptz;
begin
  if new.agent_id is null then return new; end if;
  select p.role, p.disabled_at into agent_role, agent_disabled_at
  from public.profiles p where p.id = new.agent_id;
  if not found or agent_role <> 'corretor' or agent_disabled_at is not null then
    raise exception 'Selecione um corretor ativo como responsável pelo negócio.' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger finance_commission_rules_agent_check before insert or update of agent_id on public.finance_commission_rules
for each row execute function public.validate_finance_agent();
create trigger finance_sales_agent_check before insert or update of agent_id on public.finance_sales
for each row execute function public.validate_finance_agent();
create trigger finance_leases_agent_check before insert or update of agent_id on public.finance_leases
for each row execute function public.validate_finance_agent();
create trigger finance_commissions_agent_check before insert or update of agent_id on public.finance_commissions
for each row execute function public.validate_finance_agent();
create trigger finance_entries_agent_check before insert or update of agent_id on public.finance_entries
for each row execute function public.validate_finance_agent();

-- Estado de atraso e derivado do vencimento; nao depende de uma tarefa diaria.
create view public.finance_entries_with_status with (security_invoker = true) as
select e.*,
  case
    when e.status = 'paga' then 'paga'
    when e.status = 'cancelada' then 'cancelada'
    when e.due_date < current_date then 'atrasada'
    else 'a_vencer'
  end as display_status
from public.finance_entries e;

-- Totais de caixa por data/período usam a data real da baixa no fuso de São Paulo.
create view public.finance_daily_cashflow with (security_invoker = true) as
select (p.paid_at at time zone 'America/Sao_Paulo')::date as movement_date,
  sum(case when e.direction = 'entrada' then p.total_amount else 0 end) as entries_total,
  sum(case when e.direction = 'saida' then p.total_amount else 0 end) as exits_total,
  sum(case when e.direction = 'entrada' then p.total_amount else -p.total_amount end) as net_total
from public.finance_payments p
join public.finance_entries e on e.id = p.entry_id
where p.reversed_at is null
group by (p.paid_at at time zone 'America/Sao_Paulo')::date;

create view public.finance_monthly_cashflow with (security_invoker = true) as
select date_trunc('month', p.paid_at at time zone 'America/Sao_Paulo')::date as month_start,
  sum(case when e.direction = 'entrada' then p.total_amount else 0 end) as entries_total,
  sum(case when e.direction = 'saida' then p.total_amount else 0 end) as exits_total,
  sum(case when e.direction = 'entrada' then p.total_amount else -p.total_amount end) as net_total
from public.finance_payments p
join public.finance_entries e on e.id = p.entry_id
where p.reversed_at is null
group by date_trunc('month', p.paid_at at time zone 'America/Sao_Paulo')::date;

-- Uma baixa sempre quita o lancamento por inteiro. Juros e multa ficam registrados
-- separadamente do principal e entram no movimento financeiro pela data paga.
create or replace function public.validate_finance_payment()
returns trigger
language plpgsql security definer set search_path = '' as $$
declare entry_amount numeric(14,2); entry_status text;
begin
  select e.amount, e.status into entry_amount, entry_status
  from public.finance_entries e where e.id = new.entry_id for update;
  if not found then
    raise exception 'Lancamento financeiro nao encontrado.' using errcode = 'P0002';
  end if;
  if entry_status = 'cancelada' then
    raise exception 'Nao e possivel pagar um lancamento cancelado.' using errcode = '22023';
  end if;
  if new.principal_amount <> entry_amount then
    raise exception 'A baixa deve quitar o valor principal integral do lancamento.' using errcode = '22023';
  end if;
  if tg_op = 'INSERT' and entry_status = 'paga' then
    raise exception 'Este lancamento ja esta pago; estorne a baixa antes de registrar outra.' using errcode = '22023';
  end if;
  if tg_op = 'UPDATE' and old.reversed_at is not null and new.reversed_at is null then
    raise exception 'Uma baixa estornada nao pode ser reativada; registre uma nova baixa.' using errcode = '22023';
  end if;
  if tg_op = 'UPDATE' and old.reversed_at is not null and (
    new.reversed_at is distinct from old.reversed_at or new.reversal_reason is distinct from old.reversal_reason
  ) then
    raise exception 'O estorno de uma baixa e imutavel.' using errcode = '22023';
  end if;
  if tg_op = 'UPDATE' and (new.entry_id is distinct from old.entry_id
    or new.principal_amount is distinct from old.principal_amount
    or new.late_fee_amount is distinct from old.late_fee_amount
    or new.interest_amount is distinct from old.interest_amount
    or new.paid_at is distinct from old.paid_at) then
    raise exception 'Dados da baixa sao imutaveis; estorne e registre novamente.' using errcode = '22023';
  end if;
  return new;
end;
$$;

create or replace function public.sync_finance_entry_payment()
returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' and new.reversed_at is null then
    update public.finance_entries set status = 'paga', paid_at = new.paid_at, updated_at = now()
    where id = new.entry_id;
  elsif tg_op = 'UPDATE' and old.reversed_at is null and new.reversed_at is not null then
    update public.finance_entries set status = 'aberta', paid_at = null, updated_at = now()
    where id = new.entry_id and status = 'paga';
  end if;
  return new;
end;
$$;

create or replace function public.protect_finance_entry_status()
returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and old.status = 'paga' and exists (
    select 1 from public.finance_payments p where p.entry_id = old.id and p.reversed_at is null
  ) and (
    new.status is distinct from old.status
    or new.amount is distinct from old.amount
    or new.due_date is distinct from old.due_date
    or new.direction is distinct from old.direction
    or new.entry_type is distinct from old.entry_type
    or new.paid_at is distinct from old.paid_at
  ) then
    raise exception 'Estorne a baixa antes de alterar um lancamento pago.' using errcode = '22023';
  end if;
  if new.status = 'paga' and not exists (
    select 1 from public.finance_payments p where p.entry_id = new.id and p.reversed_at is null
  ) then
    raise exception 'Um lancamento so pode ser marcado como pago por uma baixa registrada.' using errcode = '22023';
  end if;
  if new.status = 'cancelada' and exists (
    select 1 from public.finance_payments p where p.entry_id = new.id and p.reversed_at is null
  ) then
    raise exception 'Estorne a baixa antes de cancelar o lancamento.' using errcode = '22023';
  end if;
  return new;
end;
$$;

create trigger finance_payments_validate before insert or update on public.finance_payments
for each row execute function public.validate_finance_payment();
create trigger finance_payments_sync_entry after insert or update of reversed_at on public.finance_payments
for each row execute function public.sync_finance_entry_payment();
create trigger finance_entries_status_guard before insert or update on public.finance_entries
for each row execute function public.protect_finance_entry_status();

-- Mantem o historico financeiro referenciado; a anonimização continua disponível.
create or replace function public.protect_client_financial_history()
returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.finance_sales s where s.buyer_client_id = old.id)
    or exists (select 1 from public.finance_leases l where l.tenant_client_id = old.id or l.owner_client_id = old.id) then
    raise exception 'Este cliente possui histórico financeiro. Use a opção de anonimização para preservar os registros.'
      using errcode = '23503';
  end if;
  return old;
end;
$$;
create trigger clients_protect_financial_history before delete on public.clients
for each row execute function public.protect_client_financial_history();

-- Auditoria por campo reutiliza o mecanismo existente, cuja consulta permanece admin-only.
do $$
declare t text;
begin
  foreach t in array array[
    'finance_settings','finance_commission_rules','finance_categories','finance_cost_centers',
    'finance_entries','finance_payments','finance_sales','finance_sale_installments',
    'finance_leases','finance_rent_charges','finance_remittances',
    'finance_remittance_deductions','finance_expense_rules','finance_expenses','finance_commissions'
  ] loop
    execute format('create trigger audit_%I after insert or update or delete on public.%I for each row execute function public.write_audit_log()', t, t);
  end loop;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array[
    'finance_settings','finance_commission_rules','finance_categories','finance_cost_centers',
    'finance_entries','finance_payments','finance_sales','finance_sale_installments',
    'finance_leases','finance_rent_charges','finance_remittances',
    'finance_remittance_deductions','finance_expense_rules','finance_expenses','finance_commissions'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon', t);
    execute format('grant select, insert, update on public.%I to authenticated', t);
    if exists (select 1 from information_schema.columns c
      where c.table_schema = 'public' and c.table_name = t and c.column_name = 'updated_at') then
      execute format('create trigger %I before update on public.%I for each row execute function public.touch_updated_at()', t || '_touch_updated_at', t);
    end if;
  end loop;
end;
$$;

revoke all on public.finance_entries_with_status from public, anon;
revoke all on public.finance_daily_cashflow, public.finance_monthly_cashflow from public, anon;
grant select on public.finance_entries_with_status, public.finance_daily_cashflow, public.finance_monthly_cashflow to authenticated;

-- Opcoes de clientes para vendas/contratos: somente identificador, nome e corretor;
-- telefones, documentos, renda e observacoes continuam protegidos pela RLS original.
create view public.finance_client_options with (security_barrier = true) as
select c.id, c.name, c.assigned_agent,
  coalesce(array_agg(cr.role order by cr.role) filter (where cr.role is not null), array[]::text[]) as roles
from public.clients c
left join public.client_roles cr on cr.client_id = c.id
where (select public.can_manage_finance()) and c.anonymized_at is null
group by c.id, c.name, c.assigned_agent;
revoke all on public.finance_client_options from public, anon;
grant select on public.finance_client_options to authenticated;

-- Lista minima para configurar regras por corretor sem liberar leitura geral de profiles.
create view public.finance_agent_options with (security_barrier = true) as
select p.id, p.full_name
from public.profiles p
where p.role = 'corretor' and p.disabled_at is null
  and (select public.can_manage_finance());
revoke all on public.finance_agent_options from public, anon;
grant select on public.finance_agent_options to authenticated;

create policy finance_settings_manage on public.finance_settings for all to authenticated
using ((select public.can_manage_finance())) with check ((select public.can_manage_finance()));
create policy finance_commission_rules_manage on public.finance_commission_rules for all to authenticated
using ((select public.can_manage_finance())) with check ((select public.can_manage_finance()));
create policy finance_categories_manage on public.finance_categories for all to authenticated
using ((select public.can_manage_finance())) with check ((select public.can_manage_finance()));
create policy finance_cost_centers_manage on public.finance_cost_centers for all to authenticated
using ((select public.can_manage_finance())) with check ((select public.can_manage_finance()));

create policy finance_entries_manager on public.finance_entries for all to authenticated
using ((select public.can_manage_finance())) with check ((select public.can_manage_finance()));
create policy finance_entries_agent_read on public.finance_entries for select to authenticated
using ((select public.is_active_user()) and agent_id = (select auth.uid()));

create policy finance_payments_manager_read on public.finance_payments for select to authenticated
using ((select public.can_manage_finance()));
create policy finance_payments_manager_insert on public.finance_payments for insert to authenticated
with check ((select public.can_manage_finance()));
create policy finance_payments_manager_update on public.finance_payments for update to authenticated
using ((select public.can_manage_finance())) with check ((select public.can_manage_finance()));
create policy finance_payments_agent_read on public.finance_payments for select to authenticated
using ((select public.is_active_user()) and exists (
  select 1 from public.finance_entries e where e.id = entry_id and e.agent_id = (select auth.uid())
));

create policy finance_sales_manager on public.finance_sales for all to authenticated
using ((select public.can_manage_finance())) with check ((select public.can_manage_finance()));
create policy finance_sales_agent_read on public.finance_sales for select to authenticated
using ((select public.is_active_user()) and agent_id = (select auth.uid()));

create policy finance_sale_installments_manager on public.finance_sale_installments for all to authenticated
using ((select public.can_manage_finance())) with check ((select public.can_manage_finance()));
create policy finance_sale_installments_agent_read on public.finance_sale_installments for select to authenticated
using ((select public.is_active_user()) and exists (
  select 1 from public.finance_sales s where s.id = sale_id and s.agent_id = (select auth.uid())
));

create policy finance_leases_manager on public.finance_leases for all to authenticated
using ((select public.can_manage_finance())) with check ((select public.can_manage_finance()));
create policy finance_leases_agent_read on public.finance_leases for select to authenticated
using ((select public.is_active_user()) and agent_id = (select auth.uid()));

create policy finance_rent_charges_manager on public.finance_rent_charges for all to authenticated
using ((select public.can_manage_finance())) with check ((select public.can_manage_finance()));
create policy finance_rent_charges_agent_read on public.finance_rent_charges for select to authenticated
using ((select public.is_active_user()) and exists (
  select 1 from public.finance_leases l where l.id = lease_id and l.agent_id = (select auth.uid())
));

-- Repasse, despesas e regras de recorrencia sao privados ao admin e financeiro.
create policy finance_remittances_manage on public.finance_remittances for all to authenticated
using ((select public.can_manage_finance())) with check ((select public.can_manage_finance()));
create policy finance_remittance_deductions_manage on public.finance_remittance_deductions for all to authenticated
using ((select public.can_manage_finance())) with check ((select public.can_manage_finance()));
create policy finance_expense_rules_manage on public.finance_expense_rules for all to authenticated
using ((select public.can_manage_finance())) with check ((select public.can_manage_finance()));
create policy finance_expenses_manage on public.finance_expenses for all to authenticated
using ((select public.can_manage_finance())) with check ((select public.can_manage_finance()));

create policy finance_commissions_manager on public.finance_commissions for all to authenticated
using ((select public.can_manage_finance())) with check ((select public.can_manage_finance()));
create policy finance_commissions_agent_read on public.finance_commissions for select to authenticated
using ((select public.is_active_user()) and agent_id = (select auth.uid()));

create index finance_entries_due_status_idx on public.finance_entries(due_date, status, direction);
create index finance_entries_agent_due_idx on public.finance_entries(agent_id, due_date, status);
create index finance_payments_paid_at_idx on public.finance_payments(paid_at) where reversed_at is null;
create index finance_commissions_agent_status_idx on public.finance_commissions(agent_id, status);
create index finance_remittances_status_period_idx on public.finance_remittances(status, period_start);
create index finance_expenses_category_idx on public.finance_expenses(category_id);

-- Anexos privados de despesas e comprovantes de repasse, sem acesso para corretores.
insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('finance-files', 'finance-files', false, 52428800,
  array['application/pdf','image/jpeg','image/png','image/webp'])
on conflict (id) do update set
  name = excluded.name,
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy finance_storage_read on storage.objects for select to authenticated
using (bucket_id = 'finance-files' and (select public.can_manage_finance()));
create policy finance_storage_insert on storage.objects for insert to authenticated
with check (bucket_id = 'finance-files' and (select public.can_manage_finance()));
create policy finance_storage_update on storage.objects for update to authenticated
using (bucket_id = 'finance-files' and (select public.can_manage_finance()))
with check (bucket_id = 'finance-files' and (select public.can_manage_finance()));
create policy finance_storage_delete on storage.objects for delete to authenticated
using (bucket_id = 'finance-files' and (select public.can_manage_finance()));

commit;
