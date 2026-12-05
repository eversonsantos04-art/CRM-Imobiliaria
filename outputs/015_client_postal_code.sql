-- CEP estruturado no cadastro de clientes. Seguro para executar em base existente.
begin;

alter table public.clients
  add column if not exists postal_code text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.clients'::regclass
      and conname = 'clients_postal_code_format_check'
  ) then
    alter table public.clients
      add constraint clients_postal_code_format_check
      check (postal_code is null or postal_code ~ '^[0-9]{8}$');
  end if;
end;
$$;

commit;
