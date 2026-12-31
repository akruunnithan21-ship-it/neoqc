-- Server v2.33 (31 Dec 2026, owner request): a person can be kept from creating build tickets while keeping every other QC right.
-- staff_work.no_new_builds = true: the server refuses a build ticket it does not know yet. Opening, editing, testing and
-- signing off builds that exist is untouched (the app saves with an upsert, so an INSERT for a known id is let through).
-- Tier 3+ are never held. my_modules() returns the flag so the app can hide "+ New Ticket". Undo: service-v2.33-rollback.sql.
alter table public.staff_work add column if not exists no_new_builds boolean not null default false;

create or replace function public._builds_create_guard()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and public.my_tier() < 3
     and exists (select 1 from public.staff_work w where w.profile_id = auth.uid() and w.no_new_builds)
     and not exists (select 1 from public.tickets t where t.id = new.id) then
    raise exception 'NEO_DENIED: You can open and test every build, but the QC desk creates new ones.';
  end if;
  return new;
end $$;
revoke all on function public._builds_create_guard() from public, anon, authenticated;

drop trigger if exists trg_tickets_create_guard on public.tickets;
create trigger trg_tickets_create_guard before insert on public.tickets
  for each row execute function public._builds_create_guard();

create or replace function public.my_modules()
returns jsonb
language sql stable security definer
set search_path = public
as $$
select jsonb_build_object(
'service', public.module_role('service'),
'rma',     public.module_role('rma'),
'qc',      public.module_role('qc'),
'neohr',   public.module_role('neohr'),
'tier',    public.my_tier(),
'build_pool',   coalesce(w.build_pool, false),
'service_pool', coalesce(w.service_pool, false),
'build_level',  w.build_level,
'phone_only',   coalesce(w.phone_only, false),
'no_new_builds', coalesce(w.no_new_builds, false) and public.my_tier() < 3)
from (select 1) x
left join lateral (select ws.*, sw.phone_only, sw.no_new_builds
from public.profiles p
cross join lateral public._work_settings(p.id) ws
left join public.staff_work sw on sw.profile_id = p.id
where p.id = auth.uid() and p.active and coalesce(p.is_staff, false)) w on true
$$;
revoke all on function public.my_modules() from public, anon;
grant execute on function public.my_modules() to authenticated;
