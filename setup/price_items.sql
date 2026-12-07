-- Tenant-changes price list (loaded from a private Excel; data is NOT kept in this repo)
-- Search: select * from price_search(array['פירוק','ריצוף'], 8);  returns price_now (12/2026, indexed by building-input index)
create table if not exists public.price_items(
 code text primary key, chapter text, subchapter text, descr text not null, unit text,
 price_2017 numeric, price_now numeric, grp text, page int,
 source text default 'מחירון דקל לשינויי דיירים 12/2017', price_month text default '2026-12',
 base_index numeric default 146.9853, cur_index numeric default 191.5741, updated_at timestamptz default now());
alter table public.price_items enable row level security;
drop policy if exists price_items_read on public.price_items;
create policy price_items_read on public.price_items for select to authenticated using (true);
create or replace function public.price_search(terms text[], n int default 8)
returns table(code text, chapter text, subchapter text, descr text, unit text, price_now numeric, price_month text, grp text, page int, hits int)
language sql stable as $f$
 select p.code,p.chapter,p.subchapter,p.descr,p.unit,p.price_now,p.price_month,p.grp,p.page,
  (select count(*)::int from unnest(terms) t where length(t)>1 and (p.descr ilike '%'||t||'%' or p.subchapter ilike '%'||t||'%' or p.chapter ilike '%'||t||'%')) as hits
 from public.price_items p
 where exists(select 1 from unnest(terms) t where length(t)>1 and (p.descr ilike '%'||t||'%' or p.subchapter ilike '%'||t||'%'))
 order by hits desc, (p.price_now<0), length(p.descr) limit greatest(1,least(n,30)) $f$;
grant execute on function public.price_search(text[],int) to authenticated;
