/**
 * Aplicação das associações SEGURAS da pré-visualização (staging). Exige
 * autorização do PO: o CLI só a corre com --apply --confirm=staging
 * --esperado=<N>, sobre uma leitura nova do staging (nunca sobre um instantâneo).
 *
 * O que escreve: activities_staging.venue_resolution_status = 'matched',
 * resolved_venue_staging_id e resolution_confidence = 1 (as mesmas colunas que
 * o Entity Resolution já usa). Nada mais: não aprova venues, não muda
 * proposal_status, não cria decisões humanas.
 *
 * Compare-and-set: só actualiza se a linha AINDA estiver pending_review e
 * unresolved no mesmo produto. O que um humano tiver mudado depois da
 * pré-visualização fica como está (contado como "saltada").
 *
 * Por omissão só associa a venues approved/promoted. Associar a venues
 * pending_review é uma decisão do PO (includePendingVenues).
 *
 * A re-ingestão não desfaz a associação: activities_staging é inserido com
 * ON CONFLICT DO NOTHING e o ER só relê linhas unresolved/ambiguous.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { VenuePreviewReport } from './venueAssociationPreview.js';

export interface ApplyPlanItem { activity_id: string; venue_id: string; venue_name: string; rule: string }

export function planApply(report: VenuePreviewReport, opts: { includePendingVenues: boolean }): { plan: ApplyPlanItem[]; held: number } {
  const plan: ApplyPlanItem[] = [];
  let held = 0;
  for (const p of report.proposals) {
    if (p.outcome !== 'safe' || !p.venue) continue;
    if (p.venue.needs_approval && !opts.includePendingVenues) { held++; continue; }
    plan.push({ activity_id: p.activity_id, venue_id: p.venue.id, venue_name: p.venue.name, rule: p.rule });
  }
  return { plan, held };
}

/**
 * Guarda do número aprovado: o PO autoriza N associações vendo o plano; se a
 * releitura do staging der outro número, nada é escrito.
 */
export function assertExpectedCount(plan: readonly ApplyPlanItem[], expected: number | undefined): void {
  if (expected === undefined || !Number.isInteger(expected) || expected < 0) {
    throw new Error('--apply exige --esperado=<N> (o número de associações aprovado pelo PO)');
  }
  if (plan.length !== expected) {
    throw new Error(`plano com ${plan.length} associações, aprovadas ${expected}: nada foi escrito (refazer a pré-visualização e pedir nova aprovação)`);
  }
}

export interface ApplyResult { applied: ApplyPlanItem[]; skipped: string[] }

const activities = (db: SupabaseClient) => db.schema('staging').from('activities_staging');

export async function applyAssociations(db: SupabaseClient, productKey: string, plan: readonly ApplyPlanItem[]): Promise<ApplyResult> {
  const applied: ApplyPlanItem[] = [];
  const skipped: string[] = [];
  for (const item of plan) {
    const { data, error } = await activities(db)
      .update({ venue_resolution_status: 'matched', resolved_venue_staging_id: item.venue_id, resolution_confidence: 1 })
      .eq('id', item.activity_id)
      .eq('product_key', productKey)
      .eq('proposal_status', 'pending_review')
      .eq('venue_resolution_status', 'unresolved')
      .select('id');
    if (error) throw new Error(`associação ${item.activity_id}: ${error.message} (aplicadas até aqui: ${applied.length})`);
    if ((data ?? []).length === 1) applied.push(item); else skipped.push(item.activity_id);
  }
  return { applied, skipped };
}

/** Pós-verificação (só SELECT): cada associação aplicada está matched no venue certo. */
export async function verifyApplied(
  db: SupabaseClient, productKey: string, applied: readonly ApplyPlanItem[],
): Promise<{ ok: number; divergent: string[] }> {
  if (applied.length === 0) return { ok: 0, divergent: [] };
  const { data, error } = await activities(db)
    .select('id, venue_resolution_status, resolved_venue_staging_id')
    .eq('product_key', productKey)
    .in('id', applied.map(a => a.activity_id));
  if (error) throw new Error(`verificação: ${error.message}`);
  type Row = { id: string; venue_resolution_status: string; resolved_venue_staging_id: string | null };
  const byId = new Map(((data ?? []) as Row[]).map(r => [r.id, r]));
  const divergent = applied.filter(a => {
    const r = byId.get(a.activity_id);
    return !r || r.venue_resolution_status !== 'matched' || r.resolved_venue_staging_id !== a.venue_id;
  }).map(a => a.activity_id);
  return { ok: applied.length - divergent.length, divergent };
}

/**
 * Desfazer (também exige --confirm=staging): repõe unresolved só nas linhas que
 * continuam EXACTAMENTE como esta ferramenta as deixou (matched, no mesmo venue,
 * confiança 1, ainda pending_review). O que um humano mudou depois fica.
 */
export async function undoAssociations(
  db: SupabaseClient, productKey: string, applied: readonly ApplyPlanItem[],
): Promise<{ reverted: string[]; kept: string[] }> {
  const reverted: string[] = [];
  const kept: string[] = [];
  for (const a of applied) {
    const { data, error } = await activities(db)
      .update({ venue_resolution_status: 'unresolved', resolved_venue_staging_id: null, resolution_confidence: null })
      .eq('id', a.activity_id)
      .eq('product_key', productKey)
      .eq('proposal_status', 'pending_review')
      .eq('venue_resolution_status', 'matched')
      .eq('resolved_venue_staging_id', a.venue_id)
      .eq('resolution_confidence', 1)
      .select('id');
    if (error) throw new Error(`desfazer ${a.activity_id}: ${error.message} (revertidas até aqui: ${reverted.length})`);
    ((data ?? []).length === 1 ? reverted : kept).push(a.activity_id);
  }
  return { reverted, kept };
}
