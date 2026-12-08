-- ════════════════════════════════════════════════════════════════════════════
--  Tests for server v2.21 (customer-visible build notes). THROWAWAY database
--  only: a copy of the live schema with v2.20 and tracker-build-public applied,
--  v2.21 not yet:
--    psql -v ON_ERROR_STOP=1 -f sql/service-v2.21.tests.sql
-- ════════════════════════════════════════════════════════════════════════════
\set QUIET on
set client_min_messages = warning;

create or replace function public._as(p_email text) returns void language plpgsql as $$
declare v public.profiles; begin
  select * into v from public.profiles where email = p_email;
  perform set_config('request.jwt.claims', case when v.id is null then '{}' else json_build_object('sub', v.id, 'email', v.email, 'role', 'authenticated')::text end, true);
end $$;
create or replace function public._ok(p boolean, p_what text) returns void language plpgsql as $$ begin if p is distinct from true then raise exception 'FAIL: %', p_what; end if; end $$;

do $$
declare r record;
begin
  for r in select * from (values ('n21tech@t', 'Note Tech', 2)) x(e, n, t) loop
    if not exists (select 1 from public.profiles where email = r.e) then
      insert into auth.users values (gen_random_uuid());
      insert into public.profiles (id, email, full_name, tier, active, is_staff)
      select u.id, r.e, r.n, r.t, true, true from auth.users u where not exists (select 1 from public.profiles p where p.id = u.id) limit 1;
    end if;
  end loop;
  delete from public.tickets where id in ('n21_ab12cd', 'n21_ef34gh');
  -- a build with the customer's phone (the full tracking view) and one without
  insert into public.tickets (id, created_at, type, customer_name, status, customer_phone)
    values ('n21_ab12cd', now(), 'build', 'Arun Kumar', 'qc_testing', '+91 98765 43210');
  insert into public.tickets (id, created_at, type, customer_name, status)
    values ('n21_ef34gh', now(), 'build', 'No Phone', 'building');
end $$;

\ir service-v2.21.sql

do $$
declare l jsonb; p jsonb; n jsonb;
begin
  perform public._as('n21tech@t');
  n := public.build_note_add('n21_ab12cd', 'Checked the cables twice.', false);
  perform public._ok((n ->> 'customer_visible')::boolean = false, 'an unticked note is internal');
  n := public.build_note_add('n21_ab12cd', 'Your graphics card arrives on Monday.', true);
  perform public._ok((n ->> 'customer_visible')::boolean = true, 'a ticked note is for the customer');
  n := public.build_note_add('n21_ab12cd', 'Added from Neo Service 1.22.');           -- the old two-argument call
  perform public._ok((select customer_visible from public.build_notes where id = (n ->> 'id')::bigint) = false, 'the 1.22 call adds an internal note');
  perform public.build_note_add('n21_ef34gh', 'Visible, but this build has no phone on file.', true);

  l := public.build_notes_for('n21_ab12cd');
  perform public._ok(jsonb_array_length(l) = 3, 'staff see all three notes');
  perform public._ok((select count(*) from jsonb_array_elements(l) e where (e ->> 'customer_visible')::boolean) = 1, 'and which one the customer sees');

  -- the customer's tracking page
  perform set_config('request.jwt.claims', '{}', true);
  p := public.get_build_public('ab12cd', '3210');
  perform public._ok((p ->> 'full')::boolean, 'right digits: the full view');
  perform public._ok(jsonb_array_length(p -> 'notes') = 1, 'only the note marked for the customer');
  perform public._ok(p -> 'notes' -> 0 ->> 'body' = 'Your graphics card arrives on Monday.', 'its words');
  perform public._ok(not (p -> 'notes' -> 0 ? 'author_email') and not (p -> 'notes' -> 0 ? 'author_name'), 'never who wrote it');
  perform public._ok(public.get_build_public('ab12cd', '0000') is null, 'wrong digits: nothing');
  p := public.get_build_public('ef34gh', '0000');
  perform public._ok(p is not null and not (p ->> 'full')::boolean, 'no phone on file: the limited view');
  perform public._ok(not (p ? 'notes'), 'the limited view has no notes');
end $$;

\echo 'v2.21 tests passed'
