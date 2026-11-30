-- ════════════════════════════════════════════════════════════════════════════
--  Undo server v2.16 (sql/service-v2.16.sql): drops care_ask(), care_answer()
--  and the questions on repairs and warranty parts. THIS DELETES THEM. Builds'
--  questions (ticket_queries) are not touched, and the app keeps working: the
--  Customers screen falls back to a staff note on the ticket.
-- ════════════════════════════════════════════════════════════════════════════
begin;
drop function if exists public.care_answer(bigint, text, boolean);
drop function if exists public.care_ask(jsonb);
drop table if exists public.customer_questions;   -- also leaves the realtime publication
commit;
