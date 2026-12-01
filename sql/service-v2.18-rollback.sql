-- ════════════════════════════════════════════════════════════════════════════
--  Undo server v2.18 (sql/service-v2.18.sql). Run sql/service-v2.11.sql's
--  _rma_gate_problems() and rma_create() again afterwards: this file only drops
--  what v2.18 added. THIS DELETES deleted_tickets (restore what is needed first)
--  and the serial checks and handover details on every RMA.
-- ════════════════════════════════════════════════════════════════════════════
begin;
drop function if exists public.rma_restore(bigint);
drop function if exists public._restore_row(text, jsonb);
drop function if exists public.rma_deleted_list();
drop function if exists public.rma_delete(text, text);
drop function if exists public.rma_can_delete();
drop function if exists public._may_delete(profiles);
drop table if exists public.deleted_tickets;
drop table if exists public.ticket_deleters;
drop function if exists public.rma_handover(text, jsonb);
drop function if exists public.rma_serial_cross(text, text);
drop function if exists public.rma_serial(text, jsonb);
drop trigger if exists trg_rma_cases_serial on public.rma_cases;
drop function if exists public.tg_rma_cases_serial();
-- _rma_gate_problems() and rma_create() as they were: see sql/service-v2.11.sql.
drop function if exists public._rma_handover(text, jsonb, profiles) cascade;
alter table public.rma_cases
  drop column if exists serial_rule, drop column if exists serial_method, drop column if exists serial_media_id,
  drop column if exists serial_at, drop column if exists serial_by, drop column if exists serial_by_name,
  drop column if exists serial_note, drop column if exists serial_cross_at, drop column if exists serial_cross_by,
  drop column if exists serial_cross_name;
alter table public.rma_intakes drop column if exists handed_by, drop column if exists handed_to, drop column if exists handed_at;
drop function if exists public._serial_norm(text);
commit;
