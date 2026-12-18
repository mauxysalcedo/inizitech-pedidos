-- Esquema aparte, NO expuesto por la API (PostgREST solo expone public/graphql_public).
create schema if not exists reportes;
revoke all on schema reportes from public;
comment on schema reportes is 'Vistas de solo totales para reportes externos (n8n). Sin datos personales.';

-- Resumen de la semana anterior (lunes 00:00 a domingo 23:59, hora Colombia).
-- Venta = pedido con estado confirmado o entregado, por fecha de creación (misma regla que resumen_ventas).
create or replace view reportes.ventas_semana_anterior as
with rango as (
  select date_trunc('week', now() at time zone 'America/Bogota') - interval '7 days' as ini_local,
         date_trunc('week', now() at time zone 'America/Bogota')                     as fin_local
),
ventas as (
  select p.id, p.total
  from public.pedidos p, rango r
  where p.estado in ('confirmado', 'entregado')
    and p.creado_en >= (r.ini_local at time zone 'America/Bogota')
    and p.creado_en <  (r.fin_local at time zone 'America/Bogota')
),
top as (
  select d.nombre_producto, sum(d.cantidad)::int as unidades
  from public.detalle_pedido d
  join ventas v on v.id = d.pedido_id
  group by d.nombre_producto
  order by sum(d.cantidad) desc, sum(d.cantidad * d.precio_unitario) desc, d.nombre_producto
  limit 1
)
select
  r.ini_local::date                                   as semana_inicio,
  (r.fin_local - interval '1 day')::date              as semana_fin,
  (select count(*) from ventas)::int                  as pedidos,
  (select coalesce(sum(total), 0) from ventas)::bigint as total_vendido,
  (select nombre_producto from top)                   as producto_top,
  (select unidades from top)                          as producto_top_unidades
from rango r;

comment on view reportes.ventas_semana_anterior is
  'Totales de la semana anterior (lun-dom, America/Bogota). Venta = estado confirmado o entregado. Solo totales, sin datos de clientes. Lo lee n8n con el usuario n8n_reportes.';

revoke all on reportes.ventas_semana_anterior from public;

-- Usuario de solo lectura para n8n. Se crea SIN contraseña (no puede entrar hasta que Mauxy la ponga).
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'n8n_reportes') then
    create role n8n_reportes with login nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls connection limit 3;
  end if;
end $$;

comment on role n8n_reportes is 'n8n local: solo lee reportes.ventas_semana_anterior.';

grant usage  on schema reportes to n8n_reportes;
grant select on reportes.ventas_semana_anterior to n8n_reportes;

alter role n8n_reportes set default_transaction_read_only = on;
alter role n8n_reportes set statement_timeout = '15s';
alter role n8n_reportes set idle_in_transaction_session_timeout = '30s';
alter role n8n_reportes set search_path = reportes;
