-- ════════════════════════════════════════════════════════════════════════════
--  Rollback of server v2.30 (Neo Probe phase 3): back to v2.29's
--  _probe_channels and probe_send. A port test already on a probe's screen
--  finishes there; no new one can be sent.
-- ════════════════════════════════════════════════════════════════════════════
create or replace function public._probe_channels()
returns text[] language sql immutable as $f$
  select array['sys:detect-hw', 'sys:hw-inventory', 'sys:check-win', 'sys:enumerate-ports',
               'sys:run-diagnostics', 'sys:check-ssd-health', 'sys:component-passport',
               'diag:active-run', 'probe:stop',
               'sys:forge-run', 'sys:forge-stop', 'sys:forge-drives', 'sys:qc-disks', 'sys:qc-idle-temps']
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

revoke all on function public._probe_channels() from public, anon, authenticated;
revoke all on function public.probe_send(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.probe_send(uuid, text, jsonb) to authenticated;
