-- private key/value store used only by edge functions (service role); no client access
create table if not exists public.app_secrets (k text primary key, v text not null default '');
alter table public.app_secrets enable row level security;
revoke all on public.app_secrets from anon, authenticated;
