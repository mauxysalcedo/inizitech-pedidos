-- Segunda versión del reporte semanal para n8n (solo cuenta pedidos pagados).
-- Ni anon ni authenticated pueden leer esta vista (revisado el 18/12/2026).
CREATE ROLE n8n_weekly_report_reader LOGIN NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION;

CREATE OR REPLACE VIEW public.reporte_semanal_ventas AS
WITH semana AS (
  SELECT (date_trunc('week', timezone('America/Bogota', now()))::date - 7) AS inicio,
         date_trunc('week', timezone('America/Bogota', now()))::date AS fin_exclusivo
), pedidos_validos AS (
  SELECT p.id, p.total
  FROM public.pedidos p CROSS JOIN semana s
  WHERE p.creado_en >= (s.inicio::timestamp AT TIME ZONE 'America/Bogota')
    AND p.creado_en < (s.fin_exclusivo::timestamp AT TIME ZONE 'America/Bogota')
    AND p.estado IN ('confirmado', 'entregado')
    AND p.estado_pago = 'pagado'
), resumen AS (
  SELECT count(*)::integer AS numero_pedidos,
         coalesce(sum(total), 0)::bigint AS total_vendido
  FROM pedidos_validos
), productos AS (
  SELECT d.nombre_producto, sum(d.cantidad)::bigint AS unidades
  FROM public.detalle_pedido d JOIN pedidos_validos pv ON pv.id=d.pedido_id
  GROUP BY d.nombre_producto
), producto_top AS (
  SELECT nombre_producto, unidades FROM productos
  ORDER BY unidades DESC, nombre_producto ASC LIMIT 1
)
SELECT s.inicio AS semana_inicio, (s.fin_exclusivo - 1) AS semana_fin,
       r.numero_pedidos, r.total_vendido,
       pt.nombre_producto AS producto_mas_vendido,
       coalesce(pt.unidades, 0)::bigint AS unidades_producto_mas_vendido
FROM semana s CROSS JOIN resumen r LEFT JOIN producto_top pt ON true;

REVOKE ALL ON SCHEMA public FROM n8n_weekly_report_reader;
GRANT USAGE ON SCHEMA public TO n8n_weekly_report_reader;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM n8n_weekly_report_reader;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM n8n_weekly_report_reader;
GRANT SELECT ON public.reporte_semanal_ventas TO n8n_weekly_report_reader;
GRANT CONNECT ON DATABASE postgres TO n8n_weekly_report_reader;
