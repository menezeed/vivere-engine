# Estabilização da recolha de Richmond e Age UK (04/12/2026)

Branch `feat/richmond-estabilizacao`, a partir de `integracao/migrations-p0` (`a93cd1b`). Não altera a produção, o staging, migrações, RLS nem agendamentos.

## 1. Idempotência entre execuções (ingest-u3a e ingest-region)

**Causa.** As chaves de conflito eram estas:

| Tabela | Chave | Efeito numa reexecução |
|---|---|---|
| `staging.raw_activity_items` | `source_key, source_item_id, ingestion_run_id` | uma execução nova cria um raw novo |
| `staging.activities_staging` | `raw_activity_item_id` | cria uma linha nova em `pending_review` |

Uma reexecução da u3a gravaria mais 133 linhas duplicadas. A FiSH e a curadoria já se protegiam, cada uma com a sua leitura própria.

**Correcção** (sem mecanismo paralelo):
- `IngestionOrchestrator.runActivityIngestion` lê, antes de gravar, as linhas já em `activities_staging` com a mesma fonte, `source_item_id` e produto. É a leitura da FiSH (`stagedCountsBySeries`), agora em `src/persistence/stagingState.ts` e em blocos de 100 ids.
- Os itens que já existem são saltados: não se grava raw nem staging novo, a linha existente fica intacta e a decisão humana não é sobrescrita.
- Depois da escrita, se houver uma série com mais de uma linha (execução concorrente), a execução falha e a run fica `failed`.
- A run continua a ser aberta e fechada, para ficar auditável.
- `IngestionSummary.skippedExistingItems` conta os saltados.
- `ingest-u3a --dry-run --staged-ids=<ficheiro>` conta-os sem cliente Supabase.

**Resíduo:** a garantia atómica exige um índice único. É uma migração e precisa de decisão do PO; não foi criada. Proposta, que aplica a regra por produto:

```sql
-- PROPOSTA (não aplicada): activities_staging não tem source_key; a unicidade por
-- (fonte, item, produto) exige uma coluna derivada ou um trigger. Alternativa
-- mínima: lock consultivo por fonte no início da run (pg_advisory_xact_lock).
```

**Testes:**
- `IngestionOrchestrator.idempotence.test.ts`: 8 casos (reexecução, decisões humanas, item novo, identidade fonte/produto, raw órfão, concorrência, dry-run, sem escrita quando tudo existe).
- `fishStagingState.test.ts`: leitura em blocos.
- Os 3 testes que documentavam a duplicação passaram a afirmar o contrário.

## 2. As 6 séries FiSH que duplicam a produção

**Causa comum:**
- `crossSourceDuplicates` comparava a FiSH **só com o dataset u3a**, e nunca com o catálogo publicado. As 6 existem na produção como registos antigos: `source_key='legacy'`, introduzidos à mão a partir do site da FiSH, sem `engine_activity_id`.
- Mesmo que o catálogo fosse comparado, "FiSH Bridge"/"Bridge" e "Tuesday Talk"/"Tuesday Talks" ficavam abaixo do limiar de semelhança (0,5 e 0,33).

| Série FiSH (chave Engine, `source_item_id`) | Registo de produção (inventário 03/12, chave natural título + local + início) | Evidência | Conflito |
|---|---|---|---|
| `series:board-games:mon:1630` | Board Games · FISH · 2026-06-19 · seg 04:30 (16:30 depois do P0-1) | título, dia, URL da mesma série | hora no inventário anterior ao P0 |
| `series:coffee-corner:wed:1030` | Coffee Corner · FISH · 2026-06-19 · qua 10:30 | título, dia, hora, URL da série | código postal SW14 8LP (FiSH) vs SW13 9HE (produção), = P1-1 |
| `series:fish-bridge:wed:1400` | Bridge · FISH · 2026-06-19 · qua 14:00 | título canónico, dia, hora | — |
| `series:good-afternoon-choir:thu:1500` | Good Afternoon Choir · FISH · 2026-06-19 · qui 15:00 | título, dia, hora, código postal | — |
| `series:starfish:fri:1030` | StarFiSH · FISH · 2026-06-12 · sex 10:30 | título, dia, hora, código postal, URL | — |
| `series:tuesday-talk:tue:1100` | Tuesday Talks · FISH · 2026-06-19 · ter 11:00 | título canónico, dia, hora, código postal | — |

**Correcção** (`src/review-api/eligibility/catalogDuplicates.ts`):
- **Comparação com o catálogo:** usa um instantâneo **só de leitura** do catálogo publicado (`--catalog=<ficheiro>`: o CSV do inventário ou o JSON da Review API `/catalog`).
- **Título canónico:** sem a marca da fonte e no singular. Junta-se o horário (dia, hora, código postal, URL da série).
- **Níveis:** `confirmado`, `provavel` ou `so_titulo`. Com dias conhecidos e diferentes, não é duplicado.
- **Retenção:** `ingest-fish` e `ingest-curated` retêm do plano de inserção os `confirmado`/`provavel`, salvo `--incluir-duplicados-catalogo`. `ingest-u3a` só reporta.
- **Registos publicados:** nunca são alterados nem apagados.

**Antes / depois (testes com os casos reais):**
- Antes: 0 detectados. Mesmo dando o catálogo ao mecanismo antigo, só apanhava 4 de 6.
- Depois: 6 de 6 `confirmado`, e 0 falsos positivos nas outras 4 séries.
- "Bridge for experienced players" (Twickenham, segunda) não colide.

### Proposta separada para o catálogo antigo (não executada)
As 10 séries FiSH em staging, incluindo estas 6, ficam em `pending_review`. Não se apagam registos.
1. **Agora** (a publicação UK está bloqueada até U8): na revisão humana, **rejeitar as 6 duplicadas em staging** com o motivo "duplica registo publicado". O catálogo antigo continua a ser a fonte visível.
2. **Quando o Engine publicar a FiSH** (depois de U8): em vez de inserir, **ligar** o registo antigo ao Engine (preencher `source_key`/`engine_activity_id` do registo existente), com autorização de escrita em produção e o mesmo procedimento do painel admin do P0. Alternativa: ocultar o antigo por `end_date` só depois de a versão do Engine estar visível.
3. **Coffee Corner:** resolver primeiro o conflito de local (P1-1).

## 3. Age UK Richmond

**Verificado a 04/12/2026** (3 pedidos HTTP: robots.txt, termos, página de actividades; nada guardado no repositório):

| Ponto | Resultado |
|---|---|
| robots.txt (www.ageuk.org.uk) | `/richmonduponthames/` permitido |
| Termos | https://www.ageuk.org.uk/richmonduponthames/terms-and-conditions/ |
| Cl. 5 | "Unauthorised use of the material including reproduction, storage, modification, distribution or publication without the prior written consent of AGE UK RICHMOND UPON THAMES […] is prohibited." |
| Cl. 1 e 16 | o uso do site implica aceitação; se não forem aceites, o uso tem de parar |
| Cl. 8 | é precisa licença para usar o nome e o logótipo |
| Métodos oficiais | sem feed, ICS, JSON-LD nem API (a única ocorrência de "ical" é `canonical`); os horários regulares estão em imagens (26/11) |

**Factos, conteúdo protegido e condições de acesso:**
- **Factos** (título, data, hora, local, preço, condições): a orientação da British Library diz que os factos públicos não exigem autorização prévia em direito de autor. Aceite como premissa do PO.
- **Conteúdo protegido** (descrições, fotografias, logótipo e nome como marca): não é copiado. O nome só aparece como organizador, sem logótipo.
- **Condições contratuais de acesso:** a cl. 5 proíbe "storage" e "publication" do "material" do site sem consentimento escrito. Um colector automático que lê e guarda as páginas cai literalmente nessa proibição. Se os factos extraídos à mão são "material" é uma questão jurídica que a orientação da BL **não** resolve, porque trata de direito de autor e não do contrato de uso do site.

**Decisão técnica:**
- **Impedimento concreto ao colector automático:** a cl. 5, no URL acima. A Age UK não foi habilitada para recolha automática nem para simulação com pedidos às páginas.
- **Preparação feita** (curadoria só com factos):
  - `CuratedOrganisation.reuse_basis` passa a ser obrigatória.
  - A Age UK está registada no dataset como `blocked_terms`, com a cláusula, o URL e a data.
  - Um item da Age UK é **recusado** enquanto a base for `blocked_terms`. Com `written_consent` ou `po_legal_decision`, e um `reuse_reference`, entra só como facto:
    - descrição própria gerada a partir dos campos estruturados;
    - sem imagens nem contactos;
    - com URL, data de verificação e proveniência;
    - em `pending_review`.
- **Elegibilidade:** a classificação usa a regra existente da Issue #62: exclusiva (`confirmed_60plus`) só com evidência explícita na página da actividade; inclusiva (`likely_suitable`) quando é da própria organização; por confirmar (`unclear`) nos outros casos. Não se presume que toda a Age UK é 60+.

**Alternativas permitidas:**
1. Enviar o pedido de consentimento (`PEDIDO-AUTORIZACAO-AGEUK-RICHMOND.md`) e registar a resposta como `reuse_reference`.
2. Uma decisão jurídica do PO, escrita, que considere a curadoria manual de factos fora da cl. 5, registada como `po_legal_decision`.

## 4. Contagens de Richmond antes e depois (simulações sem escrita, 04/12/2026)

| | Antes (código anterior, escrita real) | Depois (este branch) |
|---|---|---|
| u3a: recolhidas | 133 | 133 |
| u3a: novas | 133 gravadas de novo (duplicados) | **0** (133 saltadas, já em staging) |
| FiSH: candidatas | 10 (10 já em staging, saltadas) | 10 (10 já em staging); 6 retidas como duplicados do catálogo |
| Curadoria: candidatas | 4 (já em staging) | 4 (já em staging); 0 duplicados do catálogo; Age UK recusada (`blocked_terms`) |
| Duplicados evitados | — | 133 (u3a) + 6 marcados contra o catálogo publicado |
| Elegibilidade (datasets) | 2 confirmados, 133 inclusivos, 11 por confirmar, 1 rejeitável | igual (nada reclassificado) |
| `pending_review` no staging | 148 (133 + 11 + 4) | 148, sem alterações; 0 revistas; 1 revisão de elegibilidade (27/11) intacta |
| Conflitos | — | Board Games (hora antes do P0), Coffee Corner (local, P1-1) |

Relatórios em `C:\Projects\Vivere\reviews\retomada-engine-2026-12-04\depois\`.

## 5. Dependências reais (nenhuma resolvida aqui)

| Passo | Depende de | Quem |
|---|---|---|
| Merge deste PR | revisão; CI verde; base `integracao/migrations-p0` | PO |
| `integracao/migrations-p0` → `main` | decisão de merge (127 commits à frente, 0 atrás); não há branch protection | PO |
| 0032 em produção | janela própria, backup e verificação; não está aplicada em nenhum ambiente | PO |
| Publicação UK | U8 (fuso horário por região); o `publicationGuard` bloqueia produtos não-BR | desenvolvimento + PO |
| Agendamento | merge em `main` (o `schedule` do GitHub Actions só corre no branch por omissão); um Environment `staging` com segredos e aprovador | PO |
| Instantâneo do catálogo automático | credencial só de leitura da produção para a Review API `/catalog` (hoje é o CSV manual de 03/12) | PO |
| Índice único / lock | migração nova (§1) | PO |

## 6. Mecanismo recorrente mínimo (proposta, NÃO activada)

GitHub Actions, semanal, **só staging, sem publicação**. Não foi criado em `.github/workflows/`; o texto fica aqui para ser revisto:

```yaml
# .github/workflows/ingest-richmond-staging.yml (PROPOSTA)
name: ingest-richmond-staging
on:
  schedule: [{ cron: '30 6 * * 1' }]   # segunda 06:30 UTC; só corre a partir de main
  workflow_dispatch: {}
concurrency: { group: ingest-richmond, cancel-in-progress: false }
jobs:
  ingest:
    runs-on: ubuntu-latest
    environment: staging          # segredos de staging + aprovador obrigatório
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npm ci
      - run: npx tsx scripts/ingest-u3a.ts --report=u3a.json            # idempotente (§1)
      - run: npx tsx scripts/preview-fish.ts --report=fish-preview.json  # 1 pedido HTTP
      - run: npx tsx scripts/ingest-fish.ts --snapshot=fish-preview.json --catalog=catalogo.csv --apply --confirm=staging --report=fish.json
      - run: npx tsx scripts/ingest-curated.ts --catalog=catalogo.csv --apply --confirm=staging --report=curated.json
      - uses: actions/upload-artifact@v4
        with: { name: relatorios, path: '*.json', retention-days: 30 }
```

Regras:
- nunca aprova, promove nem publica;
- o envGuard recusa a produção;
- falha alto se houver duplicados;
- os relatórios ficam como artefactos para a revisão humana.

O `catalogo.csv` vem de um passo de exportação só de leitura, que depende da credencial referida no §5. Até lá, o passo FiSH corre sem `--catalog` e só reporta.

## 7. Comandos (Git Bash, a partir da worktree deste branch)

```bash
npm ci
npx tsc --noEmit && npx vitest run                     # CI local
INV=/c/Projects/Vivere/vivere-60plus/.qa-worktrees/catalogo-inventario-publicado-2026-12-03.csv
R=/c/Projects/Vivere/reviews/retomada-engine-2026-12-04
npx tsx scripts/ingest-u3a.ts --dry-run --staged-ids=$R/depois/staging-u3a-ids-2026-12-04.txt --catalog=$INV --report=u3a.json
npx tsx scripts/ingest-fish.ts --snapshot=$R/fish-preview-2026-12-04.json --catalog=$INV --report=fish.json
npx tsx scripts/ingest-curated.ts --catalog=$INV --report=curated.json
```

Escrita em staging (só com autorização do PO; o ficheiro de ambiente fica fora do repositório):

```bash
npx tsx --env-file="<ambiente de staging>" scripts/ingest-u3a.ts --report=u3a-apply.json
```

Resultado esperado: `já em staging (saltadas) 133`, `staged 0`.
