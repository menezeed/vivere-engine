-- ============================================================
-- Migration 0034 — STAGING: ligação da promoção entre projectos
-- (antes: docs/operacao/rascunhos/STAGING-ligacao-promocao-entre-projectos.RASCUNHO.sql;
--  promovida na Fase C do RUNBOOK-PRODUCAO-RICHMOND com autorização do PO.)
--
-- ÂMBITO: SÓ STAGING (o esquema staging não existe na produção: lá falha sem alterar nada).
-- Necessária para o publicador ENTRE PROJECTOS (ler staging, escrever produção).
--
-- Problema: a 0016 liga staging.*.promoted_*_id por FOREIGN KEY a public.activities /
-- public.venues DO MESMO projecto. Com escrita na produção, o id público é da
-- produção e a FK do staging recusaria o linkToStaging.
-- Proposta: colunas próprias, sem FK, para o id na produção; as da 0016 ficam
-- intactas (continuam válidas para a publicação no staging).
-- NATUREZA: 2 colunas nullable novas + comentários; sem dados, RLS ou grants.
-- ROLLBACK: 0034_staging_promocao_ids_producao.rollback.sql
-- ============================================================

begin;
alter table staging.activities_staging add column if not exists promoted_prod_activity_id uuid;
alter table staging.venues_staging     add column if not exists promoted_prod_venue_id uuid;
comment on column staging.activities_staging.promoted_prod_activity_id is
  'id em public.activities da PRODUÇÃO (sem FK: outro projecto). Fonte de verdade: public.activities.engine_activity_id na produção.';
comment on column staging.venues_staging.promoted_prod_venue_id is
  'id em public.venues da PRODUÇÃO (sem FK: outro projecto). Fonte de verdade: public.venues.engine_venue_id na produção.';
commit;
