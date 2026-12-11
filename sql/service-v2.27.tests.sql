-- ════════════════════════════════════════════════════════════════════════════
--  Tests for server v2.27 (testing a build again with the owner's approval).
--  THROWAWAY database only (a copy of the live schema, v2.27 not applied).
--    node tests/run.js zzz --sql sql/service-v2.27.tests.sql   (PGPORT, PGDATABASE)
--  One transaction, rolled back at the end; calls run as signed-in staff.
-- ════════════════════════════════════════════════════════════════════════════
\set QUIET on
set client_min_messages = warning;
begin;

create or replace function public._ok(p boolean, p_what text) returns void language plpgsql as $$
begin if p is distinct from true then raise exception 'FAIL: %', p_what; end if; end $$;

create or replace function public._t27(p_who text, p_sql text) returns text language plpgsql as $$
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

-- ── people and builds ──────────────────────────────────────────────────────
create temp table p27 (email text, name text, tier int, qc text);
insert into p27 values ('own27@t', 'Owner TwentySeven', 5, null), ('lead27@t', 'Lead TwentySeven', 3, null),
  ('tech27@t', 'Tech TwentySeven', 2, 'tech'), ('desk27@t', 'Desk TwentySeven', 2, 'desk'), ('sales27@t', 'Sales TwentySeven', 1, null);
insert into auth.users (id) select md5(email)::uuid from p27;
insert into public.profiles (id, email, full_name, tier, active, is_staff) select md5(email)::uuid, email, name, tier, true, true from p27;
insert into public.module_access (profile_id, module, role) select md5(email)::uuid, 'qc', qc from p27 where qc is not null;
select set_config('neo.migrating', '1', true);
insert into public.tickets (id, type, customer_name, status, completed_at, diagnostics, specs) values
  ('t27a', 'build', 'Finished Customer', 'completed', now(), '{"__stressSignedOff": true, "__stressRuns": 2, "__stressLog": [1, 2]}', '{}'),
  ('t27b', 'build', 'Open Customer', 'qc_testing', null, '{"__stressSignedOff": false}', '{}'),
  ('t27c', 'build', 'Delivered Customer', 'completed', now(), '{"__stressSignedOff": true}', '{}'),
  ('t27d', 'build', 'Active Signed', 'qc_testing', null, '{"__stressSignedOff": true}', '{}');
update public.tickets set handed_over_at = now() where id = 't27c';
select set_config('neo.migrating', '', true);

\i sql/service-v2.27.sql

-- ── asking ─────────────────────────────────────────────────────────────────
select public._ok(public._t27('sales27@t', $$select public.qc_retest_request('t27a', 'Failed on temperature')::text$$) like 'ERR: NEO_DENIED%', 'no Builds role: refused');
select public._ok(public._t27('tech27@t', $$select public.qc_retest_request('t27a', 'bad')::text$$) like 'ERR: NEO_GATE%why%', 'a reason is needed');
select public._ok(public._t27('tech27@t', $$select public.qc_retest_request('t27b', 'Failed on temperature')::text$$) like 'ERR: NEO_GATE%not signed off%', 'not signed off: refused');
select public._ok(public._t27('tech27@t', $$select public.qc_retest_request('t27c', 'Failed on temperature')::text$$) like 'ERR: NEO_GATE%handed over%', 'handed over: refused');
select public._ok(public._t27('tech27@t', $$select (public.qc_retest_request('t27a', '  CPU hit 98 C,   new paste applied ', 'failed')->'request'->>'reason')$$) = 'CPU hit 98 C, new paste applied', 'asked, reason tidied');
select public._ok(public._t27('desk27@t', $$select public.qc_retest_request('t27a', 'Another reason here')::text$$) like 'ERR: NEO_GATE%already waiting%', 'one waiting request per build');
select public._ok((select status = 'completed' and diagnostics->>'__stressSignedOff' = 'true' from public.tickets where id = 't27a'), 'nothing changes before approval');

-- ── what each person sees ──────────────────────────────────────────────────
select public._ok(public._t27('tech27@t', $$select (public.qc_retest_status('t27a')->'latest'->>'status') || '/' || (public.qc_retest_status('t27a')->'latest'->>'mine') || '/' || (public.qc_retest_status('t27a')->>'can_approve')$$) = 'pending/true/false', 'the asker sees it waiting');
select public._ok(public._t27('sales27@t', $$select public.qc_retest_status('t27a')::text$$) like 'ERR: NEO_DENIED%', 'no Builds role: cannot see');
select public._ok(public._t27('anon', $$select public.qc_retest_status('t27a')::text$$) like 'ERR:%', 'anon cannot see');
select public._ok(public._t27('tech27@t', $$select public.qc_retest_count()::text$$) = '0', 'technician gets no count');
select public._ok(public._t27('own27@t', $$select public.qc_retest_count()::text$$) = '1', 'owner sees 1 waiting');
select public._ok(public._t27('tech27@t', $$select public.qc_retest_requests()::text$$) like 'ERR: NEO_DENIED%', 'technician cannot list');
select public._ok(public._t27('own27@t', $$select (public.qc_retest_requests()->'pending'->0->>'customer') || '/' || (public.qc_retest_requests()->'pending'->0->>'code')$$) = 'Finished Customer/T27A', 'owner list has the build');

-- ── deciding ───────────────────────────────────────────────────────────────
create temp table q27 (k text, id bigint);
insert into q27 select 'a1', id from public.qc_retest_requests where ticket_id = 't27a' and status = 'pending';
select public._ok(public._t27('lead27@t', format($$select public.qc_retest_decide(%s, true)::text$$, (select id from q27 where k = 'a1'))) like 'ERR: NEO_DENIED%', 'a lead cannot approve');
select public._ok(public._t27('own27@t', format($$select (public.qc_retest_decide(%s, false, 'Paste change first')->'request'->>'status')$$, (select id from q27 where k = 'a1'))) = 'declined', 'owner declines');
select public._ok((select status = 'completed' and diagnostics->>'__stressSignedOff' = 'true' from public.tickets where id = 't27a'), 'declined: build unchanged');
select public._ok(public._t27('tech27@t', $$select (public.qc_retest_status('t27a')->'latest'->>'note')$$) = 'Paste change first', 'the asker sees the reason');
select public._ok(public._t27('tech27@t', $$select (public.qc_retest_request('t27a', 'Paste changed, test again', 'failed')->>'ok')$$) = 'true', 'asked again');
insert into q27 select 'a2', id from public.qc_retest_requests where ticket_id = 't27a' and status = 'pending';
select public._ok(public._t27('own27@t', format($$select (public.qc_retest_decide(%s, true)->'request'->>'status')$$, (select id from q27 where k = 'a2'))) = 'approved', 'owner approves');
select public._ok((select status = 'qc_testing' and completed_at is null and diagnostics->>'__stressSignedOff' = 'false'
                     and diagnostics->'__retest'->>'reason' = 'Paste changed, test again' and diagnostics->>'__stressRuns' = '2'
                     and jsonb_array_length(diagnostics->'__stressLog') = 2 from public.tickets where id = 't27a'), 'approved: back in QC, sign-off cleared, runs kept');
select public._ok(public._t27('own27@t', format($$select public.qc_retest_decide(%s, true)::text$$, (select id from q27 where k = 'a2'))) like 'ERR: NEO_GATE%not waiting%', 'decided once only');

-- An active build that was signed off: approved, it stays active, sign-off cleared.
select public._ok(public._t27('desk27@t', $$select (public.qc_retest_request('t27d', 'Fan noise, run again')->>'ok')$$) = 'true', 'desk asks for an active build');
insert into q27 select 'd', id from public.qc_retest_requests where ticket_id = 't27d' and status = 'pending';
select public._ok(public._t27('tech27@t', format($$select public.qc_retest_cancel(%s)::text$$, (select id from q27 where k = 'd'))) like 'ERR: NEO_DENIED%', 'only the asker takes it back');
select public._ok(public._t27('desk27@t', format($$select (public.qc_retest_cancel(%s)->>'ok')$$, (select id from q27 where k = 'd'))) = 'true', 'the asker takes it back');
select public._ok(public._t27('desk27@t', $$select (public.qc_retest_request('t27d', 'Fan noise, run again')->>'ok')$$) = 'true', 'asked again');
select public._ok(public._t27('own27@t', format($$select (public.qc_retest_decide(%s, true)->>'ok')$$, (select id from public.qc_retest_requests where ticket_id = 't27d' and status = 'pending'))) = 'true', 'approved');
select public._ok((select status = 'qc_testing' and diagnostics->>'__stressSignedOff' = 'false' from public.tickets where id = 't27d'), 'active build: sign-off cleared');

-- ── rollback and apply again ───────────────────────────────────────────────
\i sql/service-v2.27-rollback.sql
select public._ok(to_regclass('public.qc_retest_requests') is null and to_regprocedure('public.qc_retest_request(text,text,text)') is null, 'rollback drops it');
\i sql/service-v2.27.sql
select public._ok(to_regprocedure('public.qc_retest_decide(bigint,boolean,text)') is not null, 'applies again');

\echo 'v2.27 tests: all passed'
rollback;
