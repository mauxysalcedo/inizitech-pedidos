-- Vuelve a programar los recordatorios con 30 s de tiempo de espera (antes se cortaban).
select cron.schedule(
  'recordatorio-cumpleanos',
  '0 12 * * *',
  $$
  select net.http_post(
    url := 'https://wzodisidcsvbsbdyzkty.supabase.co/functions/v1/cumpleanos-diario',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  )
  $$
);

select cron.schedule(
  'recordatorio-pendientes',
  '5 12 * * *',
  $$
  select net.http_post(
    url := 'https://wzodisidcsvbsbdyzkty.supabase.co/functions/v1/recordatorio-pendientes',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  )
  $$
);
