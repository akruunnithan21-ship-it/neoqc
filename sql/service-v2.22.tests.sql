-- ════════════════════════════════════════════════════════════════════════════
--  Tests for server v2.22 (who reads and changes builds, the catalogue and the
--  staff list). THROWAWAY database only: a copy of the live schema at v2.21,
--  v2.22 not applied yet:
--    psql -v ON_ERROR_STOP=1 -f sql/service-v2.22.tests.sql
--  Every check runs through the API roles (anon / authenticated / service_role)
--  with the sign-in in request.jwt.claims, the way PostgREST runs a request,
--  so row security and grants are really exercised. The script applies v2.22,
--  checks each kind of caller, rolls back, checks the old rules are back, and
--  applies v2.22 again. It removes its own test rows at the end.
-- ════════════════════════════════════════════════════════════════════════════
\set QUIET on
set client_min_messages = warning;

create or replace function public._ok(p boolean, p_what text) returns void language plpgsql as $$
begin if p is distinct from true then raise exception 'FAIL: %', p_what; end if; end $$;

-- Run one statement as a caller and return its single value as text, or
-- 'ERR: <message>'. p_who: an email (signed in as that profile), 'anon', or
-- 'service' (the importers' service key). DML is written as
-- "with x as (… returning 1) select count(*) from x" so it returns a count.
create or replace function public._t22(p_who text, p_sql text) returns text language plpgsql as $$
declare v_id uuid; v text;
begin
  if p_who = 'anon' then
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    set local role anon;
  elsif p_who = 'service' then
    perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
    set local role service_role;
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

-- A stand-in for any server function (SECURITY DEFINER, owned by postgres)
-- that deletes a build on a caller's behalf: the guard must let it through.
create or replace function public._t22_server_delete(p_id text) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer; begin delete from public.tickets where id = p_id; get diagnostics n = row_count; return n; end $$;
grant execute on function public._t22_server_delete(text) to authenticated;

-- ── test people and rows (idempotent) ──────────────────────────────────────
do $$
declare r record;
begin
  delete from public.ticket_flags where ticket_id like 't22_%';
  delete from public.ticket_queries where ticket_id like 't22_%';
  delete from public.ticket_ppi where ticket_id like 't22_%';
  delete from public.tickets where id like 't22_%';
  delete from public.price_history where sku like 'T22-%';
  delete from public.component_performance where sku like 'T22-%';
  delete from public.component_prices where sku like 'T22-%';
  delete from public.sku_aliases where raw_text like 't22 %';
  delete from public.module_access where profile_id in (select id from public.profiles where email like 't22%@t');
  delete from public.profiles where email like 't22%@t';
  delete from auth.users where email like 't22%@t';

  -- Every account starts the way a sign-up does: auth.users → handle_new_user
  -- → a tier-1 profile that is NOT staff. The staff ones are then set up the
  -- way People does it.
  for r in select * from (values
      ('t22owner@t',    'Owner Test',    5, true,  true,  null,   null),
      ('t22qclead@t',   'QC Lead Test',  2, true,  true,  'qc',   'lead'),
      ('t22desk@t',     'QC Desk Test',  2, true,  true,  'qc',   'desk'),
      ('t22tech@t',     'QC Tech Test',  1, true,  true,  'qc',   'tech'),
      ('t22sales@t',    'Sales Test',    1, true,  true,  null,   null),
      ('t22off@t',      'Off Test',      2, true,  false, 'qc',   'desk'),
      ('t22stranger@t', 'Stranger Test', 1, false, true,  null,   null)
    ) x(e, n, t, staff, active, m, role) loop
    insert into auth.users (email, raw_user_meta_data) values (r.e, json_build_object('full_name', r.n)::jsonb);
    update public.profiles set tier = r.t, is_staff = r.staff, active = r.active where email = r.e;
    if r.m is not null then
      insert into public.module_access (profile_id, module, role)
        select id, r.m, r.role from public.profiles where email = r.e;
    end if;
  end loop;

  insert into public.tickets (id, type, customer_name) values ('t22_build1', 'build', 'Test Customer');
  insert into public.ticket_flags (ticket_id, message) values ('t22_build1', 't22 flag one'), ('t22_build1', 't22 flag two');
  insert into public.ticket_queries (ticket_id, question) values ('t22_build1', 't22 question');
  insert into public.ticket_ppi (ticket_id, use_cases) values ('t22_build1', '{gaming}');
  insert into public.component_prices (sku, name, category, source, fetched_at, updated_at)
    select 'T22-PART-' || i, 'T22 test part ' || i, 'cpu', 'test', now(), now() from generate_series(1, 3) i;
  insert into public.price_history (sku, source, fetched_at) values ('T22-PART-1', 'test', now());
  insert into public.component_performance (sku, benchmark, score, source) values ('T22-PART-1', 'test', 1, 'reference');
end $$;

-- ── before v2.22: the holes this version closes are really there ──────────
select public._ok(public._t22('t22stranger@t', 'select count(*) from public.tickets where id = ''t22_build1''') = '1',
  'before: a self-made sign-up reads builds');
select public._ok(public._t22('t22stranger@t', 'with x as (delete from public.ticket_flags where message = ''t22 flag two'' returning 1) select count(*) from x') = '1',
  'before: a self-made sign-up deletes a flag');
select public._ok(has_table_privilege('anon', 'public.tickets', 'select'), 'before: anon holds select on tickets');
insert into public.ticket_flags (ticket_id, message) values ('t22_build1', 't22 flag two');

\ir service-v2.22.sql

-- ── anonymous ───────────────────────────────────────────────────────────────
select public._ok(public._t22('anon', 'select count(*) from public.tickets') like 'ERR: permission denied%', 'anon: no builds');
select public._ok(public._t22('anon', 'select count(*) from public.ticket_ppi') like 'ERR: permission denied%', 'anon: no PPI');
select public._ok(public._t22('anon', 'select count(*) from public.ticket_queries') like 'ERR: permission denied%', 'anon: no questions');
select public._ok(public._t22('anon', 'select count(*) from public.component_prices where sku = ''T22-PART-1''') = '1', 'anon: still reads the catalogue');
select public._ok(public._t22('anon', 'select count(*) from public.price_history where sku = ''T22-PART-1''') = '1', 'anon: still reads price history');
select public._ok(public._t22('anon', 'select count(*) from public.sku_aliases') is not null
  and public._t22('anon', 'select count(*) from public.sku_aliases') not like 'ERR%', 'anon: still reads sku aliases');
select public._ok(public._t22('anon', 'with x as (insert into public.component_prices (sku, name, category, source, fetched_at, updated_at) values (''T22-ANON'', ''x'', ''cpu'', ''x'', now(), now()) returning 1) select count(*) from x') like 'ERR: permission denied%',
  'anon: cannot add to the catalogue');

-- ── a self-made sign-up (signed in, not staff) ─────────────────────────────
select public._ok(public._t22('t22stranger@t', 'select count(*) from public.tickets') = '0', 'stranger: sees no builds');
select public._ok(public._t22('t22stranger@t', 'with x as (insert into public.tickets (id, type, customer_name) values (''t22_evil'', ''build'', ''x'') returning 1) select count(*) from x') like 'ERR: new row violates row-level security%',
  'stranger: cannot add a build');
select public._ok(public._t22('t22stranger@t', 'with x as (update public.tickets set customer_name = ''hacked'' where id = ''t22_build1'' returning 1) select count(*) from x') = '0',
  'stranger: cannot change a build');
select public._ok(public._t22('t22stranger@t', 'with x as (delete from public.tickets where id = ''t22_build1'' returning 1) select count(*) from x') = '0',
  'stranger: cannot delete a build');
select public._ok((select customer_name from public.tickets where id = 't22_build1') = 'Test Customer', 'stranger: the build is untouched');
select public._ok(public._t22('t22stranger@t', 'select count(*) from public.ticket_flags') = '0', 'stranger: no flags');
select public._ok(public._t22('t22stranger@t', 'select count(*) from public.ticket_queries') = '0', 'stranger: no questions');
select public._ok(public._t22('t22stranger@t', 'select count(*) from public.ticket_ppi') = '0', 'stranger: no PPI');
select public._ok(public._t22('t22stranger@t', 'select count(*) from public.profiles') = '1', 'stranger: sees only their own profile');
select public._ok(public._t22('t22stranger@t', 'select count(*) from public.component_prices where sku = ''T22-PART-1''') = '1', 'stranger: reads the catalogue like anyone');
select public._ok(public._t22('t22stranger@t', 'with x as (insert into public.component_prices (sku, name, category, source, fetched_at, updated_at) values (''T22-EVIL'', ''x'', ''cpu'', ''x'', now(), now()) returning 1) select count(*) from x') like 'ERR: new row violates row-level security%',
  'stranger: cannot add to the catalogue');
select public._ok(public._t22('t22stranger@t', 'with x as (update public.component_prices set price_inr = 1 where sku = ''T22-PART-1'' returning 1) select count(*) from x') = '0',
  'stranger: cannot change prices');
select public._ok(public._t22('t22stranger@t', 'with x as (delete from public.component_prices where sku = ''T22-PART-1'' returning 1) select count(*) from x') = '0',
  'stranger: cannot delete from the catalogue');
select public._ok(public._t22('t22stranger@t', 'with x as (insert into public.price_history (sku, source, fetched_at) values (''T22-PART-1'', ''x'', now()) returning 1) select count(*) from x') like 'ERR: permission denied%',
  'stranger: cannot write price history');
select public._ok(public._t22('t22stranger@t', 'truncate public.tickets') like 'ERR: permission denied%', 'stranger: cannot truncate builds');

-- ── a switched-off staff account still holding a token ────────────────────
select public._ok(public._t22('t22off@t', 'select count(*) from public.tickets') = '0', 'switched off: sees no builds');
select public._ok(public._t22('t22off@t', 'select count(*) from public.profiles') = '1', 'switched off: sees only their own profile');

-- ── a sales executive (active staff, no module role) ───────────────────────
select public._ok(public._t22('t22sales@t', 'select count(*) from public.tickets where id = ''t22_build1''') = '1', 'sales: reads builds');
select public._ok(public._t22('t22sales@t', 'with x as (insert into public.tickets (id, type, customer_name) values (''t22_quote1'', ''build'', ''Quote Customer'') returning 1) select count(*) from x') = '1',
  'sales: adds a quote from the website');
select public._ok(public._t22('t22sales@t', 'with x as (update public.tickets set handed_over_at = now(), handed_over_by = ''t22sales@t'' where id = ''t22_build1'' returning 1) select count(*) from x') = '1',
  'sales: marks a handover');
select public._ok(public._t22('t22sales@t', 'with x as (delete from public.tickets where id = ''t22_quote1'' returning 1) select count(*) from x') = 'ERR: NEO_DENIED: Only a Builds lead can delete a build.',
  'sales: deleting a build is refused with a sentence');
select public._ok(public._t22('t22sales@t', 'with x as (insert into public.ticket_queries (ticket_id, question) values (''t22_build1'', ''t22 sales question'') returning 1) select count(*) from x') = '1',
  'sales: asks a question');
select public._ok(public._t22('t22sales@t', 'with x as (update public.ticket_queries set status = ''answered'' where question = ''t22 sales question'' returning 1) select count(*) from x') = '1',
  'sales: updates a question');
select public._ok(public._t22('t22sales@t', 'with x as (delete from public.ticket_queries where ticket_id = ''t22_build1'' returning 1) select count(*) from x') = 'ERR: NEO_DENIED: Only a Builds lead can delete a question.',
  'sales: deleting a question is refused');
select public._ok(public._t22('t22sales@t', 'with x as (insert into public.ticket_ppi (ticket_id, use_cases) values (''t22_build1'', ''{office}'') on conflict (ticket_id) do update set use_cases = excluded.use_cases returning 1) select count(*) from x') = '1',
  'sales: the PPI upsert (ppi-sync.js) works');
select public._ok(public._t22('t22sales@t', 'with x as (insert into public.component_prices (sku, name, category, source, fetched_at, updated_at) values (''T22-PART-1'', ''T22 renamed'', ''cpu'', ''test'', now(), now()) on conflict (sku) do update set name = excluded.name returning 1) select count(*) from x') = '1',
  'sales: the catalogue upsert (web lookup, invoice import) works');
select public._ok(public._t22('t22sales@t', 'with x as (delete from public.component_prices where sku = ''T22-PART-2'' returning 1) select count(*) from x') = 'ERR: NEO_DENIED: Only a Builds lead can remove a part from the catalogue.',
  'sales: removing a catalogue part is refused with a sentence');
select public._ok(public._t22('t22sales@t', 'select count(*) >= 6 from public.profiles where email like ''t22%@t''') = 'true', 'sales: sees the staff list');
select public._ok(public._t22('t22sales@t', 'with x as (insert into public.component_performance (sku, benchmark, score, source) values (''T22-PART-1'', ''x'', 1, ''reference'') returning 1) select count(*) from x') like 'ERR: permission denied%',
  'sales: cannot write benchmark scores (importers only)');
select public._ok(public._t22('t22sales@t', 'with x as (insert into public.sku_aliases (raw_text) values (''t22 alias'') returning 1) select count(*) from x') like 'ERR: permission denied%',
  'sales: cannot write sku aliases (importers only)');
select public._ok(public._t22('t22sales@t', 'with x as (update public.profiles set mobile = ''+91 90000 00000'', updated_at = now() where email = ''t22sales@t'' returning 1) select count(*) from x') = '1',
  'sales: still edits their own mobile');
select public._ok(public._t22('t22sales@t', 'with x as (update public.profiles set tier = 5 where email = ''t22sales@t'' returning 1) select count(*) from x') like 'ERR: permission denied%',
  'sales: still cannot raise their own tier');
select public._ok(public._t22('t22sales@t', 'select public._t22_server_delete(''t22_nothing'')::text') = '0', 'a server function can still be called');

-- ── the builds team ─────────────────────────────────────────────────────────
select public._ok(public._t22('t22desk@t', 'with x as (delete from public.tickets where id = ''t22_quote1'' returning 1) select count(*) from x') = 'ERR: NEO_DENIED: Only a Builds lead can delete a build.',
  'QC desk: deleting a build is refused');
select public._ok(public._t22('t22tech@t', 'with x as (insert into public.ticket_flags (ticket_id, message) values (''t22_build1'', ''t22 tech flag'') returning 1) select count(*) from x') = '1',
  'QC tech: raises a flag');
select public._ok(public._t22('t22tech@t', 'with x as (update public.ticket_flags set status = ''resolved'' where message = ''t22 tech flag'' returning 1) select count(*) from x') = '1',
  'QC tech: resolves a flag');
select public._ok(public._t22('t22tech@t', 'with x as (delete from public.ticket_flags where message = ''t22 tech flag'' returning 1) select count(*) from x') = 'ERR: NEO_DENIED: Only a Builds lead can delete a flag.',
  'QC tech: deleting a flag is refused');
select public._ok(public._t22('t22qclead@t', 'with x as (delete from public.ticket_flags where message = ''t22 tech flag'' returning 1) select count(*) from x') = '1',
  'QC lead (qc lead row): deletes a flag');
select public._ok(public._t22('t22qclead@t', 'with x as (delete from public.tickets where id = ''t22_quote1'' returning 1) select count(*) from x') = '1',
  'QC lead: deletes a build');
select public._ok(public._t22('t22qclead@t', 'with x as (delete from public.component_prices where sku = ''T22-PART-2'' returning 1) select count(*) from x') = '1',
  'QC lead: removes a catalogue part');
select public._ok(public._t22('t22owner@t', 'with x as (delete from public.ticket_ppi where ticket_id = ''t22_build1'' returning 1) select count(*) from x') = '1',
  'owner (tier 5): deletes a PPI score');

-- ── the importers and server functions ─────────────────────────────────────
select public._ok(public._t22('service', 'with x as (delete from public.component_prices where sku = ''T22-PART-3'' returning 1) select count(*) from x') = '1',
  'service key: the importers still delete catalogue parts');
select public._ok(public._t22('service', 'with x as (insert into public.price_history (sku, source, fetched_at) values (''T22-PART-1'', ''test'', now()) returning 1) select count(*) from x') = '1',
  'service key: the importers still write price history');
insert into public.tickets (id, type, customer_name) values ('t22_server', 'build', 'Server Delete');
select public._ok(public._t22('t22sales@t', 'select public._t22_server_delete(''t22_server'')::text') = '1',
  'a server function deletes for a non-lead caller (the guard checks API callers only)');

-- ── grants ──────────────────────────────────────────────────────────────────
select public._ok(not has_table_privilege('anon', 'public.tickets', 'select'), 'grants: anon has no select on tickets');
select public._ok(not has_table_privilege('anon', 'public.component_prices', 'insert'), 'grants: anon has no insert on the catalogue');
select public._ok(has_table_privilege('anon', 'public.component_prices', 'select'), 'grants: anon keeps select on the catalogue');
select public._ok(not has_table_privilege('authenticated', 'public.tickets', 'truncate'), 'grants: no truncate on tickets');
select public._ok(not has_table_privilege('authenticated', 'public.profiles', 'truncate'), 'grants: no truncate on profiles');
select public._ok(not has_table_privilege('authenticated', 'public.tickets', 'maintain'), 'grants: no maintain on tickets');
select public._ok(has_column_privilege('authenticated', 'public.profiles', 'mobile', 'update'), 'grants: own mobile still editable');
select public._ok(not has_table_privilege('authenticated', 'public.price_history', 'insert'), 'grants: no insert on price history');

-- ── rollback: the old rules come back exactly ──────────────────────────────
\ir service-v2.22-rollback.sql

select public._ok(public._t22('t22stranger@t', 'select count(*) from public.tickets where id = ''t22_build1''') = '1', 'rollback: open rules are back');
select public._ok(has_table_privilege('anon', 'public.tickets', 'select') and has_table_privilege('anon', 'public.tickets', 'maintain'), 'rollback: anon grants are back');
select public._ok(has_table_privilege('authenticated', 'public.profiles', 'maintain'), 'rollback: authenticated grants are back');
select public._ok((select count(*) from pg_trigger where tgname like 'trg_%_delete_guard') = 0, 'rollback: the delete guards are gone');
select public._ok((select count(*) from pg_policies where schemaname = 'public'
  and tablename in ('tickets','ticket_flags','ticket_queries','ticket_ppi','component_prices','price_history','component_performance','sku_aliases','profiles')) = 17,
  'rollback: the 17 policies of 8 Dec are back');
select public._ok(not exists (select 1 from pg_proc where proname = '_builds_lead_delete_guard'), 'rollback: the guard function is gone');

-- ── and forward again ──────────────────────────────────────────────────────
\ir service-v2.22.sql

select public._ok(public._t22('t22stranger@t', 'select count(*) from public.tickets') = '0', 're-apply: a self-made sign-up sees no builds again');
select public._ok(public._t22('t22sales@t', 'with x as (delete from public.tickets where id = ''t22_build1'' returning 1) select count(*) from x') = 'ERR: NEO_DENIED: Only a Builds lead can delete a build.',
  're-apply: the delete guard is back');

-- ── clean up ───────────────────────────────────────────────────────────────
do $$ begin
  delete from public.ticket_flags where ticket_id like 't22_%';
  delete from public.ticket_queries where ticket_id like 't22_%';
  delete from public.ticket_ppi where ticket_id like 't22_%';
  delete from public.tickets where id like 't22_%';
  delete from public.price_history where sku like 'T22-%';
  delete from public.component_performance where sku like 'T22-%';
  delete from public.component_prices where sku like 'T22-%';
  delete from public.sku_aliases where raw_text like 't22 %';
  delete from public.module_access where profile_id in (select id from public.profiles where email like 't22%@t');
  delete from public.profiles where email like 't22%@t';
  delete from auth.users where email like 't22%@t';
end $$;
drop function public._t22_server_delete(text);
drop function public._t22(text, text);

\echo 'v2.22 tests: all passed'
