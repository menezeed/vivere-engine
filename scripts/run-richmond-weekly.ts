/**
 * Execução semanal de Richmond (piloto UK) — SÓ STAGING, nunca publica.
 *
 * Corre, por esta ordem e cada um no seu processo:
 *   1. ingest-u3a      (API pública da u3a + postcodes.io; idempotente)
 *   2. preview-fish    (1 pedido HTTP ao ICS público, ou --fish-ics-file)
 *   3. ingest-fish     (só sobre o snapshot do passo 2; idempotente; retém duplicados do catálogo)
 *   4. ingest-curated  (factos versionados; 0 pedidos HTTP; Age UK recusada pelo gate de termos)
 * e escreve em --out um relatório por passo e resumo.json + resumo.md
 * (fonte, recolhidos, novos, já em staging, duplicados, excluídos,
 * elegibilidade, pending_review e alertas).
 *
 * Simulação (por omissão; sem cliente Supabase, nada é gravado):
 *   npx tsx scripts/run-richmond-weekly.ts --out=<pasta> \
 *     [--staging-snapshot=<csv só de leitura>] [--catalog=<inventário CSV | JSON /catalog>] \
 *     [--fish-ics-file=<ficheiro.ics>] [--today=YYYY-MM-DD]
 *
 * Escrita em staging (autorização do PO; envGuard recusa produção):
 *   npx tsx --env-file=<ambiente de staging, fora do repo> scripts/run-richmond-weekly.ts \
 *     --out=<pasta> --apply --confirm=staging [--catalog=<…>]
 *   No fim lê o staging (só leitura) e grava staging-depois.csv, que serve de
 *   --staging-snapshot à simulação da semana seguinte.
 *
 * Preflight SÓ DE LEITURA (antes da primeira escrita; não corre nenhuma etapa):
 *   npx tsx --env-file=<ambiente de staging> scripts/run-richmond-weekly.ts \
 *     --out=<pasta> --preflight --confirm=staging [--expect-new=0 --expect-pending=148]
 *   Valida o envGuard (só staging), lê o estado do staging (staging-antes.csv),
 *   as ingestion_runs em "running", o nº de revisões de elegibilidade e os
 *   venues em venues_staging (staging-venues-antes.csv).
 *
 * Na escrita, o estado é lido ANTES e DEPOIS (só leitura) e comparado:
 * linhas removidas, decisões humanas alteradas (proposal_status, revisões de
 * elegibilidade), séries duplicadas e, com --expect-new / --expect-pending,
 * os números combinados (--expect-new-venues para venues_staging).
 * Qualquer falha → código 1 e checkpoint.json.
 *
 * Fontes (--fontes=todas|disponiveis|fish; por omissão todas):
 *   disponiveis = u3a + curadoria (Greenwood, Good Neighbours). A FiSH fica PENDENTE
 *     (o ICS devolve HTTP 403 aos runners do GitHub, 05/12/2026); nunca conta como sucesso.
 *   fish = só a FiSH (preview + ingest), para correr num local permitido.
 *   Os passos não seleccionados ficam 'excluido' e o relatório lista as fontes pendentes.
 *
 * Código de saída: 0 OK; 1 se algum passo falhou, houve duplicados ou um critério do checkpoint falhou.
 * Nunca aprova, promove nem publica (publicationGuard bloqueia produtos não-BR até U8).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRunSummary, renderRunSummaryMarkdown, type StepResult } from '../src/operations/richmondWeeklyReport';
import { parseStagingSnapshot, type StagingSnapshotRow } from '../src/persistence/stagingSnapshot';
import { checkpointFailures, compareStaging, preflightFailures, type CheckpointExpectations } from '../src/operations/stagingCheckpoint';

const SOURCES = ['u3a_richmond', 'fish_neighbourhood_care', 'greenwood_hhhvc', 'richmond_good_neighbours'] as const;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PRODUCT = ['vivere', '60', 'plus', 'uk', 'test'].join('-');

const arg = (argv: readonly string[], name: string) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

export const SOURCE_SETS = {
  todas: ['u3a', 'fish-preview', 'fish', 'curadoria'],
  disponiveis: ['u3a', 'curadoria'],
  fish: ['fish-preview', 'fish'],
} as const satisfies Record<string, ReadonlyArray<StepResult['step']>>;
export type SourceSet = keyof typeof SOURCE_SETS;

export interface WeeklyOptions {
  fontes: SourceSet;
  out: string; apply: boolean; preflight: boolean; expect: CheckpointExpectations; expectNewVenues?: number; catalog?: string; stagingSnapshot?: string; fishIcsFile?: string; today?: string;
}

export function parseWeeklyArgs(argv: readonly string[]): WeeklyOptions {
  const out = arg(argv, 'out');
  if (!out) throw new Error('--out=<pasta> é obrigatório');
  const apply = argv.includes('--apply');
  const preflight = argv.includes('--preflight');
  if (apply && preflight) throw new Error('RECUSA: --preflight é só leitura; não combina com --apply');
  if ((apply || preflight) && arg(argv, 'confirm') !== 'staging') throw new Error(`RECUSA: ${apply ? '--apply' : '--preflight'} exige --confirm=staging`);
  const int = (name: string): number | undefined => {
    const v = arg(argv, name);
    if (v === undefined) return undefined;
    if (!/^\d+$/.test(v)) throw new Error(`--${name} tem de ser um inteiro >= 0`);
    return Number(v);
  };
  const expect: CheckpointExpectations = { newRows: int('expect-new'), pendingAfter: int('expect-pending') };
  const stagingSnapshot = arg(argv, 'staging-snapshot');
  if ((apply || preflight) && stagingSnapshot) throw new Error('RECUSA: --staging-snapshot só em simulação (na escrita o estado é lido da BD)');
  const fontes = (arg(argv, 'fontes') ?? 'todas') as SourceSet;
  if (!Object.hasOwn(SOURCE_SETS, fontes)) throw new Error(`--fontes tem de ser ${Object.keys(SOURCE_SETS).join('|')}`);
  const known = new Set(['fontes', 'out', 'apply', 'preflight', 'confirm', 'expect-new', 'expect-pending', 'expect-new-venues', 'catalog', 'staging-snapshot', 'fish-ics-file', 'today']);
  for (const a of argv.slice(2)) {
    const name = a.replace(/^--/, '').split('=')[0]!;
    if (!a.startsWith('--') || !known.has(name)) throw new Error(`opção desconhecida: ${a}`);
  }
  // Os passos correm com cwd na raiz do repo: caminhos absolutos.
  const abs = (p: string | undefined) => (p ? resolve(p) : undefined);
  return { fontes, out: resolve(out), apply, preflight, expect, expectNewVenues: int('expect-new-venues'), catalog: abs(arg(argv, 'catalog')), stagingSnapshot: abs(stagingSnapshot), fishIcsFile: abs(arg(argv, 'fish-ics-file')), today: arg(argv, 'today') };
}

/** Argumentos de cada passo (função pura, testada). */
export function stepArgs(o: WeeklyOptions): Record<'u3a' | 'fish-preview' | 'fish' | 'curadoria', string[]> {
  const p = (f: string) => join(o.out, f);
  const today = o.today ? [`--today=${o.today}`] : [];
  const catalog = o.catalog ? [`--catalog=${o.catalog}`] : [];
  const snap = !o.apply && o.stagingSnapshot ? [`--staging-snapshot=${o.stagingSnapshot}`] : [];
  const write = o.apply ? ['--apply', '--confirm=staging'] : [];
  return {
    u3a: [...(o.apply ? [] : ['--dry-run']), ...snap, ...catalog, `--report=${p('u3a.json')}`],
    'fish-preview': [`--report=${p('fish-preview.json')}`, ...(o.fishIcsFile ? [`--ics-file=${o.fishIcsFile}`] : []), ...today],
    fish: [`--snapshot=${p('fish-preview.json')}`, ...write, ...snap, ...catalog, ...today, `--report=${p('fish.json')}`],
    curadoria: [...write, ...snap, ...catalog, ...today, `--report=${p('curated.json')}`],
  };
}

const SCRIPTS = { u3a: 'ingest-u3a.ts', 'fish-preview': 'preview-fish.ts', fish: 'ingest-fish.ts', curadoria: 'ingest-curated.ts' } as const;

function runStep(step: StepResult['step'], args: string[], out: string): StepResult {
  const r = spawnSync(process.execPath, ['--import', 'tsx', join(ROOT, 'scripts', SCRIPTS[step]), ...args], {
    cwd: ROOT, env: process.env, encoding: 'utf8', timeout: 10 * 60_000,
  });
  writeFileSync(join(out, `${step}.log`), `${r.stdout ?? ''}\n--- stderr ---\n${r.stderr ?? ''}`);
  if (r.status === 0) return { step, status: 'ok', exit_code: 0 };
  const lastLine = (r.stderr || r.stdout || String(r.error ?? '')).trim().split(/\r?\n/).pop() ?? 'erro sem mensagem';
  return { step, status: 'falhou', exit_code: r.status, error: lastLine.slice(0, 300) };
}

const toCsv = (rows: readonly StagingSnapshotRow[]) =>
  ['source_key,source_item_id,proposal_status', ...[...rows].sort((a, b) => `${a.source_key}/${a.source_item_id}`.localeCompare(`${b.source_key}/${b.source_item_id}`)).map((r) => `${r.source_key},${r.source_item_id},${r.proposal_status}`)].join('\n') + '\n';
const countStatus = (rows: readonly StagingSnapshotRow[]) => rows.reduce<Record<string, number>>((m, r) => ((m[r.proposal_status] = (m[r.proposal_status] ?? 0) + 1), m), {});

const readJson = <T>(path: string): T | null => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as T : null);

export async function main(argv: readonly string[] = process.argv): Promise<number> {
  const o = parseWeeklyArgs(argv);
  mkdirSync(o.out, { recursive: true });
  const args = stepArgs(o);

  // Escrita: valida o envGuard ANTES de qualquer pedido às fontes.
  let db: Awaited<ReturnType<typeof import('../src/persistence/client/supabase')['getSupabaseClient']>> | null = null;
  let before: { rows: StagingSnapshotRow[]; venues: StagingSnapshotRow[]; reviews: number } | null = null;
  if (o.apply || o.preflight) {
    db = (await import('../src/persistence/client/supabase')).getSupabaseClient();
    const guard = (await import('../src/lib/envGuard')).assertEnvironment();
    const st = await import('../src/persistence/stagingState');
    const rows = await st.stagingRowsForProduct(db, PRODUCT);
    const venues = await st.stagingVenueRowsForProduct(db, PRODUCT);
    const reviews = await st.eligibilityReviewCount(db);
    const running = await st.runningRunSources(db, SOURCES);
    before = { rows, venues, reviews };
    writeFileSync(join(o.out, 'staging-antes.csv'), toCsv(rows));
    writeFileSync(join(o.out, 'staging-venues-antes.csv'), toCsv(venues));
    const failures = [
      ...preflightFailures(rows, running, o.expect),
      ...preflightFailures(venues, [], {}).map((f) => f.replace('FALHA preflight:', 'FALHA preflight (venues):')),
    ];
    const pf = {
      gerado_em: new Date().toISOString(), modo: o.preflight ? 'PREFLIGHT (só leitura)' : 'ESCRITA EM STAGING (estado antes)',
      ambiente: { environment: guard.environment, project_ref: guard.projectRef, url: guard.supabaseUrl,
        formato_da_chave: guard.serviceKeyFormat, ligacao_chave_projecto: guard.serviceKeyProjectBinding },
      staging: { linhas: rows.length, por_estado: countStatus(rows), revisoes_elegibilidade: reviews, runs_em_running: running,
        venues: { linhas: venues.length, por_estado: countStatus(venues) } },
      esperado: { ...o.expect, newVenues: o.expectNewVenues }, falhas: failures,
    };
    writeFileSync(join(o.out, 'preflight.json'), JSON.stringify(pf, null, 2));
    console.log(JSON.stringify(pf, null, 2));
    if (o.preflight) return failures.length > 0 ? 1 : 0;
    if (failures.length > 0) { console.error('RECUSA: o preflight falhou; nada foi escrito.'); return 1; }
  }

  console.log(`=== Richmond semanal — ${o.apply ? 'ESCRITA EM STAGING' : 'SIMULAÇÃO (nada é gravado)'} — saída ${o.out} ===`);
  console.log(`Fontes: ${o.fontes} (${SOURCE_SETS[o.fontes].join(', ')})`);
  const selected = new Set<StepResult['step']>(SOURCE_SETS[o.fontes]);
  const excluded = (step: StepResult['step']): StepResult => ({ step, status: 'excluido', exit_code: null, error: `não seleccionada (--fontes=${o.fontes})` });
  const steps: StepResult[] = [];
  steps.push(selected.has('u3a') ? runStep('u3a', args.u3a, o.out) : excluded('u3a'));
  if (selected.has('fish-preview')) {
    const prev = runStep('fish-preview', args['fish-preview'], o.out);
    steps.push(prev);
    steps.push(prev.status === 'ok' ? runStep('fish', args.fish, o.out) : { step: 'fish', status: 'saltado', exit_code: null, error: 'preview-fish falhou' });
  } else {
    steps.push(excluded('fish-preview'), excluded('fish'));
  }
  steps.push(selected.has('curadoria') ? runStep('curadoria', args.curadoria, o.out) : excluded('curadoria'));
  for (const s of steps) console.log(`  ${s.step}: ${s.status}${s.error ? ` — ${s.error}` : ''}`);

  let staging: StagingSnapshotRow[] | null = null;
  let stagingLabel = 'não verificado (simulação sem --staging-snapshot)';
  const extraAlerts: string[] = [];
  if (db && before) {
    const st = await import('../src/persistence/stagingState');
    staging = await st.stagingRowsForProduct(db, PRODUCT);
    writeFileSync(join(o.out, 'staging-depois.csv'), toCsv(staging));
    stagingLabel = `lido da BD depois da execução (${staging.length} linhas; staging-depois.csv)`;
    const cmp = compareStaging(before.rows, staging, { before: before.reviews, after: await st.eligibilityReviewCount(db) });
    const venuesAfter = await st.stagingVenueRowsForProduct(db, PRODUCT);
    writeFileSync(join(o.out, 'staging-venues-depois.csv'), toCsv(venuesAfter));
    const cmpVenues = compareStaging(before.venues, venuesAfter);
    const failures = [
      ...checkpointFailures(cmp, o.expect),
      ...checkpointFailures(cmpVenues, { newRows: o.expectNewVenues }).map((f) => f.replace('FALHA checkpoint:', 'FALHA checkpoint (venues):')),
    ];
    extraAlerts.push(...failures);
    writeFileSync(join(o.out, 'checkpoint.json'), JSON.stringify({
      esperado: { ...o.expect, newVenues: o.expectNewVenues }, cumprido: failures.length === 0, falhas: failures,
      comparacao: cmp, comparacao_venues: cmpVenues,
    }, null, 2));
  } else if (o.stagingSnapshot) {
    staging = parseStagingSnapshot(readFileSync(o.stagingSnapshot, 'utf8'));
    stagingLabel = `instantâneo ${o.stagingSnapshot} (${staging.length} linhas; pending_review = instantâneo + novos previstos)`;
  }

  const audit = JSON.parse(readFileSync(join(ROOT, 'src/review-api/eligibility/richmond-u3a-60plus.v1.json'), 'utf8')) as { items: Array<{ source_item_id: string; classification: string }> };
  const curatedDs = JSON.parse(readFileSync(join(ROOT, 'src/collectors/curated/richmond-curated-60plus.v1.json'), 'utf8')) as { organisations: Record<string, { reuse_basis?: string }> };

  const summary = buildRunSummary({
    now: new Date().toISOString(), apply: o.apply, steps,
    u3a: readJson(join(o.out, 'u3a.json')), fish: readJson(join(o.out, 'fish.json')), curated: readJson(join(o.out, 'curated.json')),
    u3aAudit: new Map(audit.items.map((i) => [i.source_item_id, i.classification])),
    blockedOrganisations: Object.entries(curatedDs.organisations).filter(([, v]) => v.reuse_basis === 'blocked_terms').map(([k]) => k),
    staging, stagingLabel, catalogLabel: o.catalog ?? null, extraAlerts,
  });
  writeFileSync(join(o.out, 'resumo.json'), JSON.stringify(summary, null, 2));
  writeFileSync(join(o.out, 'resumo.md'), renderRunSummaryMarkdown(summary));
  console.log(renderRunSummaryMarkdown(summary));
  return summary.falhou ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then((code) => process.exit(code)).catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
