/**
 * Fase E do RUNBOOK-PRODUCAO-RICHMOND: monta a entrada dos gates de
 * productionPublishGates.ts a partir de LEITURAS, sem decidir nada sozinho.
 *
 *   - pré-visualização da lista do PO: staging (decisão humana, elegibilidade, coordenadas);
 *   - elegibilidade: a mesma precedência do Admin (ReviewService): revisão humana
 *     válida (0033) e, sem ela, o dataset auditado; só confirmed_60plus passa no gate 4;
 *   - gate 2: relatório da simulação + duplicados CONFIRMADOS entre as actividades
 *     da lista e o catálogo publicado lido nessa simulação (publishedCatalogDuplicates);
 *   - primeira publicação: nenhuma actividade do produto ligada à produção no staging.
 *
 * Este módulo não escreve, não cria clientes e não lê variáveis de ambiente.
 * A escrita continua só em publishToProduction(), depois de TODOS os gates.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { RawActivityItem } from '../types/RawActivityItem.js';
import type { PreviewItem, ProductionPublishGateInput } from './productionPublishGates.js';
import { PRODUCTION_LINK } from './repositories/promotionLink.js';
import { humanReviewState, type EligibilityReviewRow } from '../review-api/eligibility/humanReview.js';
import type { EligibilityAuditIndex } from '../review-api/eligibility/eligibilityAudit.js';
import {
  candidateFromRawItem, extractPostcode, parsePublishedSnapshot, publishedCatalogDuplicates,
} from '../review-api/eligibility/catalogDuplicates.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Lista do PO: array JSON não vazio de UUIDs distintos. Qualquer outra coisa é recusada. */
export function parseApprovedStagingIds(json: string): string[] {
  let v: unknown;
  try { v = JSON.parse(json); } catch { throw new Error('lista do PO: JSON inválido'); }
  if (!Array.isArray(v) || v.length === 0) throw new Error('lista do PO: tem de ser um array JSON não vazio');
  const ids = v.map((x) => (typeof x === 'string' ? x.trim().toLowerCase() : ''));
  if (ids.some((x) => !UUID.test(x))) throw new Error('lista do PO: só UUIDs de staging.activities_staging');
  if (new Set(ids).size !== ids.length) throw new Error('lista do PO: ids repetidos');
  return ids;
}

/** Linha da lista do PO tal como está no staging (só o que os gates precisam). */
export interface ApprovedStagingRow {
  readonly id: string;
  readonly product_key: string;
  readonly proposal_status: string;
  readonly recurrence_type: string | null;
  readonly recurrence_days: number[] | null;
  readonly recurrence_time: string | null;
  readonly raw: Pick<RawActivityItem, 'source_key' | 'source_item_id' | 'title' | 'occurrences' | 'external_url'> & { raw_payload: Record<string, unknown> | null };
  readonly venue: { readonly address: string | null; readonly lat: number | null; readonly lng: number | null } | null;
}

/** Lê do staging as linhas da lista do PO e os seus venues. Só SELECT. */
export async function readApprovedStagingRows(stagingDb: SupabaseClient, ids: readonly string[]): Promise<ApprovedStagingRow[]> {
  const { data, error } = await stagingDb.schema('staging').from('activities_staging')
    .select(`id, product_key, proposal_status, resolved_venue_staging_id, recurrence_type, recurrence_days, recurrence_time,
      raw_activity_items!inner ( source_key, source_item_id, title, occurrences, external_url, raw_payload )`)
    .in('id', [...ids]);
  if (error) throw new Error(`leitura da lista do PO no staging: ${error.message}`);
  const rows = (data ?? []) as unknown as Array<Record<string, unknown>>;

  const venueIds = [...new Set(rows.map((r) => r['resolved_venue_staging_id'] as string | null).filter((x): x is string => !!x))];
  const venues = new Map<string, { address: string | null; lat: number | null; lng: number | null }>();
  if (venueIds.length > 0) {
    const v = await stagingDb.schema('staging').from('venues_staging')
      .select('id, raw_venue_items!inner ( address, lat, lng )').in('id', venueIds);
    if (v.error) throw new Error(`leitura dos venues da lista do PO no staging: ${v.error.message}`);
    for (const r of (v.data ?? []) as unknown as Array<Record<string, unknown>>) {
      const raw = r['raw_venue_items'] as Record<string, unknown>;
      venues.set(r['id'] as string, { address: (raw['address'] as string | null) ?? null, lat: (raw['lat'] as number | null) ?? null, lng: (raw['lng'] as number | null) ?? null });
    }
  }

  return rows.map((r) => {
    const raw = r['raw_activity_items'] as Record<string, unknown>;
    const venueId = r['resolved_venue_staging_id'] as string | null;
    return {
      id: r['id'] as string,
      product_key: r['product_key'] as string,
      proposal_status: r['proposal_status'] as string,
      recurrence_type: (r['recurrence_type'] as string | null) ?? null,
      recurrence_days: (r['recurrence_days'] as number[] | null) ?? null,
      recurrence_time: (r['recurrence_time'] as string | null) ?? null,
      raw: {
        source_key: raw['source_key'] as string, source_item_id: raw['source_item_id'] as string, title: raw['title'] as string,
        occurrences: (raw['occurrences'] as RawActivityItem['occurrences'] | null) ?? [], external_url: (raw['external_url'] as string | null) ?? null,
        raw_payload: (raw['raw_payload'] as Record<string, unknown> | null) ?? null,
      },
      venue: venueId ? venues.get(venueId) ?? null : null,
    };
  });
}

const keyOf = (r: ApprovedStagingRow) => ({
  product_key: r.product_key, source_key: r.raw.source_key ?? null, source_item_id: r.raw.source_item_id ?? null, external_url: r.raw.external_url ?? null,
});

/**
 * Classe de elegibilidade efectiva, com a precedência do Admin (ReviewService):
 * revisão humana válida (mesma chave, não expirada) → a classe revista; senão o
 * dataset auditado (lookup exacto); senão null.
 */
export function effectiveEligibility(
  rows: readonly ApprovedStagingRow[],
  latestReviews: ReadonlyMap<string, EligibilityReviewRow>,
  index: Pick<EligibilityAuditIndex, 'lookup'>,
  now: Date,
): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const r of rows) {
    const review = latestReviews.get(r.id);
    if (review && humanReviewState(review, keyOf(r), now) === 'valid') { out.set(r.id, review.classification); continue; }
    const l = index.lookup(keyOf(r));
    out.set(r.id, l.status === 'matched' ? l.record.classification : null);
  }
  return out;
}

/** Pré-visualização para o gate 4, pela ordem da lista do PO. Um id inexistente fica de fora (e o gate 4 recusa pela contagem). */
export function buildPreview(ids: readonly string[], rows: readonly ApprovedStagingRow[], eligibility: ReadonlyMap<string, string | null>): PreviewItem[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => {
    const r = byId.get(id);
    if (!r) return [];
    return [{
      stagingId: r.id, productKey: r.product_key, proposalStatus: r.proposal_status,
      eligibility: eligibility.get(r.id) ?? null,
      venueHasCoordinates: r.venue !== null && Number.isFinite(r.venue.lat) && Number.isFinite(r.venue.lng) && r.venue.lat !== null && r.venue.lng !== null,
    }];
  });
}

/** Número de actividades da lista com duplicado CONFIRMADO no catálogo publicado lido na simulação. */
export function confirmedCatalogDuplicates(rows: readonly ApprovedStagingRow[], catalogJson: string): number {
  const published = parsePublishedSnapshot(catalogJson, 'catalogo-publicado.json');
  const candidates = rows.map((r) => {
    const c = candidateFromRawItem(r.raw as unknown as RawActivityItem, r);
    return c.postcode ? c : { ...c, postcode: extractPostcode(r.venue?.address ?? null) };
  });
  const confirmed = publishedCatalogDuplicates(candidates, published).filter((d) => d.level === 'confirmado');
  return new Set(confirmed.map((d) => d.candidate.source_item_id)).size;
}

/** Relatório da simulação (scripts/richmond-weekly-gate.ts report). */
export interface SimulationReport {
  readonly modo: string;
  readonly resultado: string;
  readonly catalogo_verificado: boolean;
}

/** Gate 2 a partir da simulação: só uma simulação com catálogo lido conta como verificada. */
export function weeklyRunFromSimulation(
  report: SimulationReport | null,
  catalogJson: string | null,
  rows: readonly ApprovedStagingRow[],
): ProductionPublishGateInput['weeklyRun'] {
  const verified = !!report && report.modo === 'simulacao' && report.catalogo_verificado && catalogJson !== null;
  const resultado = report && (report.resultado === 'OK' || report.resultado === 'OK_FONTES_SELECCIONADAS') ? report.resultado : 'FALHOU';
  return {
    resultado,
    catalogo: verified ? 'catalogo-publicado.json' : 'não verificado',
    confirmadosEntrePromovidas: verified ? confirmedCatalogDuplicates(rows, catalogJson!) : null,
  };
}

/** Primeira publicação do produto: nenhuma actividade dele está ligada à produção (staging, coluna PRODUCTION_LINK). */
export async function isFirstProductionPublication(stagingDb: SupabaseClient, productKey: string): Promise<boolean> {
  const { count, error } = await stagingDb.schema('staging').from('activities_staging')
    .select('id', { count: 'exact', head: true })
    .eq('product_key', productKey).not(PRODUCTION_LINK.activity, 'is', null);
  if (error) throw new Error(`contagem de publicações anteriores no staging: ${error.message}`);
  if (typeof count !== 'number') throw new Error('contagem de publicações anteriores indisponível');
  return count === 0;
}

/** Validade (claim exp) de um JWT, sem validar a assinatura nem devolver o token. */
export function jwtExpiry(token: string): Date | null {
  try {
    const exp = (JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<string, unknown>)['exp'];
    return typeof exp === 'number' ? new Date(exp * 1000) : null;
  } catch {
    return null;
  }
}
