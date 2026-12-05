-- Undo server v2.20 (build notes, app crash reports, the activity log). The
-- notes, crash reports and activity are lost: copy them out first if they matter.
begin;
drop function if exists public.app_activity_pcs();
drop function if exists public.app_activity_list(jsonb);
drop function if exists public.app_activity_add(jsonb);
drop function if exists public._neo_ts_or_null(text);
drop table if exists public.app_activity;
drop function if exists public.app_crash_reports_list(integer);
drop function if exists public.app_crash_report(jsonb);
drop table if exists public.app_crash_reports;
drop function if exists public.build_note_delete(bigint);
drop function if exists public.build_note_add(text, text);
drop function if exists public.build_notes_for(text);
drop table if exists public.build_notes;
commit;
