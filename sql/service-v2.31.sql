-- ════════════════════════════════════════════════════════════════════════════
--  Neo Service server v2.31 — tickets raised by customers on the website.
--  (v2.26 stays reserved for the approved, not-yet-written "who may do what"
--  rules.)
--
--  Owner, 26 Dec 2026: "anyone visiting the site can raise a ticket and the
--  ticket can be viewed and opened in the service module and also … the
--  customer can also raise an rma ticket and it lands on the rma module".
--
--    the visitor (not signed in)        staff (signed in)
--    web_request     → a ticket + code  web_request_settle → confirmed with the
--    web_photo_done  → photo attached                        customer, or closed
--                                                            as not a real request
--
--  A request becomes an ordinary ticket through _svc_create / _rma_create, so
--  everything after it works as for a ticket the desk made. The visitor sends
--  only what the form asks; stage, priority, technician, prices and "in hand"
--  are never read from it, and the answer holds nothing but the new code.
--  Limits: per phone number, per connection (kept as a salted hash) and
--  overall. Photos: the server hands out single-use file names that live for
--  30 minutes; a visitor can add files under those names only, never read.
--  To stop online requests at once:
--    update public.web_request_settings set open = false;
--  Rollback: sql/service-v2.31-rollback.sql. Tests: sql/service-v2.31.tests.sql.
-- ════════════════════════════════════════════════════════════════════════════

-- ── on the tickets: raised on the website, and has anyone spoken to them ────
alter table public.service_jobs add column if not exists web_state text;
alter table public.service_jobs add column if not exists web_by text;
alter table public.service_jobs add column if not exists web_at timestamptz;
alter table public.rma_cases add column if not exists web_state text;
alter table public.rma_cases add column if not exists web_by text;
alter table public.rma_cases add column if not exists web_at timestamptz;
alter table public.service_jobs drop constraint if exists service_jobs_web_state;
alter table public.service_jobs add constraint service_jobs_web_state check (web_state in ('new', 'confirmed', 'not_real'));
alter table public.rma_cases drop constraint if exists rma_cases_web_state;
alter table public.rma_cases add constraint rma_cases_web_state check (web_state in ('new', 'confirmed', 'not_real'));

-- ── closed tables: functions only ───────────────────────────────────────────
create table if not exists public.web_request_settings (
  id   boolean primary key default true check (id),
  open boolean not null default true,
  salt text not null default gen_random_uuid()::text || gen_random_uuid()::text
);
insert into public.web_request_settings (id) values (true) on conflict do nothing;

create table if not exists public.web_requests (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  kind        text not null check (kind in ('service', 'warranty')),
  request_id  uuid not null unique,
  public_code text not null,
  job_id      text references public.service_jobs(id) on delete set null,
  rma_case_id text references public.rma_cases(id) on delete set null,
  phone_norm  text not null,
  net_hash    text
);
create index if not exists web_requests_at on public.web_requests (at desc);
create index if not exists web_requests_phone on public.web_requests (phone_norm, at desc);
create index if not exists web_requests_net on public.web_requests (net_hash, at desc);
create index if not exists web_requests_job on public.web_requests (job_id);
create index if not exists web_requests_case on public.web_requests (rma_case_id);

create table if not exists public.web_request_photos (
  path       text primary key,
  request_id bigint not null references public.web_requests(id) on delete cascade,
  role       text not null check (role in ('other', 'serial_label', 'invoice')),
  expires_at timestamptz not null default now() + interval '30 minutes',
  used_at    timestamptz
);
create index if not exists web_request_photos_request on public.web_request_photos (request_id);

alter table public.web_request_settings enable row level security;
alter table public.web_requests enable row level security;
alter table public.web_request_photos enable row level security;
revoke all on public.web_request_settings, public.web_requests, public.web_request_photos from public, anon, authenticated;

-- ── helpers (not callable through the API) ──────────────────────────────────
-- The visitor's connection as a salted hash; null when it is not known. A
-- phone's IPv6 address changes within its /64, so that part is what counts.
create or replace function public._web_net()
returns text language plpgsql stable security definer set search_path = public as $f$
declare h jsonb; v_ip text; v_net text;
begin
  begin
    h := nullif(current_setting('request.headers', true), '')::jsonb;
    v_ip := coalesce(nullif(btrim(h ->> 'cf-connecting-ip'), ''), nullif(btrim(split_part(h ->> 'x-forwarded-for', ',', 1)), ''));
    if v_ip is null then return null; end if;
    v_net := network(set_masklen(v_ip::inet, case family(v_ip::inet) when 6 then 64 else 32 end))::text;
  exception when others then return null;
  end;
  return encode(sha256(convert_to(v_net || (select s.salt from public.web_request_settings s), 'UTF8')), 'hex');
end $f$;

-- One line of the form: spaces tidied, control characters gone, length capped.
create or replace function public._web_line(p jsonb, k text, maxlen int, label text)
returns text language plpgsql immutable set search_path = public as $f$
declare v text;
begin
  if jsonb_typeof(p -> k) is distinct from 'string' then return null; end if;
  v := btrim(regexp_replace(p ->> k, '[[:cntrl:][:space:]]+', ' ', 'g'));
  if v = '' then return null; end if;
  if length(v) > maxlen then raise exception 'NEO_GATE: % is too long. Keep it under % characters.', label, maxlen; end if;
  return v;
end $f$;

-- What the visitor gets back: the code, and where the photos may go.
create or replace function public._web_answer(p_id bigint)
returns jsonb language sql stable security definer set search_path = public as $f$
  select jsonb_build_object('code', w.public_code, 'kind', w.kind,
    'photos', coalesce((select jsonb_agg(jsonb_build_object('path', f.path, 'role', f.role) order by f.path)
                          from public.web_request_photos f
                         where f.request_id = w.id and f.used_at is null and f.expires_at > now()), '[]'::jsonb))
    from public.web_requests w where w.id = p_id
$f$;

-- ════════════════════════════════════════════════════════════════════════════
--  The visitor (not signed in: the site's public key)
-- ════════════════════════════════════════════════════════════════════════════
-- p: request_id (uuid, one per filled-in form), kind service|warranty, device,
--    faults[] (words the visitor tapped), fault_keys[], text, way, area,
--    address, when, from, model, name, phone, photos[] (roles wanted)
create or replace function public.web_request(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare
  v_kind text; v_rid uuid; v_device text; v_way text; v_from text; v_model text;
  v_name text; v_phone text; v_norm text; v_text text; v_fault text; v_when text; v_area text; v_addr text;
  v_words text[] := '{}'; v_keys text[] := '{}'; v_roles text[] := '{}';
  v_net text; v_me public.profiles; v_old public.customers; v_res jsonb; v_prev text;
  v_job text; v_case text; v_code text; v_id bigint; e jsonb; v text; i int := 0;
begin
  if p is null or jsonb_typeof(p) <> 'object' or octet_length(p::text) > 16000 then
    raise exception 'NEO_GATE: Your request could not be read. Load the page again and send it once more.';
  end if;
  if not coalesce((select s.open from public.web_request_settings s), false) then
    raise exception 'NEO_GATE: Online requests are switched off just now. Please call us or message us on WhatsApp.';
  end if;
  begin v_rid := (p ->> 'request_id')::uuid; exception when others then v_rid := null; end;
  if v_rid is null then
    raise exception 'NEO_GATE: Your request could not be read. Load the page again and send it once more.';
  end if;

  -- One request at a time from here on, so the limits count properly and a
  -- double tap (or a retry on a slow line) gets the first ticket back.
  perform pg_advisory_xact_lock(hashtext('neo.web_request'));
  select w.id into v_id from public.web_requests w where w.request_id = v_rid;
  if found then return public._web_answer(v_id); end if;

  -- ── what the form says ──
  v_kind := p ->> 'kind';
  if v_kind is null or v_kind not in ('service', 'warranty') then
    raise exception 'NEO_GATE: Pick a repair or a warranty claim first.';
  end if;
  v_device := p ->> 'device';
  if v_kind = 'service' and (v_device is null or v_device not in ('pc', 'laptop', 'monitor', 'other')) then
    raise exception 'NEO_GATE: Pick what needs fixing first.';
  end if;
  if v_kind = 'warranty' and (v_device is null or v_device not in ('gpu', 'ssd', 'hdd', 'ram', 'psu', 'motherboard', 'cpu', 'monitor', 'cooler', 'other')) then
    raise exception 'NEO_GATE: Pick the part first.';
  end if;
  if jsonb_typeof(p -> 'faults') = 'array' then
    for e in select x from jsonb_array_elements(p -> 'faults') x limit 15 loop
      v := btrim(regexp_replace(coalesce(e #>> '{}', ''), '[[:cntrl:][:space:]]+', ' ', 'g'));
      if jsonb_typeof(e) = 'string' and v <> '' and length(v) <= 60 then v_words := v_words || v; end if;
    end loop;
  end if;
  if jsonb_typeof(p -> 'fault_keys') = 'array' then
    for e in select x from jsonb_array_elements(p -> 'fault_keys') x limit 15 loop
      v := e #>> '{}';
      if jsonb_typeof(e) = 'string' and v ~ '^[a-z0-9_]{2,40}$' and not v = any (v_keys) then v_keys := v_keys || v; end if;
    end loop;
  end if;
  v_text := case when jsonb_typeof(p -> 'text') = 'string'
    then btrim(regexp_replace(regexp_replace(p ->> 'text', '[\u0001-\u0009\u000B-\u001F\u007F]+', ' ', 'g'), '\n{3,}', E'\n\n', 'g'), E' \n') end;
  if length(v_text) > 1000 then raise exception 'NEO_GATE: That is a lot of detail. Keep it under 1000 characters; you can tell us the rest when we call.'; end if;
  v_fault := nullif(concat_ws(E'\n', nullif(array_to_string(v_words, ', '), ''), nullif(v_text, '')), '');
  if v_fault is null then raise exception 'NEO_GATE: Pick what it is doing, or tell us in your own words.'; end if;

  v_way := p ->> 'way';
  if v_way is null or not v_way = any (case v_kind when 'service' then array['shop', 'visit', 'online'] else array['shop', 'courier'] end) then
    raise exception 'NEO_GATE: %', case v_kind when 'service' then 'Pick where we should look at it.' else 'Pick how the part will reach us.' end;
  end if;
  v_area := public._web_line(p, 'area', 120, 'The area');
  v_addr := public._web_line(p, 'address', 300, 'The address');
  if v_way = 'visit' and v_area is null and v_addr is null then
    raise exception 'NEO_GATE: Tell us your area, so we know where to come.';
  end if;
  v_when := public._web_line(p, 'when', 60, 'The time that suits you');
  v_from := p ->> 'from';
  if v_from is null or v_from not in ('neo_tokyo', 'elsewhere', 'unknown') then v_from := 'unknown'; end if;
  v_model := public._web_line(p, 'model', 120, 'The brand and model');
  v_name := public._web_line(p, 'name', 80, 'Your name');
  if v_name is null or v_name ~ '^[0-9[:space:][:punct:]]*$' then raise exception 'NEO_GATE: Tell us your name.'; end if;
  if v_name ~* '(https?:|www\.|//)' then raise exception 'NEO_GATE: Write just your name there.'; end if;
  v_phone := public._web_line(p, 'phone', 24, 'The mobile number');
  v_norm := public.norm_phone(v_phone);
  -- (norm_phone reads any 10 digits as an Indian number: not one written with
  -- another country's code)
  if not public.phone_ok(v_phone) or (left(v_norm, 2) = '91' and v_norm !~ '^91[6-9][0-9]{9}$')
     or (v_phone ~ '^\+' and v_phone !~ '^\+ ?91' and left(v_norm, 2) = '91') then
    raise exception 'NEO_GATE: Check the mobile number. It needs 10 digits, or a + and the country code.';
  end if;

  -- ── limits ──
  v_net := public._web_net();
  if (select count(*) from public.web_requests w where w.phone_norm = v_norm and w.at > now() - interval '1 day') >= 3 then
    raise exception 'NEO_GATE: We already have 3 requests from this number today. Please call us and we will add to those.';
  end if;
  if v_net is not null and (
       (select count(*) from public.web_requests w where w.net_hash = v_net and w.at > now() - interval '1 hour') >= 6
    or (select count(*) from public.web_requests w where w.net_hash = v_net and w.at > now() - interval '1 day') >= 15) then
    raise exception 'NEO_GATE: Too many requests came from your connection. Please wait an hour, or call us.';
  end if;
  if (select count(*) from public.web_requests w where w.at > now() - interval '1 hour') >= 40
     or (select count(*) from public.web_requests w where w.at > now() - interval '1 day') >= 150 then
    raise exception 'NEO_GATE: We are getting more requests than we can take online just now. Please call us.';
  end if;
  -- kept only as long as the limits and the photos need them
  delete from public.web_requests where at < now() - interval '30 days';

  select * into v_old from public.customers c where c.phone_norm = v_norm;

  -- ── the ticket itself ──
  v_prev := public._flag_set('neo.rpc');
  if v_kind = 'service' then
    v_res := public._svc_create(jsonb_strip_nulls(jsonb_build_object(
      'client_request_id', v_rid, 'channel', 'website', 'category', 'repair', 'in_hand', false,
      'service_type', case v_way when 'visit' then 'on_site' when 'online' then 'remote' else 'in_store' end,
      'customer_name', v_name, 'customer_phone', v_phone,
      'reported_fault', v_fault, 'fault_keys', to_jsonb(v_keys),
      'site_area', case when v_way = 'visit' then v_area end, 'site_address', case when v_way = 'visit' then v_addr end,
      'window_note', case when v_way = 'visit' then v_when end,
      'items', jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('kind', v_device, 'purchase_source', v_from,
        'label', coalesce(v_model, case v_device when 'pc' then 'Desktop PC' when 'laptop' then 'Laptop' when 'monitor' then 'Monitor' end)))))), v_me);
    v_job := v_res ->> 'id';
    update public.service_jobs set web_state = 'new' where id = v_job returning public_code into v_code;
    update public.service_events set body = 'Request sent from our website.', actor_kind = 'customer', actor_name = v_name
     where job_id = v_job and kind = 'stage';
  else
    perform set_config('neo.rma_ret_given', '0', true);
    v_res := public._rma_create(jsonb_build_object(
      'client_request_id', v_rid, 'source', 'website', 'in_hand', false,
      'sender_kind', 'customer', 'sender_name', v_name, 'sender_phone', v_phone,
      'notes', case v_way when 'courier' then 'The customer will send it by courier. Give them the address.' else 'The customer will bring it to the shop.' end,
      'units', jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'kind', v_device, 'model', v_model, 'fault', v_fault, 'purchase_source', v_from)))), v_me, false);
    select rc.id, rc.public_code into v_case, v_code from public.rma_cases rc where rc.intake_id = v_res ->> 'intake_id';
    if v_case is null then raise exception 'v2.31: the RMA was not made'; end if;
    update public.rma_cases set web_state = 'new' where id = v_case;
    update public.rma_events set body = 'Claim sent from our website.', actor_kind = 'customer', actor_name = v_name
     where case_id = v_case and kind = 'stage';
  end if;
  perform public._flag_restore('neo.rpc', v_prev);

  -- A visitor cannot fill in the record of a customer we already know.
  if v_old.id is not null then
    update public.customers set name = v_old.name, address = v_old.address, area = v_old.area where id = v_old.id;
  end if;

  insert into public.web_requests (kind, request_id, public_code, job_id, rma_case_id, phone_norm, net_hash)
  values (v_kind, v_rid, v_code, v_job, v_case, v_norm, v_net) returning id into v_id;

  -- ── places for the photos: up to 4, or the serial sticker and the bill ──
  if jsonb_typeof(p -> 'photos') = 'array' then
    for e in select x from jsonb_array_elements(p -> 'photos') x limit 4 loop
      v := case when v_kind = 'service' then 'other' else e #>> '{}' end;
      if v_kind = 'warranty' and (v is null or v not in ('serial_label', 'invoice') or v = any (v_roles)) then continue; end if;
      v_roles := v_roles || v; i := i + 1;
      insert into public.web_request_photos (path, request_id, role)
      values (coalesce('rma/' || v_case, v_job) || '/web-' || i || '-' || replace(gen_random_uuid()::text, '-', '') || '.jpg', v_id, v);
    end loop;
  end if;
  return public._web_answer(v_id);
end $f$;

-- May this file be put in the photo store by a visitor? (the storage policy)
create or replace function public.web_photo_ok(p_path text)
returns boolean language sql stable security definer set search_path = public as $f$
  select exists (select 1 from public.web_request_photos f where f.path = p_path and f.used_at is null and f.expires_at > now())
$f$;

-- The file is up: show it on the ticket.
create or replace function public.web_photo_done(p_path text)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare f public.web_request_photos; w public.web_requests;
begin
  select * into f from public.web_request_photos x where x.path = p_path and x.expires_at > now() for update;
  if not found then raise exception 'NEO_GATE: That photo can no longer be added. Show it to us when you come in.'; end if;
  if f.used_at is not null then return jsonb_build_object('ok', true); end if;
  if not exists (select 1 from storage.objects o where o.bucket_id = 'service-media' and o.name = p_path) then
    raise exception 'NEO_GATE: The photo did not arrive. Try it once more.';
  end if;
  select * into w from public.web_requests x where x.id = f.request_id;
  if w.job_id is null and w.rma_case_id is null then return jsonb_build_object('ok', false); end if;
  insert into public.service_media (job_id, rma_case_id, path, phase, role, caption, customer_visible, uploaded_name)
  values (w.job_id, w.rma_case_id, p_path, 'intake', f.role, 'Sent by the customer from the website', false, 'Customer (website)');
  update public.web_request_photos set used_at = now() where path = p_path;
  return jsonb_build_object('ok', true);
end $f$;

drop policy if exists svcmedia_web_insert on storage.objects;
create policy svcmedia_web_insert on storage.objects for insert to anon
  with check (bucket_id = 'service-media' and public.web_photo_ok(name));

-- ════════════════════════════════════════════════════════════════════════════
--  Staff: "I've confirmed it" / "Not a real request"
-- ════════════════════════════════════════════════════════════════════════════
create or replace function public.web_request_settle(p_kind text, p_id text, p_real boolean)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare
  v_me public.profiles := public._neo_me();
  v_job public.service_jobs; v_case public.rma_cases; v_state text; v_stage text; v_prev text;
  v_first text := coalesce(nullif(split_part(btrim(coalesce(v_me.full_name, '')), ' ', 1), ''), 'our team');
begin
  if p_kind is null or p_kind not in ('service', 'rma') or p_real is null then
    raise exception 'NEO_GATE: Say which ticket, and whether it is a real request.';
  end if;
  if not public.has_module(p_kind, 'desk') then
    raise exception 'NEO_DENIED: Only the % desk can answer a request from the website.', case p_kind when 'rma' then 'RMA' else 'Service' end;
  end if;
  if p_kind = 'service' then
    select * into v_job from public.service_jobs where id = p_id for update;
    v_state := v_job.web_state; v_stage := v_job.stage;
  else
    perform public._rma_lock(array[p_id]);
    select * into v_case from public.rma_cases where id = p_id for update;
    v_state := v_case.web_state; v_stage := v_case.stage;
  end if;
  if v_stage is null then raise exception 'NEO_GATE: That ticket no longer exists.'; end if;
  if v_state is null then raise exception 'NEO_GATE: This ticket did not come from the website.'; end if;
  if v_state <> 'new' then
    raise exception 'NEO_STALE: % already answered this request. Reopen the ticket to see it.', coalesce(v_job.web_by, v_case.web_by, 'Someone');
  end if;

  if not p_real then
    if v_stage <> 'logged' then
      raise exception 'NEO_GATE: Work on this ticket has started, so it cannot be put aside as not real. Close it the usual way.';
    end if;
    if p_kind = 'service' then
      perform public.service_move(p_id, 'logged', 'closed', 'We could not confirm this request, so we closed it. Call us if you still need help.', true,
                                  jsonb_build_object('outcome', 'cancelled'));
    else
      update public.rma_cases set handling_fee = null, fee_status = 'n_a' where id = p_id and fee_status = 'quoted';
      perform public.rma_move(p_id, 'logged', 'closed', 'We could not confirm this claim, so we closed it. Call us if you still need help.', true,
                              jsonb_build_object('disposition', 'withdrawn'));
    end if;
  end if;

  v_prev := public._flag_set('neo.rpc');
  if p_kind = 'service' then
    update public.service_jobs set web_state = case when p_real then 'confirmed' else 'not_real' end, web_by = v_me.full_name, web_at = now()
     where id = p_id returning * into v_job;
  else
    update public.rma_cases set web_state = case when p_real then 'confirmed' else 'not_real' end, web_by = v_me.full_name, web_at = now()
     where id = p_id returning * into v_case;
  end if;
  perform public._flag_restore('neo.rpc', v_prev);

  if p_real and p_kind = 'service' then
    perform public._svc_ev(p_id, 'note', 'Request confirmed with you by ' || v_first || '.', true, null, null,
                           jsonb_build_object('web', 'confirmed'), 'staff', v_me.email, v_me.full_name);
  elsif p_real then
    perform public._rma_ev(p_id, 'note', 'Claim confirmed with you by ' || v_first || '.', true, null, null,
                           jsonb_build_object('web', 'confirmed'), 'staff', v_me.email, v_me.full_name);
  end if;
  return case p_kind when 'service' then to_jsonb(v_job) else to_jsonb(v_case) end;
end $f$;

-- ── who may call what ───────────────────────────────────────────────────────
revoke all on function public._web_net() from public, anon, authenticated;
revoke all on function public._web_line(jsonb, text, int, text) from public, anon, authenticated;
revoke all on function public._web_answer(bigint) from public, anon, authenticated;
revoke all on function public.web_request(jsonb) from public, anon, authenticated;
revoke all on function public.web_photo_ok(text) from public, anon, authenticated;
revoke all on function public.web_photo_done(text) from public, anon, authenticated;
revoke all on function public.web_request_settle(text, text, boolean) from public, anon, authenticated;
grant execute on function public.web_request(jsonb) to anon;
grant execute on function public.web_photo_ok(text) to anon;
grant execute on function public.web_photo_done(text) to anon;
grant execute on function public.web_request_settle(text, text, boolean) to authenticated;

do $verify$
begin
  if has_table_privilege('anon', 'public.web_requests', 'select') or has_table_privilege('authenticated', 'public.web_requests', 'select')
     or has_table_privilege('anon', 'public.web_request_photos', 'select') or has_table_privilege('anon', 'public.web_request_settings', 'select')
     or has_table_privilege('authenticated', 'public.web_request_settings', 'select') then
    raise exception 'v2.31 check: a website table is open to the API';
  end if;
  if not has_function_privilege('anon', 'public.web_request(jsonb)', 'execute')
     or has_function_privilege('anon', 'public.web_request_settle(text,text,boolean)', 'execute')
     or has_function_privilege('anon', 'public._svc_create(jsonb,public.profiles)', 'execute')
     or has_function_privilege('anon', 'public._rma_create(jsonb,public.profiles,boolean)', 'execute')
     or has_function_privilege('anon', 'public._web_answer(bigint)', 'execute')
     or has_function_privilege('authenticated', 'public._web_net()', 'execute') then
    raise exception 'v2.31 check: function grants are wrong';
  end if;
  if (select count(*) from pg_policy where polrelid = 'storage.objects'::regclass and polcmd in ('r', 'w', 'd', '*')
        and (select oid from pg_roles where rolname = 'anon') = any (polroles)) > 0 then
    raise exception 'v2.31 check: a visitor could read or change stored photos';
  end if;
end
$verify$;
