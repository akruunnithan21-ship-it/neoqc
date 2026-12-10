-- ════════════════════════════════════════════════════════════════════════════
--  Rollback of server v2.25 (technicians without a login). The four functions
--  v2.25 changed are put back from the text it saved in public.neo_fn_backup
--  (exactly what was live before it), then the crew table and its functions
--  are dropped, with the owner-approval requests. Run it as ONE transaction.
--
--  Tickets and jobs given to a crew technician keep his name and his made-up
--  key (crew-…@crew.invalid). They can still be given to someone else; the
--  pickers just no longer list him.
-- ════════════════════════════════════════════════════════════════════════════
do $rb$
declare r record;
begin
  if to_regclass('public.neo_fn_backup') is null
     or (select count(*) from public.neo_fn_backup where version = 'v2.25') <> 4 then
    raise exception 'v2.25 rollback: the saved definitions are not there. Nothing was changed.';
  end if;
  for r in select fn, def from public.neo_fn_backup where version = 'v2.25' order by fn loop
    execute r.def;
  end loop;
end
$rb$;

drop function if exists public.crew_request_decide(bigint, boolean, text);
drop function if exists public.crew_requests();
drop function if exists public.crew_request_count();
drop function if exists public.crew_request_cancel(bigint);
drop function if exists public._crew_request_json(public.crew_requests);
drop function if exists public._crew_remove_apply(text, text, text);
drop function if exists public._crew_add_apply(text, boolean, boolean, text);
drop function if exists public._crew_remove_check(text);
drop function if exists public._crew_add_check(text, boolean, boolean);
drop function if exists public._crew_approver_ok();
drop table if exists public.crew_requests;
drop function if exists public.tech_roster();
drop function if exists public.crew_add(text, boolean, boolean);
drop function if exists public.crew_remove(text);
drop function if exists public._tech_placeholder(uuid);
drop function if exists public._tech_manage_ok();
drop function if exists public._tech_open_work(text, out integer, out integer);
drop table if exists public.crew_techs;
delete from public.neo_fn_backup where version = 'v2.25';
-- public.neo_fn_backup stays (empty, no access for the API). Drop it by hand
-- if no later version uses it.
