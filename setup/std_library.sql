-- Standards citation library (private: readable by signed-in users only).
-- Data (clause texts) is NOT stored in this public repo; it is imported via the Supabase dashboard.
create table if not exists public.std_clauses (
  id text primary key,
  std text not null,
  part text default '',
  year int,
  std_title text,
  clause text,
  title text,
  body text not null,
  normative boolean default true,
  created_at timestamptz default now()
);
alter table public.std_clauses enable row level security;
drop policy if exists "std read for signed-in" on public.std_clauses;
create policy "std read for signed-in" on public.std_clauses for select to authenticated using (true);
revoke all on public.std_clauses from anon;

-- Search: terms matched as substrings; ranked by how many terms hit, then by rarity (idf) with title weight.
create or replace function public.std_search(terms text[], n int default 8)
returns table(id text, std text, part text, year int, std_title text, clause text, title text, body text, normative boolean, score int)
language sql stable security invoker set search_path = public as $f$
  with t as (select distinct x as term from unnest(terms) x where length(x) >= 2),
  tot as (select greatest(count(*),1)::float as n from public.std_clauses),
  df as (select t.term, greatest(1, (select count(*) from public.std_clauses c
           where c.title ilike '%'||t.term||'%' or c.body ilike '%'||t.term||'%'))::float as d from t),
  s as (
    select c.id, c.std, c.part, c.year, c.std_title, c.clause, c.title, c.body, c.normative,
      (select count(*) from df where c.title ilike '%'||df.term||'%' or c.body ilike '%'||df.term||'%') as hits,
      (select coalesce(sum(ln(1 + (select n from tot)/df.d) *
          ((case when c.title ilike '%'||df.term||'%' then 2 else 0 end) +
           (case when c.body  ilike '%'||df.term||'%' then 1 else 0 end))), 0) from df) as w
    from public.std_clauses c
  )
  select s.id, s.std, s.part, s.year, s.std_title, s.clause, s.title, s.body, s.normative, round(s.w*100)::int
  from s where s.hits > 0
  order by s.hits desc, s.w desc, s.normative desc, s.id
  limit greatest(1, least(n, 20));
$f$;
revoke execute on function public.std_search(text[], int) from anon, public;
grant execute on function public.std_search(text[], int) to authenticated;

-- Standards catalog (numbers and names only, from the SII price list; no texts) – lets the agent name the relevant standard
-- when the library has no clause. Data imported via the dashboard, not stored here.
create table if not exists public.std_catalog (
  code text primary key, num text not null, part text default '', title text not null, kinds text[] default '{}', created_at timestamptz default now());
alter table public.std_catalog enable row level security;
drop policy if exists "catalog read for signed-in" on public.std_catalog;
create policy "catalog read for signed-in" on public.std_catalog for select to authenticated using (true);
revoke all on public.std_catalog from anon;
create or replace function public.std_catalog_search(terms text[], n int default 10)
returns table(code text, num text, part text, title text, in_library boolean, hits int)
language sql stable security invoker set search_path = public as $f$
  with t as (select distinct x as term from unnest(terms) x where length(x) >= 2),
  s as (
    select c.code, c.num, c.part, c.title,
      (select count(*) from t where c.title ilike '%'||t.term||'%' or c.num = t.term
         or ('ת"י '||c.num) = t.term or (c.num||'-'||c.part) = t.term)::int as hits
    from public.std_catalog c)
  select s.code, s.num, s.part, s.title,
    exists(select 1 from public.std_clauses x where x.std = s.num and (s.part = '' or x.part = s.part or x.part like s.part||'.%')) as in_library,
    s.hits
  from s where s.hits > 0
  order by s.hits desc, length(s.title), s.num::int, s.part
  limit greatest(1, least(n, 25));
$f$;
revoke execute on function public.std_catalog_search(text[], int) from anon, public;
grant execute on function public.std_catalog_search(text[], int) to authenticated;
