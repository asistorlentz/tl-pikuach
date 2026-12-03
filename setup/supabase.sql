-- T.L Engineering field app: shared documents for the inspectors (offline-first sync)
create table if not exists public.docs(
  coll text not null,
  id text not null,
  data jsonb not null,
  updated_at timestamptz not null default clock_timestamp(),
  updated_by uuid default auth.uid(),
  primary key (coll, id)
);
create index if not exists docs_updated_at on public.docs(updated_at);
create or replace function public.docs_touch() returns trigger language plpgsql as $$
begin new.updated_at := clock_timestamp(); new.updated_by := auth.uid(); return new; end $$;
drop trigger if exists docs_touch on public.docs;
create trigger docs_touch before insert or update on public.docs for each row execute function public.docs_touch();
alter table public.docs enable row level security;
drop policy if exists "inspectors read" on public.docs;
drop policy if exists "inspectors insert" on public.docs;
drop policy if exists "inspectors update" on public.docs;
create policy "inspectors read" on public.docs for select to authenticated using (true);
create policy "inspectors insert" on public.docs for insert to authenticated with check (true);
create policy "inspectors update" on public.docs for update to authenticated using (true) with check (true);
-- photos and PDFs: signed-in inspectors may upload into the existing public bucket
drop policy if exists "inspectors upload" on storage.objects;
drop policy if exists "inspectors overwrite" on storage.objects;
drop policy if exists "inspectors list" on storage.objects;
create policy "inspectors upload" on storage.objects for insert to authenticated with check (bucket_id = 'tl-reports');
create policy "inspectors overwrite" on storage.objects for update to authenticated using (bucket_id = 'tl-reports');
create policy "inspectors list" on storage.objects for select to authenticated using (bucket_id = 'tl-reports');
select 'ok' as result;
