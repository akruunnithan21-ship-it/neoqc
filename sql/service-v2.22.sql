-- =============================================================================
-- service-v2.22.sql — the server decides who reads and changes builds, the
-- parts catalogue and the staff list (security, 8 Dec 2026)
-- -----------------------------------------------------------------------------
-- Owner, 8 Dec 2026, after a security check: "Yes, write the fix".
-- The check found two things that together let a stranger in:
--   * Supabase sign-up is open: anyone can make an account with the public key
--     that ships in the app and the website.
--   * Several tables let ANY signed-in account read, change and delete
--     everything: tickets (every build), ticket_flags, ticket_queries,
--     ticket_ppi, the parts catalogue (component_prices, price_history,
--     component_performance, sku_aliases) and the staff list (profiles).
-- This is the urgent part of the October "R1 Lock" (sql/security-v1.sql on
-- branch qc-v2, dry-run then, never applied). R1's finer split by role (only
-- the builds team edits a build, handover through a function) needs a website
-- change and is not in here.
--
-- WHAT CHANGES
--   1. Builds, flags, sales↔tech questions and PPI scores: only ACTIVE STAFF
--      (public.is_staff(): profiles.active and profiles.is_staff) read, add or
--      change them. A self-made sign-up, a switched-off account and anonymous
--      callers get nothing.
--   2. Deleting a build, a flag, a question or a PPI score, or removing a part
--      from the catalogue: a Builds lead only (module_role('qc') = 'lead':
--      tier 3+ or a qc lead row). Anyone else gets a sentence (NEO_DENIED),
--      not a silent "0 rows": the catalogue editor in Settings is open to every
--      signed-in person and would otherwise say "Deleted". Server functions
--      (they run as their owner) and the importers (service key) pass.
--   3. The parts catalogue: everyone may still READ it (public retail prices;
--      the app reads it before sign-in). Active staff may add and change parts
--      (invoice import, web lookup, the editor). price_history,
--      component_performance and sku_aliases are written only by the Python
--      importers, which use the service key, so signed-in accounts lose their
--      write rule there.
--   4. The staff list (profiles): a signed-in account reads its own row; the
--      whole list only for active staff. "profiles self update" (photo, mobile)
--      is unchanged.
--   5. Grants: anonymous callers lose every write grant on these tables and
--      their reads of builds, flags, questions and PPI. Nobody signed in keeps
--      TRUNCATE / TRIGGER / REFERENCES / MAINTAIN (row security does not cover
--      TRUNCATE).
--
-- WHO NOTICES
--   Nobody at work: every account is staff, customers never sign in, the
--   website only reads the catalogue, and the desktop already lets only a
--   Builds lead delete a build (app.js btn-delete-ticket). A non-lead pressing
--   Remove in the catalogue editor now sees "Delete failed: NEO_DENIED: Only a
--   Builds lead can remove a part from the catalogue."
--   Someone switched off while still signed in on a PC: that PC's next pull
--   returns no builds, and it drops its local copies as if they were deleted
--   (app.js syncFromCloud); they come back at the next staff sign-in, but
--   edits on that PC that never uploaded are lost. Sign people out before
--   switching them off.
--
-- NOT IN HERE (separate steps)
--   Switching off public sign-up (Supabase dashboard → Authentication); a
--   failed-try counter on the service/RMA tracking lookups; R1's role split.
--
-- Undo: sql/service-v2.22-rollback.sql. Tests: sql/service-v2.22.tests.sql
-- (throwaway database only). Apply as one migration: service_v2_22_lock_open_tables.
-- =============================================================================

begin;

-- ── 1. the delete guard ─────────────────────────────────────────────────────
-- BEFORE DELETE, per row, so the refusal is a sentence. Only API callers
-- (anon / authenticated) are checked: inside a SECURITY DEFINER function
-- current_user is the function's owner, and the importers run as service_role.
-- The sentence comes from the trigger's argument.
create or replace function public._builds_lead_delete_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('anon', 'authenticated')
     and coalesce(public.module_role('qc'), '') <> 'lead' then
    raise exception 'NEO_DENIED: %', tg_argv[0];
  end if;
  return old;
end $$;
revoke all on function public._builds_lead_delete_guard() from public, anon, authenticated;

drop trigger if exists trg_tickets_delete_guard on public.tickets;
create trigger trg_tickets_delete_guard before delete on public.tickets
  for each row execute function public._builds_lead_delete_guard('Only a Builds lead can delete a build.');
drop trigger if exists trg_ticket_flags_delete_guard on public.ticket_flags;
create trigger trg_ticket_flags_delete_guard before delete on public.ticket_flags
  for each row execute function public._builds_lead_delete_guard('Only a Builds lead can delete a flag.');
drop trigger if exists trg_ticket_queries_delete_guard on public.ticket_queries;
create trigger trg_ticket_queries_delete_guard before delete on public.ticket_queries
  for each row execute function public._builds_lead_delete_guard('Only a Builds lead can delete a question.');
drop trigger if exists trg_ticket_ppi_delete_guard on public.ticket_ppi;
create trigger trg_ticket_ppi_delete_guard before delete on public.ticket_ppi
  for each row execute function public._builds_lead_delete_guard('Only a Builds lead can delete a PPI score.');
drop trigger if exists trg_component_prices_delete_guard on public.component_prices;
create trigger trg_component_prices_delete_guard before delete on public.component_prices
  for each row execute function public._builds_lead_delete_guard('Only a Builds lead can remove a part from the catalogue.');

-- ── 2. builds, flags, questions, PPI: active staff ──────────────────────────
-- (select public.is_staff()) is worked out once per statement, not per row.
drop policy if exists "auth all tickets" on public.tickets;
drop policy if exists tickets_staff_read on public.tickets;
drop policy if exists tickets_staff_insert on public.tickets;
drop policy if exists tickets_staff_update on public.tickets;
drop policy if exists tickets_staff_delete on public.tickets;
create policy tickets_staff_read on public.tickets for select to authenticated
  using ((select public.is_staff()));
create policy tickets_staff_insert on public.tickets for insert to authenticated
  with check ((select public.is_staff()));
create policy tickets_staff_update on public.tickets for update to authenticated
  using ((select public.is_staff())) with check ((select public.is_staff()));
create policy tickets_staff_delete on public.tickets for delete to authenticated
  using ((select public.is_staff()));

drop policy if exists tf_read on public.ticket_flags;
drop policy if exists tf_write on public.ticket_flags;
drop policy if exists ticket_flags_staff_read on public.ticket_flags;
drop policy if exists ticket_flags_staff_insert on public.ticket_flags;
drop policy if exists ticket_flags_staff_update on public.ticket_flags;
drop policy if exists ticket_flags_staff_delete on public.ticket_flags;
create policy ticket_flags_staff_read on public.ticket_flags for select to authenticated
  using ((select public.is_staff()));
create policy ticket_flags_staff_insert on public.ticket_flags for insert to authenticated
  with check ((select public.is_staff()));
create policy ticket_flags_staff_update on public.ticket_flags for update to authenticated
  using ((select public.is_staff())) with check ((select public.is_staff()));
create policy ticket_flags_staff_delete on public.ticket_flags for delete to authenticated
  using ((select public.is_staff()));

drop policy if exists "auth all ticket_queries" on public.ticket_queries;
drop policy if exists ticket_queries_staff_read on public.ticket_queries;
drop policy if exists ticket_queries_staff_insert on public.ticket_queries;
drop policy if exists ticket_queries_staff_update on public.ticket_queries;
drop policy if exists ticket_queries_staff_delete on public.ticket_queries;
create policy ticket_queries_staff_read on public.ticket_queries for select to authenticated
  using ((select public.is_staff()));
create policy ticket_queries_staff_insert on public.ticket_queries for insert to authenticated
  with check ((select public.is_staff()));
create policy ticket_queries_staff_update on public.ticket_queries for update to authenticated
  using ((select public.is_staff())) with check ((select public.is_staff()));
create policy ticket_queries_staff_delete on public.ticket_queries for delete to authenticated
  using ((select public.is_staff()));

drop policy if exists "Allow anon read ticket_ppi" on public.ticket_ppi;
drop policy if exists "auth write ticket_ppi" on public.ticket_ppi;
drop policy if exists ticket_ppi_staff_read on public.ticket_ppi;
drop policy if exists ticket_ppi_staff_insert on public.ticket_ppi;
drop policy if exists ticket_ppi_staff_update on public.ticket_ppi;
drop policy if exists ticket_ppi_staff_delete on public.ticket_ppi;
create policy ticket_ppi_staff_read on public.ticket_ppi for select to authenticated
  using ((select public.is_staff()));
create policy ticket_ppi_staff_insert on public.ticket_ppi for insert to authenticated
  with check ((select public.is_staff()));
create policy ticket_ppi_staff_update on public.ticket_ppi for update to authenticated
  using ((select public.is_staff())) with check ((select public.is_staff()));
create policy ticket_ppi_staff_delete on public.ticket_ppi for delete to authenticated
  using ((select public.is_staff()));

-- ── 3. the parts catalogue ──────────────────────────────────────────────────
-- Reads stay open ("Allow anon read …" are left as they are). Writes: active
-- staff on component_prices; nobody signed in on the three importer tables.
drop policy if exists "auth write component_prices" on public.component_prices;
drop policy if exists component_prices_staff_insert on public.component_prices;
drop policy if exists component_prices_staff_update on public.component_prices;
drop policy if exists component_prices_staff_delete on public.component_prices;
create policy component_prices_staff_insert on public.component_prices for insert to authenticated
  with check ((select public.is_staff()));
create policy component_prices_staff_update on public.component_prices for update to authenticated
  using ((select public.is_staff())) with check ((select public.is_staff()));
create policy component_prices_staff_delete on public.component_prices for delete to authenticated
  using ((select public.is_staff()));

drop policy if exists "auth write price_history" on public.price_history;
drop policy if exists "auth write component_performance" on public.component_performance;
-- sku_aliases: the anon-only read becomes a read for everyone (signed-in
-- callers read it through "auth all" today), and the write rule goes.
drop policy if exists "auth all sku_aliases" on public.sku_aliases;
drop policy if exists "anon read sku_aliases" on public.sku_aliases;
drop policy if exists sku_aliases_read on public.sku_aliases;
create policy sku_aliases_read on public.sku_aliases for select to public using (true);

-- ── 4. the staff list ───────────────────────────────────────────────────────
-- is_staff() is SECURITY DEFINER, owned by postgres (BYPASSRLS), so calling
-- it from a profiles policy does not recurse.
drop policy if exists "auth read profiles" on public.profiles;
drop policy if exists "profiles staff read" on public.profiles;
drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select public.is_staff()));

-- ── 5. grants ───────────────────────────────────────────────────────────────
revoke insert, update, delete, truncate, references, trigger, maintain
  on public.tickets, public.ticket_flags, public.ticket_queries, public.ticket_ppi,
     public.component_prices, public.price_history, public.component_performance,
     public.sku_aliases
  from anon;
revoke select
  on public.tickets, public.ticket_flags, public.ticket_queries, public.ticket_ppi
  from anon;
revoke truncate, references, trigger, maintain
  on public.tickets, public.ticket_flags, public.ticket_queries, public.ticket_ppi,
     public.component_prices, public.price_history, public.component_performance,
     public.sku_aliases, public.profiles
  from authenticated;
revoke insert, update, delete
  on public.price_history, public.component_performance, public.sku_aliases
  from authenticated;

commit;
