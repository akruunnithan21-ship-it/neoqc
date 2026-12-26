-- Undo server v2.32: the server says "Desktop PC" again.
create or replace function public._item_kind_label(p text)
returns text language sql immutable set search_path = public as $$
  select case p
    when 'pc' then 'Desktop PC' when 'laptop' then 'Laptop' when 'gpu' then 'Graphics card'
    when 'psu' then 'Power supply' when 'ram' then 'RAM' when 'ssd' then 'SSD' when 'hdd' then 'Hard drive'
    when 'motherboard' then 'Motherboard' when 'cpu' then 'Processor' when 'cooler' then 'Cooler'
    when 'monitor' then 'Monitor' when 'peripheral' then 'Peripheral' else 'Part' end
$$;
do $do$
declare v_def text := pg_get_functiondef('public.web_request(jsonb)'::regprocedure);
begin
  execute replace(v_def, $q$when 'pc' then 'PC'$q$, $q$when 'pc' then 'Desktop PC'$q$);
end $do$;
