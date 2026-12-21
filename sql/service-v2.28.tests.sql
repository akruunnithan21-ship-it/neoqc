-- ════════════════════════════════════════════════════════════════════════════
--  Tests for server v2.28 (Neo Probe relay).
--  THROWAWAY database only (a copy of the live schema, v2.28 not applied).
--    node tests/run.js zzz --sql sql/service-v2.28.tests.sql   (PGPORT, PGDATABASE)
--  One transaction, rolled back at the end. Made-up people only.
-- ════════════════════════════════════════════════════════════════════════════
\set QUIET on
set client_min_messages = warning;
begin;

create or replace function public._ok(p boolean, p_what text) returns void language plpgsql as $$
begin if p is distinct from true then raise exception 'FAIL: %', p_what; end if; end $$;

-- Run p_sql as a made-up person ('anon' = the probe, not signed in).
create or replace function public._t28(p_who text, p_sql text) returns text language plpgsql as $$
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
create temp table p28 (email text, name text, tier int, qc text);
insert into p28 values ('lead28@t', 'Lead TwentyEight', 3, null), ('tech28@t', 'Tech TwentyEight', 2, 'tech'),
  ('tech28b@t', 'Othertech TwentyEight', 2, 'tech'), ('desk28@t', 'Desk TwentyEight', 2, 'desk'), ('sales28@t', 'Sales TwentyEight', 1, null);
insert into auth.users (id) select md5(email)::uuid from p28;
insert into public.profiles (id, email, full_name, tier, active, is_staff) select md5(email)::uuid, email, name, tier, true, true from p28;
insert into public.module_access (profile_id, module, role) select md5(email)::uuid, 'qc', qc from p28 where qc is not null;
select set_config('neo.migrating', '1', true);
insert into public.tickets (id, type, customer_name, status, completed_at, diagnostics, specs) values
  ('t28a', 'build', 'Open Build', 'qc_testing', null, '{}', '{}'),
  ('t28b', 'build', 'Finished Build', 'completed', now(), '{}', '{}'),
  ('t28c', 'build', 'Delivered Build', 'qc_testing', null, '{}', '{}'),
  ('t28d', 'service', 'Service Job', 'in_progress', null, '{}', '{}'),
  ('t28e', 'build', 'Second Build', 'qc_testing', null, '{}', '{}');
update public.tickets set handed_over_at = now() where id = 't28c';
select set_config('neo.migrating', '', true);

\i sql/service-v2.28.sql

-- ── the probe says hello (not signed in) ───────────────────────────────────
create temp table k28 (k text, j jsonb);
insert into k28 select 'a', public._t28('anon', $$select public.probe_hello('{"pc":"PC-A","cpu":"Ryzen 5 7600","gpu":"RTX 4060","secret":"x","ram":"32 GB"}')::text$$)::jsonb;
select public._ok((select j->>'code' ~ '^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{6}$' and length(j->>'token') = 64 from k28 where k = 'a'), 'hello gives a 6-character code and a 64-character token');
select public._ok((select device = '{"pc":"PC-A","cpu":"Ryzen 5 7600","gpu":"RTX 4060","ram":"32 GB"}'::jsonb from public.probe_sessions where id = (select (j->>'session_id')::uuid from k28 where k = 'a')), 'only the known PC details are kept');
select public._ok((select token_hash <> (select j->>'token' from k28 where k = 'a') from public.probe_sessions where id = (select (j->>'session_id')::uuid from k28 where k = 'a')), 'the token is stored only as a hash');
select public._ok(public._t28('anon', $$select public.probe_hello('"just text"')::text$$) like 'ERR: NEO_GATE%', 'hello needs PC details');
select public._ok(public._t28('anon', format($$select public.probe_hello(%L)::text$$, json_build_object('cpu', repeat('x', 9000))::text)) like 'ERR: NEO_GATE%', 'over 8 KB of details: refused');
insert into k28 select 'long', public._t28('anon', $$select public.probe_hello(('{"pc":"PC-L","cpu":"' || repeat('y', 500) || '"}')::jsonb)::text$$)::jsonb;
select public._ok((select length(device->>'cpu') = 160 from public.probe_sessions where id = (select (j->>'session_id')::uuid from k28 where k = 'long')), 'a long value is cut to 160 characters');

-- ── what anon cannot reach ─────────────────────────────────────────────────
select public._ok(public._t28('anon', $$select count(*)::text from public.probe_sessions$$) like 'ERR:%', 'anon cannot read the sessions table');
select public._ok(public._t28('anon', $$select count(*)::text from public.probe_events$$) like 'ERR:%', 'anon cannot read the events table');
select public._ok(public._t28('tech28@t', $$select count(*)::text from public.probe_commands$$) like 'ERR:%', 'staff cannot read the commands table directly');
select public._ok(public._t28('anon', $$select public.probe_waiting()::text$$) like 'ERR:%', 'anon cannot list probes');
select public._ok(public._t28('anon', format($$select public.probe_pair(%L, 't28a')::text$$, (select j->>'session_id' from k28 where k = 'a'))) like 'ERR:%', 'anon cannot pair');
select public._ok(public._t28('anon', $$select public._probe_by_token('x')::text$$) like 'ERR:%', 'the helpers are closed');

-- ── a waiting probe ────────────────────────────────────────────────────────
select public._ok(public._t28('anon', $$select public.probe_poll('not-a-token')::text$$) like 'ERR: NEO_GATE%not known%', 'a wrong token is refused');
select public._ok(public._t28('anon', format($$select public.probe_poll(%L)->>'status'$$, (select j->>'token' from k28 where k = 'a'))) = 'waiting', 'poll: waiting');
select public._ok(public._t28('sales28@t', $$select public.probe_waiting()::text$$) like 'ERR: NEO_DENIED%', 'no Builds role: cannot list probes');
select public._ok(public._t28('desk28@t', format($$select (public.probe_waiting() @> jsonb_build_array(jsonb_build_object('code', %L)))::text$$, (select j->>'code' from k28 where k = 'a'))) = 'true', 'the Builds desk sees the waiting probe');
select public._ok(public._t28('tech28@t', format($$select public.probe_send(%L, 'sys:detect-hw')::text$$, (select j->>'session_id' from k28 where k = 'a'))) like 'ERR: NEO_GATE%not connected%', 'no commands before pairing');

-- ── pairing rules ──────────────────────────────────────────────────────────
select public._ok(public._t28('sales28@t', format($$select public.probe_pair(%L, 't28a')::text$$, (select j->>'session_id' from k28 where k = 'a'))) like 'ERR: NEO_DENIED%', 'no Builds role: cannot pair');
select public._ok(public._t28('tech28@t', format($$select public.probe_pair(%L, 't28b')::text$$, (select j->>'session_id' from k28 where k = 'a'))) like 'ERR: NEO_GATE%finished%', 'a finished build: refused');
select public._ok(public._t28('tech28@t', format($$select public.probe_pair(%L, 't28c')::text$$, (select j->>'session_id' from k28 where k = 'a'))) like 'ERR: NEO_GATE%handed over%', 'a handed-over build: refused');
select public._ok(public._t28('tech28@t', format($$select public.probe_pair(%L, 't28d')::text$$, (select j->>'session_id' from k28 where k = 'a'))) like 'ERR: NEO_GATE%Only a build%', 'not a build: refused');
select public._ok(public._t28('tech28@t', format($$select public.probe_pair(%L, 'nope')::text$$, (select j->>'session_id' from k28 where k = 'a'))) like 'ERR: NEO_GATE%no longer exists%', 'no such build: refused');
select public._ok(public._t28('tech28@t', format($$select public.probe_pair(%L, 't28a')->>'status'$$, (select j->>'session_id' from k28 where k = 'a'))) = 'paired', 'the technician pairs it with the open build');
select public._ok(public._t28('tech28@t', format($$select public.probe_pair(%L, 't28a')::text$$, (select j->>'session_id' from k28 where k = 'a'))) like 'ERR: NEO_GATE%no longer waiting%', 'paired once only');
select public._ok((select status = 'paired' and paired_by_email = 'tech28@t' and expires_at > now() + interval '3 hours' from public.probe_sessions where id = (select (j->>'session_id')::uuid from k28 where k = 'a')), 'paired for four hours');
insert into k28 select 'b', public._t28('anon', $$select public.probe_hello('{"pc":"PC-B"}')::text$$)::jsonb;
select public._ok(public._t28('desk28@t', format($$select public.probe_pair(%L, 't28a')::text$$, (select j->>'session_id' from k28 where k = 'b'))) like 'ERR: NEO_GATE%Another probe%', 'one probe per build');
select public._ok(public._t28('anon', format($$select public.probe_poll(%L)->>'paired_by'$$, (select j->>'token' from k28 where k = 'a'))) = 'Tech TwentyEight', 'the probe hears who connected it');

-- ── who may send, and what ─────────────────────────────────────────────────
select public._ok(public._t28('tech28b@t', format($$select public.probe_send(%L, 'sys:detect-hw')::text$$, (select j->>'session_id' from k28 where k = 'a'))) like 'ERR: NEO_DENIED%', 'another technician cannot use it');
select public._ok(public._t28('tech28b@t', format($$select public.probe_feed(%L)::text$$, (select j->>'session_id' from k28 where k = 'a'))) like 'ERR: NEO_DENIED%', 'another technician cannot read it');
select public._ok(public._t28('tech28@t', format($$select public.probe_send(%L, 'sys:print-pdf')::text$$, (select j->>'session_id' from k28 where k = 'a'))) like 'ERR: NEO_GATE%does not run%', 'a channel off the allowlist: refused');
select public._ok(public._t28('tech28@t', format($$select public.probe_send(%L, 'sys:run-diagnostics', %L)::text$$, (select j->>'session_id' from k28 where k = 'a'), json_build_object('x', repeat('z', 70000))::text)) like 'ERR: NEO_GATE%Too much%', 'over 64 KB of arguments: refused');
select public._ok(public._t28('lead28@t', format($$select (public.probe_send(%L, 'diag:active-run') > 0)::text$$, (select j->>'session_id' from k28 where k = 'a'))) = 'true', 'a Builds lead may use it');

-- ── a command, there and back ──────────────────────────────────────────────
create temp table c28 (k text, id bigint);
insert into c28 select 'hw', public._t28('tech28@t', format($$select public.probe_send(%L, 'sys:detect-hw')::text$$, (select j->>'session_id' from k28 where k = 'a')))::bigint;
select public._ok(public._t28('anon', format($$select (public.probe_poll(%L)->'commands') @> jsonb_build_array(jsonb_build_object('id', %s, 'channel', 'sys:detect-hw'))$$,
  (select j->>'token' from k28 where k = 'a'), (select id from c28 where k = 'hw')))::text = 'true', 'the probe picks the command up');
select public._ok(public._t28('anon', format($$select jsonb_array_length(public.probe_poll(%L)->'commands')::text$$, (select j->>'token' from k28 where k = 'a'))) = '0', 'each command is handed out once');
select public._ok(public._t28('anon', format($$select public.probe_done(%L, %s, '{"cpu":"Ryzen 5 7600"}')->>'ok'$$, (select j->>'token' from k28 where k = 'a'), (select id from c28 where k = 'hw'))) = 'true', 'the probe answers');
select public._ok(public._t28('anon', format($$select public.probe_done(%L, %s, '{"cpu":"changed"}')->>'again'$$, (select j->>'token' from k28 where k = 'a'), (select id from c28 where k = 'hw'))) = 'true', 'the same answer again is accepted');
select public._ok(public._t28('tech28@t', format($$select (public.probe_feed(%L, 0, array[%s]::bigint[])->'commands'->0->'result'->>'cpu') || '/' || (public.probe_feed(%L, 0, array[%s]::bigint[])->'commands'->0->>'status')$$,
  (select j->>'session_id' from k28 where k = 'a'), (select id from c28 where k = 'hw'), (select j->>'session_id' from k28 where k = 'a'), (select id from c28 where k = 'hw'))) = 'Ryzen 5 7600/done', 'the lead reads the first answer');
select public._ok(public._t28('anon', format($$select public.probe_done(%L, %s, '{}')::text$$, (select j->>'token' from k28 where k = 'b'), (select id from c28 where k = 'hw'))) like 'ERR: NEO_GATE%not for this probe%', 'another probe cannot answer it');
select public._ok(public._t28('anon', format($$select public.probe_done(%L, %s, %L)::text$$, (select j->>'token' from k28 where k = 'a'), (select id from c28 where k = 'hw'),
  json_build_object('big', repeat('q', 4200000))::text)) like 'ERR: NEO_GATE%too large%', 'over 4 MB of answer: refused');

-- ── live events ────────────────────────────────────────────────────────────
select public._ok(public._t28('anon', format($$select public.probe_post(%L, '[{"ch":"sys:diag-log","payload":"Cinebench starting"}]')->>'ok'$$, (select j->>'token' from k28 where k = 'a'))) = 'true', 'the probe posts events');
select public._ok(public._t28('anon', format($$select public.probe_post(%L, %L)::text$$, (select j->>'token' from k28 where k = 'a'), json_build_array(repeat('e', 270000))::text)) like 'ERR: NEO_GATE%too much%', 'over 256 KB at once: refused');
select public._ok(public._t28('tech28@t', format($$select public.probe_feed(%L, 0)->'events'->0->'items'->0->>'payload'$$, (select j->>'session_id' from k28 where k = 'a'))) = 'Cinebench starting', 'the lead reads the events');
select public._ok(public._t28('tech28@t', format($$select jsonb_array_length(public.probe_feed(%L, %s)->'events')::text$$, (select j->>'session_id' from k28 where k = 'a'),
  (select max(id) from public.probe_events))) = '0', 'nothing new after the last event');
select public._ok(public._t28('tech28@t', format($$select (public.probe_feed(%L, 0)->>'last_event_id')$$, (select j->>'session_id' from k28 where k = 'a')))::bigint
  = (select max(id) from public.probe_events where session_id = (select (j->>'session_id')::uuid from k28 where k = 'a')), 'the feed says where the newest event is');

-- ── mine, close ────────────────────────────────────────────────────────────
select public._ok(public._t28('tech28@t', $$select (public.probe_mine()->0->>'ticket_id')$$) = 't28a', 'the technician finds the probe again after a reload');
select public._ok(public._t28('desk28@t', $$select jsonb_array_length(public.probe_mine())::text$$) = '0', 'someone else has none');
insert into c28 select 'q', public._t28('tech28@t', format($$select public.probe_send(%L, 'sys:check-win')::text$$, (select j->>'session_id' from k28 where k = 'a')))::bigint;
select public._ok(public._t28('tech28b@t', format($$select public.probe_close(%L)::text$$, (select j->>'session_id' from k28 where k = 'a'))) like 'ERR: NEO_DENIED%', 'another technician cannot disconnect it');
select public._ok(public._t28('tech28@t', format($$select public.probe_close(%L)->>'ok'$$, (select j->>'session_id' from k28 where k = 'a'))) = 'true', 'the technician disconnects');
select public._ok((select status = 'failed' from public.probe_commands where id = (select id from c28 where k = 'q')), 'a command never picked up is marked failed');
select public._ok(public._t28('anon', format($$select public.probe_poll(%L)->>'status'$$, (select j->>'token' from k28 where k = 'a'))) = 'closed', 'the probe hears it was disconnected');
select public._ok(public._t28('tech28@t', format($$select public.probe_send(%L, 'sys:detect-hw')::text$$, (select j->>'session_id' from k28 where k = 'a'))) like 'ERR: NEO_GATE%', 'no commands after closing');
select public._ok(public._t28('anon', format($$select public.probe_post(%L, '[]')::text$$, (select j->>'token' from k28 where k = 'a'))) like 'ERR: NEO_GATE%ended%', 'no events after closing');
-- the build is free again for a new probe
select public._ok(public._t28('tech28@t', format($$select public.probe_pair(%L, 't28a')->>'status'$$, (select j->>'session_id' from k28 where k = 'b'))) = 'paired', 'after closing, another probe can be paired');
select public._ok(public._t28('anon', format($$select public.probe_bye(%L)->>'ok'$$, (select j->>'token' from k28 where k = 'b'))) = 'true', 'the probe says goodbye');
select public._ok((select status = 'closed' from public.probe_sessions where id = (select (j->>'session_id')::uuid from k28 where k = 'b')), 'goodbye closes it');

-- ── expiry, the limit, clean-up ────────────────────────────────────────────
insert into k28 select 'c', public._t28('anon', $$select public.probe_hello('{"pc":"PC-C"}')::text$$)::jsonb;
update public.probe_sessions set expires_at = now() - interval '1 minute' where id = (select (j->>'session_id')::uuid from k28 where k = 'c');
select public._ok(public._t28('anon', format($$select public.probe_poll(%L)->>'status'$$, (select j->>'token' from k28 where k = 'c'))) = 'expired', 'past its time a session is expired');
select public._ok(public._t28('tech28@t', format($$select public.probe_pair(%L, 't28e')::text$$, (select j->>'session_id' from k28 where k = 'c'))) like 'ERR: NEO_GATE%no longer waiting%', 'an expired probe cannot be paired');
insert into public.probe_sessions (code, token_hash, status, created_at, closed_at, expires_at)
values ('ZZZZZ2', 'old-hash', 'closed', now() - interval '9 days', now() - interval '8 days', now() - interval '8 days');
insert into k28 select 'e', public._t28('anon', $$select public.probe_hello('{"pc":"PC-E"}')::text$$)::jsonb;
select public._ok(not exists (select 1 from public.probe_sessions where token_hash = 'old-hash'), 'a session closed over a week ago is cleaned up');
insert into public.probe_sessions (code, token_hash, created_at)
select 'QA' || substr('ABCDEFGHJKMNPQRSTUVWXYZ23456789', 1 + g / 31, 1) || substr('ABCDEFGHJKMNPQRSTUVWXYZ23456789', 1 + g % 31, 1) || 'ZZ',
       'h' || g, now() from generate_series(1, 30) g;
select public._ok(public._t28('anon', $$select public.probe_hello('{"pc":"PC-D"}')::text$$) like 'ERR: NEO_GATE%Too many%', 'at most 30 new probes in 10 minutes');

-- ── grants, once more from outside ─────────────────────────────────────────
select public._ok(has_function_privilege('anon', 'public.probe_poll(text)', 'execute') and not has_function_privilege('anon', 'public.probe_send(uuid,text,jsonb)', 'execute')
  and not has_function_privilege('authenticated', 'public.probe_hello(jsonb)', 'execute'), 'each side calls only its own functions');

-- ── the rollback ───────────────────────────────────────────────────────────
\i sql/service-v2.28-rollback.sql
select public._ok(to_regclass('public.probe_sessions') is null and to_regprocedure('public.probe_hello(jsonb)') is null, 'the rollback removes it all');

rollback;
\echo 'v2.28 tests: all passed'
