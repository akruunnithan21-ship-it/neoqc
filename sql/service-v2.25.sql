-- ════════════════════════════════════════════════════════════════════════════
--  Server v2.25 — technicians without a login (owner, 2026-12-10):
--    add a new technician (by name) to the build and service modules, and
--    let the team add or delete technicians who have no email or account,
--    keeping the ones who sign in.
--
--  Until now a technician had to be a staff ACCOUNT: the pickers
--  (build_tech_list, service_tech_list) list profiles in the build / service
--  pool, and build_assign / service_assign refuse anyone without one. So
--  three phone technicians were given made-up trainee@ logins that nobody
--  ever signs in with.
--
--  1. public.crew_techs — technicians with a NAME and no login. Each gets a
--     made-up key in the email shape the tickets already store
--     (crew-1a2b3c4d@crew.invalid; .invalid can never be a real address), so
--     every place that keys on the technician's email keeps working.
--  2. Both pickers list them; build_assign and service_assign accept them.
--     Nothing else changes: suggestions and offers stay for people with a
--     login (a crew technician has no queue to look at).
--  3. tech_roster / crew_add / crew_remove — the app's "Technicians" window.
--     A lead ASKS to add or remove; nothing changes until the owner (rank 5)
--     approves it in Super admin (crew_requests, crew_request_decide; owner,
--     2026-12-10: "it asks for approval from me and I can only approve it in
--     my admin dashboard"). An ACCOUNT can be taken off the lists only if it
--     has never signed in (the trainee@ placeholders); anyone who has signed
--     in (the senior technicians, the leads) stays, and is changed in Settings →
--     People. Nobody with open work is removed.
--  4. The owner's first technician without a login was added by name when this
--     was applied live (10 Dec 2026); the name is kept out of this public repo.
--
--  HOW: the four existing functions must be exactly the ones read from the
--  live database on 2026-12-10 (md5 below), or nothing runs. Their old text
--  is saved in public.neo_fn_backup first, so the rollback puts back exactly
--  what was there. The two lists are replaced whole; the two assigns have
--  exact lines swapped (a line not found once stops everything).
--  Run it as ONE transaction (the SQL editor does; psql --single-transaction).
--  Rollback: sql/service-v2.25-rollback.sql. Tests: sql/service-v2.25.tests.sql.
--  Not applied by this file's author: the owner applies it, with the app
--  update that has "Manage technicians" (1.23).
-- ════════════════════════════════════════════════════════════════════════════

-- ── 0. Only on top of the definitions read on 2026-12-10 ───────────────────
do $chk$
declare r record;
begin
  for r in
    select * from (values
      ('public.build_tech_list()', '2c785f82ecb09f45a6646de1a8727a73'),
      ('public.service_tech_list()', 'df92ada5b2251244fd6a24f35672da01'),
      ('public.build_assign(text,text,text,text)', '8846dd321d8b6f6e4413244e02ea2141'),
      ('public.service_assign(text,text,text,text)', '5536e629c95dcb77bd1f16ecf83a9419')
    ) as t(fn, md)
  loop
    if md5(pg_get_functiondef(r.fn::regprocedure)) <> r.md then
      raise exception 'v2.25: % is not the definition this was written against (2026-12-10). Nothing was changed.', r.fn;
    end if;
  end loop;
end
$chk$;

-- ── 1. Keep the old text, for the rollback ─────────────────────────────────
create table if not exists public.neo_fn_backup (
  version  text not null,
  fn       text not null,
  def      text not null,
  saved_at timestamptz not null default now(),
  primary key (version, fn)
);
alter table public.neo_fn_backup enable row level security;
revoke all on public.neo_fn_backup from public, anon, authenticated;
insert into public.neo_fn_backup (version, fn, def)
select 'v2.25', f, pg_get_functiondef(f::regprocedure)
  from unnest(array['public.build_tech_list()', 'public.service_tech_list()',
                    'public.build_assign(text,text,text,text)', 'public.service_assign(text,text,text,text)']) f
on conflict (version, fn) do update set def = excluded.def, saved_at = now();

-- ── 2. Technicians without a login ─────────────────────────────────────────
create table if not exists public.crew_techs (
  id           uuid primary key default gen_random_uuid(),
  name         text not null,
  email        text not null unique,
  build_pool   boolean not null default true,
  service_pool boolean not null default true,
  active       boolean not null default true,
  added_by     text not null,
  added_at     timestamptz not null default now(),
  removed_by   text,
  removed_at   timestamptz,
  constraint crew_techs_name_ok check (name = btrim(name) and length(name) between 2 and 40),
  constraint crew_techs_email_ok check (email ~ '^crew-[0-9a-f]{8}@crew\.invalid$'),
  constraint crew_techs_some_pool check (build_pool or service_pool)
);
-- One active technician per name.
create unique index if not exists crew_techs_active_name on public.crew_techs (lower(name)) where active;
-- Read and written only through the functions below.
alter table public.crew_techs enable row level security;
revoke all on public.crew_techs from public, anon, authenticated;

-- Open work under an email (a person or a crew key): builds and service tickets.
create or replace function public._tech_open_work(p_email text, out builds integer, out service integer)
language sql stable security definer set search_path = public as $f$
  select (select count(*)::int from public.tickets t
           where lower(t.technician_email) = lower(btrim(coalesce(p_email, ''))) and t.status is distinct from 'completed'),
         (select count(*)::int from public.service_jobs s
           where lower(s.assignee_email) = lower(btrim(coalesce(p_email, ''))) and s.stage <> 'closed')
$f$;

-- Who may add and remove technicians: a Builds or Service lead (tier 3+ leads every module).
create or replace function public._tech_manage_ok()
returns boolean language sql stable security definer set search_path = public as $f$
  select coalesce(public.module_role('qc'), '') = 'lead' or coalesce(public.module_role('service'), '') = 'lead'
$f$;

-- An account that may be taken off the technician lists here: it has never
-- signed in, and it is not a lead (the senior technicians have signed in).
create or replace function public._tech_placeholder(p_id uuid)
returns boolean language sql stable security definer set search_path = public as $f$
  select exists (
    select 1 from public.profiles p
      left join auth.users u on u.id = p.id
     where p.id = p_id and u.last_sign_in_at is null and p.tier < 3
       and coalesce(public._module_role_of(p.id, 'qc'), '') <> 'lead'
       and coalesce(public._module_role_of(p.id, 'service'), '') <> 'lead')
$f$;

-- ── 3. Changes wait for the owner's approval (owner, 2026-12-10) ───────────
-- "make it sure that while adding or deleting a technician the app asks for
--  approval from me and I can only approve it in my admin dashboard."
-- A lead's add or remove is a REQUEST (crew_requests). Only rank 5 (the
-- owner) decides, in Super admin. Every rule is checked when the request is
-- made and again when it is approved, so nothing out of date is applied.
create table if not exists public.crew_requests (
  id               bigint generated always as identity primary key,
  action           text not null check (action in ('add', 'remove')),
  name             text not null,
  email            text,                     -- remove: who; add: the key, once approved
  build_pool       boolean not null default true,
  service_pool     boolean not null default true,
  status           text not null default 'pending' check (status in ('pending', 'approved', 'declined', 'cancelled')),
  asked_by_email   text not null,
  asked_by_name    text not null,
  asked_at         timestamptz not null default now(),
  decided_by_email text,
  decided_by_name  text,
  decided_at       timestamptz,
  note             text,                     -- the owner's reason, on a decline
  constraint crew_requests_remove_has_email check (action = 'add' or email is not null)
);
-- One waiting request per person and action.
create unique index if not exists crew_requests_one_pending
  on public.crew_requests (action, lower(coalesce(email, name))) where status = 'pending';
alter table public.crew_requests enable row level security;
revoke all on public.crew_requests from public, anon, authenticated;

-- The approver: rank 5, nobody else.
create or replace function public._crew_approver_ok()
returns boolean language sql stable security definer set search_path = public as $f$
  select exists (select 1 from public.profiles p
                  where p.id = auth.uid() and p.active and coalesce(p.is_staff, false) and p.tier >= 5)
$f$;

-- Can this name be added? Returns it tidied, or raises why not.
create or replace function public._crew_add_check(p_name text, p_builds boolean, p_service boolean)
returns text language plpgsql stable security definer set search_path = public as $f$
declare
  v_name text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
begin
  if length(v_name) < 2 or length(v_name) > 40 then
    raise exception 'NEO_GATE: Type the technician''s name (2 to 40 letters).';
  end if;
  if v_name ~ '[0-9@<>"/\;:{}\[\]=]' then
    raise exception 'NEO_GATE: A name is letters and spaces only (dots, hyphens and apostrophes are fine).';
  end if;
  if not (coalesce(p_builds, true) or coalesce(p_service, true)) then
    raise exception 'NEO_GATE: Choose Builds, Service or both.';
  end if;
  if exists (select 1 from public.profiles p
              where p.active and coalesce(p.is_staff, false) and lower(p.full_name) = lower(v_name)) then
    raise exception 'NEO_GATE: % already has a login, so they are set up in Settings → People.', v_name;
  end if;
  if exists (select 1 from public.crew_techs c where c.active and lower(c.name) = lower(v_name)) then
    raise exception 'NEO_GATE: % is already on the list.', v_name;
  end if;
  return v_name;
end $f$;

-- Can this technician be removed? Returns their name, or raises why not.
create or replace function public._crew_remove_check(p_email text)
returns text language plpgsql stable security definer set search_path = public as $f$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_crew public.crew_techs;
  v_p public.profiles;
  v_name text;
  v_open integer;
begin
  select * into v_crew from public.crew_techs where email = v_email and active;
  if found then
    v_name := v_crew.name;
  else
    select * into v_p from public.profiles where lower(email) = v_email and active and coalesce(is_staff, false);
    if v_p.id is null then
      raise exception 'NEO_GATE: That technician is not on the list any more. Reopen the list.';
    end if;
    if not public._tech_placeholder(v_p.id) then
      raise exception 'NEO_GATE: % has a login, so they are changed in Settings → People, not here.', v_p.full_name;
    end if;
    v_name := v_p.full_name;
  end if;
  select builds + service into v_open from public._tech_open_work(v_email);
  if v_open > 0 then
    raise exception 'NEO_GATE: % still has % open job%. Give them to someone else first.',
      v_name, v_open, case when v_open = 1 then '' else 's' end;
  end if;
  return v_name;
end $f$;

-- Doing it (only from crew_request_decide, after the checks).
create or replace function public._crew_add_apply(p_name text, p_builds boolean, p_service boolean, p_by text)
returns public.crew_techs language plpgsql security definer set search_path = public as $f$
declare v_row public.crew_techs;
begin
  -- Someone removed before comes back with the same key: their old jobs are theirs again.
  select * into v_row from public.crew_techs c
   where not c.active and lower(c.name) = lower(p_name)
   order by c.removed_at desc nulls last limit 1;
  if found then
    update public.crew_techs
       set active = true, name = p_name, build_pool = p_builds, service_pool = p_service,
           added_by = p_by, added_at = now(), removed_by = null, removed_at = null
     where id = v_row.id
    returning * into v_row;
  else
    insert into public.crew_techs (name, email, build_pool, service_pool, added_by)
    values (p_name, 'crew-' || substr(md5(gen_random_uuid()::text), 1, 8) || '@crew.invalid', p_builds, p_service, p_by)
    returning * into v_row;
  end if;
  return v_row;
end $f$;

create or replace function public._crew_remove_apply(p_email text, p_by_name text, p_by_email text)
returns void language plpgsql security definer set search_path = public as $f$
declare v_email text := lower(btrim(coalesce(p_email, '')));
begin
  update public.crew_techs set active = false, removed_by = p_by_name, removed_at = now()
   where email = v_email and active;
  if not found then
    -- An account that never signed in: off both lists, the account itself left as it is.
    update public.staff_work set build_pool = false, service_pool = false, updated_by = p_by_email, updated_at = now()
     where profile_id = (select id from public.profiles where lower(email) = v_email and active limit 1);
  end if;
end $f$;

-- One request as the app shows it.
create or replace function public._crew_request_json(r public.crew_requests)
returns jsonb language sql stable security definer set search_path = public as $f$
  select jsonb_build_object('id', r.id, 'action', r.action, 'name', r.name, 'email', r.email,
    'builds', r.build_pool, 'service', r.service_pool, 'status', r.status,
    'asked_by', r.asked_by_name, 'asked_by_email', r.asked_by_email, 'asked_at', r.asked_at,
    'decided_by', r.decided_by_name, 'decided_at', r.decided_at, 'note', r.note,
    'open_jobs', case when r.action = 'remove' and r.status = 'pending'
                      then (select builds + service from public._tech_open_work(r.email)) end)
$f$;

-- ── 4. The "Technicians" window ─────────────────────────────────────────────
create or replace function public.tech_roster()
returns jsonb language plpgsql stable security definer set search_path = public as $f$
declare
  v_me public.profiles := public._neo_me();
begin
  if not (coalesce(public.module_role('qc'), '') in ('desk', 'lead')
          or coalesce(public.module_role('service'), '') in ('desk', 'tech', 'lead')) then
    raise exception 'NEO_DENIED: Only the Builds or Service desk can see the technician list.';
  end if;
  return jsonb_build_object(
    'can_manage', public._tech_manage_ok(),
    'can_approve', public._crew_approver_ok(),
    'approver', (select string_agg(p.full_name, ', ' order by p.full_name) from public.profiles p
                  where p.active and coalesce(p.is_staff, false) and p.tier >= 5),
    'pending', coalesce((select jsonb_agg(public._crew_request_json(r) || jsonb_build_object('mine', lower(r.asked_by_email) = lower(v_me.email))
                                          order by r.asked_at)
                           from public.crew_requests r where r.status = 'pending'), '[]'::jsonb),
    -- What happened to my own requests in the last 7 days (the owner's reason on a decline).
    'decided', coalesce((select jsonb_agg(public._crew_request_json(r) order by r.decided_at desc)
                           from public.crew_requests r
                          where r.status in ('approved', 'declined') and lower(r.asked_by_email) = lower(v_me.email)
                            and r.decided_at > now() - interval '7 days'), '[]'::jsonb),
    'people', coalesce((
    select jsonb_agg(e order by e->>'name', e->>'email') from (
      select jsonb_build_object(
               'email', lower(p.email), 'name', p.full_name, 'kind', 'account', 'designation', p.designation,
               'builds', w.build_pool,
               'service', w.service_pool and public.role_rank(public._module_role_of(p.id, 'service')) >= 2,
               'open_builds', o.builds, 'open_service', o.service,
               'can_remove', k.ok) as e
        from public.profiles p
        cross join lateral public._work_settings(p.id) w
        cross join lateral public._tech_open_work(p.email) o
        cross join lateral (select public._tech_placeholder(p.id) as ok) k
       where p.active and coalesce(p.is_staff, false) and (w.build_pool or w.service_pool)
      union all
      select jsonb_build_object(
               'email', c.email, 'name', c.name, 'kind', 'crew', 'designation', 'Technician (no login)',
               'builds', c.build_pool, 'service', c.service_pool,
               'open_builds', o.builds, 'open_service', o.service,
               'can_remove', true, 'added_by', c.added_by, 'added_at', c.added_at)
        from public.crew_techs c
        cross join lateral public._tech_open_work(c.email) o
       where c.active
    ) s), '[]'::jsonb));
end $f$;

-- A lead asks to add a technician. Nothing changes until the owner approves.
create or replace function public.crew_add(p_name text, p_builds boolean default true, p_service boolean default true)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare
  v_me public.profiles := public._neo_me();
  v_name text;
  v_r public.crew_requests;
begin
  if not public._tech_manage_ok() then
    raise exception 'NEO_DENIED: Only a Builds or Service lead can add technicians.';
  end if;
  v_name := public._crew_add_check(p_name, p_builds, p_service);
  if exists (select 1 from public.crew_requests r
              where r.status = 'pending' and r.action = 'add' and lower(r.name) = lower(v_name)) then
    raise exception 'NEO_GATE: Adding % is already waiting for approval.', v_name;
  end if;
  insert into public.crew_requests (action, name, build_pool, service_pool, asked_by_email, asked_by_name)
  values ('add', v_name, coalesce(p_builds, true), coalesce(p_service, true), lower(v_me.email), v_me.full_name)
  returning * into v_r;
  return jsonb_build_object('ok', true, 'pending', true, 'request', public._crew_request_json(v_r));
end $f$;

-- A lead asks to remove a technician. Nothing changes until the owner approves.
create or replace function public.crew_remove(p_email text)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare
  v_me public.profiles := public._neo_me();
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_name text;
  v_r public.crew_requests;
begin
  if not public._tech_manage_ok() then
    raise exception 'NEO_DENIED: Only a Builds or Service lead can remove technicians.';
  end if;
  v_name := public._crew_remove_check(v_email);
  if exists (select 1 from public.crew_requests r
              where r.status = 'pending' and r.action = 'remove' and lower(r.email) = v_email) then
    raise exception 'NEO_GATE: Removing % is already waiting for approval.', v_name;
  end if;
  insert into public.crew_requests (action, name, email, asked_by_email, asked_by_name)
  values ('remove', v_name, v_email, lower(v_me.email), v_me.full_name)
  returning * into v_r;
  return jsonb_build_object('ok', true, 'pending', true, 'request', public._crew_request_json(v_r));
end $f$;

-- The person who asked (or the owner) takes a waiting request back.
create or replace function public.crew_request_cancel(p_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare
  v_me public.profiles := public._neo_me();
  v_r public.crew_requests;
begin
  select * into v_r from public.crew_requests where id = p_id for update;
  if not found or v_r.status <> 'pending' then
    raise exception 'NEO_GATE: That request is not waiting any more. Reopen the list.';
  end if;
  if lower(v_r.asked_by_email) <> lower(v_me.email) and not public._crew_approver_ok() then
    raise exception 'NEO_DENIED: Only the person who asked can take the request back.';
  end if;
  update public.crew_requests set status = 'cancelled', decided_by_email = lower(v_me.email),
         decided_by_name = v_me.full_name, decided_at = now()
   where id = p_id;
  return jsonb_build_object('ok', true);
end $f$;

-- ── 5. The owner's approvals (Super admin) ─────────────────────────────────
-- How many requests wait for the owner (0 for everyone else): the dot on
-- Super admin in the left supertab.
create or replace function public.crew_request_count()
returns integer language plpgsql stable security definer set search_path = public as $f$
declare v_me public.profiles := public._neo_me();
begin
  if not public._crew_approver_ok() then return 0; end if;
  return (select count(*)::int from public.crew_requests where status = 'pending');
end $f$;

-- Waiting requests, and the last 15 decided ones.
create or replace function public.crew_requests()
returns jsonb language plpgsql stable security definer set search_path = public as $f$
declare v_me public.profiles := public._neo_me();
begin
  if not public._crew_approver_ok() then
    raise exception 'NEO_DENIED: Only the owner (rank 5) approves technician changes.';
  end if;
  return jsonb_build_object(
    'pending', coalesce((select jsonb_agg(public._crew_request_json(r) order by r.asked_at)
                           from public.crew_requests r where r.status = 'pending'), '[]'::jsonb),
    'recent', coalesce((select jsonb_agg(public._crew_request_json(x) order by x.decided_at desc)
                          from (select * from public.crew_requests r where r.status <> 'pending'
                                 order by r.decided_at desc nulls last limit 15) x), '[]'::jsonb));
end $f$;

-- Approve (the change is made now, after every check again) or decline.
create or replace function public.crew_request_decide(p_id bigint, p_approve boolean, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare
  v_me public.profiles := public._neo_me();
  v_r public.crew_requests;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_name text;
  v_row public.crew_techs;
begin
  if not public._crew_approver_ok() then
    raise exception 'NEO_DENIED: Only the owner (rank 5) approves technician changes.';
  end if;
  if length(coalesce(v_note, '')) > 300 then
    raise exception 'NEO_GATE: Keep the note under 300 characters.';
  end if;
  select * into v_r from public.crew_requests where id = p_id for update;
  if not found or v_r.status <> 'pending' then
    raise exception 'NEO_GATE: That request is not waiting any more. Reopen the list.';
  end if;
  if coalesce(p_approve, false) then
    if v_r.action = 'add' then
      v_name := public._crew_add_check(v_r.name, v_r.build_pool, v_r.service_pool);
      v_row := public._crew_add_apply(v_name, v_r.build_pool, v_r.service_pool, v_r.asked_by_name);
      update public.crew_requests set email = v_row.email where id = p_id;
    else
      perform public._crew_remove_check(v_r.email);
      perform public._crew_remove_apply(v_r.email, v_me.full_name, lower(v_me.email));
    end if;
  end if;
  update public.crew_requests
     set status = case when coalesce(p_approve, false) then 'approved' else 'declined' end,
         decided_by_email = lower(v_me.email), decided_by_name = v_me.full_name, decided_at = now(), note = v_note
   where id = p_id
  returning * into v_r;
  return jsonb_build_object('ok', true, 'request', public._crew_request_json(v_r));
end $f$;

-- ── 6. The pickers list them ───────────────────────────────────────────────
-- build_tech_list: as before, plus crew technicians in the build pool (or
-- with an open build), as a junior with the tech role. Sorted by name.
create or replace function public.build_tech_list()
returns jsonb language plpgsql stable security definer set search_path = public
as $$
declare
  v_me public.profiles := public._neo_me();
begin
  -- The desk role itself or a lead: a technician outranks the desk in
  -- role_rank, but must not hand builds to themselves (that is a claim).
  if coalesce(public.module_role('qc'), '') not in ('desk', 'lead') then
    raise exception 'NEO_DENIED: Only the Builds desk can assign builds.';
  end if;
  return jsonb_build_object('now', now(), 'people', coalesce((
    select jsonb_agg(e order by e->>'name', e->>'email') from (
      select jsonb_build_object(
               'email', x.email, 'name', x.full_name, 'designation', x.designation, 'tier', x.tier,
               'build_pool', x.build_pool, 'build_level', x.build_level,
               'capacity_points', x.capacity_points, 'max_jobs', x.max_jobs, 'points', x.points, 'jobs', x.jobs,
               'qc_role', public._module_role_of(x.id, 'qc'),
               'builds', (select count(*) from public.tickets t
                           where lower(t.technician_email) = lower(x.email) and t.status is distinct from 'completed')) as e
        from (select p.id, p.email, p.full_name, p.designation, p.tier,
                     w.build_pool, w.build_level, w.capacity_points, w.max_jobs, l.points, l.jobs
                from public.profiles p
                cross join lateral public._work_settings(p.id) w
                cross join lateral public._work_load(p.email) l
               where p.active and coalesce(p.is_staff, false)
                 and (w.build_pool or exists (select 1 from public.tickets t
                                               where lower(t.technician_email) = lower(p.email)
                                                 and t.status is distinct from 'completed'))) x
      union all
      -- v2.25: technicians without a login.
      select jsonb_build_object(
               'email', c.email, 'name', c.name, 'designation', 'Technician (no login)', 'tier', null,
               'build_pool', c.active and c.build_pool, 'build_level', 'junior',
               'capacity_points', d.capacity, 'max_jobs', d.max_jobs, 'points', l.points, 'jobs', l.jobs,
               'qc_role', 'tech', 'crew', true,
               'builds', (select count(*) from public.tickets t
                           where lower(t.technician_email) = c.email and t.status is distinct from 'completed'))
        from public.crew_techs c
        cross join lateral public._work_load(c.email) l
        cross join lateral public._work_defaults('junior') d
       where (c.active and c.build_pool)
          or exists (select 1 from public.tickets t
                      where lower(t.technician_email) = c.email and t.status is distinct from 'completed')
    ) s), '[]'::jsonb));
end $$;

-- service_tech_list: as before, plus crew technicians in the service pool.
create or replace function public.service_tech_list()
returns jsonb language plpgsql stable security definer set search_path = public
as $$
declare
v_me public.profiles := public._neo_me();
v_day_start timestamptz := date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata';
begin
return coalesce((
select jsonb_agg(e order by e->>'name', e->>'email') from (
select jsonb_build_object(
'email', t.email, 'name', t.full_name, 'designation', t.designation, 'role', t.role,
'open_count', (select count(*) from public.service_jobs sj
where lower(sj.assignee_email) = lower(t.email) and sj.stage <> 'closed'),
'visits_today', (select count(*) from public.service_jobs sj
where lower(sj.assignee_email) = lower(t.email) and sj.stage <> 'closed'
and sj.visit_start >= v_day_start and sj.visit_start < v_day_start + interval '1 day'),
'in_queue_requested', (select count(*) from public.service_jobs sj
where lower(sj.suggested_tech_email) = lower(t.email)
and sj.assignee_email is null and sj.stage <> 'closed'),
'service_pool', t.service_pool, 'build_pool', t.build_pool, 'build_level', t.build_level,
'points', t.points, 'jobs', t.jobs, 'capacity_points', t.capacity_points, 'max_jobs', t.max_jobs) as e
from (select p.email, p.full_name, p.designation, public._module_role_of(p.id, 'service') as role,
w.service_pool, w.build_pool, w.build_level, w.capacity_points, w.max_jobs, l.points, l.jobs
from public.profiles p
cross join lateral public._work_settings(p.id) w
cross join lateral public._work_load(p.email) l
where p.active and coalesce(p.is_staff, false)
and public.role_rank(public._module_role_of(p.id, 'service')) >= 2
and w.service_pool) t
union all
-- v2.25: technicians without a login.
select jsonb_build_object(
'email', c.email, 'name', c.name, 'designation', 'Technician (no login)', 'role', 'tech',
'open_count', (select count(*) from public.service_jobs sj
where lower(sj.assignee_email) = c.email and sj.stage <> 'closed'),
'visits_today', (select count(*) from public.service_jobs sj
where lower(sj.assignee_email) = c.email and sj.stage <> 'closed'
and sj.visit_start >= v_day_start and sj.visit_start < v_day_start + interval '1 day'),
'in_queue_requested', 0,
'service_pool', true, 'build_pool', c.build_pool, 'build_level', 'junior',
'points', l.points, 'jobs', l.jobs, 'capacity_points', d.capacity, 'max_jobs', d.max_jobs, 'crew', true)
from public.crew_techs c
cross join lateral public._work_load(c.email) l
cross join lateral public._work_defaults('junior') d
where c.active and c.service_pool
) s), '[]'::jsonb);
end $$;

-- ── 7. build_assign and service_assign accept them ─────────────────────────
do $mig$
declare
  r record;
  v_def text;
  v_n int;
begin
  for r in
    select * from (values
      (1, 'public.build_assign(text,text,text,text)',
       $o$  v_why text; v_txt text; v_prev text; v_moving boolean;
begin$o$,
       $n$  v_why text; v_txt text; v_prev text; v_moving boolean;
  v_crew boolean := false;                 -- v2.25: a technician without a login
begin$n$),
      (2, 'public.build_assign(text,text,text,text)',
       $o$  v_target := public._staff_by_email(v_email);
  if v_target.id is null then raise exception 'NEO_GATE: No active staff account with that email.'; end if;$o$,
       $n$  v_target := public._staff_by_email(v_email);
  if v_target.id is null then
    -- v2.25: a technician without a login (crew_techs) in the build pool.
    select c.email, c.name into v_target.email, v_target.full_name
      from public.crew_techs c where c.email = v_email and c.active and c.build_pool;
    v_crew := v_target.email is not null;
  end if;
  if v_target.email is null then raise exception 'NEO_GATE: No active staff account with that email.'; end if;$n$),
      (3, 'public.build_assign(text,text,text,text)',
       $o$  v_why := public._work_why_not('build', public._build_tier(t.specs), v_target.id);$o$,
       $n$  v_why := case when v_crew then null else public._work_why_not('build', public._build_tier(t.specs), v_target.id) end;$n$),
      (4, 'public.service_assign(text,text,text,text)',
       $o$  v_target := public._staff_by_email(p_email);
  if v_target.id is null or public.role_rank(public._module_role_of(v_target.id, 'service')) < 2 then$o$,
       $n$  v_target := public._staff_by_email(p_email);
  if v_target.id is null then
    -- v2.25: a technician without a login (crew_techs) in the service pool.
    select c.email, c.name into v_target.email, v_target.full_name
      from public.crew_techs c where c.email = lower(btrim(p_email)) and c.active and c.service_pool;
  end if;
  if v_target.email is null
     or (v_target.id is not null and public.role_rank(public._module_role_of(v_target.id, 'service')) < 2) then$n$)
    ) as t(step, fn, old_text, new_text)
    order by step
  loop
    v_def := pg_get_functiondef(r.fn::regprocedure);
    v_n := (length(v_def) - length(replace(v_def, r.old_text, ''))) / length(r.old_text);
    if v_n <> 1 then
      raise exception 'v2.25 step %: % has the line to change % time(s), not once. Nothing was changed.', r.step, r.fn, v_n;
    end if;
    execute replace(v_def, r.old_text, r.new_text);
  end loop;
end
$mig$;

-- ── 8. Who may call what ───────────────────────────────────────────────────
revoke all on function public._tech_open_work(text) from public, anon, authenticated;
revoke all on function public._tech_manage_ok() from public, anon, authenticated;
revoke all on function public._tech_placeholder(uuid) from public, anon, authenticated;
revoke all on function public._crew_approver_ok() from public, anon, authenticated;
revoke all on function public._crew_add_check(text, boolean, boolean) from public, anon, authenticated;
revoke all on function public._crew_remove_check(text) from public, anon, authenticated;
revoke all on function public._crew_add_apply(text, boolean, boolean, text) from public, anon, authenticated;
revoke all on function public._crew_remove_apply(text, text, text) from public, anon, authenticated;
revoke all on function public._crew_request_json(public.crew_requests) from public, anon, authenticated;
revoke all on function public.tech_roster() from public, anon;
revoke all on function public.crew_add(text, boolean, boolean) from public, anon;
revoke all on function public.crew_remove(text) from public, anon;
revoke all on function public.crew_request_cancel(bigint) from public, anon;
revoke all on function public.crew_request_count() from public, anon;
revoke all on function public.crew_requests() from public, anon;
revoke all on function public.crew_request_decide(bigint, boolean, text) from public, anon;
grant execute on function public.tech_roster() to authenticated;
grant execute on function public.crew_add(text, boolean, boolean) to authenticated;
grant execute on function public.crew_remove(text) to authenticated;
grant execute on function public.crew_request_cancel(bigint) to authenticated;
grant execute on function public.crew_request_count() to authenticated;
grant execute on function public.crew_requests() to authenticated;
grant execute on function public.crew_request_decide(bigint, boolean, text) to authenticated;

-- ── 9. The first technician without a login ───────────────────────────────
-- Applied live on 10 Dec 2026 with one insert of the owner's technician
-- (Builds and Service, added_by 'Server v2.25'). The name is not kept in this
-- public repo; add technicians in the app (Technicians, then the owner's
-- approval in Super admin).
