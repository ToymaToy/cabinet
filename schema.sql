-- ToymaToy: структура базы Supabase (Postgres).
-- Данные лежат в резервных копиях: таблица backups и файл из «Скачать копию базы» в профиле.
create table public.team (id text primary key, phone text not null, data jsonb not null default '{}'::jsonb, updated_at timestamptz not null default now());
create table public.vendors (id text primary key, phone text not null default '', data jsonb not null default '{}'::jsonb, updated_at timestamptz not null default now());
create table public.weddings (id text primary key, date date, phone_groom text not null default '', phone_bride text not null default '', data jsonb not null default '{}'::jsonb, updated_at timestamptz not null default now());
create table public.tg_users (tg_id bigint primary key, phone text not null, first_name text, started_at timestamptz not null default now());
create table public.sent_log (key text primary key, sent_at timestamptz not null default now());
create table public.app_secrets (k text primary key, v text not null);
create table public.backups (day date primary key, data jsonb not null, created_at timestamptz not null default now());
alter table public.team enable row level security;
alter table public.vendors enable row level security;
alter table public.weddings enable row level security;
alter table public.tg_users enable row level security;
alter table public.sent_log enable row level security;
alter table public.app_secrets enable row level security;
alter table public.backups enable row level security;
-- Политик нет специально: читать и писать может только сервер (Edge Function tt) с service role.

create or replace function public.tt_backup() returns void language plpgsql security definer set search_path = public as $$
begin
  insert into public.backups(day, data)
  values ((now() at time zone 'Asia/Tashkent')::date, jsonb_build_object(
    'team', coalesce((select jsonb_agg(to_jsonb(t)) from public.team t), '[]'::jsonb),
    'vendors', coalesce((select jsonb_agg(to_jsonb(v)) from public.vendors v), '[]'::jsonb),
    'weddings', coalesce((select jsonb_agg(to_jsonb(w)) from public.weddings w), '[]'::jsonb),
    'tg_users', coalesce((select jsonb_agg(to_jsonb(u)) from public.tg_users u), '[]'::jsonb)))
  on conflict (day) do update set data = excluded.data, created_at = now();
  delete from public.backups where day < (now() at time zone 'Asia/Tashkent')::date - 30;
end $$;

-- Расписание (расширения pg_cron и pg_net):
-- select cron.schedule('tt-backup', '0 21 * * *', 'select public.tt_backup();');   -- 02:00 Ташкент
-- select cron.schedule('tt-morning', '0 3 * * *', $$ select net.http_post(
--   url := 'https://<PROJECT>.supabase.co/functions/v1/tt/cron',
--   headers := jsonb_build_object('Content-Type','application/json','x-cron-key',(select v from public.app_secrets where k='cron')),
--   body := '{}'::jsonb) $$);                                                        -- 08:00 Ташкент
-- Хранилище: бакет media (публичный, лимит 15 МБ), бакет files (закрытый, для копий базы).
