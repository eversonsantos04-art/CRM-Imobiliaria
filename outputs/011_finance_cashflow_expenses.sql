-- Fase 4: despesas, recorrencias e consultas consolidadas do fluxo de caixa.
-- Aplicar somente depois de revisar e validar 008, 009 e 010 em ambiente de desenvolvimento.

begin;

create or replace function public.generate_finance_expense_occurrences(
  p_rule_id uuid,
  p_until date default (current_date + interval '12 months')::date
)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_rule public.finance_expense_rules%rowtype;
  v_month date;
  v_due date;
  v_entry_id uuid;
  v_index integer;
  v_created integer := 0;
  v_anchor_day integer;
begin
  if not (select public.can_manage_finance()) then
    raise exception 'Somente admin ou financeiro pode gerar despesas recorrentes.' using errcode = '42501';
  end if;
  if p_until is null or p_until > current_date + interval '24 months' then
    raise exception 'O horizonte deve terminar em até 24 meses.' using errcode = '22023';
  end if;
  select * into v_rule from public.finance_expense_rules where id = p_rule_id for update;
  if not found or not v_rule.active then
    raise exception 'A recorrência não está ativa.' using errcode = '22023';
  end if;
  v_anchor_day := extract(day from v_rule.starts_on)::integer;
  for v_index in 0..1000 loop
    if v_rule.recurrence = 'semanal' then
      v_due := v_rule.starts_on + (v_index * v_rule.recurrence_interval * 7);
    elsif v_rule.recurrence = 'mensal' then
      v_month := (date_trunc('month', v_rule.starts_on)
        + make_interval(months => v_index * v_rule.recurrence_interval))::date;
      v_due := make_date(extract(year from v_month)::integer, extract(month from v_month)::integer,
        least(v_anchor_day, extract(day from (v_month + interval '1 month - 1 day'))::integer));
    else
      v_due := (v_rule.starts_on + make_interval(years => v_index * v_rule.recurrence_interval))::date;
    end if;
    exit when v_due > p_until or (v_rule.ends_on is not null and v_due > v_rule.ends_on);
    if not exists (
      select 1 from public.finance_expenses x join public.finance_entries e on e.id = x.entry_id
      where x.recurrence_rule_id = v_rule.id and e.due_date = v_due
    ) then
      insert into public.finance_entries(direction, entry_type, description, amount, due_date,
        category_id, cost_center_id, created_by)
      values ('saida', 'despesa_operacional', v_rule.description, v_rule.amount, v_due,
        v_rule.category_id, v_rule.cost_center_id, (select auth.uid())) returning id into v_entry_id;
      insert into public.finance_expenses(entry_id, category_id, cost_center_id, recurrence_rule_id, created_by)
      values (v_entry_id, v_rule.category_id, v_rule.cost_center_id, v_rule.id, (select auth.uid()));
      v_created := v_created + 1;
    end if;
  end loop;
  return v_created;
end;
$$;
revoke all on function public.generate_finance_expense_occurrences(uuid, date) from public, anon;
grant execute on function public.generate_finance_expense_occurrences(uuid, date) to authenticated;

create or replace function public.create_finance_expense(
  p_description text,
  p_amount numeric,
  p_category_id uuid,
  p_cost_center_id uuid,
  p_due_date date,
  p_recurrence text default null,
  p_recurrence_interval smallint default 1,
  p_ends_on date default null
)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_entry_id uuid;
begin
  if not (select public.can_manage_finance()) then raise exception 'Acesso negado.' using errcode = '42501'; end if;
  if nullif(trim(p_description), '') is null or length(p_description) > 240
    or p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2)
    or p_due_date is null or p_category_id is null or p_recurrence_interval is null
    or p_recurrence_interval < 1 or p_recurrence_interval > 24
    or (p_recurrence is not null and p_recurrence not in ('semanal', 'mensal', 'anual'))
    or (p_ends_on is not null and p_ends_on < p_due_date) then
    raise exception 'Confira descrição, valor, categoria, vencimento e recorrência.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.finance_categories where id = p_category_id and active and direction = 'saida') then
    raise exception 'Selecione uma categoria de despesa ativa.' using errcode = '22023';
  end if;
  if p_cost_center_id is not null and not exists (select 1 from public.finance_cost_centers where id = p_cost_center_id and active) then
    raise exception 'Selecione um centro de custo ativo.' using errcode = '22023';
  end if;
  if p_recurrence is null then
    insert into public.finance_entries(direction, entry_type, description, amount, due_date, category_id, cost_center_id, created_by)
    values ('saida', 'despesa_operacional', trim(p_description), p_amount, p_due_date, p_category_id, p_cost_center_id, (select auth.uid()))
    returning id into v_entry_id;
    insert into public.finance_expenses(entry_id, category_id, cost_center_id, created_by)
    values (v_entry_id, p_category_id, p_cost_center_id, (select auth.uid())) returning id into v_id;
    return v_id;
  end if;
  insert into public.finance_expense_rules(description, amount, category_id, cost_center_id, recurrence,
    recurrence_interval, starts_on, ends_on, created_by)
  values (trim(p_description), p_amount, p_category_id, p_cost_center_id, p_recurrence,
    p_recurrence_interval, p_due_date, p_ends_on, (select auth.uid())) returning id into v_id;
  perform public.generate_finance_expense_occurrences(v_id, least((current_date + interval '12 months')::date, coalesce(p_ends_on, (current_date + interval '12 months')::date)));
  return v_id;
end;
$$;
revoke all on function public.create_finance_expense(text, numeric, uuid, uuid, date, text, smallint, date) from public, anon;
grant execute on function public.create_finance_expense(text, numeric, uuid, uuid, date, text, smallint, date) to authenticated;

create or replace function public.update_finance_expense(
  p_expense_id uuid,
  p_description text,
  p_amount numeric,
  p_category_id uuid,
  p_cost_center_id uuid,
  p_due_date date
)
returns void
language plpgsql security definer set search_path = '' as $$
declare v_expense public.finance_expenses%rowtype; v_entry_id uuid;
begin
  if not (select public.can_manage_finance()) then raise exception 'Acesso negado.' using errcode = '42501'; end if;
  if nullif(trim(p_description), '') is null or length(p_description) > 240
    or p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2)
    or p_due_date is null or not exists (select 1 from public.finance_categories where id = p_category_id and active and direction = 'saida')
    or (p_cost_center_id is not null and not exists (select 1 from public.finance_cost_centers where id = p_cost_center_id and active)) then
    raise exception 'Confira os dados da despesa.' using errcode = '22023';
  end if;
  select * into v_expense from public.finance_expenses where id = p_expense_id for update;
  if not found or v_expense.recurrence_rule_id is not null then raise exception 'Edite apenas despesas avulsas por esta tela.' using errcode = '22023'; end if;
  v_entry_id := v_expense.entry_id;
  update public.finance_entries set description = trim(p_description), amount = p_amount, due_date = p_due_date,
    category_id = p_category_id, cost_center_id = p_cost_center_id, updated_at = now()
  where id = v_entry_id and status = 'aberta';
  if not found then raise exception 'Somente despesas em aberto podem ser editadas.' using errcode = '22023'; end if;
  update public.finance_expenses set category_id = p_category_id, cost_center_id = p_cost_center_id where id = p_expense_id;
end;
$$;
revoke all on function public.update_finance_expense(uuid, text, numeric, uuid, uuid, date) from public, anon;
grant execute on function public.update_finance_expense(uuid, text, numeric, uuid, uuid, date) to authenticated;

create or replace view public.finance_expenses_overview with (security_barrier = true) as
select x.id, x.entry_id, e.description, e.amount, e.due_date, e.status, e.display_status, e.paid_at,
  x.category_id, c.name as category_name, x.cost_center_id, cc.name as cost_center_name,
  x.recurrence_rule_id, r.recurrence, r.recurrence_interval, r.active as recurrence_active,
  x.attachment_path, e.created_at
from public.finance_expenses x
join public.finance_entries_with_status e on e.id = x.entry_id
join public.finance_categories c on c.id = x.category_id
left join public.finance_cost_centers cc on cc.id = x.cost_center_id
left join public.finance_expense_rules r on r.id = x.recurrence_rule_id
where (select public.can_manage_finance());
revoke all on public.finance_expenses_overview from public, anon;
grant select on public.finance_expenses_overview to authenticated;

create or replace view public.finance_cashflow_entries with (security_barrier = true) as
select e.id, e.direction, e.entry_type, e.description, e.amount, e.due_date, e.status, e.display_status,
  e.agent_id, e.property_id, e.client_id, e.category_id, e.cost_center_id, e.paid_at,
  coalesce(c.name, '') as category_name, coalesce(cc.name, '') as cost_center_name,
  coalesce(p.internal_code || ' · ' || p.title, '') as property_label,
  coalesce(cl.name, '') as client_name, coalesce(pr.full_name, '') as agent_name,
  coalesce((select sum(pay.total_amount) from public.finance_payments pay where pay.entry_id = e.id and pay.reversed_at is null), 0) as paid_total
from public.finance_entries_with_status e
left join public.finance_categories c on c.id = e.category_id
left join public.finance_cost_centers cc on cc.id = e.cost_center_id
left join public.properties p on p.id = e.property_id
left join public.clients cl on cl.id = e.client_id
left join public.profiles pr on pr.id = e.agent_id
where (select public.can_manage_finance());
revoke all on public.finance_cashflow_entries from public, anon;
grant select on public.finance_cashflow_entries to authenticated;

commit;
