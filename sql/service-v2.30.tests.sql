-- ════════════════════════════════════════════════════════════════════════════
--  Tests for server v2.30 (Neo Probe phase 3: case ports over a probe). THROWAWAY database only (a copy of the live schema).
--    node tests/run.js zzz --sql sql/service-v2.30.tests.sql   (PGPORT, PGDATABASE)
--  Loads v2.28 and v2.29 first. One transaction, rolled
--  back at the end. Made-up people only.
-- ════════════════════════════════════════════════════════════════════════════
\set QUIET on
set client_min_messages = warning;
begin;

create or replace function public._ok(p boolean, p_what text) returns void language plpgsql as $$
begin if p is distinct from true then raise exception 'FAIL: %', p_what; end if; end $$;

create or replace function public._t30(p_who text, p_sql text) returns text language plpgsql as $$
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

create temp table p30 (email text, name text, tier int, qc text);
insert into p30 values ('lead30@t', 'Lead Thirty', 3, null), ('tech30@t', 'Tech Thirty', 2, 'tech'),
  ('tech30b@t', 'Othertech Thirty', 2, 'tech'), ('sales30@t', 'Sales Thirty', 1, null);
insert into auth.users (id) select md5(email)::uuid from p30;
insert into public.profiles (id, email, full_name, tier, active, is_staff) select md5(email)::uuid, email, name, tier, true, true from p30;
insert into public.module_access (profile_id, module, role) select md5(email)::uuid, 'qc', qc from p30 where qc is not null;
select set_config('neo.migrating', '1', true);
insert into public.tickets (id, type, customer_name, status, diagnostics, specs) values ('t30a', 'build', 'Open Build', 'qc_testing', '{}', '{}');
select set_config('neo.migrating', '', true);

\i sql/service-v2.28.sql
\i sql/service-v2.29.sql
-- (line endings aside: a Windows checkout has CRLF in some files and not in others)
create temp table before30 as select replace(pg_get_functiondef('public.probe_send(uuid,text,jsonb)'::regprocedure), chr(13), '') as send, public._probe_channels() as ch;
\i sql/service-v2.30.sql

create temp table k30 (k text, j jsonb);
insert into k30 select 'build', public._t30('anon', $$select public.probe_hello('{"pc":"PC-BUILD"}')::text$$)::jsonb;
insert into k30 select 'free',  public._t30('anon', $$select public.probe_hello('{"pc":"PC-FREE"}')::text$$)::jsonb;
select public._ok(public._t30('tech30@t', format($$select public.probe_pair(%L, 't30a')->>'status'$$, (select j->>'session_id' from k30 where k = 'build'))) = 'paired', 'paired with the build');
select public._ok(public._t30('tech30@t', format($$select public.probe_pair_free(%L)->>'status'$$, (select j->>'session_id' from k30 where k = 'free'))) = 'paired', 'paired with no build');

-- ── a build's probe ────────────────────────────────────────────────────────
select public._ok(public._t30('tech30@t', format($$select (public.probe_send(%L, 'probe:port-test', '{"portId":"p1","label":"Front USB-A #1","type":"usb-a"}') > 0)::text$$, (select j->>'session_id' from k30 where k = 'build'))) = 'true', 'a port test goes to the build''s probe');
select public._ok(public._t30('tech30@t', format($$select (public.probe_send(%L, 'probe:port-continue') > 0)::text$$, (select j->>'session_id' from k30 where k = 'build'))) = 'true', 'Continue goes too');
select public._ok(public._t30('tech30@t', format($$select (public.probe_send(%L, 'probe:port-cancel') > 0)::text$$, (select j->>'session_id' from k30 where k = 'build'))) = 'true', 'Cancel goes too');
select public._ok(public._t30('tech30b@t', format($$select public.probe_send(%L, 'probe:port-continue')::text$$, (select j->>'session_id' from k30 where k = 'build'))) like 'ERR: NEO_DENIED%', 'another technician cannot press Continue');
select public._ok(public._t30('sales30@t', format($$select public.probe_send(%L, 'probe:port-test')::text$$, (select j->>'session_id' from k30 where k = 'build'))) like 'ERR: NEO_DENIED%', 'no Builds role: refused');
select public._ok(public._t30('tech30@t', format($$select (public.probe_send(%L, 'sys:run-diagnostics') > 0)::text$$, (select j->>'session_id' from k30 where k = 'build'))) = 'true', 'the stability run still goes');
select public._ok(public._t30('tech30@t', format($$select public.probe_send(%L, 'sys:port-iotest')::text$$, (select j->>'session_id' from k30 where k = 'build'))) like 'ERR: NEO_GATE%does not run%', 'the drive-write call itself is never reachable');
select public._ok((select string_agg(c->>'channel', ',' order by (c->>'id')::bigint) from jsonb_array_elements(public._t30('anon', format($$select (public.probe_poll(%L)->'commands')::text$$, (select j->>'token' from k30 where k = 'build')))::jsonb) c)
  = 'probe:port-test,probe:port-continue,probe:port-cancel,sys:run-diagnostics', 'the probe gets them in order');

-- ── a probe with no build ──────────────────────────────────────────────────
select public._ok(public._t30('tech30@t', format($$select public.probe_send(%L, 'probe:port-test', '{}')::text$$, (select j->>'session_id' from k30 where k = 'free'))) like 'ERR: NEO_GATE%certified on a build%', 'no build: no port test');
select public._ok(public._t30('tech30@t', format($$select public.probe_send(%L, 'sys:run-diagnostics')::text$$, (select j->>'session_id' from k30 where k = 'free'))) like 'ERR: NEO_GATE%needs a build%', 'no build: still no stability run');
select public._ok(public._t30('tech30@t', format($$select (public.probe_send(%L, 'sys:forge-run', '{}') > 0)::text$$, (select j->>'session_id' from k30 where k = 'free'))) = 'true', 'no build: Neo Forge still runs');

-- ── the rollback ───────────────────────────────────────────────────────────
\i sql/service-v2.30-rollback.sql
select public._ok((select send = replace(pg_get_functiondef('public.probe_send(uuid,text,jsonb)'::regprocedure), chr(13), '') and ch = public._probe_channels() from before30), 'the rollback is exactly v2.29 again');
select public._ok(public._t30('tech30@t', format($$select public.probe_send(%L, 'probe:port-test', '{}')::text$$, (select j->>'session_id' from k30 where k = 'build'))) like 'ERR: NEO_GATE%does not run%', 'after the rollback a port test is refused');

rollback;
\echo 'v2.30 tests: all passed'
