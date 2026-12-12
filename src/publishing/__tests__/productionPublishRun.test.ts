/**
 * Montagem dos gates da publicação em produção (Fase E). Puro: sem rede, sem BD,
 * sem chaves reais (JWT sintéticos).
 */
import { describe, it, expect } from 'vitest';
import {
  buildPreview, confirmedCatalogDuplicates, effectiveEligibility, jwtExpiry, parseApprovedStagingIds,
  weeklyRunFromSimulation, type ApprovedStagingRow,
} from '../productionPublishRun';
import type { EligibilityReviewRow } from '../../review-api/eligibility/humanReview';
import { evaluateProductionPublishGates, PRODUCTION_PUBLISHER_ROLE } from '../productionPublishGates';

const UK = 'vivere-60-plus-uk-test';
const ID = '7430d092-eef9-49c2-982c-633c7579f895';
const NOW = new Date('2026-12-07T09:00:00Z');

function row(over: Partial<ApprovedStagingRow> = {}): ApprovedStagingRow {
  return {
    id: ID, product_key: UK, proposal_status: 'promoted',
    recurrence_type: 'weekly', recurrence_days: [4], recurrence_time: '14:15',
    raw: { source_key: 'curated_richmond', source_item_id: 'flexercise', title: 'FLexercise Over 60s', occurrences: [], external_url: 'https://example.test/flex', raw_payload: null },
    venue: { address: '1a School Road, Hampton Hill TW12 1QL', lat: 51.425848, lng: -0.360267 },
    ...over,
  };
}
const review = (over: Partial<EligibilityReviewRow> = {}) => ({
  id: 'r1', activity_staging_id: ID, product_key: UK, source_key: 'curated_richmond', source_item_id: 'flexercise',
  external_url: 'https://example.test/flex', classification: 'confirmed_60plus', verified_at: '2026-11-27', reviewed_at: '2026-11-27T10:00:00Z',
  ...over,
}) as unknown as EligibilityReviewRow;
const noIndex = { lookup: () => ({ status: 'not_audited' as const }) };

describe('lista do PO', () => {
  it('aceita só um array JSON não vazio de UUIDs distintos', () => {
    expect(parseApprovedStagingIds(`["${ID.toUpperCase()}"]`)).toEqual([ID]);
    for (const bad of ['', '[]', `"${ID}"`, '["x"]', `["${ID}","${ID}"]`, '{']) expect(() => parseApprovedStagingIds(bad)).toThrow();
  });
});

describe('elegibilidade efectiva (precedência do Admin)', () => {
  it('revisão humana válida manda; chave mudada ou expirada cai para o dataset auditado', () => {
    expect(effectiveEligibility([row()], new Map([[ID, review()]]), noIndex, NOW).get(ID)).toBe('confirmed_60plus');
    expect(effectiveEligibility([row()], new Map([[ID, review({ classification: 'unclear' } as never)]]), noIndex, NOW).get(ID)).toBe('unclear');
    expect(effectiveEligibility([row()], new Map([[ID, review({ source_item_id: 'outro' })]]), noIndex, NOW).get(ID)).toBeNull();
    expect(effectiveEligibility([row()], new Map([[ID, review({ verified_at: '2026-01-01' })]]), noIndex, NOW).get(ID)).toBeNull();
    const index = { lookup: () => ({ status: 'matched', record: { classification: 'confirmed_60plus' } }) } as never;
    expect(effectiveEligibility([row()], new Map(), index, NOW).get(ID)).toBe('confirmed_60plus');
  });
});

describe('pré-visualização e gates', () => {
  const gates = (preview: ReturnType<typeof buildPreview>, weeklyRun = weeklyRunFromSimulation(
    { modo: 'simulacao', resultado: 'OK_FONTES_SELECCIONADAS', catalogo_verificado: true }, '{"items":[]}', [row()])) =>
    evaluateProductionPublishGates({
      productKey: UK, ci: { onMain: true, conclusion: 'success' }, weeklyRun,
      backup: { verified: true, takenAt: new Date('2026-12-07T02:00:00Z') }, preview, expectedCountByPO: 1,
      firstPublication: true, maxActivities: 1, approvedBy: 'po', triggeredBy: 'operador', selfApprovalAck: null,
      readUrl: 'https://jvtcgomwbfojsttepcfc.supabase.co', writeUrl: 'https://ccpqngyupukdefaqvzgl.supabase.co',
      writeRole: PRODUCTION_PUBLISHER_ROLE, now: NOW,
    });

  it('a actividade promovida, confirmed_60plus e com coordenadas passa todos os gates', () => {
    const preview = buildPreview([ID], [row()], new Map([[ID, 'confirmed_60plus']]));
    expect(preview).toEqual([{ stagingId: ID, productKey: UK, proposalStatus: 'promoted', eligibility: 'confirmed_60plus', venueHasCoordinates: true }]);
    expect(gates(preview)).toEqual({ ok: true, falhas: [] });
  });

  it('sem decisão humana, sem coordenadas ou id inexistente: recusa', () => {
    const p1 = buildPreview([ID], [row({ proposal_status: 'approved', venue: { address: null, lat: null, lng: null } })], new Map([[ID, 'likely_suitable']]));
    expect(gates(p1).falhas).toEqual([
      `gate 4: ${ID} não está promoted (approved); nunca se publica sem decisão humana`,
      `gate 4: ${ID} sem confirmed_60plus`, `gate 4: ${ID} com venue sem coordenadas`,
    ]);
    expect(gates(buildPreview([ID], [], new Map())).falhas).toEqual(['gate 4: pré-visualização vazia', 'gate 4: pré-visualização com 0, PO espera 1']);
  });

  it('gate 2: simulação sem catálogo, de outro modo ou falhada não conta; duplicado confirmado bloqueia', () => {
    const p = buildPreview([ID], [row()], new Map([[ID, 'confirmed_60plus']]));
    expect(weeklyRunFromSimulation(null, null, [row()])).toEqual({ resultado: 'FALHOU', catalogo: 'não verificado', confirmadosEntrePromovidas: null });
    expect(weeklyRunFromSimulation({ modo: 'escrita', resultado: 'OK', catalogo_verificado: true }, '{"items":[]}', [row()]).catalogo).toBe('não verificado');
    const dup = JSON.stringify({ items: [{ id: 'legado-1', title: 'FLexercise over 60s', source_key: 'legacy', engine_activity_id: null, recurrence_days: [4], recurrence_time: '14:15:00', venue: null, url: null }] });
    const w = weeklyRunFromSimulation({ modo: 'simulacao', resultado: 'OK', catalogo_verificado: true }, dup, [row()]);
    expect(w.confirmadosEntrePromovidas).toBe(1);
    expect(gates(p, w).falhas).toEqual(['gate 2: 1 duplicado(s) confirmado(s) entre as promovidas']);
  });

  it('título igual noutro dia da semana não é duplicado', () => {
    const other = JSON.stringify({ items: [{ id: 'x', title: 'FLexercise Over 60s', recurrence_days: [1], recurrence_time: '14:15', venue: null, url: null }] });
    expect(confirmedCatalogDuplicates([row()], other)).toBe(0);
  });
});

describe('validade do JWT', () => {
  it('lê só a claim exp; token ilegível → null', () => {
    const tok = (c: object) => ['e30', Buffer.from(JSON.stringify(c)).toString('base64url'), 'sig'].join('.');
    expect(jwtExpiry(tok({ exp: 1_765_000_000 }))?.toISOString()).toBe(new Date(1_765_000_000_000).toISOString());
    expect(jwtExpiry(tok({}))).toBeNull();
    expect(jwtExpiry('x')).toBeNull();
  });
});
