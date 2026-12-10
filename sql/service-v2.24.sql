-- ════════════════════════════════════════════════════════════════════════════
--  Server v2.24 — two fixes from the 2026-12-09 bug hunt (owner 2026-12-10):
--    A. a warranty part's customer is never our own technician ("Yes, write it");
--    B. declining EXTRA work keeps the approved repair going ("fix the next group");
--    C. the serial and customer lookups use India's date for "warranty over"
--       (they used the server's UTC date: from midnight to 5:30 am a warranty
--       that ended yesterday still showed as current; rma_step was right);
--    D. a field check-out with "Revisit needed" or "Parts needed" clears the
--       old visit time (only "Customer absent" did): it was offered again,
--       booked in the past, and "Left shop" from the phone made it late;
--    E. a ticket handed over to the customer stays closed (owner: "Block
--       reopening it"): reopened and handed over again, its first bill was
--       replaced while the first payments still counted.
--
--  ── A ──────────────────────────────────────────────────────────────────────
--  A technician who brings a part in from the field (rma_intakes.sender_kind =
--  'our_tech') is entered as its sender, with his own phone. Two server rules
--  then took him for the customer:
--    * get_rma_public — the customer's tracking page — checked the last 4
--      digits against owner_phone, else the SENDER's phone: the customer could
--      not open their own page, and the technician's digits did.
--    * rma_move → "Open paid repair" (converted_to_repair) — made the new
--      service ticket in the technician's name and phone.
--  The Customers desk (care-model.js rmaCase) already says "a part our own
--  technician brought in: the sender is staff, never the customer". This
--  applies the same rule on the server, once, in two helpers:
--    1. the part's owner (owner_phone set) — owner_name / owner_phone;
--    2. else the sender, unless he is our technician;
--    3. else the customer on the linked service ticket (service_job_id).
--  The app's trackingPhone (rma.js) follows the same rule in the same release,
--  so the WhatsApp link and "Customer view" use the digits this page checks.
--
--  ── B ──────────────────────────────────────────────────────────────────────
--  A quote sent while a repair is under way ("Extra work — send a quote", from
--  In service) moves the ticket to Quoted. service_quote_decide then treated a
--  decline like the decline of a first quote: Ready for collection (Closed for
--  on-site) with the outcome "Quote declined", although the customer had
--  approved the repair and it was half done. Now, when the ticket has an earlier
--  approved or partly approved quote, a decline sends it back to the stage it
--  was at when this quote was sent (its history), else to Approved, and the
--  work goes on. A first quote declined still ends the job, as before.
--
--  HOW: the functions are PATCHED, not retyped. Each is read from the live
--  database (pg_get_functiondef), the exact lines to change (the phone and
--  name in A, the decline branch in B) are swapped, and the result is run. A line that is not found exactly
--  once stops the whole migration, so it can only apply on top of the v2.23
--  definitions (live since 2026-12-09) and can never silently undo them.
--  Rollback: sql/service-v2.24-rollback.sql. Tests: sql/service-v2.24.tests.sql.
--
--  Needs v2.23 live. Not applied by this file's author: the owner applies it.
-- ════════════════════════════════════════════════════════════════════════════

-- ── 1. Who is this part's customer ─────────────────────────────────────────
-- Helpers for the two functions below, which run as their owner; nobody calls
-- them over the API (execute revoked).
create or replace function public._rma_customer_phone(p_case public.rma_cases, p_intake public.rma_intakes)
returns text language sql stable set search_path = public as $f$
  select case
    when nullif(btrim(p_case.owner_phone), '') is not null then btrim(p_case.owner_phone)
    when coalesce(p_intake.sender_kind, '') <> 'our_tech'
         and nullif(btrim(p_intake.sender_phone), '') is not null then btrim(p_intake.sender_phone)
    else (select nullif(btrim(sj.customer_phone), '') from public.service_jobs sj where sj.id = p_case.service_job_id)
  end
$f$;

-- The name that goes with that phone (same three steps).
create or replace function public._rma_customer_name(p_case public.rma_cases, p_intake public.rma_intakes)
returns text language sql stable set search_path = public as $f$
  select case
    when nullif(btrim(p_case.owner_phone), '') is not null then nullif(btrim(p_case.owner_name), '')
    when coalesce(p_intake.sender_kind, '') <> 'our_tech'
         and nullif(btrim(p_intake.sender_phone), '') is not null
      then coalesce(nullif(btrim(p_intake.sender_name), ''), nullif(btrim(p_case.owner_name), ''))
    else coalesce((select nullif(btrim(sj.customer_name), '') from public.service_jobs sj where sj.id = p_case.service_job_id),
                  nullif(btrim(p_case.owner_name), ''))
  end
$f$;

revoke all on function public._rma_customer_phone(public.rma_cases, public.rma_intakes) from public, anon, authenticated;
revoke all on function public._rma_customer_name(public.rma_cases, public.rma_intakes) from public, anon, authenticated;

-- ── 2. Patch get_rma_public and rma_move (A), service_quote_decide (B) ────
do $mig$
declare
  r record;
  v_def text;
  v_n int;
begin
  for r in
    select * from (values
      (1, 'public.get_rma_public(text,text)',
       $o$if right(regexp_replace(coalesce(nullif(btrim(v_case.owner_phone), ''), v_intake.sender_phone, ''), '[^0-9]', '', 'g'), 4)$o$,
       $n$if right(regexp_replace(coalesce(public._rma_customer_phone(v_case, v_intake), ''), '[^0-9]', '', 'g'), 4)$n$),
      (2, 'public.rma_move(text,text,text,text,boolean,jsonb)',
       $o$if not public.phone_ok(coalesce(nullif(btrim(v_case.owner_phone), ''), v_intake.sender_phone)) then$o$,
       $n$if not public.phone_ok(public._rma_customer_phone(v_case, v_intake)) then$n$),
      (3, 'public.rma_move(text,text,text,text,boolean,jsonb)',
       $o$'customer_name', coalesce(nullif(btrim(v_case.owner_name), ''), v_intake.sender_name, 'Customer'),$o$,
       $n$'customer_name', coalesce(public._rma_customer_name(v_case, v_intake), 'Customer'),$n$),
      (4, 'public.rma_move(text,text,text,text,boolean,jsonb)',
       $o$'customer_phone', coalesce(nullif(btrim(v_case.owner_phone), ''), v_intake.sender_phone),$o$,
       $n$'customer_phone', public._rma_customer_phone(v_case, v_intake),$n$),
      (5, 'public.service_quote_decide(text,integer[],text,text)',
       $o$  if v_status = 'declined' then
    v_body := 'Quote declined.';$o$,
       $n$  if v_status = 'declined' and exists (select 1 from public.service_quotes x
       where x.job_id = v_q.job_id and x.version < v_q.version and x.status in ('approved', 'partly_approved')) then
    -- v2.24: extra work declined on a job the customer already approved. The
    -- approved work goes on, from where the ticket was when this quote was sent.
    v_to := coalesce((select e.from_stage from public.service_events e
                       where e.job_id = v_job.id and e.to_stage = 'quoted'
                         and e.from_stage is not null and e.from_stage <> 'quoted'
                       order by e.at desc, e.id desc limit 1), 'approved');
    v_body := 'Extra work declined. The work already approved goes on.';
    v_job_out := public.service_move(v_job.id, 'quoted', v_to, v_body, true, '{}'::jsonb);
  elsif v_status = 'declined' then
    v_body := 'Quote declined.';$n$)
,
      -- C (steps 6-8): the serial and customer lookups judge "warranty over"
      -- by India's date, like rma_step; current_date is UTC on this server.
      (6, 'public.serial_history(text)',
       $o$filter (where rc.stage <> 'closed' or rc.warranty_until is null or rc.warranty_until >= current_date), '[]'::jsonb),$o$,
       $n$filter (where rc.stage <> 'closed' or rc.warranty_until is null or rc.warranty_until >= (now() at time zone 'Asia/Kolkata')::date), '[]'::jsonb),$n$),
      (7, 'public.serial_history(text)',
       $o$count(*) filter (where rc.stage = 'closed' and rc.warranty_until is not null and rc.warranty_until < current_date)$o$,
       $n$count(*) filter (where rc.stage = 'closed' and rc.warranty_until is not null and rc.warranty_until < (now() at time zone 'Asia/Kolkata')::date)$n$),
      (8, 'public.customer_history(text)',
       $o$'warranty_over', rc.warranty_until is not null and rc.warranty_until < current_date,$o$,
       $n$'warranty_over', rc.warranty_until is not null and rc.warranty_until < (now() at time zone 'Asia/Kolkata')::date,$n$)
,
      -- D (steps 9-10): a check-out with "Revisit needed" or "Parts needed"
      -- clears the visit time, as "Customer absent" already did.
      (9, 'public.record_field_activity(jsonb)',
       $o$visit_start = case when v_absent then null else visit_start end,$o$,
       $n$visit_start = case when v_kind = 'departed' and v_outcome in ('customer_absent', 'revisit_needed', 'parts_needed') then null else visit_start end,$n$),
      (10, 'public.record_field_activity(jsonb)',
       $o$visit_end = case when v_absent then null else visit_end end$o$,
       $n$visit_end = case when v_kind = 'departed' and v_outcome in ('customer_absent', 'revisit_needed', 'parts_needed') then null else visit_end end$n$)
,
      -- E (step 11): a handed-over ticket cannot be moved out of Closed.
      (11, 'public.service_move(text,text,text,text,boolean,jsonb)',
       $o$if v_conv is null and p_to = v_job.stage then
raise exception 'NEO_GATE: The ticket is already at %.', public._svc_stage_label(p_to);
end if;
if v_conv is not null and v_job.model_version < 2 then$o$,
       $n$if v_conv is null and p_to = v_job.stage then
raise exception 'NEO_GATE: The ticket is already at %.', public._svc_stage_label(p_to);
end if;
-- v2.24 (owner 2026-12-10): a ticket handed over to the customer (closed with
-- a bill: only service_handover sets bill_total) stays closed. A second
-- handover replaced the first bill while the first payments still counted.
if v_job.stage = 'closed' and v_job.bill_total is not null and p_to is distinct from 'closed'
and coalesce(current_setting('neo.migrating', true), '') <> '1' then
raise exception 'NEO_GATE: This ticket was handed over to the customer, so it stays closed. For more work, make a new ticket.';
end if;
if v_conv is not null and v_job.model_version < 2 then$n$)
    ) as t(step, fn, old_text, new_text)
    order by step
  loop
    v_def := pg_get_functiondef(r.fn::regprocedure);
    v_n := (length(v_def) - length(replace(v_def, r.old_text, ''))) / length(r.old_text);
    if v_n <> 1 then
      raise exception 'v2.24 step %: % has the line to change % time(s), not once. Nothing was changed.', r.step, r.fn, v_n;
    end if;
    execute replace(v_def, r.old_text, r.new_text);
  end loop;
end
$mig$;
