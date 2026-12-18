create table if not exists public.garantias (
  id uuid primary key default gen_random_uuid(),
  pedido_id uuid not null references public.pedidos(id) on delete restrict,
  numero_pedido text not null,
  falla text not null check (length(trim(falla)) > 0),
  estado text not null default 'abierta' check (estado in ('abierta','resuelta')),
  solucion text,
  creado_en timestamptz not null default now(),
  resuelto_en timestamptz
);
comment on table public.garantias is 'Reclamos de garantía (12 días por fallas de fábrica). Se registran desde el bot de Telegram.';
create index if not exists garantias_estado_idx on public.garantias (estado, creado_en);

-- Solo el servidor (bot) puede leer/escribir: RLS activo y sin políticas públicas
alter table public.garantias enable row level security;
revoke all on public.garantias from anon, authenticated;
