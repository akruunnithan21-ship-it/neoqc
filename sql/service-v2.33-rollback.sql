-- Undo of service-v2.33.sql: the rule goes, my_modules() is as in v2.10. The column can stay (nothing reads it then).
drop trigger if exists trg_tickets_create_guard on public.tickets;
drop function if exists public._builds_create_guard();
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
'phone_only',   coalesce(w.phone_only, false))
from (select 1) x
left join lateral (select ws.*, sw.phone_only
from public.profiles p
cross join lateral public._work_settings(p.id) ws
left join public.staff_work sw on sw.profile_id = p.id
where p.id = auth.uid() and p.active and coalesce(p.is_staff, false)) w on true
$$;
