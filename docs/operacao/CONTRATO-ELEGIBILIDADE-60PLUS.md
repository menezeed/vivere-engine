# Contrato: elegibilidade 60+ no Engine Admin (Issue #62)

**Versão:** 1, de 26/11/2026. **Âmbito:** só leitura, para o produto `vivere-60-plus-uk-test` em staging.

Este contrato **não** cria colunas, tabelas, migrações nem permissões. A classificação **não é aprovação nem publicação**, e nenhuma resposta muda o `proposal_status`.

## 0. Fonte única

Este contrato e `src/review-api/eligibility/richmond-u3a-60plus.v1.json` são a **única** implementação dos dados. O Admin não tem cópia: lê tudo da Review API.

O PR #64 propunha uma segunda cópia no browser (`admin-panel/src/data/richmond-eligibility.json`, associada só por URL e sem guarda no servidor). **Foi substituído por este contrato** para não haver duas fontes que possam divergir.

## 1. Fonte dos dados

| | |
|---|---|
| Ficheiro | `src/review-api/eligibility/richmond-u3a-60plus.v1.json` (versionado no git) |
| Origem | Auditoria do PR #61 (`docs/operacao/AUDITORIA-60PLUS-RICHMOND.md`), convertida sem reclassificar |
| Chave de associação | `(source_key, source_item_id)` de `staging.raw_activity_items`, por exemplo `u3a_richmond` + `group:270` |
| Verificação cruzada | `source_url` do ficheiro tem de ser igual a `raw_activity_items.external_url` |
| Título | **Nunca** é usado para associar |

**Verificação feita a 26/11/2026** (staging, só leitura):
- as 133 actividades têm `source_item_id` único e URL única;
- o hash MD5 dos pares `source_item_id|external_url` ordenados é `e40f2811f1bd5d32eb69aecc9c353d0d`, igual nos dados e no staging.

**Coerência com o relatório:** um teste compara as 133 linhas do relatório com o ficheiro (título, classe, evidência e recomendação). Se o relatório mudar sem o ficheiro, ou o ficheiro sem o relatório, o CI falha.

## 2. Endpoints (Review API)

A autenticação é a mesma de todo o `/api/*`:

| Pedido | Resposta |
|---|---|
| Sem token | `401` |
| Token sem papel | `403` |
| `viewer`, `reviewer` ou `admin` | Leitura permitida |

Não há rotas novas. Os blocos são acrescentados às rotas existentes.

### 2.1 `GET /api/activities`

**Parâmetro novo:** `eligibility`, uma lista separada por vírgulas de:

| Valor | Significado |
|---|---|
| `confirmed_60plus` | 60+ confirmado |
| `likely_suitable` | Provavelmente adequada |
| `unclear` | Não confirmado |
| `unsuitable` | Inadequada |
| `not_audited` | Actividade do produto sem registo na auditoria |

Regras do filtro:
- **Aplicação no servidor:** o filtro é aplicado antes da paginação. `totalItems` e `totalPages` já o reflectem, e combina com `status`, `search`, `sort` e `page`.
- **Valor inválido:** dá `400 {"error":"Parâmetro eligibility inválido"}`.
- **Produto sem auditoria** (ex.: `vivere-60-mais`) ou **flag desligada:** dá `400`.

**Cada item da resposta ganha `eligibility`:**

```ts
eligibility: null | {
  status: 'matched' | 'not_audited' | 'mismatch';
  classification: 'confirmed_60plus' | 'likely_suitable' | 'unclear' | 'unsuitable' | null;
  confidence: 'high' | 'medium_high' | 'medium' | 'low' | null;
  availability: 'open' | 'waiting_list' | 'closed' | 'unknown' | null;
  approval_allowed: boolean;   // o servidor aceita approve/promote?
  needs_human_review: boolean; // há record.human_review_notes
}
```

- O valor é `null` para produtos sem auditoria (o BR não muda).
- O campo não existe quando a flag está desligada (`off`).
- Cada item passa também a trazer `source_item_id`.

### 2.2 `GET /api/activities/:id`

`data.eligibility` traz o mesmo resumo, mais:

```ts
{
  record: EligibilityRecord | null;      // null se status != 'matched'
  membership: MembershipInfo | null;     // só se record.membership_required === true
  audit: { report: string; verified_at: string; schema_version: 1 };
  notice: 'Classificação de elegibilidade não é aprovação nem publicação. O estado de revisão não muda.';
}

interface EligibilityRecord {
  source_item_id: string;                // "group:270"
  source_url: string;                    // página oficial da actividade
  title: string;
  kind: 'group' | 'event';
  classification: 'confirmed_60plus' | 'likely_suitable' | 'unclear' | 'unsuitable';
  confidence: 'high' | 'medium_high' | 'medium' | 'low';
  evidence: string;                      // paráfrase, sem dados pessoais
  eligibility_type: 'exclusive_60plus' | 'open_to_60plus' | 'unknown' | 'not_applicable';
  membership_required: true | null;      // null = NÃO CONFIRMADO
  availability: 'open' | 'waiting_list' | 'closed' | 'unknown';
  additional_costs: string | null;       // null = NÃO CONFIRMADO (nunca "gratuito")
  physical_activity: boolean;
  distances_cited: string[];
  levels_cited: string[];
  access_notes: string | null;           // null = não confirmado
  schedule_complete_in_source: boolean;
  generic_venue: boolean;                // pub/hotel/café: não indica público 60+
  recommendation: string;
  human_review_notes: string[];          // encaminhado para revisão humana; NÃO muda a classe
}

interface MembershipInfo {
  organisation: 'Richmond upon Thames u3a';
  source_url: 'https://u3abeacon.org.uk/u3ajoin.php?sc=VMQG&u3a=466';
  verified_at: '2026-11-26';
  valid_until: '2027-09-01';
  currency: 'GBP';
  fees: Array<{ category: string; label: string; amount: number; per_person: boolean; description: string }>;
  note: string; // quota ≠ preço da actividade; confirmar na fonte antes de mostrar como valor actual
}
```

**Horário e local** não fazem parte do bloco: já vêm nos campos actuais da actividade.

| Dado | Campos |
|---|---|
| Horário | `occurrences` e `raw_payload.when_text` |
| Local | `venue_mention_raw_text` e `raw_payload.venue_text` |
| Fonte | `source_key` e `external_url` |

### 2.3 `PATCH /api/activities/:id/approve|promote`

Há uma guarda no servidor, além da UI:
- **Produtos auditados:** `approve` e `promote` só passam quando `status = 'matched'` e `classification = 'confirmed_60plus'`.
- **Restantes casos** (`likely_suitable`, `unclear`, `unsuitable`, `not_audited` e `mismatch`): dão `403 {"error":"'approve' bloqueado: a elegibilidade 60+ desta actividade não está confirmada","code":"ELIGIBILITY_NOT_CONFIRMED"}` e nada é escrito.
- **Dois tipos de 403:**
  - o 403 de RBAC (falta de papel) **não tem** `code`;
  - o 403 da guarda tem `code: "ELIGIBILITY_NOT_CONFIRMED"`. A UI mostra "Acção bloqueada: a elegibilidade 60+ … não está confirmada. A sua conta tem permissão…" e **não** o aviso "Acesso negado".
- **Ordem das verificações:** o RBAC corre primeiro, por isso um viewer continua a receber o 403 de papel.
- **`reject`:** segue só o RBAC normal.
- **Produtos sem auditoria** (BR): não são afectados.
- **Independência da flag:** a guarda não depende da flag e continua activa com `off`.

## 3. Regras para a UI

| `classification` | Badge |
|---|---|
| `confirmed_60plus` | **60+ confirmado** |
| `likely_suitable` | **Provavelmente adequada** |
| `unclear` | **Não confirmado** |
| `unsuitable` | **Inadequada** |
| `status = not_audited` | **Sem auditoria** (tratar como não confirmado) |
| `status = mismatch` | **Dados não correspondem**: não mostrar classificação nem evidência |

| `eligibility_type` | Texto |
|---|---|
| `exclusive_60plus` | Exclusivo 60+ (nenhum caso hoje) |
| `open_to_60plus` | Aberto a 60+ (sem limite de idade) |
| `unknown` | Não confirmado |
| `not_applicable` | Não é uma actividade |

| `availability` | Texto |
|---|---|
| `open` | Aberto a novos membros |
| `waiting_list` | Cheio, lista de espera |
| `closed` | Fechado a novos membros |
| `unknown` | Não confirmado |

Obrigatório:
1. **Valores `null` aparecem como "Não confirmado".** `additional_costs = null` **nunca** é "Gratuito".
2. **A quota (`membership.fees`) aparece separada dos custos da actividade,** com o texto de `note`, a data `verified_at` e o link `source_url`.
3. **`notice` aparece sempre** no detalhe e no cabeçalho da lista de um produto auditado.
4. **`approval_allowed = false` esconde ou desactiva Aprovar e Promover.** É uma conveniência visual; a autoridade é o 403 do servidor.
5. **O filtro usa `?eligibility=`.** Não se filtra a página já carregada.

## 4. Exemplo (Seated Exercise)

```json
{
  "status": "matched",
  "classification": "confirmed_60plus",
  "confidence": "high",
  "availability": "waiting_list",
  "approval_allowed": true,
  "needs_human_review": true,
  "record": {
    "source_item_id": "group:270",
    "source_url": "https://rut.u3asite.uk/u3a_groups/extend-exercise/",
    "title": "Seated Exercise",
    "kind": "group",
    "classification": "confirmed_60plus",
    "confidence": "high",
    "evidence": "A página diz que o professor é qualificado para exercício de pessoas com mais de 60 anos e pessoas com deficiência.",
    "eligibility_type": "open_to_60plus",
    "membership_required": true,
    "availability": "waiting_list",
    "additional_costs": null,
    "physical_activity": false,
    "distances_cited": [],
    "levels_cited": [],
    "access_notes": "Exercício sentado; a página refere aptidão para pessoas com deficiência.",
    "schedule_complete_in_source": true,
    "generic_venue": false,
    "recommendation": "Manter em pending_review; primeira candidata à revisão humana. Indicar a lista de espera.",
    "human_review_notes": ["Actividade física não marcada: … Confirmar em revisão humana …; a classificação 60+ não foi alterada."]
  },
  "membership": { "organisation": "Richmond upon Thames u3a", "valid_until": "2027-09-01", "currency": "GBP", "fees": ["…4 categorias…"] },
  "audit": { "report": "docs/operacao/AUDITORIA-60PLUS-RICHMOND.md", "verified_at": "2026-11-26", "schema_version": 1 },
  "notice": "Classificação de elegibilidade não é aprovação nem publicação. O estado de revisão não muda."
}
```

## 5. Feature flag e rollback

| `REVIEW_API_ELIGIBILITY_AUDIT` | Efeito |
|---|---|
| ausente ou `on` | Blocos `eligibility` e filtro activos |
| `off` | Sem blocos nem filtro (o filtro dá `400`); **a guarda de approve/promote mantém-se** |

**Rollback:**
1. Arrancar a Review API com `REVIEW_API_ELIGIBILITY_AUDIT=off`.
2. Se for preciso retirar também a guarda, reverter o PR.

Não há dados a reverter.

**Arranque:** o ficheiro é validado no arranque (formato, enums, ids e URLs únicos). Se for inválido, a Review API não arranca.

## 6. Alterar os dados

- **Nova versão:** um ficheiro novo `…v2.json` (com `schema_version` novo, se o formato mudar). Os dados vêm de uma auditoria revista e documentada, e o relatório Markdown é actualizado em conjunto, porque o teste de coerência compara os dois.
- **Re-ingestão:** se reingerir a fonte mudar `source_item_id` ou `external_url`, a actividade passa a `not_audited` ou `mismatch` e fica bloqueada para aprovação até a auditoria ser actualizada.

## 7. Implementação no Admin

| Peça | Ficheiros |
|---|---|
| Tipos | `admin-panel/src/types/eligibility.ts` (espelho deste contrato) |
| Regras de apresentação | `admin-panel/src/components/eligibility/eligibilityView.ts` (testado) |
| Componentes | `EligibilityPanel.tsx`: badge, aviso e painel de detalhe |
| Lista (Actividades) | Coluna **60+**, filtro **Elegibilidade 60+** e aviso no topo. Aparecem só quando a API devolve blocos (produto auditado); o filtro é limpo ao trocar de produto |
| Detalhe | Badge, painel com evidência, fonte, data, tipo, disponibilidade, adesão, custos, horário, local, restrições, recomendação, quota e notas de revisão humana |
| Acções | `approval_allowed=false` esconde Aprovar/Promover (lista e detalhe) |
| Erro 403 | `admin-panel/src/api/client.ts` → `isEligibilityBlocked` / `ELIGIBILITY_BLOCKED_MESSAGE` |

## 8. Limitações conhecidas e revisão humana

- `physical_activity` reproduz o relatório, que marcou actividade física pelo título ou pela categoria. Por isso "Seated Exercise" (categoria Social) fica `false`.
  - **Encaminhado para revisão humana:** está em `human_review_notes` (`needs_human_review=true`), e o Admin mostra "Revisão humana pendente".
  - **Não muda automaticamente:** nem a classificação (`confirmed_60plus`) nem `physical_activity`.
  - **Se a revisão confirmar a correcção:** é feita numa nova versão da auditoria e dos dados.
- A quota foi verificada a 26/11/2026. Antes de a mostrar como valor actual, confirmar `source_url`.

## 9. Revisão humana de elegibilidade (fontes novas, 26/11/2026)

**Persistência:** `staging.activity_eligibility_reviews` (migração 0033, só de acréscimo).
- O `service_role` tem só SELECT e INSERT; anon e authenticated não têm nenhum acesso.
- Só fica activa com `REVIEW_API_ELIGIBILITY_REVIEWS=on`, depois de a migração ser aplicada.
- **Flags** (`REVIEW_API_ELIGIBILITY_AUDIT`, por omissão ligada; `REVIEW_API_ELIGIBILITY_REVIEWS`, por omissão desligada):
  - aceitam `on`/`off`, `true`/`false`, `1`/`0` e `yes`/`no`, sem distinguir maiúsculas; vazio = valor por omissão;
  - qualquer outro valor impede o arranque da API (falha fechada);
  - antes desta correção, `AUDIT=false` deixava os blocos **ligados** e `REVIEWS=true` ficava desligada sem aviso.
- **Leituras completas:** o histórico, o badge e o filtro lêem todas as revisões, página a página (1000 por pedido). Se a leitura ficar incompleta ou passar 20 000 linhas, a API devolve um erro explícito, nunca uma trilha ou um filtro cortados. Antes, o histórico parava nas 200 revisões e o badge nas 1000.

**Endpoints:**
- `GET /api/activities/:id/eligibility-reviews`: histórico, mais recente primeiro. Qualquer papel válido.
- `POST /api/activities/:id/eligibility-reviews`: `reviewer` ou `admin`. Respostas: 201 com a linha criada; 400 com `{ error, issues[] }`; 403 por papel; 404.
  - **Obrigatórios:** `classification`, `confidence`, `evidence_text` (20–2000 caracteres), `evidence_url` (https), `availability` e `verified_at` (AAAA-MM-DD, nunca no futuro).
  - **Opcionais:** `audience`, `membership_required`, `booking`, `additional_costs` e `notes`.
  - **Restrições:**
    - nenhum campo de texto pode ter e-mails ou telefones;
    - `confirmed_60plus` exige confiança diferente de `low` e `verified_at` com no máximo 180 dias.
- Registar uma revisão **não** altera `proposal_status`.

**Classificação efectiva** (bloco `eligibility` da lista e do detalhe):
- A última revisão **válida** prevalece sobre o dataset auditado. Válida quer dizer mesma chave (fonte, id, URL) e verificação com no máximo 180 dias.
- Campos novos:
  - `review_source`: `human_review`, `audit_dataset` ou `none`;
  - `human_review`: `{classification, confidence, verified_at, reviewed_by, reviewed_at, state}`, em que `state` é `valid`, `stale_key` ou `expired`.

**Guarda de approve/promote:** é aceite com uma revisão válida `confirmed_60plus`. Sem revisão, mantém-se a regra do dataset. Fora desses casos, a resposta é 403 `ELIGIBILITY_NOT_CONFIRMED`.

**Admin:**
- "Sem auditoria (por rever)" (ninguém classificou) é diferente de "Não adequada" (classificada como inadequada).
- O detalhe tem a acção "Revisar elegibilidade 60+", com o formulário pré-preenchido pela proposta do colector, e a trilha de auditoria.

## 10. Triagem da fila (Admin, 08/12/2026)

Arruma a fila `pending_review` de um produto auditado em três grupos, com os motivos de cada actividade. **Só leitura e só sugestão:** não aprova, não rejeita, não promove e não muda `proposal_status`. "Pronta" não é aprovação, e a guarda 403 de approve/promote mantém-se igual.

**Pedido:** `GET /api/activities?product_key=…&with_triage=1` (ou `&triage=ready,attention,not_eligible` para filtrar no servidor, antes da paginação; combina com `eligibility` por intersecção).
- Grupo inválido → 400. Produto sem auditoria, ou elegibilidade desligada → 400.
- Sem `with_triage` nem `triage`, a listagem faz as mesmas consultas de antes.

**Resposta:**
- `items[].triage = { group, reasons[], checks[] }`. `group` ∈ `ready | attention | not_eligible | decided` (`decided` = já approved, rejected ou promoted; fora da fila).
- `triage_counts = { ready, attention, not_eligible }`: só a fila `pending_review` do produto, sem os outros filtros.
- O detalhe (`GET /api/activities/:id`) também traz `triage`.

**Regras** (definição do PO, 08/12/2026; sobre a elegibilidade efectiva: revisão humana válida > dataset):

| Grupo | Quando |
|---|---|
| `not_eligible` | Classificação `unsuitable`; evento único com a data já passada ("evento expirado"); título cancelado ou adiado |
| `attention` | Qualquer motivo: sem avaliação 60+, URL divergente, `likely_suitable` (provável, não confirmado), `unclear`, revisão humana obsoleta ou expirada, público restrito, inscrições fechadas, disponibilidade por confirmar, venue não `matched`, sem horário (nem datas nem recorrência em texto), série sem datas futuras |
| `ready` | `confirmed_60plus` sem nenhum motivo acima |

- **Horário:** conta com datas (`occurrences`) ou com a recorrência em texto da fonte (`recurrence_text_hint` ou `when_text`; os grupos u3a não têm datas).
- **Séries sem datas futuras** ficam em atenção, não em "não elegível": a fonte pode estar desactualizada (ex.: FiSH sem recolha desde 05/12/2026).
- `checks` mostra o que não bloqueia o grupo, mas o revisor tem de ver: lista de espera; "confirmar custos e condições na fonte" em todas as prontas (o dataset raramente tem custos da actividade).
- As rejeitadas por revisão humana ficam no separador de estado "Rejeitadas" (`decided`).

## 11. Revisão 60+ em lote (Admin, 09/12/2026)

`POST /api/activities/eligibility-reviews/batch` (reviewer, admin; mesma regra de papéis da revisão individual).

```json
{ "activity_ids": ["<uuid>", "..."], "review": { "classification": "...", "confidence": "...", "evidence_text": "...", "availability": "...", "verified_at": "AAAA-MM-DD", "evidence_url": "(opcional)" } }
```

- **Decisão humana.** O revisor escolhe as actividades e escreve uma fundamentação. Cada actividade recebe o seu próprio registo de auditoria (append-only), com a sua chave (fonte, id, URL) e o revisor. **Não muda `proposal_status`** e não aprova nada.
- **URL de evidência.** Sem `evidence_url`, cada registo usa a página https da fonte da própria actividade (`external_url`).
- **Tudo ou nada na validação.** Até 50 ids, UUID e sem repetidos. Cada uma tem de existir, ser do mesmo produto auditado, estar `pending_review` e ter chave de fonte. As regras do formulário são as da revisão individual. Se uma falhar, nada é gravado: `400` com `issues` a dizer qual e porquê.
- **Falha a meio da gravação** (rede ou BD): `500` com `inserted`, as que ficaram gravadas, que nunca ficam escondidas.
- **Admin.** No separador "Pendentes" de um produto auditado, ao seleccionar actividades na página aparece "Rever 60+ em lote (N)". O formulário mostra a lista e pré-preenche a proposta automática só se for igual em todas. Exige a confirmação explícita de que a evidência se aplica às N actividades.
