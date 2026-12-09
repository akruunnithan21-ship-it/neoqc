-- ════════════════════════════════════════════════════════════════════════════
--  Tests for server v2.15 (the customer contact log).
--  Run on a THROWAWAY database only: this file creates stand-ins for the few
--  tables and helpers v2.15 uses, then exercises care_log() and the policy.
--    psql -v ON_ERROR_STOP=1 -f sql/service-v2.15.tests.sql
--  Never run it against the live project.
-- ════════════════════════════════════════════════════════════════════════════
\set QUIET on
do $$ begin
  if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'profiles') then
    raise exception 'This database already has a profiles table: the tests refuse to run here.';
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end $$;
grant usage on schema public to anon, authenticated;

-- stand-ins
create table public.profiles (email text primary key, full_name text, roles jsonb);
create table public.service_jobs (id text primary key, public_code text, customer_phone text);
create table public.rma_intakes (id text primary key, sender_phone text);
create table public.rma_cases (id text primary key, public_code text, owner_phone text, intake_id text);
create table public.tickets (id text primary key, customer_phone text);
insert into public.profiles values
  ('aparna@t', 'Aparna', '{"service":1,"rma":1}'), ('qc@t', 'Qc', '{"qc":1}'),
  ('svc@t', 'Svc', '{"service":1}'), ('none@t', 'None', '{}');
insert into public.service_jobs values ('j1', 'NT-1', '98470 01002');
insert into public.rma_intakes values ('i1', '9847001020');
insert into public.rma_cases values ('u1', 'RM-1', '9847001021', 'i1'), ('u2', 'RM-2', '', 'i1');
insert into public.tickets values ('t_0abcdef', '9847001099'), ('t_nophone', null);
create function public._who() returns text language sql stable as $$ select current_setting('t.who', true) $$;
create function public._neo_me() returns public.profiles language plpgsql stable security definer as $$
declare v public.profiles; begin
  select * into v from public.profiles where email = public._who();
  if not found then raise exception 'NEO_DENIED: sign in'; end if; return v; end $$;
create function public.has_module(m text, r text) returns boolean language sql stable security definer as
  $$ select coalesce((select (roles ->> m)::int from public.profiles where email = public._who()), 0) >= 1 $$;
create function public.svc_reader() returns boolean language sql stable security definer as $$ select public.has_module('service','desk') $$;
create function public.rma_reader() returns boolean language sql stable security definer as $$ select public.has_module('rma','desk') $$;
create function public.norm_phone(p text) returns text language sql immutable as
  $$ select case when length(regexp_replace(coalesce(p,''), '\D', '', 'g')) = 10 then '91' || regexp_replace(p, '\D', '', 'g') else regexp_replace(coalesce(p,''), '\D', '', 'g') end $$;
create publication supabase_realtime;

\ir service-v2.15.sql

create function public._expect(p jsonb, p_like text) returns void language plpgsql as $$
declare v_msg text;
begin
  begin
    perform public.care_log(p);
  exception when others then v_msg := sqlerrm; end;
  if v_msg is null then raise exception 'expected "%", but it was accepted: %', p_like, p; end if;
  if v_msg not like p_like then raise exception 'expected "%", got "%"', p_like, v_msg; end if;
end $$;

do $$
declare r jsonb; r2 jsonb; n int;
  good jsonb := '{"kind":"service","ref_id":"j1","channel":"call","outcome":"told","stage_key":"quoted","stage_label":"Quote","body":" Told them. "}';
begin
  -- nobody signed in
  perform set_config('t.who', '', true);
  perform public._expect(good, 'NEO_DENIED%');
  -- no role at all
  perform set_config('t.who', 'none@t', true);
  perform public._expect(good, 'NEO_DENIED%');
  -- QC may log a build, not a service ticket
  perform set_config('t.who', 'qc@t', true);
  perform public._expect(good, 'NEO_DENIED%');
  r := public.care_log('{"kind":"build","ref_id":"t_0abcdef","channel":"whatsapp","outcome":"told"}');
  if r ->> 'code' <> 'ABCDEF' or r ->> 'phone_norm' <> '919847001099' then raise exception 'build code/phone: %', r; end if;

  -- Aparna: service, RMA and builds
  perform set_config('t.who', 'aparna@t', true);
  r := public.care_log(good);
  if r ->> 'code' <> 'NT-1' or r ->> 'phone_norm' <> '919847001002' or r ->> 'by_email' <> 'aparna@t' or r ->> 'by_name' <> 'Aparna'
     or r ->> 'body' <> 'Told them.' or r ->> 'stage_key' <> 'quoted' then raise exception 'service row: %', r; end if;
  -- the caller cannot choose who, when, the code or the phone
  r := public.care_log(good || '{"by_email":"boss@t","by_name":"Boss","at":"2001-01-01","code":"NT-X","phone_norm":"1","id":999}');
  if r ->> 'by_email' <> 'aparna@t' or r ->> 'code' <> 'NT-1' or r ->> 'phone_norm' <> '919847001002' or (r ->> 'at')::timestamptz < now() - interval '1 minute' or (r ->> 'id')::int = 999
    then raise exception 'spoofed: %', r; end if;
  -- RMA: the owner's phone, else the sender's
  if public.care_log('{"kind":"rma","ref_id":"u1","channel":"call","outcome":"asked"}') ->> 'phone_norm' <> '919847001021' then raise exception 'rma owner phone'; end if;
  if public.care_log('{"kind":"rma","ref_id":"u2","channel":"call","outcome":"no_answer"}') ->> 'phone_norm' <> '919847001020' then raise exception 'rma sender phone'; end if;
  if public.care_log('{"kind":"build","ref_id":"t_nophone","channel":"in_person","outcome":"told"}') ->> 'phone_norm' is not null then raise exception 'no phone must be null'; end if;

  -- gates
  perform public._expect(null, 'NEO_GATE%');
  perform public._expect('[]', 'NEO_GATE%');
  perform public._expect(good || '{"kind":"tickets"}', 'NEO_GATE%');
  perform public._expect(good || '{"channel":"pigeon"}', 'NEO_GATE%');
  perform public._expect(good || '{"outcome":"maybe"}', 'NEO_GATE%');
  perform public._expect(good - 'outcome', 'NEO_GATE%');
  perform public._expect(good || '{"ref_id":"gone"}', 'NEO_GATE: That ticket no longer exists.');
  perform public._expect(good || jsonb_build_object('body', repeat('x', 1001)), 'NEO_GATE%');
  perform public._expect(good || '{"next_update_at":"soon"}', 'NEO_GATE%not a date%');
  perform public._expect(good || jsonb_build_object('next_update_at', now() - interval '1 hour'), 'NEO_GATE%future%');
  perform public._expect(good || jsonb_build_object('next_update_at', now() + interval '91 days'), 'NEO_GATE%too far%');
  perform public._expect(good || jsonb_build_object('outcome', 'opened', 'next_update_at', now() + interval '1 day'), 'NEO_GATE%');
  r := public.care_log(good || jsonb_build_object('next_update_at', now() + interval '1 day'));
  if r ->> 'next_update_at' is null then raise exception 'next update lost'; end if;

  -- the same press twice is one row; somebody else cannot reuse it
  r  := public.care_log(good || '{"client_request_id":"11111111-1111-1111-1111-111111111111"}');
  r2 := public.care_log(good || '{"client_request_id":"11111111-1111-1111-1111-111111111111","body":"again"}');
  if r ->> 'id' <> r2 ->> 'id' or r2 ->> 'body' <> 'Told them.' then raise exception 'idempotency'; end if;
  perform set_config('t.who', 'svc@t', true);
  perform public._expect(good || '{"client_request_id":"11111111-1111-1111-1111-111111111111"}', 'NEO_GATE%someone else%');
  perform set_config('t.who', 'aparna@t', true);

  -- WhatsApp opened twice in two minutes is one row
  r  := public.care_log(good || '{"outcome":"opened","channel":"whatsapp"}');
  r2 := public.care_log(good || '{"outcome":"opened","channel":"whatsapp"}');
  if r ->> 'id' <> r2 ->> 'id' then raise exception 'opened twice'; end if;

  -- refused calls left nothing behind
  select count(*) into n from public.customer_contacts;
  if n <> 9 then raise exception 'expected 9 rows, found %', n; end if;
end $$;

-- as the app's role: read only what the roles allow; never write directly
set role authenticated;
do $$
declare n int; ok boolean;
begin
  perform set_config('t.who', 'aparna@t', true);
  select count(*) into n from public.customer_contacts; if n <> 9 then raise exception 'aparna reads %', n; end if;
  perform set_config('t.who', 'svc@t', true);
  select count(*) into n from public.customer_contacts where kind = 'rma'; if n <> 0 then raise exception 'service must not read RMA contacts'; end if;
  perform set_config('t.who', 'qc@t', true);
  select count(*) into n from public.customer_contacts where kind <> 'build'; if n <> 0 then raise exception 'QC reads only builds'; end if;
  perform set_config('t.who', 'none@t', true);
  select count(*) into n from public.customer_contacts; if n <> 0 then raise exception 'no role reads %', n; end if;
  perform set_config('t.who', 'aparna@t', true);
  ok := false; begin insert into public.customer_contacts (kind, ref_id, channel, outcome, by_email) values ('service','j1','call','told','x'); exception when insufficient_privilege then ok := true; end;
  if not ok then raise exception 'direct insert allowed'; end if;
  ok := false; begin update public.customer_contacts set body = 'x'; exception when insufficient_privilege then ok := true; end;
  if not ok then raise exception 'update allowed'; end if;
  ok := false; begin delete from public.customer_contacts; exception when insufficient_privilege then ok := true; end;
  if not ok then raise exception 'delete allowed'; end if;
end $$;
reset role;
set role anon;
do $$
declare ok boolean := false;
begin
  begin perform 1 from public.customer_contacts; exception when insufficient_privilege then ok := true; end;
  if not ok then raise exception 'anon reads the log'; end if;
  ok := false; begin perform public.care_log('{}'); exception when insufficient_privilege then ok := true; end;
  if not ok then raise exception 'anon calls care_log'; end if;
end $$;
reset role;
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'customer_contacts') then
    raise exception 'not in the realtime publication';
  end if;
end $$;

\ir service-v2.15-rollback.sql
do $$ begin
  if to_regclass('public.customer_contacts') is not null or to_regprocedure('public.care_log(jsonb)') is not null then
    raise exception 'rollback left something behind';
  end if;
  if not exists (select 1 from public.service_jobs) then raise exception 'rollback touched the tickets'; end if;
end $$;
\echo 'OK service-v2.15: all checks passed, rollback clean'
