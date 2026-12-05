-- ════════════════════════════════════════════════════════════════════════════
--  Server v2.20 — notes on a build ticket, crash reports from the app, and
--  the app's activity log (owner, 4 Dec 2026)
--
--  1. build_notes: "add an option to add notes" on the build ticket. Anyone
--     signed in as active staff reads and adds them (build tickets are open to
--     every signed-in staff member already). The writer can take a note back
--     within 15 minutes; the owner can remove any. Read and written only
--     through the functions below.
--
--  2. app_crash_reports: "if not it should log it so that we can find the
--     issues". Neo Service 1.21 writes down every crash on the PC (what the app
--     was doing, the memory left, Windows' events around it) and sends the
--     record here once someone signs in. The owner and leads (tier 4+) read
--     them with app_crash_reports_list().
--
--  3. app_activity: "make it sure that i get the complete logs of what is
--     happening and which pc the neo service software is being installed in,
--     logged in time, and what they are doing so that i can prevent errors
--     and mistakes in the qc report". Neo Service 1.22 writes down, on each PC,
--     who signs in and out, which screens and builds they open, what they
--     save, the build timer, every bench and Neo Forge test, port tests and
--     reports printed — with the PC's name, its Windows user and the app
--     version — and sends them here in batches. Only the owner (tier 5) reads
--     them: app_activity_list() and app_activity_pcs().
--
--  Needs nothing new. Undo: sql/service-v2.20-rollback.sql
-- ════════════════════════════════════════════════════════════════════════════
begin;

create table public.build_notes (
  id bigint generated always as identity primary key,
  ticket_id text not null references public.tickets (id) on delete cascade,
  body text not null check (length(btrim(body)) between 1 and 2000),
  author_email text not null,
  author_name text,
  created_at timestamptz not null default now()
);
create index build_notes_ticket_at on public.build_notes (ticket_id, created_at);
comment on table public.build_notes is 'v2.20: notes on a build ticket. Read and written only through build_notes_for / build_note_add / build_note_delete.';
alter table public.build_notes enable row level security;
revoke all on public.build_notes from public, anon, authenticated;

create or replace function public.build_notes_for(p_ticket_id text)
returns jsonb language plpgsql stable security definer
set search_path = public
as $$
declare v_me public.profiles := public._neo_me();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', n.id, 'body', n.body, 'author_email', n.author_email, 'author_name', n.author_name, 'at', n.created_at,
             'mine', lower(n.author_email) = lower(v_me.email),
             'can_delete', (lower(n.author_email) = lower(v_me.email) and n.created_at > now() - interval '15 minutes')
                           or coalesce(v_me.tier, 0) >= 5)
           order by n.created_at, n.id)
      from public.build_notes n where n.ticket_id = p_ticket_id), '[]'::jsonb);
end $$;
revoke all on function public.build_notes_for(text) from public, anon;
grant execute on function public.build_notes_for(text) to authenticated;

create or replace function public.build_note_add(p_ticket_id text, p_body text)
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
  insert into public.build_notes (ticket_id, body, author_email, author_name)
  values (p_ticket_id, v_body, lower(v_me.email), v_me.full_name)
  returning * into v_row;
  return jsonb_build_object('id', v_row.id, 'body', v_row.body, 'author_email', v_row.author_email,
    'author_name', v_row.author_name, 'at', v_row.created_at, 'mine', true, 'can_delete', true);
end $$;
revoke all on function public.build_note_add(text, text) from public, anon;
grant execute on function public.build_note_add(text, text) to authenticated;

create or replace function public.build_note_delete(p_id bigint)
returns jsonb language plpgsql security definer
set search_path = public
as $$
declare
  v_me public.profiles := public._neo_me();
  v_row public.build_notes;
begin
  select * into v_row from public.build_notes where id = p_id for update;
  if not found then raise exception 'NEO_STALE: That note is already gone.'; end if;
  if not ((lower(v_row.author_email) = lower(v_me.email) and v_row.created_at > now() - interval '15 minutes')
          or coalesce(v_me.tier, 0) >= 5) then
    raise exception 'NEO_DENIED: A note can be taken back by its writer within 15 minutes.';
  end if;
  delete from public.build_notes where id = p_id;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.build_note_delete(bigint) from public, anon;
grant execute on function public.build_note_delete(bigint) to authenticated;

create table public.app_crash_reports (
  id bigint generated always as identity primary key,
  report_id text not null unique,
  at timestamptz not null,
  kind text not null,
  reason text,
  version text,
  pc text,
  activity text,
  profile_id uuid references public.profiles (id) on delete set null,
  reported_by text,
  report jsonb not null,
  received_at timestamptz not null default now()
);
create index app_crash_reports_at on public.app_crash_reports (at desc);
comment on table public.app_crash_reports is 'v2.20: why Neo Service stopped on a PC (crash-watch.js), sent by the app after the next sign-in. Read through app_crash_reports_list().';
alter table public.app_crash_reports enable row level security;
revoke all on public.app_crash_reports from public, anon, authenticated;

create or replace function public.app_crash_report(p_report jsonb)
returns jsonb language plpgsql security definer
set search_path = public
as $$
declare
  v_me public.profiles := public._neo_me();
  v_id text := left(nullif(btrim(coalesce(p_report ->> 'id', '')), ''), 80);
  v_at timestamptz;
begin
  if p_report is null or jsonb_typeof(p_report) <> 'object' or v_id is null then
    raise exception 'NEO_GATE: Not a crash report.';
  end if;
  if pg_column_size(p_report) > 65536 then raise exception 'NEO_GATE: That crash report is too large.'; end if;
  begin v_at := (p_report ->> 'at')::timestamptz; exception when others then v_at := now(); end;
  insert into public.app_crash_reports (report_id, at, kind, reason, version, pc, activity, profile_id, reported_by, report)
  values (v_id, coalesce(v_at, now()), left(coalesce(p_report ->> 'kind', 'unknown'), 60), left(p_report ->> 'reason', 120),
          left(p_report ->> 'version', 30), left(p_report ->> 'pc', 120), left(p_report ->> 'activity', 400),
          v_me.id, v_me.email, p_report)
  on conflict (report_id) do nothing;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.app_crash_report(jsonb) from public, anon;
grant execute on function public.app_crash_report(jsonb) to authenticated;

create or replace function public.app_crash_reports_list(p_limit integer default 100)
returns jsonb language plpgsql stable security definer
set search_path = public
as $$
declare v_me public.profiles := public._neo_me();
begin
  if coalesce(v_me.tier, 0) < 4 then raise exception 'NEO_DENIED: Only the owner and leads read crash reports.'; end if;
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.at desc) from (
    select r.id, r.at, r.kind, r.reason, r.version, r.pc, r.activity, r.reported_by, r.received_at,
           r.report -> 'detail' as detail, r.report -> 'memory' as memory, r.report -> 'windowsEvents' as windows_events
      from public.app_crash_reports r order by r.at desc limit greatest(1, least(coalesce(p_limit, 100), 500))) x), '[]'::jsonb);
end $$;
revoke all on function public.app_crash_reports_list(integer) from public, anon;
grant execute on function public.app_crash_reports_list(integer) to authenticated;

-- ── 3. the activity log ─────────────────────────────────────────────────────
create table public.app_activity (
  id bigint generated always as identity primary key,
  event_id text not null unique,          -- made on the PC: a batch sent twice is kept once
  at timestamptz not null,                -- when it happened on the PC
  device_id text not null,                -- this copy of Neo Service (a random id made at its first start)
  pc text,                                -- the Windows computer name
  windows_user text,
  version text,
  who_email text,                         -- who was signed in on the PC when it happened (as the PC says)
  who_name text,
  profile_id uuid references public.profiles (id) on delete set null,   -- the account that sent it
  sent_by text,
  kind text not null,
  ticket_id text,
  summary text,
  detail jsonb,
  received_at timestamptz not null default now()
);
create index app_activity_at on public.app_activity (at desc);
create index app_activity_device_at on public.app_activity (device_id, at desc);
create index app_activity_who_at on public.app_activity (who_email, at desc);
create index app_activity_ticket_at on public.app_activity (ticket_id, at desc) where ticket_id is not null;
comment on table public.app_activity is 'v2.20: what happened in Neo Service on each PC (sign-ins, screens, builds opened and saved, tests, reports). Written by app_activity_add(), read by the owner through app_activity_list() / app_activity_pcs().';
alter table public.app_activity enable row level security;
revoke all on public.app_activity from public, anon, authenticated;

create or replace function public._neo_ts_or_null(p text)
returns timestamptz language plpgsql stable
set search_path = public
as $$
begin
  return p::timestamptz;
exception when others then
  return null;
end $$;
revoke all on function public._neo_ts_or_null(text) from public, anon, authenticated;

create or replace function public.app_activity_add(p_events jsonb)
returns jsonb language plpgsql security definer
set search_path = public
as $$
declare
  v_me public.profiles := public._neo_me();
  v_n integer;
begin
  if p_events is null or jsonb_typeof(p_events) <> 'array' then raise exception 'NEO_GATE: Not a list of events.'; end if;
  if jsonb_array_length(p_events) > 200 then raise exception 'NEO_GATE: At most 200 events at a time.'; end if;
  if pg_column_size(p_events) > 1048576 then raise exception 'NEO_GATE: That batch is too large.'; end if;
  insert into public.app_activity (event_id, at, device_id, pc, windows_user, version, who_email, who_name,
                                   profile_id, sent_by, kind, ticket_id, summary, detail)
  select left(btrim(e ->> 'id'), 80),
         -- a PC clock far off is not trusted: the server's time instead
         case when public._neo_ts_or_null(e ->> 'at') between now() - interval '400 days' and now() + interval '1 day'
              then public._neo_ts_or_null(e ->> 'at') else now() end,
         left(btrim(e ->> 'device_id'), 80), left(e ->> 'pc', 120), left(e ->> 'windows_user', 120), left(e ->> 'version', 30),
         lower(nullif(btrim(coalesce(e ->> 'who_email', '')), '')), left(e ->> 'who_name', 120),
         v_me.id, lower(v_me.email),
         left(coalesce(nullif(btrim(e ->> 'kind'), ''), 'event'), 40), left(nullif(e ->> 'ticket_id', ''), 80), left(e ->> 'summary', 400),
         case when jsonb_typeof(e -> 'detail') = 'object' and pg_column_size(e -> 'detail') <= 8192 then e -> 'detail' end
    from jsonb_array_elements(p_events) e
   where jsonb_typeof(e) = 'object'
     and nullif(btrim(coalesce(e ->> 'id', '')), '') is not null
     and nullif(btrim(coalesce(e ->> 'device_id', '')), '') is not null
  on conflict (event_id) do nothing;
  get diagnostics v_n = row_count;
  return jsonb_build_object('ok', true, 'saved', v_n);
end $$;
revoke all on function public.app_activity_add(jsonb) from public, anon;
grant execute on function public.app_activity_add(jsonb) to authenticated;

-- p_filter: { pc | device_id | who | ticket_id | kind | q | since | until | limit }
create or replace function public.app_activity_list(p_filter jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer
set search_path = public
as $$
declare
  v_me public.profiles := public._neo_me();
  f jsonb := coalesce(p_filter, '{}'::jsonb);
  v_limit integer := greatest(1, least(coalesce((f ->> 'limit')::integer, 300), 2000));
begin
  if coalesce(v_me.tier, 0) < 5 then raise exception 'NEO_DENIED: Only the owner reads the activity log.'; end if;
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.at desc, x.id desc) from (
    select a.id, a.at, a.device_id, a.pc, a.windows_user, a.version, a.who_email, a.who_name, a.sent_by,
           a.kind, a.ticket_id, a.summary, a.detail
      from public.app_activity a
     where (f ->> 'device_id' is null or a.device_id = f ->> 'device_id')
       and (f ->> 'pc' is null or a.pc ilike f ->> 'pc')
       and (f ->> 'who' is null or a.who_email ilike '%' || (f ->> 'who') || '%' or a.who_name ilike '%' || (f ->> 'who') || '%')
       and (f ->> 'ticket_id' is null or a.ticket_id = f ->> 'ticket_id' or a.ticket_id ilike '%' || (f ->> 'ticket_id'))
       and (f ->> 'kind' is null or a.kind = f ->> 'kind')
       and (f ->> 'q' is null or a.summary ilike '%' || (f ->> 'q') || '%')
       and (public._neo_ts_or_null(f ->> 'since') is null or a.at >= public._neo_ts_or_null(f ->> 'since'))
       and (public._neo_ts_or_null(f ->> 'until') is null or a.at < public._neo_ts_or_null(f ->> 'until'))
     order by a.at desc, a.id desc
     limit v_limit) x), '[]'::jsonb);
end $$;
revoke all on function public.app_activity_list(jsonb) from public, anon;
grant execute on function public.app_activity_list(jsonb) to authenticated;

-- Every PC Neo Service has run on: its name, Windows user, version, when it
-- was first and last seen, and who used it last.
create or replace function public.app_activity_pcs()
returns jsonb language plpgsql stable security definer
set search_path = public
as $$
declare v_me public.profiles := public._neo_me();
begin
  if coalesce(v_me.tier, 0) < 5 then raise exception 'NEO_DENIED: Only the owner reads the activity log.'; end if;
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.last_seen desc) from (
    select a.device_id,
           (array_agg(a.pc order by a.at desc) filter (where a.pc is not null))[1] as pc,
           (array_agg(a.windows_user order by a.at desc) filter (where a.windows_user is not null))[1] as windows_user,
           (array_agg(a.version order by a.at desc) filter (where a.version is not null))[1] as version,
           (array_agg(coalesce(a.who_name, a.who_email) order by a.at desc) filter (where a.who_email is not null))[1] as last_person,
           (array_agg(a.summary order by a.at desc))[1] as last_action,
           min(a.at) as first_seen, max(a.at) as last_seen, count(*) as events,
           count(*) filter (where a.kind = 'sign-in') as sign_ins
      from public.app_activity a group by a.device_id) x), '[]'::jsonb);
end $$;
revoke all on function public.app_activity_pcs() from public, anon;
grant execute on function public.app_activity_pcs() to authenticated;

commit;
