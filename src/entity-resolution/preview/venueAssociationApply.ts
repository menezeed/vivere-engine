/**
 * Aplicação das associações SEGURAS da pré-visualização (staging). Exige
 * autorização do PO: o CLI só a corre com --apply --confirm=staging, sobre uma
 * leitura nova do staging (nunca sobre um instantâneo).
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

export interface ApplyResult { applied: string[]; skipped: string[] }

export async function applyAssociations(db: SupabaseClient, productKey: string, plan: readonly ApplyPlanItem[]): Promise<ApplyResult> {
  const applied: string[] = [];
  const skipped: string[] = [];
  for (const item of plan) {
    const { data, error } = await db.schema('staging').from('activities_staging')
      .update({ venue_resolution_status: 'matched', resolved_venue_staging_id: item.venue_id, resolution_confidence: 1 })
      .eq('id', item.activity_id)
      .eq('product_key', productKey)
      .eq('proposal_status', 'pending_review')
      .eq('venue_resolution_status', 'unresolved')
      .select('id');
    if (error) throw new Error(`associação ${item.activity_id}: ${error.message} (aplicadas até aqui: ${applied.length})`);
    ((data ?? []).length === 1 ? applied : skipped).push(item.activity_id);
  }
  return { applied, skipped };
}
