-- ════════════════════════════════════════════════════════════════════════════
--  Neo Service server v2.29 — Neo Probe, phase 2 (app 1.24.1).
--  (v2.26 stays reserved for the approved, not-yet-written "who may do what"
--  rules.) Builds on v2.28 (applied live 2026-12-21).
--
--  1. Neo Forge over a probe: its five channels join the allowlist
--     (sys:forge-run, sys:forge-stop, sys:forge-drives, sys:qc-disks,
--     sys:qc-idle-temps). probe-main.js keeps the same list.
--  2. A probe with no build (a quick PC check from My Bench):
--     probe_pair_free(session) pairs it to the lead with no ticket. Such a
--     probe runs Neo Forge and the parts checks only: never the stability run,
--     whose results belong on a build. Nothing is saved anywhere for it.
--
--  Replaces _probe_channels and probe_send (v2.28 text in the rollback).
--  Rollback: sql/service-v2.29-rollback.sql. Tests: sql/service-v2.29.tests.sql.
-- ════════════════════════════════════════════════════════════════════════════

do $guard$
begin
  if to_regprocedure('public.probe_send(uuid,text,jsonb)') is null or to_regprocedure('public.probe_pair(uuid,text)') is null then
    raise exception 'v2.29 needs v2.28 (Neo Probe) first.';
  end if;
end
$guard$;

create or replace function public._probe_channels()
returns text[] language sql immutable as $f$
  select array['sys:detect-hw', 'sys:hw-inventory', 'sys:check-win', 'sys:enumerate-ports',
               'sys:run-diagnostics', 'sys:check-ssd-health', 'sys:component-passport',
               'diag:active-run', 'probe:stop',
               'sys:forge-run', 'sys:forge-stop', 'sys:forge-drives', 'sys:qc-disks', 'sys:qc-idle-temps']
$f$;

-- v2.28's probe_send, plus: a probe with no build never runs the stability test.
create or replace function public.probe_send(p_session_id uuid, p_channel text, p_args jsonb default '{}'::jsonb)
returns bigint language plpgsql security definer set search_path = public as $f$
declare
  v_me public.profiles := public._neo_me();
  v public.probe_sessions;
  v_id bigint;
begin
  if not public._probe_can_use() then raise exception 'NEO_DENIED: Only the Builds team can use a probe.'; end if;
  select * into v from public.probe_sessions where id = p_session_id for update;
  if not found or v.status <> 'paired' or v.expires_at < now() then
    raise exception 'NEO_GATE: That probe is not connected any more.';
  end if;
  if not public._probe_mine_or_lead(v) then
    raise exception 'NEO_DENIED: Only the person who connected this probe, or a Builds lead, can use it.';
  end if;
  if not (coalesce(p_channel, '') = any (public._probe_channels())) then
    raise exception 'NEO_GATE: A probe does not run that.';
  end if;
  if v.ticket_id is null and p_channel = 'sys:run-diagnostics' then
    raise exception 'NEO_GATE: The stability test needs a build. Connect the probe from the build''s testing console.';
  end if;
  if p_args is not null and octet_length(p_args::text) > 65536 then
    raise exception 'NEO_GATE: Too much sent with that command.';
  end if;
  if (select count(*) from public.probe_commands where session_id = v.id and status = 'queued') >= 20 then
    raise exception 'NEO_GATE: The probe has not picked up its last commands. Is it still running?';
  end if;
  insert into public.probe_commands (session_id, channel, args, created_by_email)
  values (v.id, p_channel, coalesce(p_args, '{}'::jsonb), lower(v_me.email))
  returning id into v_id;
  return v_id;
end $f$;

-- Connect a waiting probe with no build: a quick check of that PC (Neo Forge
-- and the parts checks), its results shown to the lead and saved nowhere.
create or replace function public.probe_pair_free(p_session_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare
  v_me public.profiles := public._neo_me();
  v public.probe_sessions;
begin
  if not public._probe_can_use() then raise exception 'NEO_DENIED: Only the Builds team can connect a probe.'; end if;
  select * into v from public.probe_sessions where id = p_session_id for update;
  if not found or v.status <> 'waiting' or v.expires_at < now() then
    raise exception 'NEO_GATE: That probe is no longer waiting. Start Neo-Probe.exe again on that PC.';
  end if;
  update public.probe_sessions
     set status = 'paired', ticket_id = null, paired_by_email = lower(v_me.email), paired_by_name = v_me.full_name,
         paired_at = now(), expires_at = now() + interval '4 hours'
   where id = v.id
  returning * into v;
  return public._probe_json(v);
end $f$;

revoke all on function public._probe_channels() from public, anon, authenticated;
revoke all on function public.probe_send(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.probe_pair_free(uuid) from public, anon, authenticated;
grant execute on function public.probe_send(uuid, text, jsonb) to authenticated;
grant execute on function public.probe_pair_free(uuid) to authenticated;

do $verify$
begin
  if not ('sys:forge-run' = any (public._probe_channels())) or array_length(public._probe_channels(), 1) <> 14 then
    raise exception 'v2.29 check: the channel list is wrong';
  end if;
  if has_function_privilege('anon', 'public.probe_pair_free(uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.probe_pair_free(uuid)', 'execute')
     or has_function_privilege('anon', 'public.probe_send(uuid,text,jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public._probe_channels()', 'execute') then
    raise exception 'v2.29 check: function grants are wrong';
  end if;
end
$verify$;
