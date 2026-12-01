-- ════════════════════════════════════════════════════════════════════════════
--  Neo Service 1.20 — server v2.18 (owner, 1 Dec 2026)
--
--  1. The serial photo. Before this, a part could not pass the warranty check
--     without a photo filed as "Serial label" AND a typed serial. Every open RMA
--     was stuck there. Now:
--       - parts that already exist are let past (serial_rule = false);
--       - a part created from now on needs a photo of the serial number, and
--         the serial confirmed from it: read from the barcode or the print,
--         typed twice by hand, or "no serial on this part".
--     rma_serial()        records the serial, the photo and how it was read.
--     rma_serial_cross()  a second person types what they read; it is compared.
--     Changing the serial any other way takes the confirmation back.
--  2. rma_intakes: who gave the part to the QC lead, and when (rma_handover(),
--     and rma_create() takes it at creation).
--  3. Deleting an RMA ticket: the owner (tier 5), and the people in
--     ticket_deleters, who must give a reason. It is kept in deleted_tickets and
--     the owner can restore it.
--
--  Who may delete is a row in ticket_deleters (added by hand, not in this file).
--  Undo: sql/service-v2.18-rollback.sql
-- ════════════════════════════════════════════════════════════════════════════
begin;

-- ── 1. the serial photo ────────────────────────────────────────────────────
-- Existing rows get false, new rows get true.
alter table public.rma_cases
  add column serial_rule       boolean not null default false,
  add column serial_method     text check (serial_method in ('barcode', 'text', 'manual', 'none')),
  add column serial_media_id   bigint references public.service_media(id) on delete set null,
  add column serial_at         timestamptz,
  add column serial_by         text,
  add column serial_by_name    text,
  add column serial_note       text check (serial_note is null or length(serial_note) <= 300),
  add column serial_cross_at   timestamptz,
  add column serial_cross_by   text,
  add column serial_cross_name text;
alter table public.rma_cases alter column serial_rule set default true;
comment on column public.rma_cases.serial_rule is
  'v2.18: true = needs a photo of the serial number, confirmed. False for parts created before it.';

create or replace function public._serial_norm(p text)
returns text language sql immutable parallel safe
set search_path = public
as $$ select upper(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9]', '', 'g')) $$;
revoke all on function public._serial_norm(text) from public, anon, authenticated;

create or replace function public.tg_rma_cases_serial()
returns trigger language plpgsql security definer
set search_path = public
as $$
begin
  if coalesce(current_setting('neo.serial', true), '') = '1' then return new; end if;
  if public._serial_norm(new.serial) is distinct from public._serial_norm(old.serial) then
    new.serial_method := null; new.serial_media_id := null; new.serial_at := null;
    new.serial_by := null; new.serial_by_name := null; new.serial_note := null;
    new.serial_cross_at := null; new.serial_cross_by := null; new.serial_cross_name := null;
  end if;
  return new;
end $$;
revoke all on function public.tg_rma_cases_serial() from public, anon, authenticated;
create trigger trg_rma_cases_serial before update of serial on public.rma_cases
  for each row execute function public.tg_rma_cases_serial();

create or replace function public._rma_gate_problems(p_case rma_cases, p_to text)
returns text[]
language plpgsql stable security definer
set search_path = public
as $$
declare
v text[] := '{}';
v_doc boolean;
v_fee boolean;
begin
if p_to in ('ready_to_ship', 'with_vendor') then
if p_case.check_result is distinct from 'fault_confirmed' then
v := array_append(v, 'Check the part first and confirm the fault is real.');
end if;
if p_case.verified_at is null or p_case.verify_problem is not null then
v := array_append(v, 'Verify the bill and the part first: warranty date, no physical damage.');
end if;
-- v2.18: only parts created since the rule.
if p_case.serial_rule then
if not exists (select 1 from public.service_media m
where (m.rma_case_id = p_case.id
or (p_case.service_item_id is not null and m.service_item_id = p_case.service_item_id))
and m.role = 'serial_label') then
v := array_append(v, 'Add a clear photo of the serial number.');
elsif p_case.serial_method is null then
v := array_append(v, 'Confirm the serial number in the photo.');
end if;
end if;
if p_case.purchase_source = 'unknown' then
v := array_append(v, 'Find out where the part was bought.');
end if;
if p_case.vendor_id is null then
v := array_append(v, 'Choose the service centre.');
end if;
if p_case.kind in ('ssd', 'hdd') and p_case.data_handling is null then
v := array_append(v, 'Say what happens to the data on the drive: wiped by us, sent with the customer''s consent, or unreadable and the customer told.');
end if;
if p_case.purchase_source = 'elsewhere' then
v_doc := exists (select 1 from public.service_media m
where (m.rma_case_id = p_case.id
or (p_case.service_item_id is not null and m.service_item_id = p_case.service_item_id))
and m.role in ('invoice', 'vendor_doc'))
-- v2.11: brands that need no invoice (Intel, WD…).
or exists (select 1 from public.rma_brands b
where lower(btrim(b.name)) = lower(btrim(coalesce(p_case.brand, ''))) and not b.invoice_needed);
v_fee := p_case.fee_status in ('accepted','paid','waived');
if not v_doc and not v_fee then
v := array_append(v, 'Add the customer''s invoice (or a warranty-check screenshot) and get the handling fee accepted.');
elsif not v_doc then
v := array_append(v, 'Add the customer''s invoice (or a warranty-check screenshot).');
elsif not v_fee then
v := array_append(v, 'Get the handling fee accepted, or ask a lead to waive it.');
end if;
end if;
elsif p_to = 'back_from_vendor' then
if p_case.vendor_result is null then
v := array_append(v, 'Record what the vendor did.');
elsif p_case.vendor_result = 'replaced' and coalesce(btrim(p_case.replacement_serial), '') = '' then
v := array_append(v, 'Type the serial of the replacement part.');
end if;
if not p_case.return_confirmed then
v := array_append(v, 'Choose how the part goes back to the customer.');
end if;
elsif p_to = 'ready_to_return' then
if not p_case.return_confirmed then
v := array_append(v, 'Choose how the part goes back to the customer.');
end if;
elsif p_to = 'returning' then
if coalesce(btrim(p_case.return_awb), '') = '' then
v := array_append(v, 'Add the courier AWB number for the return.');
end if;
elsif p_to = 'closed' then
if p_case.disposition is null then
v := array_append(v, 'Say how this ended — pick a disposition.');
end if;
if p_case.fee_status not in ('n_a','paid','waived') then
v := array_append(v, 'Settle the handling fee first — mark it paid, or ask a lead to waive it.');
end if;
end if;
return v;
end $$;

create or replace function public.rma_serial(p_case_id text, p jsonb)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_me public.profiles := public._neo_me();
  x jsonb := case when jsonb_typeof(coalesce(p, '{}'::jsonb)) = 'object' then p else '{}'::jsonb end;
  v_case public.rma_cases;
  v_new public.rma_cases;
  v_method text;
  v_serial text;
  v_again text;
  v_note text;
  v_media bigint;
  v_row public.service_media;
  v_prev text;
  v_how text;
begin
  if not public.has_module('rma', 'desk') then raise exception 'NEO_DENIED: You don''t have access to the RMA desk.'; end if;
  perform public._rma_lock(array[p_case_id]);
  select * into v_case from public.rma_cases where id = p_case_id;
  if not found then raise exception 'NEO_GATE: That part no longer exists.'; end if;
  if v_case.stage = 'closed' then raise exception 'NEO_STALE: This RMA is closed. Reopen it to see how it ended.'; end if;
  v_method := public._jtxt(x, 'method', 20);
  if v_method is null or v_method not in ('barcode', 'text', 'manual', 'none') then
    raise exception 'NEO_GATE: Say how the serial number was read.';
  end if;
  v_serial := public._jtxt(x, 'serial', 80, 'The serial number');
  v_again := public._jtxt(x, 'again', 80, 'The serial number');
  v_note := public._jtxt(x, 'note', 300, 'The note');
  v_media := public._jint(x, 'media_id', 'The photo', 1, 2147483647);
  if v_method = 'none' then
    v_serial := null;
    if v_note is null or length(v_note) < 4 then raise exception 'NEO_GATE: Say why the part has no serial number.'; end if;
  else
    if length(public._serial_norm(v_serial)) < 3 then raise exception 'NEO_GATE: Type the serial number.'; end if;
    if v_method = 'manual' and public._serial_norm(v_again) is distinct from public._serial_norm(v_serial) then
      raise exception 'NEO_GATE: The two serial numbers are not the same. Read the part again and type it once more.';
    end if;
  end if;
  -- The photo: this part's own, or one of its ticket item's.
  if v_media is not null then
    select * into v_row from public.service_media m
     where m.id = v_media and (m.rma_case_id = v_case.id
       or (v_case.service_item_id is not null and m.service_item_id = v_case.service_item_id));
    if not found then raise exception 'NEO_GATE: That photo is not on this part.'; end if;
    if v_row.role is distinct from 'serial_label' then
      if v_row.rma_case_id is distinct from v_case.id then raise exception 'NEO_GATE: Change that photo on the ticket it belongs to.'; end if;
      update public.service_media set role = 'serial_label', customer_visible = false where id = v_media;
    end if;
  elsif v_case.serial_rule and not exists (select 1 from public.service_media m
      where (m.rma_case_id = v_case.id or (v_case.service_item_id is not null and m.service_item_id = v_case.service_item_id))
        and m.role = 'serial_label') then
    raise exception 'NEO_GATE: Add a clear photo of the serial number first.';
  end if;
  v_prev := public._flag_set('neo.serial');
  update public.rma_cases
     set serial = case when v_method = 'none' then serial else v_serial end,
         serial_method = v_method, serial_media_id = v_media, serial_at = now(),
         serial_by = v_me.email, serial_by_name = v_me.full_name, serial_note = v_note,
         serial_cross_at = null, serial_cross_by = null, serial_cross_name = null
   where id = p_case_id
  returning * into v_new;
  perform public._flag_restore('neo.serial', v_prev);
  v_how := case v_method when 'barcode' then 'read from the barcode in the photo' when 'text' then 'read from the print in the photo'
                         when 'manual' then 'typed twice by hand' else '' end;
  perform public._rma_ev(p_case_id, 'edit',
    case when v_method = 'none' then 'No serial number on this part: ' || v_note
         else 'Serial number ' || v_serial || ', ' || v_how || '.'
           || case when coalesce(btrim(v_case.serial), '') <> '' and public._serial_norm(v_case.serial) <> public._serial_norm(v_serial) then ' Before: ' || v_case.serial || '.' else '' end end,
    false, null, null, jsonb_strip_nulls(jsonb_build_object('serial_method', v_method, 'media_id', v_media)), 'staff', v_me.email, v_me.full_name);
  return to_jsonb(v_new);
end $$;
revoke all on function public.rma_serial(text, jsonb) from public, anon;
grant execute on function public.rma_serial(text, jsonb) to authenticated;

-- A second person, without being shown the serial, types what they read.
create or replace function public.rma_serial_cross(p_case_id text, p_serial text)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_me public.profiles := public._neo_me();
  v_case public.rma_cases;
  v_new public.rma_cases;
  v_ok boolean;
begin
  if not public.has_module('rma', 'desk') then raise exception 'NEO_DENIED: You don''t have access to the RMA desk.'; end if;
  if p_serial is null or length(public._serial_norm(p_serial)) < 3 then raise exception 'NEO_GATE: Type the serial number you read on the part.'; end if;
  if length(p_serial) > 80 then raise exception 'NEO_GATE: The serial number is too long.'; end if;
  perform public._rma_lock(array[p_case_id]);
  select * into v_case from public.rma_cases where id = p_case_id;
  if not found then raise exception 'NEO_GATE: That part no longer exists.'; end if;
  if v_case.stage = 'closed' then raise exception 'NEO_STALE: This RMA is closed. Reopen it to see how it ended.'; end if;
  if v_case.serial_method is null or v_case.serial_method = 'none' then raise exception 'NEO_GATE: Record the serial number first.'; end if;
  if lower(v_case.serial_by) = lower(v_me.email) then raise exception 'NEO_GATE: Someone else has to cross-check it: you recorded this serial number.'; end if;
  v_ok := public._serial_norm(p_serial) = public._serial_norm(v_case.serial);
  if v_ok then
    update public.rma_cases set serial_cross_at = now(), serial_cross_by = v_me.email, serial_cross_name = v_me.full_name
     where id = p_case_id returning * into v_new;
  else
    v_new := v_case;
  end if;
  perform public._rma_ev(p_case_id, 'edit',
    case when v_ok then 'Serial number cross-checked: the same.' else 'Serial number cross-check did not match: read as ' || btrim(p_serial) || '.' end,
    false, null, null, jsonb_build_object('serial_cross', v_ok), 'staff', v_me.email, v_me.full_name);
  return jsonb_build_object('match', v_ok, 'unit', to_jsonb(v_new));
end $$;
revoke all on function public.rma_serial_cross(text, text) from public, anon;
grant execute on function public.rma_serial_cross(text, text) to authenticated;

-- ── 2. who gave the part to the QC lead, and when ──────────────────────────
alter table public.rma_intakes
  add column handed_by text check (handed_by is null or length(handed_by) <= 120),
  add column handed_to text check (handed_to is null or length(handed_to) <= 120),
  add column handed_at timestamptz;

create or replace function public._rma_handover(p_intake_id text, p jsonb, p_me profiles)
returns boolean
language plpgsql security definer
set search_path = public
as $$
declare
  v_by text := public._jtxt(p, 'handed_by', 120, 'Who gave the part');
  v_to text := public._jtxt(p, 'handed_to', 120, 'Who it was given to');
  v_at timestamptz := public._jts(p, 'handed_at', 'The date and time it was given');
  r record;
begin
  if v_by is null and v_at is null then return false; end if;
  if v_by is null then raise exception 'NEO_GATE: Write who gave the part.'; end if;
  if v_at is null then raise exception 'NEO_GATE: Add the date and time it was given.'; end if;
  if v_at > now() + interval '10 minutes' then raise exception 'NEO_GATE: The date and time it was given is in the future.'; end if;
  if v_at < now() - interval '2 years' then raise exception 'NEO_GATE: Check the date it was given.'; end if;
  update public.rma_intakes set handed_by = v_by, handed_to = coalesce(v_to, handed_to), handed_at = v_at where id = p_intake_id;
  if not found then raise exception 'NEO_GATE: That arrival no longer exists.'; end if;
  for r in select rc.id from public.rma_cases rc where rc.intake_id = p_intake_id order by rc.id loop
    perform public._rma_ev(r.id, 'edit',
      'Given to ' || coalesce(v_to, 'the QC lead') || ' by ' || v_by || ' on ' || to_char(v_at at time zone 'Asia/Kolkata', 'DD Mon YYYY, FMHH12:MI am') || '.',
      false, null, null, jsonb_build_object('handover', true), 'staff', p_me.email, p_me.full_name);
  end loop;
  return true;
end $$;
revoke all on function public._rma_handover(text, jsonb, profiles) from public, anon, authenticated;

create or replace function public.rma_handover(p_intake_id text, p jsonb)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_me public.profiles := public._neo_me();
  v_row public.rma_intakes;
begin
  if not public.has_module('rma', 'desk') then raise exception 'NEO_DENIED: You don''t have access to the RMA desk.'; end if;
  if p is null or jsonb_typeof(p) <> 'object' or not public._rma_handover(p_intake_id, p, v_me) then
    raise exception 'NEO_GATE: Write who gave the part, and when.';
  end if;
  select * into v_row from public.rma_intakes where id = p_intake_id;
  return to_jsonb(v_row);
end $$;
revoke all on function public.rma_handover(text, jsonb) from public, anon;
grant execute on function public.rma_handover(text, jsonb) to authenticated;

create or replace function public.rma_create(p jsonb)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
v_me public.profiles := public._neo_me();
v_desk boolean := public.has_module('rma', 'desk') or public.has_module('service', 'desk');
v_crid uuid;
v_existing text;
v_res jsonb;
begin
if p is null or jsonb_typeof(p) <> 'object' then raise exception 'NEO_GATE: The request is empty.'; end if;
v_crid := public._juuid(p, 'client_request_id');
if v_crid is not null then
select id into v_existing from public.rma_intakes where client_request_id = v_crid;
if found then return public._rma_create_result(v_existing, true); end if;
end if;
-- v2.11: no return method on the form = decided later (tg_rma_cases_return_given).
perform set_config('neo.rma_ret_given',
  case when nullif(btrim(coalesce(p ->> 'return_method', '')), '') is null then '0' else '1' end, true);
begin
v_res := public._rma_create(p, v_me, v_desk);
-- v2.18: who gave it to the QC lead, and when.
perform public._rma_handover(v_res ->> 'intake_id', p, v_me);
return v_res;
exception when unique_violation then
if v_crid is not null then
select id into v_existing from public.rma_intakes where client_request_id = v_crid;
if found then return public._rma_create_result(v_existing, true); end if;
end if;
raise;
end;
end $$;
revoke all on function public.rma_create(jsonb) from public, anon;
grant execute on function public.rma_create(jsonb) to authenticated;

-- ── 3. deleting a ticket ───────────────────────────────────────────────────
create table public.ticket_deleters (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  added_at   timestamptz not null default now(),
  added_by   text
);
comment on table public.ticket_deleters is 'v2.18: who besides the owner may delete an RMA ticket, with a reason.';
alter table public.ticket_deleters enable row level security;
revoke all on public.ticket_deleters from public, anon, authenticated;

create table public.deleted_tickets (
  id               bigint generated always as identity primary key,
  kind             text not null check (kind in ('rma')),
  ref_id           text not null,
  public_code      text,
  label            text,
  customer_name    text,
  stage            text,
  reason           text check (reason is null or length(reason) <= 500),
  deleted_at       timestamptz not null default now(),
  deleted_by       text not null,
  deleted_by_name  text,
  snapshot         jsonb not null,
  restored_at      timestamptz,
  restored_by      text
);
comment on table public.deleted_tickets is 'v2.18: every deleted RMA ticket, whole, so the owner can restore it. Read and written only by the rma_delete() family.';
create index deleted_tickets_at_idx on public.deleted_tickets (deleted_at desc);
alter table public.deleted_tickets enable row level security;
revoke all on public.deleted_tickets from public, anon, authenticated;

create or replace function public._may_delete(p_me profiles)
returns boolean language sql stable security definer
set search_path = public
as $$ select coalesce(p_me.tier, 0) >= 5 or exists (select 1 from public.ticket_deleters d where d.profile_id = p_me.id) $$;
revoke all on function public._may_delete(profiles) from public, anon, authenticated;

create or replace function public.rma_can_delete()
returns jsonb language plpgsql stable security definer
set search_path = public
as $$
declare v_me public.profiles := public._neo_me();
begin
  return jsonb_build_object('can', public._may_delete(v_me), 'owner', coalesce(v_me.tier, 0) >= 5);
end $$;
revoke all on function public.rma_can_delete() from public, anon;
grant execute on function public.rma_can_delete() to authenticated;

create or replace function public.rma_delete(p_case_id text, p_reason text)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_me public.profiles := public._neo_me();
  v_owner boolean := coalesce(v_me.tier, 0) >= 5;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_case public.rma_cases;
  v_intake public.rma_intakes;
  v_job public.service_jobs;
  v_snap jsonb;
  v_id bigint;
begin
  if not public._may_delete(v_me) then raise exception 'NEO_DENIED: You can''t delete tickets.'; end if;
  if not v_owner and (v_reason is null or length(v_reason) < 5) then raise exception 'NEO_GATE: Write why this ticket is deleted.'; end if;
  if length(v_reason) > 500 then raise exception 'NEO_GATE: Keep the reason under 500 characters.'; end if;
  perform public._rma_lock(array[p_case_id]);
  select * into v_case from public.rma_cases where id = p_case_id;
  if not found then raise exception 'NEO_STALE: That ticket is already gone.'; end if;
  select * into v_intake from public.rma_intakes where id = v_case.intake_id for update;
  if v_case.service_job_id is not null then
    select * into v_job from public.service_jobs where id = v_case.service_job_id;
    if v_case.holds_ticket and v_case.stage <> 'closed' and v_job.stage is distinct from 'closed' then
      raise exception 'NEO_GATE: Ticket % is waiting for this part. Release the part from it first, then delete.', coalesce(v_job.public_code, '');
    end if;
  end if;
  v_snap := jsonb_build_object(
    'case', to_jsonb(v_case), 'intake', to_jsonb(v_intake),
    'events', coalesce((select jsonb_agg(to_jsonb(e) order by e.id) from public.rma_events e where e.case_id = p_case_id), '[]'::jsonb),
    'media', coalesce((select jsonb_agg(to_jsonb(m) order by m.id) from public.service_media m where m.rma_case_id = p_case_id), '[]'::jsonb),
    'shipments', coalesce((select jsonb_agg(to_jsonb(s)) from public.rma_shipment_items s where s.case_id = p_case_id), '[]'::jsonb),
    'questions', coalesce((select jsonb_agg(to_jsonb(q)) from public.customer_questions q where q.kind = 'rma' and q.ref_id = p_case_id), '[]'::jsonb));
  insert into public.deleted_tickets (kind, ref_id, public_code, label, customer_name, stage, reason, deleted_by, deleted_by_name, snapshot)
  values ('rma', p_case_id, v_case.public_code, public._rma_label(v_case.kind, v_case.brand, v_case.model),
          coalesce(v_case.owner_name, v_intake.sender_name), v_case.stage, v_reason, v_me.email, v_me.full_name, v_snap)
  returning id into v_id;
  delete from public.customer_questions where kind = 'rma' and ref_id = p_case_id;
  -- a photo that is also the ticket's stays with the ticket
  update public.service_media set rma_case_id = null where rma_case_id = p_case_id and job_id is not null;
  delete from public.rma_cases where id = p_case_id;
  if not exists (select 1 from public.rma_cases rc where rc.intake_id = v_case.intake_id) then
    delete from public.rma_intakes where id = v_case.intake_id;
  end if;
  if v_job.id is not null then
    insert into public.service_events (job_id, kind, actor_kind, actor_email, actor_name, body, customer_visible, client_at, meta)
    values (v_job.id, 'rma', 'staff', v_me.email, v_me.full_name,
            'RMA ' || v_case.public_code || ' was deleted' || coalesce(': ' || v_reason, '') || '.', false, now(), jsonb_build_object('rma_deleted', v_case.public_code));
  end if;
  return jsonb_build_object('id', v_id, 'public_code', v_case.public_code);
end $$;
revoke all on function public.rma_delete(text, text) from public, anon;
grant execute on function public.rma_delete(text, text) to authenticated;

create or replace function public.rma_deleted_list()
returns jsonb language plpgsql stable security definer
set search_path = public
as $$
declare v_me public.profiles := public._neo_me();
begin
  if coalesce(v_me.tier, 0) < 5 then raise exception 'NEO_DENIED: Only the owner sees deleted tickets.'; end if;
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.deleted_at desc) from (
    select d.id, d.public_code, d.label, d.customer_name, d.stage, d.reason, d.deleted_at, d.deleted_by, d.deleted_by_name, d.restored_at, d.restored_by
      from public.deleted_tickets d order by d.deleted_at desc limit 300) x), '[]'::jsonb);
end $$;
revoke all on function public.rma_deleted_list() from public, anon;
grant execute on function public.rma_deleted_list() to authenticated;

-- Puts one row back: every column the table has now that is not generated.
create or replace function public._restore_row(p_table text, p_row jsonb)
returns void language plpgsql security definer
set search_path = public
as $$
declare v_cols text;
begin
  if p_table not in ('rma_intakes', 'rma_cases', 'rma_events', 'service_media', 'rma_shipment_items', 'customer_questions') then
    raise exception 'not a ticket table: %', p_table;
  end if;
  select string_agg(quote_ident(c.column_name), ', ' order by c.ordinal_position) into v_cols
    from information_schema.columns c
   where c.table_schema = 'public' and c.table_name = p_table and c.is_generated = 'NEVER' and p_row ? c.column_name;
  execute format('insert into public.%I (%s) overriding system value select %s from jsonb_populate_record(null::public.%I, $1)', p_table, v_cols, v_cols, p_table) using p_row;
end $$;
revoke all on function public._restore_row(text, jsonb) from public, anon, authenticated;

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
  return jsonb_build_object('id', v_d.ref_id, 'public_code', v_d.public_code);
end $$;
revoke all on function public.rma_restore(bigint) from public, anon;
grant execute on function public.rma_restore(bigint) to authenticated;

commit;
