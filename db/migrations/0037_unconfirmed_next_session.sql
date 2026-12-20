-- ============================================================
-- Migration 0037 — Activities with a known pattern whose next session is not confirmed
--
-- STATUS: PROPOSED, NOT APPLIED in any environment. Prepared with the Discovery Hub change "partially confirmed
-- schedules" (vivere-discovery-hub db/unconfirmed-next-session.sql). Application requires its own authorisation,
-- a backup ≤ 24 h and the rehearsal on a disposable copy (the Hub's isolated catalogue runs this file in its tests).
--
-- WHY
-- Organisers often publish a pattern without a dated session: "Alternate Fridays from 1pm". The catalogue could only
-- store such a fortnightly activity with a start_date (the anchor of the alternating weeks). Published without one,
-- every app version computes it as EVERY week (Today, reminders, onboarding), which is wrong.
--
-- CHANGE
--   1. public.activities.next_session_confirmed boolean NOT NULL DEFAULT true. false = the pattern (type, weekdays,
--      time) is known but the next session is not: apps list the activity, with "Please confirm the next session with
--      the organiser", and generate no occurrence, reminder or date-specific result from it.
--      Constraint: an unconfirmed row has a weekly, biweekly, monthly or monthly_nth pattern with days and a time.
--      Every existing row stays true (metadata-only column add; no rewrite, no data change).
--   2. public.active_activities (read by every installed app version): unchanged projection and filter, plus
--      "and next_session_confirmed". Versions that cannot read the flag never see an unconfirmed row, so they can never
--      turn it into a weekly activity.
--   3. public.active_activities_v2 (read by app versions that understand the flag): the same rows as the 0029 view,
--      unconfirmed ones included, with the same projection plus next_session_confirmed. security_invoker, SELECT only
--      to anon and authenticated (least privilege; active_activities keeps its own ACL, CREATE OR REPLACE preserves it).
--   4. Trigger activities_anchor_confirms_session (BEFORE INSERT/UPDATE): a fortnightly row with a start_date (its
--      anchor, a confirmed session) is always confirmed, whoever sets the date.
--   No existing trigger, policy, function, grant on tables, or row is changed.
--
-- PRECONDITIONS (abort before any change)
--   P1 run as postgres; P2 the column and active_activities_v2 do not exist; P3 active_activities is the 0029 view
--   exactly (normalised definition), security_invoker, reading only public.activities; P4 column types as expected.
-- POST-VERIFICATION: both view definitions as below, security_invoker on both, active_activities ACL and owner unchanged,
--   constraint validated, no unconfirmed row.
-- ORDER: this migration → vivere-discovery-hub db/unconfirmed-next-session.sql (the Hub may then publish unconfirmed
--   rows) → Admin and app releases (they detect the column/view and work without it).
-- ROLLBACK: 0037_unconfirmed_next_session.rollback.sql, only AFTER db/unconfirmed-next-session.rollback.sql and with no
--   unconfirmed row left (it refuses otherwise: restoring the old view would show them as weekly).
-- DEPENDENCY: the 0029 rollback (frozen, no precondition) recreates active_activities WITHOUT the 0037 filter. While 0037
--   is installed, roll 0037 back first; never run the 0029 rollback on its own.
-- ============================================================
begin;

do $pre$
declare
  c_0029 constant text := 'SELECT id, title, description, category, venue_id, schedule, price, is_free, imagem_url, is_sponsored, created_at, start_date, end_date, recurrence_type, recurrence_days, recurrence_time, phone, url, interested_count FROM activities WHERE (((end_date IS NULL) OR (end_date >= ((CURRENT_TIMESTAMP AT TIME ZONE ''America/Sao_Paulo''::text))::date)) AND (((recurrence_type IS NOT NULL) AND (recurrence_type <> ''none''::text)) OR ((recurrence_type = ''none''::text) AND (start_date >= ((CURRENT_TIMESTAMP AT TIME ZONE ''America/Sao_Paulo''::text))::date))));';
  v_def text;
begin
  if current_user <> 'postgres' then raise exception '0037 P1: run as postgres (current_user %)', current_user; end if;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'activities'
             and column_name = 'next_session_confirmed') then
    raise exception '0037 P2: public.activities.next_session_confirmed already exists — not changed';
  end if;
  if pg_catalog.to_regclass('public.active_activities_v2') is not null then
    raise exception '0037 P2: public.active_activities_v2 already exists — not changed';
  end if;
  if pg_catalog.to_regclass('public.active_activities') is null
     or not coalesce((select 'security_invoker=true' = any(c.reloptions) from pg_catalog.pg_class c where c.oid = 'public.active_activities'::regclass), false) then
    raise exception '0037 P3: public.active_activities missing or not security_invoker — not changed';
  end if;
  v_def := pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.pg_get_viewdef('public.active_activities'::regclass), '[[:space:]]+', ' ', 'g'));
  if v_def is distinct from c_0029 then
    raise exception '0037 P3: active_activities differs from the 0029 view — not changed. Current: %', v_def;
  end if;
  if exists (select 1 from pg_catalog.pg_depend d join pg_catalog.pg_rewrite r on r.oid = d.objid
              where r.ev_class = 'public.active_activities'::regclass and d.classid = 'pg_catalog.pg_rewrite'::regclass
                and d.refclassid = 'pg_catalog.pg_class'::regclass
                and d.refobjid not in ('public.activities'::regclass, 'public.active_activities'::regclass)) then
    raise exception '0037 P3: active_activities reads a relation other than public.activities — not changed';
  end if;
  if (select string_agg(column_name || ':' || data_type, ',' order by column_name) from information_schema.columns
       where table_schema = 'public' and table_name = 'activities' and column_name in ('recurrence_days', 'recurrence_time', 'recurrence_type'))
     is distinct from 'recurrence_days:ARRAY,recurrence_time:text,recurrence_type:text' then
    raise exception '0037 P4: unexpected recurrence column types — not changed';
  end if;
  drop table if exists pg_temp._m0037_pre;
  create temp table _m0037_pre on commit drop as
    select c.relacl::text as acl, c.relowner::regrole::text as owner from pg_catalog.pg_class c where c.oid = 'public.active_activities'::regclass;
end
$pre$;

alter table public.activities add column next_session_confirmed boolean not null default true;
comment on column public.activities.next_session_confirmed is
  'false: the recurrence pattern is known but the next session is not (apps show "Please confirm the next session with the organiser" and generate no occurrence). 0037.';
alter table public.activities add constraint activities_unconfirmed_has_pattern check (
  next_session_confirmed
  or (recurrence_type in ('weekly', 'biweekly', 'monthly', 'monthly_nth')
      and coalesce(cardinality(recurrence_days), 0) > 0 and recurrence_time is not null)) not valid;
alter table public.activities validate constraint activities_unconfirmed_has_pattern;

-- A fortnightly activity's start_date is its anchor: a confirmed session. Whoever sets it (Admin of any version, the Hub,
-- the SQL editor) also confirms the next session, so a verified date always clears the unconfirmed status.
create function public.activities_anchor_confirms_session() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.recurrence_type = 'biweekly' and new.start_date is not null and not new.next_session_confirmed then
    new.next_session_confirmed := true;
  end if;
  return new;
end
$$;
revoke all on function public.activities_anchor_confirms_session() from public, anon, authenticated;
create trigger activities_anchor_confirms_session before insert or update of start_date, recurrence_type, next_session_confirmed
  on public.activities for each row execute function public.activities_anchor_confirms_session();

-- Installed app versions: unchanged, without unconfirmed rows.
create or replace view public.active_activities
with (security_invoker = true)
as
select id, title, description, category, venue_id, schedule, price,
  is_free, imagem_url, is_sponsored, created_at, start_date, end_date,
  recurrence_type, recurrence_days, recurrence_time, phone, url,
  interested_count
from public.activities
where (end_date is null
       or end_date >= (current_timestamp at time zone 'America/Sao_Paulo')::date)
  and (recurrence_type is not null and recurrence_type <> 'none'
       or recurrence_type = 'none'
          and start_date >= (current_timestamp at time zone 'America/Sao_Paulo')::date)
  and next_session_confirmed;
comment on view public.active_activities is
  'Actividades activas para o app. Filtro pela data civil de America/Sao_Paulo (0029); colunas e ACL do baseline 0000. Sem próxima sessão por confirmar (0037: ver active_activities_v2).';

-- App versions that read next_session_confirmed.
create view public.active_activities_v2
with (security_invoker = true)
as
select id, title, description, category, venue_id, schedule, price,
  is_free, imagem_url, is_sponsored, created_at, start_date, end_date,
  recurrence_type, recurrence_days, recurrence_time, phone, url,
  interested_count, next_session_confirmed
from public.activities
where (end_date is null
       or end_date >= (current_timestamp at time zone 'America/Sao_Paulo')::date)
  and (recurrence_type is not null and recurrence_type <> 'none'
       or recurrence_type = 'none'
          and start_date >= (current_timestamp at time zone 'America/Sao_Paulo')::date);
revoke all on public.active_activities_v2 from public, anon, authenticated;
grant select on public.active_activities_v2 to anon, authenticated;
comment on view public.active_activities_v2 is
  'Actividades activas para o app, incluindo as de próxima sessão por confirmar (next_session_confirmed = false). 0037.';

do $post$
declare
  c_new constant text := 'SELECT id, title, description, category, venue_id, schedule, price, is_free, imagem_url, is_sponsored, created_at, start_date, end_date, recurrence_type, recurrence_days, recurrence_time, phone, url, interested_count FROM activities WHERE (((end_date IS NULL) OR (end_date >= ((CURRENT_TIMESTAMP AT TIME ZONE ''America/Sao_Paulo''::text))::date)) AND (((recurrence_type IS NOT NULL) AND (recurrence_type <> ''none''::text)) OR ((recurrence_type = ''none''::text) AND (start_date >= ((CURRENT_TIMESTAMP AT TIME ZONE ''America/Sao_Paulo''::text))::date))) AND next_session_confirmed);';
  c_v2 constant text := 'SELECT id, title, description, category, venue_id, schedule, price, is_free, imagem_url, is_sponsored, created_at, start_date, end_date, recurrence_type, recurrence_days, recurrence_time, phone, url, interested_count, next_session_confirmed FROM activities WHERE (((end_date IS NULL) OR (end_date >= ((CURRENT_TIMESTAMP AT TIME ZONE ''America/Sao_Paulo''::text))::date)) AND (((recurrence_type IS NOT NULL) AND (recurrence_type <> ''none''::text)) OR ((recurrence_type = ''none''::text) AND (start_date >= ((CURRENT_TIMESTAMP AT TIME ZONE ''America/Sao_Paulo''::text))::date))));';
  norm text;
begin
  norm := pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.pg_get_viewdef('public.active_activities'::regclass), '[[:space:]]+', ' ', 'g'));
  if norm is distinct from c_new then raise exception '0037 post: active_activities definition unexpected: %', norm; end if;
  norm := pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.pg_get_viewdef('public.active_activities_v2'::regclass), '[[:space:]]+', ' ', 'g'));
  if norm is distinct from c_v2 then raise exception '0037 post: active_activities_v2 definition unexpected: %', norm; end if;
  if not coalesce((select 'security_invoker=true' = any(c.reloptions) from pg_catalog.pg_class c where c.oid = 'public.active_activities'::regclass), false)
     or not coalesce((select 'security_invoker=true' = any(c.reloptions) from pg_catalog.pg_class c where c.oid = 'public.active_activities_v2'::regclass), false) then
    raise exception '0037 post: security_invoker missing';
  end if;
  if (select c.relacl::text || '|' || c.relowner::regrole::text from pg_catalog.pg_class c where c.oid = 'public.active_activities'::regclass)
     is distinct from (select acl || '|' || owner from pg_temp._m0037_pre) then
    raise exception '0037 post: active_activities ACL or owner changed';
  end if;
  if exists (select 1 from public.activities where not next_session_confirmed) then raise exception '0037 post: unexpected unconfirmed rows'; end if;
  if not exists (select 1 from pg_catalog.pg_trigger where tgrelid = 'public.activities'::regclass and tgname = 'activities_anchor_confirms_session' and tgenabled = 'O') then
    raise exception '0037 post: trigger activities_anchor_confirms_session missing';
  end if;
end
$post$;

commit;
