-- RASCUNHO — NÃO APLICAR. Só staging. Necessário apenas se o PO escolher o
-- publicador ENTRE PROJECTOS (ler staging, escrever produção).
--
-- Problema: a 0016 liga staging.*.promoted_*_id por FOREIGN KEY a public.activities /
-- public.venues DO MESMO projecto. Com escrita na produção, o id público é da
-- produção e a FK do staging recusaria o linkToStaging.
-- Proposta: colunas próprias, sem FK, para o id na produção; as da 0016 ficam
-- intactas (continuam válidas para a publicação no staging).

begin;
alter table staging.activities_staging add column if not exists promoted_prod_activity_id uuid;
alter table staging.venues_staging     add column if not exists promoted_prod_venue_id uuid;
comment on column staging.activities_staging.promoted_prod_activity_id is
  'id em public.activities da PRODUÇÃO (sem FK: outro projecto). Fonte de verdade: public.activities.engine_activity_id na produção.';
comment on column staging.venues_staging.promoted_prod_venue_id is
  'id em public.venues da PRODUÇÃO (sem FK: outro projecto). Fonte de verdade: public.venues.engine_venue_id na produção.';
commit;

-- ROLLBACK:
-- begin;
-- alter table staging.activities_staging drop column if exists promoted_prod_activity_id;
-- alter table staging.venues_staging     drop column if exists promoted_prod_venue_id;
-- commit;
