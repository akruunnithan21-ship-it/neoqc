-- ════════════════════════════════════════════════════════════════════════════
--  Undo server v2.19 (sql/service-v2.19.sql): back to v2.18. Restore what is
--  needed first: this FORGETS every deleted Service ticket.
-- ════════════════════════════════════════════════════════════════════════════
begin;
drop function if exists public.service_delete(text, text);
create or replace function public.rma_restore(p_id bigint)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_me public.profiles := public._neo_me();
  v_d public.deleted_tickets;
  c jsonb;
  r jsonb;
  v_a text;
  v_b text;
  v_c text;
begin
  if coalesce(v_me.tier, 0) < 5 then raise exception 'NEO_DENIED: Only the owner can restore a deleted ticket.'; end if;
  select * into v_d from public.deleted_tickets where id = p_id for update;
  if not found then raise exception 'NEO_GATE: That deleted ticket is not here.'; end if;
  if v_d.restored_at is not null then raise exception 'NEO_STALE: That ticket was already restored.'; end if;
  if exists (select 1 from public.rma_cases where id = v_d.ref_id or public_code = v_d.public_code) then raise exception 'NEO_STALE: That ticket is already here.'; end if;
  c := v_d.snapshot -> 'case';
  -- what it was linked to may be gone by now
  if not exists (select 1 from public.service_jobs where id = c ->> 'service_job_id') then c := c || '{"service_job_id": null, "holds_ticket": false, "service_item_id": null}'::jsonb; end if;
  if not exists (select 1 from public.service_items where id = c ->> 'service_item_id') then c := c || '{"service_item_id": null}'::jsonb; end if;
  if not exists (select 1 from public.service_jobs where id = c ->> 'followup_job_id') then c := c || '{"followup_job_id": null}'::jsonb; end if;
  if not exists (select 1 from public.rma_vendors where id = (c ->> 'vendor_id')::bigint) then c := c || '{"vendor_id": null}'::jsonb; end if;
  v_a := public._flag_set('neo.rma_nosync');
  v_b := public._flag_set('neo.no_mirror');
  v_c := public._flag_set('neo.serial');
  perform set_config('neo.rma_ret_given', case when (c ->> 'return_confirmed')::boolean then '1' else '0' end, true);
  if not exists (select 1 from public.rma_intakes where id = c ->> 'intake_id') then
    r := v_d.snapshot -> 'intake';
    if not exists (select 1 from public.service_jobs where id = r ->> 'service_job_id') then r := r || '{"service_job_id": null}'::jsonb; end if;
    perform public._restore_row('rma_intakes', r);
  end if;
  -- the photo it points at comes back after it
  perform public._restore_row('rma_cases', (c - 'serial_media_id') || jsonb_build_object('updated_at', now()));
  delete from public.rma_events where case_id = v_d.ref_id;      -- what the insert itself wrote
  for r in select * from jsonb_array_elements(v_d.snapshot -> 'events') loop perform public._restore_row('rma_events', r); end loop;
  for r in select * from jsonb_array_elements(v_d.snapshot -> 'media') loop
    if not exists (select 1 from public.service_media where id = (r ->> 'id')::bigint) then
      if not exists (select 1 from public.service_jobs where id = r ->> 'job_id') then r := r || '{"job_id": null}'::jsonb; end if;
      if not exists (select 1 from public.service_items where id = r ->> 'service_item_id') then r := r || '{"service_item_id": null}'::jsonb; end if;
      perform public._restore_row('service_media', r);
    else
      update public.service_media set rma_case_id = v_d.ref_id where id = (r ->> 'id')::bigint and rma_case_id is null;
    end if;
  end loop;
  if c ->> 'serial_media_id' is not null then
    update public.rma_cases set serial_media_id = (select m.id from public.service_media m where m.id = (c ->> 'serial_media_id')::bigint) where id = v_d.ref_id;
  end if;
  for r in select * from jsonb_array_elements(v_d.snapshot -> 'shipments') loop
    if exists (select 1 from public.rma_shipments s where s.id = (r ->> 'shipment_id')::bigint) then perform public._restore_row('rma_shipment_items', r); end if;
  end loop;
  for r in select * from jsonb_array_elements(v_d.snapshot -> 'questions') loop
    if not exists (select 1 from public.customer_questions where id = (r ->> 'id')::bigint) then perform public._restore_row('customer_questions', r); end if;
  end loop;
  perform public._flag_restore('neo.rma_nosync', v_a);
  perform public._flag_restore('neo.no_mirror', v_b);
  perform public._flag_restore('neo.serial', v_c);
  update public.deleted_tickets set restored_at = now(), restored_by = v_me.email where id = p_id;
  perform public._rma_ev(v_d.ref_id, 'edit',
    'Restored. It had been deleted by ' || coalesce(v_d.deleted_by_name, v_d.deleted_by) || coalesce(': ' || v_d.reason, '') || '.',
    false, null, null, '{}'::jsonb, 'staff', v_me.email, v_me.full_name);
  return jsonb_build_object('id', v_d.ref_id, 'public_code', v_d.public_code);
end $$;
revoke all on function public.rma_restore(bigint) from public, anon;
grant execute on function public.rma_restore(bigint) to authenticated;

create or replace function public.rma_deleted_list()
returns jsonb language plpgsql stable security definer
set search_path = public
as $$
declare v_me public.profiles := public._neo_me();
begin
  if coalesce(v_me.tier, 0) < 5 then raise exception 'NEO_DENIED: Only the owner sees deleted tickets.'; end if;
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.deleted_at desc) from (
    select d.id, d.public_code, d.label, d.customer_name, d.stage, d.reason, d.deleted_at, d.deleted_by, d.deleted_by_name, d.restored_at, d.restored_by
      from public.deleted_tickets d order by d.deleted_at desc limit 300) x), '[]'::jsonb);
end $$;
revoke all on function public.rma_deleted_list() from public, anon;
grant execute on function public.rma_deleted_list() to authenticated;

create or replace function public.rma_can_delete()
returns jsonb language plpgsql stable security definer
set search_path = public
as $$
declare v_me public.profiles := public._neo_me();
begin
  return jsonb_build_object('can', public._may_delete(v_me), 'owner', coalesce(v_me.tier, 0) >= 5);
end $$;
revoke all on function public.rma_can_delete() from public, anon;
grant execute on function public.rma_can_delete() to authenticated;

create or replace function public._restore_row(p_table text, p_row jsonb)
returns void language plpgsql security definer
set search_path = public
as $$
declare v_cols text;
begin
  if p_table not in ('rma_intakes', 'rma_cases', 'rma_events', 'service_media', 'rma_shipment_items', 'customer_questions') then
    raise exception 'not a ticket table: %', p_table;
  end if;
  select string_agg(quote_ident(c.column_name), ', ' order by c.ordinal_position) into v_cols
    from information_schema.columns c
   where c.table_schema = 'public' and c.table_name = p_table and c.is_generated = 'NEVER' and p_row ? c.column_name;
  execute format('insert into public.%I (%s) overriding system value select %s from jsonb_populate_record(null::public.%I, $1)', p_table, v_cols, v_cols, p_table) using p_row;
end $$;
revoke all on function public._restore_row(text, jsonb) from public, anon, authenticated;

drop function if exists public._service_restore(deleted_tickets, profiles);
delete from public.deleted_tickets where kind = 'service';
alter table public.deleted_tickets drop column if exists paid;
alter table public.deleted_tickets drop constraint deleted_tickets_kind_check;
alter table public.deleted_tickets add constraint deleted_tickets_kind_check check (kind in ('rma'));
grant delete on public.service_jobs to authenticated;
create policy sj_delete on public.service_jobs for delete to authenticated
  using ((select public.has_module('service', 'lead')));
commit;
