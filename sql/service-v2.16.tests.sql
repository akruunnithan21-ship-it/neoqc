-- ════════════════════════════════════════════════════════════════════════════
--  Tests for server v2.16 (customer questions). THROWAWAY database only:
--    psql -v ON_ERROR_STOP=1 -f sql/service-v2.16.tests.sql
-- ════════════════════════════════════════════════════════════════════════════
\set QUIET on
do $$ begin
  if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'profiles') then
    raise exception 'This database already has a profiles table: the tests refuse to run here.';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end $$;
grant usage on schema public to anon, authenticated;
create table public.profiles (email text primary key, full_name text, roles jsonb);
create table public.service_jobs (id text primary key, public_code text, stage text);
create table public.rma_cases (id text primary key, public_code text, stage text);
insert into public.profiles values ('aparna@t', 'Aparna', '{"service":1,"rma":1}'), ('svc@t', 'Svc', '{"service":2}'), ('rma@t', 'Rma', '{"rma":1}'), ('none@t', 'None', '{}');
insert into public.service_jobs values ('j1', 'NT-1', 'diagnosing'), ('j2', 'NT-2', 'closed');
insert into public.rma_cases values ('u1', 'RM-1', 'with_vendor');
create function public._who() returns text language sql stable as $$ select current_setting('t.who', true) $$;
create function public._neo_me() returns public.profiles language plpgsql stable security definer as $$
declare v public.profiles; begin
  select * into v from public.profiles where email = public._who();
  if not found then raise exception 'NEO_DENIED: sign in'; end if; return v; end $$;
create function public.has_module(m text, r text) returns boolean language sql stable security definer as
  $$ select coalesce((select (roles ->> m)::int from public.profiles where email = public._who()), 0) >= 1 $$;
create function public.svc_reader() returns boolean language sql stable security definer as $$ select public.has_module('service','desk') $$;
create function public.rma_reader() returns boolean language sql stable security definer as $$ select public.has_module('rma','desk') $$;
create publication supabase_realtime;

\ir service-v2.16.sql

create function public._refused(p_sql text, p_like text) returns void language plpgsql as $$
declare v_msg text; begin
  begin execute p_sql; exception when others then v_msg := sqlerrm; end;
  if v_msg is null or v_msg not like p_like then raise exception 'expected "%", got "%" from %', p_like, v_msg, p_sql; end if;
end $$;

do $$
declare r jsonb; r2 jsonb; q bigint; n int;
begin
  perform set_config('t.who', '', true);
  perform public._refused($q$select public.care_ask('{"kind":"service","ref_id":"j1","question":"x"}')$q$, 'NEO_DENIED%');
  perform set_config('t.who', 'none@t', true);
  perform public._refused($q$select public.care_ask('{"kind":"service","ref_id":"j1","question":"x"}')$q$, 'NEO_DENIED%');
  perform set_config('t.who', 'rma@t', true);
  perform public._refused($q$select public.care_ask('{"kind":"service","ref_id":"j1","question":"x"}')$q$, 'NEO_DENIED%');

  perform set_config('t.who', 'aparna@t', true);
  r := public.care_ask('{"kind":"service","ref_id":"j1","question":"  Is the data safe? ","asked_by_email":"boss@t","code":"X","answer":"yes","status":"answered"}');
  if r ->> 'question' <> 'Is the data safe?' or r ->> 'asked_by_email' <> 'aparna@t' or r ->> 'code' <> 'NT-1' or r ->> 'status' <> 'open' or r ->> 'answer' is not null then raise exception 'ask: %', r; end if;
  q := (r ->> 'id')::bigint;
  r := public.care_ask('{"kind":"rma","ref_id":"u1","question":"When?"}');
  if r ->> 'code' <> 'RM-1' then raise exception 'rma code'; end if;
  perform public._refused($q$select public.care_ask(null)$q$, 'NEO_GATE%');
  perform public._refused($q$select public.care_ask('[]')$q$, 'NEO_GATE%');
  perform public._refused($q$select public.care_ask('{"kind":"build","ref_id":"j1","question":"x"}')$q$, 'NEO_GATE%');
  perform public._refused($q$select public.care_ask('{"kind":"service","ref_id":"j1","question":"   "}')$q$, 'NEO_GATE%');
  perform public._refused(format($q$select public.care_ask('{"kind":"service","ref_id":"j1","question":"%s"}')$q$, repeat('x', 501)), 'NEO_GATE%');
  perform public._refused($q$select public.care_ask('{"kind":"service","ref_id":"zz","question":"x"}')$q$, 'NEO_GATE: That ticket no longer%');
  perform public._refused($q$select public.care_ask('{"kind":"service","ref_id":"j2","question":"x"}')$q$, 'NEO_GATE: That ticket is closed%');
  perform public._refused($q$select public.care_ask('{"kind":"service","ref_id":"j1","question":"x","client_request_id":"nope"}')$q$, 'NEO_GATE%');
  r  := public.care_ask('{"kind":"service","ref_id":"j1","question":"once","client_request_id":"11111111-1111-1111-1111-111111111111"}');
  r2 := public.care_ask('{"kind":"service","ref_id":"j1","question":"twice","client_request_id":"11111111-1111-1111-1111-111111111111"}');
  if r ->> 'id' <> r2 ->> 'id' or r2 ->> 'question' <> 'once' then raise exception 'idempotency'; end if;
  perform set_config('t.who', 'svc@t', true);
  perform public._refused($q$select public.care_ask('{"kind":"service","ref_id":"j1","question":"x","client_request_id":"11111111-1111-1111-1111-111111111111"}')$q$, 'NEO_GATE%someone else%');

  -- answering
  perform public._refused(format('select public.care_answer(%s, %L)', q, '  '), 'NEO_GATE%');
  perform public._refused('select public.care_answer(999, ''x'')', 'NEO_GATE%');
  perform public._refused(format('select public.care_answer(%s, %L)', q, repeat('x', 1001)), 'NEO_GATE%');
  r := public.care_answer(q, ' Yes, the drive was not touched. ');
  if r ->> 'answer' <> 'Yes, the drive was not touched.' or r ->> 'status' <> 'answered' or r ->> 'answered_by_name' <> 'Svc' or r ->> 'answered_at' is null then raise exception 'answer: %', r; end if;
  r := public.care_answer(q, 'Yes. Backed up too.');
  if r ->> 'answer' <> 'Yes. Backed up too.' then raise exception 'correction'; end if;
  perform public._refused(format('select public.care_answer(%s, null, true)', q), 'NEO_GATE%already%');
  r := public.care_answer((select id from public.customer_questions where question = 'once'), null, true);
  if r ->> 'status' <> 'closed' then raise exception 'close'; end if;
  perform set_config('t.who', 'rma@t', true);
  perform public._refused(format('select public.care_answer(%s, %L)', q, 'x'), 'NEO_DENIED%');
  select count(*) into n from public.customer_questions; if n <> 3 then raise exception 'rows %', n; end if;
end $$;

set role authenticated;
do $$
declare n int; ok boolean;
begin
  perform set_config('t.who', 'aparna@t', true); select count(*) into n from public.customer_questions; if n <> 3 then raise exception 'aparna reads %', n; end if;
  perform set_config('t.who', 'svc@t', true); select count(*) into n from public.customer_questions where kind = 'rma'; if n <> 0 then raise exception 'service reads rma'; end if;
  perform set_config('t.who', 'none@t', true); select count(*) into n from public.customer_questions; if n <> 0 then raise exception 'none reads %', n; end if;
  ok := false; begin insert into public.customer_questions (kind, ref_id, question, asked_by_email) values ('service','j1','x','x'); exception when insufficient_privilege then ok := true; end; if not ok then raise exception 'insert'; end if;
  ok := false; begin update public.customer_questions set answer = 'x'; exception when insufficient_privilege then ok := true; end; if not ok then raise exception 'update'; end if;
  ok := false; begin delete from public.customer_questions; exception when insufficient_privilege then ok := true; end; if not ok then raise exception 'delete'; end if;
end $$;
reset role;
set role anon;
do $$ declare ok boolean := false; begin
  begin perform 1 from public.customer_questions; exception when insufficient_privilege then ok := true; end; if not ok then raise exception 'anon reads'; end if;
  ok := false; begin perform public.care_ask('{}'); exception when insufficient_privilege then ok := true; end; if not ok then raise exception 'anon asks'; end if;
  ok := false; begin perform public.care_answer(1, 'x'); exception when insufficient_privilege then ok := true; end; if not ok then raise exception 'anon answers'; end if;
end $$;
reset role;
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'customer_questions') then raise exception 'realtime'; end if;
end $$;

\ir service-v2.16-rollback.sql
do $$ begin
  if to_regclass('public.customer_questions') is not null or to_regprocedure('public.care_ask(jsonb)') is not null then raise exception 'rollback left something'; end if;
end $$;
\echo 'OK service-v2.16: all checks passed, rollback clean'
