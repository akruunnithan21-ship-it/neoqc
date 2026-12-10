-- ════════════════════════════════════════════════════════════════════════════
--  Tests for server v2.24 (a warranty part's customer is never our own
--  technician; declined extra work keeps the repair). THROWAWAY database only: a copy of the live schema at v2.23,
--  v2.24 not applied yet. Run from the repository folder:
--    psql -v ON_ERROR_STOP=1 -f sql/service-v2.24.tests.sql
--  Everything runs in ONE transaction that is rolled back at the end, so the
--  database is left as it was. The tracker is called as anon and rma_move as a
--  signed-in staff account (request.jwt.claims), the way PostgREST runs them.
--  Order: the v2.23 behaviour first (the bug), then v2.24, then the rollback
--  (the old behaviour is back), then v2.24 again.
-- ════════════════════════════════════════════════════════════════════════════
\set QUIET on
set client_min_messages = warning;
begin;

create or replace function public._ok(p boolean, p_what text) returns void language plpgsql as $$
begin if p is distinct from true then raise exception 'FAIL: %', p_what; end if; end $$;

-- Run one statement as a caller and return its value as text, or 'ERR: …'.
create or replace function public._t24(p_who text, p_sql text) returns text language plpgsql as $$
declare v_id uuid; v text;
begin
  if p_who = 'anon' then
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    set local role anon;
  else
    select id into v_id from public.profiles where email = p_who;
    perform set_config('request.jwt.claims',
      json_build_object('sub', v_id, 'email', p_who, 'role', 'authenticated')::text, true);
    set local role authenticated;
  end if;
  begin
    execute p_sql into v;
  exception when others then
    v := 'ERR: ' || sqlerrm;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

-- The tracker page as the customer: 'open', 'no' or 'locked'.
create or replace function public._page24(p_code text, p_pin text) returns text language plpgsql as $$
declare v text;
begin
  delete from public.tracker_lookup_failures where code_key = 'rma:' || p_code;
  v := public._t24('anon', format('select public.get_rma_public(%L, %L)::text', p_code, p_pin));
  return case when v is null then 'no' when v like 'ERR:%' then v when v like '%"locked"%' then 'locked' else 'open' end;
end $$;

-- ── test people and rows ───────────────────────────────────────────────────
insert into auth.users (email, raw_user_meta_data) values ('t24lead@t', '{"full_name":"Lead Test"}');
update public.profiles set is_staff = true, active = true, tier = 3, full_name = 'Lead Test' where email = 't24lead@t';

-- The ticket the field part belongs to: the real customer.
insert into public.service_jobs (id, public_code, customer_name, customer_phone)
values ('t24job', 'T24JOB', 'Real Customer', '9847000111');
-- A: our technician brought it in from that job, with his own phone.
insert into public.rma_intakes (id, source, sender_kind, sender_name, sender_phone)
values ('t24inA', 'field', 'our_tech', 'Tech Person', '9847999222');
insert into public.rma_cases (id, public_code, intake_id, service_job_id, kind, stage, fault)
values ('t24A', 'T24A', 't24inA', 't24job', 'ssd', 'customer_decision', 'Dead SSD');
-- B: a customer walked in with it.
insert into public.rma_intakes (id, source, sender_kind, sender_name, sender_phone)
values ('t24inB', 'walk_in', 'customer', 'Walk In', '9847555333');
insert into public.rma_cases (id, public_code, intake_id, kind, stage)
values ('t24B', 'T24B', 't24inB', 'ram', 'received');
-- C: our technician again, but the owner is written on the part.
insert into public.rma_intakes (id, source, sender_kind, sender_name, sender_phone)
values ('t24inC', 'field', 'our_tech', 'Tech Person', '9847999222');
insert into public.rma_cases (id, public_code, intake_id, kind, stage, owner_name, owner_phone)
values ('t24C', 'T24C', 't24inC', 'gpu', 'received', 'Owner Person', '9847444777');
-- D: our technician, no owner, no ticket: nobody to tell.
insert into public.rma_intakes (id, source, sender_kind, sender_name, sender_phone)
values ('t24inD', 'field', 'our_tech', 'Tech Person', '9847999222');
insert into public.rma_cases (id, public_code, intake_id, kind, stage)
values ('t24D', 'T24D', 't24inD', 'psu', 'customer_decision');

-- B: quotes. Record an answer as the lead, return the ticket's stage + outcome.
create or replace function public._decide24(p_quote text) returns text language plpgsql as $$
declare v text;
begin
  v := public._t24('t24lead@t', format('select (public.service_quote_decide(%L, %L::int[], %L))::text', p_quote, '{}', 'counter'));
  if v like 'ERR:%' then return v; end if;
  return (select sj.stage || '/' || coalesce(sj.outcome, '-') from public.service_jobs sj
          join public.service_quotes q on q.job_id = sj.id where q.id = p_quote);
end $$;
-- Test tickets are made directly, as a server function would (neo.rpc).
select set_config('neo.rpc', '1', true);
-- J1 (in the shop): SSD approved, repair under way, then extra work quoted.
insert into public.service_jobs (id, public_code, customer_name, customer_phone, service_type, model_version, stage)
values ('t24j1', 'T24J1', 'Quote One', '9847100001', 'in_store', 2, 'quoted');
insert into public.service_quotes (id, job_id, version, lines, total, status, approved_total)
values ('t24q1a', 't24j1', 1, '[{"n":1,"text":"SSD","qty":1,"amount":3000}]', 3000, 'approved', 3000),
       ('t24q1b', 't24j1', 2, '[{"n":1,"text":"Screen","qty":1,"amount":5000}]', 5000, 'sent', null);
insert into public.service_events (job_id, kind, from_stage, to_stage, body)
values ('t24j1', 'stage', 'approved', 'in_service', 'Repair started'),
       ('t24j1', 'stage', 'in_service', 'quoted', 'Extra work quoted');
-- J2: a first quote, nothing approved before.
insert into public.service_jobs (id, public_code, customer_name, customer_phone, service_type, model_version, stage)
values ('t24j2', 'T24J2', 'Quote Two', '9847100002', 'in_store', 2, 'quoted');
insert into public.service_quotes (id, job_id, version, lines, total, status)
values ('t24q2', 't24j2', 1, '[{"n":1,"text":"Board","qty":1,"amount":9000}]', 9000, 'sent');
-- J3 (on-site): approved before, no history of the move to Quoted.
insert into public.service_jobs (id, public_code, customer_name, customer_phone, service_type, model_version, stage, site_area)
values ('t24j3', 'T24J3', 'Quote Three', '9847100003', 'on_site', 2, 'quoted', 'Kakkanad');
insert into public.service_quotes (id, job_id, version, lines, total, status, approved_total)
values ('t24q3a', 't24j3', 1, '[{"n":1,"text":"Fan","qty":1,"amount":800}]', 800, 'partly_approved', 800),
       ('t24q3b', 't24j3', 2, '[{"n":1,"text":"PSU","qty":1,"amount":4000}]', 4000, 'sent', null);
-- E: J5 was handed over (closed with a bill); J6 was closed without one.
insert into public.service_jobs (id, public_code, customer_name, customer_phone, service_type, model_version, stage, bill_total)
values ('t24j5', 'T24J5', 'Handed Five', '9847100005', 'in_store', 2, 'closed', 1500),
       ('t24j6', 'T24J6', 'Closed Six', '9847100006', 'in_store', 2, 'closed', null);
select set_config('neo.rpc', '', true);

-- ── 1. v2.23 (live now): the bugs ──────────────────────────────────────────
select public._ok(public._page24('T24A', '9222') = 'open', 'v2.23: the technician''s last 4 open part A (the bug)');
select public._ok(public._page24('T24A', '0111') = 'no',   'v2.23: the real customer cannot open part A (the bug)');
savepoint before_e;
select public._ok(public._t24('t24lead@t', $q$select (public.service_move('t24j5', 'closed', 'in_service', 'Redo', true, '{}'::jsonb))::text$q$) not like 'ERR:%',
  'v2.23: a handed-over ticket can be reopened (the bug)');
rollback to savepoint before_e;
savepoint before_b;
select public._ok(public._decide24('t24q1b') = 'ready/declined', 'v2.23: declining the extra work ends J1''s repair (the bug)');
rollback to savepoint before_b;

-- ── 2. v2.24 ───────────────────────────────────────────────────────────────
\i sql/service-v2.24.sql
select public._ok(public._page24('T24A', '0111') = 'open', 'v2.24: the ticket''s customer opens part A');
select public._ok(public._page24('T24A', '9222') = 'no',   'v2.24: the technician''s digits no longer open part A');
select public._ok(public._page24('T24B', '5333') = 'open', 'v2.24: a walk-in customer still opens their part');
select public._ok(public._page24('T24C', '4777') = 'open', 'v2.24: the owner on the part opens it');
select public._ok(public._page24('T24C', '9222') = 'no',   'v2.24: the technician does not open part C');
select public._ok(public._page24('T24D', '9222') = 'no',   'v2.24: part D (no customer) does not open for the technician');
select public._ok(public._page24('T24A', '12ab') = 'no',   'v2.24: a malformed PIN still answers nothing');

-- The helpers: nobody calls them over the API.
select public._ok(public._t24('anon', 'select public._rma_customer_phone(c, i) from public.rma_cases c, public.rma_intakes i limit 1') like 'ERR:%permission denied%',
  'v2.24: anon cannot call _rma_customer_phone');
select public._ok(public._t24('t24lead@t', 'select public._rma_customer_name(c, i) from public.rma_cases c, public.rma_intakes i limit 1') like 'ERR:%permission denied%',
  'v2.24: a signed-in account cannot call _rma_customer_name');

-- Open paid repair from part A: the new ticket is the customer's, not the technician's.
select public._ok(public._t24('t24lead@t',
  $q$select (public.rma_move('t24A', 'customer_decision', 'closed', null, true, '{"disposition":"converted_to_repair"}'::jsonb) ->> 'followup_job_code') is not null$q$) = 'true',
  'v2.24: Open paid repair works for part A');
select public._ok((select sj.customer_name = 'Real Customer' and sj.customer_phone like '%9847000111'
                     from public.service_jobs sj join public.rma_cases c on c.followup_job_id = sj.id where c.id = 't24A'),
  'v2.24: the paid repair is in the real customer''s name and phone');
-- Part D has nobody to make a ticket for.
select public._ok(public._t24('t24lead@t',
  $q$select public.rma_move('t24D', 'customer_decision', 'closed', null, true, '{"disposition":"converted_to_repair"}'::jsonb)::text$q$)
  like 'ERR:%Add the customer''s phone number%',
  'v2.24: part D asks for the customer''s phone instead of using the technician''s');

-- B: declined extra work keeps the repair going; a first quote still ends it.
select public._ok(public._decide24('t24q1b') = 'in_service/-', 'v2.24: J1 goes back to In service, no outcome');
select public._ok((select status from public.service_quotes where id = 't24q1b') = 'declined', 'v2.24: the extra quote is recorded as declined');
select public._ok((select body from public.service_events where job_id = 't24j1' order by id desc limit 1) like 'Extra work declined%',
  'v2.24: the history says the extra work was declined');
select public._ok(public._decide24('t24q2') = 'ready/declined', 'v2.24: a first quote declined still goes to Ready');
select public._ok(public._decide24('t24q3b') = 'approved/-', 'v2.24: J3 (no history) falls back to Approved');

-- E: a handed-over ticket stays closed; one closed without a handover still moves.
select public._ok(public._t24('t24lead@t', $q$select (public.service_move('t24j5', 'closed', 'in_service', 'Redo', true, '{}'::jsonb))::text$q$)
  like 'ERR:%handed over to the customer%', 'v2.24: a handed-over ticket cannot be reopened');
select public._ok((select stage from public.service_jobs where id = 't24j5') = 'closed', 'v2.24: J5 is still closed');
select public._ok(public._t24('t24lead@t', $q$select (public.service_move('t24j6', 'closed', 'received', 'Back in', true, '{}'::jsonb))::text$q$) not like 'ERR:%',
  'v2.24: a ticket closed without a handover can still be moved');

-- D: checking out with "Revisit needed" clears the visit time.
select set_config('neo.rpc', '1', true);
insert into public.service_jobs (id, public_code, customer_name, customer_phone, service_type, model_version, stage, site_area, visit_start, visit_end)
values ('t24j4', 'T24J4', 'Visit Four', '9847100004', 'on_site', 2, 'on_site', 'Edappally', now() - interval '3 hours', now() - interval '1 hour');
select set_config('neo.rpc', '', true);
select public._ok(public._t24('t24lead@t', format($q$select (public.record_field_activity(%L::jsonb))::text$q$,
  json_build_object('client_request_id', gen_random_uuid(), 'kind', 'departed', 'outcome', 'revisit_needed', 'ref_type', 'service_job', 'ref_id', 't24j4')::text)) not like 'ERR:%',
  'v2.24: check-out with Revisit needed is recorded');
select public._ok((select stage = 'revisit_needed' and visit_start is null and visit_end is null from public.service_jobs where id = 't24j4'),
  'v2.24: Revisit needed clears the old visit time');

-- C: the lookups use India's date, and still answer.
select public._ok(pg_get_functiondef('public.serial_history(text)'::regprocedure) not like '%current_date%'
              and pg_get_functiondef('public.customer_history(text)'::regprocedure) not like '%current_date%',
  'v2.24: no UTC current_date left in the two lookups');
select public._ok(public._t24('t24lead@t', $q$select (public.serial_history('NOSUCHSERIAL24'))::text$q$) not like 'ERR:%', 'v2.24: serial_history still runs');
select public._ok(public._t24('t24lead@t', $q$select (public.customer_history('9847000111'))::text$q$) not like 'ERR:%', 'v2.24: customer_history still runs');

-- ── 3. rollback: the v2.23 rule is back, helpers gone ──────────────────────
\i sql/service-v2.24-rollback.sql
select public._ok(public._page24('T24A', '9222') = 'open', 'rollback: back to the v2.23 rule');
select public._ok(not exists (select 1 from pg_proc where proname in ('_rma_customer_phone', '_rma_customer_name')), 'rollback: helpers dropped');
-- The rollback restored v2.23 byte for byte.
select public._ok(md5(pg_get_functiondef('public.get_rma_public(text,text)'::regprocedure)) = '9b6f320d6696ae71ea957bce4c1026e4',
  'rollback: get_rma_public is exactly the v2.23 definition');
select public._ok(md5(pg_get_functiondef('public.rma_move(text,text,text,text,boolean,jsonb)'::regprocedure)) = '2bbb107dc989d34b74396a53ea8b344a',
  'rollback: rma_move is exactly the v2.23 definition');
select public._ok(md5(pg_get_functiondef('public.service_quote_decide(text,integer[],text,text)'::regprocedure)) = '9571bfc7b7be97fd6006607d65b51f72',
  'rollback: service_quote_decide is exactly the v2.23 definition');
select public._ok(md5(pg_get_functiondef('public.serial_history(text)'::regprocedure)) = '7db1bd6c5182eebdaae23a62bbb1428e',
  'rollback: serial_history is exactly the v2.23 definition');
select public._ok(md5(pg_get_functiondef('public.customer_history(text)'::regprocedure)) = 'afb6e434e4c303364e28def1903a5fc5',
  'rollback: customer_history is exactly the v2.23 definition');
select public._ok(md5(pg_get_functiondef('public.record_field_activity(jsonb)'::regprocedure)) = 'f6f89fa92a4900dffda63f5f9a110b7e',
  'rollback: record_field_activity is exactly the v2.23 definition');
select public._ok(md5(pg_get_functiondef('public.service_move(text,text,text,text,boolean,jsonb)'::regprocedure)) = '4e345a77cf50d5d3bd5eafdcd4d4bc8a',
  'rollback: service_move is exactly the v2.23 definition');

-- ── 4. v2.24 again ─────────────────────────────────────────────────────────
\i sql/service-v2.24.sql
select public._ok(public._page24('T24A', '0111') = 'open', 'v2.24 again: the ticket''s customer opens part A');

\echo 'v2.24: all checks passed (rolling back, nothing is kept)'
rollback;
