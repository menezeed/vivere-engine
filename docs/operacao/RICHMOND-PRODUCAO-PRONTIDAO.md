# Richmond: prontidão para produção (05/12/2026)

Âmbito: operar Richmond (piloto UK, produto `vivere-60-plus-uk-test`) em produção, com publicação **só depois de revisão humana**. Nada aqui foi executado em produção.

## 1. Estado

| Frente | Estado | Evidência |
|---|---|---|
| Recolha semanal em staging (u3a e curadoria) | **READY**, em operação | Cron de segunda às 08:00 Europe/London (PR #76); run 47461362415: 0 novos, 0 duplicados, 148 em `pending_review`, 0 decisões alteradas |
| Deduplicação contra o catálogo publicado | **Integrada na `main` (PR #77)**; activa quando existir o segredo `PROD_CATALOG_PUBLISHABLE_KEY` | §3 |
| U8 (fuso por região na publicação) | **Integrado na `main` (PR #77)** | §4; testes `u8UkPublication.e2e.test.ts` |
| Caminho de escrita na produção | **Pronto no código e desactivado** (publicador entre projectos, gates, rollback; migrações em rascunho) | §8 |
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
| 1 | ~~Infraestrutura~~ **resolvido** | Segredos do Environment `staging` repostos pelo PO (`STAGING_SUPABASE_SERVICE_KEY` 12:49, `PROD_CATALOG_PUBLISHABLE_KEY` 13:18 de 05/12). Run 47524694842: catálogo **verificado**, 44 linhas lidas, 0 duplicados entre os recolhidos. | — |
| 1b | **Backup** | A consola do Supabase não tem backups (FREE); o último v5 aceite é de 23/11 (> 24 h). | Fase A do runbook, no próprio dia das fases B, C e G. |
| 2 | **Migração** | 0032 por aplicar; o papel mínimo e as colunas de ligação estão só em rascunho (§5). | Janela com backup ≤ 24 h. Inclui alteração de RLS, que exige autorização explícita. |
| 3 | **Infraestrutura** | Não existe credencial do papel `vivere_engine_publisher` nem Environment `production` com aprovador obrigatório. | Depois do bloqueio 2. |
| 4 | **Código (pequeno, depois de 2–3)** | `publishToProduction()` está pronto e testado, mas não tem CLI, e `PRODUCTION_PUBLISH_ENABLED = false`. | PR de activação: CLI que monta os dois clientes a partir do Environment `production` e muda o interruptor. |
| 5 | **Decisão humana** | Hoje há **0 publicáveis** (leitura de 05/12): 148 em `pending_review`, todas com venue `unresolved`, e só 1 com `confirmed_60plus`. Revisão das 148: os 6 duplicados da FiSH, o venue do Coffee Corner e as 133 da u3a. Só `confirmed_60plus` pode ser promovida. | Revisão no Admin. |
| 6 | **Decisão humana** | Go/no-go da publicação UK e merge dos PRs. | PO. |
| — | Independente | FiSH (403 e termos) e Age UK (termos). | Não bloqueiam as fontes disponíveis. |

## 7. Plano de activação em produção (único)

**Comandos copiáveis, pré-checks, pós-checks e rollback: `RUNBOOK-PRODUCAO-RICHMOND.md`.** Linha de base lida a 05/12 (run 47524694842): 44 linhas em `public.activities`, 43 legadas e 1 do Engine.

Cada passo exige autorização própria. Um NO-GO em qualquer passo pára o plano; o passo seguinte não começa.

| Passo | Acção (comando exacto) | GO | NO-GO → reversão |
|---|---|---|---|
| 0 | Repor os segredos (bloqueio 1). Depois: `gh workflow run ingest-richmond-staging.yml --ref main -f modo=simulacao -f fontes=disponiveis` | Run verde; o relatório mostra o catálogo verificado (não "não verificado") e 0 novos | Corrigir o segredo; nada foi escrito |
| 1 | Merge do PR de preparação | CI `success` na `main` (skipped não conta) | `git revert -m 1 <merge>` |
| 2 | Janela da 0032 (`reviews/2026-12-04-PLANO-0032-0033.md`): pré-check `db/audit/grants-audit.readonly.sql` → backup v5 ≤ 24 h verificado → SQL da 0032 numa transacção → auditoria depois → smoke de 3 passos | Verificação embutida OK; app e admin funcionam | `0032_prod_least_privilege_catalog_favorites.rollback.sql` |
| 3 | Promover os rascunhos a migrações numeradas (0034 produção: papel; 0035 staging: colunas). Testar no staging primeiro; depois aplicar na produção com backup ≤ 24 h | `has_table_privilege('vivere_engine_publisher','public.activities','DELETE') = false`; `anon` continua só com SELECT; `pg_has_role('authenticator','vivere_engine_publisher','MEMBER')`; 44 linhas intactas (impressão digital no runbook) | Rollback no fim de cada rascunho |
| 4 | Credencial do papel no Environment `production`, com aprovador obrigatório diferente de quem dispara | Gate de alvo e credencial OK | Apagar o segredo do Environment |
| 5 | PR de activação (CLI e interruptor); revisão de segurança | CI `success`; os testes `publishProduction.e2e` passam | Não fazer merge |
| 6 | Revisão humana no Admin; o PO fixa a lista exacta (1 stagingId) | Pré-visualização = lista do PO; `promoted` + `confirmed_60plus` + coordenadas | Nada a reverter |
| 7 | Primeira publicação (1 actividade), aprovada no Environment `production` | `checkFirstPublication()` sem falhas (instantâneos só de leitura antes e depois): +1 linha UK activa e visível, venue a ≤ 15 km de Richmond, 43 legadas e as 44 linhas anteriores iguais (`expectedLegacyCount: 43`), só a aprovada ligada, nenhuma decisão humana alterada | `rollbackProductionPublication()`: arquiva (`engine_status = archived`, `end_date` no passado) e não apaga |

**Garantias em todos os passos:**
- o cron do staging continua só a recolher (`pending_review`);
- nenhuma publicação é agendada;
- suspender a recolha: `gh workflow disable ingest-richmond-staging.yml`.

## 8. Caminho de escrita na produção (pronto no código, desactivado)

**A operação do Engine e a publicação são coisas diferentes.**
- **Operação do Engine** (automática, já activa): recolhe para o staging, deduplica e deixa tudo em `pending_review`. Nunca aprova, promove, publica, rejeita nem apaga.
- **Publicação** (humana, nunca automática):
  1. uma pessoa promove a actividade no Admin (`promoted`, só com `confirmed_60plus`);
  2. outra pessoa aprova a execução no Environment `production`;
  3. só então o publicador escreve.

**Segregação de permissões**

| Credencial / papel | Projecto | Permissões |
|---|---|---|
| Recolha (`STAGING_SUPABASE_SERVICE_KEY`) | Staging | Escreve só no staging (envGuard). |
| Catálogo (`PROD_CATALOG_PUBLISHABLE_KEY`) | Produção | Só SELECT anónimo (políticas da 0020). |
| Publicador (`vivere_engine_publisher`) | Produção | SELECT e INSERT/UPDATE por coluna em `activities`/`venues`, só linhas do Engine. Sem DELETE nem TRUNCATE. Nunca service_role. |
| Auditoria (`publication_runs`/`publication_events`) e ligação de promoção | Staging | Ficam junto da fila revista. |

**Código:**
- **`src/publishing/publishProduction.ts`:**
  - `publishToProduction()` avalia os gates **antes** de `connect()`. Com o interruptor desligado, recusa sem criar clientes;
  - a escrita fica restrita à lista exacta aprovada pelo PO e aos venues dessas actividades;
  - `rollbackProductionPublication()` arquiva as actividades publicadas, sem apagar.
- **`src/publishing/repositories/promotionLink.ts`:** com `PRODUCTION_LINK`, a fila lê e grava `promoted_prod_*_id` (sem FK). O padrão (`SAME_PROJECT_LINK`) mantém o comportamento actual no staging.
- **`src/publishing/productionPublishGates.ts`:**
  - CI `success`;
  - catálogo verificado e 0 confirmados entre as promovidas;
  - backup ≤ 24 h;
  - só `promoted` + `confirmed_60plus` + coordenadas, igual ao número do PO;
  - primeira publicação = 1;
  - aprovador diferente de quem dispara;
  - role `vivere_engine_publisher` (service_role recusada).

**Testes isolados:**
- `publishProduction.e2e`: dois clientes em memória e repositórios reais. Publica só a aprovada; na produção só há inserts em activities/venues; as 33 legadas ficam intactas; a ligação vai para as colunas sem FK; é idempotente; o rollback arquiva; com o interruptor desligado recusa sem `connect`.
- `productionDraftMigrations`: as colunas concedidas cobrem exactamente o que os repositórios escrevem; sem DELETE/TRUNCATE; rascunhos fora de `db/migrations`.

**Autenticação do papel:** o código usa clientes PostgREST (supabase-js), por isso a credencial é um JWT com `role = vivere_engine_publisher` e `ref` da produção. O gate lê a claim sem a imprimir.
