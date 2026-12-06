-- Rollback 0035 — PRODUÇÃO: retira o papel do publicador (mesma janela).
-- Políticas → privilégios → pertença do authenticator → papel. Não toca em dados.
begin;
drop policy "Engine publica actividades do Engine" on public.activities;
drop policy "Engine actualiza actividades do Engine" on public.activities;
drop policy "Engine publica venues do Engine" on public.venues;
drop policy "Engine actualiza venues do Engine" on public.venues;
revoke all on public.activities, public.venues from vivere_engine_publisher;
revoke usage on schema public from vivere_engine_publisher;
revoke vivere_engine_publisher from authenticator;
drop role vivere_engine_publisher;
commit;
