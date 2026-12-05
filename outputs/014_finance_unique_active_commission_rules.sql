-- Garante uma unica regra ativa por corretor e tipo de negocio.
-- Requer as migracoes financeiras 008 a 011 aplicadas.
-- Confira a consulta de duplicatas abaixo antes de executar. Se retornar linhas,
-- desative/ajuste as regras extras pela tela Configuracoes financeiras.

-- Preflight: esta consulta deve retornar zero linhas.
select agent_id, business_type, count(*) as active_rules
from public.finance_commission_rules
where active
group by agent_id, business_type
having count(*) > 1;

do $$
begin
  if exists (
    select 1
    from public.finance_commission_rules
    where active
    group by agent_id, business_type
    having count(*) > 1
  ) then
    raise exception 'Existem regras de comissao ativas duplicadas. Desative as extras em Configuracoes financeiras e execute novamente.';
  end if;
end;
$$;

begin;

create unique index if not exists finance_one_active_commission_rule_per_agent_type_idx
  on public.finance_commission_rules(agent_id, business_type)
  where active;

commit;
