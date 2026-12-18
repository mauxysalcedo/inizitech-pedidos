-- Aviso a Telegram de cada pedido nuevo: el disparador llama a la función alerta-pedido.
create extension if not exists pg_net;

create or replace function public.avisar_pedido_nuevo()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform net.http_post(
    url := 'https://wzodisidcsvbsbdyzkty.supabase.co/functions/v1/alerta-pedido',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := jsonb_build_object('id', new.id)
  );
  return new;
end
$$;

create trigger trg_alerta_pedido
  after insert on public.pedidos
  for each row execute function public.avisar_pedido_nuevo();
