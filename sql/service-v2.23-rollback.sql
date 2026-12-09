-- =============================================================================
-- service-v2.23-rollback.sql — puts back exactly what v2.23 changed, as it was
-- on 9 Dec 2026 (definitions read from the live database before v2.23).
-- Use only if v2.23 breaks something at work. The failure rows v2.23 wrote
-- ('service:…' / 'rma:…' in tracker_lookup_failures) are left; they expire
-- by themselves within a day.
-- =============================================================================

-- ── 1 + 2. Repair and warranty tracking, as before v2.23 ─────────────────────
create or replace function public.get_service_public(code text, phone4 text)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public'
as $$
declare
v_code text := upper(btrim(coalesce($1, '')));
v_p4 text := btrim(coalesce($2, ''));
v_job public.service_jobs;
begin
if v_code = '' or v_p4 !~ '^[0-9]{4}$' then return null; end if;
select * into v_job from public.service_jobs sj
where sj.public_code = v_code
and right(regexp_replace(coalesce(sj.customer_phone, ''), '[^0-9]', '', 'g'), 4) = v_p4;
if not found then return null; end if;
return jsonb_build_object(
'public_code',   v_job.public_code,
'stage',         v_job.stage,
'stage_since',   v_job.stage_since,
'waiting_party', v_job.waiting_party,
'device_label',  v_job.device_label,
'job_kind',      v_job.job_kind,
'customer_name', v_job.customer_name,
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

create or replace function public.get_rma_public(code text, phone4 text)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public'
as $$
declare
v_code text := upper(btrim(coalesce($1, '')));
v_p4 text := btrim(coalesce($2, ''));
v_case public.rma_cases;
v_intake public.rma_intakes;
v_vendor text;
v_vendor_kind text;
begin
if v_code = '' or v_p4 !~ '^[0-9]{4}$' then return null; end if;
select * into v_case from public.rma_cases rc where rc.public_code = v_code;
if not found then return null; end if;
select * into v_intake from public.rma_intakes where id = v_case.intake_id;
if right(regexp_replace(coalesce(nullif(btrim(v_case.owner_phone), ''), v_intake.sender_phone, ''), '[^0-9]', '', 'g'), 4)
is distinct from v_p4 then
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

-- ── 3. Avatars, as before v2.23 ──────────────────────────────────────────────
drop policy if exists "avatar read staff" on storage.objects;
drop policy if exists "avatar read all" on storage.objects;
create policy "avatar read all" on storage.objects for select to public
  using (bucket_id = 'avatars'::text);
drop policy if exists "avatar write own" on storage.objects;
create policy "avatar write own" on storage.objects for insert to authenticated
  with check ((bucket_id = 'avatars'::text) and ((storage.foldername(name))[1] = (auth.uid())::text));
drop policy if exists "avatar update own" on storage.objects;
create policy "avatar update own" on storage.objects for update to authenticated
  using ((bucket_id = 'avatars'::text) and ((storage.foldername(name))[1] = (auth.uid())::text));
update storage.buckets set file_size_limit = null, allowed_mime_types = null where id = 'avatars';

-- ── 4. The sign-up trigger function, as before ───────────────────────────────
alter function public.handle_new_user() reset search_path;
revoke execute on function public.handle_new_user() from supabase_auth_admin;
grant execute on function public.handle_new_user() to public, anon, authenticated;

-- ── 5. profiles grants, as before ────────────────────────────────────────────
grant insert, delete on public.profiles to authenticated;

-- ── 6. tickets.status: no shape rule ─────────────────────────────────────────
alter table public.tickets drop constraint if exists tickets_status_shape;
