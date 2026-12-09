/**
 * Pré-visualização da associação actividade → venue existente. SÓ LEITURA.
 *
 * Calcula, para cada actividade pending_review do produto, se há um venue
 * existente seguro, se precisa de revisão ou se não há correspondência, com
 * o porquê. Não escreve no staging, não aprova venues, não muda estados.
 *
 * Uso:
 *   # staging (envGuard: VIVERE_ENV=staging, SUPABASE_URL, SUPABASE_SERVICE_KEY); só SELECT
 *   npx tsx scripts/venue-association-preview.ts --product-key=<produto> --out=<dir>
 *   # offline, a partir de um instantâneo JSON { activities, venues, human_decisions }
 *   npx tsx scripts/venue-association-preview.ts --product-key=… --from-snapshot=<f.json> --out=<dir>
 *
 *   # ESCRITA (só com autorização do PO): aplica as associações seguras, relendo o staging.
 *   # --esperado=<N> é o número do plano que o PO aprovou; se a releitura der outro, nada é escrito.
 *   npx tsx scripts/venue-association-preview.ts --product-key=… --out=<dir> --apply --confirm=staging --esperado=<N> [--incluir-venues-pendentes]
 *
 *   # DESFAZER (só com autorização do PO): reverte o que uma aplicação gravou e ninguém mudou depois
 *   npx tsx scripts/venue-association-preview.ts --product-key=… --out=<dir> --desfazer=<dir>/aplicacao-venues.json --confirm=staging
 *
 * Saída: <dir>/previa-venues.json, <dir>/previa-venues.md, <dir>/plano-escrita.json
 * (o que --apply gravaria, sem escrever) e, a partir do staging,
 * <dir>/instantaneo.json (para repetir offline).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  previewVenueAssociations, type PreviewActivity, type PreviewConfig, type PreviewVenue, type VenuePreviewReport,
} from '../src/entity-resolution/preview/venueAssociationPreview';
import { loadPreviewConfig } from '../src/entity-resolution/preview/config';
import {
  applyAssociations, assertExpectedCount, planApply, undoAssociations, verifyApplied, type ApplyPlanItem,
} from '../src/entity-resolution/preview/venueAssociationApply';

export { readSnapshot, type VenueSnapshot } from '../src/entity-resolution/preview/snapshot';
import type { VenueSnapshot } from '../src/entity-resolution/preview/snapshot';
import { readSnapshot } from '../src/entity-resolution/preview/snapshot';

const OUTCOME_PT = { safe: 'Associação segura', review: 'Rever', not_found: 'Sem venue existente', kept: 'Preservada' } as const;

export function toMarkdown(r: VenuePreviewReport, generatedAt: string, plan?: { plan: readonly ApplyPlanItem[]; held: number }): string {
  const s = r.summary;
  const L: string[] = [
    `# Pré-visualização da associação de venues — ${r.product_key}`, '',
    `Gerada a ${generatedAt}. **Só leitura:** nada foi gravado, nenhum venue foi aprovado e nenhum estado mudou.`, '',
    '| Resultado | Actividades |', '|---|---|',
    `| Associação segura | ${s.safe} (das quais ${s.safe_needing_venue_approval} com o venue ainda por aprovar) |`,
    `| Rever | ${s.review} |`, `| Sem venue existente | ${s.not_found} |`, `| Preservadas (decisão humana ou já resolvidas) | ${s.kept} |`,
    `| **Total pending_review** | **${s.total}** |`, '',
    '## Por regra', '', ...Object.entries(r.by_rule).sort((a, b) => b[1] - a[1]).map(([k, v]) => `- \`${k}\`: ${v}`), '',
  ];
  if (plan) {
    L.push('## Plano de escrita (o que --apply gravaria; nada foi gravado)', '',
      `**${plan.plan.length}** associações a venues já aprovados; ${plan.held} retidas porque o venue ainda está por aprovar.`,
      `Para autorizar exactamente estas: \`--apply --confirm=staging --esperado=${plan.plan.length}\`.`, '');
    if (plan.plan.length) {
      L.push('| Actividade (id) | Venue | Regra |', '|---|---|---|',
        ...plan.plan.map(p => `| ${r.proposals.find(x => x.activity_id === p.activity_id)?.title.replace(/\|/g, '/') ?? ''} (\`${p.activity_id}\`) | ${p.venue_name.replace(/\|/g, '/')} | ${p.rule} |`), '');
    }
  }
  if (r.venues_unlocking.length) {
    L.push('## Venues pendentes que desbloqueiam associações seguras', '', 'Aprovar o venue (decisão humana) permite associar estas actividades.', '',
      '| Venue | Estado | Actividades |', '|---|---|---|', ...r.venues_unlocking.map(u => `| ${u.venue_name} | ${u.status} | ${u.activities} |`), '');
  }
  if (r.duplicates.length) {
    L.push('## Possíveis venues duplicados ou locais partilhados', '', ...r.duplicates.map(d => `- **${d.kind === 'possible_duplicate' ? 'possível duplicado' : 'local partilhado'}**: ${d.a.name} ↔ ${d.b.name}: ${d.why}`), '');
  }
  if (r.excluded_venues.length) L.push('## Venues excluídos da associação', '', ...r.excluded_venues.map(e => `- ${e.name}: ${e.why}`), '');
  for (const o of ['safe', 'review', 'not_found', 'kept'] as const) {
    const ps = r.proposals.filter(p => p.outcome === o);
    if (!ps.length) continue;
    L.push(`## ${OUTCOME_PT[o]} (${ps.length})`, '', '| Actividade | Menção | Venue / candidatos | Porquê |', '|---|---|---|---|');
    for (const p of ps) {
      const v = p.venue ? `${p.venue.name}${p.venue.needs_approval ? ' (venue por aprovar)' : ''}`
        : p.candidates.map(c => `${c.venue_name} (${c.why})`).join('; ') || '—';
      L.push(`| ${p.title.replace(/\|/g, '/')} | ${p.mention ?? '—'} | ${v.replace(/\|/g, '/')} | ${p.reason.replace(/\|/g, '/')} |`);
    }
    L.push('');
  }
  return L.join('\n');
}

const arg = (argv: string[], name: string) => argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);

export async function main(argv = process.argv.slice(2), loadDb?: () => SupabaseClient): Promise<VenuePreviewReport | null> {
  const productKey = arg(argv, 'product-key');
  const out = arg(argv, 'out');
  if (!productKey || !out) throw new Error('uso: --product-key=<produto> --out=<dir> [--from-snapshot=<f.json>] [--config=<f.json>]');
  const cfgPath = arg(argv, 'config') ?? fileURLToPath(new URL(`../src/entity-resolution/preview/config/${productKey}.json`, import.meta.url));
  const config = loadPreviewConfig(cfgPath);
  if (config.product_key !== productKey) throw new Error(`configuração de ${config.product_key}, pedida ${productKey}`);

  const apply = argv.includes('--apply');
  const undo = arg(argv, 'desfazer');
  if (apply && undo) throw new Error('--apply e --desfazer são exclusivos');
  if ((apply || undo) && arg(argv, 'confirm') !== 'staging') throw new Error(`${apply ? '--apply' : '--desfazer'} exige --confirm=staging`);
  if ((apply || undo) && arg(argv, 'from-snapshot')) throw new Error('a escrita relê o staging: não aceita --from-snapshot');
  const esperadoRaw = arg(argv, 'esperado');
  const expected = esperadoRaw !== undefined && /^\d+$/.test(esperadoRaw) ? Number(esperadoRaw) : undefined;
  if (apply && expected === undefined) throw new Error('--apply exige --esperado=<N> (o número de associações aprovado pelo PO)');
  const dir = resolve(out);
  mkdirSync(dir, { recursive: true });

  if (undo) {
    const rec = JSON.parse(readFileSync(undo, 'utf8')) as { product_key?: string; applied?: ApplyPlanItem[] };
    if (rec.product_key !== productKey || !Array.isArray(rec.applied)) throw new Error(`${undo} não é uma aplicação de ${productKey}`);
    const { getSupabaseClient } = await import('../src/persistence/client/supabase');
    const res = await undoAssociations((loadDb ?? getSupabaseClient)(), productKey, rec.applied);
    writeFileSync(join(dir, 'desfazer-venues.json'), JSON.stringify({ at: new Date().toISOString(), product_key: productKey, from: undo, ...res }, null, 2));
    console.log(`ESCRITA staging (desfazer): revertidas ${res.reverted.length}, mantidas (mudaram depois) ${res.kept.length}`);
    return null;
  }
  const from = arg(argv, 'from-snapshot');
  let snap: VenueSnapshot;
  let db: SupabaseClient | null = null;
  if (from) snap = JSON.parse(readFileSync(from, 'utf8')) as VenueSnapshot;
  else {
    const { getSupabaseClient } = await import('../src/persistence/client/supabase');
    db = (loadDb ?? getSupabaseClient)();
    snap = await readSnapshot(db, productKey);
    writeFileSync(join(dir, 'instantaneo.json'), JSON.stringify(snap, null, 2));
  }
  const report = previewVenueAssociations({ activities: snap.activities, venues: snap.venues, humanDecisions: new Set(snap.human_decisions), config });
  const at = new Date().toISOString();
  const planned = planApply(report, { includePendingVenues: argv.includes('--incluir-venues-pendentes') });
  writeFileSync(join(dir, 'previa-venues.json'), JSON.stringify({ generated_at: at, read_only: true, ...report }, null, 2));
  writeFileSync(join(dir, 'plano-escrita.json'), JSON.stringify({ generated_at: at, product_key: productKey, written: false, ...planned }, null, 2));
  writeFileSync(join(dir, 'previa-venues.md'), toMarkdown(report, at, planned));
  const s = report.summary;
  console.log(`pré-visualização (só leitura): ${s.total} pendentes → seguras ${s.safe} (venue por aprovar: ${s.safe_needing_venue_approval}), rever ${s.review}, sem venue ${s.not_found}, preservadas ${s.kept}`);
  console.log(`plano de escrita: ${planned.plan.length} associações (retidas, venue por aprovar: ${planned.held})`);
  if (apply && db) {
    assertExpectedCount(planned.plan, expected);
    const result = await applyAssociations(db, productKey, planned.plan);
    // Registo ANTES da verificação: é o que --desfazer usa, mesmo que a verificação falhe.
    const rec = { at: new Date().toISOString(), product_key: productKey, planned: planned.plan.length, held_pending_venues: planned.held, ...result };
    writeFileSync(join(dir, 'aplicacao-venues.json'), JSON.stringify(rec, null, 2));
    const check = await verifyApplied(db, productKey, result.applied);
    writeFileSync(join(dir, 'aplicacao-venues.json'), JSON.stringify({ ...rec, verification: check }, null, 2));
    console.log(`ESCRITA staging: associadas ${result.applied.length}, saltadas (mudaram desde a leitura) ${result.skipped.length}, retidas (venue por aprovar) ${planned.held}; verificadas ${check.ok}`);
    if (check.divergent.length) throw new Error(`verificação falhou em ${check.divergent.length}: ${check.divergent.join(', ')} (desfazer com --desfazer=${join(dir, 'aplicacao-venues.json')})`);
  }
  return report;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((err) => { console.error(err instanceof Error ? err.message : String(err)); process.exit(1); });
}
