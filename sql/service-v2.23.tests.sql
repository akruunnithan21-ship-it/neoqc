-- ════════════════════════════════════════════════════════════════════════════
--  Tests for server v2.23 (repair/warranty tracker lock, staff-only avatars,
--  handle_new_user, profiles grants, tickets.status shape). THROWAWAY database
--  only: a copy of the live schema at v2.22, v2.23 not applied yet, with a
--  small stand-in for Supabase Storage (storage.buckets, storage.objects,
--  storage.foldername) and the supabase_auth_admin role:
--    psql -v ON_ERROR_STOP=1 -f sql/service-v2.23.tests.sql
--  Every check runs through the API roles (anon / authenticated) with the
--  sign-in in request.jwt.claims, the way PostgREST runs a request, so row
--  security and grants are really exercised. The script applies v2.23, checks
--  each kind of caller, rolls back, checks the old rules are back, and applies
--  v2.23 again. It removes its own test rows at the end.
-- ════════════════════════════════════════════════════════════════════════════
\set QUIET on
set client_min_messages = warning;

create or replace function public._ok(p boolean, p_what text) returns void language plpgsql as $$
begin if p is distinct from true then raise exception 'FAIL: %', p_what; end if; end $$;

-- Run one statement as a caller and return its single value as text, or
-- 'ERR: <message>'. p_who: an email (signed in as that profile), 'anon', or
-- 'auth_admin' (Supabase's login service creating a user).
create or replace function public._t23(p_who text, p_sql text) returns text language plpgsql as $$
declare v_id uuid; v text;
begin
  if p_who = 'anon' then
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    set local role anon;
  elsif p_who = 'auth_admin' then
    perform set_config('request.jwt.claims', '', true);
    set local role supabase_auth_admin;
  else
    select id into v_id from public.profiles where email = p_who;
    if v_id is null then raise exception 'test setup: no profile %', p_who; end if;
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

create or replace function public._uid23(p_email text) returns text language sql as $$
  select id::text from public.profiles where email = p_email $$;

-- The tracker answers as text, and a fresh start for one code's misses.
create or replace function public._svc23(p_code text, p_pin text) returns text language sql as $$
  select public._t23('anon', format('select public.get_service_public(%L, %L)::text', p_code, p_pin)) $$;
create or replace function public._rma23(p_code text, p_pin text) returns text language sql as $$
  select public._t23('anon', format('select public.get_rma_public(%L, %L)::text', p_code, p_pin)) $$;

-- ── test people and rows (idempotent) ──────────────────────────────────────
do $$
begin
  delete from storage.objects where bucket_id = 'avatars' and name like '%/t23-%';
  delete from public.tracker_lookup_failures where code_key like '%T23%' or code_key like '%NOSUCH99';
  delete from public.rma_cases where id like 't23_%';
  delete from public.rma_intakes where id like 't23_%';
  delete from public.service_jobs where id like 't23_%';
  delete from public.tickets where id like 't23_%';
  delete from public.module_access where profile_id in (select id from public.profiles where email like 't23%@t');
  delete from public.profiles where email like 't23%@t';
  delete from auth.users where email like 't23%@t';

  -- Accounts start the way a sign-up does (auth.users → handle_new_user → a
  -- tier-1 profile that is NOT staff); the staff one is then switched on.
  insert into auth.users (email, raw_user_meta_data) values
    ('t23desk@t', '{"full_name":"Desk Test"}'), ('t23stranger@t', '{"full_name":"Stranger Test"}');
  update public.profiles set is_staff = true, active = true, tier = 2 where email = 't23desk@t';
  insert into public.module_access (profile_id, module, role)
    select id, 'service', 'desk' from public.profiles where email = 't23desk@t';

  insert into public.service_jobs (id, public_code, customer_name, customer_phone)
    values ('t23_job1', 'NT-T23AAAAA', 'Asha Test Kumar', '+91 98765 01234');
  insert into public.rma_intakes (id, source, sender_phone) values ('t23_in1', 'walk_in', '9876505678');
  insert into public.rma_cases (id, public_code, intake_id) values ('t23_case1', 'RM-T23BBBBB', 't23_in1');
end $$;

select public._ok((select is_staff from public.profiles where email = 't23stranger@t') = false, 'setup: a sign-up is not staff');

-- ════ BEFORE v2.23 (what live has today) ════
select public._ok(public._svc23('NT-T23AAAAA', '1234') like '%"customer_name": "Asha Test Kumar"%', 'before: the repair tracker sends the full name');
do $$ begin for i in 1..9 loop perform public._svc23('NT-T23AAAAA', '0000'); end loop; end $$;
select public._ok(public._svc23('NT-T23AAAAA', '1234') like '%"public_code": "NT-T23AAAAA"%', 'before: 9 wrong tries, the right digits still answer (no lock)');

-- ════ APPLY v2.23 ════
\ir service-v2.23.sql

-- ── 1 + 2. Repair tracker ──────────────────────────────────────────────────
select public._ok((select provolatile from pg_proc where proname = 'get_service_public') = 'v', 'service lookup is VOLATILE (it writes a miss)');
select public._ok((select provolatile from pg_proc where proname = 'get_rma_public') = 'v', 'rma lookup is VOLATILE');
select public._ok(public._svc23('NT-T23AAAAA', '1234') like '%"customer_name": "Asha"%', 'repair tracker: first name only');
select public._ok(public._svc23('NT-T23AAAAA', '1234') not like '%Kumar%', 'repair tracker: no surname anywhere');
select public._ok(public._svc23('nt-t23aaaaa', '1234') like '%"public_code": "NT-T23AAAAA"%', 'repair tracker: lower-case code still works');
select public._ok(public._svc23('NT-T23AAAAA', '1234') like '%"events": []%', 'repair tracker: the rest of the answer is unchanged');
do $$ begin for i in 1..7 loop perform public._ok(public._svc23('NT-T23AAAAA', '0000') is null, 'a wrong try answers nothing'); end loop; end $$;
select public._ok((select count(*) from public.tracker_lookup_failures where code_key = 'service:NT-T23AAAAA') = 7, 'seven misses are written down');
select public._ok(public._svc23('NT-T23AAAAA', '1234') like '%"public_code"%', 'after 7 misses the right digits still answer');
select public._ok(public._svc23('NT-T23AAAAA', '0000') is null, 'the 8th miss answers nothing');
select public._ok(public._svc23('NT-T23AAAAA', '1234') = '{"locked": true}', 'after 8 misses even the right digits get "locked"');
select public._ok(public._svc23('NT-T23AAAAA', '0000') = '{"locked": true}', 'a wrong try while locked is "locked" too');
select public._ok((select count(*) from public.tracker_lookup_failures where code_key = 'service:NT-T23AAAAA') = 8, 'tries while locked are not written down');
select public._ok(public._rma23('RM-T23BBBBB', '5678') like '%"public_code": "RM-T23BBBBB"%', 'a lock on one code does not touch another code');
update public.tracker_lookup_failures set at = now() - interval '16 minutes' where code_key = 'service:NT-T23AAAAA';
select public._ok(public._svc23('NT-T23AAAAA', '1234') like '%"public_code"%', '15 minutes later the right digits answer again');
select public._ok(public._svc23('NT-NOSUCH99', '1234') is null, 'an unknown code answers nothing');
select public._ok((select count(*) from public.tracker_lookup_failures where code_key = 'service:NT-NOSUCH99') = 1, 'an unknown code is a miss too');
select public._ok(public._svc23('<img src=x>', '1234') is null, 'junk instead of a code answers nothing');
select public._ok(public._svc23(repeat('A', 5000), '1234') is null, 'a huge code answers nothing');
select public._ok(not exists (select 1 from public.tracker_lookup_failures where code_key like '%<img%' or length(code_key) > 40), 'junk codes are not written down');
select public._ok(public._svc23('NT-T23AAAAA', '12a4') is null, 'a pin that is not 4 digits answers nothing');

-- ── 1. Warranty tracker ────────────────────────────────────────────────────
do $$ begin for i in 1..8 loop perform public._ok(public._rma23('RM-T23BBBBB', '1111') is null, 'a wrong rma try answers nothing'); end loop; end $$;
select public._ok(public._rma23('RM-T23BBBBB', '5678') = '{"locked": true}', 'rma: after 8 misses the right digits get "locked"');
select public._ok((select count(*) from public.tracker_lookup_failures where code_key = 'rma:RM-T23BBBBB') = 8, 'rma misses are written under rma:<code>');
update public.tracker_lookup_failures set at = now() - interval '16 minutes' where code_key = 'rma:RM-T23BBBBB';
select public._ok(public._rma23('RM-T23BBBBB', '5678') like '%"public_code": "RM-T23BBBBB"%', 'rma: 15 minutes later it answers again');
select public._ok(public._rma23('RM-NOSUCH99', '5678') is null, 'rma: an unknown code answers nothing');
select public._ok((select count(*) from public.tracker_lookup_failures where code_key = 'rma:RM-NOSUCH99') = 1, 'rma: an unknown code is a miss too');

-- ── 3. Avatars ─────────────────────────────────────────────────────────────
select public._ok((select file_size_limit from storage.buckets where id = 'avatars') = 3145728, 'avatars bucket: 3 MB limit');
select public._ok((select allowed_mime_types from storage.buckets where id = 'avatars') = array['image/jpeg','image/png','image/webp'], 'avatars bucket: images only');
select public._ok(public._t23('t23desk@t', format('with x as (insert into storage.objects (bucket_id, name, owner_id) values (''avatars'', %L, %L) returning 1) select count(*) from x',
  public._uid23('t23desk@t') || '/t23-dp.jpg', public._uid23('t23desk@t'))) = '1', 'staff: uploads a photo to their own folder');
select public._ok(public._t23('t23desk@t', format('with x as (insert into storage.objects (bucket_id, name) values (''avatars'', %L) returning 1) select count(*) from x',
  public._uid23('t23stranger@t') || '/t23-dp.jpg')) like 'ERR:%row-level security%', 'staff: cannot upload into someone else''s folder');
select public._ok(public._t23('t23stranger@t', format('with x as (insert into storage.objects (bucket_id, name) values (''avatars'', %L) returning 1) select count(*) from x',
  public._uid23('t23stranger@t') || '/t23-dp.jpg')) like 'ERR:%row-level security%', 'a self-made sign-up cannot upload any more');
select public._ok(public._t23('t23desk@t', format('with x as (update storage.objects set metadata = ''{}'' where bucket_id = ''avatars'' and name = %L returning 1) select count(*) from x',
  public._uid23('t23desk@t') || '/t23-dp.jpg')) = '1', 'staff: can replace their own photo');
select public._ok(public._t23('t23desk@t', 'select count(*) from storage.objects where bucket_id = ''avatars'' and name like ''%/t23-%''') = '1', 'staff: can list photos');
select public._ok(public._t23('t23stranger@t', 'select count(*) from storage.objects where bucket_id = ''avatars''') = '0', 'a sign-up cannot list photos');
select public._ok(public._t23('anon', 'select count(*) from storage.objects where bucket_id = ''avatars''') = '0', 'anonymous callers cannot list photos');
select public._ok(public._t23('t23stranger@t', format('with x as (update storage.objects set metadata = ''{}'' where name = %L returning 1) select count(*) from x',
  public._uid23('t23desk@t') || '/t23-dp.jpg')) = '0', 'a sign-up cannot change a staff photo');
select public._ok(public._t23('t23desk@t', 'select count(*) from storage.objects where bucket_id = ''service-media''') = '0', 'service-media rules are untouched (no media here)');

-- ── 4. handle_new_user ─────────────────────────────────────────────────────
select public._ok(not has_function_privilege('anon', 'public.handle_new_user()', 'EXECUTE'), 'anon cannot run handle_new_user');
select public._ok(not has_function_privilege('authenticated', 'public.handle_new_user()', 'EXECUTE'), 'signed-in accounts cannot run handle_new_user');
select public._ok(not has_function_privilege('public', 'public.handle_new_user()', 'EXECUTE'), 'PUBLIC cannot run handle_new_user');
select public._ok(has_function_privilege('supabase_auth_admin', 'public.handle_new_user()', 'EXECUTE'), 'the login service can run handle_new_user');
select public._ok((select proconfig from pg_proc where proname = 'handle_new_user') = array['search_path=public'], 'handle_new_user has a fixed search_path');
select public._ok(public._t23('auth_admin', 'with x as (insert into auth.users (email, raw_user_meta_data) values (''t23new@t'', ''{"full_name":"New Test"}'') returning 1) select count(*) from x') = '1',
  '"Add user" still works: the login service creates a user');
select public._ok((select tier = 1 and not is_staff and full_name = 'New Test' from public.profiles where email = 't23new@t'), 'the new user got a non-staff tier-1 profile, as before');

-- ── 5. profiles grants ─────────────────────────────────────────────────────
select public._ok(not has_table_privilege('authenticated', 'public.profiles', 'INSERT'), 'signed-in accounts have no INSERT on profiles');
select public._ok(not has_any_column_privilege('authenticated', 'public.profiles', 'INSERT'), 'not even on single columns');
select public._ok(not has_table_privilege('authenticated', 'public.profiles', 'DELETE'), 'signed-in accounts have no DELETE on profiles');
select public._ok(public._t23('t23stranger@t', 'with x as (delete from public.profiles where email = ''t23stranger@t'' returning 1) select count(*) from x') like 'ERR: permission denied%',
  'deleting a profile is refused outright');
select public._ok(public._t23('t23desk@t', 'with x as (update public.profiles set mobile = ''9000000000'' where email = ''t23desk@t'' returning 1) select count(*) from x') = '1',
  'staff can still change their own mobile number');
select public._ok(public._t23('t23desk@t', 'with x as (update public.profiles set tier = 5 where email = ''t23desk@t'' returning 1) select count(*) from x') like 'ERR: permission denied%',
  'nobody can raise their own tier (unchanged)');

-- ── 6. tickets.status ──────────────────────────────────────────────────────
do $$
declare ok boolean;
begin
  insert into public.tickets (id, type, customer_name, status) values ('t23_t1', 'build', 'Test Customer', 'qc_testing');
  update public.tickets set status = 'completed' where id = 't23_t1';
  update public.tickets set status = null where id = 't23_t1';
  begin
    update public.tickets set status = 'x"><img src=x onerror=alert(1)>' where id = 't23_t1';
    ok := false;
  exception when check_violation then ok := true;
  end;
  perform public._ok(ok, 'a status with HTML is refused');
  begin
    update public.tickets set status = 'Completed' where id = 't23_t1';
    ok := false;
  exception when check_violation then ok := true;
  end;
  perform public._ok(ok, 'a status with capitals is refused');
end $$;
select public._ok(not exists (select 1 from public.tickets where status !~ '^[a-z][a-z_]{0,39}$'), 'every existing ticket fits the rule');

-- ════ ROLLBACK ════
\ir service-v2.23-rollback.sql

select public._ok((select provolatile from pg_proc where proname = 'get_service_public') = 's', 'rollback: the service lookup is STABLE again');
select public._ok(public._svc23('NT-T23AAAAA', '1234') like '%"customer_name": "Asha Test Kumar"%', 'rollback: the full name is back');
do $$ begin for i in 1..9 loop perform public._svc23('NT-T23AAAAA', '0000'); end loop; end $$;
select public._ok(public._svc23('NT-T23AAAAA', '1234') like '%"public_code"%', 'rollback: no lock');
select public._ok(exists (select 1 from pg_policies where schemaname = 'storage' and policyname = 'avatar read all' and roles = '{public}'), 'rollback: "avatar read all" is back');
select public._ok(not exists (select 1 from pg_policies where schemaname = 'storage' and policyname = 'avatar read staff'), 'rollback: "avatar read staff" is gone');
select public._ok((select file_size_limit is null and allowed_mime_types is null from storage.buckets where id = 'avatars'), 'rollback: no bucket limits');
select public._ok(has_function_privilege('anon', 'public.handle_new_user()', 'EXECUTE') and has_function_privilege('public', 'public.handle_new_user()', 'EXECUTE'), 'rollback: handle_new_user grants are back');
select public._ok((select proconfig is null from pg_proc where proname = 'handle_new_user'), 'rollback: handle_new_user search_path reset');
select public._ok(has_table_privilege('authenticated', 'public.profiles', 'INSERT') and has_table_privilege('authenticated', 'public.profiles', 'DELETE'), 'rollback: profiles grants are back');
select public._ok(not exists (select 1 from pg_constraint where conname = 'tickets_status_shape'), 'rollback: the status rule is gone');
select public._ok(public._t23('auth_admin', 'with x as (insert into auth.users (email) values (''t23new2@t'') returning 1) select count(*) from x') = '1', 'rollback: "Add user" works');

-- ════ AND FORWARD AGAIN ════
\ir service-v2.23.sql

delete from public.tracker_lookup_failures where code_key like '%T23%';
select public._ok(public._svc23('NT-T23AAAAA', '1234') like '%"customer_name": "Asha"%', 're-apply: first name only again');
select public._ok(public._t23('t23stranger@t', format('with x as (insert into storage.objects (bucket_id, name) values (''avatars'', %L) returning 1) select count(*) from x',
  public._uid23('t23stranger@t') || '/t23-dp2.jpg')) like 'ERR:%row-level security%', 're-apply: sign-ups cannot upload again');
select public._ok(exists (select 1 from pg_constraint where conname = 'tickets_status_shape'), 're-apply: the status rule is back');

-- ── clean up ───────────────────────────────────────────────────────────────
do $$ begin
  delete from storage.objects where bucket_id = 'avatars' and name like '%/t23-%';
  delete from public.tracker_lookup_failures where code_key like '%T23%' or code_key like '%NOSUCH99';
  delete from public.rma_cases where id like 't23_%';
  delete from public.rma_intakes where id like 't23_%';
  delete from public.service_jobs where id like 't23_%';
  delete from public.tickets where id like 't23_%';
  delete from public.module_access where profile_id in (select id from public.profiles where email like 't23%@t');
  delete from public.profiles where email like 't23%@t';
  delete from auth.users where email like 't23%@t';
end $$;
drop function public._svc23(text, text);
drop function public._rma23(text, text);
drop function public._uid23(text);
drop function public._t23(text, text);

\echo 'v2.23 tests: all passed'
