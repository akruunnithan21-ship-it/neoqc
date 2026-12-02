-- ════════════════════════════════════════════════════════════════════════════
--  Server v2.19 — deleting a Service ticket (owner, 1 Dec 2026)
--
--  The same as v2.18's RMA delete: the owner deletes any Service ticket, with or
--  without a reason; the people in ticket_deleters must say why. The ticket, its
--  items, history, photos, quotes, payments, QC runs and customer questions are
--  kept in deleted_tickets, and only the owner sees the list and restores.
--
--  Refused while an RMA of the ticket is open, or someone's trip to it is still
--  running. Finished RMAs stay and are linked again by a restore. A saved device
--  password is never kept: it is gone for good.
--
--  Closes a gap: a Service lead could delete a ticket straight from the table
--  (policy sj_delete), with no reason and no copy. No app version ever did.
--
--  Needs v2.18. Undo: sql/service-v2.19-rollback.sql
-- ════════════════════════════════════════════════════════════════════════════
begin;

alter table public.deleted_tickets drop constraint deleted_tickets_kind_check;
alter table public.deleted_tickets add constraint deleted_tickets_kind_check check (kind in ('rma', 'service'));
alter table public.deleted_tickets add column paid numeric;
comment on column public.deleted_tickets.paid is 'v2.19: what was recorded as paid on a Service ticket when it was deleted.';
comment on table public.deleted_tickets is 'Every deleted RMA (v2.18) and Service (v2.19) ticket, whole, so the owner can restore it. Read and written only by the delete and restore functions.';
comment on table public.ticket_deleters is 'Who besides the owner may delete an RMA or Service ticket, with a reason.';

-- A ticket is deleted through service_delete() only, so there is always a copy.
drop policy sj_delete on public.service_jobs;
revoke delete on public.service_jobs from authenticated;

create or replace function public.rma_can_delete()
returns jsonb language plpgsql stable security definer
set search_path = public
as $$
declare v_me public.profiles := public._neo_me();
begin
  return jsonb_build_object('can', public._may_delete(v_me), 'owner', coalesce(v_me.tier, 0) >= 5, 'service', public._may_delete(v_me));
end $$;
revoke all on function public.rma_can_delete() from public, anon;
grant execute on function public.rma_can_delete() to authenticated;

create or replace function public._restore_row(p_table text, p_row jsonb)
returns void language plpgsql security definer
set search_path = public
as $$
declare v_cols text;
begin
  if p_table not in ('rma_intakes', 'rma_cases', 'rma_events', 'service_media', 'rma_shipment_items', 'customer_questions',
                     'service_jobs', 'service_items', 'service_events', 'service_quotes', 'service_payments', 'service_qc') then
    raise exception 'not a ticket table: %', p_table;
  end if;
  select string_agg(quote_ident(c.column_name), ', ' order by c.ordinal_position) into v_cols
    from information_schema.columns c
   where c.table_schema = 'public' and c.table_name = p_table and c.is_generated = 'NEVER' and p_row ? c.column_name;
  execute format('insert into public.%I (%s) overriding system value select %s from jsonb_populate_record(null::public.%I, $1)', p_table, v_cols, v_cols, p_table) using p_row;
end $$;
revoke all on function public._restore_row(text, jsonb) from public, anon, authenticated;

create or replace function public.service_delete(p_job_id text, p_reason text)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_me public.profiles := public._neo_me();
  v_owner boolean := coalesce(v_me.tier, 0) >= 5;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_job public.service_jobs;
  v_items text[];
  v_media bigint[];
  v_codes text;
  v_who text;
  v_paid numeric;
  v_snap jsonb;
  v_id bigint;
  v_a text;
  r record;
begin
  if not public._may_delete(v_me) then raise exception 'NEO_DENIED: You can''t delete tickets.'; end if;
  if not v_owner and (v_reason is null or length(v_reason) < 5) then raise exception 'NEO_GATE: Write why this ticket is deleted.'; end if;
  if length(v_reason) > 500 then raise exception 'NEO_GATE: Keep the reason under 500 characters.'; end if;
  select * into v_job from public.service_jobs where id = p_job_id for update;
  if not found then raise exception 'NEO_STALE: That ticket is already gone.'; end if;
  select coalesce(array_agg(si.id), '{}') into v_items from public.service_items si where si.job_id = p_job_id;
  perform 1 from public.rma_cases rc
    where rc.service_job_id = p_job_id or rc.followup_job_id = p_job_id or rc.service_item_id = any (v_items) order by rc.id for update;
  select string_agg(rc.public_code, ', ' order by rc.public_code) into v_codes
    from public.rma_cases rc where (rc.service_job_id = p_job_id or rc.service_item_id = any (v_items)) and rc.stage <> 'closed';
  if v_codes is not null then
    raise exception 'NEO_GATE: RMA % is still open for this ticket. Finish it or delete it first.', v_codes;
  end if;
  select coalesce(p.full_name, t.employee_email) into v_who
    from public.hr_trips t left join public.profiles p on p.id = t.profile_id
   where (t.ref_id = p_job_id or t.ref_code = v_job.public_code) and t.ended_at is null and t.voided_at is null limit 1;
  if v_who is not null then
    raise exception 'NEO_GATE: % is on a trip for this ticket. End the trip first.', v_who;
  end if;
  select coalesce(array_agg(m.id), '{}') into v_media
    from public.service_media m where m.job_id = p_job_id or m.service_item_id = any (v_items);
  select sum(sp.amount) into v_paid from public.service_payments sp where sp.job_id = p_job_id;
  v_snap := jsonb_build_object(
    'job', to_jsonb(v_job),
    'items', coalesce((select jsonb_agg(to_jsonb(x) order by x.sort, x.id) from public.service_items x where x.job_id = p_job_id), '[]'::jsonb),
    'events', coalesce((select jsonb_agg(to_jsonb(x) order by x.id) from public.service_events x where x.job_id = p_job_id), '[]'::jsonb),
    'media', coalesce((select jsonb_agg(to_jsonb(x) order by x.id) from public.service_media x where x.id = any (v_media)), '[]'::jsonb),
    'quotes', coalesce((select jsonb_agg(to_jsonb(x) order by x.version) from public.service_quotes x where x.job_id = p_job_id), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(to_jsonb(x) order by x.id) from public.service_payments x where x.job_id = p_job_id), '[]'::jsonb),
    'qc', coalesce((select jsonb_agg(to_jsonb(x) order by x.id) from public.service_qc x where x.job_id = p_job_id), '[]'::jsonb),
    'questions', coalesce((select jsonb_agg(to_jsonb(x)) from public.customer_questions x where x.kind = 'service' and x.ref_id = p_job_id), '[]'::jsonb),
    -- what pointed at it, to be linked again
    'rma', coalesce((select jsonb_agg(jsonb_build_object('id', rc.id, 'service_job_id', rc.service_job_id, 'service_item_id', rc.service_item_id,
              'followup_job_id', rc.followup_job_id, 'holds_ticket', rc.holds_ticket, 'serial_media_id', rc.serial_media_id) order by rc.id)
            from public.rma_cases rc where rc.service_job_id = p_job_id or rc.followup_job_id = p_job_id
              or rc.service_item_id = any (v_items) or rc.serial_media_id = any (v_media)), '[]'::jsonb),
    'intakes', coalesce((select jsonb_agg(ri.id order by ri.id) from public.rma_intakes ri where ri.service_job_id = p_job_id), '[]'::jsonb));
  insert into public.deleted_tickets (kind, ref_id, public_code, label, customer_name, stage, reason, deleted_by, deleted_by_name, snapshot, paid)
  values ('service', p_job_id, v_job.public_code, coalesce(nullif(btrim(v_job.device_label), ''), 'Service ticket'),
          v_job.customer_name, v_job.stage, v_reason, v_me.email, v_me.full_name, v_snap, v_paid)
  returning id into v_id;
  -- a finished RMA stays, and so do its photos
  v_a := public._flag_set('neo.rma_nosync');
  for r in select rc.id, rc.public_code from public.rma_cases rc where rc.service_job_id = p_job_id order by rc.id loop
    update public.rma_cases set service_job_id = null, service_item_id = null, holds_ticket = false where id = r.id;
    perform public._rma_ev(r.id, 'link', 'Ticket ' || v_job.public_code || ' was deleted' || coalesce(': ' || v_reason, '') || '.',
      false, null, null, jsonb_build_object('service_deleted', v_job.public_code), 'staff', v_me.email, v_me.full_name);
  end loop;
  perform public._flag_restore('neo.rma_nosync', v_a);
  update public.service_media set job_id = null, service_item_id = null where id = any (v_media) and rma_case_id is not null;
  delete from public.customer_questions where kind = 'service' and ref_id = p_job_id;
  delete from public.service_jobs where id = p_job_id;
  return jsonb_build_object('id', v_id, 'public_code', v_job.public_code);
end $$;
revoke all on function public.service_delete(text, text) from public, anon;
grant execute on function public.service_delete(text, text) to authenticated;

create or replace function public._service_restore(p_d deleted_tickets, p_me profiles)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  s jsonb := p_d.snapshot;
  j jsonb := s -> 'job';
  r jsonb;
  v_a text;
  v_b text;
  v_password boolean := coalesce((j ->> 'has_device_password')::boolean, false);
begin
  if exists (select 1 from public.service_jobs where id = p_d.ref_id or public_code = p_d.public_code) then raise exception 'NEO_STALE: That ticket is already here.'; end if;
  -- what it was linked to may be gone by now
  if not exists (select 1 from public.customers where id = (j ->> 'customer_id')::uuid) then j := j || '{"customer_id": null}'::jsonb; end if;
  if not exists (select 1 from public.tickets where id = j ->> 'build_ticket_id') then j := j || '{"build_ticket_id": null}'::jsonb; end if;
  -- as it was: no trigger may fill in, offer, or make a second item
  v_a := public._flag_set('neo.migrating');
  perform public._restore_row('service_jobs', j || jsonb_build_object('updated_at', now(), 'has_device_password', false));
  for r in select * from jsonb_array_elements(s -> 'items') loop
    if not exists (select 1 from public.tickets where id = r ->> 'build_ticket_id') then r := r || '{"build_ticket_id": null}'::jsonb; end if;
    perform public._restore_row('service_items', r);
  end loop;
  for r in select * from jsonb_array_elements(s -> 'events') loop perform public._restore_row('service_events', r); end loop;
  for r in select * from jsonb_array_elements(s -> 'quotes') loop perform public._restore_row('service_quotes', r); end loop;
  for r in select * from jsonb_array_elements(s -> 'payments') loop perform public._restore_row('service_payments', r); end loop;
  for r in select * from jsonb_array_elements(s -> 'qc') loop perform public._restore_row('service_qc', r); end loop;
  for r in select * from jsonb_array_elements(s -> 'media') loop
    if exists (select 1 from public.service_media where id = (r ->> 'id')::bigint) then
      update public.service_media set job_id = r ->> 'job_id', service_item_id = r ->> 'service_item_id' where id = (r ->> 'id')::bigint;
    else
      if not exists (select 1 from public.rma_cases where id = r ->> 'rma_case_id') then r := r || '{"rma_case_id": null}'::jsonb; end if;
      if r ->> 'job_id' is not null or r ->> 'rma_case_id' is not null then perform public._restore_row('service_media', r); end if;
    end if;
  end loop;
  for r in select * from jsonb_array_elements(s -> 'questions') loop
    if not exists (select 1 from public.customer_questions where id = (r ->> 'id')::bigint) then perform public._restore_row('customer_questions', r); end if;
  end loop;
  perform public._flag_restore('neo.migrating', v_a);
  -- link its finished RMAs again, unless they moved on without it
  v_b := public._flag_set('neo.rma_nosync');
  for r in select * from jsonb_array_elements(s -> 'rma') loop
    if r ->> 'service_job_id' = p_d.ref_id then
      update public.rma_cases
         set service_job_id = p_d.ref_id, service_item_id = r ->> 'service_item_id', holds_ticket = coalesce((r ->> 'holds_ticket')::boolean, false)
       where id = r ->> 'id' and service_job_id is null and stage = 'closed';
    end if;
    if r ->> 'followup_job_id' = p_d.ref_id then
      update public.rma_cases set followup_job_id = p_d.ref_id where id = r ->> 'id' and followup_job_id is null;
    end if;
    if r ->> 'serial_media_id' is not null then
      update public.rma_cases set serial_media_id = (select m.id from public.service_media m where m.id = (r ->> 'serial_media_id')::bigint)
       where id = r ->> 'id' and serial_media_id is null and serial_method is not null;
    end if;
  end loop;
  update public.rma_intakes set service_job_id = p_d.ref_id
   where service_job_id is null and id in (select jsonb_array_elements_text(s -> 'intakes'));
  perform public._flag_restore('neo.rma_nosync', v_b);
  perform public._svc_ev(p_d.ref_id, 'edit',
    'Restored. It had been deleted by ' || coalesce(p_d.deleted_by_name, p_d.deleted_by) || coalesce(': ' || p_d.reason, '') || '.'
      || case when v_password then ' The device password was not kept: ask for it again if it is needed.' else '' end,
    false, null, null, '{}'::jsonb, 'staff', p_me.email, p_me.full_name);
end $$;
revoke all on function public._service_restore(deleted_tickets, profiles) from public, anon, authenticated;

-- One list and one restore for both kinds: 1.20.0 already calls these two.
create or replace function public.rma_deleted_list()
returns jsonb language plpgsql stable security definer
set search_path = public
as $$
declare v_me public.profiles := public._neo_me();
begin
  if coalesce(v_me.tier, 0) < 5 then raise exception 'NEO_DENIED: Only the owner sees deleted tickets.'; end if;
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.deleted_at desc) from (
    select d.id, d.kind, d.public_code, d.label, d.customer_name, d.stage, d.reason, d.paid, d.deleted_at, d.deleted_by, d.deleted_by_name, d.restored_at, d.restored_by
      from public.deleted_tickets d order by d.deleted_at desc limit 300) x), '[]'::jsonb);
end $$;
revoke all on function public.rma_deleted_list() from public, anon;
grant execute on function public.rma_deleted_list() to authenticated;

-- rma_restore: v2.18's, with Service tickets handed to _service_restore().
create or replace function public.rma_restore(p_id bigint)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_me public.profiles := public._neo_me();
  v_d public.deleted_tickets;
  c jsonb;
  r jsonb;
  v_a text;
  v_b text;
  v_c text;
begin
  if coalesce(v_me.tier, 0) < 5 then raise exception 'NEO_DENIED: Only the owner can restore a deleted ticket.'; end if;
  select * into v_d from public.deleted_tickets where id = p_id for update;
  if not found then raise exception 'NEO_GATE: That deleted ticket is not here.'; end if;
  if v_d.restored_at is not null then raise exception 'NEO_STALE: That ticket was already restored.'; end if;
  if v_d.kind = 'service' then
    perform public._service_restore(v_d, v_me);
    update public.deleted_tickets set restored_at = now(), restored_by = v_me.email where id = p_id;
    return jsonb_build_object('id', v_d.ref_id, 'public_code', v_d.public_code, 'kind', 'service');
  end if;
  if exists (select 1 from public.rma_cases where id = v_d.ref_id or public_code = v_d.public_code) then raise exception 'NEO_STALE: That ticket is already here.'; end if;
  c := v_d.snapshot -> 'case';
  -- what it was linked to may be gone by now
  if not exists (select 1 from public.service_jobs where id = c ->> 'service_job_id') then c := c || '{"service_job_id": null, "holds_ticket": false, "service_item_id": null}'::jsonb; end if;
  if not exists (select 1 from public.service_items where id = c ->> 'service_item_id') then c := c || '{"service_item_id": null}'::jsonb; end if;
  if not exists (select 1 from public.service_jobs where id = c ->> 'followup_job_id') then c := c || '{"followup_job_id": null}'::jsonb; end if;
  if not exists (select 1 from public.rma_vendors where id = (c ->> 'vendor_id')::bigint) then c := c || '{"vendor_id": null}'::jsonb; end if;
  v_a := public._flag_set('neo.rma_nosync');
  v_b := public._flag_set('neo.no_mirror');
  v_c := public._flag_set('neo.serial');
  perform set_config('neo.rma_ret_given', case when (c ->> 'return_confirmed')::boolean then '1' else '0' end, true);
  if not exists (select 1 from public.rma_intakes where id = c ->> 'intake_id') then
    r := v_d.snapshot -> 'intake';
    if not exists (select 1 from public.service_jobs where id = r ->> 'service_job_id') then r := r || '{"service_job_id": null}'::jsonb; end if;
    perform public._restore_row('rma_intakes', r);
  end if;
  -- the photo it points at comes back after it
  perform public._restore_row('rma_cases', (c - 'serial_media_id') || jsonb_build_object('updated_at', now()));
  delete from public.rma_events where case_id = v_d.ref_id;      -- what the insert itself wrote
  for r in select * from jsonb_array_elements(v_d.snapshot -> 'events') loop perform public._restore_row('rma_events', r); end loop;
  for r in select * from jsonb_array_elements(v_d.snapshot -> 'media') loop
    if not exists (select 1 from public.service_media where id = (r ->> 'id')::bigint) then
      if not exists (select 1 from public.service_jobs where id = r ->> 'job_id') then r := r || '{"job_id": null}'::jsonb; end if;
      if not exists (select 1 from public.service_items where id = r ->> 'service_item_id') then r := r || '{"service_item_id": null}'::jsonb; end if;
      perform public._restore_row('service_media', r);
    else
      update public.service_media set rma_case_id = v_d.ref_id where id = (r ->> 'id')::bigint and rma_case_id is null;
    end if;
  end loop;
  if c ->> 'serial_media_id' is not null then
    update public.rma_cases set serial_media_id = (select m.id from public.service_media m where m.id = (c ->> 'serial_media_id')::bigint) where id = v_d.ref_id;
  end if;
  for r in select * from jsonb_array_elements(v_d.snapshot -> 'shipments') loop
    if exists (select 1 from public.rma_shipments s where s.id = (r ->> 'shipment_id')::bigint) then perform public._restore_row('rma_shipment_items', r); end if;
  end loop;
  for r in select * from jsonb_array_elements(v_d.snapshot -> 'questions') loop
    if not exists (select 1 from public.customer_questions where id = (r ->> 'id')::bigint) then perform public._restore_row('customer_questions', r); end if;
  end loop;
  perform public._flag_restore('neo.rma_nosync', v_a);
  perform public._flag_restore('neo.no_mirror', v_b);
  perform public._flag_restore('neo.serial', v_c);
  update public.deleted_tickets set restored_at = now(), restored_by = v_me.email where id = p_id;
  perform public._rma_ev(v_d.ref_id, 'edit',
    'Restored. It had been deleted by ' || coalesce(v_d.deleted_by_name, v_d.deleted_by) || coalesce(': ' || v_d.reason, '') || '.',
    false, null, null, '{}'::jsonb, 'staff', v_me.email, v_me.full_name);
  return jsonb_build_object('id', v_d.ref_id, 'public_code', v_d.public_code, 'kind', 'rma');
end $$;
revoke all on function public.rma_restore(bigint) from public, anon;
grant execute on function public.rma_restore(bigint) to authenticated;

commit;
