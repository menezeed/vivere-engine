# Richmond: prontidão para produção (05/12/2026)

Âmbito: operar Richmond (piloto UK, produto `vivere-60-plus-uk-test`) em produção, com publicação **só depois de revisão humana**. Nada aqui foi executado em produção.

## 1. Estado

| Frente | Estado | Evidência |
|---|---|---|
| Recolha semanal em staging (u3a e curadoria) | **READY**, em operação | Cron de segunda às 08:00 Europe/London (PR #76); run 47461362415: 0 novos, 0 duplicados, 148 em `pending_review`, 0 decisões alteradas |
| Deduplicação contra o catálogo publicado | **Integrada na `main` (PR #77)**; activa quando existir o segredo `PROD_CATALOG_PUBLISHABLE_KEY` | §3 |
| U8 (fuso por região na publicação) | **Integrado na `main` (PR #77)** | §4; testes `u8UkPublication.e2e.test.ts` |
| Caminho de escrita na produção | **Preparado e desactivado** (gates no código, migrações em rascunho) | §8 |
| Publicação UK no app de produção | **BLOCKED** | §6: o caminho de escrita não está activo |
| FiSH | Pendência independente | ICS com HTTP 403 nos runners; termos de reutilização não encontrados |
| Age UK | Pendência independente | Termos (cl. 5) proíbem reutilizar sem consentimento escrito |

## 2. Garantias que não mudam
- **Nada é publicado sem decisão humana:**
  - o publicador só lê `proposal_status = 'promoted'` (`PublishableActivityRepository`);
  - `pending_review`, `approved` (sem promover) e `rejected` nunca são publicados (testes `humanReviewGate` e `u8UkPublication.e2e`).
- **Gate de elegibilidade 60+:** só `confirmed_60plus` pode ser aprovada ou promovida num produto auditado (`ReviewService`, Issue #62).
- **A recolha nunca sobrescreve decisões humanas:**
  - é idempotente (salta o que já está em staging);
  - o checkpoint antes/depois falha com `proposal_status` alterado, linhas removidas ou duplicados.
- **A deduplicação só sinaliza:**
  - os níveis `confirmado` e `provavel` retêm a inserção na FiSH e na curadoria, como antes;
  - o relatório conta confirmados, prováveis, incertos e fontes não verificadas;
  - nada é apagado nem rejeitado automaticamente.

## 3. Deduplicação staging ↔ catálogo público (menor privilégio)
- **Acesso:** SÓ LEITURA com a chave **publishable/anon** da produção, a mesma que a app pública usa.
  - As políticas `Leitura pública de atividades/venues` (0020, `using (true)`) dão SELECT a `anon`.
  - Não é precisa nenhuma credencial administrativa. A `service_role` de produção não é pedida nem usada.
- **Código:** reutiliza `PostgrestCatalogSource` (só GET, colunas em allowlist) e `catalogConfig`, que falha fechada:
  - recusa `sb_secret_`, `service_role` e o staging;
  - exige o URL exacto da produção e o aceite `PRODUÇÃO — SOMENTE LEITURA`.
- **Peças novas:**
  - `scripts/catalog-snapshot.ts` escreve o instantâneo JSON, excluindo as actividades arquivadas;
  - o passo do workflow só corre se o segredo existir. Sem ele, a execução segue e marca "catálogo não verificado";
  - se a consulta falhar (rede, RLS, chave recusada), o passo emite um aviso, a recolha segue **sem** catálogo e o relatório marca "não verificado". O ficheiro só é usado se a leitura terminar com sucesso;
  - em nenhum caso há publicação, aprovação, rejeição ou exclusão automática.
- **Comparação** (`publishedCatalogDuplicates`):
  - identidade de fonte (URL igual ou da mesma série);
  - título canónico (sem marca, no singular);
  - dia da semana, hora e local (código postal);
  - níveis: `confirmado`, `provavel` e `so_titulo` (incerto);
  - dias da semana disjuntos não contam como duplicado.
- **Simulação local** (05/12, inventário de 03/12): `OK_FONTES_SELECCIONADAS`, 0 novos; catálogo: 0 confirmados, 0 prováveis, 0 incertos.

## 4. U8: fuso horário por região
- `src/publishing/productTimeZones.ts`:
  - `vivere-60-mais` → `America/Sao_Paulo`;
  - `vivere-60-plus-uk-test` → `Europe/London`.
- **O que é "futuro" decide-se no fuso do produto**, com horário de verão (ICU), e não com `-03:00` fixo.
  - Para o Brasil o resultado é idêntico ao anterior.
  - Para o UK, uma sessão às 10:00 BST passa a contar como passada às 09:00 UTC, e não às 13:00 UTC.
- **Armazenamento inalterado:** hora local com sufixo Z, convenção do app (`start_date.slice(0,10)` e `recurrence_time`).
- **`publicationGuard`:** são publicáveis os produtos com fuso definido. Um produto sem fuso é recusado antes de qualquer escrita.
- **Teste ponta a ponta isolado** (dados sintéticos, sem BD):
  - uma actividade UK `promoted` é publicada; as `pending_review`, `approved` e `rejected` não são;
  - a linha fica visível pelo predicado da vista e dentro do raio de Richmond, e invisível a partir do Brasil.
- **Limitações conhecidas (não bloqueiam):**
  - **Vista `active_activities`:** a 0029, só no staging, compara com a data de São Paulo e a produção usa `current_date` (UTC). Um evento pontual UK pode continuar visível até 3–4 h depois da meia-noite de Londres. Corrigir por região exige uma migração própria.
  - **Moeda:** a app deduz a moeda da morada do venue. O Engine não publica preço, por isso não há impacto.

## 5. Migrações
| Migração | Onde | Necessária para Richmond? |
|---|---|---|
| 0033 `activity_eligibility_reviews` | Só staging, já aplicada | Sim, e já está. **Não aplicar na produção**: a revisão vive no staging. |
| 0032 `prod_least_privilege_catalog_favorites` | Só produção, não aplicada | **Não** para a recolha nem para a deduplicação. Tem janela própria (backup ≤ 24 h; plano em `reviews/2026-12-04-PLANO-0032-0033.md`). Deve correr antes de criar qualquer papel de escrita do Engine na produção (§6). |
| Nova (rascunho) | Produção | Papel mínimo `vivere_engine_publisher` em `public.activities`/`venues` (§8): `rascunhos/PROD-papel-publicador.RASCUNHO.sql`, com rollback. **Não aplicada.** |
| Nova (rascunho, só para o publicador entre projectos) | Staging | Colunas `promoted_prod_*_id` sem FK, porque as FK da 0016 apontam para o próprio projecto (§8): `rascunhos/STAGING-ligacao-promocao-entre-projectos.RASCUNHO.sql`. **Não aplicada.** |
| Nova (opcional) | Produção | Filtro de data por região em `active_activities` (§4). |

**Compatibilidade:**
- **Recolha e deduplicação:** só usam o staging e leituras anónimas da produção, sem DDL.
- **0032 e deduplicação:** a 0032 mantém o SELECT de `anon` em `venues` e não toca em `activities`. A leitura do catálogo continua a funcionar depois dela.
- **Procedimento da 0032/0033 (backup e rollback):** `reviews/2026-12-04-PLANO-0032-0033.md`.
  - A 0032 exige REF Level 2, backup v5 ≤ 24 h verificado, auditoria de grants antes e depois, smoke de 3 passos e o rollback testado (T5).
  - A 0033 não se aplica na produção (a guarda recusa).
  - O papel do §8 aplica-se **depois** da 0032. As verificações de ACL da 0032 só olham para `anon`/`authenticated`, por isso o papel novo não as afecta.
- **Pré-condição a confirmar na produção, só com leitura:** as colunas `source_key`, `product_key`, `engine_status` e `engine_activity_id` (0013) em `public.activities`. O passo do catálogo falha visivelmente se faltarem.

## 6. Bloqueios restantes (lista exacta)

| # | Tipo | Bloqueio | Desbloqueio |
|---|---|---|---|
| 1 | **Código + segurança** | O `PublishingEngine` escreve com `getSupabaseClient()`, e o envGuard (fase 1) só aceita o **staging**. Não há caminho de escrita para a produção (o app lê a produção). | Os gates estão prontos e desactivados (§8). Falta o PR, autorizado pelo PO e com revisão de segurança, que liga dois clientes (ler o staging, escrever na produção), grava a ligação de promoção sem FK e muda `PRODUCTION_PUBLISH_ENABLED`. |
| 2 | **Infraestrutura** | Não existe credencial de escrita mínima da produção para o Engine, nem Environment `production` com aprovador obrigatório. | Depois do bloqueio 3: credencial do papel `vivere_engine_publisher` (nunca service_role), só nesse Environment. O PO decide a forma de autenticação (§8). |
| 3 | **Migração** | 0032 por aplicar; o papel mínimo e a ligação de promoção estão só em rascunho (§5, §8). | Janela própria com backup ≤ 24 h e rollback testado no staging. Inclui alteração de RLS, que exige autorização explícita. |
| 4 | **Infraestrutura** | O segredo `PROD_CATALOG_PUBLISHABLE_KEY` não está no Environment `staging`, por isso a deduplicação ainda corre como "não verificado". | O PO cria o segredo com a chave **publishable** da produção (não é privilegiada). |
| 5 | **Decisão humana** | Revisão das 148 em `pending_review`: rejeitar os 6 duplicados da FiSH, resolver o venue do Coffee Corner e decidir sobre as 133 da u3a. Só `confirmed_60plus` pode ser promovida. | Revisão no Admin. |
| 6 | **Decisão humana** | Autorizar a publicação UK na produção (go/no-go) e o merge deste PR. | PO. |
| — | Independente | FiSH (403 e termos) e Age UK (termos). | Não bloqueiam as fontes disponíveis. |

## 7. Activação em produção (quando 1–6 estiverem resolvidos)

**Gates objectivos (todos obrigatórios):**
1. A `main` tem este PR, com CI verde.
2. O run semanal mais recente está verde (`OK_FONTES_SELECCIONADAS`), com o catálogo **verificado** e 0 duplicados confirmados entre as promovidas.
3. Backup da produção com ≤ 24 h, verificado.
4. O `--preview` de publicação do produto UK (só leitura) lista apenas actividades `promoted` com `confirmed_60plus` e venue com coordenadas, e o número coincide com o esperado pelo PO.
5. Primeira publicação limitada (1 actividade), seguida de verificação na app (raio de Richmond) e de contagem na produção: `+1` em `public.activities` do produto UK (vivere-60-plus-uk-test), sem alterações nas 33 existentes.

**Rollback:**
- **Actividade publicada:** arquivar (`engine_status = archived` e `end_date` no passado), que a esconde da app sem apagar (`PublicActivityRepository.archive`). Repor a promoção em staging só por decisão humana.
- **Código:** reverter o commit de merge. Sem migrações, não há nada a desfazer na BD.
- **Recolha:** suspender o workflow (`gh workflow disable ingest-richmond-staging.yml`).
- **Papel de escrita:** revogar a credencial no Environment `production` e correr o rollback do rascunho (drop das políticas e do papel). As linhas já publicadas não são afectadas.

## 8. Caminho de escrita na produção (preparado, desactivado)

**A operação do Engine e a publicação são coisas diferentes.**
- **Operação do Engine** (automática, já activa): recolhe para o staging, deduplica e deixa tudo em `pending_review`. Nunca aprova, promove, publica, rejeita nem apaga.
- **Publicação** (humana, nunca automática):
  1. uma pessoa promove a actividade no Admin (`promoted`, só com `confirmed_60plus`);
  2. outra pessoa aprova a execução no Environment `production`;
  3. só então o publicador escreve.
- Não existe agendamento de publicação, e não está previsto nenhum.

**Segregação de permissões**

| Credencial / papel | Projecto | Permissões |
|---|---|---|
| Recolha (`STAGING_SUPABASE_SERVICE_KEY`) | Staging | Escreve só no staging (envGuard). |
| Catálogo (`PROD_CATALOG_PUBLISHABLE_KEY`) | Produção | Só SELECT anónimo (políticas da 0020). |
| Publicador (`vivere_engine_publisher`, futuro) | Produção | SELECT e INSERT/UPDATE por coluna em `activities`/`venues`, só em linhas do Engine. Sem DELETE nem TRUNCATE. Nunca service_role. |
| Auditoria (`publication_runs`/`publication_events`) | Staging | Fica junto da fila revista. |

**Gates no código** (`src/publishing/productionPublishGates.ts`): não faz pedidos de rede nem escritas e não está ligado a nenhum comando.
- `PRODUCTION_PUBLISH_ENABLED = false`. Só um PR autorizado o muda; nenhuma variável de ambiente o activa.
- Avalia todos os gates do §7 e devolve todas as falhas:
  - CI `success` na `main` (skipped não conta);
  - run semanal com o catálogo verificado e 0 confirmados entre as promovidas;
  - backup ≤ 24 h;
  - pré-visualização só com `promoted` + `confirmed_60plus` + coordenadas, e igual ao número do PO;
  - primeira publicação limitada a 1 actividade.
- **Segregação:** o aprovador é obrigatório e tem de ser diferente de quem dispara.
- **Alvo:** lê do staging e escreve na produção, com uma credencial de role `vivere_engine_publisher`. A service_role é recusada.

**Ligação de promoção entre projectos:** as FK da 0016 (`promoted_*_id` → `public.*` do mesmo projecto) recusariam ids da produção.
- O rascunho de staging acrescenta colunas `promoted_prod_*_id`, sem FK.
- A fonte de verdade continua a ser `engine_activity_id`/`engine_venue_id` na produção.

**Decisão do PO (autenticação do papel):**
- (a) ligação Postgres directa, com um utilizador LOGIN membro do papel; evita manusear o segredo JWT do projecto;
- (b) JWT com a claim `role = vivere_engine_publisher`, assinado com esse segredo; mantém o PostgREST.

**Ordem de activação (cada passo com autorização própria):**
1. janela da 0032;
2. aplicar os rascunhos (produção e, se for o caso, staging);
3. criar a credencial no Environment `production`, com aprovador;
4. PR que liga os dois clientes e muda o interruptor;
5. gates do §7.
