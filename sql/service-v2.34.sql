-- Server v2.34 (31 Dec 2026, owner request): notes on a customer, not on one ticket. Written by the service and RMA desks
-- (customer success is one), shown on the Clients page and in customer_history(), kept with the writer's name and the time.
-- Keyed by phone_norm, the same key as customers, so a customer who only bought a PC can have notes too, and so the ERP can
-- match them to its own customer. Undo: service-v2.34-rollback.sql (keeps the table, so no note is lost).
begin;

create table if not exists public.customer_notes (
  id bigint generated always as identity primary key,
  phone_norm text not null,
  customer_id uuid references public.customers(id) on delete set null,
  body text not null check (length(btrim(body)) between 1 and 1000),
  by_email text not null,
  by_name text not null,
  at timestamptz not null default now(),
  removed_at timestamptz,
  removed_by text,
  client_request_id uuid unique
);
create index if not exists customer_notes_phone on public.customer_notes (phone_norm, at desc);
alter table public.customer_notes enable row level security;
revoke all on public.customer_notes from anon, authenticated;
grant select on public.customer_notes to authenticated;
drop policy if exists cn_select on public.customer_notes;
create policy cn_select on public.customer_notes for select to authenticated
  using (removed_at is null and ((select public.svc_reader()) or (select public.rma_reader())));

create or replace function public._customer_notes(p_norm text)
returns jsonb
language sql stable security definer
set search_path = public
as $$
select coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'body', n.body, 'by_name', n.by_name, 'by_email', n.by_email, 'at', n.at,
  'can_remove', lower(n.by_email) = lower(coalesce((select p.email from public.profiles p where p.id = auth.uid()), '')) or public.my_tier() >= 3)
  order by n.at desc, n.id desc), '[]'::jsonb)
from public.customer_notes n where n.phone_norm = p_norm and n.removed_at is null
$$;
revoke all on function public._customer_notes(text) from public, anon, authenticated;

create or replace function public.customer_notes_for(p_phone text)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
v_me public.profiles := public._neo_me();
begin
if not (public.svc_reader() or public.rma_reader()) then
raise exception 'NEO_DENIED: You don''t have access to customer notes.';
end if;
if not public.phone_ok(p_phone) then raise exception 'NEO_GATE: That phone number is not complete.'; end if;
return public._customer_notes(public.norm_phone(p_phone));
end $$;

create or replace function public.customer_note_add(p_phone text, p_body text, p_request uuid default null)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
v_me public.profiles := public._neo_me();
v_norm text := public.norm_phone(p_phone);
v_body text := btrim(coalesce(p_body, ''));
begin
if not (public.svc_reader() or public.rma_reader()) then
raise exception 'NEO_DENIED: You don''t have access to write customer notes.';
end if;
if not public.phone_ok(p_phone) then raise exception 'NEO_GATE: That phone number is not complete.'; end if;
if v_body = '' then raise exception 'NEO_GATE: Write the note first.'; end if;
if length(v_body) > 1000 then raise exception 'NEO_GATE: Keep a note under 1000 characters.'; end if;
-- The same press sent twice (a slow line) is one note.
insert into public.customer_notes (phone_norm, customer_id, body, by_email, by_name, client_request_id)
values (v_norm, (select c.id from public.customers c where c.phone_norm = v_norm), v_body, lower(v_me.email), v_me.full_name, p_request)
on conflict (client_request_id) do nothing;
return public._customer_notes(v_norm);
end $$;

-- The writer takes back their own note, a lead (tier 3+) anyone's. The row stays, with who removed it.
create or replace function public.customer_note_remove(p_id bigint)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
v_me public.profiles := public._neo_me();
v_row public.customer_notes;
begin
select * into v_row from public.customer_notes where id = p_id and removed_at is null for update;
if not found then raise exception 'NEO_GATE: That note is not there any more.'; end if;
if lower(v_row.by_email) <> lower(v_me.email) and v_me.tier < 3 then
raise exception 'NEO_DENIED: Only % can remove this note.', v_row.by_name;
end if;
update public.customer_notes set removed_at = now(), removed_by = lower(v_me.email) where id = p_id;
return public._customer_notes(v_row.phone_norm);
end $$;

-- v2.14's customer_history with one more key, 'notes'. Nothing else in it changes.
create or replace function public.customer_history(p_phone text)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
v_me public.profiles := public._neo_me();
v_norm text := public.norm_phone(p_phone);
v_cust public.customers;
v_id uuid;
v_jobs jsonb;
v_rma jsonb;
v_builds jsonb;
begin
if not (public.svc_reader() or public.rma_reader()) then
raise exception 'NEO_DENIED: You don''t have access to customer history.';
end if;
if not public.phone_ok(p_phone) then
raise exception 'NEO_GATE: That phone number is not complete.';
end if;
select * into v_cust from public.customers where phone_norm = v_norm;
v_id := v_cust.id;

-- Every service ticket (service history is never purged).
select coalesce(jsonb_agg(jsonb_build_object(
'id', sj.id, 'public_code', sj.public_code, 'service_type', sj.service_type, 'stage', sj.stage,
'outcome', sj.outcome, 'device_label', sj.device_label, 'reported_fault', sj.reported_fault,
'work_done', sj.work_done, 'assignee', sj.assignee, 'bill_total', sj.bill_total,
'customer_name', sj.customer_name, 'created_at', sj.created_at, 'closed_at', sj.closed_at)
order by sj.created_at desc), '[]'::jsonb)
into v_jobs
from public.service_jobs sj
where public.norm_phone(sj.customer_phone) = v_norm or (v_id is not null and sj.customer_id = v_id);

-- Every RMA part they sent or own, including claims whose warranty has ended.
select coalesce(jsonb_agg(jsonb_build_object(
'id', rc.id, 'public_code', rc.public_code, 'kind', rc.kind, 'brand', rc.brand, 'model', rc.model,
'serial', rc.serial, 'stage', rc.stage, 'disposition', rc.disposition, 'vendor_result', rc.vendor_result,
'fault', rc.fault, 'warranty_until', rc.warranty_until,
'warranty_over', rc.warranty_until is not null and rc.warranty_until < current_date,
'service_job_id', rc.service_job_id, 'created_at', rc.created_at, 'closed_at', rc.closed_at)
order by rc.created_at desc), '[]'::jsonb)
into v_rma
from public.rma_cases rc
join public.rma_intakes ri on ri.id = rc.intake_id
where public.norm_phone(rc.owner_phone) = v_norm
or public.norm_phone(ri.sender_phone) = v_norm
or (v_id is not null and ri.sender_customer_id = v_id);

-- Builds they bought from us.
select coalesce(jsonb_agg(jsonb_build_object(
'id', t.id, 'code', upper(right(t.id, 6)), 'customer_name', t.customer_name, 'status', t.status,
'created_at', t.created_at, 'completed_at', t.completed_at, 'handed_over_at', t.handed_over_at,
'summary', nullif(concat_ws(' · ', nullif(btrim(t.specs ->> 'cpu'), ''), nullif(btrim(t.specs ->> 'gpu'), '')), ''))
order by t.created_at desc nulls last), '[]'::jsonb)
into v_builds
from (select * from public.tickets t0
where t0.customer_phone is not null and public.norm_phone(t0.customer_phone) = v_norm
order by t0.created_at desc nulls last limit 50) t;

return jsonb_build_object(
'phone_norm', v_norm,
'customer', case when v_id is null then null else jsonb_build_object(
'id', v_cust.id, 'name', v_cust.name, 'email', v_cust.email, 'alt_phone', v_cust.alt_phone, 'kind', v_cust.kind,
'address', v_cust.address, 'area', v_cust.area, 'pincode', v_cust.pincode, 'landmark', v_cust.landmark,
'maps_url', v_cust.maps_url, 'notes', v_cust.notes, 'created_at', v_cust.created_at) end,
'jobs', v_jobs, 'rma', v_rma, 'builds', v_builds, 'notes', public._customer_notes(v_norm));
end $$;

revoke all on function public.customer_notes_for(text), public.customer_note_add(text, text, uuid), public.customer_note_remove(bigint) from public, anon;
grant execute on function public.customer_notes_for(text), public.customer_note_add(text, text, uuid), public.customer_note_remove(bigint) to authenticated;
revoke all on function public.customer_history(text) from public, anon;
grant execute on function public.customer_history(text) to authenticated;

commit;
