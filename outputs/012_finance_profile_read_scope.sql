-- Restringe a leitura da tabela de perfis ao proprio usuario e ao admin.
-- A migracao 008 incluiu o perfil financeiro na politica geral de leitura,
-- expondo nomes e papeis de todos os usuarios mesmo sem acesso a administracao.
-- As telas financeiras usam finance_agent_options para obter apenas id e nome
-- dos corretores ativos, portanto essa leitura ampliada nao e necessaria.
-- Execute uma vez, depois das migracoes financeiras 008 a 011.

begin;

drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select to authenticated
using (
  (select public.is_active_user())
  and (id = (select auth.uid()) or (select public.is_admin()))
);

commit;
