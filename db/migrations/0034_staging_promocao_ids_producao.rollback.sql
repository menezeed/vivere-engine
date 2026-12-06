-- Rollback 0034 — STAGING: retira as colunas promoted_prod_*_id (as da 0016 ficam intactas).
-- Antes de reverter, confirmar que nenhuma linha tem promoted_prod_*_id preenchido
-- (senão perde-se a ligação a uma publicação real na produção).
begin;
alter table staging.activities_staging drop column if exists promoted_prod_activity_id;
alter table staging.venues_staging     drop column if exists promoted_prod_venue_id;
commit;
