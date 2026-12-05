-- Consolida os indicadores da Visao Geral em uma unica consulta, respeitando RLS.
create or replace function public.get_dashboard_metrics()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'property_total', (select count(*) from public.properties),
    'client_total', (select count(*) from public.clients),
    'property_status', coalesce((
      select jsonb_agg(jsonb_build_object('label', s.label, 'count', s.total) order by s.sort_order)
      from (
        select x.label, x.sort_order, count(p.id)::integer as total
        from (values ('disponivel', 'Disponíveis', 1), ('reservado', 'Reservados', 2),
          ('vendido', 'Vendidos', 3), ('alugado', 'Alugados', 4), ('inativo', 'Inativos', 5))
          as x(status, label, sort_order)
        left join public.properties p on p.status = x.status
        group by x.label, x.sort_order
      ) s
    ), '[]'::jsonb),
    'property_types', coalesce((
      select jsonb_agg(jsonb_build_object('label', s.label, 'count', s.total) order by s.sort_order)
      from (
        select x.label, x.sort_order, count(p.id)::integer as total
        from (values ('casa', 'Casas', 1), ('apartamento', 'Apartamentos', 2),
          ('terreno', 'Terrenos', 3), ('comercial', 'Comerciais', 4), ('rural', 'Rurais', 5))
          as x(property_type, label, sort_order)
        left join public.properties p on p.property_type = x.property_type
        group by x.label, x.sort_order
      ) s
    ), '[]'::jsonb),
    'client_roles', coalesce((
      select jsonb_agg(jsonb_build_object('label', s.label, 'count', s.total) order by s.sort_order)
      from (
        select x.label, x.sort_order, count(r.client_id)::integer as total
        from (values ('comprador', 'Compradores', 1), ('locatario', 'Locatários', 2),
          ('proprietario', 'Proprietários', 3), ('investidor', 'Investidores', 4))
          as x(role, label, sort_order)
        left join public.client_roles r on r.role = x.role
        group by x.label, x.sort_order
      ) s
    ), '[]'::jsonb),
    'agent_clients', coalesce((
      select jsonb_agg(jsonb_build_object('label', coalesce(p.full_name, 'Corretor'), 'count', c.total)
        order by p.full_name nulls last, p.id)
      from public.profiles p
      cross join lateral (select count(*)::integer as total from public.clients c where c.assigned_agent = p.id) c
      where p.role = 'corretor'
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.get_dashboard_metrics() from public, anon;
grant execute on function public.get_dashboard_metrics() to authenticated;
