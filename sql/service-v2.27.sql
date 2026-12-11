-- ════════════════════════════════════════════════════════════════════════════
--  Server v2.27 — testing a build again, with the owner's approval
--  (owner, 2026-12-11: "there is not an option to do the stress and
--  benchmarking once the stress test is done and if the qc failed … give an
--  option for this with approval of the super admin … with a text field for
--  the reason").
--
--  Once the stress test is signed off, a build that has every check ticked is
--  Finished and leaves the bench; one with checks open keeps a greyed-out
--  sign-off. Either way it could not be tested again. Now:
--    1. Someone in the Builds team (QC desk, technician or lead) ASKS to test
--       a signed-off build again, with a reason (qc_retest_request).
--    2. The owner (rank 5) approves or declines it in Super admin
--       (qc_retest_decide). Nothing changes before that.
--    3. On approval the server clears the sign-off and puts a Finished build
--       back into QC testing, so it is on every bench again. Earlier runs stay
--       in the build's stress log; the approval is noted in its diagnostics
--       (__retest) and kept in qc_retest_requests.
--  A build already handed over to the customer is not tested again here: a PC
--  that comes back is a Service ticket.
--
--  v2.26 is kept for the approved "who may do what" rules (not written yet).
--  Touches no existing function. Rollback: sql/service-v2.27-rollback.sql.
--  Tests: sql/service-v2.27.tests.sql. Run it as ONE transaction.
-- ════════════════════════════════════════════════════════════════════════════

create table if not exists public.qc_retest_requests (
  id               bigint generated always as identity primary key,
  ticket_id        text not null references public.tickets(id) on delete cascade,
  reason           text not null check (length(btrim(reason)) between 5 and 500),
  verdict          text check (verdict in ('passed', 'failed')),   -- the QC result shown when asked
  status           text not null default 'pending' check (status in ('pending', 'approved', 'declined', 'cancelled')),
  asked_by_email   text not null,
  asked_by_name    text not null,
  asked_at         timestamptz not null default now(),
  decided_by_email text,
  decided_by_name  text,
  decided_at       timestamptz,
  note             text                                     -- the owner's reason on a decline
);
-- One waiting request per build.
create unique index if not exists qc_retest_one_pending on public.qc_retest_requests (ticket_id) where status = 'pending';
create index if not exists qc_retest_ticket on public.qc_retest_requests (ticket_id, asked_at desc);
alter table public.qc_retest_requests enable row level security;
revoke all on public.qc_retest_requests from public, anon, authenticated;

-- The approver: rank 5 (same rule as the technician requests of v2.25).
create or replace function public._qc_retest_approver_ok()
returns boolean language sql stable security definer set search_path = public as $f$
  select exists (select 1 from public.profiles p
                  where p.id = auth.uid() and p.active and coalesce(p.is_staff, false) and p.tier >= 5)
$f$;

create or replace function public._qc_retest_json(r public.qc_retest_requests)
returns jsonb language sql stable security definer set search_path = public as $f$
  select jsonb_build_object('id', r.id, 'ticket_id', r.ticket_id, 'reason', r.reason, 'verdict', r.verdict,
    'status', r.status, 'asked_by', r.asked_by_name, 'asked_by_email', r.asked_by_email, 'asked_at', r.asked_at,
    'decided_by', r.decided_by_name, 'decided_at', r.decided_at, 'note', r.note,
    'customer', (select t.customer_name from public.tickets t where t.id = r.ticket_id),
    'code', upper(right(r.ticket_id, 6)))
$f$;

-- Ask to test a signed-off build again.
create or replace function public.qc_retest_request(p_ticket_id text, p_reason text, p_verdict text default null)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare
  v_me public.profiles := public._neo_me();
  v_reason text := regexp_replace(btrim(coalesce(p_reason, '')), '\s+', ' ', 'g');
  v_t public.tickets;
  v_r public.qc_retest_requests;
begin
  if coalesce(public.module_role('qc'), '') not in ('desk', 'tech', 'lead') then
    raise exception 'NEO_DENIED: Only the Builds team can ask to test a build again.';
  end if;
  if length(v_reason) < 5 then raise exception 'NEO_GATE: Say why it needs testing again (at least a few words).'; end if;
  if length(v_reason) > 500 then raise exception 'NEO_GATE: Keep the reason under 500 characters.'; end if;
  select * into v_t from public.tickets where id = p_ticket_id for share;
  if not found then raise exception 'NEO_GATE: That build no longer exists.'; end if;
  if coalesce(v_t.diagnostics ->> '__stressSignedOff', '') <> 'true' then
    raise exception 'NEO_GATE: This build''s stress test is not signed off, so it can be tested on the bench already.';
  end if;
  if v_t.handed_over_at is not null then
    raise exception 'NEO_GATE: This build was handed over to the customer. A PC that comes back goes in as a Service ticket.';
  end if;
  if exists (select 1 from public.qc_retest_requests r where r.ticket_id = p_ticket_id and r.status = 'pending') then
    raise exception 'NEO_GATE: A re-test of this build is already waiting for approval.';
  end if;
  insert into public.qc_retest_requests (ticket_id, reason, verdict, asked_by_email, asked_by_name)
  values (p_ticket_id, v_reason, case when p_verdict in ('passed', 'failed') then p_verdict end,
          lower(v_me.email), v_me.full_name)
  returning * into v_r;
  return jsonb_build_object('ok', true, 'request', public._qc_retest_json(v_r));
end $f$;

-- The person who asked (or the owner) takes a waiting request back.
create or replace function public.qc_retest_cancel(p_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare
  v_me public.profiles := public._neo_me();
  v_r public.qc_retest_requests;
begin
  select * into v_r from public.qc_retest_requests where id = p_id for update;
  if not found or v_r.status <> 'pending' then
    raise exception 'NEO_GATE: That request is not waiting any more.';
  end if;
  if lower(v_r.asked_by_email) <> lower(v_me.email) and not public._qc_retest_approver_ok() then
    raise exception 'NEO_DENIED: Only the person who asked can take the request back.';
  end if;
  update public.qc_retest_requests set status = 'cancelled', decided_by_email = lower(v_me.email),
         decided_by_name = v_me.full_name, decided_at = now()
   where id = p_id;
  return jsonb_build_object('ok', true);
end $f$;

-- For a build's stress panel: its latest request, who approves, and what I may do.
create or replace function public.qc_retest_status(p_ticket_id text)
returns jsonb language plpgsql stable security definer set search_path = public as $f$
declare
  v_me public.profiles := public._neo_me();
  v_r public.qc_retest_requests;
  v_can boolean := coalesce(public.module_role('qc'), '') in ('desk', 'tech', 'lead');
begin
  if not v_can and not public._qc_retest_approver_ok() then
    raise exception 'NEO_DENIED: Only the Builds team can see re-test requests.';
  end if;
  select * into v_r from public.qc_retest_requests where ticket_id = p_ticket_id order by asked_at desc, id desc limit 1;
  return jsonb_build_object(
    'can_ask', v_can,
    'can_approve', public._qc_retest_approver_ok(),
    'approver', (select string_agg(p.full_name, ', ' order by p.full_name) from public.profiles p
                  where p.active and coalesce(p.is_staff, false) and p.tier >= 5),
    'latest', case when v_r.id is null then null
                   else public._qc_retest_json(v_r) || jsonb_build_object('mine', lower(v_r.asked_by_email) = lower(v_me.email)) end);
end $f$;

-- How many wait for the owner (0 for everyone else): part of the Super admin dot.
create or replace function public.qc_retest_count()
returns integer language plpgsql stable security definer set search_path = public as $f$
declare v_me public.profiles := public._neo_me();
begin
  if not public._qc_retest_approver_ok() then return 0; end if;
  return (select count(*)::int from public.qc_retest_requests where status = 'pending');
end $f$;

-- Waiting requests and the last 15 decided ones, for Super admin.
create or replace function public.qc_retest_requests()
returns jsonb language plpgsql stable security definer set search_path = public as $f$
declare v_me public.profiles := public._neo_me();
begin
  if not public._qc_retest_approver_ok() then
    raise exception 'NEO_DENIED: Only the owner (rank 5) approves a re-test.';
  end if;
  return jsonb_build_object(
    'pending', coalesce((select jsonb_agg(public._qc_retest_json(r) order by r.asked_at)
                           from public.qc_retest_requests r where r.status = 'pending'), '[]'::jsonb),
    'recent', coalesce((select jsonb_agg(public._qc_retest_json(x) order by x.decided_at desc)
                          from (select * from public.qc_retest_requests r where r.status <> 'pending'
                                 order by r.decided_at desc nulls last limit 15) x), '[]'::jsonb));
end $f$;

-- Approve (the build is opened for testing now) or decline.
create or replace function public.qc_retest_decide(p_id bigint, p_approve boolean, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare
  v_me public.profiles := public._neo_me();
  v_r public.qc_retest_requests;
  v_t public.tickets;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not public._qc_retest_approver_ok() then
    raise exception 'NEO_DENIED: Only the owner (rank 5) approves a re-test.';
  end if;
  if length(coalesce(v_note, '')) > 300 then raise exception 'NEO_GATE: Keep the note under 300 characters.'; end if;
  select * into v_r from public.qc_retest_requests where id = p_id for update;
  if not found or v_r.status <> 'pending' then
    raise exception 'NEO_GATE: That request is not waiting any more.';
  end if;
  if coalesce(p_approve, false) then
    select * into v_t from public.tickets where id = v_r.ticket_id for update;
    if not found then raise exception 'NEO_GATE: That build no longer exists. Decline the request.'; end if;
    if v_t.handed_over_at is not null then
      raise exception 'NEO_GATE: The build was handed over to the customer since this was asked. Decline the request.';
    end if;
    -- The sign-off is cleared, a Finished build goes back to QC testing, and
    -- the approval is noted; the stress log and run count are kept.
    update public.tickets
       set diagnostics = coalesce(diagnostics, '{}'::jsonb)
                         || jsonb_build_object('__stressSignedOff', false, '__stressSignedOffAt', null,
                              '__retest', jsonb_build_object('approved_at', now(), 'approved_by', v_me.full_name,
                                'asked_by', v_r.asked_by_name, 'reason', v_r.reason, 'request_id', v_r.id,
                                'runs_before', coalesce(diagnostics -> '__stressRuns', '0'::jsonb))),
           status = case when status = 'completed' then 'qc_testing' else status end,
           completed_at = case when status = 'completed' then null else completed_at end,
           updated_at = now()
     where id = v_r.ticket_id;
  end if;
  update public.qc_retest_requests
     set status = case when coalesce(p_approve, false) then 'approved' else 'declined' end,
         decided_by_email = lower(v_me.email), decided_by_name = v_me.full_name, decided_at = now(), note = v_note
   where id = p_id
  returning * into v_r;
  return jsonb_build_object('ok', true, 'request', public._qc_retest_json(v_r));
end $f$;

revoke all on function public._qc_retest_approver_ok() from public, anon, authenticated;
revoke all on function public._qc_retest_json(public.qc_retest_requests) from public, anon, authenticated;
revoke all on function public.qc_retest_request(text, text, text) from public, anon;
revoke all on function public.qc_retest_cancel(bigint) from public, anon;
revoke all on function public.qc_retest_status(text) from public, anon;
revoke all on function public.qc_retest_count() from public, anon;
revoke all on function public.qc_retest_requests() from public, anon;
revoke all on function public.qc_retest_decide(bigint, boolean, text) from public, anon;
grant execute on function public.qc_retest_request(text, text, text) to authenticated;
grant execute on function public.qc_retest_cancel(bigint) to authenticated;
grant execute on function public.qc_retest_status(text) to authenticated;
grant execute on function public.qc_retest_count() to authenticated;
grant execute on function public.qc_retest_requests() to authenticated;
grant execute on function public.qc_retest_decide(bigint, boolean, text) to authenticated;
