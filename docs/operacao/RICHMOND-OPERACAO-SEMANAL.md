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

## 5. Agendamento semanal (proposta, NÃO criada em `.github/workflows/`)
```yaml
# .github/workflows/ingest-richmond-staging.yml (PROPOSTA: activar só com autorização do PO)
name: ingest-richmond-staging
on:
  schedule: [{ cron: '30 6 * * 1' }]   # segunda 06:30 UTC; só corre a partir da main
  workflow_dispatch: {}
concurrency: { group: ingest-richmond, cancel-in-progress: false }
permissions: { contents: read }
jobs:
  ingest:
    runs-on: ubuntu-latest
    environment: staging        # segredos do staging + aprovador obrigatório (configuração do PO)
    timeout-minutes: 30
    env:
      VIVERE_ENV: staging
      SUPABASE_URL: ${{ secrets.STAGING_SUPABASE_URL }}
      SUPABASE_SERVICE_KEY: ${{ secrets.STAGING_SUPABASE_SERVICE_KEY }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npm ci
      - run: npx tsx scripts/run-richmond-weekly.ts --out=out --apply --confirm=staging
      - if: always()
        uses: actions/upload-artifact@v4
        with: { name: richmond-${{ github.run_id }}, path: out/, retention-days: 90 }
      - if: always()
        run: cat out/resumo.md >> "$GITHUB_STEP_SUMMARY"
```

**Monitorização**
- O resumo aparece no *Job summary* do run e fica como artefacto durante 90 dias.
- O run falha (com o email do GitHub) se alguma etapa falhar ou se houver duplicados depois da escrita.
- Os relatórios não têm dados pessoais: os collectors já os sanitizam.

**Alternativa sem GitHub:** o mesmo comando no Agendador de Tarefas do Windows, com o ficheiro de ambiente fora do repositório. Ver `docs/operacao/agendador/`.

## 6. Ordem para pôr a funcionar (cada passo precisa de autorização própria)
1. Rever e integrar este PR (rascunho).
2. **Primeira escrita manual** em staging com `--apply --confirm=staging`.
   - Resultado esperado: 0 novos e 148 em `pending_review`; `staging-depois.csv` igual ao instantâneo.
3. Criar o Environment `staging` no GitHub, com os segredos e um aprovador, e só depois o workflow da §5.
   - A activação do cron é uma decisão do PO.
4. **Revisão humana**, que é independente da recolha:
   - rejeitar os 6 duplicados FiSH;
   - resolver o local do Coffee Corner;
   - decidir sobre as 133 linhas da u3a em espera.

## 7. Primeira escrita em staging: checkpoint e critérios (04/12/2026, NÃO executada)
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
