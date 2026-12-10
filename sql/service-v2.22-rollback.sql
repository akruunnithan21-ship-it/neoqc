-- =============================================================================
-- service-v2.22-rollback.sql — undo v2.22: the open table rules and grants
-- exactly as they were on 8 Dec 2026 (read from the live database). This
-- reopens the holes v2.22 closes; use it only if v2.22 breaks something at
-- work, then fix forward.
-- =============================================================================

begin;

-- the delete guard
drop trigger if exists trg_tickets_delete_guard on public.tickets;
drop trigger if exists trg_ticket_flags_delete_guard on public.ticket_flags;
drop trigger if exists trg_ticket_queries_delete_guard on public.ticket_queries;
drop trigger if exists trg_ticket_ppi_delete_guard on public.ticket_ppi;
drop trigger if exists trg_component_prices_delete_guard on public.component_prices;
drop function if exists public._builds_lead_delete_guard();

-- builds, flags, questions, PPI
drop policy if exists tickets_staff_read on public.tickets;
drop policy if exists tickets_staff_insert on public.tickets;
drop policy if exists tickets_staff_update on public.tickets;
drop policy if exists tickets_staff_delete on public.tickets;
drop policy if exists "auth all tickets" on public.tickets;
create policy "auth all tickets" on public.tickets as permissive for all to authenticated using (true) with check (true);

drop policy if exists ticket_flags_staff_read on public.ticket_flags;
drop policy if exists ticket_flags_staff_insert on public.ticket_flags;
drop policy if exists ticket_flags_staff_update on public.ticket_flags;
drop policy if exists ticket_flags_staff_delete on public.ticket_flags;
drop policy if exists tf_read on public.ticket_flags;
drop policy if exists tf_write on public.ticket_flags;
create policy tf_read on public.ticket_flags as permissive for select to authenticated using (true);
create policy tf_write on public.ticket_flags as permissive for all to authenticated using (true) with check (true);

drop policy if exists ticket_queries_staff_read on public.ticket_queries;
drop policy if exists ticket_queries_staff_insert on public.ticket_queries;
drop policy if exists ticket_queries_staff_update on public.ticket_queries;
drop policy if exists ticket_queries_staff_delete on public.ticket_queries;
drop policy if exists "auth all ticket_queries" on public.ticket_queries;
create policy "auth all ticket_queries" on public.ticket_queries as permissive for all to authenticated using (true) with check (true);

drop policy if exists ticket_ppi_staff_read on public.ticket_ppi;
drop policy if exists ticket_ppi_staff_insert on public.ticket_ppi;
drop policy if exists ticket_ppi_staff_update on public.ticket_ppi;
drop policy if exists ticket_ppi_staff_delete on public.ticket_ppi;
drop policy if exists "Allow anon read ticket_ppi" on public.ticket_ppi;
drop policy if exists "auth write ticket_ppi" on public.ticket_ppi;
create policy "Allow anon read ticket_ppi" on public.ticket_ppi as permissive for select to public using (true);
create policy "auth write ticket_ppi" on public.ticket_ppi as permissive for all to authenticated using (true) with check (true);

-- the parts catalogue
drop policy if exists component_prices_staff_insert on public.component_prices;
drop policy if exists component_prices_staff_update on public.component_prices;
drop policy if exists component_prices_staff_delete on public.component_prices;
drop policy if exists "auth write component_prices" on public.component_prices;
create policy "auth write component_prices" on public.component_prices as permissive for all to authenticated using (true) with check (true);
drop policy if exists "auth write price_history" on public.price_history;
create policy "auth write price_history" on public.price_history as permissive for all to authenticated using (true) with check (true);
drop policy if exists "auth write component_performance" on public.component_performance;
create policy "auth write component_performance" on public.component_performance as permissive for all to authenticated using (true) with check (true);
drop policy if exists sku_aliases_read on public.sku_aliases;
drop policy if exists "anon read sku_aliases" on public.sku_aliases;
drop policy if exists "auth all sku_aliases" on public.sku_aliases;
create policy "anon read sku_aliases" on public.sku_aliases as permissive for select to anon using (true);
create policy "auth all sku_aliases" on public.sku_aliases as permissive for all to authenticated using (true) with check (true);

-- the staff list
drop policy if exists profiles_read on public.profiles;
drop policy if exists "auth read profiles" on public.profiles;
drop policy if exists "profiles staff read" on public.profiles;
create policy "auth read profiles" on public.profiles as permissive for select to authenticated using (true);
create policy "profiles staff read" on public.profiles as permissive for select to authenticated using (true);

-- grants, as they were (anon and authenticated held every table privilege on
-- these eight tables, MAINTAIN included; on profiles authenticated held
-- select/insert/delete/truncate/references/trigger/maintain plus its column
-- grants, which v2.22 does not touch)
grant select, insert, update, delete, truncate, references, trigger, maintain
  on public.tickets, public.ticket_flags, public.ticket_queries, public.ticket_ppi,
     public.component_prices, public.price_history, public.component_performance,
     public.sku_aliases
  to anon, authenticated;
grant truncate, references, trigger, maintain on public.profiles to authenticated;

commit;
