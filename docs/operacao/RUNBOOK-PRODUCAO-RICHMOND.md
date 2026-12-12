# Runbook único: primeira publicação UK (Richmond) na produção

**Estado a 05/12/2026: NADA disto foi executado.** Cada fase exige autorização própria do PO. Um NO-GO pára o runbook; a fase seguinte não começa.
Plano e justificações: `RICHMOND-PRODUCAO-PRONTIDAO.md` §5–§8. Este ficheiro só tem os comandos e as verificações.

## Linha de base da produção (lida a 05/12, só leitura)

Fonte: run 47524694842 (simulação na `main`), passo do catálogo com a chave publishable, artefacto `catalogo-publicado.json`.

| Medida | Valor |
|---|---|
| Linhas em `public.activities` | **44** (0 arquivadas) |
| Legadas (`engine_activity_id` nulo) | **43** |
| Do Engine | 1 (`vivere-60-mais`, Cabo Frio) |
| Impressão digital das 44 | `cde0b9df114e6a044e7afcccc6dd458b57c07c302f0e5e466595d535d48ce5d2` |

As "33 públicas" referidas antes são as visíveis na app pelo critério de datas. O total confirmado pelo PO a 04/12 era 44, o que coincide. **A aceitação usa 43 legadas e as 44 linhas iguais**, nunca 33.

Reproduzir a impressão digital a partir de qualquer simulação nova (sem rede):

```bash
gh run download <run-id> --repo menezeed/vivere-engine -D richmond-run
npx tsx scripts/catalog-fingerprint.ts richmond-run/*/catalogo-publicado.json
# esperado antes da publicação: linhas=44 legadas=43 sha256=cde0b9df…ce5d2
```

## Fase A — Backup v5 (pré-requisito de B, C e G)

- **O que existe hoje:**
  - a consola do Supabase não tem backups (plano FREE);
  - o único backup recuperável é o v5 local cifrado. O último aceite (`C:\VivereBackup\execucao-20261123-002306`) tem 12 dias e **não serve**, porque o limite é ≤ 24 h.
- **Ferramentas verificadas a 05/12:** `reviews/BACKUP-v5/V5-FICHEIROS.sha256`, 27/27 ficheiros OK (em `C:\Projects\Vivere\reviews`: `sha256sum -c BACKUP-v5/V5-FICHEIROS.sha256`).
- **Pré-requisitos do PO:**
  - password da BD de produção (sem eco);
  - host do Session pooler da produção;
  - pen `F:` com `vivere-backup-PRIVADA.asc`.
- **Pré-verificação opcional, só leitura (pelo PO):** `BACKUP/1-inventario.readonly.sql`, `BACKUP-v5/v5-inventario.readonly.sql` e `BACKUP-v5/v5-extensoes.readonly.sql`. Antecipam as paragens fail-closed.

```powershell
$fpr = Get-Content C:\VivereBackup\chave-backup.txt
powershell -ExecutionPolicy Bypass -File C:\Projects\Vivere\reviews\BACKUP-v5\v5-backup.ps1 -Alvo producao -Destinatario $fpr -PgBin C:\VivereBackup\ferramentas\pgsql\bin
# confirmar "PRODUCAO (ccpqngyupukdefaqvzgl)"; registar FORA do PC o "SHA-256 DO MANIFESTO"
powershell -ExecutionPolicy Bypass -File C:\Projects\Vivere\reviews\BACKUP-v5\v5-restauro.ps1 -Execucao "C:\VivereBackup\execucao-<AAAAMMDD-HHMMSS>" -HashManifesto <SHA-256> -ChavePrivada F:\vivere-backup-PRIVADA.asc -PgBin C:\VivereBackup\ferramentas\pgsql\bin
```

- **GO:**
  - o restauro numa base descartável termina com `VEREDICTO: ACEITE` e limpeza confirmada;
  - a hora UTC do backup fica registada e alimenta o gate `backup.takenAt` (≤ 24 h no momento das fases B, C e G).
- **NO-GO:** qualquer outro resultado. Enviar só a etapa e o código de saída. Nada foi alterado na produção.

## Fase B — 0032 (só produção)

Procedimento completo em `reviews/2026-12-04-PLANO-0032-0033.md`.

1. **Pré-check (só leitura):** `db/audit/grants-audit.readonly.sql`. A ACL tem de ser a da P2; com deriva, a 0032 aborta sozinha.
2. **Aplicar:** `db/migrations/0032_prod_least_privilege_catalog_favorites.sql`, numa transacção.
3. **Pós-check:** repetir a auditoria de grants, fazer o smoke de 3 passos (app: lista e favoritos; admin: login e lista) e correr uma simulação: `linhas=44 legadas=43` e o mesmo sha256.
4. **Rollback:** `db/migrations/0032_prod_least_privilege_catalog_favorites.rollback.sql`.

A 0033 **não** se aplica na produção: vive só no staging e já está aplicada; a guarda recusa-a.

## Fase C — Papel do publicador (produção) e colunas de ligação (staging)

Os dois rascunhos são agora as migrações numeradas 0034 e 0035 (PR da Fase C; merge e RLS com autorização do PO):

- `db/migrations/0034_staging_promocao_ids_producao.sql` → **staging primeiro**.
  - **Pós-check:** `promoted_prod_activity_id` e `promoted_prod_venue_id` existem, sem FK.
- `db/migrations/0035_prod_papel_publicador.sql` → produção, depois da 0032 e com backup ≤ 24 h.
  - **Pré-check:** `select 1 from pg_roles where rolname = 'vivere_engine_publisher'` devolve 0 linhas.
  - **Pós-check (só leitura):**
    ```sql
    select has_table_privilege('vivere_engine_publisher','public.activities','DELETE')   as del_act,   -- false
           has_table_privilege('vivere_engine_publisher','public.activities','TRUNCATE') as trunc_act, -- false
           has_table_privilege('vivere_engine_publisher','public.venues','DELETE')       as del_ven,   -- false
           pg_has_role('authenticator','vivere_engine_publisher','MEMBER')               as postgrest; -- true
    ```
    Depois: `anon` continua só com SELECT (auditoria de grants), e numa simulação nova `linhas=44 legadas=43` com o mesmo sha256.
  - **Rollback:** `db/migrations/0035_prod_papel_publicador.rollback.sql` (políticas → revoke → `revoke … from authenticator` → drop role).

## Fase D — Credencial e Environment `production` (só o PO)

Nenhum valor passa pelo chat nem pelo Claude.

1. GitHub → Settings → Environments → **New environment `production`**:
   - Required reviewers: o PO, com "Prevent self-review" activo (o gate exige aprovador ≠ quem dispara);
   - Deployment branches: só `main`.
2. Secret do Environment `production`: **`PROD_PUBLISHER_JWT`**.
   - É um JWT HS256 assinado com o *legacy JWT secret* da produção (Dashboard → Settings → JWT Keys), com claims `role = vivere_engine_publisher`, `ref = ccpqngyupukdefaqvzgl` e `exp` curto (≤ 7 dias).
   - Gerado na máquina do PO; nunca a `service_role`.
3. Secret do Environment `production`: **`STAGING_SUPABASE_SERVICE_KEY`**, com o mesmo valor do Environment `staging`.
   - O publicador lê a fila e grava a auditoria e a ligação **no staging**.
   - Os segredos de um Environment não são visíveis noutro.
4. **Dependência do P0-5:** o JWT do papel depende do legacy JWT secret (HS256).
   - Se esse segredo for revogado (W3) ou migrado para signing keys, o token tem de ser re-emitido com a chave nova antes da publicação seguinte.
5. **Verificar sem ver valores:** `gh secret list --env production --repo menezeed/vivere-engine` lista os 2 nomes.
6. **Rollback:** apagar os secrets, ou o Environment.

## Fase E — PR de activação (código; o único passo que liga o publicador)

No código (PR da Fase E):
- `.github/workflows/publish-production.yml`: só manual, só da `main`, Environment `production` (espera a aprovação de outro revisor). Modos `verificar` (avalia todos os gates com dados reais, não escreve) e `publicar`.
- `scripts/publish-production.ts`: lê `STAGING_SUPABASE_SERVICE_KEY` (staging, pelo envGuard) e `PROD_PUBLISHER_JWT` (produção, com a chave publishable como apikey); nunca service_role.
- `src/publishing/productionPublishRun.ts`: monta os gates a partir de leituras:
  - gate 1: CI do commit na `main` (evento push, só `success`);
  - gate 2: a simulação indicada (Richmond semanal, `simulacao`, `main`, success, ≤ 24 h), com catálogo lido e 0 duplicados confirmados entre as actividades da lista;
  - gate 3: fim do dump, SHA do manifesto e restauro ACEITE do backup v5 (≤ 24 h);
  - gate 4: pré-visualização da lista do PO no staging (`promoted`, elegibilidade efectiva `confirmed_60plus` como no Admin, coordenadas) e o número esperado;
  - gate 5: primeira publicação = 1; segregação: aprovador do Environment ≠ quem dispara; JWT com o papel mínimo e não expirado.
- `PRODUCTION_PUBLISH_ENABLED = true`.
- Em `publicar`, depois da escrita: `checkFirstPublication` (GO/NO-GO) no relatório do run. **Sem rollback automático.**

Merge só com autorização. Os testes `publishProduction.e2e`, `productionPublishGates` e `productionPublishRun` têm de passar.

## Fase F — Primeira atividade e decisão humana (staging)

Candidata: `7430d092-eef9-49c2-982c-633c7579f895`, "FLexercise Over 60s" (Greenwood, quinta 14:15–15:15).
- **Evidência:** a página oficial diz "specially designed for people aged over 60". Está classificada `confirmed_60plus` (revisão de 27/11, válida 180 dias) e não aparece no catálogo da produção (44 linhas).

**Bloqueios técnicos (não são decisão humana):**
1. **Recorrência:** a curadoria enviava "Every Thursday", que o detector EN não reconhece, por isso as 4 séries da Greenwood ficaram com a recorrência a null.
   - Corrigido no PR #82, mas só para novas ingestões; a linha existente é saltada (idempotência).
   - Falta reprocessá-la, ou corrigir as 3 colunas (`weekly`, `{4}`, `14:15`) com autorização de escrita no staging.
   - Sem isso, a linha só tem 5 ocorrências, até 24/12.
2. **Venue:** a curadoria não cria `venues_staging`, e o Admin só aceita candidatos existentes; *propose-new* deixa `resolved_venue_staging_id` nulo.
   - Falta ingerir o venue da curadoria: Greenwood Community Centre, 1a School Road, Hampton Hill TW12 1QL; ONS (postcodes.io) **51.425848, -0.360267**, a 5,6 km de Richmond.
   - Depois, correr a resolução de entidades.

**Decisão humana, depois dos dois pontos:**
1. no Admin, aceitar o venue candidato e aprovar o venue;
2. promover a atividade (`promoted`);
3. fixar a lista do PO = `["7430d092-eef9-49c2-982c-633c7579f895"]`.

## Fase G — Primeira publicação (1 actividade)

1. **Pré-check:** simulação nova → `linhas=44 legadas=43 sha256=cde0b9df…ce5d2`.
2. **Execução:** primeiro `modo=verificar`, depois `modo=publicar`, com os mesmos valores. Dispara quem NÃO é o aprovador; o PO aprova no Environment.
   **Administrador único** (`menezeed` dispara e aprova): acrescentar à mão `-f autoaprovacao='AUTORIZO PUBLICAR COMO ADMINISTRADOR UNICO'`. Sem a frase exacta, ou noutra conta, o gate de segregação recusa; todos os outros gates mantêm-se.
   ```
   gh workflow run publish-production.yml --ref main -f modo=verificar      -f staging_ids='["7430d092-eef9-49c2-982c-633c7579f895"]' -f expected_count=1 -f max_activities=1      -f simulacao_run_id=<run do pré-check> -f backup_fim_utc=<fim do dump>      -f backup_manifesto_sha256=<sha do manifesto> -f backup_restauro_aceite=true -f expected_legacy=43
   ```
3. **Pós-check:** `checkFirstPublication({ …, approvedStagingId: '7430d092-…', expectedLegacyCount: 43, centre: { lat: 51.4613, lng: -0.3037 }, radiusKm: 15, timeZone: 'Europe/London' })` sem falhas; o workflow corre-o e escreve `aceitacao: GO|NO-GO` em `publicacao.json`.
   - Depois: simulação nova → `catalog-fingerprint.ts … --exclude=<id novo>` → `linhas=44 legadas=43`, com o mesmo sha256.
4. **Rollback:** `rollbackProductionPublication(repo, [<id novo>])`. Arquiva a linha (`engine_status = archived`, `end_date` no passado) e não apaga nada.

**Garantias:** o cron do staging só recolhe; nenhuma publicação é agendada; suspender a recolha com `gh workflow disable ingest-richmond-staging.yml`.
