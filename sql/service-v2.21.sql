-- =============================================================================
-- service-v2.21.sql — notes on a build that the customer can read (Neo Service 1.23)
-- -----------------------------------------------------------------------------
-- Owner, 7 Dec 2026: "make an option with a check box to make the notes
-- internal or viewable to the customer too both for the service, qc and rma".
-- Service and RMA notes already carry customer_visible (service_events /
-- rma_events). Build notes (v2.20, build_notes) did not: this adds it.
--
--   1. build_notes.customer_visible (default false: every note so far stays
--      internal).
--   2. build_note_add(p_ticket_id, p_body, p_visible): the 1.23 app's call. The
--      v2.20 two-argument build_note_add is left as it is, so Neo Service 1.22
--      keeps adding (internal) notes. No default on p_visible, so a call with
--      two arguments is never ambiguous.
--   3. build_notes_for also returns customer_visible, for the app's tags.
--   4. get_build_public (the customer's "Track your build" page) also returns
--      'notes': the build's customer-visible notes, newest first, at most 20,
--      words and time only — only in the full view (the last 4 phone digits
--      matched). Unchanged otherwise: the body below is the live function
--      (checked by fingerprint on 7 Dec 2026) with the notes added.
--
-- Apply after service-v2.20.sql and tracker-build-public.sql. Idempotent.
-- Rollback: sql/service-v2.21-rollback.sql   Tests: sql/service-v2.21.tests.sql
-- =============================================================================

begin;

alter table public.build_notes add column if not exists customer_visible boolean not null default false;
comment on column public.build_notes.customer_visible is
  'v2.21: the customer reads this note on the build tracking page (get_build_public). Default: internal.';

create or replace function public.build_notes_for(p_ticket_id text)
returns jsonb language plpgsql stable security definer
set search_path = public
as $$
declare v_me public.profiles := public._neo_me();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', n.id, 'body', n.body, 'author_email', n.author_email, 'author_name', n.author_name, 'at', n.created_at,
             'customer_visible', n.customer_visible,
             'mine', lower(n.author_email) = lower(v_me.email),
             'can_delete', (lower(n.author_email) = lower(v_me.email) and n.created_at > now() - interval '15 minutes')
                           or coalesce(v_me.tier, 0) >= 5)
           order by n.created_at, n.id)
      from public.build_notes n where n.ticket_id = p_ticket_id), '[]'::jsonb);
end $$;
revoke all on function public.build_notes_for(text) from public, anon;
grant execute on function public.build_notes_for(text) to authenticated;

create or replace function public.build_note_add(p_ticket_id text, p_body text, p_visible boolean)
returns jsonb language plpgsql security definer
set search_path = public
as $$
declare
  v_me public.profiles := public._neo_me();
  v_body text := btrim(coalesce(p_body, ''));
  v_row public.build_notes;
begin
  if v_body = '' then raise exception 'NEO_GATE: Write the note first.'; end if;
  if length(v_body) > 2000 then raise exception 'NEO_GATE: Keep a note under 2000 characters.'; end if;
  if not exists (select 1 from public.tickets where id = p_ticket_id) then
    raise exception 'NEO_STALE: That build is not in the cloud yet. Save it first, then add the note.';
  end if;
  insert into public.build_notes (ticket_id, body, author_email, author_name, customer_visible)
  values (p_ticket_id, v_body, lower(v_me.email), v_me.full_name, coalesce(p_visible, false))
  returning * into v_row;
  return jsonb_build_object('id', v_row.id, 'body', v_row.body, 'author_email', v_row.author_email,
    'author_name', v_row.author_name, 'at', v_row.created_at, 'customer_visible', v_row.customer_visible,
    'mine', true, 'can_delete', true);
end $$;
revoke all on function public.build_note_add(text, text, boolean) from public, anon;
grant execute on function public.build_note_add(text, text, boolean) to authenticated;

create or replace function public.get_build_public(code text, phone4 text)
returns jsonb
language plpgsql volatile security definer
set search_path = public
as $$
declare
  v_code  text := lower(btrim(coalesce($1, '')));
  v_p4    text := btrim(coalesce($2, ''));
  v_key   text;
  v_t     public.tickets;
  v_n     int;
  v_full  boolean;
  v_d     jsonb;
  v_log   jsonb;
  v_steps jsonb;
  v_qc    jsonb := null;
  v_cp    jsonb;
  v_p95   jsonb;
  v_ports jsonb;
  v_temps jsonb;
  v_len   int;
  v_every int;
  v_notes jsonb := null;   -- v2.21: notes the shop marked for the customer
begin
  if v_code !~ '^[0-9a-z]{6}$' or v_p4 !~ '^[0-9]{4}$' then return null; end if;
  v_key := 'build:' || v_code;

  if (select count(*) from public.tracker_lookup_failures f
       where f.code_key = v_key and f.at > now() - interval '15 minutes') >= 8 then
    return jsonb_build_object('locked', true);
  end if;

  -- A ticket with a phone on file whose last 4 digits match.
  select t.* into v_t
    from public.tickets t
   where right(lower(t.id), 6) = v_code
     and length(regexp_replace(coalesce(t.customer_phone, ''), '[^0-9]', '', 'g')) >= 4
     and right(regexp_replace(t.customer_phone, '[^0-9]', '', 'g'), 4) = v_p4
   order by t.created_at desc
   limit 1;
  get diagnostics v_n = row_count;

  if v_n = 1 then
    v_full := true;
  else
    -- An older ticket with no phone on file: the limited view.
    select t.* into v_t
      from public.tickets t
     where right(lower(t.id), 6) = v_code
       and length(regexp_replace(coalesce(t.customer_phone, ''), '[^0-9]', '', 'g')) < 4
     order by t.created_at desc
     limit 1;
    get diagnostics v_n = row_count;
    if v_n = 1 then
      v_full := false;
    else
      insert into public.tracker_lookup_failures (code_key) values (v_key);
      delete from public.tracker_lookup_failures where at < now() - interval '1 day';
      return null;
    end if;
  end if;

  v_d := case when jsonb_typeof(v_t.diagnostics) = 'object' then v_t.diagnostics else '{}'::jsonb end;
  v_log := case when jsonb_typeof(v_d -> 'eventLog') = 'array' then v_d -> 'eventLog' else '[]'::jsonb end;

  -- Progress moments from the event log: times and step keys only, never the
  -- free text or who did it.
  select coalesce(jsonb_agg(s order by s ->> 'at' desc), '[]'::jsonb) into v_steps
    from (
      select jsonb_build_object('at', e ->> 'timestamp', 'step', 'created') as s
        from jsonb_array_elements(v_log) e
       where jsonb_typeof(e) = 'object' and e ->> 'event' like 'Ticket created for %'
      union all
      select jsonb_build_object('at', e ->> 'timestamp', 'step', 'parts_in')
        from jsonb_array_elements(v_log) e
       where jsonb_typeof(e) = 'object' and e ->> 'event' like 'Parts constraint resolved%'
      union all
      select jsonb_build_object('at', e ->> 'timestamp',
               'step', public._build_status_from_label(substring(e ->> 'event' from '→ "([^"]+)"')))
        from jsonb_array_elements(v_log) e
       where jsonb_typeof(e) = 'object' and e ->> 'event' like 'Status changed:%'
         and public._build_status_from_label(substring(e ->> 'event' from '→ "([^"]+)"')) is not null
    ) x
   where s ->> 'at' ~ '^\d{4}-\d{2}-\d{2}T';

  if v_full then
    v_cp := case when jsonb_typeof(v_d -> 'componentPassport') = 'object' then v_d -> 'componentPassport' else '{}'::jsonb end;
    v_p95 := case when jsonb_typeof(v_d -> 'prime95') = 'object' then v_d -> 'prime95' else '{}'::jsonb end;
    v_ports := case when jsonb_typeof(v_d -> 'portScan') = 'object' then v_d -> 'portScan' else '{}'::jsonb end;

    -- The CPU temperature during the run, thinned to about 60 points.
    v_len := case when jsonb_typeof(v_d -> 'cpuTempLog') = 'array' then jsonb_array_length(v_d -> 'cpuTempLog') else 0 end;
    if v_len > 1 then
      v_every := greatest(1, ceil(v_len / 60.0)::int);
      select jsonb_agg(round(n, 1) order by i) into v_temps
        from (
          select i, coalesce(public._tracker_num(e), public._tracker_num(e -> 'temp'),
                             public._tracker_num(e -> 'value'), public._tracker_num(e -> 'c')) as n
            from jsonb_array_elements(v_d -> 'cpuTempLog') with ordinality as a(e, i)
           where (i - 1) % v_every = 0
        ) z
       where n is not null and n between 0 and 130;
    end if;

    v_qc := jsonb_strip_nulls(jsonb_build_object(
      'cpu_temp_max', public._tracker_num(v_d -> 'cpuTempMax'),
      'cpu_temp_avg', public._tracker_num(v_d -> 'cpuTempAvg'),
      'gpu_temp_max', public._tracker_num(v_d -> 'gpuTempMax'),
      'cinebench',    public._tracker_num(v_d -> 'cinebench'),
      'ram_stress',   case when v_d ->> 'ramStress' in ('passed', 'true') then 'passed'
                           when v_d ->> 'ramStress' in ('failed', 'false') then 'failed' end,
      'cpu', case when jsonb_typeof(v_cp -> 'cpu') = 'object' then jsonb_strip_nulls(jsonb_build_object(
               'model', left(v_cp -> 'cpu' ->> 'model', 80),
               'cores', public._tracker_num(v_cp -> 'cpu' -> 'cores'),
               'threads', public._tracker_num(v_cp -> 'cpu' -> 'threads'),
               'temp_max', public._tracker_num(v_cp -> 'cpu' -> 'tempMaxDuringTest'),
               'throttled', case when jsonb_typeof(v_cp -> 'cpu' -> 'throttled') = 'boolean' then (v_cp -> 'cpu' -> 'throttled') end)) end,
      'gpu', case when jsonb_typeof(v_cp -> 'gpu') = 'object' then jsonb_strip_nulls(jsonb_build_object(
               'model', left(v_cp -> 'gpu' ->> 'model', 80),
               'vram', left(v_cp -> 'gpu' ->> 'vram', 20),
               'temp_max', public._tracker_num(v_cp -> 'gpu' -> 'tempMaxDuringTest'),
               'throttled', case when jsonb_typeof(v_cp -> 'gpu' -> 'throttled') = 'boolean' then (v_cp -> 'gpu' -> 'throttled') end)) end,
      'ram', case when jsonb_typeof(v_cp -> 'ram') = 'object' then jsonb_strip_nulls(jsonb_build_object(
               'total_gb', public._tracker_num(v_cp -> 'ram' -> 'totalGB'),
               'gen', left(v_cp -> 'ram' ->> 'ddrGen', 10),
               'errors', public._tracker_num(v_cp -> 'ram' -> 'errorsDuringPrime95'))) end,
      'storage', case when jsonb_typeof(v_cp -> 'storage') = 'object' then jsonb_strip_nulls(jsonb_build_object(
               'model', left(v_cp -> 'storage' ->> 'model', 80),
               'size_gb', public._tracker_num(v_cp -> 'storage' -> 'sizeGB'),
               'life_remaining', public._tracker_num(v_cp -> 'storage' -> 'lifeRemaining'))) end,
      'prime95', case when v_p95 ->> 'overallResult' in ('pass', 'fail', 'aborted') then jsonb_strip_nulls(jsonb_build_object(
               'result', v_p95 ->> 'overallResult',
               'minutes', round(public._tracker_num(v_p95 -> 'durationActualSec') / 60),
               'errors', (select sum(coalesce(public._tracker_num(w -> 'errors'), 0))
                            from jsonb_array_elements(case when jsonb_typeof(v_p95 -> 'workers') = 'array'
                                                           then v_p95 -> 'workers' else '[]'::jsonb end) w))) end,
      'ports', case when v_ports <> '{}'::jsonb then jsonb_strip_nulls(jsonb_build_object(
               'usb_controllers', case when jsonb_typeof(v_ports -> 'usbControllers') = 'array' then jsonb_array_length(v_ports -> 'usbControllers') end,
               'video_outputs', case when jsonb_typeof(v_ports -> 'videoOutputs') = 'array' then jsonb_array_length(v_ports -> 'videoOutputs') end,
               'audio_endpoints', case when jsonb_typeof(v_ports -> 'audioEndpoints') = 'array' then jsonb_array_length(v_ports -> 'audioEndpoints') end)) end,
      'cpu_temps', v_temps));
    if v_qc = '{}'::jsonb then v_qc := null; end if;

    -- v2.21: the build's notes marked "the customer can see this", newest
    -- first, at most 20. Only the words and the time: never who wrote it.
    select jsonb_agg(jsonb_build_object('at', x.created_at, 'body', left(x.body, 600)) order by x.created_at desc, x.id desc)
      into v_notes
      from (select n.id, n.created_at, n.body from public.build_notes n
             where n.ticket_id = v_t.id and n.customer_visible
             order by n.created_at desc, n.id desc limit 20) x;
  end if;

  return jsonb_strip_nulls(jsonb_build_object(
    'code',          upper(right(v_t.id, 6)),
    'full',          v_full,
    'status',        v_t.status,
    'type',          v_t.type,
    'first_name',    case when v_full then nullif(split_part(btrim(coalesce(v_t.customer_name, '')), ' ', 1), '') end,
    'technician',    case when v_full then nullif(split_part(btrim(coalesce(v_t.technician, '')), ' ', 1), '') end,
    'created_at',    v_t.created_at,
    'deadline',      v_t.deadline,
    'completed_at',  v_t.completed_at,
    'parts_waiting', case when v_t.status = 'awaiting' then coalesce(v_t.missing_components_toggle, false) end,
    'steps',         v_steps,
    'notes',         v_notes,
    'qc',            v_qc));
end $$;

revoke all on function public.get_build_public(text, text) from public;
grant execute on function public.get_build_public(text, text) to anon, authenticated;

commit;
