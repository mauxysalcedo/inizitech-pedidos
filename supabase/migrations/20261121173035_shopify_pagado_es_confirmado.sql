-- Un pedido de Shopify pagado con Bold queda "confirmado" (igual que cuando ella marca Pagado)
create or replace function public.marcar_pagado_shopify(p_shopify_id text)
returns void
language sql
security definer
set search_path to 'public'
as $$
  update pedidos
     set estado_pago = 'pagado',
         estado = case when estado = 'pendiente' then 'confirmado' else estado end
   where shopify_order_id = p_shopify_id
     and (estado_pago <> 'pagado' or estado = 'pendiente');
$$;
revoke all on function public.marcar_pagado_shopify(text) from public, anon, authenticated;
grant execute on function public.marcar_pagado_shopify(text) to service_role;

-- En registrar_pedido_shopify: si llega ya pagado, el estado es 'confirmado'
do $$
declare def text;
begin
  select pg_get_functiondef('public.registrar_pedido_shopify(jsonb)'::regprocedure) into def;
  def := replace(def,
    $r$          v_forma,
          'pendiente',
          case when p->>'financial_status' = 'paid' then 'pagado' else 'pendiente' end,$r$,
    $r$          v_forma,
          case when p->>'financial_status' = 'paid' then 'confirmado' else 'pendiente' end,
          case when p->>'financial_status' = 'paid' then 'pagado' else 'pendiente' end,$r$);
  if position('then ''confirmado'' else ''pendiente'' end' in def) = 0 then
    raise exception 'no se encontró el texto a reemplazar';
  end if;
  execute def;
end $$;
