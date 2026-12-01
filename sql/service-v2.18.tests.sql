-- ════════════════════════════════════════════════════════════════════════════
--  Tests for server v2.18. THROWAWAY database only: a copy of the live schema
--  without rows, v2.18 NOT yet applied:
--    psql -v ON_ERROR_STOP=1 -f sql/service-v2.18.tests.sql
-- ════════════════════════════════════════════════════════════════════════════
\set QUIET on
set client_min_messages = warning;
do $$ begin
  if exists (select 1 from public.profiles) or exists (select 1 from public.rma_cases) then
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
declare i int; r record;
begin
  for r in select * from (values ('owner@t', 'Owner', 5), ('anagha@t', 'Anagha', 2), ('vina@t', 'Vinayakan', 2), ('ancy@t', 'Ancy', 2), ('sales@t', 'Sales', 1), ('lead@t', 'Lead', 4)) x(e, n, t) loop
    insert into auth.users values (gen_random_uuid()) ;
    insert into public.profiles (id, email, full_name, tier, active, is_staff)
    select u.id, r.e, r.n, r.t, true, true from auth.users u where not exists (select 1 from public.profiles p where p.id = u.id) limit 1;
  end loop;
  insert into public.module_access (profile_id, module, role) select id, 'rma', 'desk' from public.profiles where email in ('anagha@t', 'ancy@t');
  insert into public.module_access (profile_id, module, role) select id, 'rma', 'tech' from public.profiles where email = 'vina@t';
  insert into public.module_access (profile_id, module, role) select id, 'service', 'desk' from public.profiles where email in ('anagha@t', 'ancy@t', 'vina@t');
  insert into public.rma_vendors (name, public_name, kind, typical_tat_days) values ('Centre', 'Centre', 'service_centre', 7);
end $$;

-- A part created BEFORE v2.18, at the step every live one is stuck at.
do $$
declare j jsonb;
begin
  perform public._as('anagha@t');
  j := public.rma_create('{"source":"walk_in","in_hand":true,"sender_kind":"customer","sender_name":"Old","sender_phone":"9847001001","units":[{"kind":"psu","brand":"ANT","model":"X","fault":"dead","purchase_source":"neo_tokyo"}]}');
  perform set_config('t.old', j -> 'units' -> 0 ->> 'id', false);
  perform public.rma_step(j -> 'units' -> 0 ->> 'id', 'check', '{"result":"fault_confirmed","note":"tested"}');
  perform public._refused(format('select public.rma_step(%L, ''verify'', ''{"condition_ok":true,"vendor_id":1}'')', j -> 'units' -> 0 ->> 'id'), '%serial label%');
end $$;

\ir service-v2.18.sql

insert into public.ticket_deleters (profile_id) select id from public.profiles where email in ('anagha@t', 'vina@t');

do $$
declare
  j jsonb; r jsonb; v_old text := current_setting('t.old'); v_new text; v_in text; m bigint; m2 bigint; n int; d bigint; v_before jsonb; v_job text;
begin
  -- 1. the old part goes on without a photo and without a serial
  perform public._as('anagha@t');
  perform public._ok(not (select serial_rule from public.rma_cases where id = v_old), 'old part exempt');
  r := public.rma_step(v_old, 'verify', '{"condition_ok":true,"vendor_id":1}');
  perform public._ok(r ->> 'stage' = 'ready_to_ship', 'the old part moved on');
  r := public.rma_dispatch(array[v_old], 1, 'hand_delivery', null, null, null, null, 'Anagha');
  perform public._ok((select stage from public.rma_cases where id = v_old) = 'with_vendor', 'and to the centre');

  -- 2. a new part is held until the photo and the serial are there
  perform public._refused($q$select public.rma_create('{"source":"walk_in","in_hand":true,"sender_kind":"third_party_tech","sender_name":"Tech","sender_phone":"9847001002","handed_by":"Ravi","units":[{"kind":"gpu","brand":"ZOTAC","model":"4060","fault":"no display","purchase_source":"neo_tokyo"}]}')$q$, '%date and time%');
  perform public._refused($q$select public.rma_create('{"source":"walk_in","in_hand":true,"sender_kind":"third_party_tech","sender_name":"Tech","sender_phone":"9847001002","handed_at":"2026-01-01T10:00:00Z","units":[{"kind":"gpu","brand":"ZOTAC","model":"4060","fault":"no display","purchase_source":"neo_tokyo"}]}')$q$, '%who gave%');
  perform public._refused(format($q$select public.rma_create(jsonb_build_object('source','walk_in','in_hand',true,'sender_kind','third_party_tech','sender_name','Tech','sender_phone','9847001002','handed_by','R','handed_at',%L,'units','[{"kind":"gpu","brand":"Z","model":"4","fault":"x","purchase_source":"neo_tokyo"}]'::jsonb))$q$, (now() + interval '2 hours')::text), '%future%');
  perform public._ok((select count(*) from public.rma_intakes where sender_name = 'Tech') = 0, 'a refused handover leaves nothing behind');
  j := public.rma_create(jsonb_build_object('source','walk_in','in_hand',true,'sender_kind','third_party_tech','sender_name','Tech','sender_phone','9847001002','handed_by','  Ravi ','handed_to','Anagha','handed_at',(now() - interval '1 hour')::text,
    'client_request_id','11111111-1111-1111-1111-111111111111',
    'units','[{"kind":"gpu","brand":"ZOTAC","model":"4060","fault":"no display","purchase_source":"neo_tokyo","serial":"A-1"}]'::jsonb));
  v_new := j -> 'units' -> 0 ->> 'id'; v_in := j ->> 'intake_id';
  perform public._ok((select handed_by = 'Ravi' and handed_to = 'Anagha' and handed_at is not null from public.rma_intakes where id = v_in), 'handover kept');
  perform public._ok(exists (select 1 from public.rma_events where case_id = v_new and body like 'Given to Anagha by Ravi on %' and not customer_visible), 'handover in the history, not for the customer');
  r := public.rma_create('{"client_request_id":"11111111-1111-1111-1111-111111111111","source":"walk_in"}');
  perform public._ok((r ->> 'duplicate')::boolean and r ->> 'intake_id' = v_in, 'a retry returns the same one');
  perform public._ok((select serial_rule from public.rma_cases where id = v_new), 'new part under the rule');
  perform public.rma_step(v_new, 'check', '{"result":"fault_confirmed","note":"tested"}');
  perform public._refused(format('select public.rma_step(%L, ''verify'', ''{"condition_ok":true,"vendor_id":1}'')', v_new), '%clear photo of the serial%');
  perform public._refused(format('select public.rma_serial(%L, ''{"method":"barcode","serial":"ABC123"}'')', v_new), '%photo of the serial number first%');

  insert into public.service_media (path, phase, customer_visible, rma_case_id, role) values ('rma/x/1.jpg', 'intake', true, v_new, 'condition') returning id into m;
  insert into public.service_media (path, phase, customer_visible, rma_case_id, role) values ('rma/y/1.jpg', 'intake', false, v_old, 'condition') returning id into m2;
  perform public._refused(format('select public.rma_serial(%L, ''{"method":"barcode","serial":"ABC123","media_id":%s}'')', v_new, m2), '%not on this part%');
  perform public._refused(format('select public.rma_serial(%L, ''{"method":"magic","serial":"ABC123","media_id":%s}'')', v_new, m), '%how the serial%');
  perform public._refused(format('select public.rma_serial(%L, ''{"method":"barcode","serial":" - ","media_id":%s}'')', v_new, m), '%Type the serial%');
  perform public._refused(format('select public.rma_serial(%L, ''{"method":"manual","serial":"ABC123","again":"ABC124","media_id":%s}'')', v_new, m), '%not the same%');
  perform public._refused(format('select public.rma_serial(%L, ''{"method":"manual","serial":"ABC123","media_id":%s}'')', v_new, m), '%not the same%');
  perform public._refused(format('select public.rma_serial(%L, ''{"method":"none","media_id":%s}'')', v_new, m), '%why the part has no serial%');
  perform public._as('sales@t');
  perform public._refused(format('select public.rma_serial(%L, ''{"method":"barcode","serial":"ABC123","media_id":%s}'')', v_new, m), 'NEO_DENIED%');
  perform public._as('anagha@t');
  r := public.rma_serial(v_new, jsonb_build_object('method', 'manual', 'serial', 'zt-40600 h1', 'again', 'ZT40600H1', 'media_id', m, 'serial_by', 'boss@t'));
  perform public._ok(r ->> 'serial' = 'zt-40600 h1' and r ->> 'serial_method' = 'manual' and r ->> 'serial_by' = 'anagha@t' and (r ->> 'serial_media_id')::bigint = m, 'recorded by the one signed in');
  perform public._ok((select role = 'serial_label' and not customer_visible from public.service_media where id = m), 'the photo became the serial photo, private');
  perform public._ok(exists (select 1 from public.rma_events where case_id = v_new and body like 'Serial number zt-40600 h1, typed twice by hand. Before: A-1.' and not customer_visible), 'in the history');

  -- cross-check: never by the same person; a mismatch is kept, not accepted
  perform public._refused(format('select public.rma_serial_cross(%L, ''ZT40600H1'')', v_new), '%Someone else%');
  perform public._as('ancy@t');
  r := public.rma_serial_cross(v_new, 'ZT40600H2');
  perform public._ok((r ->> 'match')::boolean is false and r -> 'unit' ->> 'serial_cross_at' is null, 'mismatch');
  r := public.rma_serial_cross(v_new, 'zt 40600-h1');
  perform public._ok((r ->> 'match')::boolean and r -> 'unit' ->> 'serial_cross_by' = 'ancy@t', 'match');
  -- the serial changed by hand takes the confirmation back; a touch does not
  perform public._as('anagha@t');
  update public.rma_cases set serial = 'ZT-40600 H1' where id = v_new;
  perform public._ok((select serial_method = 'manual' and serial_cross_by = 'ancy@t' from public.rma_cases where id = v_new), 'same serial, kept');
  update public.rma_cases set fault = 'no display at all' where id = v_new;
  perform public._ok((select serial_method = 'manual' from public.rma_cases where id = v_new), 'other fields, kept');
  update public.rma_cases set serial = 'OTHER9' where id = v_new;
  perform public._ok((select serial_method is null and serial_cross_by is null and serial_media_id is null from public.rma_cases where id = v_new), 'changed, taken back');
  perform public._refused(format('select public.rma_step(%L, ''verify'', ''{"condition_ok":true,"vendor_id":1}'')', v_new), '%Confirm the serial number%');
  r := public.rma_serial(v_new, jsonb_build_object('method', 'barcode', 'serial', 'ZT40600H1'));
  perform public._ok(r ->> 'serial_media_id' is null and r ->> 'serial_method' = 'barcode', 'a serial photo already there is enough');
  r := public.rma_serial(v_new, jsonb_build_object('method', 'none', 'note', 'Sticker is gone', 'media_id', m));
  perform public._ok(r ->> 'serial_method' = 'none' and r ->> 'serial' = 'ZT40600H1', 'no serial keeps what was typed');
  perform public._refused(format('select public.rma_serial_cross(%L, ''ZT40600H1'')', v_new), '%Record the serial%');
  r := public.rma_serial(v_new, jsonb_build_object('method', 'text', 'serial', 'ZT40600H1', 'media_id', m));
  r := public.rma_step(v_new, 'verify', '{"condition_ok":true,"vendor_id":1}');
  perform public._ok(r ->> 'stage' = 'ready_to_ship', 'the new part moves on');
  -- a part from a ticket: the ticket item's photo counts
  -- handover later
  perform public._as('sales@t'); perform public._refused(format('select public.rma_handover(%L, ''{"handed_by":"X","handed_at":"2026-11-30T10:00:00Z"}'')', v_in), 'NEO_DENIED%');
  perform public._as('anagha@t');
  perform public._refused(format('select public.rma_handover(%L, ''{}'')', v_in), '%who gave%');
  perform public._refused(format('select public.rma_handover(%L, ''{"handed_by":"X","handed_at":"rubbish"}'')', v_in), '%not a valid%');
  r := public.rma_handover(v_in, jsonb_build_object('handed_by', 'Suresh', 'handed_at', (now() - interval '1 day')::text));
  perform public._ok(r ->> 'handed_by' = 'Suresh' and r ->> 'handed_to' = 'Anagha', 'handover corrected');

  -- 3. deleting
  perform public._as('ancy@t');
  perform public._ok((public.rma_can_delete() ->> 'can')::boolean is false, 'ancy cannot');
  perform public._refused(format('select public.rma_delete(%L, ''because I say so'')', v_new), 'NEO_DENIED%');
  perform public._as('lead@t'); perform public._refused(format('select public.rma_delete(%L, ''because I say so'')', v_new), 'NEO_DENIED%');
  perform public._as('vina@t');
  perform public._ok((public.rma_can_delete() ->> 'can')::boolean and not (public.rma_can_delete() ->> 'owner')::boolean, 'vinayakan can, with a reason');
  perform public._refused(format('select public.rma_delete(%L, ''  x '')', v_new), '%why this ticket%');
  perform public._refused(format('select public.rma_delete(%L, null)', v_new), '%why this ticket%');
  perform public._refused(format('select public.rma_delete(%L, %L)', v_new, repeat('x', 501)), '%500%');
  perform public._refused('select public.rma_delete(''nope'', ''a good reason'')', 'NEO_STALE%');
  perform public._refused('select public.rma_deleted_list()', 'NEO_DENIED%');
  -- a photo that is also the ticket's
  insert into public.customer_questions (kind, ref_id, question, asked_by_email) values ('rma', v_new, 'When?', 'ancy@t');
  select to_jsonb(rc) into v_before from public.rma_cases rc where id = v_new;
  select count(*) into n from public.rma_events where case_id = v_new;
  r := public.rma_delete(v_new, 'Entered twice by mistake'); d := (r ->> 'id')::bigint;
  perform public._ok(not exists (select 1 from public.rma_cases where id = v_new) and not exists (select 1 from public.rma_intakes where id = v_in)
    and not exists (select 1 from public.rma_events where case_id = v_new) and not exists (select 1 from public.service_media where id = m)
    and not exists (select 1 from public.customer_questions where ref_id = v_new), 'all of it is gone');
  perform public._refused(format('select public.rma_restore(%s)', d), 'NEO_DENIED%');
  perform public._as('owner@t');
  r := public.rma_deleted_list();
  perform public._ok(jsonb_array_length(r) = 1 and r -> 0 ->> 'reason' = 'Entered twice by mistake' and r -> 0 ->> 'deleted_by_name' = 'Vinayakan' and not (r -> 0 ? 'snapshot'), 'the owner sees who and why');
  r := public.rma_restore(d);
  perform public._ok((select to_jsonb(rc) - 'updated_at' from public.rma_cases rc where id = v_new) = v_before - 'updated_at', 'restored exactly');
  perform public._ok((select count(*) from public.rma_events where case_id = v_new) = n + 1, 'its history is back, plus one line');
  perform public._ok(exists (select 1 from public.service_media where id = m and rma_case_id = v_new) and exists (select 1 from public.customer_questions where ref_id = v_new)
    and (select handed_by from public.rma_intakes where id = v_in) = 'Suresh', 'photos, questions and the arrival are back');
  perform public._refused(format('select public.rma_restore(%s)', d), 'NEO_STALE%');
  -- the owner deletes without a reason, whatever the step; events go on working after a restore
  r := public.rma_delete(v_old, null);
  perform public._ok(not exists (select 1 from public.rma_cases where id = v_old), 'the owner deletes a part that is at the centre');
  r := public.rma_restore((r ->> 'id')::bigint);
  perform public._ok((select stage = 'with_vendor' and not serial_rule from public.rma_cases where id = v_old), 'and back, still exempt');
  perform public._ok((select count(*) from public.rma_shipment_items where case_id = v_old) = 1, 'with its shipment');
  perform public._as('anagha@t');
  perform public.rma_step(v_old, 'accepted', '{"rma_no":"1","progress":"in_repair"}');
end $$;

-- nobody reaches the tables, strangers reach nothing
set role authenticated;
do $$ declare ok boolean; begin
  ok := false; begin perform 1 from public.deleted_tickets; exception when insufficient_privilege then ok := true; end; perform public._ok(ok, 'deleted_tickets closed');
  ok := false; begin perform 1 from public.ticket_deleters; exception when insufficient_privilege then ok := true; end; perform public._ok(ok, 'ticket_deleters closed');
  ok := false; begin insert into public.ticket_deleters select id from public.profiles limit 1; exception when insufficient_privilege then ok := true; end; perform public._ok(ok, 'nobody adds themselves');
  ok := false; begin perform public._restore_row('rma_cases', '{}'); exception when insufficient_privilege then ok := true; end; perform public._ok(ok, '_restore_row closed');
  ok := false; begin perform public._rma_handover('x', '{}', null); exception when insufficient_privilege then ok := true; end; perform public._ok(ok, '_rma_handover closed');
end $$;
reset role;
set role anon;
do $$ declare ok boolean; f text; begin
  foreach f in array array['public.rma_delete(''x'',''y'')', 'public.rma_restore(1)', 'public.rma_deleted_list()', 'public.rma_can_delete()', 'public.rma_serial(''x'',''{}'')', 'public.rma_serial_cross(''x'',''y'')', 'public.rma_handover(''x'',''{}'')'] loop
    ok := false; begin execute 'select ' || f; exception when insufficient_privilege then ok := true; end;
    if not ok then raise exception 'anon reaches %', f; end if;
  end loop;
end $$;
reset role;
\echo 'OK service-v2.18: all checks passed'
