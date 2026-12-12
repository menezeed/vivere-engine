-- ============================================================
-- Migration 0036 — Discovery Hub publisher: narrow exception in guard_activities_update
--
-- STATUS: PROPOSED, NOT APPLIED in any environment. Prepared locally for the Discovery Hub direct
-- publication remediation (reports/direct-publication/REMEDIATION_REPORT.md in vivere-discovery-hub).
-- Application requires its own authorisation, a backup ≤ 24 h, and the rehearsal on a disposable copy.
--
-- WHY
-- The 0020 trigger guard_activities_update (BEFORE UPDATE ON public.activities) lets a session change more
-- than interested_count only when auth.role() = 'service_role' or the JWT has app_metadata.role = 'admin'.
-- public.vivere_hub_publication is SECURITY DEFINER, but auth.role() still reads the caller's JWT
-- ('vivere_hub_publisher'), so every Hub UPDATE (re-publish, archive, reactivation) is refused. Inserts are
-- not affected (the trigger is UPDATE only).
--
-- CHANGE (one branch added; everything else in the function is the 0020 text, byte for byte)
-- When auth.role() = 'vivere_hub_publisher':
--   * accepted only if ALL hold: the transaction flag vivere.hub_publication = 'on' (set only by
--     public.vivere_hub_publication); old and new product_key = 'discovery_hub'; old and new
--     engine_activity_id is null; id, source_key, created_at, is_sponsored and interested_count unchanged;
--     and the row is linked in vivere_hub_private.links;
--   * otherwise the update is REFUSED (stricter than 0020 for this role, which could otherwise change
--     interested_count; the role has no table privileges anyway).
-- service_role, admin JWT, anon and authenticated behave exactly as in 0020.
--
-- SECURITY
--   * vivere_hub_publisher has no privilege on public.activities (checked below); it reaches the table only
--     through public.vivere_hub_publication, which enforces Hub ownership and the link.
--   * The flag is transaction-local; PostgREST does not expose set_config to API callers.
--   * No grant, policy, RLS setting, trigger definition or data is changed.
--
-- PRECONDITIONS (abort before any change)
--   P1 run as postgres; P2 trigger and function identical to 0020 (same checks as the 0026 precheck,
--   normalised body md5 0907e30220725862edb3497a9b42bb98); P3 Discovery Hub publication installed first
--   (role vivere_hub_publisher, vivere_hub_private.links, public.vivere_hub_publication); P4 the Hub role
--   holds no privilege on public.activities; P5 RLS enabled on public.activities.
-- POST-VERIFICATION: function body md5 = 0036 value, SECURITY DEFINER, owner postgres, trigger unchanged.
-- ORDER: vivere-discovery-hub db/hub-publication.sql → this migration.
-- ROLLBACK: 0036_discovery_hub_publisher_guard.rollback.sql (restores the 0020 body). Roll this back
-- BEFORE db/hub-publication.uninstall.sql.
-- ============================================================

begin;

do $pre$
begin
  if current_user <> 'postgres' then
    raise exception '0036 aborted (P1; nothing changed): run as postgres';
  end if;
  if not exists (select 1 from pg_catalog.pg_trigger tg
                 where tg.tgrelid = pg_catalog.to_regclass('public.activities')
                   and tg.tgname = 'guard_activities_update'
                   and tg.tgenabled = 'O' and tg.tgtype = 19
                   and tg.tgfoid = pg_catalog.to_regprocedure('public.guard_activities_update()')
                   and tg.tgnargs = 0 and tg.tgqual is null and tg.tgattr::text = '') then
    raise exception '0036 aborted (P2; nothing changed): trigger guard_activities_update missing, disabled or different from 0020';
  end if;
  if not exists (select 1 from pg_catalog.pg_proc f
                 where f.oid = pg_catalog.to_regprocedure('public.guard_activities_update()')
                   and f.prosecdef and pg_catalog.pg_get_userbyid(f.proowner) = 'postgres'
                   and pg_catalog.md5(pg_catalog.btrim(pg_catalog.regexp_replace(f.prosrc, '\s+', ' ', 'g')))
                       = '0907e30220725862edb3497a9b42bb98') then
    raise exception '0036 aborted (P2; nothing changed): function guard_activities_update differs from 0020';
  end if;
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'vivere_hub_publisher')
     or pg_catalog.to_regclass('vivere_hub_private.links') is null
     or pg_catalog.to_regprocedure('public.vivere_hub_publication(text,jsonb)') is null then
    raise exception '0036 aborted (P3; nothing changed): apply vivere-discovery-hub db/hub-publication.sql first';
  end if;
  if pg_catalog.has_table_privilege('vivere_hub_publisher', 'public.activities', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     or pg_catalog.has_any_column_privilege('vivere_hub_publisher', 'public.activities', 'SELECT,INSERT,UPDATE,REFERENCES') then
    raise exception '0036 aborted (P4; nothing changed): vivere_hub_publisher holds privileges on public.activities';
  end if;
  if not exists (select 1 from pg_catalog.pg_class c where c.oid = pg_catalog.to_regclass('public.activities') and c.relrowsecurity) then
    raise exception '0036 aborted (P5; nothing changed): RLS disabled on public.activities';
  end if;
end
$pre$;

create or replace function public.guard_activities_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  old_without_count jsonb;
  new_without_count jsonb;
  effective_old_count integer;
  delta integer;
begin
  if auth.role() = 'service_role' then
    return new;
  end if;

  if (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin' then
    return new;
  end if;

  -- 0036: Discovery Hub publication. Accepted only inside public.vivere_hub_publication (which sets the
  -- transaction-local flag below), only for a row the Hub created and linked, and never changing the row's
  -- identity, ownership, sponsorship or interest counter. Any other update by the Hub role is refused.
  if auth.role() = 'vivere_hub_publisher' then
    if current_setting('vivere.hub_publication', true) = 'on'
       and old.product_key = 'discovery_hub' and new.product_key = 'discovery_hub'
       and old.engine_activity_id is null and new.engine_activity_id is null
       and new.id = old.id
       and new.source_key is not distinct from old.source_key
       and new.created_at is not distinct from old.created_at
       and new.is_sponsored is not distinct from old.is_sponsored
       and new.interested_count is not distinct from old.interested_count
       and exists (select 1 from vivere_hub_private.links l where l.activity_id = old.id) then
      return new;
    end if;
    raise exception 'Discovery Hub may only update its own linked activities through vivere_hub_publication';
  end if;

  old_without_count := to_jsonb(old) - 'interested_count';
  new_without_count := to_jsonb(new) - 'interested_count';

  if old_without_count is distinct from new_without_count then
    raise exception 'Apenas interested_count pode ser alterado por esta sessão';
  end if;

  if new.interested_count is null then
    raise exception 'interested_count não pode ficar NULL';
  end if;

  effective_old_count := coalesce(old.interested_count, 0);
  delta := new.interested_count - effective_old_count;

  if delta not in (-1, 0, 1) then
    raise exception 'interested_count só pode variar em exactamente +1, -1, ou manter-se';
  end if;

  if new.interested_count < 0 then
    raise exception 'interested_count nunca pode ficar negativo';
  end if;

  return new;
end;
$$;

revoke all on function public.guard_activities_update() from public;
revoke all on function public.guard_activities_update() from anon, authenticated;

do $post$
begin
  if not exists (select 1 from pg_catalog.pg_proc f
                 where f.oid = pg_catalog.to_regprocedure('public.guard_activities_update()')
                   and f.prosecdef and pg_catalog.pg_get_userbyid(f.proowner) = 'postgres'
                   and pg_catalog.md5(pg_catalog.btrim(pg_catalog.regexp_replace(f.prosrc, '\s+', ' ', 'g')))
                       = 'e0b9dfef3071e783d9e7509c8b79e866') then
    raise exception '0036 post-verification failed: function body, owner or SECURITY DEFINER differ (transaction rolled back)';
  end if;
  if not exists (select 1 from pg_catalog.pg_trigger tg
                 where tg.tgrelid = pg_catalog.to_regclass('public.activities')
                   and tg.tgname = 'guard_activities_update' and tg.tgenabled = 'O' and tg.tgtype = 19
                   and tg.tgfoid = pg_catalog.to_regprocedure('public.guard_activities_update()')) then
    raise exception '0036 post-verification failed: trigger changed (transaction rolled back)';
  end if;
end
$post$;

commit;
