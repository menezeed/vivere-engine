/**
 * Issue #62 / PR #68 — filtro de elegibilidade com a classificação EFECTIVA:
 * revisão humana válida > auditoria automática > "Sem auditoria".
 * Defeito corrigido: o filtro usava só a auditoria e ignorava as revisões
 * humanas (ex.: FLexercise revista "60+ confirmado" aparecia em "Sem auditoria").
 * Sem rede nem BD: repositórios falsos.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { ReviewService, InvalidQueryError } from '../ReviewService';
import { loadEligibilityIndex, type EligibilityFilter } from '../../eligibility/eligibilityAudit';
import type { EligibilityReviewRow } from '../../eligibility/humanReview';
import type { ActivityStagingRow } from '../../types/reviewTypes';
import type { ActivityReviewRepository, ActivityKeyRow } from '../../repositories/ActivityReviewRepository';
import type { VenueReviewRepository } from '../../repositories/VenueReviewRepository';
import type { IEligibilityReviewRepository } from '../../repositories/EligibilityReviewRepository';
import { UK_PILOT_PRODUCT } from '../../../collectors/u3a-siteworks/config';

const index = loadEligibilityIndex();
const UK = UK_PILOT_PRODUCT;
const DS = JSON.parse(readFileSync(new URL('../../eligibility/richmond-u3a-60plus.v1.json', import.meta.url), 'utf8')) as {
  source: string; items: Array<{ source_item_id: string; source_url: string; classification: string }>;
};
const U3A = DS.source;
const urlOf = (id: string) => DS.items.find(i => i.source_item_id === id)!.source_url;
const today = new Date().toISOString().slice(0, 10);

const k = (id: string, source: string, itemId: string, url: string | null): ActivityKeyRow =>
  ({ id, product_key: UK, source_key: source, source_item_id: itemId, external_url: url });

const FISH = 'fish_neighbourhood_care';
const KEYS: ActivityKeyRow[] = [
  k('A1', U3A, 'group:270', urlOf('group:270')),                         // auditoria: confirmed
  k('A2', U3A, 'group:194', urlOf('group:194')),                         // auditoria: likely
  k('A3', FISH, 'series:a:thu:1415', 'https://www.fishhelp.org.uk/event/a/'), // sem auditoria + revisão confirmed válida
  k('A4', FISH, 'series:b:mon:1000', 'https://www.fishhelp.org.uk/event/b/'), // sem auditoria, sem revisão
  k('A5', U3A, 'group:198', urlOf('group:198')),                         // auditoria likely + revisão humana unsuitable
  k('A6', FISH, 'series:c:tue:1100', 'https://www.fishhelp.org.uk/event/c-new/'), // revisão obsoleta (URL mudou)
  k('A7', FISH, 'series:d:wed:1000', 'https://www.fishhelp.org.uk/event/d/'), // revisão expirada
  k('A8', U3A, 'group:203', 'https://rut.u3asite.uk/outra-url/'),        // id auditado com URL divergente (mismatch)
];

function review(activityId: string, classification: EligibilityReviewRow['classification'], over: Partial<EligibilityReviewRow> = {}): EligibilityReviewRow {
  const key = KEYS.find(x => x.id === activityId)!;
  return {
    id: `r-${activityId}`, activity_staging_id: activityId, product_key: UK, source_key: key.source_key!, source_item_id: key.source_item_id!,
    external_url: key.external_url, classification, confidence: 'medium', evidence_text: 'Evidência oficial com mais de vinte caracteres.',
    evidence_url: 'https://example.org/evidencia', audience: null, membership_required: null, booking: null, availability: 'unknown',
    additional_costs: null, verified_at: today, notes: null, reviewed_by: 'u1', reviewed_role: 'reviewer', reviewed_at: `${today}T10:00:00Z`, ...over,
  };
}
const REVIEWS = new Map<string, EligibilityReviewRow>([
  ['A3', review('A3', 'confirmed_60plus')],
  ['A5', review('A5', 'unsuitable')],
  ['A6', review('A6', 'confirmed_60plus', { external_url: 'https://www.fishhelp.org.uk/event/c-old/' })],
  ['A7', review('A7', 'confirmed_60plus', { verified_at: '2020-01-01' })],
]);

const asRow = (x: ActivityKeyRow): ActivityStagingRow => ({
  id: x.id, raw_activity_item_id: `raw-${x.id}`, product_key: x.product_key, proposal_status: 'pending_review', venue_resolution_status: 'unresolved',
  reviewed_by: null, reviewed_at: null, promoted_at: null, promoted_activity_id: null, created_at: '2026-11-26T00:00:00Z',
  source_key: x.source_key ?? undefined, source_item_id: x.source_item_id, external_url: x.external_url,
} as ActivityStagingRow);

function make(withReviews = true) {
  const repo = {
    list: vi.fn(async (q: { activity_ids?: string[] }) => {
      const items = KEYS.filter(x => !q.activity_ids || q.activity_ids.includes(x.id)).map(asRow);
      return { items, page: 1, pageSize: 50, totalItems: items.length, totalPages: 1 };
    }),
    keysForProduct: vi.fn(async () => KEYS),
    getById: vi.fn(),
  };
  const reviews: IEligibilityReviewRepository = {
    listByActivity: vi.fn(async (id: string) => (REVIEWS.has(id) ? [REVIEWS.get(id)!] : [])),
    latestByActivityIds: vi.fn(async (ids: readonly string[]) => new Map([...REVIEWS].filter(([id]) => ids.includes(id)))),
    latestByProduct: vi.fn(async () => REVIEWS),
    insert: vi.fn(),
  };
  const svc = new ReviewService({} as VenueReviewRepository, repo as unknown as ActivityReviewRepository,
    { index, expose: true, ...(withReviews ? { reviews } : {}) });
  return { svc, repo, reviews };
}

async function idsFor(filter: EligibilityFilter[], withReviews = true): Promise<string[]> {
  const { svc } = make(withReviews);
  const res = await svc.listActivities({ product_key: UK, eligibility: filter });
  return res.items.map(i => i.id).sort();
}

describe('filtro de elegibilidade efectiva', () => {
  it('"60+ confirmado" inclui a auditoria E as revisões humanas válidas (defeito corrigido)', async () => {
    expect(await idsFor(['confirmed_60plus'])).toEqual(['A1', 'A3']);
  });

  it('"Sem auditoria" exclui as revistas e mantém obsoletas, expiradas e dados não correspondentes', async () => {
    expect(await idsFor(['not_audited'])).toEqual(['A4', 'A6', 'A7', 'A8']);
  });

  it('revisão humana "Não adequada" prevalece sobre a auditoria (likely → unsuitable)', async () => {
    expect(await idsFor(['unsuitable'])).toEqual(['A5']);
    expect(await idsFor(['likely_suitable'])).toEqual(['A2']);
  });

  it('várias classes: união', async () => {
    expect(await idsFor(['confirmed_60plus', 'not_audited'])).toEqual(['A1', 'A3', 'A4', 'A6', 'A7', 'A8']);
  });

  it('regressão: o filtro coincide SEMPRE com o badge (mesma classe efectiva)', async () => {
    const { svc } = make();
    const all = await svc.listActivities({ product_key: UK });
    const badgeClass = (e: NonNullable<ActivityStagingRow['eligibility']>) =>
      (e.review_source === 'human_review' || e.status === 'matched') && e.classification ? e.classification : 'not_audited';
    for (const cls of ['confirmed_60plus', 'likely_suitable', 'unclear', 'unsuitable', 'not_audited'] as const) {
      const fromBadge = all.items.filter(i => badgeClass(i.eligibility!) === cls).map(i => i.id).sort();
      expect(await idsFor([cls]), cls).toEqual(fromBadge);
    }
  });

  it('sem revisões (opção desligada): só a auditoria, como antes', async () => {
    expect(await idsFor(['confirmed_60plus'], false)).toEqual(['A1']);
    expect(await idsFor(['not_audited'], false)).toEqual(['A3', 'A4', 'A6', 'A7', 'A8']);
    expect(await idsFor(['likely_suitable'], false)).toEqual(['A2', 'A5']);
  });

  it('classe sem actividades → lista vazia passada ao repositório (sem cair no "sem filtro")', async () => {
    const { svc, repo } = make();
    await svc.listActivities({ product_key: UK, eligibility: ['unclear'] });
    expect(repo.list).toHaveBeenCalledWith(expect.objectContaining({ activity_ids: [] }));
  });

  it('produto sem auditoria ou sem product_key → 400; filtro não altera revisões nem estados', async () => {
    const { svc, reviews, repo } = make();
    await expect(svc.listActivities({ product_key: 'vivere-60-mais', eligibility: ['unclear'] })).rejects.toBeInstanceOf(InvalidQueryError);
    await expect(svc.listActivities({ eligibility: ['unclear'] })).rejects.toBeInstanceOf(InvalidQueryError);
    await svc.listActivities({ product_key: UK, eligibility: ['confirmed_60plus'] });
    expect(reviews.insert).not.toHaveBeenCalled();
    expect((repo as Record<string, unknown>)['updateStatus']).toBeUndefined();
  });
});
