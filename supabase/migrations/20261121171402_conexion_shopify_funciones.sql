create or replace function public.registrar_pedido_shopify(p jsonb)
returns text
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_shopify_id text := p->>'id';
  v_existente  text;
  v_tel_raw    text;
  v_digitos    text;
  v_celular    text;
  v_nombre     text;
  v_email      text;
  v_ship       jsonb := coalesce(p->'shipping_address', p->'billing_address', '{}'::jsonb);
  v_cliente_id uuid;
  v_pedido_id  uuid;
  v_numero     text;
  v_codigo     text;
  v_gateways   text := lower(coalesce((p->'payment_gateway_names')::text, ''));
  v_forma      text;
  v_envio      integer := 0;
  v_envio_tit  text;
  v_item       jsonb;
  v_prod_id    uuid;
  v_sin_enlace text := '';
  v_notas      text;
begin
  if v_shopify_id is null then
    raise exception 'pedido sin id';
  end if;

  -- No guardar dos veces el mismo pedido (Shopify puede reenviar el aviso)
  select numero into v_existente from pedidos where shopify_order_id = v_shopify_id;
  if v_existente is not null then
    return v_existente;
  end if;

  -- Celular en formato +57XXXXXXXXXX
  v_tel_raw := coalesce(nullif(v_ship->>'phone',''), nullif(p->>'phone',''),
                        nullif(p->'customer'->>'phone',''), nullif(p->'billing_address'->>'phone',''));
  v_digitos := regexp_replace(coalesce(v_tel_raw,''), '\D', '', 'g');
  if length(v_digitos) = 10 then
    v_celular := '+57' || v_digitos;
  elsif length(v_digitos) = 12 and left(v_digitos, 2) = '57' then
    v_celular := '+' || v_digitos;
  else
    raise exception 'pedido % sin celular valido (%)', p->>'name', coalesce(v_tel_raw, 'vacio');
  end if;

  v_nombre := nullif(trim(coalesce(v_ship->>'first_name','') || ' ' || coalesce(v_ship->>'last_name','')), '');
  if v_nombre is null then
    v_nombre := nullif(trim(coalesce(p->'customer'->>'first_name','') || ' ' || coalesce(p->'customer'->>'last_name','')), '');
  end if;
  v_nombre := coalesce(v_nombre, 'Cliente Shopify');

  v_email := lower(nullif(p->>'email',''));
  if v_email is not null and v_email !~ '^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$' then
    v_email := null;
  end if;

  -- Cliente: si ya existe por celular se reutiliza; solo se completan datos vacíos
  insert into clientes (nombre, celular, email, municipio, origen, autoriza_datos, fecha_autorizacion)
  values (v_nombre, v_celular, v_email, nullif(v_ship->>'city',''), 'shopify',
          coalesce((p->>'buyer_accepts_marketing')::boolean, false),
          case when coalesce((p->>'buyer_accepts_marketing')::boolean, false) then now() end)
  on conflict (celular) do update
     set email     = coalesce(clientes.email, excluded.email),
         municipio = coalesce(clientes.municipio, excluded.municipio)
  returning id into v_cliente_id;

  -- Código de descuento (solo si existe en la tabla de códigos)
  select c.codigo into v_codigo
    from codigos_descuento c
   where upper(c.codigo) = upper(p->'discount_codes'->0->>'code');

  -- Forma de pago: efectivo al recibir = 'contado'; pagos en línea = 'bold'
  if v_gateways ~ '(cash|contra|efectivo|manual)' then
    v_forma := 'contado';
  else
    v_forma := 'bold';
  end if;

  select coalesce(sum(round((s->>'price')::numeric)), 0)::integer,
         string_agg(s->>'title', ', ')
    into v_envio, v_envio_tit
    from jsonb_array_elements(coalesce(p->'shipping_lines', '[]'::jsonb)) s;

  v_notas := 'Pedido Shopify ' || coalesce(p->>'name', v_shopify_id)
             || coalesce(' · Envío: ' || v_envio_tit, '')
             || coalesce(' · Nota del cliente: ' || nullif(p->>'note',''), '');

  insert into pedidos (cliente_id, subtotal, descuento, codigo_descuento, costo_envio, total,
                       forma_pago, estado, estado_pago, entrega, municipio_entrega, direccion_entrega,
                       notas, canal, shopify_order_id)
  values (v_cliente_id,
          round(coalesce((p->>'total_line_items_price')::numeric, (p->>'subtotal_price')::numeric, 0))::integer,
          round(coalesce((p->>'total_discounts')::numeric, 0))::integer,
          v_codigo,
          v_envio,
          round(coalesce((p->>'total_price')::numeric, 0))::integer,
          v_forma,
          'pendiente',
          case when p->>'financial_status' = 'paid' then 'pagado' else 'pendiente' end,
          'domicilio',
          nullif(v_ship->>'city',''),
          nullif(trim(coalesce(v_ship->>'address1','') || ' ' || coalesce(v_ship->>'address2','')), ''),
          v_notas,
          'shopify',
          v_shopify_id)
  returning id, numero into v_pedido_id, v_numero;

  for v_item in select * from jsonb_array_elements(coalesce(p->'line_items', '[]'::jsonb)) loop
    select id into v_prod_id from productos where shopify_product_id = v_item->>'product_id';
    if v_prod_id is null then
      v_sin_enlace := v_sin_enlace || ' · Sin enlazar: ' || (v_item->>'quantity') || 'x ' || coalesce(v_item->>'title','?');
    else
      insert into detalle_pedido (pedido_id, producto_id, nombre_producto, cantidad, precio_unitario, especificaciones)
      values (v_pedido_id, v_prod_id,
              coalesce(v_item->>'title', 'Producto'),
              greatest(coalesce((v_item->>'quantity')::integer, 1), 1),
              round(coalesce((v_item->>'price')::numeric, 0))::integer,
              case when coalesce(v_item->>'variant_title','') in ('', 'Default Title') then '{}'::jsonb
                   else jsonb_build_object('variante', v_item->>'variant_title') end);
    end if;
  end loop;

  if v_sin_enlace <> '' then
    update pedidos set notas = notas || v_sin_enlace where id = v_pedido_id;
  end if;

  return v_numero;
end;
$$;

create or replace function public.marcar_pagado_shopify(p_shopify_id text)
returns void
language sql
security definer
set search_path to 'public'
as $$
  update pedidos set estado_pago = 'pagado'
   where shopify_order_id = p_shopify_id and estado_pago <> 'pagado';
$$;

-- Solo el servidor (service_role) puede usar estas funciones
revoke all on function public.registrar_pedido_shopify(jsonb) from public, anon, authenticated;
revoke all on function public.marcar_pagado_shopify(text) from public, anon, authenticated;
grant execute on function public.registrar_pedido_shopify(jsonb) to service_role;
grant execute on function public.marcar_pagado_shopify(text) to service_role;
