-- Undo server v2.31 (tickets raised on the website). Tickets already raised
-- stay as ordinary tickets; only the "from the website" marks go.
drop policy if exists svcmedia_web_insert on storage.objects;
drop function if exists public.web_request_settle(text, text, boolean);
drop function if exists public.web_photo_done(text);
drop function if exists public.web_photo_ok(text);
drop function if exists public.web_request(jsonb);
drop function if exists public._web_answer(bigint);
drop function if exists public._web_line(jsonb, text, int, text);
drop function if exists public._web_net();
drop table if exists public.web_request_photos;
drop table if exists public.web_requests;
drop table if exists public.web_request_settings;
alter table public.service_jobs drop column if exists web_state, drop column if exists web_by, drop column if exists web_at;
alter table public.rma_cases drop column if exists web_state, drop column if exists web_by, drop column if exists web_at;
