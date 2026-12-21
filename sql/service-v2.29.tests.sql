-- ════════════════════════════════════════════════════════════════════════════
--  Tests for server v2.29 (Neo Probe phase 2: Neo Forge over a probe, a probe
--  with no build). THROWAWAY database only (a copy of the live schema).
--    node tests/run.js zzz --sql sql/service-v2.29.tests.sql   (PGPORT, PGDATABASE)
--  Loads v2.28 if the copy does not have it yet. One transaction, rolled
--  back at the end. Made-up people only.
-- ════════════════════════════════════════════════════════════════════════════
\set QUIET on
set client_min_messages = warning;
begin;

create or replace function public._ok(p boolean, p_what text) returns void language plpgsql as $$
begin if p is distinct from true then raise exception 'FAIL: %', p_what; end if; end $$;

create or replace function public._t29(p_who text, p_sql text) returns text language plpgsql as $$
declare v_id uuid; v text;
begin
  if p_who = 'anon' then
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    set local role anon;
  else
    select id into v_id from public.profiles where email = p_who;
    perform set_config('request.jwt.claims', json_build_object('sub', v_id, 'email', p_who, 'role', 'authenticated')::text, true);
    set local role authenticated;
  end if;
  begin execute p_sql into v; exception when others then v := 'ERR: ' || sqlerrm; end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

create temp table p29 (email text, name text, tier int, qc text);
insert into p29 values ('lead29@t', 'Lead TwentyNine', 3, null), ('tech29@t', 'Tech TwentyNine', 2, 'tech'),
  ('tech29b@t', 'Othertech TwentyNine', 2, 'tech'), ('sales29@t', 'Sales TwentyNine', 1, null);
insert into auth.users (id) select md5(email)::uuid from p29;
insert into public.profiles (id, email, full_name, tier, active, is_staff) select md5(email)::uuid, email, name, tier, true, true from p29;
insert into public.module_access (profile_id, module, role) select md5(email)::uuid, 'qc', qc from p29 where qc is not null;
select set_config('neo.migrating', '1', true);
insert into public.tickets (id, type, customer_name, status, diagnostics, specs) values ('t29a', 'build', 'Open Build', 'qc_testing', '{}', '{}');
select set_config('neo.migrating', '', true);

\i sql/service-v2.28.sql
\i sql/service-v2.29.sql

create temp table k29 (k text, j jsonb);
insert into k29 select 'build', public._t29('anon', $$select public.probe_hello('{"pc":"PC-BUILD"}')::text$$)::jsonb;
insert into k29 select 'free',  public._t29('anon', $$select public.probe_hello('{"pc":"PC-FREE","cpu":"Ryzen 5 5600X"}')::text$$)::jsonb;

-- ── Neo Forge on a build's probe ───────────────────────────────────────────
select public._ok(public._t29('tech29@t', format($$select public.probe_pair(%L, 't29a')->>'status'$$, (select j->>'session_id' from k29 where k = 'build'))) = 'paired', 'paired with the build');
select public._ok(public._t29('tech29@t', format($$select (public.probe_send(%L, 'sys:forge-run', '{"testId":"cpu-p95-small","minutes":15}') > 0)::text$$, (select j->>'session_id' from k29 where k = 'build'))) = 'true', 'a Neo Forge test goes to the build''s probe');
select public._ok(public._t29('tech29@t', format($$select (public.probe_send(%L, 'sys:qc-idle-temps', '{"seconds":20}') > 0)::text$$, (select j->>'session_id' from k29 where k = 'build'))) = 'true', 'the idle-temperature check goes too');
select public._ok(public._t29('tech29@t', format($$select (public.probe_send(%L, 'sys:run-diagnostics') > 0)::text$$, (select j->>'session_id' from k29 where k = 'build'))) = 'true', 'the stability run still goes to a build''s probe');
select public._ok(public._t29('tech29@t', format($$select public.probe_send(%L, 'sys:print-pdf')::text$$, (select j->>'session_id' from k29 where k = 'build'))) like 'ERR: NEO_GATE%does not run%', 'still nothing off the list');

-- ── a probe with no build ──────────────────────────────────────────────────
select public._ok(public._t29('anon', format($$select public.probe_pair_free(%L)::text$$, (select j->>'session_id' from k29 where k = 'free'))) like 'ERR:%', 'anon cannot pair');
select public._ok(public._t29('sales29@t', format($$select public.probe_pair_free(%L)::text$$, (select j->>'session_id' from k29 where k = 'free'))) like 'ERR: NEO_DENIED%', 'no Builds role: refused');
select public._ok(public._t29('tech29@t', format($$select public.probe_pair_free(%L)->>'status'$$, (select j->>'session_id' from k29 where k = 'free'))) = 'paired', 'the technician connects it with no build');
select public._ok(public._t29('tech29@t', format($$select public.probe_pair_free(%L)::text$$, (select j->>'session_id' from k29 where k = 'free'))) like 'ERR: NEO_GATE%no longer waiting%', 'paired once only');
select public._ok((select status = 'paired' and ticket_id is null and paired_by_email = 'tech29@t' from public.probe_sessions where id = (select (j->>'session_id')::uuid from k29 where k = 'free')), 'paired with no build');
select public._ok(public._t29('tech29@t', format($$select public.probe_send(%L, 'sys:run-diagnostics')::text$$, (select j->>'session_id' from k29 where k = 'free'))) like 'ERR: NEO_GATE%needs a build%', 'no build: no stability run');
select public._ok(public._t29('tech29@t', format($$select (public.probe_send(%L, 'sys:forge-run', '{"testId":"gpu-fm-gl","minutes":5}') > 0)::text$$, (select j->>'session_id' from k29 where k = 'free'))) = 'true', 'no build: Neo Forge runs');
select public._ok(public._t29('tech29@t', format($$select (public.probe_send(%L, 'sys:detect-hw') > 0)::text$$, (select j->>'session_id' from k29 where k = 'free'))) = 'true', 'no build: the parts check runs');
select public._ok(public._t29('tech29b@t', format($$select public.probe_send(%L, 'sys:forge-run', '{}')::text$$, (select j->>'session_id' from k29 where k = 'free'))) like 'ERR: NEO_DENIED%', 'another technician cannot use it');
select public._ok(public._t29('lead29@t', format($$select (public.probe_send(%L, 'sys:forge-drives') > 0)::text$$, (select j->>'session_id' from k29 where k = 'free'))) = 'true', 'a Builds lead can');
select public._ok(public._t29('tech29@t', $$select (select count(*) from jsonb_array_elements(public.probe_mine()) x where x->>'ticket_id' is null)::text$$) = '1', 'the probe with no build is found again after a reload');
select public._ok(public._t29('anon', format($$select public.probe_poll(%L)->>'status' || '/' || coalesce(public.probe_poll(%L)->>'ticket_id', 'none')$$,
  (select j->>'token' from k29 where k = 'free'), (select j->>'token' from k29 where k = 'free'))) = 'paired/none', 'the probe hears it is paired with no build');

-- ── the rollback ───────────────────────────────────────────────────────────
\i sql/service-v2.29-rollback.sql
select public._ok(to_regprocedure('public.probe_pair_free(uuid)') is null and not ('sys:forge-run' = any (public._probe_channels())), 'the rollback is back at v2.28');
select public._ok(public._t29('tech29@t', format($$select public.probe_send(%L, 'sys:forge-run', '{}')::text$$, (select j->>'session_id' from k29 where k = 'build'))) like 'ERR: NEO_GATE%does not run%', 'after the rollback Forge is refused again');

rollback;
\echo 'v2.29 tests: all passed'
