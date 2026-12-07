-- Permite anexar e consultar o comprovante do pagamento recebido do inquilino.
-- Aplicar depois das migrações financeiras 008, 010 e 013.

begin;

alter table public.finance_payments
  add column if not exists proof_path text;

create or replace view public.finance_rent_charges_overview with (security_barrier = true) as
select c.id, c.lease_id, c.entry_id, c.period_start, c.period_end, e.amount, e.due_date, e.status,
  e.display_status, e.paid_at, e.property_id, p.internal_code, p.title as property_title,
  l.agent_id, l.agent_name_snapshot, l.tenant_client_id, t.name as tenant_name,
  r.id as remittance_id, r.status as remittance_status, r.net_amount as remittance_net,
  coalesce((select sum(pay.total_amount)
    from public.finance_payments pay
    where pay.entry_id = e.id and pay.reversed_at is null), 0) as paid_total,
  (select pay.payment_method from public.finance_payments pay
    where pay.entry_id = e.id and pay.reversed_at is null limit 1) as payment_method,
  (select pay.proof_path from public.finance_payments pay
    where pay.entry_id = e.id and pay.reversed_at is null limit 1) as payment_proof_path
from public.finance_rent_charges c
join public.finance_leases l on l.id = c.lease_id
join public.finance_entries_with_status e on e.id = c.entry_id
join public.properties p on p.id = l.property_id
join public.clients t on t.id = l.tenant_client_id
left join public.finance_remittances r on r.lease_id = c.lease_id and r.period_start = c.period_start
where (select public.can_manage_finance())
   or ((select public.is_active_user()) and l.agent_id = (select auth.uid()));

revoke all on public.finance_rent_charges_overview from public, anon;
grant select on public.finance_rent_charges_overview to authenticated;

commit;
