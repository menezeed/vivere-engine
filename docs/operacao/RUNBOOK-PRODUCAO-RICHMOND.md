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

## Fase A — Backup (pré-requisito de B, C e E)

Na consola do Supabase aparece "No backups" (plano FREE), por isso o único backup recuperável é o v5 local. O último aceite é `C:\VivereBackup\execucao-20261123-002306`, com 12 dias: **não serve** (o limite é ≤ 24 h).

```powershell
powershell -ExecutionPolicy Bypass -File C:\Projects\Vivere\reviews\BACKUP\executar-backup.ps1 -CaCert C:\VivereBackup\<certificado>.crt
powershell -ExecutionPolicy Bypass -File C:\Projects\Vivere\reviews\BACKUP\executar-restauro.ps1 -Execucao "C:\VivereBackup\execucao-<AAAAMMDD-HHMMSS>"
```

- **GO:** o comparador escreve `VEREDICTO: ACEITE`, e a hora da execução fica registada (UTC). Essa hora alimenta o gate `backup.takenAt`.
- **NO-GO:** qualquer outro resultado. Nada foi alterado na produção.

## Fase B — 0032 (só produção)

Procedimento completo em `reviews/2026-12-04-PLANO-0032-0033.md`.

1. **Pré-check (só leitura):** `db/audit/grants-audit.readonly.sql`. A ACL tem de ser a da P2; com deriva, a 0032 aborta sozinha.
2. **Aplicar:** `db/migrations/0032_prod_least_privilege_catalog_favorites.sql`, numa transacção.
3. **Pós-check:** repetir a auditoria de grants, fazer o smoke de 3 passos (app: lista e favoritos; admin: login e lista) e correr uma simulação: `linhas=44 legadas=43` e o mesmo sha256.
4. **Rollback:** `db/migrations/0032_prod_least_privilege_catalog_favorites.rollback.sql`.

A 0033 **não** se aplica na produção: vive só no staging e já está aplicada; a guarda recusa-a.

## Fase C — Papel do publicador (produção) e colunas de ligação (staging)

Promover os dois rascunhos a migrações numeradas num PR próprio, que exige autorização de merge e de RLS:

- `docs/operacao/rascunhos/STAGING-ligacao-promocao-entre-projectos.RASCUNHO.sql` → **staging primeiro**.
  - **Pós-check:** `promoted_prod_activity_id` e `promoted_prod_venue_id` existem, sem FK.
- `docs/operacao/rascunhos/PROD-papel-publicador.RASCUNHO.sql` → produção, depois da 0032 e com backup ≤ 24 h.
  - **Pré-check:** `select 1 from pg_roles where rolname = 'vivere_engine_publisher'` devolve 0 linhas.
  - **Pós-check (só leitura):**
    ```sql
    select has_table_privilege('vivere_engine_publisher','public.activities','DELETE')   as del_act,   -- false
           has_table_privilege('vivere_engine_publisher','public.activities','TRUNCATE') as trunc_act, -- false
           has_table_privilege('vivere_engine_publisher','public.venues','DELETE')       as del_ven,   -- false
           pg_has_role('authenticator','vivere_engine_publisher','MEMBER')               as postgrest; -- true
    ```
    Depois: `anon` continua só com SELECT (auditoria de grants), e numa simulação nova `linhas=44 legadas=43` com o mesmo sha256.
  - **Rollback:** o bloco comentado no fim do rascunho (políticas → revoke → `revoke … from authenticator` → drop role).

## Fase D — Credencial e Environment `production` (só o PO)

Nenhum valor passa pelo chat nem pelo Claude.

1. GitHub → Settings → Environments → **New environment `production`**:
   - Required reviewers: o PO, com "Prevent self-review" activo (o gate exige aprovador ≠ quem dispara);
   - Deployment branches: só `main`.
2. Secret do Environment `production`: **`PROD_PUBLISHER_JWT`**.
   - É um JWT HS256 assinado com o *legacy JWT secret* da produção (Dashboard → Settings → JWT Keys), com claims `role = vivere_engine_publisher`, `ref = ccpqngyupukdefaqvzgl` e `exp` curto (≤ 7 dias).
   - Gerado na máquina do PO; nunca a `service_role`.
3. **Rollback:** apagar o secret, ou o Environment.

## Fase E — PR de activação (código; o único passo que liga o publicador)

O que falta no código:
- CLI que lê `PROD_PUBLISHER_JWT` e `STAGING_SUPABASE_SERVICE_KEY` só do Environment `production`;
- montagem dos gates: estado da CI na `main`, relatório da última simulação (catálogo verificado, 0 confirmados), hora do backup da fase A como input da execução aprovada, pré-visualização da lista do PO;
- `PRODUCTION_PUBLISH_ENABLED = true`.

Merge só com autorização. Os testes `publishProduction.e2e` e `productionPublishGates` têm de passar.

## Fase F — Decisão humana no Admin (staging)

A candidata `7430d092-eef9-49c2-982c-633c7579f895` precisa, antes de `promoted`, de:
1. um venue resolvido: Greenwood Community Centre, 1a School Road, Hampton Hill TW12 1QL.
   - Coordenadas ONS (postcodes.io): **51.425848, -0.360267**, a 5,6 km do centro de Richmond.
2. uma recorrência semanal (quinta-feira, 14:15).
   - Hoje a linha só tem 5 ocorrências datadas, até 24/12, e deixa de estar visível depois disso.
3. promoção pelo PO (`promoted`); a classificação `confirmed_60plus` já está registada.

## Fase G — Primeira publicação (1 actividade)

1. **Pré-check:** simulação nova → `linhas=44 legadas=43 sha256=cde0b9df…ce5d2`.
2. **Execução:** dispara o workflow de publicação, com a lista do PO = `["7430d092-eef9-49c2-982c-633c7579f895"]`, e o PO aprova no Environment.
3. **Pós-check:** `checkFirstPublication({ …, approvedStagingId: '7430d092-…', expectedLegacyCount: 43, centre: { lat: 51.4613, lng: -0.3037 }, radiusKm: 15, timeZone: 'Europe/London' })` sem falhas.
   - Depois: simulação nova → `catalog-fingerprint.ts … --exclude=<id novo>` → `linhas=44 legadas=43`, com o mesmo sha256.
4. **Rollback:** `rollbackProductionPublication(repo, [<id novo>])`. Arquiva a linha (`engine_status = archived`, `end_date` no passado) e não apaga nada.

**Garantias:** o cron do staging só recolhe; nenhuma publicação é agendada; suspender a recolha com `gh workflow disable ingest-richmond-staging.yml`.
