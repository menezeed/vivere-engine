/**
 * Triagem na listagem (GET /api/activities): mesma elegibilidade efectiva do
 * badge e da guarda; contagens da fila pending_review; filtro no servidor
 * antes da paginação; só leitura (nunca chama updateStatus/markPromoted).
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { ReviewService, InvalidQueryError } from '../ReviewService';
import { loadEligibilityIndex } from '../../eligibility/eligibilityAudit';
import type { EligibilityReviewRow } from '../../eligibility/humanReview';
import type { ActivityStagingRow } from '../../types/reviewTypes';
import type { ActivityReviewRepository, ActivityKeyRow } from '../../repositories/ActivityReviewRepository';
import type { VenueReviewRepository } from '../../repositories/VenueReviewRepository';
import type { IEligibilityReviewRepository } from '../../repositories/EligibilityReviewRepository';
import type { TriageGroup } from '../../eligibility/triage';
import { UK_PILOT_PRODUCT } from '../../../collectors/u3a-siteworks/config';

const index = loadEligibilityIndex();
const UK = UK_PILOT_PRODUCT;
const DS = JSON.parse(readFileSync(new URL('../../eligibility/richmond-u3a-60plus.v1.json', import.meta.url), 'utf8')) as {
  source: string; items: Array<{ source_item_id: string; source_url: string; classification: string; availability: string }>;
};
const U3A = DS.source;
const item = (cls: string, avail = 'open') => DS.items.find(i => i.classification === cls && i.availability === avail)!;
const today = new Date().toISOString().slice(0, 10);

const row = (id: string, it: { source_item_id: string; source_url: string } | null, over: Partial<ActivityKeyRow> = {}): ActivityKeyRow => ({
  id, product_key: UK, source_key: it ? U3A : 'fish_neighbourhood_care', source_item_id: it?.source_item_id ?? `series:${id}:mon:1000`,
  external_url: it?.source_url ?? `https://www.fishhelp.org.uk/event/${id}/`,
  proposal_status: 'pending_review', venue_resolution_status: 'matched', title: `Actividade ${id}`,
  occurrence_count: 0, last_date: null, has_recurrence_text: true, audience_restriction: null, ...over,
});

const KEYS: ActivityKeyRow[] = [
  row('R1', item('confirmed_60plus', 'waiting_list')),                            // ready (dataset confirmado; lista de espera é verificação)
  row('R2', null),                                                                // ready por revisão humana válida
  row('T1', item('likely_suitable')),                                             // attention: 60+ provável, não confirmado
  row('T2', item('unclear')),                                                     // attention: incerta
  row('T3', null),                                                                // attention: sem avaliação
  row('N1', item('unsuitable')),                                                  // not_eligible
  row('E1', null, { has_recurrence_text: false, occurrence_count: 1, last_date: '2026-12-01' }), // not_eligible: expirado
  row('D1', item('likely_suitable'), { proposal_status: 'promoted' }),            // decided: fora das contagens
];

const review = (k: ActivityKeyRow): EligibilityReviewRow => ({
  id: `r-${k.id}`, activity_staging_id: k.id, product_key: UK, source_key: k.source_key!, source_item_id: k.source_item_id!, external_url: k.external_url,
  classification: 'confirmed_60plus', confidence: 'high', evidence_text: 'Evidência oficial com mais de vinte caracteres.', evidence_url: 'https://example.org/e',
  audience: null, membership_required: null, booking: null, availability: 'open', additional_costs: null, verified_at: today, notes: null,
  reviewed_by: 'u1', reviewed_role: 'reviewer', reviewed_at: `${today}T10:00:00Z`,
});
const REVIEWS = new Map([['R2', review(KEYS[1]!)]]);

const asRow = (x: ActivityKeyRow): ActivityStagingRow => ({
  id: x.id, raw_activity_item_id: `raw-${x.id}`, product_key: x.product_key, proposal_status: x.proposal_status, venue_resolution_status: x.venue_resolution_status,
  reviewed_by: null, reviewed_at: null, promoted_at: null, promoted_activity_id: null, created_at: '2026-11-26T00:00:00Z',
  source_key: x.source_key ?? undefined, source_item_id: x.source_item_id, external_url: x.external_url,
} as ActivityStagingRow);

function make(expose = true) {
  const repo = {
    list: vi.fn(async (q: { activity_ids?: string[] }) => {
      const items = KEYS.filter(x => !q.activity_ids || q.activity_ids.includes(x.id)).map(asRow);
      return { items, page: 1, pageSize: 50, totalItems: items.length, totalPages: 1 };
    }),
    keysForProduct: vi.fn(async () => KEYS),
    getById: vi.fn(), updateStatus: vi.fn(), markPromoted: vi.fn(),
  };
  const reviews: IEligibilityReviewRepository = {
    listByActivity: vi.fn(async (id: string) => (REVIEWS.has(id) ? [REVIEWS.get(id)!] : [])),
    latestByActivityIds: vi.fn(async (ids: readonly string[]) => new Map([...REVIEWS].filter(([id]) => ids.includes(id)))),
    latestByProduct: vi.fn(async () => REVIEWS),
    insert: vi.fn(),
  };
  const svc = new ReviewService({} as VenueReviewRepository, repo as unknown as ActivityReviewRepository, { index, expose, reviews }, () => new Date('2026-12-08T12:00:00Z'));
  return { svc, repo, reviews };
}

const ids = async (triage: TriageGroup[], extra: Record<string, unknown> = {}) =>
  (await make().svc.listActivities({ product_key: UK, triage, ...extra })).items.map(i => i.id).sort();

describe('triagem na listagem', () => {
  it('cada linha leva o grupo e os motivos; contagens só da fila pending_review', async () => {
    const res = await make().svc.listActivities({ product_key: UK, withTriage: true });
    const g = Object.fromEntries(res.items.map(i => [i.id, i.triage?.group]));
    expect(g).toEqual({ R1: 'ready', R2: 'ready', T1: 'attention', T2: 'attention', T3: 'attention', N1: 'not_eligible', E1: 'not_eligible', D1: 'decided' });
    expect(res.triage_counts).toEqual({ ready: 2, attention: 3, not_eligible: 2 });
    expect(res.items.find(i => i.id === 'T1')!.triage!.reasons).toEqual(['60+ provável mas não confirmado: registar a revisão de elegibilidade']);
    expect(res.items.find(i => i.id === 'E1')!.triage!.reasons).toEqual(['evento expirado (2026-12-01)']);
    expect(res.items.find(i => i.id === 'R1')!.triage!.checks).toContain('lista de espera');
  });

  it('filtro no servidor (antes da paginação), um ou vários grupos', async () => {
    expect(await ids(['ready'])).toEqual(['R1', 'R2']);
    expect(await ids(['attention'])).toEqual(['T1', 'T2', 'T3']);
    expect(await ids(['not_eligible'])).toEqual(['E1', 'N1']);
    expect(await ids(['ready', 'not_eligible'])).toEqual(['E1', 'N1', 'R1', 'R2']);
  });

  it('combina com o filtro de elegibilidade (intersecção)', async () => {
    expect(await ids(['ready'], { eligibility: ['confirmed_60plus'] })).toEqual(['R1', 'R2']);
    expect(await ids(['ready'], { eligibility: ['likely_suitable'] })).toEqual([]);
    expect(await ids(['attention'], { eligibility: ['likely_suitable'] })).toEqual(['T1']);
  });

  it('só leitura: listar e filtrar nunca muda estados nem grava revisões', async () => {
    const { svc, repo, reviews } = make();
    await svc.listActivities({ product_key: UK, triage: ['ready'] });
    expect(repo.updateStatus).not.toHaveBeenCalled();
    expect(repo.markPromoted).not.toHaveBeenCalled();
    expect(reviews.insert).not.toHaveBeenCalled();
  });

  it('produto sem auditoria ou elegibilidade desligada: filtro recusado (400) e sem triagem nas linhas', async () => {
    await expect(make().svc.listActivities({ product_key: 'outro', triage: ['ready'] })).rejects.toBeInstanceOf(InvalidQueryError);
    await expect(make(false).svc.listActivities({ product_key: UK, triage: ['ready'] })).rejects.toBeInstanceOf(InvalidQueryError);
    const res = await make(false).svc.listActivities({ product_key: UK, withTriage: true });
    expect(res.triage_counts).toBeUndefined();
    expect(res.items.every(i => i.triage === undefined)).toBe(true);
  });

  it('sem with_triage nem filtro: a listagem não lê o produto inteiro (consultas de antes)', async () => {
    const { svc, repo } = make();
    const res = await svc.listActivities({ product_key: UK });
    expect(repo.keysForProduct).not.toHaveBeenCalled();
    expect(res.triage_counts).toBeUndefined();
  });
});

describe('triagem com propostas de venue (só leitura)', () => {
  it('lida uma vez por listagem; associação segura a venue aprovado deixa a actividade pronta', async () => {
    const unresolvedKeys = KEYS.map(k => (k.id === 'R2' ? { ...k, venue_resolution_status: 'unresolved' } : k));
    const venueProposals = vi.fn(async () => new Map([['R2', { outcome: 'safe' as const, venue_id: 'v-etna', venue_status: 'approved', venue_name: 'ETNA', needs_approval: false, reason: '' }]]));
    const repo = {
      list: vi.fn(async () => ({ items: unresolvedKeys.map(asRow), page: 1, pageSize: 50, totalItems: unresolvedKeys.length, totalPages: 1 })),
      keysForProduct: vi.fn(async () => unresolvedKeys), getById: vi.fn(), updateStatus: vi.fn(), markPromoted: vi.fn(),
    };
    const reviews: IEligibilityReviewRepository = {
      listByActivity: vi.fn(async () => []), latestByActivityIds: vi.fn(async (ids: readonly string[]) => new Map([...REVIEWS].filter(([id]) => ids.includes(id)))),
      latestByProduct: vi.fn(async () => REVIEWS), insert: vi.fn(),
    };
    const svc = new ReviewService({} as VenueReviewRepository, repo as unknown as ActivityReviewRepository,
      { index, expose: true, reviews, venueProposals }, () => new Date('2026-12-08T12:00:00Z'));
    const res = await svc.listActivities({ product_key: UK, withTriage: true });
    const r2 = res.items.find(i => i.id === 'R2')!.triage!;
    expect(r2.group).toBe('ready');
    expect(r2.checks).toContain('venue proposto: ETNA (associação segura, ainda por gravar)');
    expect(venueProposals).toHaveBeenCalledTimes(1);
    expect(repo.updateStatus).not.toHaveBeenCalled();
  });
});
