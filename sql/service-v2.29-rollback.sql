-- ════════════════════════════════════════════════════════════════════════════
--  Rollback of server v2.29 (Neo Probe phase 2): back to v2.28's
--  _probe_channels and probe_send; probe_pair_free is dropped. A probe paired
--  with no build at that moment keeps running, but can only be disconnected.
-- ════════════════════════════════════════════════════════════════════════════
drop function if exists public.probe_pair_free(uuid);

create or replace function public._probe_channels()
returns text[] language sql immutable as $f$
  select array['sys:detect-hw', 'sys:hw-inventory', 'sys:check-win', 'sys:enumerate-ports',
               'sys:run-diagnostics', 'sys:check-ssd-health', 'sys:component-passport',
               'diag:active-run', 'probe:stop']
$f$;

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

revoke all on function public._probe_channels() from public, anon, authenticated;
revoke all on function public.probe_send(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.probe_send(uuid, text, jsonb) to authenticated;
