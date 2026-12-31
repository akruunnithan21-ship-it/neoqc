-- Undo of service-v2.34.sql: customer_history() as in v2.14 and no way to write notes. The table stays, so no note is lost.
begin;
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
'jobs', v_jobs, 'rma', v_rma, 'builds', v_builds);
end $$;
drop function if exists public.customer_note_remove(bigint);
drop function if exists public.customer_note_add(text, text, uuid);
drop function if exists public.customer_notes_for(text);
drop function if exists public._customer_notes(text);
commit;
