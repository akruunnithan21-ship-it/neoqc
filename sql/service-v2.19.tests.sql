-- ════════════════════════════════════════════════════════════════════════════
--  Tests for server v2.19. THROWAWAY database only: a copy of the live schema
--  without rows, v2.18 and v2.19 NOT yet applied:
--    psql -v ON_ERROR_STOP=1 -f sql/service-v2.19.tests.sql
-- ════════════════════════════════════════════════════════════════════════════
\set QUIET on
set client_min_messages = warning;
do $$ begin
  if exists (select 1 from public.profiles) or exists (select 1 from public.service_jobs) then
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
-- everything that belongs to a ticket, for a before and after
create function public._whole(p_id text) returns jsonb language sql as $$
  select jsonb_build_object(
    'job', (select to_jsonb(x) - 'updated_at' - 'has_device_password' from public.service_jobs x where id = p_id),
    'items', (select jsonb_agg(to_jsonb(x) order by id) from public.service_items x where job_id = p_id),
    'events', (select jsonb_agg(to_jsonb(x) order by id) from public.service_events x where job_id = p_id and body not like 'Restored.%'),
    'media', (select jsonb_agg(to_jsonb(x) order by id) from public.service_media x where job_id = p_id),
    'quotes', (select jsonb_agg(to_jsonb(x) order by id) from public.service_quotes x where job_id = p_id),
    'payments', (select jsonb_agg(to_jsonb(x) order by id) from public.service_payments x where job_id = p_id),
    'qc', (select jsonb_agg(to_jsonb(x) order by id) from public.service_qc x where job_id = p_id),
    'questions', (select jsonb_agg(to_jsonb(x) order by id) from public.customer_questions x where kind = 'service' and ref_id = p_id),
    'rma', (select jsonb_agg(to_jsonb(x) - 'updated_at' order by id) from public.rma_cases x where service_job_id = p_id or followup_job_id = p_id),
    'intakes', (select jsonb_agg(to_jsonb(x) order by id) from public.rma_intakes x where service_job_id = p_id))
$$;

do $$
declare r record;
begin
  for r in select * from (values ('owner@t', 'Owner', 5), ('anagha@t', 'Anagha', 2), ('vina@t', 'Vinayakan', 2), ('ancy@t', 'Ancy', 2), ('sales@t', 'Sales', 1), ('lead@t', 'Lead', 4)) x(e, n, t) loop
    insert into auth.users values (gen_random_uuid());
    insert into public.profiles (id, email, full_name, tier, active, is_staff)
    select u.id, r.e, r.n, r.t, true, true from auth.users u where not exists (select 1 from public.profiles p where p.id = u.id) limit 1;
  end loop;
  insert into public.module_access (profile_id, module, role) select id, 'rma', 'desk' from public.profiles where email in ('anagha@t', 'ancy@t', 'vina@t');
  insert into public.module_access (profile_id, module, role) select id, 'service', 'desk' from public.profiles where email in ('anagha@t', 'ancy@t');
  insert into public.module_access (profile_id, module, role) select id, 'service', 'lead' from public.profiles where email in ('vina@t', 'lead@t');
  insert into public.rma_vendors (name, public_name, kind, typical_tat_days) values ('Centre', 'Centre', 'service_centre', 7);
end $$;

\ir service-v2.18.sql
\ir service-v2.19.sql

insert into public.ticket_deleters (profile_id) select id from public.profiles where email in ('anagha@t', 'vina@t');

do $$
declare
  r jsonb; v_job text; v_code text; v_item text; v_other text; v_case text; v_case2 text; v_in text; m1 bigint; m2 bigint; m3 bigint; d bigint; d2 bigint; n int;
  v_before jsonb; v_rma jsonb; v_crid uuid := gen_random_uuid();
begin
  perform public._as('anagha@t');
  r := public.service_create(jsonb_build_object('client_request_id', v_crid, 'service_type', 'in_store', 'channel', 'walk_in', 'category', 'repair',
    'customer_name', 'Arun', 'customer_phone', '9847002001', 'in_hand', true, 'reported_fault', 'Will not boot', 'data_consent', 'customer_backed_up', 'has_customer_data', true,
    'items', jsonb_build_array(jsonb_build_object('kind', 'laptop', 'label', 'Laptop X', 'purchase_source', 'unknown'), jsonb_build_object('kind', 'ssd', 'label', 'SSD Y', 'serial', 'S-1', 'purchase_source', 'unknown'))));
  v_job := r ->> 'id'; v_code := r ->> 'public_code';
  select id into v_item from public.service_items where job_id = v_job and is_primary;
  perform public.service_set_password(v_job, 'hunter2');
  -- an RMA from the ticket, finished; another made from the same arrival
  r := public.rma_create(jsonb_build_object('source', 'from_ticket', 'in_hand', true, 'service_job_id', v_job,
    'units', jsonb_build_array(jsonb_build_object('kind', 'ssd', 'brand', 'WD', 'model', 'Y', 'fault', 'dead', 'purchase_source', 'neo_tokyo',
      'service_item_id', (select id from public.service_items where job_id = v_job and not is_primary)))));
  v_case := r -> 'units' -> 0 ->> 'id'; v_in := r ->> 'intake_id';
  perform public._ok((select sender_phone is not null and sender_name = 'Arun' from public.rma_intakes where id = v_in), 'the RMA has the customer of its own');

  -- 1. who, and why
  perform public._as('ancy@t'); perform public._refused(format('select public.service_delete(%L, ''because I say so'')', v_job), 'NEO_DENIED%');
  perform public._as('lead@t'); perform public._refused(format('select public.service_delete(%L, ''because I say so'')', v_job), 'NEO_DENIED%');
  perform public._ok((public.rma_can_delete() ->> 'service')::boolean is false, 'a lead sees no button');
  perform set_config('request.jwt.claims', '{}', true); perform public._refused(format('select public.service_delete(%L, ''because I say so'')', v_job), 'NEO_DENIED%');
  perform public._as('anagha@t');
  perform public._ok((public.rma_can_delete() ->> 'service')::boolean and not (public.rma_can_delete() ->> 'owner')::boolean, 'anagha can, with a reason');
  perform public._refused(format('select public.service_delete(%L, ''  x '')', v_job), '%why this ticket%');
  perform public._refused(format('select public.service_delete(%L, null)', v_job), '%why this ticket%');
  perform public._refused(format('select public.service_delete(%L, %L)', v_job, repeat('x', 501)), '%500%');
  perform public._refused('select public.service_delete(''nope'', ''a good reason'')', 'NEO_STALE%');
  perform public._refused('select public.service_delete(null, ''a good reason'')', 'NEO_STALE%');

  -- 2. an open RMA holds it back; the owner too
  perform public._refused(format('select public.service_delete(%L, ''a good reason'')', v_job), '%RMA RM-% is still open%');
  perform public._as('owner@t'); perform public._refused(format('select public.service_delete(%L, null)', v_job), '%is still open%');
  perform public._ok(exists (select 1 from public.service_jobs where id = v_job) and not exists (select 1 from public.deleted_tickets), 'a refusal leaves everything');
  perform set_config('session_replication_role', 'replica', true);
  update public.rma_cases set stage = 'closed', closed_at = now(), disposition = 'replaced', serial_method = 'barcode' where id = v_case;
  perform set_config('session_replication_role', 'origin', true);

  -- 3. a running trip holds it back
  insert into public.hr_trips (id, employee_email, kind, ref_code, ref_id, started_at) values (gen_random_uuid(), 'vina@t', 'on_site', v_code, v_job, now());
  update public.hr_trips set profile_id = (select id from public.profiles where email = 'vina@t');
  perform public._refused(format('select public.service_delete(%L, null)', v_job), '%Vinayakan is on a trip%');
  update public.hr_trips set ended_at = now();

  -- 4. all it carries
  insert into public.service_media (path, phase, customer_visible, job_id, service_item_id, role) values ('j/1.jpg', 'intake', true, v_job, v_item, 'condition') returning id into m1;
  insert into public.service_media (path, phase, customer_visible, job_id, role, rma_case_id) values ('j/2.jpg', 'intake', false, v_job, 'serial_label', v_case) returning id into m2;
  insert into public.service_media (path, phase, customer_visible, job_id, role) values ('j/3.jpg', 'intake', false, v_job, 'serial_label') returning id into m3;
  update public.rma_cases set serial_media_id = m3 where id = v_case;
  insert into public.service_quotes (id, job_id, version, status, lines, total, gst_included, sent_at) values ('q1', v_job, 1, 'sent', '[{"label":"x","price":100}]', 100, true, now());
  insert into public.service_payments (id, job_id, amount, method) values ('p1', v_job, 700, 'cash'), ('p2', v_job, 50.5, 'upi');
  insert into public.service_qc (id, job_id, status, goals, charge, stability_minutes, results, updated_at) values (nextval('service_qc_id_seq'), v_job, 'testing', '[]', 'free', 30, '{}', now());
  insert into public.customer_questions (kind, ref_id, question, asked_by_email) values ('service', v_job, 'When?', 'ancy@t');
  update public.rma_cases set followup_job_id = v_job where id = v_case;
  perform public._ok((select has_device_password from public.service_jobs where id = v_job) and exists (select 1 from public.service_secrets where job_id = v_job), 'it has a password');
  v_before := public._whole(v_job);
  select to_jsonb(x) into v_rma from public.rma_cases x where id = v_case;

  perform public._as('vina@t');
  r := public.service_delete(v_job, '  Entered twice by mistake ');
  d := (r ->> 'id')::bigint;
  perform public._ok(r ->> 'public_code' = v_code, 'says which');
  perform public._ok(not exists (select 1 from public.service_jobs where id = v_job) and not exists (select 1 from public.service_items where job_id = v_job)
    and not exists (select 1 from public.service_events where job_id = v_job) and not exists (select 1 from public.service_media where job_id = v_job)
    and not exists (select 1 from public.service_quotes where job_id = v_job) and not exists (select 1 from public.service_payments where job_id = v_job)
    and not exists (select 1 from public.service_qc where job_id = v_job) and not exists (select 1 from public.service_secrets where job_id = v_job)
    and not exists (select 1 from public.customer_questions where ref_id = v_job), 'all of it is gone');
  perform public._ok((select service_job_id is null and service_item_id is null and followup_job_id is null and not holds_ticket and stage = 'closed' and serial_method = 'barcode' from public.rma_cases where id = v_case), 'its finished RMA stays, on its own');
  perform public._ok(exists (select 1 from public.service_media where id = m2 and rma_case_id = v_case and job_id is null), 'and the photo that is also the RMA''s');
  perform public._ok(exists (select 1 from public.rma_events where case_id = v_case and body = 'Ticket ' || v_code || ' was deleted: Entered twice by mistake.' and not customer_visible), 'the RMA says so, not to the customer');
  perform public._ok((select snapshot::text not like '%hunter2%' and not snapshot ? 'secrets' from public.deleted_tickets where id = d), 'the password is not kept');
  perform public._refused(format('select public.service_delete(%L, ''again and again'')', v_job), 'NEO_STALE%');
  perform public._refused('select public.rma_deleted_list()', 'NEO_DENIED%');
  perform public._refused(format('select public.rma_restore(%s)', d), 'NEO_DENIED%');

  -- 5. the owner's list, and back exactly as it was
  perform public._as('owner@t');
  r := public.rma_deleted_list();
  perform public._ok(jsonb_array_length(r) = 1 and r -> 0 ->> 'kind' = 'service' and r -> 0 ->> 'reason' = 'Entered twice by mistake' and r -> 0 ->> 'deleted_by_name' = 'Vinayakan'
    and r -> 0 ->> 'customer_name' = 'Arun' and (r -> 0 ->> 'paid')::numeric = 750.5 and not (r -> 0 ? 'snapshot'), 'the owner sees who, why and what was paid');
  r := public.rma_restore(d);
  perform public._ok(r ->> 'kind' = 'service' and r ->> 'public_code' = v_code, 'one restore for both kinds');
  perform public._ok(public._whole(v_job) = v_before, 'restored exactly: ' || (select string_agg(k, ', ') from jsonb_object_keys(v_before) k where public._whole(v_job) -> k is distinct from v_before -> k));
  perform public._ok((select not has_device_password from public.service_jobs where id = v_job), 'no password any more');
  perform public._ok((select count(*) = 1 from public.service_events where job_id = v_job and body like 'Restored. It had been deleted by Vinayakan: Entered twice by mistake. The device password was not kept%' and not customer_visible), 'one line in its history');
  perform public._ok((select (to_jsonb(x) - 'updated_at') = (v_rma - 'updated_at') from public.rma_cases x where id = v_case), 'its RMA is linked again, the same as before');
  perform public._ok((select count(*) = 2 from public.service_items where job_id = v_job), 'no second item was made');
  perform public._refused(format('select public.rma_restore(%s)', d), 'NEO_STALE%');
  -- it works on as before: the same request makes no second ticket, it moves, it is tracked
  perform public._as('anagha@t');
  r := public.service_create(jsonb_build_object('client_request_id', v_crid, 'service_type', 'in_store', 'channel', 'walk_in', 'category', 'repair', 'customer_name', 'Arun', 'customer_phone', '9847002001',
    'in_hand', true, 'reported_fault', 'Will not boot', 'data_consent', 'customer_backed_up', 'items', '[{"kind":"laptop","label":"Laptop X","purchase_source":"unknown"}]'::jsonb));
  perform public._ok(r ->> 'id' = v_job, 'a retry finds it');
  update public.service_jobs set diagnosis = 'board' where id = v_job;
  perform public._ok((select diagnosis = 'board' from public.service_jobs where id = v_job), 'and it can be edited');
  perform public.service_set_password(v_job, 'newone');
  perform public._ok((select has_device_password from public.service_jobs where id = v_job), 'a password can be set again');

  -- 6. the owner needs no reason; a closed ticket; a build and a customer that are gone meanwhile
  insert into public.service_events (job_id, kind, actor_kind, body, customer_visible, meta) values (v_job, 'note', 'staff', 'one more', false, '{}');
  perform public._as('owner@t');
  perform set_config('neo.migrating', '1', true);
  update public.service_jobs set stage = 'closed', closed_at = now() where id = v_job;
  perform set_config('neo.migrating', '', true);
  r := public.service_delete(v_job, null); d2 := (r ->> 'id')::bigint;
  perform public._ok((select reason is null and stage = 'closed' from public.deleted_tickets where id = d2), 'the owner, without a reason');
  update public.deleted_tickets set snapshot = jsonb_set(snapshot, '{job,customer_id}', to_jsonb(gen_random_uuid()::text)) where id = d2;
  update public.deleted_tickets set snapshot = jsonb_set(snapshot, '{job,build_ticket_id}', '"gone"') where id = d2;
  -- the RMA is deleted meanwhile
  r := public.rma_delete(v_case, null);
  perform public._ok(not exists (select 1 from public.service_media where id = m2), 'its photo went with it');
  perform public.rma_restore(d2);
  perform public._ok((select customer_id is null and build_ticket_id is null and stage = 'closed' from public.service_jobs where id = v_job), 'links to what is gone are left out');
  perform public._ok(exists (select 1 from public.service_media where id = m2 and job_id = v_job and rma_case_id is null), 'the shared photo came back with the ticket');
  -- a ticket made meanwhile with the same code
  perform public._as('anagha@t');
  r := public.service_create(jsonb_build_object('client_request_id', gen_random_uuid(), 'service_type', 'on_site', 'channel', 'phone', 'category', 'repair', 'customer_name', 'B', 'customer_phone', '9847002002',
    'reported_fault', 'x', 'site_address', 'Road 1', 'site_area', 'Kaloor', 'site_pincode', '682017', 'items', '[{"kind":"pc","label":"PC","purchase_source":"unknown"}]'::jsonb));
  v_other := r ->> 'id';
  r := public.service_delete(v_other, 'A test ticket');
  insert into public.deleted_tickets (kind, ref_id, public_code, deleted_by, snapshot)
  select 'service', 'other', v_code, 'x', '{}'::jsonb;
  perform public._as('owner@t');
  perform public._refused(format('select public.rma_restore(%s)', (select max(id) from public.deleted_tickets)), '%already here%');
  r := public.rma_restore((r ->> 'id')::bigint);
  perform public._ok((select service_type = 'on_site' and site_area = 'Kaloor' from public.service_jobs where id = v_other), 'an on-site ticket comes back');
end $$;

-- RMA delete and restore as in v2.18
do $$
declare j jsonb; r jsonb; v text;
begin
  perform public._as('anagha@t');
  j := public.rma_create('{"source":"walk_in","in_hand":true,"sender_kind":"customer","sender_name":"Old","sender_phone":"9847001001","units":[{"kind":"psu","brand":"ANT","model":"X","fault":"dead","purchase_source":"neo_tokyo"}]}');
  v := j -> 'units' -> 0 ->> 'id';
  r := public.rma_delete(v, 'A test part');
  perform public._as('owner@t');
  r := public.rma_restore((r ->> 'id')::bigint);
  perform public._ok(r ->> 'kind' = 'rma' and exists (select 1 from public.rma_cases where id = v), 'an RMA still comes back');
end $$;

-- nobody reaches the tables or deletes a ticket around the function
set role authenticated;
do $$ declare ok boolean; begin
  perform public._as('lead@t');
  ok := false; begin delete from public.service_jobs; exception when insufficient_privilege then ok := true; end; perform public._ok(ok, 'a lead cannot delete from the table');
  ok := false; begin perform 1 from public.deleted_tickets; exception when insufficient_privilege then ok := true; end; perform public._ok(ok, 'deleted_tickets closed');
  ok := false; begin perform public._restore_row('service_jobs', '{}'); exception when insufficient_privilege then ok := true; end; perform public._ok(ok, '_restore_row closed');
  ok := false; begin perform public._service_restore(null, null); exception when insufficient_privilege then ok := true; end; perform public._ok(ok, '_service_restore closed');
end $$;
reset role;
set role anon;
do $$ declare ok boolean; f text; begin
  foreach f in array array['public.service_delete(''x'',''y'')', 'public.rma_restore(1)', 'public.rma_deleted_list()', 'public.rma_can_delete()'] loop
    ok := false; begin execute 'select ' || f; exception when insufficient_privilege then ok := true; end;
    if not ok then raise exception 'anon reaches %', f; end if;
  end loop;
end $$;
reset role;

-- and back to v2.18
\ir service-v2.19-rollback.sql
do $$ declare j jsonb; r jsonb; begin
  perform public._as('anagha@t');
  perform public._ok(not (public.rma_can_delete() ? 'service') and not exists (select 1 from public.deleted_tickets where kind = 'service'), 'v2.18 again');
  j := public.rma_create('{"source":"walk_in","in_hand":true,"sender_kind":"customer","sender_name":"New","sender_phone":"9847001009","units":[{"kind":"psu","brand":"ANT","model":"X","fault":"dead","purchase_source":"neo_tokyo"}]}');
  r := public.rma_delete(j -> 'units' -> 0 ->> 'id', 'A test part');
  perform public._as('owner@t');
  perform public.rma_restore((r ->> 'id')::bigint);
  perform public._ok(exists (select 1 from pg_policies where tablename = 'service_jobs' and policyname = 'sj_delete'), 'the policy is back');
end $$;
\echo 'OK service-v2.19: all checks passed'
