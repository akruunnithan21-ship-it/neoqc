-- ════════════════════════════════════════════════════════════════════════════
--  Neo Service server v2.28 — Neo Probe, phase 1 (app 1.24).
--  (v2.26 stays reserved for the approved, not-yet-written "who may do what"
--  rules.)
--
--  Owner, 12 Dec 2026: "currently the qc lead has to manually go to the
--  customer pc and install the neo service app and login to test the bench …
--  is there any other way …". Neo-Probe.exe runs on the customer's PC with no
--  install and no sign-in; the QC lead's signed-in app runs the bench tests on
--  it from their own desk. This server part is a RELAY only:
--
--    the probe (anon, its token)        the lead's app (signed in)
--    probe_hello  → a code + a token    probe_waiting  → probes waiting now
--    probe_poll   → status + commands   probe_pair     → tie one to a build
--    probe_post   → live events         probe_send     → queue a command
--    probe_done   → a command's answer  probe_feed     → events + answers
--    probe_bye    → closed              probe_close / probe_mine
--
--  The probe never reaches a ticket: its token only reaches its own session's
--  rows. The lead's app saves the results on the build, as for a local run.
--  Tokens are stored as sha256 hashes; the plain token lives only in the
--  probe's memory. Tables: RLS on, closed to the API; functions only.
--  Rollback: sql/service-v2.28-rollback.sql. Tests: sql/service-v2.28.tests.sql.
-- ════════════════════════════════════════════════════════════════════════════

create table if not exists public.probe_sessions (
  id              uuid primary key default gen_random_uuid(),
  code            text not null check (code ~ '^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{6}$'),
  token_hash      text not null unique,
  status          text not null default 'waiting' check (status in ('waiting', 'paired', 'closed', 'expired')),
  device          jsonb not null default '{}'::jsonb,
  ticket_id       text references public.tickets(id) on delete set null,
  paired_by_email text,
  paired_by_name  text,
  created_at      timestamptz not null default now(),
  paired_at       timestamptz,
  last_seen_at    timestamptz not null default now(),
  expires_at      timestamptz not null default now() + interval '30 minutes',
  closed_at       timestamptz
);
-- A code is unique among the sessions still open (old ones may repeat it).
create unique index if not exists probe_sessions_open_code on public.probe_sessions (code) where status in ('waiting', 'paired');
create index if not exists probe_sessions_status on public.probe_sessions (status, created_at desc);
create index if not exists probe_sessions_ticket on public.probe_sessions (ticket_id) where status = 'paired';

create table if not exists public.probe_commands (
  id               bigint generated always as identity primary key,
  session_id       uuid not null references public.probe_sessions(id) on delete cascade,
  channel          text not null,
  args             jsonb not null default '{}'::jsonb,
  status           text not null default 'queued' check (status in ('queued', 'taken', 'done', 'failed')),
  result           jsonb,
  error            text,
  created_by_email text,
  created_at       timestamptz not null default now(),
  taken_at         timestamptz,
  done_at          timestamptz
);
create index if not exists probe_commands_session on public.probe_commands (session_id, status, id);

create table if not exists public.probe_events (
  id         bigint generated always as identity primary key,
  session_id uuid not null references public.probe_sessions(id) on delete cascade,
  at         timestamptz not null default now(),
  items      jsonb not null
);
create index if not exists probe_events_session on public.probe_events (session_id, id);

alter table public.probe_sessions enable row level security;
alter table public.probe_commands enable row level security;
alter table public.probe_events enable row level security;
revoke all on public.probe_sessions, public.probe_commands, public.probe_events from public, anon, authenticated;

-- ── helpers (not callable through the API) ──────────────────────────────────
-- What a probe may ask a lead's app to run on it. probe-main.js keeps the
-- same list; neither side alone decides it.
create or replace function public._probe_channels()
returns text[] language sql immutable as $f$
  select array['sys:detect-hw', 'sys:hw-inventory', 'sys:check-win', 'sys:enumerate-ports',
               'sys:run-diagnostics', 'sys:check-ssd-health', 'sys:component-passport',
               'diag:active-run', 'probe:stop']
$f$;

-- The session a probe's token belongs to (and housekeeping: past its time, a
-- session is expired). Unknown token → NEO_GATE.
create or replace function public._probe_by_token(p_token text)
returns public.probe_sessions language plpgsql security definer set search_path = public as $f$
declare v public.probe_sessions;
begin
  select * into v from public.probe_sessions
   where token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
   for update;
  if not found then raise exception 'NEO_GATE: This probe is not known to the server.'; end if;
  if v.status in ('waiting', 'paired') and v.expires_at < now() then
    update public.probe_sessions set status = 'expired', closed_at = now() where id = v.id returning * into v;
  end if;
  return v;
end $f$;

create or replace function public._probe_can_use()
returns boolean language sql stable security definer set search_path = public as $f$
  select coalesce(public.module_role('qc'), '') in ('desk', 'tech', 'lead')
$f$;

-- The person who paired the probe, or a Builds lead.
create or replace function public._probe_mine_or_lead(p_session public.probe_sessions)
returns boolean language plpgsql stable security definer set search_path = public as $f$
declare v_me public.profiles := public._neo_me();
begin
  return coalesce(public.module_role('qc'), '') = 'lead'
      or (p_session.paired_by_email is not null and lower(p_session.paired_by_email) = lower(v_me.email));
end $f$;

create or replace function public._probe_json(s public.probe_sessions)
returns jsonb language sql stable security definer set search_path = public as $f$
  select jsonb_build_object('id', s.id, 'code', s.code, 'status',
      case when s.status in ('waiting', 'paired') and s.expires_at < now() then 'expired' else s.status end,
    'device', s.device, 'ticket_id', s.ticket_id, 'paired_by', s.paired_by_name,
    'created_at', s.created_at, 'paired_at', s.paired_at, 'last_seen_at', s.last_seen_at, 'expires_at', s.expires_at,
    'customer', (select t.customer_name from public.tickets t where t.id = s.ticket_id))
$f$;

-- ════════════════════════════════════════════════════════════════════════════
--  The probe (not signed in: the app's public key + its own token)
-- ════════════════════════════════════════════════════════════════════════════
create or replace function public.probe_hello(p_device jsonb)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare
  v_alpha text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_token text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_code text;
  v_dev jsonb := '{}'::jsonb;
  v_key text;
  v_row public.probe_sessions;
  i int := 0;
begin
  -- housekeeping, lazily: past its time → expired; a week after → gone
  update public.probe_sessions set status = 'expired', closed_at = now()
   where status in ('waiting', 'paired') and expires_at < now();
  delete from public.probe_sessions
   where status in ('closed', 'expired') and coalesce(closed_at, expires_at) < now() - interval '7 days';

  if (select count(*) from public.probe_sessions where created_at > now() - interval '10 minutes') >= 30 then
    raise exception 'NEO_GATE: Too many probes were started just now. Try again in a few minutes.';
  end if;
  if p_device is null or jsonb_typeof(p_device) <> 'object' or octet_length(p_device::text) > 8192 then
    raise exception 'NEO_GATE: The probe sent no usable PC details.';
  end if;
  -- only what the lead needs to pick the right PC, as short text
  foreach v_key in array array['pc', 'cpu', 'gpu', 'igpu', 'ram', 'storage', 'motherboard', 'os', 'app'] loop
    if jsonb_typeof(p_device -> v_key) in ('string', 'number') then
      v_dev := v_dev || jsonb_build_object(v_key, left(p_device ->> v_key, 160));
    end if;
  end loop;

  loop
    i := i + 1;
    select string_agg(substr(v_alpha, 1 + floor(random() * length(v_alpha))::int, 1), '') into v_code from generate_series(1, 6);
    exit when not exists (select 1 from public.probe_sessions where code = v_code and status in ('waiting', 'paired'));
    if i > 30 then raise exception 'NEO_GATE: No free probe code right now. Try again.'; end if;
  end loop;

  insert into public.probe_sessions (code, token_hash, device)
  values (v_code, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_dev)
  returning * into v_row;
  return jsonb_build_object('session_id', v_row.id, 'code', v_row.code, 'token', v_token, 'expires_at', v_row.expires_at);
end $f$;

-- "Still here": the session's status, and the commands queued for this PC
-- (handed out once each). A waiting probe stays listed while it polls; a
-- paired one has four hours from its last poll.
create or replace function public.probe_poll(p_token text)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare
  v public.probe_sessions := public._probe_by_token(p_token);
  v_cmds jsonb;
begin
  if v.status in ('closed', 'expired') then
    return jsonb_build_object('status', v.status, 'commands', '[]'::jsonb);
  end if;
  update public.probe_sessions
     set last_seen_at = now(),
         expires_at = greatest(expires_at, now() + case when status = 'paired' then interval '4 hours' else interval '30 minutes' end)
   where id = v.id
  returning * into v;
  with picked as (
    select c.id from public.probe_commands c
     where c.session_id = v.id and c.status = 'queued'
     order by c.id limit 20
     for update skip locked
  ), taken as (
    update public.probe_commands c set status = 'taken', taken_at = now()
      from picked where c.id = picked.id
    returning c.id, c.channel, c.args
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'channel', channel, 'args', args) order by id), '[]'::jsonb)
    into v_cmds from taken;
  return jsonb_build_object('status', v.status, 'ticket_id', v.ticket_id, 'paired_by', v.paired_by_name, 'commands', v_cmds);
end $f$;

-- Live events while a command runs (console lines, temperatures, the phase).
create or replace function public.probe_post(p_token text, p_items jsonb)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare
  v public.probe_sessions := public._probe_by_token(p_token);
  v_id bigint;
  v_cut bigint;
begin
  if v.status not in ('waiting', 'paired') then raise exception 'NEO_GATE: This probe session has ended.'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or octet_length(p_items::text) > 262144 then
    raise exception 'NEO_GATE: The probe sent too much at once.';
  end if;
  insert into public.probe_events (session_id, items) values (v.id, p_items) returning id into v_id;
  update public.probe_sessions set last_seen_at = now() where id = v.id;
  -- keep the newest 20,000 batches per session (checked every 200th)
  if v_id % 200 = 0 then
    select e.id into v_cut from public.probe_events e where e.session_id = v.id order by e.id desc offset 20000 limit 1;
    if v_cut is not null then delete from public.probe_events where session_id = v.id and id <= v_cut; end if;
  end if;
  return jsonb_build_object('ok', true);
end $f$;

-- A command's answer. Sent again after a lost reply, it is accepted and
-- changes nothing (the probe must hear "ok" to hand a finished run over).
create or replace function public.probe_done(p_token text, p_command_id bigint, p_result jsonb, p_error text default null)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare
  v public.probe_sessions := public._probe_by_token(p_token);
  c public.probe_commands;
begin
  if v.status = 'expired' then raise exception 'NEO_GATE: This probe session has ended.'; end if;
  if p_result is not null and octet_length(p_result::text) > 4194304 then
    raise exception 'NEO_GATE: The answer is too large (over 4 MB).';
  end if;
  select * into c from public.probe_commands where id = p_command_id and session_id = v.id for update;
  if not found then raise exception 'NEO_GATE: That command is not for this probe.'; end if;
  if c.status in ('done', 'failed') then return jsonb_build_object('ok', true, 'again', true); end if;
  update public.probe_commands
     set status = case when p_error is null then 'done' else 'failed' end,
         result = case when p_error is null then p_result end,
         error = left(p_error, 2000),
         done_at = now()
   where id = c.id;
  update public.probe_sessions set last_seen_at = now() where id = v.id;
  return jsonb_build_object('ok', true);
end $f$;

create or replace function public.probe_bye(p_token text)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare v public.probe_sessions := public._probe_by_token(p_token);
begin
  if v.status in ('waiting', 'paired') then
    update public.probe_sessions set status = 'closed', closed_at = now() where id = v.id;
  end if;
  return jsonb_build_object('ok', true);
end $f$;

-- ════════════════════════════════════════════════════════════════════════════
--  The QC lead's app (signed in; the Builds team)
-- ════════════════════════════════════════════════════════════════════════════
-- Probes waiting right now (seen in the last 45 seconds).
create or replace function public.probe_waiting()
returns jsonb language plpgsql stable security definer set search_path = public as $f$
begin
  if not public._probe_can_use() then raise exception 'NEO_DENIED: Only the Builds team can connect a probe.'; end if;
  return coalesce((select jsonb_agg(public._probe_json(s) order by s.created_at desc)
                     from (select * from public.probe_sessions
                            where status = 'waiting' and expires_at > now() and last_seen_at > now() - interval '45 seconds'
                            order by created_at desc limit 50) s), '[]'::jsonb);
end $f$;

create or replace function public.probe_pair(p_session_id uuid, p_ticket_id text)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare
  v_me public.profiles := public._neo_me();
  v public.probe_sessions;
  t public.tickets;
begin
  if not public._probe_can_use() then raise exception 'NEO_DENIED: Only the Builds team can connect a probe.'; end if;
  select * into v from public.probe_sessions where id = p_session_id for update;
  if not found or v.status <> 'waiting' or v.expires_at < now() then
    raise exception 'NEO_GATE: That probe is no longer waiting. Start Neo-Probe.exe again on that PC.';
  end if;
  select * into t from public.tickets where id = p_ticket_id for share;
  if not found then raise exception 'NEO_GATE: That build no longer exists.'; end if;
  if t.type <> 'build' then raise exception 'NEO_GATE: Only a build can be tested over a probe.'; end if;
  if t.handed_over_at is not null then raise exception 'NEO_GATE: This build was handed over to the customer.'; end if;
  if t.status = 'completed' then raise exception 'NEO_GATE: This build is finished. Ask to test it again first.'; end if;
  if exists (select 1 from public.probe_sessions s where s.ticket_id = p_ticket_id and s.status = 'paired' and s.expires_at > now()) then
    raise exception 'NEO_GATE: Another probe is connected to this build. Disconnect it first.';
  end if;
  update public.probe_sessions
     set status = 'paired', ticket_id = p_ticket_id, paired_by_email = lower(v_me.email), paired_by_name = v_me.full_name,
         paired_at = now(), expires_at = now() + interval '4 hours'
   where id = v.id
  returning * into v;
  return public._probe_json(v);
end $f$;

-- Probes I connected that are still open (to reconnect after a reload).
create or replace function public.probe_mine()
returns jsonb language plpgsql stable security definer set search_path = public as $f$
declare v_me public.profiles := public._neo_me();
begin
  if not public._probe_can_use() then raise exception 'NEO_DENIED: Only the Builds team can connect a probe.'; end if;
  return coalesce((select jsonb_agg(public._probe_json(s) order by s.paired_at desc)
                     from public.probe_sessions s
                    where s.status = 'paired' and s.expires_at > now() and lower(s.paired_by_email) = lower(v_me.email)), '[]'::jsonb);
end $f$;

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

-- New events since p_after_event_id (500 at most), and the state of the
-- given commands (with their answers once done).
create or replace function public.probe_feed(p_session_id uuid, p_after_event_id bigint default 0, p_command_ids bigint[] default '{}')
returns jsonb language plpgsql stable security definer set search_path = public as $f$
declare v public.probe_sessions;
begin
  if not public._probe_can_use() then raise exception 'NEO_DENIED: Only the Builds team can use a probe.'; end if;
  select * into v from public.probe_sessions where id = p_session_id;
  if not found then raise exception 'NEO_GATE: That probe session no longer exists.'; end if;
  if not public._probe_mine_or_lead(v) then
    raise exception 'NEO_DENIED: Only the person who connected this probe, or a Builds lead, can use it.';
  end if;
  return public._probe_json(v) || jsonb_build_object(
    -- the newest event's number: a console that reconnects goes on from here
    -- instead of replaying a long run's whole history
    'last_event_id', coalesce((select max(e.id) from public.probe_events e where e.session_id = v.id), 0),
    'events', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'at', e.at, 'items', e.items) order by e.id)
                          from (select * from public.probe_events
                                 where session_id = v.id and id > coalesce(p_after_event_id, 0)
                                 order by id limit 500) e), '[]'::jsonb),
    'commands', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'channel', c.channel, 'status', c.status,
                                    'result', c.result, 'error', c.error, 'done_at', c.done_at) order by c.id)
                            from public.probe_commands c
                           where c.session_id = v.id and c.id = any (coalesce(p_command_ids, '{}'))), '[]'::jsonb));
end $f$;

create or replace function public.probe_close(p_session_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare v public.probe_sessions;
begin
  if not public._probe_can_use() then raise exception 'NEO_DENIED: Only the Builds team can use a probe.'; end if;
  select * into v from public.probe_sessions where id = p_session_id for update;
  if not found then raise exception 'NEO_GATE: That probe session no longer exists.'; end if;
  if not public._probe_mine_or_lead(v) then
    raise exception 'NEO_DENIED: Only the person who connected this probe, or a Builds lead, can disconnect it.';
  end if;
  if v.status in ('waiting', 'paired') then
    update public.probe_sessions set status = 'closed', closed_at = now() where id = v.id;
    update public.probe_commands set status = 'failed', error = 'Disconnected before the probe picked it up.', done_at = now()
     where session_id = v.id and status = 'queued';
  end if;
  return jsonb_build_object('ok', true);
end $f$;

-- ── who may call what ───────────────────────────────────────────────────────
revoke all on function public._probe_channels() from public, anon, authenticated;
revoke all on function public._probe_by_token(text) from public, anon, authenticated;
revoke all on function public._probe_can_use() from public, anon, authenticated;
revoke all on function public._probe_mine_or_lead(public.probe_sessions) from public, anon, authenticated;
revoke all on function public._probe_json(public.probe_sessions) from public, anon, authenticated;
revoke all on function public.probe_hello(jsonb) from public, anon, authenticated;
revoke all on function public.probe_poll(text) from public, anon, authenticated;
revoke all on function public.probe_post(text, jsonb) from public, anon, authenticated;
revoke all on function public.probe_done(text, bigint, jsonb, text) from public, anon, authenticated;
revoke all on function public.probe_bye(text) from public, anon, authenticated;
revoke all on function public.probe_waiting() from public, anon, authenticated;
revoke all on function public.probe_pair(uuid, text) from public, anon, authenticated;
revoke all on function public.probe_mine() from public, anon, authenticated;
revoke all on function public.probe_send(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.probe_feed(uuid, bigint, bigint[]) from public, anon, authenticated;
revoke all on function public.probe_close(uuid) from public, anon, authenticated;
-- the probe: not signed in, its token is its key
grant execute on function public.probe_hello(jsonb) to anon;
grant execute on function public.probe_poll(text) to anon;
grant execute on function public.probe_post(text, jsonb) to anon;
grant execute on function public.probe_done(text, bigint, jsonb, text) to anon;
grant execute on function public.probe_bye(text) to anon;
-- the lead's app
grant execute on function public.probe_waiting() to authenticated;
grant execute on function public.probe_pair(uuid, text) to authenticated;
grant execute on function public.probe_mine() to authenticated;
grant execute on function public.probe_send(uuid, text, jsonb) to authenticated;
grant execute on function public.probe_feed(uuid, bigint, bigint[]) to authenticated;
grant execute on function public.probe_close(uuid) to authenticated;

do $verify$
begin
  if has_table_privilege('anon', 'public.probe_sessions', 'select') or has_table_privilege('authenticated', 'public.probe_sessions', 'select')
     or has_table_privilege('anon', 'public.probe_commands', 'select') or has_table_privilege('authenticated', 'public.probe_events', 'select')
     or has_table_privilege('anon', 'public.probe_events', 'insert') then
    raise exception 'v2.28 check: a probe table is open to the API';
  end if;
  if not has_function_privilege('anon', 'public.probe_hello(jsonb)', 'execute')
     or has_function_privilege('anon', 'public.probe_pair(uuid,text)', 'execute')
     or has_function_privilege('anon', 'public.probe_waiting()', 'execute')
     or has_function_privilege('authenticated', 'public._probe_by_token(text)', 'execute')
     or has_function_privilege('anon', 'public._probe_by_token(text)', 'execute')
     or not has_function_privilege('authenticated', 'public.probe_send(uuid,text,jsonb)', 'execute') then
    raise exception 'v2.28 check: function grants are wrong';
  end if;
end
$verify$;
