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
 * Código de saída: 0 OK; 1 se algum passo falhou ou houve duplicados depois da escrita.
 * Nunca aprova, promove nem publica (publicationGuard bloqueia produtos não-BR até U8).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRunSummary, renderRunSummaryMarkdown, type StepResult } from '../src/operations/richmondWeeklyReport';
import { parseStagingSnapshot, type StagingSnapshotRow } from '../src/persistence/stagingSnapshot';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PRODUCT = ['vivere', '60', 'plus', 'uk', 'test'].join('-');

const arg = (argv: readonly string[], name: string) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

export interface WeeklyOptions {
  out: string; apply: boolean; catalog?: string; stagingSnapshot?: string; fishIcsFile?: string; today?: string;
}

export function parseWeeklyArgs(argv: readonly string[]): WeeklyOptions {
  const out = arg(argv, 'out');
  if (!out) throw new Error('--out=<pasta> é obrigatório');
  const apply = argv.includes('--apply');
  if (apply && arg(argv, 'confirm') !== 'staging') throw new Error('RECUSA: --apply exige --confirm=staging');
  const stagingSnapshot = arg(argv, 'staging-snapshot');
  if (apply && stagingSnapshot) throw new Error('RECUSA: --staging-snapshot só em simulação (na escrita o estado é lido da BD)');
  const known = new Set(['out', 'apply', 'confirm', 'catalog', 'staging-snapshot', 'fish-ics-file', 'today']);
  for (const a of argv.slice(2)) {
    const name = a.replace(/^--/, '').split('=')[0]!;
    if (!a.startsWith('--') || !known.has(name)) throw new Error(`opção desconhecida: ${a}`);
  }
  // Os passos correm com cwd na raiz do repo: caminhos absolutos.
  const abs = (p: string | undefined) => (p ? resolve(p) : undefined);
  return { out: resolve(out), apply, catalog: abs(arg(argv, 'catalog')), stagingSnapshot: abs(stagingSnapshot), fishIcsFile: abs(arg(argv, 'fish-ics-file')), today: arg(argv, 'today') };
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

const readJson = <T>(path: string): T | null => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as T : null);

export async function main(argv: readonly string[] = process.argv): Promise<number> {
  const o = parseWeeklyArgs(argv);
  mkdirSync(o.out, { recursive: true });
  const args = stepArgs(o);

  // Escrita: valida o envGuard ANTES de qualquer pedido às fontes.
  let db: Awaited<ReturnType<typeof import('../src/persistence/client/supabase')['getSupabaseClient']>> | null = null;
  if (o.apply) db = (await import('../src/persistence/client/supabase')).getSupabaseClient();

  console.log(`=== Richmond semanal — ${o.apply ? 'ESCRITA EM STAGING' : 'SIMULAÇÃO (nada é gravado)'} — saída ${o.out} ===`);
  const steps: StepResult[] = [];
  steps.push(runStep('u3a', args.u3a, o.out));
  const prev = runStep('fish-preview', args['fish-preview'], o.out);
  steps.push(prev);
  steps.push(prev.status === 'ok' ? runStep('fish', args.fish, o.out) : { step: 'fish', status: 'saltado', exit_code: null, error: 'preview-fish falhou' });
  steps.push(runStep('curadoria', args.curadoria, o.out));
  for (const s of steps) console.log(`  ${s.step}: ${s.status}${s.error ? ` — ${s.error}` : ''}`);

  let staging: StagingSnapshotRow[] | null = null;
  let stagingLabel = 'não verificado (simulação sem --staging-snapshot)';
  if (db) {
    const { stagingRowsForProduct } = await import('../src/persistence/stagingState');
    staging = await stagingRowsForProduct(db, PRODUCT);
    const csv = ['source_key,source_item_id,proposal_status', ...staging.map((r) => `${r.source_key},${r.source_item_id},${r.proposal_status}`)].join('\n') + '\n';
    writeFileSync(join(o.out, 'staging-depois.csv'), csv);
    stagingLabel = `lido da BD depois da execução (${staging.length} linhas; staging-depois.csv)`;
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
    staging, stagingLabel, catalogLabel: o.catalog ?? null,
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
