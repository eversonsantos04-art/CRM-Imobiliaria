-- Lista, para o corretor autenticado, imóveis disponíveis que correspondem
-- aos interesses dos clientes ativos de toda a equipe. A função retorna somente
-- nome do cliente e dados de vitrine do imóvel; não expõe contato nem cadastro.
-- Execute uma vez, depois das migrações 001, 006 e 008.

create or replace function public.get_broker_compatible_properties()
returns table (
  property_id uuid,
  internal_code text,
  property_title text,
  property_type text,
  purpose text,
  neighborhood text,
  city text,
  sale_price numeric,
  rent_price numeric,
  bedrooms smallint,
  compatible_clients text[]
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null
     or not coalesce((select public.is_active_user()), false)
     or not exists (
       select 1
       from public.profiles p
       where p.id = (select auth.uid())
         and p.role = 'corretor'
         and p.disabled_at is null
     ) then
    raise exception 'Acesso permitido somente a corretores ativos.'
      using errcode = '42501';
  end if;

  return query
  select
    p.id,
    p.internal_code,
    p.title,
    p.property_type,
    p.purpose,
    p.neighborhood,
    p.city,
    p.sale_price,
    p.rent_price,
    p.bedrooms,
    array_agg(distinct c.name order by c.name)
  from public.properties p
  join public.client_interests i on true
  join public.clients c on c.id = i.client_id
  where p.status = 'disponivel'
    and c.anonymized_at is null
    and (
      i.property_type is not null
      or i.purpose is not null
      or i.min_price is not null
      or i.max_price is not null
      or i.min_bedrooms is not null
      or exists (
        select 1 from public.client_interest_neighborhoods n
        where n.interest_id = i.id
      )
    )
    and (i.property_type is null or i.property_type = p.property_type)
    and (
      i.purpose is null
      or i.purpose = 'ambos'
      or (i.purpose = 'venda' and p.purpose in ('venda', 'ambos'))
      or (i.purpose = 'aluguel' and p.purpose in ('aluguel', 'ambos'))
    )
    and (i.min_bedrooms is null or (p.bedrooms is not null and p.bedrooms >= i.min_bedrooms))
    and (
      not exists (
        select 1 from public.client_interest_neighborhoods n
        where n.interest_id = i.id
      )
      or exists (
        select 1
        from public.client_interest_neighborhoods n
        where n.interest_id = i.id
          and translate(lower(trim(n.neighborhood)), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')
            = translate(lower(trim(coalesce(p.neighborhood, ''))), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')
      )
    )
    and (
      (i.min_price is null and i.max_price is null)
      or (
        i.purpose = 'venda'
        and p.sale_price is not null
        and (i.min_price is null or p.sale_price >= i.min_price)
        and (i.max_price is null or p.sale_price <= i.max_price)
      )
      or (
        i.purpose = 'aluguel'
        and p.rent_price is not null
        and (i.min_price is null or p.rent_price >= i.min_price)
        and (i.max_price is null or p.rent_price <= i.max_price)
      )
      or (
        (i.purpose is null or i.purpose = 'ambos')
        and (
          (p.purpose = 'venda' and p.sale_price is not null
            and (i.min_price is null or p.sale_price >= i.min_price)
            and (i.max_price is null or p.sale_price <= i.max_price))
          or (p.purpose = 'aluguel' and p.rent_price is not null
            and (i.min_price is null or p.rent_price >= i.min_price)
            and (i.max_price is null or p.rent_price <= i.max_price))
          or (p.purpose = 'ambos' and (
            (p.sale_price is not null
              and (i.min_price is null or p.sale_price >= i.min_price)
              and (i.max_price is null or p.sale_price <= i.max_price))
            or (p.rent_price is not null
              and (i.min_price is null or p.rent_price >= i.min_price)
              and (i.max_price is null or p.rent_price <= i.max_price))
          ))
        )
      )
    )
  group by p.id, p.internal_code, p.title, p.property_type, p.purpose,
    p.neighborhood, p.city, p.sale_price, p.rent_price, p.bedrooms, p.created_at
  order by p.created_at desc, p.internal_code;
end;
$$;

revoke all on function public.get_broker_compatible_properties() from public, anon, authenticated;
grant execute on function public.get_broker_compatible_properties() to authenticated;
