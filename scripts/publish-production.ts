/**
 * Publicação na PRODUÇÃO (Fase E/G do RUNBOOK-PRODUCAO-RICHMOND). Só corre no
 * workflow publish-production.yml, no Environment `production` (aprovação humana).
 *
 *   MODO=verificar  monta e avalia TODOS os gates; se passarem, só um SELECT de contagem
 *                   na produção confirma a credencial. Nada é escrito.
 *   MODO=publicar   o mesmo e, só se todos passarem, publishToProduction() escreve
 *                   a lista EXACTA do PO; depois corre a aceitação da 1.ª publicação.
 *
 * Leitura da fila: staging pelo envGuard (VIVERE_ENV/SUPABASE_URL/SUPABASE_SERVICE_KEY).
 * Escrita: produção com o JWT do papel vivere_engine_publisher (PROD_PUBLISHER_JWT)
 * e a chave publishable como apikey; nunca service_role. Nenhum valor de chave é
 * impresso nem escrito no relatório. Sem rollback automático: um NO-GO fica no
 * relatório e o rollback é decisão do PO (rollbackProductionPublication).
 */
import { mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseClient } from '../src/persistence/client/supabase';
import { supabaseUrlFor } from '../src/config/environments';
import { evaluateProductionPublishGates, jwtRoleClaim, type ProductionPublishGateInput } from '../src/publishing/productionPublishGates';
import { publishToProduction } from '../src/publishing/publishProduction';
import { checkFirstPublication, type AcceptanceSnapshot } from '../src/publishing/firstPublicationAcceptance';
import { productTimeZone } from '../src/publishing/productTimeZones';
import {
  buildPreview, effectiveEligibility, isFirstProductionPublication, jwtExpiry, parseApprovedStagingIds,
  readApprovedStagingRows, weeklyRunFromSimulation, type SimulationReport,
} from '../src/publishing/productionPublishRun';
import { EligibilityReviewRepository } from '../src/review-api/repositories/EligibilityReviewRepository';
import { loadEligibilityIndex } from '../src/review-api/eligibility/eligibilityAudit';
import { EntityResolutionRepositoryFactory } from '../src/entity-resolution/repositories/factory';
import { PRODUCTION_LINK } from '../src/publishing/repositories/promotionLink';

/** Produto do piloto e referência da aceitação (runbook, fase G). */
export const PILOT_PRODUCT = 'vivere-60-plus-uk-test';
const RICHMOND = { lat: 51.4613, lng: -0.3037 };
const RADIUS_KM = 15;

function need(env: NodeJS.ProcessEnv, name: string): string {
  const v = env[name]?.trim();
  if (!v) throw new Error(`${name} em falta`);
  return v;
}
const readJson = <T>(p: string): T | null => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as T : null);

/** Cliente da produção: apikey publishable + Authorization com o JWT do papel mínimo. */
function productionClient(env: NodeJS.ProcessEnv): SupabaseClient {
  const jwt = need(env, 'PROD_PUBLISHER_JWT');
  return createClient(supabaseUrlFor('production'), need(env, 'PROD_CATALOG_PUBLISHABLE_KEY'), {
    accessToken: async () => jwt,
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function snapshot(prod: SupabaseClient, staging: SupabaseClient): Promise<AcceptanceSnapshot> {
  const [a, v, s] = await Promise.all([
    prod.from('activities').select('*').order('id'),
    prod.from('venues').select('*').order('id'),
    staging.schema('staging').from('activities_staging').select(`id, proposal_status, ${PRODUCTION_LINK.activity}`).eq('product_key', PILOT_PRODUCT).order('id'),
  ]);
  for (const r of [a, v, s]) if (r.error) throw new Error(`instantâneo para a aceitação: ${r.error.message}`);
  return { activities: a.data ?? [], venues: v.data ?? [], staging: (s.data ?? []) as unknown as AcceptanceSnapshot['staging'] };
}

export async function main(env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const modo = need(env, 'MODO');
  if (modo !== 'verificar' && modo !== 'publicar') throw new Error('MODO tem de ser verificar ou publicar');
  const out = resolve(need(env, 'OUT'));
  mkdirSync(out, { recursive: true });
  const now = new Date();

  const ids = parseApprovedStagingIds(need(env, 'STAGING_IDS'));
  const expected = need(env, 'EXPECTED_COUNT');
  const maxActivities = Number(need(env, 'MAX_ACTIVITIES'));
  const backupAt = new Date(need(env, 'BACKUP_FIM_UTC'));
  const backupOk = env['BACKUP_RESTAURO_ACEITE'] === 'true' && /^[0-9a-f]{64}$/.test(env['BACKUP_MANIFESTO_SHA256'] ?? '') && !Number.isNaN(backupAt.getTime());
  const jwt = need(env, 'PROD_PUBLISHER_JWT');
  const exp = jwtExpiry(jwt);

  // Leituras do staging (envGuard). Nada é escrito antes dos gates.
  const stagingDb = getSupabaseClient();
  const rows = await readApprovedStagingRows(stagingDb, ids);
  const reviews = await new EligibilityReviewRepository(stagingDb).latestByActivityIds(ids);
  const preview = buildPreview(ids, rows, effectiveEligibility(rows, reviews, loadEligibilityIndex(), now));
  const simDir = need(env, 'SIM_DIR');
  const weeklyRun = weeklyRunFromSimulation(
    readJson<SimulationReport>(join(simDir, '2-execucao', 'relatorio.json')),
    existsSync(join(simDir, 'catalogo-publicado.json')) ? readFileSync(join(simDir, 'catalogo-publicado.json'), 'utf8') : null,
    rows,
  );
  const firstPublication = await isFirstProductionPublication(stagingDb, PILOT_PRODUCT);

  const gates: ProductionPublishGateInput = {
    productKey: PILOT_PRODUCT,
    ci: { onMain: env['ON_MAIN'] === 'true', conclusion: (env['CI_CONCLUSION'] ?? 'pending') as ProductionPublishGateInput['ci']['conclusion'] },
    weeklyRun,
    backup: { verified: backupOk, takenAt: backupOk ? backupAt : null },
    preview,
    expectedCountByPO: /^\d+$/.test(expected) ? Number(expected) : null,
    firstPublication,
    maxActivities,
    approvedBy: env['APPROVED_BY']?.trim() || null,
    triggeredBy: need(env, 'TRIGGERED_BY'),
    selfApprovalAck: env['AUTOAPROVACAO']?.trim() || null,
    readUrl: need(env, 'SUPABASE_URL'),
    writeUrl: supabaseUrlFor('production'),
    writeRole: jwtRoleClaim(jwt),
    now,
  };
  const extra = exp === null || exp <= now ? ['credencial: JWT sem exp ou expirado (re-emitir, fase D)'] : [];
  const report: Record<string, unknown> = {
    modo, produto: PILOT_PRODUCT, lista_po: ids, jwt_expira: exp?.toISOString() ?? null,
    gates_entrada: { ...gates, now: now.toISOString(), backup: { ...gates.backup, manifesto: env['BACKUP_MANIFESTO_SHA256'] ?? null } },
  };
  const save = () => writeFileSync(join(out, 'publicacao.json'), JSON.stringify(report, null, 2));

  if (modo === 'verificar' || extra.length > 0) {
    const g = evaluateProductionPublishGates(gates);
    const falhas = [...g.falhas, ...extra];
    // Só com os gates cumpridos: a produção aceita a credencial? (um SELECT de contagem; nada é escrito)
    if (modo === 'verificar' && falhas.length === 0) {
      const probe = await productionClient(env).from('activities').select('id', { count: 'exact', head: true });
      if (probe.error || typeof probe.count !== 'number') falhas.push(`credencial: a produção recusou a leitura com o papel do publicador (${probe.error?.message ?? 'sem contagem'})`);
      else report['producao_linhas_visiveis'] = probe.count;
    }
    Object.assign(report, { resultado: falhas.length === 0 ? 'GATES OK (nada escrito)' : 'RECUSADO', falhas });
    save();
    console.log(`${report['resultado']}${falhas.map((f) => `\n  - ${f}`).join('')}`);
    return falhas.length === 0 && modo === 'verificar' ? 0 : 1;
  }

  // publicar: o cliente da produção só é criado dentro de connect(), depois dos gates.
  let before: AcceptanceSnapshot | null = null;
  let productionDb: SupabaseClient | null = null;
  const outcome = await publishToProduction({
    gates, approvedStagingIds: ids,
    connect: async () => {
      productionDb = productionClient(env);
      before = await snapshot(productionDb, stagingDb);
      const er = await EntityResolutionRepositoryFactory.forSupabase();
      return { stagingDb, productionDb, decisionRepo: er.decision };
    },
  });
  if (outcome.status === 'refused') {
    Object.assign(report, { resultado: 'RECUSADO', falhas: outcome.gates.falhas });
    save();
    console.log(`RECUSADO${outcome.gates.falhas.map((f) => `\n  - ${f}`).join('')}`);
    return 1;
  }

  Object.assign(report, { resultado: 'PUBLICADO', resumo: outcome.summary });
  let ok = outcome.summary.status === 'success';
  if (firstPublication && ids.length === 1 && productionDb && before) {
    const after = await snapshot(productionDb, stagingDb);
    const acc = checkFirstPublication({
      before, after, productKey: PILOT_PRODUCT, approvedStagingId: ids[0]!,
      expectedLegacyCount: Number(need(env, 'EXPECTED_LEGACY')), centre: RICHMOND, radiusKm: RADIUS_KM,
      timeZone: productTimeZone(PILOT_PRODUCT), now: new Date(),
    });
    Object.assign(report, { aceitacao: acc.ok ? 'GO' : 'NO-GO', aceitacao_falhas: acc.falhas, nova_linha: acc.novaLinha });
    ok = ok && acc.ok;
  }
  save();
  console.log(`PUBLICADO: ${JSON.stringify(outcome.summary.metrics)}; aceitação ${String(report['aceitacao'] ?? 'n/a')}${((report['aceitacao_falhas'] as string[] | undefined) ?? []).map((f) => `\n  - ${f}`).join('')}`);
  return ok ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().then((c) => process.exit(c)).catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  });
}
