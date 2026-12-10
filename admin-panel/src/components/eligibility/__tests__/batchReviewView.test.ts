/**
 * Revisão 60+ em lote (UI, lógica pura): pré-preenchimento, problemas da
 * selecção, validação e corpo enviado à API.
 */
import { describe, it, expect } from 'vitest';
import { batchFormDefaults, batchPayload, batchSelectionIssues, validateBatchForm, MAX_BATCH_REVIEW } from '../batchReviewView';

const TODAY = '2026-12-09';
const proposal = { classification: 'likely_suitable', confidence: 'medium', evidence: 'A u3a descreve-se como "a co-operative of older people".' };
const item = (n: number, over: Record<string, unknown> = {}) => ({
  id: `id-${n}`, title: `Grupo ${n}`, proposal_status: 'pending_review',
  external_url: `https://rut.u3asite.uk/u3a_groups/g${n}/`, raw_payload: { eligibility_proposal: proposal }, ...over,
});

describe('batchFormDefaults', () => {
  it('mesma proposta em todas → pré-preenche; URL vazio (= página de cada actividade)', () => {
    const f = batchFormDefaults([item(1), item(2)], TODAY);
    expect(f).toMatchObject({ classification: 'likely_suitable', evidence_text: proposal.evidence, evidence_url: '', verified_at: TODAY });
  });
  it('propostas diferentes → nada pré-preenchido (unclear, evidência em branco)', () => {
    const f = batchFormDefaults([item(1), item(2, { raw_payload: {} })], TODAY);
    expect(f).toMatchObject({ classification: 'unclear', evidence_text: '', evidence_url: '' });
  });
});

describe('batchSelectionIssues', () => {
  it('vazia, demasiadas, já decididas, sem página https (só quando o URL é o de cada uma)', () => {
    expect(batchSelectionIssues([], true)).toEqual(['Seleccione pelo menos uma actividade.']);
    expect(batchSelectionIssues(Array.from({ length: MAX_BATCH_REVIEW + 1 }, (_, i) => item(i)), true)).toEqual(['No máximo 50 actividades por lote.']);
    const sel = [item(1), item(2, { proposal_status: 'approved' }), item(3, { external_url: null })];
    expect(batchSelectionIssues(sel, true)).toEqual(['1 já decidida(s): retire-as da selecção.', '1 sem página https da fonte: indique um URL de evidência comum.']);
    expect(batchSelectionIssues(sel, false)).toEqual(['1 já decidida(s): retire-as da selecção.']);
  });
});

describe('validateBatchForm / batchPayload', () => {
  const ok = { ...batchFormDefaults([item(1)], TODAY), classification: 'confirmed_60plus' as const, confidence: 'medium' as const };
  it('URL vazio é válido; URL indicado tem de ser https; regras do individual mantêm-se', () => {
    expect(validateBatchForm(ok, TODAY)).toEqual([]);
    expect(validateBatchForm({ ...ok, evidence_url: 'http://x.org/page' }, TODAY)).toEqual(['O URL da evidência tem de ser https.']);
    expect(validateBatchForm({ ...ok, confidence: 'low' }, TODAY)).toEqual(['"60+ confirmado" não pode ter confiança baixa.']);
  });
  it('corpo: ids + revisão; sem evidence_url quando vazio (a API usa a página de cada actividade)', () => {
    const b = batchPayload(['id-1', 'id-2'], { ...ok, evidence_text: '  texto com espaços à volta, suficiente  ' });
    expect(b.activity_ids).toEqual(['id-1', 'id-2']);
    expect(b.review).not.toHaveProperty('evidence_url');
    expect(b.review['evidence_text']).toBe('texto com espaços à volta, suficiente');
    expect(batchPayload(['id-1'], { ...ok, evidence_url: ' https://u3a.org.uk/ ' }).review['evidence_url']).toBe('https://u3a.org.uk/');
  });
});
