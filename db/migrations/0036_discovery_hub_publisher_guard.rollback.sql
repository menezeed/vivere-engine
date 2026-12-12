-- ============================================================
-- Rollback 0036 — restores guard_activities_update to the 0020 text, byte for byte.
--
-- STATUS: PROPOSED, NOT EXECUTED in any environment.
-- EFFECT: the Discovery Hub can again only INSERT (first publication); every Hub update, archive and
-- reactivation is refused by the guard. Run hub-publication.rollback.sql (access revocation) first or
-- together, so the Hub stops calling the catalogue.
-- PRECONDITION: the function is exactly the 0036 text (normalised body md5 e0b9dfef3071e783d9e7509c8b79e866).
-- POST-VERIFICATION: normalised body md5 = 0907e30220725862edb3497a9b42bb98 (the value the 0026 precheck
-- asserts), SECURITY DEFINER, owner postgres; trigger unchanged.
-- ============================================================

begin;

do $pre$
begin
  if current_user <> 'postgres' then
    raise exception '0036 rollback aborted (nothing changed): run as postgres';
  end if;
  if not exists (select 1 from pg_catalog.pg_proc f
                 where f.oid = pg_catalog.to_regprocedure('public.guard_activities_update()')
                   and f.prosecdef and pg_catalog.pg_get_userbyid(f.proowner) = 'postgres'
                   and pg_catalog.md5(pg_catalog.btrim(pg_catalog.regexp_replace(f.prosrc, '\s+', ' ', 'g')))
                       = 'e0b9dfef3071e783d9e7509c8b79e866') then
    raise exception '0036 rollback aborted (nothing changed): guard_activities_update is not the 0036 version';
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
                       = '0907e30220725862edb3497a9b42bb98') then
    raise exception '0036 rollback post-verification failed: function differs from 0020 (transaction rolled back)';
  end if;
  if not exists (select 1 from pg_catalog.pg_trigger tg
                 where tg.tgrelid = pg_catalog.to_regclass('public.activities')
                   and tg.tgname = 'guard_activities_update' and tg.tgenabled = 'O' and tg.tgtype = 19
                   and tg.tgfoid = pg_catalog.to_regprocedure('public.guard_activities_update()')) then
    raise exception '0036 rollback post-verification failed: trigger changed (transaction rolled back)';
  end if;
end
$post$;

commit;
