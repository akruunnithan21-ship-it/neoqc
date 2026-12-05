-- ════════════════════════════════════════════════════════════════════════════
--  Tests for server v2.20. THROWAWAY database only: a copy of the live schema
--  without rows, v2.20 NOT yet applied:
--    psql -v ON_ERROR_STOP=1 -f sql/service-v2.20.tests.sql
-- ════════════════════════════════════════════════════════════════════════════
\set QUIET on
set client_min_messages = warning;
do $$ begin
  if exists (select 1 from public.profiles) or exists (select 1 from public.tickets) then
    raise exception 'This database has rows: the tests refuse to run here.';
  end if;
end $$;

create function public._as(p_email text) returns void language plpgsql as $$
declare v public.profiles; begin
  select * into v from public.profiles where email = p_email;
  perform set_config('request.jwt.claims', case when v.id is null then '{}' else json_build_object('sub', v.id, 'email', v.email, 'role', 'authenticated')::text end, true);
end $$;
create function public._refused(p_sql text, p_like text) returns void language plpgsql as $$
declare v_msg text; begin
  begin execute p_sql; exception when others then v_msg := sqlerrm; end;
  if v_msg is null or v_msg not like p_like then raise exception 'expected "%", got "%" from %', p_like, v_msg, p_sql; end if;
end $$;
create function public._ok(p boolean, p_what text) returns void language plpgsql as $$ begin if p is distinct from true then raise exception 'FAIL: %', p_what; end if; end $$;

do $$
declare r record;
begin
  for r in select * from (values ('owner@t', 'Owner', 5), ('lead@t', 'Lead', 4), ('tech@t', 'Tech', 2), ('sales@t', 'Sales', 1), ('gone@t', 'Gone', 2)) x(e, n, t) loop
    insert into auth.users values (gen_random_uuid());
    insert into public.profiles (id, email, full_name, tier, active, is_staff)
    select u.id, r.e, r.n, r.t, true, true from auth.users u where not exists (select 1 from public.profiles p where p.id = u.id) limit 1;
  end loop;
  update public.profiles set active = false where email = 'gone@t';
  insert into public.tickets (id, created_at, type, customer_name, status) values ('t_1', now(), 'build', 'Arun', 'building');
end $$;

\ir service-v2.20.sql

-- ── notes ────────────────────────────────────────────────────────────────────
do $$
declare n jsonb; v_id bigint;
begin
  perform public._as('nobody@t');
  perform public._refused($q$select public.build_notes_for('t_1')$q$, 'NEO_DENIED%');
  perform public._as('gone@t');
  perform public._refused($q$select public.build_note_add('t_1', 'hello')$q$, 'NEO_DENIED%');

  perform public._as('tech@t');
  perform public._ok(jsonb_array_length(public.build_notes_for('t_1')) = 0, 'no notes yet');
  perform public._refused($q$select public.build_note_add('t_1', '   ')$q$, 'NEO_GATE: Write the note first.');
  perform public._refused(format('select public.build_note_add(%L, %L)', 't_1', repeat('x', 2001)), 'NEO_GATE: Keep a note under 2000%');
  perform public._refused($q$select public.build_note_add('t_nope', 'hello')$q$, 'NEO_STALE%');
  n := public.build_note_add('t_1', '  GPU box was dented, customer told.  ');
  v_id := (n ->> 'id')::bigint;
  perform public._ok(n ->> 'body' = 'GPU box was dented, customer told.' and n ->> 'author_name' = 'Tech' and (n ->> 'mine')::boolean, 'a note is added, trimmed, with its writer');
  perform public.build_note_add('t_1', 'Second note');

  perform public._as('sales@t');
  n := public.build_notes_for('t_1');
  perform public._ok(jsonb_array_length(n) = 2 and n -> 0 ->> 'body' like 'GPU box%' and not (n -> 0 ->> 'mine')::boolean and not (n -> 0 ->> 'can_delete')::boolean, 'others read them, oldest first, and cannot remove them');
  perform public._refused(format('select public.build_note_delete(%s)', v_id), 'NEO_DENIED%');

  perform public._as('tech@t');
  perform public._ok((public.build_notes_for('t_1') -> 0 ->> 'can_delete')::boolean, 'the writer may take it back');
  update public.build_notes set created_at = now() - interval '20 minutes' where id = v_id;
  perform public._ok(not (public.build_notes_for('t_1') -> 0 ->> 'can_delete')::boolean, '... but not after 15 minutes');
  perform public._refused(format('select public.build_note_delete(%s)', v_id), 'NEO_DENIED%');

  perform public._as('owner@t');
  perform public._ok((public.build_notes_for('t_1') -> 0 ->> 'can_delete')::boolean, 'the owner may remove any');
  perform public.build_note_delete(v_id);
  perform public._ok(jsonb_array_length(public.build_notes_for('t_1')) = 1, 'removed');
  perform public._refused(format('select public.build_note_delete(%s)', v_id), 'NEO_STALE%');

  -- straight from the table: nothing
  perform set_config('role', 'authenticated', true);
  perform public._refused($q$select count(*) from public.build_notes$q$, '%permission denied%');
  perform public._refused($q$insert into public.build_notes (ticket_id, body, author_email) values ('t_1', 'x', 'x')$q$, '%permission denied%');
  perform set_config('role', 'postgres', true);
end $$;
reset role;

-- a build that is deleted takes its notes with it
do $$ begin
  delete from public.tickets where id = 't_1';
  perform public._ok(not exists (select 1 from public.build_notes), 'notes go with their build');
end $$;

-- ── crash reports ────────────────────────────────────────────────────────────
do $$
declare l jsonb;
begin
  perform public._as('nobody@t');
  perform public._refused($q$select public.app_crash_report('{"id":"cr_1","kind":"window-crashed"}')$q$, 'NEO_DENIED%');
  perform public._as('tech@t');
  perform public._refused($q$select public.app_crash_report('{"kind":"window-crashed"}')$q$, 'NEO_GATE: Not a crash report.');
  perform public._refused($q$select public.app_crash_report('[1]')$q$, 'NEO_GATE: Not a crash report.');
  perform public._refused(format('select public.app_crash_report(%L::jsonb)', jsonb_build_object('id', 'cr_big', 'pad', repeat('x', 70000))), 'NEO_GATE: That crash report is too large.');
  perform public.app_crash_report('{"id":"cr_1","at":"2026-12-04T10:00:00Z","kind":"window-crashed","reason":"oom","version":"1.21.0","pc":"BENCH-1","activity":"Screen: client-console · Stress test stability, Cinebench","memory":{"freeMB":900,"totalMB":32000},"windowsEvents":[{"id":2004,"source":"Microsoft-Windows-Resource-Exhaustion-Detector","text":"low memory"}]}');
  perform public.app_crash_report('{"id":"cr_1","at":"2026-12-04T10:00:00Z","kind":"window-crashed"}');   -- sent twice: kept once
  perform public.app_crash_report('{"id":"cr_2","at":"not a date","kind":"app-stopped"}');
  perform public._ok((select count(*) from public.app_crash_reports) = 2, 'kept once each');
  perform public._ok((select reported_by from public.app_crash_reports where report_id = 'cr_1') = 'tech@t', 'who sent it');
  perform public._refused($q$select public.app_crash_reports_list()$q$, 'NEO_DENIED%');
  perform public._as('lead@t');
  l := public.app_crash_reports_list();
  perform public._ok(jsonb_array_length(l) = 2, 'leads read them');
  perform public._ok((select x ->> 'reason' from jsonb_array_elements(l) x where x ->> 'kind' = 'window-crashed') = 'oom'
    and (select x -> 'windows_events' -> 0 ->> 'id' from jsonb_array_elements(l) x where x ->> 'kind' = 'window-crashed') = '2004', 'with the reason and Windows events');
end $$;

-- ── the activity log ─────────────────────────────────────────────────────────
do $$
declare l jsonb; r jsonb;
begin
  perform public._as('nobody@t');
  perform public._refused($q$select public.app_activity_add('[{"id":"a1","device_id":"d1","kind":"sign-in"}]')$q$, 'NEO_DENIED%');
  perform public._as('gone@t');
  perform public._refused($q$select public.app_activity_add('[{"id":"a1","device_id":"d1","kind":"sign-in"}]')$q$, 'NEO_DENIED%');

  perform public._as('tech@t');
  perform public._refused($q$select public.app_activity_add('{"id":"a1"}')$q$, 'NEO_GATE: Not a list of events.');
  perform public._refused(format('select public.app_activity_add(%L::jsonb)', (select jsonb_agg(jsonb_build_object('id', 'x' || g, 'device_id', 'd1')) from generate_series(1, 201) g)), 'NEO_GATE: At most 200%');
  r := public.app_activity_add(jsonb_build_array(
    jsonb_build_object('id', 'a1', 'at', '2026-12-04T09:00:00Z', 'device_id', 'd1', 'pc', 'QC-BENCH-2', 'windows_user', 'qc', 'version', '1.22.0',
                       'who_email', 'Tech@t', 'who_name', 'Tech', 'kind', 'sign-in', 'summary', 'Signed in'),
    jsonb_build_object('id', 'a2', 'at', '2026-12-04T09:05:00Z', 'device_id', 'd1', 'pc', 'QC-BENCH-2', 'who_email', 'tech@t', 'who_name', 'Tech',
                       'kind', 'bench', 'ticket_id', 't_abc123', 'summary', 'Stress test started', 'detail', jsonb_build_object('mode', 'stability')),
    jsonb_build_object('id', 'a3', 'at', 'garbage', 'device_id', 'd1', 'kind', 'app-start'),
    jsonb_build_object('id', 'a4', 'at', '1999-01-01T00:00:00Z', 'device_id', 'd1', 'kind', 'screen', 'detail', jsonb_build_object('pad', repeat('x', 9000))),
    jsonb_build_object('id', '', 'device_id', 'd1', 'kind', 'no id'),
    jsonb_build_object('id', 'a5', 'kind', 'no device'),
    '"not an object"'::jsonb));
  perform public._ok((r ->> 'saved')::int = 4, 'four good events kept, the rest skipped: ' || r::text);
  r := public.app_activity_add('[{"id":"a1","device_id":"d1","kind":"sign-in"}]');
  perform public._ok((r ->> 'saved')::int = 0, 'a resent event is kept once');
  perform public._ok((select who_email from public.app_activity where event_id = 'a1') = 'tech@t', 'emails kept in lower case');
  perform public._ok((select sent_by from public.app_activity where event_id = 'a1') = 'tech@t', 'who sent it');
  perform public._ok((select at > now() - interval '1 hour' from public.app_activity where event_id = 'a3')
                 and (select at > now() - interval '1 hour' from public.app_activity where event_id = 'a4'), 'a bad or far-off time becomes the server time');
  perform public._ok((select detail is null from public.app_activity where event_id = 'a4'), 'an oversized detail is dropped');

  perform public._as('sales@t');
  perform public.app_activity_add('[{"id":"b1","at":"2026-12-04T10:00:00Z","device_id":"d2","pc":"FRONT-DESK","who_email":"sales@t","who_name":"Sales","kind":"sign-in","summary":"Signed in"}]');

  perform public._refused($q$select public.app_activity_list()$q$, 'NEO_DENIED%');
  perform public._as('lead@t');
  perform public._refused($q$select public.app_activity_list()$q$, 'NEO_DENIED%');
  perform public._refused($q$select public.app_activity_pcs()$q$, 'NEO_DENIED%');

  perform public._as('owner@t');
  l := public.app_activity_list();
  perform public._ok(jsonb_array_length(l) = 5, 'the owner reads everything');
  perform public._ok(jsonb_array_length(public.app_activity_list('{"pc":"qc-bench-2"}')) = 2, 'by PC name');
  perform public._ok(jsonb_array_length(public.app_activity_list('{"device_id":"d1"}')) = 4, 'by PC (its id)');
  perform public._ok(jsonb_array_length(public.app_activity_list('{"who":"Sales"}')) = 1, 'by person');
  perform public._ok(jsonb_array_length(public.app_activity_list('{"ticket_id":"abc123"}')) = 1, 'by build (its short code)');
  perform public._ok(jsonb_array_length(public.app_activity_list('{"kind":"sign-in"}')) = 2, 'by kind');
  perform public._ok(jsonb_array_length(public.app_activity_list('{"since":"2026-12-04T09:30:00Z","until":"2026-12-04T11:00:00Z"}')) = 1, 'by time');
  perform public._ok(jsonb_array_length(public.app_activity_list('{"limit":2}')) = 2, 'limited');
  l := public.app_activity_pcs();
  perform public._ok(jsonb_array_length(l) = 2, 'two PCs');
  perform public._ok((select x ->> 'pc' from jsonb_array_elements(l) x where x ->> 'device_id' = 'd1') = 'QC-BENCH-2'
    and (select (x ->> 'sign_ins')::int from jsonb_array_elements(l) x where x ->> 'device_id' = 'd1') = 1
    and (select x ->> 'last_person' from jsonb_array_elements(l) x where x ->> 'device_id' = 'd2') = 'Sales', 'each PC with its name, sign-ins and last person');

  perform set_config('role', 'authenticated', true);
  perform public._refused($q$select count(*) from public.app_activity$q$, '%permission denied%');
  perform public._refused($q$select public._neo_ts_or_null('2026-01-01')$q$, '%permission denied%');
  perform set_config('role', 'postgres', true);
end $$;
reset role;

-- ── undo ─────────────────────────────────────────────────────────────────────
\ir service-v2.20-rollback.sql
do $$ begin
  perform public._ok(to_regclass('public.build_notes') is null and to_regclass('public.app_crash_reports') is null and to_regclass('public.app_activity') is null, 'rolled back');
end $$;
\echo 'OK service-v2.20: all checks passed'
