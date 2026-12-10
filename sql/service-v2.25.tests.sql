-- ════════════════════════════════════════════════════════════════════════════
--  Tests for server v2.25 (technicians without a login, changes approved by the owner). THROWAWAY database
--  only: a copy of the live schema, v2.25 not applied yet. From the repo folder:
--    psql -v ON_ERROR_STOP=1 -f sql/service-v2.25.tests.sql
--  One transaction, rolled back at the end. Calls run as a signed-in staff
--  account (request.jwt.claims + role authenticated), as PostgREST runs them.
--  Order: before (the old refusal), v2.25, the rollback, v2.25 again.
-- ════════════════════════════════════════════════════════════════════════════
\set QUIET on
set client_min_messages = warning;
begin;

create or replace function public._ok(p boolean, p_what text) returns void language plpgsql as $$
begin if p is distinct from true then raise exception 'FAIL: %', p_what; end if; end $$;

-- Run one statement as a caller and return its value as text, or 'ERR: …'.
create or replace function public._t25(p_who text, p_sql text) returns text language plpgsql as $$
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

-- ── test people ────────────────────────────────────────────────────────────
-- The throwaway copy's auth.users is a stub: give it the sign-in column.
alter table auth.users add column if not exists last_sign_in_at timestamptz;
create temp table p25 (email text, name text, tier int, signed boolean, qc text, svc text, bpool boolean, spool boolean);
insert into p25 values
  ('own25@t',   'Owner TwentyFive', 5, true,  null,   null,   false, false),
  ('lead25@t',  'Lead TwentyFive',  3, true,  null,   null,   false, false),
  ('desk25@t',  'Desk TwentyFive',  2, true,  'desk', 'desk', false, false),
  ('acct25@t',  'Account Tech',     2, true,  'tech', 'tech', true,  true),    -- a senior technician: signed in
  ('ph25@t',    'Placeholder Tech', 1, false, 'tech', 'tech', true,  true);    -- like the trainee@ logins
insert into auth.users (id, last_sign_in_at)
select md5(email)::uuid, case when signed then now() - interval '3 days' end from p25;
insert into public.profiles (id, email, full_name, tier, active, is_staff)
select md5(email)::uuid, email, name, tier, true, true from p25;
insert into public.module_access (profile_id, module, role)
select md5(email)::uuid, 'qc', qc from p25 where qc is not null
union all select md5(email)::uuid, 'service', svc from p25 where svc is not null;
insert into public.staff_work (profile_id, build_pool, service_pool, build_level, capacity_points, max_jobs, updated_at, phone_only)
select md5(email)::uuid, bpool, spool, 'junior', 5, 3, now(), false from p25;

-- A build and a service ticket to hand around (made as a server function would).
select set_config('neo.migrating', '1', true);
insert into public.tickets (id, type, customer_name, status, specs) values ('t25b', 'build', 'Build Customer', 'pending', '{}');
insert into public.service_jobs (id, public_code, customer_name, customer_phone, service_type, model_version, stage)
values ('t25s', 'T25S', 'Service Customer', '9847000125', 'in_store', 2, 'received');
select set_config('neo.migrating', '', true);

-- The four functions as they are before v2.25.
create temp table md25 as
select f, md5(pg_get_functiondef(f::regprocedure)) md from unnest(array[
  'public.build_tech_list()', 'public.service_tech_list()',
  'public.build_assign(text,text,text,text)', 'public.service_assign(text,text,text,text)']) f;

-- ── before v2.25: a name without an account cannot be given a build ────────
select public._ok(public._t25('desk25@t', $$select public.build_assign('t25b', 'crew-00000000@crew.invalid', null, null)::text$$)
                  like 'ERR: NEO_GATE: No active staff account%', 'before: a non-account is refused');
select public._ok(to_regprocedure('public.crew_add(text,boolean,boolean)') is null, 'before: no crew_add');

-- ── v2.25 ──────────────────────────────────────────────────────────────────
\i sql/service-v2.25.sql
-- The live apply also added one named technician (kept out of the repo); a stand-in here.
insert into public.crew_techs (name, email, added_by) select 'Testcrew', 'crew-0a0b0c0d@crew.invalid', 'test' where not exists (select 1 from public.crew_techs where name = 'Testcrew' and active);

-- Testcrew is there, in both.
select public._ok((select count(*) = 1 and bool_and(build_pool and service_pool and active)
                     from public.crew_techs where name = 'Testcrew'), 'Testcrew added, Builds and Service');
create temp table k25 as select email from public.crew_techs where name = 'Testcrew';
select public._ok((select email ~ '^crew-[0-9a-f]{8}@crew\.invalid$' from k25), 'Testcrew has a crew key');

-- The pickers list him, as a technician; and still list the accounts.
select public._ok(public._t25('desk25@t', $$select public.build_tech_list()::text$$) like '%"name": "Testcrew"%', 'build list has Testcrew');
select public._ok(public._t25('desk25@t', $$select (select e->>'qc_role' from jsonb_array_elements(public.build_tech_list()->'people') e where e->>'name' = 'Testcrew')$$) = 'tech', 'Testcrew is a build tech');
select public._ok(public._t25('desk25@t', $$select public.build_tech_list()::text$$) like '%"name": "Account Tech"%', 'build list keeps the accounts');
select public._ok(public._t25('desk25@t', $$select (select e->>'role' from jsonb_array_elements(public.service_tech_list()) e where e->>'name' = 'Testcrew')$$) = 'tech', 'service list has Testcrew as tech');
select public._ok(public._t25('desk25@t', $$select (select string_agg(e->>'name', '|') from jsonb_array_elements(public.build_tech_list()->'people') e)$$)
                  = 'Account Tech|Placeholder Tech|Testcrew', 'build list sorted by name');

-- The roster: who may manage, who may be removed.
select public._ok(public._t25('desk25@t', $$select (public.tech_roster()->>'can_manage')$$) = 'false', 'desk cannot manage');
select public._ok(public._t25('lead25@t', $$select (public.tech_roster()->>'can_manage')$$) = 'true', 'lead can manage');
select public._ok(public._t25('lead25@t', $$select (select e->>'can_remove' from jsonb_array_elements(public.tech_roster()->'people') e where e->>'name' = 'Account Tech')$$) = 'false', 'a signed-in account is kept');
select public._ok(public._t25('lead25@t', $$select (select e->>'can_remove' from jsonb_array_elements(public.tech_roster()->'people') e where e->>'name' = 'Placeholder Tech')$$) = 'true', 'a never-signed-in account can go');
select public._ok(public._t25('lead25@t', $$select (select e->>'kind' from jsonb_array_elements(public.tech_roster()->'people') e where e->>'name' = 'Testcrew')$$) = 'crew', 'Testcrew is crew');
select public._ok(public._t25('anon', $$select public.tech_roster()::text$$) like 'ERR:%', 'anon cannot read the roster');

-- Who may approve: rank 5 only.
select public._ok(public._t25('lead25@t', $$select (public.tech_roster()->>'can_approve')$$) = 'false', 'a lead cannot approve');
select public._ok(public._t25('own25@t', $$select (public.tech_roster()->>'can_approve')$$) = 'true', 'rank 5 approves');

-- Asking to add: leads only, sensible names, no duplicates, no account names; nothing changes yet.
select public._ok(public._t25('desk25@t', $$select public.crew_add('Rahul T')::text$$) like 'ERR: NEO_DENIED%', 'desk cannot ask');
select public._ok(public._t25('lead25@t', $$select (public.crew_add('  Rahul   T ')->'request'->>'name')$$) = 'Rahul T', 'lead asks, name tidied');
select public._ok(not exists (select 1 from public.crew_techs where name = 'Rahul T'), 'not added before approval');
select public._ok(public._t25('desk25@t', $$select public.build_tech_list()::text$$) not like '%Rahul T%', 'not in the picker before approval');
select public._ok(public._t25('lead25@t', $$select jsonb_array_length(public.tech_roster()->'pending')::text$$) = '1', 'the window shows it waiting');
select public._ok(public._t25('lead25@t', $$select public.crew_add('rahul t')::text$$) like 'ERR: NEO_GATE%already waiting for approval%', 'no second request');
select public._ok(public._t25('lead25@t', $$select public.crew_add('Account Tech')::text$$) like 'ERR: NEO_GATE%has a login%', 'no account name');
select public._ok(public._t25('lead25@t', $$select public.crew_add('R2D2')::text$$) like 'ERR: NEO_GATE%letters%', 'no digits');
select public._ok(public._t25('lead25@t', $$select public.crew_add('Only Name', false, false)::text$$) like 'ERR: NEO_GATE%Builds, Service%', 'needs a pool');

-- Only rank 5 sees and decides; the count is the dot on Super admin.
select public._ok(public._t25('lead25@t', $$select public.crew_requests()::text$$) like 'ERR: NEO_DENIED%', 'a lead cannot list requests');
select public._ok(public._t25('lead25@t', $$select public.crew_request_count()::text$$) = '0', 'a lead gets no count');
select public._ok(public._t25('own25@t', $$select public.crew_request_count()::text$$) = '1', 'the owner sees 1 waiting');
create temp table q25 (k text, id bigint);
insert into q25 select 'rahul', id from public.crew_requests where name = 'Rahul T' and status = 'pending';
select public._ok(public._t25('lead25@t', format($$select public.crew_request_decide(%s, true)::text$$, (select id from q25 where k = 'rahul'))) like 'ERR: NEO_DENIED%', 'a lead cannot approve');
select public._ok(public._t25('own25@t', format($$select (public.crew_request_decide(%s, true)->'request'->>'status')$$, (select id from q25 where k = 'rahul'))) = 'approved', 'the owner approves');
select public._ok((select active and email ~ '^crew-' from public.crew_techs where name = 'Rahul T'), 'Rahul T added on approval');
select public._ok(public._t25('desk25@t', $$select public.build_tech_list()::text$$) like '%Rahul T%', 'in the picker after approval');
select public._ok(public._t25('own25@t', format($$select public.crew_request_decide(%s, true)::text$$, (select id from q25 where k = 'rahul'))) like 'ERR: NEO_GATE%not waiting%', 'decided once only');

-- Declined: nothing changes, the reason is kept.
select public._ok(public._t25('lead25@t', $$select (public.crew_add('Service Only', false, true)->'request'->>'service')$$) = 'true', 'service-only request');
insert into q25 select 'svc', id from public.crew_requests where name = 'Service Only';
select public._ok(public._t25('own25@t', format($$select (public.crew_request_decide(%s, false, 'Not hired yet')->'request'->>'note')$$, (select id from q25 where k = 'svc'))) = 'Not hired yet', 'declined with a reason');
select public._ok(not exists (select 1 from public.crew_techs where name = 'Service Only'), 'declined: not added');
select public._ok(public._t25('lead25@t', $$select (select e->>'note' from jsonb_array_elements(public.tech_roster()->'decided') e where e->>'name' = 'Service Only')$$) = 'Not hired yet', 'the asker sees the reason');
select public._ok(public._t25('desk25@t', $$select jsonb_array_length(public.tech_roster()->'decided')::text$$) = '0', 'others do not see it');

-- Taken back by whoever asked (not by someone else at the desk).
select public._ok(public._t25('lead25@t', $$select (public.crew_add('Temp Name')->>'pending')$$) = 'true', 'another request');
insert into q25 select 'temp', id from public.crew_requests where name = 'Temp Name';
select public._ok(public._t25('desk25@t', format($$select public.crew_request_cancel(%s)::text$$, (select id from q25 where k = 'temp'))) like 'ERR: NEO_DENIED%', 'only the asker takes it back');
select public._ok(public._t25('lead25@t', format($$select (public.crew_request_cancel(%s)->>'ok')$$, (select id from q25 where k = 'temp'))) = 'true', 'the asker takes it back');
select public._ok((select status from public.crew_requests where id = (select id from q25 where k = 'temp')) = 'cancelled', 'cancelled');

-- The owner's own change waits for approval too (approved in Super admin).
select public._ok(public._t25('own25@t', $$select (public.crew_add('Owner Pick')->>'pending')$$) = 'true', 'the owner''s own request waits too');

-- Assigning: a build and a service ticket to Testcrew.
select public._ok(public._t25('desk25@t', format($$select (public.build_assign('t25b', %L, 'test', null)->>'ok')$$, (select email from k25))) = 'true', 'build given to Testcrew');
select public._ok((select technician = 'Testcrew' and technician_email = (select email from k25) from public.tickets where id = 't25b'), 'the build says Testcrew');
select public._ok(public._t25('desk25@t', format($$select (public.service_assign('t25s', %L, 'test', null)->>'ok')$$, (select email from k25))) = 'true', 'ticket given to Testcrew');
select public._ok((select assignee = 'Testcrew' and assignee_email = (select email from k25) from public.service_jobs where id = 't25s'), 'the ticket says Testcrew');
select public._ok(public._t25('desk25@t', $$select (select e->>'open_count' from jsonb_array_elements(public.service_tech_list()) e where e->>'name' = 'Testcrew')$$) = '1', 'Testcrew has 1 open ticket');

-- Removing: not asked while he has work; asked; checked again when approved.
select public._ok(public._t25('lead25@t', format($$select public.crew_remove(%L)::text$$, (select email from k25))) like 'ERR: NEO_GATE%2 open jobs%', 'not with open work');
select public._ok(public._t25('desk25@t', format($$select (public.build_assign('t25b', 'acct25@t', 'back', %L)->>'ok')$$, (select email from k25))) = 'true', 'build moved to an account');
select public._ok(public._t25('desk25@t', format($$select (public.service_assign('t25s', null, 'back', %L)->>'ok')$$, (select email from k25))) = 'true', 'ticket unassigned');
select public._ok(public._t25('desk25@t', format($$select public.crew_remove(%L)::text$$, (select email from k25))) like 'ERR: NEO_DENIED%', 'desk cannot ask to remove');
select public._ok(public._t25('lead25@t', format($$select (public.crew_remove(%L)->>'pending')$$, (select email from k25))) = 'true', 'removal asked');
insert into q25 select 'rm', id from public.crew_requests where action = 'remove' and email = (select email from k25) and status = 'pending';
select public._ok(public._t25('desk25@t', $$select public.build_tech_list()::text$$) like '%"name": "Testcrew"%', 'still listed while waiting');
-- He is given a ticket while the request waits: approving now is refused.
select public._ok(public._t25('desk25@t', format($$select (public.service_assign('t25s', %L, 'again', null)->>'ok')$$, (select email from k25))) = 'true', 'Testcrew given work while waiting');
select public._ok(public._t25('own25@t', format($$select public.crew_request_decide(%s, true)::text$$, (select id from q25 where k = 'rm'))) like 'ERR: NEO_GATE%1 open job%', 'approval checks again');
select public._ok((select status from public.crew_requests where id = (select id from q25 where k = 'rm')) = 'pending', 'still waiting after a refused approval');
select public._ok(public._t25('desk25@t', format($$select (public.service_assign('t25s', null, 'back', %L)->>'ok')$$, (select email from k25))) = 'true', 'ticket unassigned again');
select public._ok(public._t25('own25@t', format($$select (public.crew_request_decide(%s, true)->'request'->>'status')$$, (select id from q25 where k = 'rm'))) = 'approved', 'removal approved');
select public._ok(public._t25('desk25@t', $$select public.build_tech_list()::text$$) not like '%"name": "Testcrew"%', 'Testcrew off the build list');
select public._ok(public._t25('desk25@t', format($$select public.service_assign('t25s', %L, 'x', null)::text$$, (select email from k25))) like 'ERR: NEO_GATE%', 'a removed crew cannot be given work');
-- He comes back with his key.
select public._ok(public._t25('lead25@t', $$select (public.crew_add('Testcrew')->>'pending')$$) = 'true', 'asked to add Testcrew back');
select public._ok(public._t25('own25@t', format($$select (public.crew_request_decide(%s, true)->'request'->>'email')$$,
                  (select id from public.crew_requests where action = 'add' and name = 'Testcrew' and status = 'pending'))) = (select email from k25), 'Testcrew back with the same key');

-- Accounts: a signed-in one cannot even be asked for; a never-signed-in one can, and leaves both lists on approval.
select public._ok(public._t25('lead25@t', $$select public.crew_remove('acct25@t')::text$$) like 'ERR: NEO_GATE%has a login%', 'a signed-in account stays');
select public._ok(public._t25('desk25@t', $$select (public.build_assign('t25b', 'acct25@t', null, 'acct25@t')->>'unchanged')$$) = 'true', 'accounts still assign');
select public._ok(public._t25('lead25@t', $$select (public.crew_remove('ph25@t')->>'pending')$$) = 'true', 'placeholder removal asked');
select public._ok((select build_pool and service_pool from public.staff_work where profile_id = md5('ph25@t')::uuid), 'placeholder still in the pools while waiting');
select public._ok(public._t25('own25@t', format($$select (public.crew_request_decide(%s, true)->'request'->>'status')$$,
                  (select id from public.crew_requests where action = 'remove' and email = 'ph25@t' and status = 'pending'))) = 'approved', 'placeholder removal approved');
select public._ok((select not build_pool and not service_pool from public.staff_work where profile_id = md5('ph25@t')::uuid), 'placeholder out of both pools');
select public._ok((select active from public.profiles where email = 'ph25@t'), 'the account itself is untouched');
select public._ok(public._t25('desk25@t', $$select public.service_tech_list()::text$$) not like '%Placeholder Tech%', 'placeholder off the service list');
select public._ok(public._t25('own25@t', $$select jsonb_array_length(public.crew_requests()->'recent')::text$$)::int >= 5, 'decided requests are listed for the owner');

-- ── rollback: exactly the old functions, the crew gone ─────────────────────
\i sql/service-v2.25-rollback.sql
select public._ok((select bool_and(md5(pg_get_functiondef(f::regprocedure)) = md) from md25), 'rollback restores the four functions byte for byte');
select public._ok(to_regprocedure('public.crew_add(text,boolean,boolean)') is null and to_regclass('public.crew_techs') is null and to_regclass('public.crew_requests') is null, 'rollback drops the crew and the requests');
select public._ok(public._t25('desk25@t', $$select public.build_assign('t25b', 'crew-00000000@crew.invalid', null, 'acct25@t')::text$$)
                  like 'ERR: NEO_GATE: No active staff account%', 'after rollback: the old refusal');

-- ── v2.25 again (applies cleanly after its rollback) ───────────────────────
\i sql/service-v2.25.sql
-- The live apply also added one named technician (kept out of the repo); a stand-in here.
insert into public.crew_techs (name, email, added_by) select 'Testcrew', 'crew-0a0b0c0d@crew.invalid', 'test' where not exists (select 1 from public.crew_techs where name = 'Testcrew' and active);
select public._ok((select count(*) from public.crew_techs where name = 'Testcrew' and active) = 1, 're-applied: Testcrew again');

\echo 'v2.25 tests: all passed'
rollback;
