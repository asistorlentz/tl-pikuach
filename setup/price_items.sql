-- Dekel price lists for the pricing agent (data loaded from private files; data is NOT kept in this repo).
-- One table, several lists, told apart by src:
--   'tenant'      מחירון דקל לשינויי דיירים 12/2017   (base index 146.9853)
--   'contractor'  דקל - מאגר מחירי בניה ותשתיות 03/2019 – contractor cost, without main-contractor percentages (base index 150.9543)
--   later: 'renovation' (דקל - שיפוצים ובנייה)
-- price_now = price_base indexed by the residential building-input index (cur_index / base_index).
-- Search: select * from price_search(array['פירוק','ריצוף'], 8, array['tenant']);   sources null = all lists

create table if not exists public.price_items(
 code text not null, chapter text, subchapter text, descr text not null, unit text,
 price_2017 numeric, price_now numeric, grp text, page int,
 source text default 'מחירון דקל לשינויי דיירים 12/2017', price_month text default '2026-12',
 base_index numeric default 146.9853, cur_index numeric default 191.5741, updated_at timestamptz default now());

-- ---- migration from the tenant-only table (safe to run more than once) ----
alter table public.price_items add column if not exists src text not null default 'tenant';
alter table public.price_items add column if not exists price_base numeric;
update public.price_items set price_base = price_2017 where price_base is null and src = 'tenant';
-- the same code exists in more than one list (e.g. 04.010.0010), so the key is (src, code)
alter table public.price_items drop constraint if exists price_items_pkey;
alter table public.price_items add primary key (src, code);

-- fast "contains" search over 16k+ Hebrew rows
create extension if not exists pg_trgm;
create index if not exists price_items_descr_trgm on public.price_items using gin (descr gin_trgm_ops);
create index if not exists price_items_src on public.price_items (src);

alter table public.price_items enable row level security;
drop policy if exists price_items_read on public.price_items;
create policy price_items_read on public.price_items for select to authenticated using (true);

drop function if exists public.price_search(text[], int);
drop function if exists public.price_search(text[], int, text[]);
create or replace function public.price_search(terms text[], n int default 8, sources text[] default null)
returns table(src text, source text, code text, chapter text, subchapter text, descr text, unit text,
              price_now numeric, price_month text, grp text, page int, hits int)
language sql stable as $f$
 select p.src, p.source, p.code, p.chapter, p.subchapter, p.descr, p.unit, p.price_now, p.price_month, p.grp, p.page,
  (select count(*)::int from unnest(terms) t where length(t)>1 and (p.descr ilike '%'||t||'%' or p.subchapter ilike '%'||t||'%' or p.chapter ilike '%'||t||'%')) as hits
 from public.price_items p
 where (sources is null or cardinality(sources)=0 or p.src = any(sources))
   and exists(select 1 from unnest(terms) t where length(t)>1 and (p.descr ilike '%'||t||'%' or p.subchapter ilike '%'||t||'%'))
 order by hits desc, (p.price_now<0), length(p.descr) limit greatest(1,least(n,30)) $f$;
grant execute on function public.price_search(text[], int, text[]) to authenticated;

-- ---- loading the contractor list ----
-- Table editor → price_items → Import data from CSV → contractor_price_items.csv
-- (columns: src, code, chapter, subchapter, descr, unit, price_base, price_now, source, price_month, base_index, cur_index)
-- To reload: delete from public.price_items where src = 'contractor';  then import again.

-- ---- new index month (all lists at once) ----
-- update public.price_items set cur_index = <new value>, price_month = 'YYYY-MM',
--   price_now = round(price_base * <new value> / base_index, 2), updated_at = now();
