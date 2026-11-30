-- ════════════════════════════════════════════════════════════════════════════
--  Neo Service 1.18 — server v2.15: the customer contact log
--  (owner, 28 Nov 2026: an edition for the customer success head, who is the
--  contact point between the customer and the shop).
--
--  customer_contacts
--    One row per call or message with a customer about one piece of work (a
--    service ticket, an RMA part or a build): when, how, who, what was said,
--    which step the work was at, and when we said we would update them next.
--    The Customer desk compares the step in the last row with the step now to
--    know who has not been told, so the app never guesses.
--
--  care_log(p jsonb)
--    The only way to write one. The server takes the ticket's code and the
--    customer's phone from the ticket itself, and the time and the person from
--    the signed-in account. Nothing can be edited or deleted: a correction is
--    a new row, so the log stays a record.
--
--  Who may read and write: Service, RMA and QC staff (desk and up), each for
--  their own kind; a build contact may be logged by any of the three, because
--  the customer success desk has no QC role.
--
--  Adds one table and one function. Changes nothing that exists.
--  Undo: sql/service-v2.15-rollback.sql (it deletes the log).
-- ════════════════════════════════════════════════════════════════════════════
begin;

create table public.customer_contacts (
  id             bigint generated always as identity primary key,
  at             timestamptz not null default now(),
  kind           text not null check (kind in ('service', 'rma', 'build')),
  ref_id         text not null check (length(ref_id) between 1 and 80),
  code           text,
  phone_norm     text,
  channel        text not null check (channel in ('call', 'whatsapp', 'in_person', 'sms', 'email')),
  outcome        text not null check (outcome in ('told', 'asked', 'no_answer', 'opened')),
  stage_key      text not null default '' check (length(stage_key) <= 120),
  stage_label    text not null default '' check (length(stage_label) <= 160),
  body           text check (body is null or length(body) <= 1000),
  next_update_at timestamptz,
  by_email       text not null,
  by_name        text,
  client_request_id uuid unique
);
comment on table public.customer_contacts is
  'What each customer was told about a ticket, part or build: written only by care_log(), never edited.';
create index customer_contacts_ref_idx on public.customer_contacts (kind, ref_id, at desc);
create index customer_contacts_at_idx on public.customer_contacts (at desc);

alter table public.customer_contacts enable row level security;
revoke all on public.customer_contacts from public, anon, authenticated;
grant select on public.customer_contacts to authenticated;
create policy cc_select on public.customer_contacts for select to authenticated
  using (case kind
           when 'service' then (select public.svc_reader())
           when 'rma'     then (select public.rma_reader())
           else (select public.svc_reader()) or (select public.rma_reader())
             or (select public.has_module('qc', 'desk'))
         end);

create or replace function public.care_log(p jsonb)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_me public.profiles := public._neo_me();
  v_kind text := p ->> 'kind';
  v_ref text := btrim(coalesce(p ->> 'ref_id', ''));
  v_channel text := p ->> 'channel';
  v_outcome text := p ->> 'outcome';
  v_body text := nullif(btrim(coalesce(p ->> 'body', '')), '');
  v_key text := left(coalesce(p ->> 'stage_key', ''), 120);
  v_label text := left(coalesce(p ->> 'stage_label', ''), 160);
  v_next timestamptz;
  v_req uuid;
  v_code text;
  v_phone text;
  v_row public.customer_contacts;
begin
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'NEO_GATE: Nothing to save.'; end if;
  if v_kind is null or v_kind not in ('service', 'rma', 'build') then raise exception 'NEO_GATE: Say what this contact was about.'; end if;
  if not (case v_kind
            when 'service' then public.has_module('service', 'desk')
            when 'rma'     then public.has_module('rma', 'desk')
            else public.has_module('service', 'desk') or public.has_module('rma', 'desk') or public.has_module('qc', 'desk')
          end) then
    raise exception 'NEO_DENIED: You don''t have access to log customer contacts here.';
  end if;
  if v_channel is null or v_channel not in ('call', 'whatsapp', 'in_person', 'sms', 'email') then
    raise exception 'NEO_GATE: Say how you contacted the customer.';
  end if;
  if v_outcome is null or v_outcome not in ('told', 'asked', 'no_answer', 'opened') then
    raise exception 'NEO_GATE: Say how the contact went.';
  end if;
  if length(v_body) > 1000 then raise exception 'NEO_GATE: Keep what was said under 1000 characters.'; end if;
  begin
    v_next := nullif(p ->> 'next_update_at', '')::timestamptz;
    v_req := nullif(p ->> 'client_request_id', '')::uuid;
  exception when others then
    raise exception 'NEO_GATE: The next update date is not a date.';
  end;
  if v_next is not null then
    if v_outcome = 'opened' then raise exception 'NEO_GATE: Log the update before promising the next one.'; end if;
    if v_next <= now() then raise exception 'NEO_GATE: The next update must be in the future.'; end if;
    if v_next > now() + interval '90 days' then raise exception 'NEO_GATE: The next update is too far away (90 days at most).'; end if;
  end if;

  -- The same press sent twice (a slow line) is one contact.
  if v_req is not null then
    select * into v_row from public.customer_contacts where client_request_id = v_req;
    if found then
      if v_row.by_email <> v_me.email then raise exception 'NEO_GATE: That contact was already saved by someone else.'; end if;
      return to_jsonb(v_row);
    end if;
  end if;

  -- The ticket decides the code and the phone, never the caller.
  if v_kind = 'service' then
    select sj.public_code, public.norm_phone(sj.customer_phone) into v_code, v_phone
      from public.service_jobs sj where sj.id = v_ref;
  elsif v_kind = 'rma' then
    select rc.public_code, public.norm_phone(coalesce(nullif(btrim(rc.owner_phone), ''), ri.sender_phone)) into v_code, v_phone
      from public.rma_cases rc left join public.rma_intakes ri on ri.id = rc.intake_id where rc.id = v_ref;
  else
    select upper(right(t.id, 6)), public.norm_phone(t.customer_phone) into v_code, v_phone
      from public.tickets t where t.id = v_ref;
  end if;
  if not found then raise exception 'NEO_GATE: That ticket no longer exists.'; end if;

  -- WhatsApp opened twice for the same ticket within two minutes is one entry.
  if v_outcome = 'opened' then
    select * into v_row from public.customer_contacts
     where kind = v_kind and ref_id = v_ref and outcome = 'opened' and by_email = v_me.email
       and at > now() - interval '2 minutes'
     order by at desc limit 1;
    if found then return to_jsonb(v_row); end if;
  end if;

  insert into public.customer_contacts
    (kind, ref_id, code, phone_norm, channel, outcome, stage_key, stage_label, body, next_update_at, by_email, by_name, client_request_id)
  values
    (v_kind, v_ref, v_code, nullif(v_phone, ''), v_channel, v_outcome, v_key, v_label, v_body, v_next, v_me.email, v_me.full_name, v_req)
  returning * into v_row;
  return to_jsonb(v_row);
end $$;
revoke all on function public.care_log(jsonb) from public, anon;
grant execute on function public.care_log(jsonb) to authenticated;

-- Live updates, like the other ticket tables.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.customer_contacts;
  end if;
end $$;

commit;
