-- ════════════════════════════════════════════════════════════════════════════
--  Neo Service server v2.32 — a PC is called "PC", not "Desktop PC".
--  (v2.26 stays reserved for the approved, not-yet-written "who may do what"
--  rules.)
--
--  Owner, 26 Dec 2026: "there is only an option for desktop pc, change the
--  wording to pc". The site says "PC" (shared/service-status.js); these are the
--  two places the server words it: the list used in messages and histories,
--  and the name web_request gives the item on a new website ticket. Tickets
--  already raised keep the name they have.
--
--  One word inside web_request changes and nothing else, so the live function
--  is edited in place (its grants stay). Safe to run twice.
--  Rollback: sql/service-v2.32-rollback.sql. Tests: sql/service-v2.32.tests.sql.
-- ════════════════════════════════════════════════════════════════════════════
create or replace function public._item_kind_label(p text)
returns text language sql immutable set search_path = public as $$
  select case p
    when 'pc' then 'PC' when 'laptop' then 'Laptop' when 'gpu' then 'Graphics card'
    when 'psu' then 'Power supply' when 'ram' then 'RAM' when 'ssd' then 'SSD' when 'hdd' then 'Hard drive'
    when 'motherboard' then 'Motherboard' when 'cpu' then 'Processor' when 'cooler' then 'Cooler'
    when 'monitor' then 'Monitor' when 'peripheral' then 'Peripheral' else 'Part' end
$$;

do $do$
declare
  v_def text := pg_get_functiondef('public.web_request(jsonb)'::regprocedure);
  v_old constant text := $q$when 'pc' then 'Desktop PC'$q$;
  v_new constant text := $q$when 'pc' then 'PC'$q$;
begin
  if position(v_new in v_def) > 0 and position(v_old in v_def) = 0 then return; end if;
  if (length(v_def) - length(replace(v_def, v_old, ''))) <> length(v_old) then
    raise exception 'v2.32: web_request is not the v2.31 one, nothing changed';
  end if;
  execute replace(v_def, v_old, v_new);
end $do$;
