-- ════════════════════════════════════════════════════════════════════════════
--  Rollback of server v2.28 (Neo Probe). Drops the functions, then the tables
--  (their sessions, commands and events go with them). Tickets are untouched:
--  the probe never wrote to them.
-- ════════════════════════════════════════════════════════════════════════════
drop function if exists public.probe_close(uuid);
drop function if exists public.probe_feed(uuid, bigint, bigint[]);
drop function if exists public.probe_send(uuid, text, jsonb);
drop function if exists public.probe_mine();
drop function if exists public.probe_pair(uuid, text);
drop function if exists public.probe_waiting();
drop function if exists public.probe_bye(text);
drop function if exists public.probe_done(text, bigint, jsonb, text);
drop function if exists public.probe_post(text, jsonb);
drop function if exists public.probe_poll(text);
drop function if exists public.probe_hello(jsonb);
drop function if exists public._probe_json(public.probe_sessions);
drop function if exists public._probe_mine_or_lead(public.probe_sessions);
drop function if exists public._probe_can_use();
drop function if exists public._probe_by_token(text);
drop function if exists public._probe_channels();
drop table if exists public.probe_events;
drop table if exists public.probe_commands;
drop table if exists public.probe_sessions;
