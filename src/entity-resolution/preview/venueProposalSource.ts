/**
 * Propostas de venue por actividade para a triagem do Admin. SÓ LEITURA.
 *
 * Para um produto com configuração (config/<produto>.json), lê o instantâneo
 * do staging (SELECT) e corre a pré-visualização; devolve, por actividade, o
 * resumo da proposta. Produto sem configuração → sem propostas (mapa vazio),
 * e a triagem mantém o comportamento anterior. Nada é gravado.
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadPreviewConfig } from './config.js';
import { readSnapshot } from './snapshot.js';
import { previewVenueAssociations, type PreviewConfig, type PreviewOutcome } from './venueAssociationPreview.js';

export interface VenueProposalBrief {
  outcome: PreviewOutcome;
  venue_id: string | null;
  venue_status: string | null;
  venue_name: string | null;
  needs_approval: boolean;
  reason: string;
}

export type VenueProposalSource = (productKey: string) => Promise<Map<string, VenueProposalBrief>>;

const configPath = (productKey: string) =>
  fileURLToPath(new URL(`./config/${productKey.replace(/[^a-z0-9-]/gi, '')}.json`, import.meta.url));

export function createVenueProposalSource(
  db: SupabaseClient,
  loadConfig: (productKey: string) => PreviewConfig | null = (p) => (existsSync(configPath(p)) ? loadPreviewConfig(configPath(p)) : null),
): VenueProposalSource {
  return async (productKey) => {
    const config = loadConfig(productKey);
    if (!config) return new Map();
    const snap = await readSnapshot(db, productKey);
    const report = previewVenueAssociations({
      activities: snap.activities, venues: snap.venues, humanDecisions: new Set(snap.human_decisions), config,
    });
    return new Map(report.proposals.map(p => [p.activity_id, {
      outcome: p.outcome, venue_id: p.venue?.id ?? null, venue_status: p.venue?.status ?? null, venue_name: p.venue?.name ?? null, needs_approval: p.venue?.needs_approval ?? false, reason: p.reason,
    }]));
  };
}
