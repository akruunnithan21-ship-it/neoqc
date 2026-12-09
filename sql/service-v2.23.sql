-- =============================================================================
-- service-v2.23.sql — tracker lock for repairs and warranty claims, staff-only
-- avatars, and four loose ends (security list, 9 Dec 2026)
-- -----------------------------------------------------------------------------
-- Owner, 9 Dec 2026: agreed the security list order and said "Yes, go on" to
-- the database fixes. Rows #8, #9 and #13 of the list, plus the status rule
-- from #2. Dropping the backup_20261105 schema (#14) is NOT in here: it waits
-- for the owner's word.
--
-- WHAT CHANGES
--   1. Repair and warranty tracking (get_service_public, get_rma_public):
--      after 8 wrong tries for one code in 15 minutes, every try for that code
--      (the right digits too) answers {"locked": true} until the 15 minutes
--      pass. It is the lock builds have had since v2.21, in the same table
--      (tracker_lookup_failures, keys 'service:<code>' / 'rma:<code>'). Before,
--      anyone holding a code (a receipt photo, a forwarded link) could try all
--      10,000 phone endings. The tracker page already says "Too many tries for
--      this code. Wait 15 minutes". A code that is not a code (wrong letters or
--      length) is answered "not found" straight away and not written down.
--      The two functions become VOLATILE (they now write a row on a miss); the
--      website calls them with POST, which allows that.
--   2. get_service_public sends the customer's FIRST name only (the page only
--      ever showed the first name; the full name was in the answer).
--   3. Avatars (storage bucket "avatars"): only ACTIVE STAFF may upload, change
--      or list photos; the bucket takes images only (JPEG, PNG, WebP) up to
--      3 MB, as the website already asks. The photos still show everywhere by
--      their public link. Before, any signed-in account (a self-made sign-up
--      too) could upload any file of any size into this public bucket.
--   4. handle_new_user (the sign-up trigger, runs with admin rights): fixed
--      search_path, and callers lose EXECUTE on it (only Supabase's login
--      service, supabase_auth_admin, keeps it; a trigger needs no caller).
--   5. profiles: signed-in accounts lose their INSERT and DELETE grants. No
--      rule allowed them (row security refused every row), and nothing in the
--      app, website or importers inserts or deletes a profile directly.
--   6. tickets.status may hold only lowercase letters and _ (at most 40
--      characters): awaiting, building, waiting_qc, qc_testing, completed. A
--      status can never carry HTML to the Builds dashboard (list #2).
--
-- WHO NOTICES
--   Nobody at work. A customer who types 8 wrong phone endings for one repair
--   or warranty code waits 15 minutes, as for builds. A staff member who tries
--   to upload a non-image or a photo over 3 MB is told the upload failed.
--
-- Undo: sql/service-v2.23-rollback.sql. Tests: sql/service-v2.23.tests.sql.
-- =============================================================================

-- ── 1 + 2. Repair tracking ───────────────────────────────────────────────────
create or replace function public.get_service_public(code text, phone4 text)
 returns jsonb
 language plpgsql
 volatile security definer
 set search_path to 'public'
as $$
declare
v_code text := upper(btrim(coalesce($1, '')));
v_p4 text := btrim(coalesce($2, ''));
v_key text;
v_job public.service_jobs;
begin
if v_code !~ '^[A-Z0-9-]{3,24}$' or v_p4 !~ '^[0-9]{4}$' then return null; end if;
-- v2.23: 8 misses for this code in 15 minutes lock it (as get_build_public).
v_key := 'service:' || v_code;
if (select count(*) from public.tracker_lookup_failures f
    where f.code_key = v_key and f.at > now() - interval '15 minutes') >= 8 then
  return jsonb_build_object('locked', true);
end if;
select * into v_job from public.service_jobs sj
where sj.public_code = v_code
and right(regexp_replace(coalesce(sj.customer_phone, ''), '[^0-9]', '', 'g'), 4) = v_p4;
if not found then
  insert into public.tracker_lookup_failures (code_key) values (v_key);
  delete from public.tracker_lookup_failures where at < now() - interval '1 day';
  return null;
end if;
return jsonb_build_object(
'public_code',   v_job.public_code,
'stage',         v_job.stage,
'stage_since',   v_job.stage_since,
'waiting_party', v_job.waiting_party,
'device_label',  v_job.device_label,
'job_kind',      v_job.job_kind,
'customer_name', nullif(split_part(btrim(coalesce(v_job.customer_name, '')), ' ', 1), ''),
'promised_at',   v_job.promised_at,
'outcome',       v_job.outcome,
'handled_by',    nullif(split_part(btrim(coalesce(v_job.assignee, '')), ' ', 1), ''),
'created_at',    v_job.created_at,
'received_at',   v_job.received_at,
'ready_at',      v_job.ready_at,
'closed_at',     v_job.closed_at,
'service_type',  v_job.service_type,
'visit_start',   v_job.visit_start,
'visit_end',     v_job.visit_end,
'est_minutes',   v_job.est_minutes,
'events', coalesce((
select jsonb_agg(jsonb_build_object('at', e.at, 'body', e.body, 'to_stage', e.to_stage) order by e.at desc)
from (select se.at, se.body, se.to_stage from public.service_events se
where se.job_id = v_job.id and se.customer_visible
order by se.at desc limit 100) e), '[]'::jsonb),
'rma_units', coalesce((
select jsonb_agg(jsonb_build_object(
'public_code', rc.public_code,
'label', public._rma_label(rc.kind, rc.brand, rc.model),
'kind', rc.kind,
'stage', rc.stage,
'return_method', rc.return_method,
'disposition', rc.disposition,
'stage_since', rc.stage_since,
'holds_ticket', rc.holds_ticket,
'waiting_party', case when rc.stage = 'with_vendor' then public._rma_party(rc.brand, vd.public_name, vd.kind) end)
order by rc.created_at, rc.intake_seq, rc.id)
from public.rma_cases rc
left join public.rma_vendors vd on vd.id = rc.vendor_id
where rc.service_job_id = v_job.id), '[]'::jsonb));
end $$;

-- ── 1. Warranty-claim tracking ───────────────────────────────────────────────
create or replace function public.get_rma_public(code text, phone4 text)
 returns jsonb
 language plpgsql
 volatile security definer
 set search_path to 'public'
as $$
declare
v_code text := upper(btrim(coalesce($1, '')));
v_p4 text := btrim(coalesce($2, ''));
v_key text;
v_case public.rma_cases;
v_intake public.rma_intakes;
v_vendor text;
v_vendor_kind text;
begin
if v_code !~ '^[A-Z0-9-]{3,24}$' or v_p4 !~ '^[0-9]{4}$' then return null; end if;
-- v2.23: 8 misses for this code in 15 minutes lock it (as get_build_public).
v_key := 'rma:' || v_code;
if (select count(*) from public.tracker_lookup_failures f
    where f.code_key = v_key and f.at > now() - interval '15 minutes') >= 8 then
  return jsonb_build_object('locked', true);
end if;
select * into v_case from public.rma_cases rc where rc.public_code = v_code;
if not found then
  insert into public.tracker_lookup_failures (code_key) values (v_key);
  delete from public.tracker_lookup_failures where at < now() - interval '1 day';
  return null;
end if;
select * into v_intake from public.rma_intakes where id = v_case.intake_id;
if right(regexp_replace(coalesce(nullif(btrim(v_case.owner_phone), ''), v_intake.sender_phone, ''), '[^0-9]', '', 'g'), 4)
is distinct from v_p4 then
  insert into public.tracker_lookup_failures (code_key) values (v_key);
  delete from public.tracker_lookup_failures where at < now() - interval '1 day';
  return null;
end if;
select public_name, kind into v_vendor, v_vendor_kind from public.rma_vendors where id = v_case.vendor_id;
v_vendor := public._rma_party(v_case.brand, v_vendor, v_vendor_kind);
return jsonb_build_object(
'public_code',      v_case.public_code,
'label',            public._rma_label(v_case.kind, v_case.brand, v_case.model),
'kind',             v_case.kind,
'stage',            v_case.stage,
'stage_since',      v_case.stage_since,
'created_at',       v_case.created_at,
'received_at',      v_intake.received_at,
'return_method',    v_case.return_method,
'disposition',      v_case.disposition,
'vendor_result',    case when v_case.vendor_result in ('replaced','repaired','credit_note','rejected','shipped_to_customer')
then v_case.vendor_result end,
'waiting_party',    case when v_case.stage = 'with_vendor' then v_vendor end,
'expected_back_at', case when v_case.stage = 'with_vendor' then v_case.expected_back_at end,
'handled_by',       nullif(split_part(btrim(coalesce(v_case.handler_name, '')), ' ', 1), ''),
'linked_job_code',  (select sj.public_code from public.service_jobs sj where sj.id = v_case.service_job_id),
'events', coalesce((
select jsonb_agg(jsonb_build_object('at', e.at, 'body', e.body, 'to_stage', e.to_stage) order by e.at desc)
from (select re.at, re.body, re.to_stage from public.rma_events re
where re.case_id = v_case.id and re.customer_visible
order by re.at desc limit 100) e), '[]'::jsonb));
end $$;

-- ── 3. Avatars: active staff only; images up to 3 MB ─────────────────────────
drop policy if exists "avatar read all" on storage.objects;
drop policy if exists "avatar read staff" on storage.objects;
create policy "avatar read staff" on storage.objects for select to authenticated
  using (bucket_id = 'avatars' and (select public.is_staff()));

drop policy if exists "avatar write own" on storage.objects;
create policy "avatar write own" on storage.objects for insert to authenticated
  with check (bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.is_staff()));

drop policy if exists "avatar update own" on storage.objects;
create policy "avatar update own" on storage.objects for update to authenticated
  using (bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.is_staff()))
  with check (bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.is_staff()));

update storage.buckets
   set file_size_limit = 3145728,
       allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
 where id = 'avatars';

-- ── 4. The sign-up trigger function ──────────────────────────────────────────
alter function public.handle_new_user() set search_path = public;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
grant execute on function public.handle_new_user() to supabase_auth_admin;

-- ── 5. profiles: no direct insert or delete for signed-in accounts ───────────
revoke insert, delete on public.profiles from anon, authenticated;

-- ── 6. tickets.status: a word, never markup ──────────────────────────────────
alter table public.tickets drop constraint if exists tickets_status_shape;
alter table public.tickets add constraint tickets_status_shape
  check (status is null or status ~ '^[a-z][a-z_]{0,39}$');
