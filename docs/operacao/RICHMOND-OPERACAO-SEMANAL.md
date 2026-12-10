# Richmond: operação semanal em staging (preparada a 04/12/2026, NÃO activada)

Este documento é o plano executável da recolha semanal do piloto UK (Richmond upon Thames).
- Escreve **só no staging** e **nunca publica**.
- Nada aqui foi agendado, nem gravou no staging ou na produção.
- Base: a `main` em `9e3c583`, com o CI verde (run 47354362745).

## 1. Comando operacional
Um só comando corre as 4 etapas, por ordem e cada uma no seu processo. No fim escreve um relatório por etapa e o resumo da execução.

| # | Etapa | Script | Pedidos externos | Idempotência e deduplicação |
|---|---|---|---|---|
| 1 | u3a Richmond | `ingest-u3a.ts` | API pública SiteWorks da u3a e postcodes.io | Salta os itens já em `activities_staging` (fonte, `source_item_id` e produto) |
| 2 | Pré-visualização da FiSH | `preview-fish.ts` | 1 pedido ao ICS público (ou `--fish-ics-file`) | Não grava nada |
| 3 | FiSH | `ingest-fish.ts` | nenhum (usa o snapshot da etapa 2) | Salta as séries já em staging e retém as que duplicam o catálogo publicado (`--catalog`) |
| 4 | Curadoria | `ingest-curated.ts` | nenhum (factos versionados) | Salta o que já está em staging e retém duplicados do catálogo. A Age UK é recusada (`blocked_terms`) |

```bash
# Simulação (por omissão): sem cliente Supabase, nada é gravado
npx tsx scripts/run-richmond-weekly.ts --out=<pasta> \
  --staging-snapshot=<staging.csv> --catalog=<inventario-publicado.csv>

# Escrita em staging (SÓ com autorização do PO; o envGuard recusa a produção)
npx tsx --env-file="<ambiente de staging, fora do repo>" scripts/run-richmond-weekly.ts \
  --out=<pasta> --apply --confirm=staging --catalog=<inventario-publicado.csv>
```

**Saídas em `--out`**
- Relatórios por etapa: `u3a.json`, `fish-preview.json`, `fish.json`, `curated.json`.
- Logs: `*.log`.
- Resumo da execução: `resumo.json` e `resumo.md`.
- Só na escrita: `staging-depois.csv`. É lido do staging depois da execução e serve de `--staging-snapshot` à simulação da semana seguinte.

**Código de saída**
- `0`: tudo OK.
- `1`: alguma etapa falhou, ou ficaram **duplicados em staging depois da escrita**.

**O que o script recusa**
- `--apply` sem `--confirm=staging`.
- `--staging-snapshot` junto com `--apply`.
- Opções desconhecidas (por exemplo `--publish`).
- Qualquer escrita se o ambiente não for o staging (envGuard).
- Uma etapa com uma `ingestion_run` em estado `running` para a mesma fonte.

## 2. Relatório por execução (`resumo.md` / `resumo.json`)
O relatório tem uma linha por fonte com estas colunas:
- **Fonte** e **Estado:** `ok`, `falhou`, `saltada` ou `bloqueada (termos)`.
- **Recolhidos.**
- **Novos:** linhas gravadas; numa simulação é uma previsão.
- **Já em staging:** itens saltados pela idempotência.
- **Dup. catálogo:** séries distintas com duplicado `confirmado` ou `provavel` no catálogo publicado.
- **Retidos:** duplicados que ficaram fora da inserção.
- **Excluídos:** itens fora de âmbito ou fundidos noutra série.
- **Elegibilidade:**
  - u3a: a classificação auditada no dataset `richmond-u3a-60plus.v1.json`; os itens que não estão nele aparecem como `sem_auditoria`;
  - FiSH e curadoria: a proposta da etapa.
- **pending_review:**
  - na escrita, é o estado lido depois;
  - na simulação, é o instantâneo mais os novos previstos.

**Alertas**
- Um alerta `FALHA …` faz a execução falhar: etapa falhada, ou duplicados depois da escrita.
- Os avisos não a fazem falhar:
  - estado do staging não verificado;
  - catálogo não verificado.

**Simulação de 04/12/2026** (evidência em `C:\Projects\Vivere\reviews\retomada-engine-2026-12-04\semanal-simulacao-2026-12-04\`; repetida com o mesmo resultado em `…-2`):

| Fonte | Recolhidos | Novos | Já em staging | Dup. catálogo | Excluídos | pending_review |
|---|---|---|---|---|---|---|
| u3a_richmond | 133 | 0 | 133 | 0 | 31 (15 eventos passados, 11 locais privados, 3 só online, 1 cancelado, 1 grupo inactivo) | 133 |
| fish_neighbourhood_care | 12 | 0 | 10 | 6 | 2 (Shopping Bus fora de âmbito; Tuesday Talk fundida) | 11 |
| greenwood_hhhvc | — | 0 | 4 | — | — | 4 |
| curadoria (total) | — | 0 | 4 | 0 | 1 (Cambrian Teas, datas não verificáveis) | — |
| age_uk_richmond | 0 | 0 | — | — | bloqueada (termos, cl. 5) | — |

Totais: 0 novos e 148 em `pending_review`, igual ao staging de hoje.
- Os **6 duplicados da FiSH** já estavam em staging antes do gate. Não são reinseridos, mas continuam à espera de **rejeição humana**.

## 3. Instantâneo do staging (só leitura)
É o que alimenta `--staging-snapshot`. Corre-se no SQL Editor do **staging** ou pelo MCP só de leitura:

```sql
with produto(chave) as (values ('vivere-60-plus-uk-test'))
select 'source_key,source_item_id,proposal_status' as linha
union all
(select r.source_key || ',' || r.source_item_id || ',' || s.proposal_status
   from staging.activities_staging s
   join staging.raw_activity_items r on r.id = s.raw_activity_item_id
   join produto on produto.chave = s.product_key
  order by 1);
```

Depois de uma escrita, o `staging-depois.csv` substitui esta consulta.

## 4. Dependências reais (verificadas a 04/12 só com leituras)
| Dependência | Estado |
|---|---|
| Fontes em `public.sources` do staging | `u3a_richmond`, `fish_neighbourhood_care` e `greenwood_hhhvc` existem. A `richmond_good_neighbours` **não**, e é intencional: o único item, Cambrian Teas, está retido (§2). Se for libertado, é preciso correr antes o seed `scripts/staging/fontes-curadoria.staging.sql`, senão a FK de `ingestion_runs` falha (sem gravar nada). |
| `ingestion_runs` em `running` | 0. As últimas execuções foram a 26/11 (u3a, FiSH e greenwood). |
| 0033 (`staging.activity_eligibility_reviews`) | Aplicada no staging, com 1 revisão (27/11). A execução semanal **não depende dela**: só a lê e escreve a Review API, na revisão humana. |
| 0032 | Só produção, não aplicada. **Não tem relação** com o staging nem com esta recolha (ver `reviews/2026-12-04-PLANO-0032-0033.md`). |
| Índices únicos | `activities_staging.raw_activity_item_id` é único, e `raw_activity_items` é único em (`source_key`, `source_item_id`, `ingestion_run_id`). **Não há** índice único por fonte, item e produto entre execuções. A idempotência está no código (orquestrador e scripts), com verificação depois da escrita. O índice ou lock fica como migração futura, se o PO a aprovar. |
| Credenciais (só nomes) | `VIVERE_ENV=staging`, `SUPABASE_URL` (o URL do staging) e `SUPABASE_SERVICE_KEY` (staging), num ficheiro de ambiente **fora do repositório** ou nos segredos de um Environment do GitHub. A u3a, o postcodes.io e o ICS da FiSH são públicos e não usam chave. |
| Catálogo publicado (`--catalog`) | O instantâneo é o CSV manual de 03/12 (`vivere-60plus/.qa-worktrees/catalogo-inventario-publicado-2026-12-03.csv`). Para ser automático é precisa uma credencial **só de leitura** da produção. Até lá, a deduplicação contra a produção usa um instantâneo que vai envelhecendo; a execução avisa quando falta. |
| Age UK | Bloqueada pelo gate legal (`reuse_basis: blocked_terms`, cl. 5 dos termos). Não há recolha, cópia nem publicação. Só pode ser desbloqueada com consentimento escrito ou decisão legal do PO registada (`reuse_reference`). |
| Publicação | O `publicationGuard` só permite `vivere-60-mais`, por isso o produto UK está bloqueado até à U8. O script não tem opção de publicação. |

## 5. Automação semanal no GitHub Actions (`.github/workflows/ingest-richmond-staging.yml`)
O workflow reutiliza o comando validado (`scripts/run-richmond-weekly.ts`) e o envGuard. Não há outro pipeline de ingestão.

**Execução manual** (*Actions → Richmond semanal (staging) → Run workflow*, ramo `main`). O campo `modo` tem três valores:

| Modo | O que faz |
|---|---|
| `preflight` (por omissão) | Só leitura: envGuard, estado do staging e porta. |
| `simulacao` | Preflight e depois execução sem escrita, comparada com o estado lido no preflight. |
| `escrita` | Preflight, porta e depois `--apply --confirm=staging`, com checkpoint antes e depois. |

Os campos opcionais `expect_new`, `expect_pending` e `expect_new_venues` funcionam como as opções `--expect-*`.

**Agendamento: ACTIVO** (autorizado pelo PO a 05/12/2026; só staging)
- **Quando:** segunda às **08:17 Europe/London** (era 08:00 até ao PR #88; o disparo de 07/12/2026 às 08:00 não apareceu, e os disparos à hora certa são os mais sujeitos a atraso ou descarte pelo GitHub).
  - O cron do GitHub é em UTC, por isso dispara às 07:17 e às 08:17 UTC.
  - O job `horario` (sem segredos) só deixa seguir o disparo certo: BST = 07:17 UTC, GMT = 08:17 UTC. O outro termina como `skipped`.
  - O GitHub pode atrasar os disparos agendados alguns minutos (por vezes mais).
- **O quê:** é sempre `escrita` com `fontes=disponiveis`.
  - Correm a u3a e a curadoria (Greenwood e Good Neighbours).
  - A FiSH fica PENDENTE e o GitHub não lhe faz nenhum pedido. A Age UK continua bloqueada pelos termos.
  - Não há expectativas fixas: as actividades novas entram em `pending_review` e o checkpoint falha com duplicados, linhas removidas ou decisões humanas alteradas.
- **Resultado:**
  - `OK_FONTES_SELECCIONADAS` (verde) quando as fontes seleccionadas passam.
  - Qualquer falha de uma fonte seleccionada ou do checkpoint deixa o run vermelho e o GitHub envia email.
- **Suspender já** (não apaga nada nem mexe no staging):
  - na UI: Actions → "Richmond semanal (staging)" → `···` → **Disable workflow**;
  - na linha de comandos: `gh workflow disable ingest-richmond-staging.yml`.
  - Retomar: **Enable workflow**, ou `gh workflow enable ingest-richmond-staging.yml`.
  - Para parar um run em curso: **Cancel run**. Se ficar uma `ingestion_run` em `running`, o preflight seguinte recusa avançar até ser verificada.
- **Inactividade:** o GitHub desactiva os agendamentos de repositórios públicos ao fim de 60 dias sem actividade. Se acontecer, reactivar com **Enable workflow**.

**Protecções**
- **Projecto staging fixo:** `SUPABASE_URL=https://jvtcgomwbfojsttepcfc.supabase.co` está no workflow e `VIVERE_ENV=staging`. O envGuard recusa a produção e qualquer outro URL.
- **Ligação chave↔projecto (porta obrigatória antes da escrita):** a validação é feita pelo `scripts/richmond-weekly-gate.ts preflight`.
  - O preflight tem de ter lido `staging.*` com a chave.
  - O schema `staging` só é legível pelo `service_role`, e o gateway rejeita chaves de outro projecto. Por isso, uma leitura aceite prova que a chave é do staging.
  - Sem leitura, ou com outro ref, a ligação fica `NAO_CONFIRMADA` e o job pára antes da escrita.
- **Idempotência:**
  - Os itens já em staging são saltados (actividades e venues).
  - O checkpoint compara o estado antes e depois. Falha com séries duplicadas, linhas removidas ou `proposal_status` alterado, e também se o nº de revisões mudar.
- **Concorrência:**
  - `concurrency: richmond-staging-ingest`, com `cancel-in-progress: false`: uma segunda execução espera pela primeira.
  - O preflight recusa avançar se houver `ingestion_runs` em `running`.
- **Âmbito do job:** só corre a partir da `main` de `menezeed/vivere-engine`, com `permissions: contents: read` e no Environment `staging`.
- **Segredo:** um único segredo, `STAGING_SUPABASE_SERVICE_KEY`.
  - Só chega aos passos que o usam, por variável de ambiente.
  - Nunca é interpolado nos scripts nem impresso.
  - Antes de guardar o artefacto, o job confirma que nenhum ficheiro contém a chave. Se algum contiver, o artefacto não é publicado.
- **Sem publicação:** não há aprovação, promoção ou publicação. Tudo o que entra fica em `pending_review`.

**Relatório por execução**
- O *Job summary* mostra: recolhidos, novos, já em staging, duplicados (catálogo e staging), pendentes, venues novos, decisões humanas alteradas e erros, mais o resumo por fonte.
- Os ficheiros `relatorio.json`, `relatorio.md`, `resumo.*`, `checkpoint.json`, os CSV antes/depois e os logs ficam no artefacto `richmond-<modo>-<run>` durante 90 dias.
- O job falha (e o GitHub envia email) se algum passo ou critério falhar.

**Catálogo publicado no Actions** (05/12/2026, ver `RICHMOND-PRODUCAO-PRONTIDAO.md` §3):
- Com o segredo `PROD_CATALOG_PUBLISHABLE_KEY` no Environment `staging`, o passo "Catálogo publicado" lê a produção **só com GET**, usando a chave **publishable/anon**. Chaves secretas são recusadas.
- O instantâneo é passado com `--catalog`.
- O relatório mostra, para revisão humana, os duplicados confirmados, prováveis e incertos, e as fontes não verificadas. Nada é apagado nem rejeitado.
- Sem o segredo, a execução segue e marca "não verificado".

**FiSH no GitHub Actions (run 47457657296, 05/12/2026):** o ICS (`https://www.fishhelp.org.uk/events/list/?ical=1`, GET, um pedido) devolve **HTTP 403** a partir dos runners do GitHub.
- A partir de uma ligação residencial, o mesmo pedido devolve 200 `text/calendar` (Cloudflare), e o robots.txt continua a permitir esse URL.
- Ou seja, o bloqueio é da origem a IPs de datacenter. O URL não mudou e o fornecedor também não.
- **Não se contorna** (sem proxies, IPs residenciais nem outro user-agent).
- Até haver decisão, a FiSH falha isolada:
  - a u3a e a curadoria correm;
  - a FiSH aparece como `falhou`, com o alerta do 403;
  - as linhas da FiSH já em staging não são tocadas e continuam a contar no `pending_review`;
  - o run fica **FALHOU (parcial)**, nunca OK.
- Opções (decisão do PO):
  - correr a FiSH a partir de um local permitido (Agendador do Windows);
  - pedir à FiSH autorização ou uma allowlist para o runner.

**Modo "fontes disponíveis" (`fontes`, por omissão `disponiveis`; opção `--fontes` do comando):**

| Valor | Fontes executadas | Resultado |
|---|---|---|
| `disponiveis` | u3a e curadoria (Greenwood, Good Neighbours) | `OK_FONTES_SELECCIONADAS`: é PASS **só** para estas fontes. |
| `todas` | inclui a FiSH | `FALHOU (parcial)` nos runners, por causa do 403. |
| `fish` | só a FiSH | Só pela linha de comando, para um local permitido (ver abaixo). |

- Com `disponiveis`, a FiSH fica `pendente (não seleccionada)` e nunca conta como sucesso. O relatório e o *Job summary* mostram "PENDENTE: fish_neighbourhood_care".
- As linhas da FiSH já em staging não são tocadas e continuam a contar no `pending_review`.
- O preflight, a porta, a idempotência e o checkpoint (sem duplicados nem decisões humanas alteradas) aplicam-se igualmente.

**FiSH fora do GitHub (procedimento preparado, BLOQUEADO até decisão do PO):** os termos de reutilização da FiSH **não foram encontrados** (`PILOTO-UK-FONTES-60PLUS.md`). O 403 nos runners indica que a origem recusa tráfego automático de datacenters. Por isso, a execução no Windows só se activa depois de o PO confirmar a base de reutilização (autorização da FiSH ou decisão registada). Quando for autorizada:
```powershell
# Relatório separado; só staging; nada é publicado. Um pedido ao ICS por execução.
npx tsx --env-file=<ambiente de staging, fora do repo> scripts/run-richmond-weekly.ts `
  --out=C:\Projects\Vivere\reviews\fish-<data> --fontes=fish --apply --confirm=staging
```

**Alternativa sem GitHub:** o mesmo comando no Agendador de Tarefas do Windows, com o ficheiro de ambiente fora do repositório. Ver `docs/operacao/agendador/`.

## 6. Ordem para pôr a funcionar (cada passo precisa de autorização própria)
1. ~~Primeira escrita manual em staging~~. **Feita a 04/12/2026** (`reviews/staging-primeira-escrita-20261204/run-20261204T174728Z`). A escrita e a reexecução deram ambas:
   - 0 novos e 0 duplicados;
   - 148 em `pending_review` e 26 venues;
   - decisões humanas preservadas.
2. Integrar o PR do workflow.
3. Criar o Environment `staging` (ramo `main`) com o segredo `STAGING_SUPABASE_SERVICE_KEY`.
4. Correr manualmente `preflight` e depois `escrita`. O resultado esperado é 0 erros e nenhuma decisão humana alterada.
5. Cron activado a 05/12/2026 (segunda 08:00 Europe/London, `fontes=disponiveis`); passou para as 08:17 com o PR #88.
6. **Revisão humana**, que é independente da recolha:
   - rejeitar os 6 duplicados FiSH;
   - resolver o local do Coffee Corner;
   - decidir sobre as 133 linhas da u3a em espera.

## 7. Primeira escrita em staging: checkpoint e critérios (04/12/2026; executada e cumprida, ver §6)
**Estado de referência** (staging, só leitura, 04/12 ~16:55 UTC):
- 148 linhas do produto UK, **todas em `pending_review`**;
- 26 venues da u3a em `venues_staging` (1 run, todos em `pending_review`), assinatura md5 `514eb0c0477f4b3058862a3453f55e4f`; a fonte devolve hoje exactamente os mesmos 26;
- 1 revisão de elegibilidade;
- 0 `ingestion_runs` em `running`;
- assinatura md5 de (fonte/item/estado) `f80cae73064ee71a43eef91e1f52f6e6`, igual ao instantâneo `staging-snapshot-richmond-2026-12-04.csv`.

A simulação na `main` `b529069`, depois do merge do PR #70, dá **0 novos e 148 em `pending_review`**, sem alertas.
- u3a: 133 já em staging.
- FiSH: 10 já em staging.
  - A série "The Reader" já não está no feed, mas continua em staging e não é tocada.
  - As "Tuesday Talk" do feed são fundidas na série existente.
- Greenwood: 4 já em staging.
- Age UK: bloqueada.

**Bloqueio encontrado e corrigido antes do checkpoint (PR do checkpoint):**
- A ingestão de **venues** não era idempotente: a chave de conflito é o `raw_venue_item_id`, novo em cada run.
- A primeira escrita teria duplicado os 26 venues da u3a em `venues_staging`.
- Agora o orquestrador salta os venues já em staging (mesma fonte, item e produto) e verifica duplicados depois da escrita.
- Um repositório sem esta leitura é recusado antes de abrir a run.
- Tem testes em `IngestionOrchestrator.venueIdempotence.test.ts`.

**Ligação ao staging, distinta da produção (código, `src/lib/envGuard.ts`):**
- `VIVERE_ENV` tem de ser exactamente `staging`, e `production` é bloqueado.
- `VIVERE_PRODUCTION_CONFIRM` definida dá conflito.
- O `SUPABASE_URL` não pode mencionar o ref da produção (`ccpqngyupukdefaqvzgl`) e tem de ter o ref do staging (`jvtcgomwbfojsttepcfc`).
- O cliente é criado com o URL **construído a partir do ref do staging**, não com o valor da variável.
- A chave é validada só pelo formato. Com uma chave `sb_secret_`, o Supabase não permite provar o projecto, mas o URL fixo do staging impede que ela seja usada contra a produção.
- O preflight imprime o ref e o URL efectivos e nunca a chave.

**Critérios** (verificados automaticamente; se algum falhar, o código de saída é 1 e o resultado fica em `checkpoint.json`):

| Critério | Como é verificado |
|---|---|
| 0 novos | `--expect-new=0`: linhas (fonte/item) depois menos antes |
| 148 em `pending_review` | `--expect-pending=148`, lido depois da escrita |
| Nenhuma duplicação | Nenhum par fonte/item mais de uma vez em `activities_staging`. Os scripts também verificam por série depois da escrita. |
| Nenhuma decisão humana alterada | `proposal_status` igual em todas as linhas que já existiam; nº de revisões de elegibilidade igual antes e depois |
| Nada removido | Todas as linhas de antes continuam lá |
| 0 venues novos e nenhum venue duplicado | `--expect-new-venues=0`; a mesma comparação antes e depois em `venues_staging` |

**Comandos** (Git Bash, num worktree limpo no commit aprovado; o ficheiro de ambiente fica fora do repositório):
```bash
OUT=/c/Projects/Vivere/reviews/staging-primeira-escrita-$(date -u +%Y%m%dT%H%MZ)
INV=/c/Projects/Vivere/vivere-60plus/.qa-worktrees/catalogo-inventario-publicado-2026-12-03.csv
ENVF="<ficheiro de ambiente do staging>"

# 1) Preflight SÓ DE LEITURA: tem de sair com 0 e mostrar project_ref jvtcgomwbfojsttepcfc
npx tsx --env-file="$ENVF" scripts/run-richmond-weekly.ts --out="$OUT" --preflight --confirm=staging --expect-new=0 --expect-pending=148 --expect-new-venues=0

# 2) Escrita em staging (só depois do preflight OK)
npx tsx --env-file="$ENVF" scripts/run-richmond-weekly.ts --out="$OUT" --apply --confirm=staging --catalog="$INV" --expect-new=0 --expect-pending=148 --expect-new-venues=0
```

**Resultado esperado**
- O código de saída é 0.
- `checkpoint.json` tem `"cumprido": true`.
- `resumo.md` mostra 0 novos e 148 em `pending_review`.
- `staging-depois.csv` é igual a `staging-antes.csv`, e `staging-venues-depois.csv` é igual a `staging-venues-antes.csv`.
- **`ingestion_runs`:** a u3a abre sempre 2 runs (venues e actividades), que terminam em `success` com 0 linhas gravadas. A FiSH e a curadoria não abrem runs quando não há nada a inserir. São registos de auditoria, não dados de actividades.

**Se falhar**
- Parar, sem repetir nem reparar a meio.
- Com 0 novos, não há nada a reverter.
- Se tiver entrado alguma linha, usar o rollback por run: `scripts/staging/ingestion-run-rollback.staging.sql`, com autorização própria.
- Durante a janela da escrita não se fazem revisões no Admin: uma revisão em paralelo apareceria como "decisão humana alterada".
