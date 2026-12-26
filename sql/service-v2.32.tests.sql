-- ════════════════════════════════════════════════════════════════════════════
--  Tests for server v2.32 (a PC is called "PC", not "Desktop PC").
--  THROWAWAY database only (a copy of the live schema with v2.31 applied or
--  not). One transaction, rolled back at the end. Made-up people only.
--    node tests/run.js zzz --sql sql/service-v2.32.tests.sql   (PGPORT, PGDATABASE)
-- ════════════════════════════════════════════════════════════════════════════
\set QUIET on
set client_min_messages = warning;
begin;
-- a stand-in for the photo store (the local copy has none), as in the v2.31 tests
create schema if not exists storage;
create table if not exists storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, metadata jsonb);
alter table storage.objects enable row level security;
\i sql/service-v2.31.sql

create or replace function public._ok(p boolean, p_what text) returns void language plpgsql as $$
begin if p is distinct from true then raise exception 'FAIL: %', p_what; end if; end $$;
create or replace function pg_temp._label(p_device text, p_model text) returns text language plpgsql as $$
declare v jsonb; begin
  v := public.web_request(jsonb_build_object('request_id', gen_random_uuid(), 'kind', 'service', 'device', p_device, 'faults', jsonb_build_array('Too hot'),
    'fault_keys', jsonb_build_array('overheating'), 'text', '', 'way', 'shop', 'model', p_model, 'name', 'Meera Pillai', 'phone', '98470' || (10000 + floor(random() * 89999))::int));
  return (select i.label from public.service_items i join public.service_jobs j on j.id = i.job_id where j.public_code = v ->> 'code');
end $$;

-- the words of the list, spacing aside (the live one is written without indents)
create or replace function pg_temp._kinds() returns text language sql as $$ select regexp_replace(pg_get_functiondef('public._item_kind_label(text)'::regprocedure), '\s+', ' ', 'g') $$;
create temp table was on commit drop as select pg_get_functiondef('public.web_request(jsonb)'::regprocedure) as def,
  (select proacl::text from pg_proc where oid = 'public.web_request(jsonb)'::regprocedure) as acl,
  pg_temp._kinds() as kdef, (select proacl::text from pg_proc where oid = 'public._item_kind_label(text)'::regprocedure) as kacl;
select public._ok(pg_temp._label('pc', null) = 'Desktop PC', 'before: Desktop PC');
\i sql/service-v2.32.sql
\i sql/service-v2.32.sql
select public._ok(pg_temp._label('pc', null) = 'PC', 'a PC is called PC');
select public._ok((select array_agg(public._item_kind_label(k) order by k) from unnest(array['pc', 'laptop', 'gpu', 'zzz']) k) = array['Graphics card', 'Laptop', 'PC', 'Part'], 'the word list says PC, the rest as before');
select public._ok((select replace(kdef, 'Desktop PC', 'PC') = pg_temp._kinds() and kacl is not distinct from (select proacl::text from pg_proc where oid = 'public._item_kind_label(text)'::regprocedure) from was), 'nothing else in the word list changed');
select public._ok(pg_temp._label('laptop', null) = 'Laptop' and pg_temp._label('monitor', null) = 'Monitor', 'a laptop and a monitor as before');
select public._ok(pg_temp._label('pc', 'Neo Ronin') = 'Neo Ronin', 'a model the customer gave is still used');
select public._ok((select replace(def, 'Desktop PC', 'PC') = pg_get_functiondef('public.web_request(jsonb)'::regprocedure) from was), 'nothing else in the function changed');
select public._ok((select acl is not distinct from (select proacl::text from pg_proc where oid = 'public.web_request(jsonb)'::regprocedure) from was), 'who may call it is unchanged');
\i sql/service-v2.32-rollback.sql
select public._ok((select def = pg_get_functiondef('public.web_request(jsonb)'::regprocedure) and kdef = pg_temp._kinds() from was), 'the rollback puts both back exactly');
rollback;
\echo v2.32 tests passed
