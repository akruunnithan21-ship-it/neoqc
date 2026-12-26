-- ════════════════════════════════════════════════════════════════════════════
--  Tests for server v2.31 (tickets raised by customers on the website).
--  THROWAWAY database only (a copy of the live schema, v2.31 not applied).
--    node tests/run.js zzz --sql sql/service-v2.31.tests.sql   (PGPORT, PGDATABASE)
--  One transaction, rolled back at the end. Made-up people only.
-- ════════════════════════════════════════════════════════════════════════════
\set QUIET on
set client_min_messages = warning;
begin;

create or replace function public._ok(p boolean, p_what text) returns void language plpgsql as $$
begin if p is distinct from true then raise exception 'FAIL: %', p_what; end if; end $$;

-- Run p_sql as a made-up person ('anon' = a visitor to the website).
create or replace function public._t31(p_who text, p_sql text) returns text language plpgsql as $$
declare v_id uuid; v text;
begin
  if p_who = 'anon' then
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    set local role anon;
  else
    select id into v_id from public.profiles where email = p_who;
    perform set_config('request.jwt.claims', json_build_object('sub', v_id, 'email', p_who, 'role', 'authenticated')::text, true);
    set local role authenticated;
  end if;
  begin execute p_sql into v; exception when others then v := 'ERR: ' || sqlerrm; end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
-- A visitor sends the form: good answers, with p_more on top of them.
create or replace function public._send31(p_more jsonb default '{}', p_ip text default '203.0.113.1') returns text language plpgsql as $$
begin
  perform set_config('request.headers', case when p_ip is null then '' else json_build_object('cf-connecting-ip', p_ip, 'x-forwarded-for', '198.51.100.9')::text end, true);
  return public._t31('anon', format('select public.web_request(%L)::text', (jsonb_build_object('request_id', gen_random_uuid(), 'kind', 'service', 'device', 'pc',
    'faults', jsonb_build_array('Too hot'), 'fault_keys', jsonb_build_array('overheating'), 'way', 'shop', 'name', 'Meera Pillai', 'phone', '98470 11001') || p_more)::text));
end $$;

-- ── a stand-in for the photo store (the local copy has none) ───────────────
create schema if not exists storage;
create table if not exists storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, metadata jsonb);
alter table storage.objects enable row level security;
grant usage on schema storage to anon, authenticated;
grant all on storage.objects to anon, authenticated;

-- ── people ─────────────────────────────────────────────────────────────────
create temp table p31 (email text, name text, module text, role text);
insert into p31 values ('sdesk31@t', 'Divya Desk', 'service', 'desk'), ('stech31@t', 'Tom Tech', 'service', 'tech'),
  ('rdesk31@t', 'Ravi Claims', 'rma', 'desk'), ('none31@t', 'Nina None', null, null);
insert into auth.users (id) select md5(email)::uuid from p31;
insert into public.profiles (id, email, full_name, tier, active, is_staff) select md5(email)::uuid, email, name, 1, true, true from p31;
insert into public.module_access (profile_id, module, role) select md5(email)::uuid, module, role from p31 where module is not null;
insert into public.customers (phone_norm, name) values ('919847022002', 'Known Customer');

\i sql/service-v2.31.sql
\i sql/service-v2.31.sql

create temp table k31 (k text, j jsonb);
create or replace function pg_temp._job(p text) returns public.service_jobs language sql as $$ select s.* from public.service_jobs s, k31 where k31.k = p and s.public_code = k31.j ->> 'code' $$;
create or replace function pg_temp._case(p text) returns public.rma_cases language sql as $$ select c.* from public.rma_cases c, k31 where k31.k = p and c.public_code = k31.j ->> 'code' $$;

-- ── a repair, brought to the shop ──────────────────────────────────────────
insert into k31 select 'shop', public._send31('{"text":"Since  Sunday.\u0007\n\n\n\nIt gets loud too.","priority":"urgent","stage":"ready","in_hand":true,"assignee":"x","photos":["other","other","other","other","other","other"]}')::jsonb;
select public._ok((select j ->> 'code' ~ '^NT-[A-Z0-9]{8}$' and j ->> 'kind' = 'service' from k31 where k = 'shop'), 'a service ticket code comes back');
select public._ok((select array_agg(x order by x) = array['code', 'kind', 'photos'] from k31, jsonb_object_keys(j) x where k = 'shop'), 'the answer holds the code and the photo places, nothing else');
select public._ok((select stage = 'logged' and service_type = 'in_store' and channel = 'website' and category = 'repair' and priority = 'normal' and assignee_email is null
  and web_state = 'new' and model_version = 2 and customer_name = 'Meera Pillai' and created_by_email is null from pg_temp._job('shop')), 'an ordinary new ticket; priority, stage and technician from the visitor are ignored');
select public._ok((select reported_fault = E'Too hot\nSince  Sunday. \n\nIt gets loud too.' and fault_keys = array['overheating'] from pg_temp._job('shop')), 'the tapped words and the customer''s own text, control characters gone');
select public._ok((select count(*) = 1 and min(kind) = 'pc' and min(label) = 'Desktop PC' from public.service_items where job_id = (pg_temp._job('shop')).id), 'the PC is on the ticket as an item');
select public._ok((select count(*) = 1 and min(body) = 'Request sent from our website.' and bool_and(customer_visible) and min(actor_kind) = 'customer' and min(actor_name) = 'Meera Pillai'
  from public.service_events where job_id = (pg_temp._job('shop')).id), 'the history says who sent it and from where');
select public._ok((select jsonb_array_length(j -> 'photos') = 4 from k31 where k = 'shop'), 'at most four photo places');
select public._ok((select bool_and(f ->> 'path' ~ ('^' || (pg_temp._job('shop')).id || '/web-[1-4]-[0-9a-f]{32}\.jpg$')) from k31, jsonb_array_elements(j -> 'photos') f where k = 'shop'), 'photo names sit under the ticket and cannot be guessed');
select public._ok(public._t31('anon', format('select public.get_service_public(%L, ''1001'')->>''stage''', (select j ->> 'code' from k31 where k = 'shop'))) = 'logged', 'the code and the last 4 digits open the ticket on the site');
select public._ok((select count(*) = 1 from public.customers where phone_norm = '919847011001' and name = 'Meera Pillai'), 'a new customer goes into the customer book');

-- ── a visit, an online session ─────────────────────────────────────────────
insert into k31 select 'visit', public._send31('{"way":"visit","area":"Kakkanad","address":"House 4\nNear the park","when":"Saturday","phone":"+91 98470 22002","name":"Someone Else"}', '203.0.113.2')::jsonb;
select public._ok((select service_type = 'on_site' and site_area = 'Kakkanad' and site_address = 'House 4 Near the park' and window_note = 'Saturday' and stage = 'logged' from pg_temp._job('visit')), 'a visit: area, address and the time that suits');
select public._ok((select name = 'Known Customer' and address is null and area is null from public.customers where phone_norm = '919847022002'), 'a visitor cannot fill in the record of a customer we know');
insert into k31 select 'online', public._send31('{"way":"online","phone":"9847033003"}', '203.0.113.2')::jsonb;
select public._ok((select service_type = 'remote' from pg_temp._job('online')), 'fix it online: a remote ticket');
insert into k31 select 'abroad', public._send31('{"phone":"+971 50 123 4567","device":"laptop","model":"Acer Nitro 5"}', '203.0.113.2')::jsonb;
select public._ok((select device_label = 'Acer Nitro 5' from pg_temp._job('abroad')), 'a number outside India works; the model shows on the ticket');

-- ── warranty claims ────────────────────────────────────────────────────────
insert into k31 select 'rma', public._send31('{"kind":"warranty","device":"gpu","way":"courier","from":"elsewhere","model":"Zotac RTX 4060","photos":["serial_label","invoice","invoice","other"]}', '203.0.113.3')::jsonb;
select public._ok((select j ->> 'code' ~ '^RM-[A-Z0-9]{8}$' and j ->> 'kind' = 'warranty' from k31 where k = 'rma'), 'an RMA code comes back');
select public._ok((select stage = 'logged' and kind = 'gpu' and model = 'Zotac RTX 4060' and fault = 'Too hot' and purchase_source = 'elsewhere' and fee_status = 'quoted' and web_state = 'new'
  and diagnosed_by = 'customer' and not return_confirmed from pg_temp._case('rma')), 'an expected part, not received; how it goes back is still open');
select public._ok((select i.source = 'website' and i.sender_name = 'Meera Pillai' and i.received_at is null and i.notes like '%courier%' from public.rma_intakes i where i.id = (pg_temp._case('rma')).intake_id), 'the arrival says website and how it is coming');
select public._ok((select count(*) = 1 and min(body) = 'Claim sent from our website.' and min(actor_kind) = 'customer' from public.rma_events where case_id = (pg_temp._case('rma')).id), 'the claim''s history');
select public._ok((select array_agg(f ->> 'role' order by f ->> 'role') = array['invoice', 'serial_label'] and bool_and(f ->> 'path' like 'rma/' || (pg_temp._case('rma')).id || '/web-%') from k31, jsonb_array_elements(j -> 'photos') f where k = 'rma'), 'one place for the sticker, one for the bill, where RMA staff can see them');
select public._ok(public._t31('anon', format('select public.get_rma_public(%L, ''1001'')->>''stage''', (select j ->> 'code' from k31 where k = 'rma'))) = 'logged', 'the claim opens on the site');

-- ── the same form twice ────────────────────────────────────────────────────
insert into k31 select 'one', public._send31('{"request_id":"11111111-1111-4111-8111-111111111111","phone":"9847044004"}', '203.0.113.4')::jsonb;
select public._ok(public._send31('{"request_id":"11111111-1111-4111-8111-111111111111","phone":"9847044004"}', '203.0.113.4')::jsonb ->> 'code' = (select j ->> 'code' from k31 where k = 'one'), 'a second tap gets the same ticket');
select public._ok((select count(*) = 1 from public.service_jobs where customer_phone = '9847044004'), 'and makes no second one');

-- ── what is refused, in plain words ────────────────────────────────────────
create or replace function pg_temp._no(p_more jsonb, p_like text, p_what text) returns void language plpgsql as $$
declare v text := public._send31(p_more, '203.0.113.5');
begin perform public._ok(v like 'ERR: NEO_GATE: ' || p_like, p_what || ' (got: ' || coalesce(v, 'null') || ')'); end $$;
select pg_temp._no('{"name":"  "}', 'Tell us your name%', 'no name');
select pg_temp._no('{"name":"12345"}', 'Tell us your name%', 'a name of digits');
select pg_temp._no('{"name":"Buy at https://x.test"}', 'Write just your name%', 'a link as a name');
select pg_temp._no('{"phone":"12345"}', 'Check the mobile number%', 'a short number');
select pg_temp._no('{"phone":"1234567890"}', 'Check the mobile number%', 'not an Indian mobile number');
select pg_temp._no('{"phone":"+65 9123 4567"}', 'Check the mobile number%', 'a foreign number of 10 digits is not read as an Indian one');
select pg_temp._no('{"phone":{"a":1}}', 'Check the mobile number%', 'a number with the wrong shape');
select pg_temp._no('{"faults":[],"text":"  "}', 'Pick what it is doing%', 'no fault');
select pg_temp._no(jsonb_build_object('text', repeat('x', 1001)), 'That is a lot of detail%', 'too much text');
select pg_temp._no('{"way":"visit"}', 'Tell us your area%', 'a visit with no place');
select pg_temp._no('{"way":"courier"}', 'Pick where we should look%', 'a repair cannot come by courier here');
select pg_temp._no('{"kind":"warranty","device":"gpu","way":"visit","area":"x"}', 'Pick how the part%', 'a claim is not a visit');
select pg_temp._no('{"device":"gpu"}', 'Pick what needs fixing%', 'a part is not a repair device');
select pg_temp._no('{"kind":"warranty","device":"laptop"}', 'Pick the part%', 'a laptop is not a part');
select pg_temp._no('{"kind":"stock"}', 'Pick a repair or a warranty%', 'an unknown kind');
select pg_temp._no('{"request_id":"nope"}', 'Your request could not be read%', 'no request id');
select pg_temp._no(jsonb_build_object('junk', repeat('x', 17000)), 'Your request could not be read%', 'too big');
select public._ok(public._t31('anon', 'select public.web_request(null)::text') like 'ERR: NEO_GATE%', 'nothing sent');
select public._ok((select count(*) = 0 from public.web_requests where net_hash is null) and (select count(distinct net_hash) = 4 from public.web_requests), 'the connection is kept as a hash, one per connection; a refused form leaves nothing');
select public._ok((select count(*) = 0 from public.web_requests where net_hash like '%203.0%'), 'never the address itself');

-- ── what a visitor cannot reach ────────────────────────────────────────────
select public._ok(public._t31('anon', 'select count(*)::text from public.web_requests') like 'ERR:%', 'the request list');
select public._ok(public._t31('anon', 'select salt from public.web_request_settings') like 'ERR:%', 'the settings');
select public._ok(public._t31('sdesk31@t', 'select count(*)::text from public.web_requests') like 'ERR:%', 'not for staff directly either');
select public._ok(coalesce(public._t31('anon', 'select count(*)::text from public.service_jobs'), '0') in ('0') or public._t31('anon', 'select count(*)::text from public.service_jobs') like 'ERR:%', 'other tickets');
select public._ok(public._t31('anon', format('select public.web_request_settle(''service'', %L, true)::text', (pg_temp._job('shop')).id)) like 'ERR:%', 'the staff answer');
select public._ok(public._t31('anon', 'select public._web_answer(1)::text') like 'ERR:%', 'the helpers');

-- ── photos ─────────────────────────────────────────────────────────────────
create temp table f31 as select k, f ->> 'path' as path, f ->> 'role' as role, row_number() over (partition by k order by f ->> 'path') as n from k31, jsonb_array_elements(j -> 'photos') f;
-- (its own runner: an insert gives nothing back, and a visitor may not read the row)
create or replace function pg_temp._put(p_bucket text, p_path text) returns text language plpgsql as $$
declare v text;
begin
  set local role anon;
  begin insert into storage.objects (bucket_id, name) values (p_bucket, p_path); exception when others then v := 'ERR: ' || sqlerrm; end;
  reset role;
  return v;
end $$;
select public._ok(public._t31('anon', format('select public.web_photo_done(%L)::text', (select path from f31 where k = 'shop' and n = 1))) like 'ERR: NEO_GATE: The photo did not arrive%', 'a photo that never came is not put on the ticket');
select public._ok(pg_temp._put('service-media', (select path from f31 where k = 'shop' and n = 1)) is null, 'a visitor can add a photo under a name they were given');
select public._ok(pg_temp._put('avatars', (select path from f31 where k = 'shop' and n = 2)) like 'ERR:%', 'not in another store');
select public._ok(pg_temp._put('service-media', (pg_temp._job('shop')).id || '/web-9-made-up.jpg') like 'ERR:%', 'not under a name they made up');
select public._ok(public._t31('anon', 'select count(*)::text from storage.objects') = '0', 'and cannot see any photo, not even their own');
select public._ok(public._t31('anon', format('select public.web_photo_done(%L)->>''ok''', (select path from f31 where k = 'shop' and n = 1))) = 'true', 'the photo goes on the ticket');
select public._ok(public._t31('anon', format('select public.web_photo_done(%L)->>''ok''', (select path from f31 where k = 'shop' and n = 1))) = 'true', 'telling us twice is fine');
select public._ok((select count(*) = 1 and min(role) = 'other' and not bool_or(customer_visible) and min(uploaded_name) = 'Customer (website)' from public.service_media where job_id = (pg_temp._job('shop')).id), 'once, marked as the customer''s');
select public._ok(pg_temp._put('service-media', (select path from f31 where k = 'shop' and n = 1)) like 'ERR:%', 'a used name takes no second file');
select public._ok(pg_temp._put('service-media', (select path from f31 where k = 'rma' and role = 'serial_label')) is null, 'the serial sticker');
select public._ok(public._t31('anon', format('select public.web_photo_done(%L)->>''ok''', (select path from f31 where k = 'rma' and role = 'serial_label'))) = 'true', 'goes on the claim');
select public._ok((select count(*) = 1 and min(role) = 'serial_label' from public.service_media where rma_case_id = (pg_temp._case('rma')).id and job_id is null), 'as the serial photo of the part');
update public.web_request_photos set expires_at = now() - interval '1 minute' where path = (select path from f31 where k = 'shop' and n = 2);
select public._ok(pg_temp._put('service-media', (select path from f31 where k = 'shop' and n = 2)) like 'ERR:%', 'after 30 minutes the name is dead');
select public._ok(public._t31('anon', format('select public.web_photo_done(%L)::text', (select path from f31 where k = 'shop' and n = 2))) like 'ERR: NEO_GATE%no longer%', 'and says so');

-- ── staff answer the request ───────────────────────────────────────────────
create or replace function pg_temp._settle(p_who text, p_kind text, p_id text, p_real boolean) returns text language sql as $$
  select public._t31(p_who, format('select public.web_request_settle(%L, %L, %L)->>''web_state''', p_kind, p_id, p_real)) $$;
select public._ok(pg_temp._settle('none31@t', 'service', (pg_temp._job('shop')).id, true) like 'ERR: NEO_DENIED%Service desk%', 'no Service role: refused');
select public._ok(pg_temp._settle('sdesk31@t', 'rma', (pg_temp._case('rma')).id, true) like 'ERR: NEO_DENIED%RMA desk%', 'the Service desk does not answer a claim');
select public._ok(pg_temp._settle('sdesk31@t', 'service', (pg_temp._job('shop')).id, true) = 'confirmed', 'the Service desk confirms it');
select public._ok((select web_by = 'Divya Desk' and web_at is not null and stage = 'logged' from pg_temp._job('shop')), 'who and when; the ticket stays where it is');
select public._ok((select count(*) = 1 from public.service_events where job_id = (pg_temp._job('shop')).id and body = 'Request confirmed with you by Divya.' and customer_visible), 'the customer sees it on their ticket');
select public._ok(pg_temp._settle('sdesk31@t', 'service', (pg_temp._job('shop')).id, false) like 'ERR: NEO_STALE%Divya Desk%', 'answered once only');
select public._ok(pg_temp._settle('sdesk31@t', 'service', (pg_temp._job('visit')).id, false) = 'not_real', 'not a real request');
select public._ok((select stage = 'closed' and outcome = 'cancelled' and closed_by = 'sdesk31@t' from pg_temp._job('visit')), 'closes it as cancelled');
select public._ok(pg_temp._settle('rdesk31@t', 'rma', (pg_temp._case('rma')).id, false) = 'not_real', 'the RMA desk puts a claim aside');
select public._ok((select stage = 'closed' and disposition = 'withdrawn' and fee_status = 'n_a' from pg_temp._case('rma')), 'closed as withdrawn, with no charge left on it');
select public._ok(pg_temp._settle('sdesk31@t', 'service', 'nope', true) like 'ERR: NEO_GATE%no longer exists%', 'no such ticket');
insert into public.service_jobs (id, public_code, stage, customer_name, customer_phone, reported_fault, model_version, service_type) select 'plain31', 'NT-PLAIN231', 'logged', 'Walk In', '9847055005', 'x', 1, 'in_store';
select public._ok(pg_temp._settle('sdesk31@t', 'service', 'plain31', true) like 'ERR: NEO_GATE%did not come from the website%', 'only for website tickets');
select public._ok(public._t31('sdesk31@t', format('select public.service_move(%L, ''logged'', ''closed'', null, true, ''{"outcome":"cancelled"}'')->>''stage''', (pg_temp._job('online')).id)) = 'closed', 'a website ticket moves like any other');
select public._ok(pg_temp._settle('sdesk31@t', 'service', (pg_temp._job('online')).id, false) like 'ERR: NEO_GATE%has started%', 'after that it is not "not real" any more');

-- ── the limits ─────────────────────────────────────────────────────────────
update public.web_requests set at = now() - interval '2 days';
select public._ok((select bool_and(public._send31('{"phone":"9847066006"}', '203.0.113.' || (20 + g)) like '{%') from generate_series(1, 3) g), 'three requests from one number in a day');
select public._ok(public._send31('{"phone":"+91 98470 66006"}', '203.0.113.30') like 'ERR: NEO_GATE: We already have 3%', 'the fourth is refused, however the number is written');
select public._ok((select bool_and(public._send31(jsonb_build_object('phone', '984707' || (1000 + g)), '203.0.113.40') like '{%') from generate_series(1, 6) g), 'six from one connection in an hour');
select public._ok(public._send31('{"phone":"9847072000"}', '203.0.113.40') like 'ERR: NEO_GATE: Too many requests came from your connection%', 'the seventh is refused');
select public._ok(public._send31('{"phone":"9847072000"}', '203.0.113.41') like '{%', 'another connection is not affected');
select public._ok((select bool_and(public._send31(jsonb_build_object('phone', '984708' || (1000 + g)), '2001:db8:1:2::' || g) like '{%') from generate_series(1, 6) g)
  and public._send31('{"phone":"9847082000"}', '2001:db8:1:2:ffff::9') like 'ERR: NEO_GATE: Too many%', 'a phone''s IPv6 address counts by its network part');
select public._ok(public._send31('{"phone":"9847083000"}', null) like '{%', 'no known connection: the other limits still hold');
insert into public.web_requests (kind, request_id, public_code, phone_norm) select 'service', gen_random_uuid(), 'x', 'x' || g from generate_series(1, 40) g;
select public._ok(public._send31('{"phone":"9847084000"}', '203.0.113.50') like 'ERR: NEO_GATE: We are getting more requests%', 'and one limit for everyone together');
update public.web_requests set at = now() - interval '40 days';
update public.web_request_settings set open = false;
select public._ok(public._send31('{"phone":"9847085000"}', '203.0.113.51') like 'ERR: NEO_GATE: Online requests are switched off%', 'the off switch');
update public.web_request_settings set open = true;
select public._ok(public._send31('{"phone":"9847085000"}', '203.0.113.51') like '{%', 'and on again');
select public._ok((select count(*) = 1 from public.web_requests) and (select count(*) = 1 from public.service_jobs where id = (pg_temp._job('shop')).id), 'the request list keeps 30 days; the tickets stay');

-- ── undo ───────────────────────────────────────────────────────────────────
\i sql/service-v2.31-rollback.sql
select public._ok(to_regclass('public.web_requests') is null and to_regprocedure('public.web_request(jsonb)') is null
  and not exists (select 1 from information_schema.columns where table_schema = 'public' and column_name = 'web_state')
  and not exists (select 1 from pg_policy where polname = 'svcmedia_web_insert'), 'the undo file takes everything out');
select public._ok((select count(*) = 1 from public.service_jobs j, k31 where k31.k = 'shop' and j.public_code = k31.j ->> 'code'), 'and leaves the customers'' tickets alone');
rollback;
