-- agent Q&A bank: every question answered by the central agent (app "שאל שאלה" now; other platforms later)
create table if not exists public.agent_qa(
 id uuid primary key default gen_random_uuid(), created_at timestamptz default now(),
 source text default 'app', thread_id text, user_email text, user_name text,
 q text, answer text, prices jsonb, clauses jsonb, thumbs jsonb, files jsonb, ctx jsonb,
 model text, ms int, tags text[], approved boolean default false, note text);
create index if not exists agent_qa_created on public.agent_qa(created_at desc);
alter table public.agent_qa enable row level security;
drop policy if exists agent_qa_read on public.agent_qa;
create policy agent_qa_read on public.agent_qa for select to authenticated using (true);
drop policy if exists agent_qa_ins on public.agent_qa;
create policy agent_qa_ins on public.agent_qa for insert to authenticated with check (true);
drop policy if exists agent_qa_upd on public.agent_qa;
create policy agent_qa_upd on public.agent_qa for update to authenticated using (true) with check (true);
create or replace function public.qa_search(terms text[], n int default 5)
returns table(id uuid, created_at timestamptz, q text, answer text, approved boolean, hits int)
language sql stable as $f$
 select a.id,a.created_at,a.q,a.answer,a.approved,
  (select count(*)::int from unnest(terms) t where length(t)>1 and (a.q ilike '%'||t||'%' or a.answer ilike '%'||t||'%')) hits
 from public.agent_qa a
 where exists(select 1 from unnest(terms) t where length(t)>1 and a.q ilike '%'||t||'%')
 order by a.approved desc, hits desc, a.created_at desc limit greatest(1,least(n,20)) $f$;
grant execute on function public.qa_search(text[],int) to authenticated;
select 'QA_OK' as m;
