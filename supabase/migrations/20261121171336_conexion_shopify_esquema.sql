-- Nuevos valores permitidos (se conservan todos los existentes)
alter table public.clientes drop constraint clientes_origen_check;
alter table public.clientes add constraint clientes_origen_check
  check (origen = any (array['pagina','formulario','google_forms','agente','manual','shopify']));

alter table public.pedidos drop constraint pedidos_canal_check;
alter table public.pedidos add constraint pedidos_canal_check
  check (canal = any (array['pagina','web','agente_whatsapp','agente_instagram','manual','shopify']));

alter table public.pedidos drop constraint pedidos_forma_pago_check;
alter table public.pedidos add constraint pedidos_forma_pago_check
  check (forma_pago = any (array['contado','transferencia','sistecredito','bold']));

-- Enlaces con Shopify
alter table public.pedidos add column if not exists shopify_order_id text unique;
comment on column public.pedidos.shopify_order_id is 'ID del pedido en Shopify; evita guardar el mismo pedido dos veces.';

alter table public.productos add column if not exists shopify_product_id text unique;
comment on column public.productos.shopify_product_id is 'ID del producto en la tienda Shopify (tzsafm-de).';

-- Reloj S12 Max (existe en Shopify, no estaba aquí). Oculto en la página de pedidos.
insert into public.productos (slug, nombre, categoria, precio, opciones, es_combo, destacado, activo, orden)
values ('reloj-s12-max', 'Reloj S12 Max', 'relojes', 65000,
        '[{"clave":"color","etiqueta":"Color del reloj","obligatoria":true}]'::jsonb,
        false, false, false, 205)
on conflict (slug) do nothing;

update public.productos p set shopify_product_id = m.sid
from (values
  ('combo-full','15503424094317'),
  ('combo-2-airpods-cargador','15503424061549'),
  ('combo-airpods-reloj','15503424028781'),
  ('combo-2-relojes','15503423963245'),
  ('combo-flash-2-airpods','15503423930477'),
  ('fundas','15503423897709'),
  ('power-bank-pb-610','15503423832173'),
  ('cable-usbc-11','15503423766637'),
  ('cable-usbc-original','15503423733869'),
  ('cable-lightning-original','15503423701101'),
  ('cable-lightning','15503423635565'),
  ('cubo-25w-original','15503423570029'),
  ('cubo-25w-11','15503423537261'),
  ('cargador-original-20-25','15503423471725'),
  ('cargador-20w','15503423438957'),
  ('microfono-iman','15503423340653'),
  ('reloj-s12-max','15503423307885'),
  ('watch-ultra-8','15503423275117'),
  ('airpods-4','15503423242349'),
  ('airpods-pro-3','15503423176813'),
  ('airpods-pro','15503423144045'),
  ('airpods-pro-2','15503423078509')
) as m(slug, sid)
where p.slug = m.slug;
