-- ════════════════════════════════════════════════════════════════════════════
--  Rollback of server v2.24: get_rma_public and rma_move go back to the v2.23
--  rule (owner, else the sender, even our own technician), the two helpers are
--  dropped, and service_quote_decide declines every quote the old way again.
--  The same line-swap as v2.24, the other way round: a line that is not found
--  exactly once stops it and changes nothing.
-- ════════════════════════════════════════════════════════════════════════════
do $rb$
declare
  r record;
  v_def text;
  v_n int;
begin
  for r in
    select * from (values
      (1, 'public.get_rma_public(text,text)',
       $n$if right(regexp_replace(coalesce(public._rma_customer_phone(v_case, v_intake), ''), '[^0-9]', '', 'g'), 4)$n$,
       $o$if right(regexp_replace(coalesce(nullif(btrim(v_case.owner_phone), ''), v_intake.sender_phone, ''), '[^0-9]', '', 'g'), 4)$o$),
      (2, 'public.rma_move(text,text,text,text,boolean,jsonb)',
       $n$if not public.phone_ok(public._rma_customer_phone(v_case, v_intake)) then$n$,
       $o$if not public.phone_ok(coalesce(nullif(btrim(v_case.owner_phone), ''), v_intake.sender_phone)) then$o$),
      (3, 'public.rma_move(text,text,text,text,boolean,jsonb)',
       $n$'customer_name', coalesce(public._rma_customer_name(v_case, v_intake), 'Customer'),$n$,
       $o$'customer_name', coalesce(nullif(btrim(v_case.owner_name), ''), v_intake.sender_name, 'Customer'),$o$),
      (4, 'public.rma_move(text,text,text,text,boolean,jsonb)',
       $n$'customer_phone', public._rma_customer_phone(v_case, v_intake),$n$,
       $o$'customer_phone', coalesce(nullif(btrim(v_case.owner_phone), ''), v_intake.sender_phone),$o$),
      (5, 'public.service_quote_decide(text,integer[],text,text)',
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
    v_body := 'Quote declined.';$n$,
       $o$  if v_status = 'declined' then
    v_body := 'Quote declined.';$o$)
,
      (6, 'public.serial_history(text)',
       $o$filter (where rc.stage <> 'closed' or rc.warranty_until is null or rc.warranty_until >= (now() at time zone 'Asia/Kolkata')::date), '[]'::jsonb),$o$,
       $n$filter (where rc.stage <> 'closed' or rc.warranty_until is null or rc.warranty_until >= current_date), '[]'::jsonb),$n$),
      (7, 'public.serial_history(text)',
       $o$count(*) filter (where rc.stage = 'closed' and rc.warranty_until is not null and rc.warranty_until < (now() at time zone 'Asia/Kolkata')::date)$o$,
       $n$count(*) filter (where rc.stage = 'closed' and rc.warranty_until is not null and rc.warranty_until < current_date)$n$),
      (8, 'public.customer_history(text)',
       $o$'warranty_over', rc.warranty_until is not null and rc.warranty_until < (now() at time zone 'Asia/Kolkata')::date,$o$,
       $n$'warranty_over', rc.warranty_until is not null and rc.warranty_until < current_date,$n$)
,
      (9, 'public.record_field_activity(jsonb)',
       $o$visit_start = case when v_kind = 'departed' and v_outcome in ('customer_absent', 'revisit_needed', 'parts_needed') then null else visit_start end,$o$,
       $n$visit_start = case when v_absent then null else visit_start end,$n$),
      (10, 'public.record_field_activity(jsonb)',
       $o$visit_end = case when v_kind = 'departed' and v_outcome in ('customer_absent', 'revisit_needed', 'parts_needed') then null else visit_end end$o$,
       $n$visit_end = case when v_absent then null else visit_end end$n$)
,
      (11, 'public.service_move(text,text,text,text,boolean,jsonb)',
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
if v_conv is not null and v_job.model_version < 2 then$n$,
       $o$if v_conv is null and p_to = v_job.stage then
raise exception 'NEO_GATE: The ticket is already at %.', public._svc_stage_label(p_to);
end if;
if v_conv is not null and v_job.model_version < 2 then$o$)
    ) as t(step, fn, from_text, to_text)
    order by step
  loop
    v_def := pg_get_functiondef(r.fn::regprocedure);
    v_n := (length(v_def) - length(replace(v_def, r.from_text, ''))) / length(r.from_text);
    if v_n <> 1 then
      raise exception 'v2.24 rollback step %: % has the line % time(s), not once. Nothing was changed.', r.step, r.fn, v_n;
    end if;
    execute replace(v_def, r.from_text, r.to_text);
  end loop;
end
$rb$;

drop function if exists public._rma_customer_name(public.rma_cases, public.rma_intakes);
drop function if exists public._rma_customer_phone(public.rma_cases, public.rma_intakes);
