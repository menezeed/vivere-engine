-- RASCUNHO — NÃO APLICAR. Não é uma migração numerada; fica fora de db/migrations
-- de propósito. Só pode virar migração por PR autorizado pelo PO, DEPOIS da 0032,
-- numa janela com backup da produção ≤ 24 h e o rollback abaixo testado no staging.
--
-- Objectivo: papel MÍNIMO para o Engine publicar na produção, em vez de service_role.
--   * só public.activities e public.venues (publication_runs/events ficam no staging);
--   * só SELECT + INSERT/UPDATE nas colunas que o publicador escreve
--     (PublicActivityRepository / PublicVenueRepository); sem DELETE, sem TRUNCATE;
--   * só linhas do Engine (source_key/product_key/engine_*); as legadas (engine_activity_id
--     nulo: 43 das 44 linhas lidas a 05/12) e as do admin não são alteráveis por este
--     papel (políticas abaixo).
-- Autenticação do papel: DECISÃO DO PO (ver RICHMOND-PRODUCAO-PRONTIDAO.md §8).

begin;

create role vivere_engine_publisher nologin noinherit;
-- O PostgREST liga-se como authenticator e faz SET ROLE para a claim `role` do JWT.
-- Sem esta pertença, qualquer pedido do publicador falha antes de ler ou escrever.
grant vivere_engine_publisher to authenticator;
grant usage on schema public to vivere_engine_publisher;

grant select on public.activities, public.venues to vivere_engine_publisher;

grant insert (title, description, venue_id, start_date, end_date, recurrence_type, recurrence_days,
              recurrence_time, imagem_url, url, phone, source_key, product_key, engine_status,
              engine_activity_id, last_published_at)
  on public.activities to vivere_engine_publisher;
grant update (title, description, venue_id, start_date, end_date, recurrence_type, recurrence_days,
              recurrence_time, imagem_url, url, phone, engine_status, last_published_at)
  on public.activities to vivere_engine_publisher;

grant insert (name, address, lat, lng, website, opening_hours, image_url, phone, source_key,
              product_key, engine_status, engine_venue_id, last_published_at)
  on public.venues to vivere_engine_publisher;
grant update (name, address, lat, lng, website, opening_hours, image_url, phone, engine_status,
              last_published_at)
  on public.venues to vivere_engine_publisher;

-- Políticas (alteração de RLS: exige autorização explícita do PO).
create policy "Engine publica actividades do Engine" on public.activities
  for insert to vivere_engine_publisher
  with check (engine_activity_id is not null and product_key is not null and source_key is not null);
create policy "Engine actualiza actividades do Engine" on public.activities
  for update to vivere_engine_publisher
  using (engine_activity_id is not null) with check (engine_activity_id is not null);
create policy "Engine publica venues do Engine" on public.venues
  for insert to vivere_engine_publisher
  with check (engine_venue_id is not null and product_key is not null);
create policy "Engine actualiza venues do Engine" on public.venues
  for update to vivere_engine_publisher
  using (engine_venue_id is not null) with check (engine_venue_id is not null);

commit;

-- ROLLBACK (mesma janela):
-- begin;
-- drop policy "Engine publica actividades do Engine" on public.activities;
-- drop policy "Engine actualiza actividades do Engine" on public.activities;
-- drop policy "Engine publica venues do Engine" on public.venues;
-- drop policy "Engine actualiza venues do Engine" on public.venues;
-- revoke all on public.activities, public.venues from vivere_engine_publisher;
-- revoke usage on schema public from vivere_engine_publisher;
-- revoke vivere_engine_publisher from authenticator;
-- drop role vivere_engine_publisher;
-- commit;
--
-- VERIFICAÇÃO (só leitura, depois de aplicar): has_table_privilege('vivere_engine_publisher',
-- 'public.activities', 'DELETE') = false; o mesmo para TRUNCATE; anon continua só com SELECT;
-- pg_has_role('authenticator', 'vivere_engine_publisher', 'MEMBER') = true.
