-- Rollback 0037 — removes next_session_confirmed and active_activities_v2; restores the 0029 active_activities.
-- Run ONLY after vivere-discovery-hub db/unconfirmed-next-session.rollback.sql (the Hub function must no longer write
-- the column) and with no unconfirmed row left: the restored view has no flag, so every installed app version would
-- compute an unconfirmed fortnightly row as weekly. Archive such rows, or set their confirmed start date, first.
-- The 0029 comment on active_activities is restored. Columns, security_invoker and ACL of active_activities are kept
-- (CREATE OR REPLACE VIEW).
begin;

do $pre$
begin
  if current_user <> 'postgres' then raise exception '0037 rollback: run as postgres (current_user %)', current_user; end if;
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'activities'
                 and column_name = 'next_session_confirmed') then
    raise exception '0037 rollback: next_session_confirmed does not exist — nothing to roll back';
  end if;
  if exists (select 1 from public.activities where not next_session_confirmed) then
    raise exception '0037 rollback: % activity(ies) have an unconfirmed next session; archive them or confirm their start date first — not changed',
      (select count(*) from public.activities where not next_session_confirmed);
  end if;
  if pg_catalog.to_regprocedure('public.vivere_hub_publication(text,jsonb)') is not null then
    if position('next_session_confirmed' in pg_catalog.pg_get_functiondef(pg_catalog.to_regprocedure('public.vivere_hub_publication(text,jsonb)'))) > 0 then
      raise exception '0037 rollback: the Discovery Hub publication still writes next_session_confirmed; run db/unconfirmed-next-session.rollback.sql first — not changed';
    end if;
  end if;
end
$pre$;

drop view public.active_activities_v2;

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
          and start_date >= (current_timestamp at time zone 'America/Sao_Paulo')::date);
comment on view public.active_activities is
  'Actividades activas para o app. Filtro pela data civil de America/Sao_Paulo (0029); colunas e ACL do baseline 0000.';

drop trigger activities_anchor_confirms_session on public.activities;
drop function public.activities_anchor_confirms_session();
alter table public.activities drop constraint activities_unconfirmed_has_pattern;
alter table public.activities drop column next_session_confirmed;

commit;
