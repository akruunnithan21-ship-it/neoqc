-- ════════════════════════════════════════════════════════════════════════════
--  Undo server v2.15 (sql/service-v2.15.sql): drops care_log() and the customer
--  contact log. THIS DELETES EVERY LOGGED CONTACT; export the table first if
--  they matter. Nothing else is touched, and the app keeps working: the
--  Customer desk shows that the log is not on the server.
-- ════════════════════════════════════════════════════════════════════════════
begin;
drop function if exists public.care_log(jsonb);
drop table if exists public.customer_contacts;   -- also leaves the realtime publication
commit;
