/**
 * Revisão 60+ em lote: forma do pedido, validação "tudo ou nada" e serviço
 * (um registo de auditoria por actividade, nunca muda proposal_status).
 * Sem rede nem BD.
 */
import { describe, it, expect, vi } from 'vitest';
import { MAX_BATCH_REVIEW, parseBatchReviewBody, planBatchReview, BatchInsertError, type BatchTarget } from '../batchReview';
import { ReviewValidationError, type EligibilityReviewRow } from '../humanReview';
import { loadEligibilityIndex } from '../eligibilityAudit';
import { UK_PILOT_PRODUCT } from '../../../collectors/u3a-siteworks/config';
import { ReviewService, ForbiddenError, InvalidQueryError } from '../../services/ReviewService';
import type { ActivityStagingRow, AuthUser } from '../../types/reviewTypes';
import type { ActivityReviewRepository } from '../../repositories/ActivityReviewRepository';
import type { VenueReviewRepository } from '../../repositories/VenueReviewRepository';
import type { IEligibilityReviewRepository } from '../../repositories/EligibilityReviewRepository';

const NOW = new Date('2026-12-09T10:00:00Z');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const REVIEW = {
  classification: 'confirmed_60plus', confidence: 'medium', availability: 'unknown',
  evidence_text: 'A organização descreve-se como "a co-operative of older people" na página oficial.',
  verified_at: '2026-12-08', audience: null, membership_required: true, booking: null, additional_costs: null, notes: null,
};
const target = (n: number, over: Partial<BatchTarget> = {}): BatchTarget => ({
  id: id(n), title: `Grupo ${n}`, product_key: UK_PILOT_PRODUCT, proposal_status: 'pending_review',
  source_key: 'u3a_richmond', source_item_id: `group:${n}`, external_url: `https://rut.u3asite.uk/u3a_groups/g${n}/`, ...over,
});
const covers = (p: string) => p === UK_PILOT_PRODUCT;
const issuesOf = (f: () => unknown): string[] => {
  try { f(); } catch (e) { if (e instanceof ReviewValidationError) return e.issues; throw e; }
  return [];
};

describe('parseBatchReviewBody', () => {
  it('ids: lista não vazia de UUIDs sem repetidos, no máximo 50; review é um objecto', () => {
    expect(issuesOf(() => parseBatchReviewBody({}))).toEqual(['activity_ids tem de ser uma lista não vazia', 'review tem de ser um objecto']);
    expect(issuesOf(() => parseBatchReviewBody({ activity_ids: ['x'], review: {} }))).toEqual(['activity_ids tem de conter só UUIDs']);
    expect(issuesOf(() => parseBatchReviewBody({ activity_ids: [id(1), id(1)], review: {} }))).toEqual(['activity_ids tem ids repetidos']);
    const many = Array.from({ length: MAX_BATCH_REVIEW + 1 }, (_, i) => id(i));
    expect(issuesOf(() => parseBatchReviewBody({ activity_ids: many, review: {} }))).toContain('no máximo 50 actividades por lote');
  });

  it('sem evidence_url → cada registo usa a página da própria actividade', () => {
    expect(parseBatchReviewBody({ activity_ids: [id(1)], review: REVIEW }).perActivityUrl).toBe(true);
    expect(parseBatchReviewBody({ activity_ids: [id(1)], review: { ...REVIEW, evidence_url: '  ' } }).perActivityUrl).toBe(true);
    expect(parseBatchReviewBody({ activity_ids: [id(1)], review: { ...REVIEW, evidence_url: 'https://u3a.org.uk/' } }).perActivityUrl).toBe(false);
  });
});

describe('planBatchReview', () => {
  const req = (ids: string[], review: Record<string, unknown> = REVIEW) => parseBatchReviewBody({ activity_ids: ids, review });

  it('tudo válido → um plano por actividade, cada um com o URL da sua fonte', () => {
    const found = new Map([[id(1), target(1)], [id(2), target(2)]]);
    const plan = planBatchReview(req([id(1), id(2)]), found, covers, NOW);
    expect(plan.map(p => [p.target.id, p.input.evidence_url, p.input.classification])).toEqual([
      [id(1), 'https://rut.u3asite.uk/u3a_groups/g1/', 'confirmed_60plus'],
      [id(2), 'https://rut.u3asite.uk/u3a_groups/g2/', 'confirmed_60plus'],
    ]);
  });

  it('URL comum indicado → usado em todas', () => {
    const plan = planBatchReview(req([id(1)], { ...REVIEW, evidence_url: 'https://u3a.org.uk/about' }), new Map([[id(1), target(1)]]), covers, NOW);
    expect(plan[0]!.input.evidence_url).toBe('https://u3a.org.uk/about');
  });

  it('UMA actividade inválida → nada é planeado e a resposta diz qual e porquê (todas as razões)', () => {
    const found = new Map([
      [id(1), target(1)],
      [id(2), target(2, { proposal_status: 'approved' })],
      [id(3), target(3, { external_url: 'http://inseguro' })],
      [id(4), target(4, { source_item_id: null })],
    ]);
    expect(issuesOf(() => planBatchReview(req([id(1), id(2), id(3), id(4), id(5)]), found, covers, NOW))).toEqual([
      `Grupo 2 (${id(2)}): já decidida (approved)`,
      `Grupo 3 (${id(3)}): sem página https da fonte (indicar um URL de evidência comum)`,
      `Grupo 4 (${id(4)}): sem chave de fonte`,
      `${id(5)}: actividade não encontrada`,
    ]);
  });

  it('produto sem auditoria ou produtos misturados → recusado', () => {
    const br = target(2, { product_key: 'vivere-60-mais' });
    expect(issuesOf(() => planBatchReview(req([id(1), id(2)]), new Map([[id(1), target(1)], [id(2), br]]), covers, NOW))).toEqual([
      `Grupo 2 (${id(2)}): produto sem auditoria 60+`, 'todas as actividades do lote têm de ser do mesmo produto',
    ]);
  });

  it('problemas do formulário aparecem uma vez (não repetidos por actividade); as regras do individual mantêm-se', () => {
    const found = new Map([[id(1), target(1)], [id(2), target(2)]]);
    expect(issuesOf(() => planBatchReview(req([id(1), id(2)], { ...REVIEW, confidence: 'low' }), found, covers, NOW)))
      .toEqual(['confirmed_60plus não pode ter confiança baixa']);
    expect(issuesOf(() => planBatchReview(req([id(1)], { ...REVIEW, evidence_text: 'curto' }), found, covers, NOW)))
      .toEqual(['evidence_text tem de ter entre 20 e 2000 caracteres']);
  });
});

// ── Serviço ─────────────────────────────────────────────────────────────────

const index = loadEligibilityIndex();
const reviewer: AuthUser = { id: 'u-rev', email: 'r@example.test', role: 'reviewer' };
const viewer: AuthUser = { id: 'u-v', email: 'v@example.test', role: 'viewer' };
const row = (t: BatchTarget) => ({
  ...t, raw_activity_item_id: 'raw', venue_resolution_status: 'unresolved', reviewed_by: null, reviewed_at: null,
  promoted_at: null, promoted_activity_id: null, created_at: '2026-12-01T00:00:00Z',
}) as unknown as ActivityStagingRow;

function make(targets: BatchTarget[], insert?: IEligibilityReviewRepository['insert'], withReviews = true) {
  const byId = new Map(targets.map(t => [t.id, row(t)]));
  const repo = { getById: vi.fn(async (i: string) => byId.get(i) ?? null), updateStatus: vi.fn(), markPromoted: vi.fn() };
  const reviews: IEligibilityReviewRepository = {
    listByActivity: vi.fn(async () => []),
    latestByActivityIds: vi.fn(async () => new Map()),
    latestByProduct: vi.fn(async () => new Map()),
    insert: insert ?? vi.fn(async (r) => ({ ...r, id: `rev-${r.activity_staging_id}`, reviewed_at: NOW.toISOString() } as EligibilityReviewRow)),
  };
  const svc = new ReviewService({} as VenueReviewRepository, repo as unknown as ActivityReviewRepository,
    { index, expose: true, ...(withReviews ? { reviews } : {}) }, () => NOW);
  return { svc, repo, reviews };
}

describe('ReviewService.submitEligibilityReviewBatch', () => {
  it('um registo por actividade, com a sua chave e o revisor; proposal_status nunca muda', async () => {
    const { svc, repo, reviews } = make([target(1), target(2)]);
    const out = await svc.submitEligibilityReviewBatch({ activity_ids: [id(1), id(2)], review: REVIEW }, reviewer);
    expect(out).toEqual({ inserted: [id(1), id(2)] });
    expect(reviews.insert).toHaveBeenCalledTimes(2);
    expect(reviews.insert).toHaveBeenCalledWith(expect.objectContaining({
      activity_staging_id: id(2), product_key: UK_PILOT_PRODUCT, source_key: 'u3a_richmond', source_item_id: 'group:2',
      external_url: 'https://rut.u3asite.uk/u3a_groups/g2/', evidence_url: 'https://rut.u3asite.uk/u3a_groups/g2/',
      reviewed_by: 'u-rev', reviewed_role: 'reviewer', classification: 'confirmed_60plus',
    }));
    expect(repo.updateStatus).not.toHaveBeenCalled();
    expect(repo.markPromoted).not.toHaveBeenCalled();
  });

  it('uma inválida → nada gravado', async () => {
    const { svc, reviews } = make([target(1), target(2, { proposal_status: 'rejected' })]);
    await expect(svc.submitEligibilityReviewBatch({ activity_ids: [id(1), id(2)], review: REVIEW }, reviewer)).rejects.toBeInstanceOf(ReviewValidationError);
    expect(reviews.insert).not.toHaveBeenCalled();
  });

  it('viewer → 403 antes de ler; sem revisões humanas no ambiente → 400', async () => {
    const a = make([target(1)]);
    await expect(a.svc.submitEligibilityReviewBatch({ activity_ids: [id(1)], review: REVIEW }, viewer)).rejects.toBeInstanceOf(ForbiddenError);
    expect(a.repo.getById).not.toHaveBeenCalled();
    const b = make([target(1)], undefined, false);
    await expect(b.svc.submitEligibilityReviewBatch({ activity_ids: [id(1)], review: REVIEW }, reviewer)).rejects.toBeInstanceOf(InvalidQueryError);
  });

  it('falha a meio da gravação → erro com as que ficaram gravadas (nunca escondidas)', async () => {
    let n = 0;
    const insert = vi.fn(async (r: Parameters<IEligibilityReviewRepository['insert']>[0]) => {
      if (++n === 2) throw new Error('rede');
      return { ...r, id: 'x', reviewed_at: NOW.toISOString() } as EligibilityReviewRow;
    });
    const { svc } = make([target(1), target(2), target(3)], insert);
    const err = await svc.submitEligibilityReviewBatch({ activity_ids: [id(1), id(2), id(3)], review: REVIEW }, reviewer).catch(e => e);
    expect(err).toBeInstanceOf(BatchInsertError);
    expect(err.inserted).toEqual([id(1)]);
    expect(err.message).toMatch(/gravadas 1 de 3: rede/);
    expect(insert).toHaveBeenCalledTimes(2);
  });
});
