-- Verificação somente de leitura após aplicar 012, 013 e 014.
-- Execute no SQL Editor do Supabase; isto confirma os objetos, mas não substitui
-- testes de RLS em sessões reais de admin, financeiro e corretores.

-- 1) A política profiles_read deve permitir o próprio perfil ou admin.
select policyname, qual
from pg_policies
where schemaname = 'public'
  and tablename = 'profiles'
  and policyname = 'profiles_read';

-- 2) A view de cobranças deve expor paid_total.
select table_name, column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and table_name = 'finance_rent_charges_overview'
  and column_name = 'paid_total';

-- 3) O valor da view deve somar pagamentos não estornados por lançamento.
select pg_get_viewdef('public.finance_rent_charges_overview'::regclass, true) as view_definition;

-- 4) O índice deve garantir uma regra ativa por corretor/tipo de negócio.
select indexname, indexdef
from pg_indexes
where schemaname = 'public'
  and tablename = 'finance_commission_rules'
  and indexname = 'finance_one_active_commission_rule_per_agent_type_idx';

-- 5) Não deve haver duplicatas ativas.
select agent_id, business_type, count(*) as active_rules
from public.finance_commission_rules
where active
group by agent_id, business_type
having count(*) > 1;

