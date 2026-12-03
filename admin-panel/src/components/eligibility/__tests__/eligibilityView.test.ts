/**
 * Issue #62 — regras de apresentação da elegibilidade 60+ no Admin.
 */
import { describe, it, expect } from 'vitest';
import {
  eligibilityBadge, additionalCostsText, availabilityText, membershipText, textOrNotConfirmed,
  membershipFeeLines, visibleReviewActions, parseFilterParam, NOT_CONFIRMED,
  reviewFormDefaults, validateReviewForm, todayYmd, isCalendarYmd, reviewPreflight, reviewControls,
} from '../eligibilityView';
import type { EligibilitySummary } from '../../../types/eligibility';

const sum = (over: Partial<EligibilitySummary>): EligibilitySummary => ({
  status: 'matched', classification: 'likely_suitable', confidence: 'medium', availability: 'open',
  approval_allowed: false, needs_human_review: false, ...over,
});

describe('badge', () => {
  it.each([
    ['confirmed_60plus', '60+ confirmado'],
    ['likely_suitable', 'Provavelmente adequada'],
    ['unclear', 'Não confirmado'],
    ['unsuitable', 'Não adequada'],
  ] as const)('%s → %s', (cls, label) => {
    expect(eligibilityBadge(sum({ classification: cls }))?.label).toBe(label);
  });
  it('mismatch nunca mostra a classificação', () => {
    expect(eligibilityBadge(sum({ status: 'mismatch', classification: null }))?.label).toBe('Dados não correspondem');
  });
  it('not_audited → "Sem auditoria"; produto sem auditoria (null) → sem badge', () => {
    expect(eligibilityBadge(sum({ status: 'not_audited', classification: null }))?.label).toBe('Sem auditoria (por rever)');
    expect(eligibilityBadge(null)).toBeNull();
    expect(eligibilityBadge(undefined)).toBeNull();
  });
});

describe('valores ausentes → "Não confirmado" (nunca gratuito)', () => {
  it('custos adicionais null', () => {
    const t = additionalCostsText(null);
    expect(t.startsWith(NOT_CONFIRMED)).toBe(true);
    expect(t).toMatch(/não significa gratuito/);
    expect(additionalCostsText('£6 por sessão')).toBe('£6 por sessão');
  });
  it('disponibilidade, adesão e textos', () => {
    expect(availabilityText(null)).toBe(NOT_CONFIRMED);
    expect(availabilityText('unknown')).toBe(NOT_CONFIRMED);
    expect(availabilityText('waiting_list')).toBe('Cheio, lista de espera');
    expect(membershipText(null)).toBe(NOT_CONFIRMED);
    expect(membershipText(true)).toMatch(/quota/);
    expect(textOrNotConfirmed('  ')).toBe(NOT_CONFIRMED);
  });
});

describe('quota', () => {
  it('linhas com valor e moeda da fonte, separadas dos custos', () => {
    const lines = membershipFeeLines({
      organisation: 'x', source_url: 'https://x', verified_at: '2026-11-26', valid_until: '2027-09-01', currency: 'GBP', note: 'n',
      fees: [{ category: 'joint', label: 'Joint', amount: 12.5, per_person: true, description: 'For 2 people at same address, each' }],
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^Joint: 12,50\s£ por pessoa — For 2 people/);
  });
});

describe('acções visíveis (o servidor continua a ser a autoridade)', () => {
  const all = ['approve', 'reject', 'promote'];
  it('approval_allowed=false esconde Aprovar e Promover, mantém Rejeitar', () => {
    expect(visibleReviewActions(all, sum({ approval_allowed: false }))).toEqual(['reject']);
  });
  it('approval_allowed=true ou produto sem auditoria → sem alteração', () => {
    expect(visibleReviewActions(all, sum({ approval_allowed: true }))).toEqual(all);
    expect(visibleReviewActions(all, null)).toEqual(all);
  });
});

describe('filtro', () => {
  it.each([['unclear', 'unclear'], ['not_audited', 'not_audited'], ['approved', undefined], [undefined, undefined]])(
    '%j → %j', (raw, exp) => { expect(parseFilterParam(raw as string | undefined)).toBe(exp); },
  );
});

describe("revisão humana (Issue #62)", () => {
  it("Sem auditoria ≠ Não adequada; revisão humana válida prevalece sobre o dataset", () => {
    expect(eligibilityBadge(sum({ status: "not_audited", classification: null }))?.label).toBe("Sem auditoria (por rever)");
    expect(eligibilityBadge(sum({ status: "not_audited", classification: "unsuitable", review_source: "human_review" }))?.label).toBe("Não adequada");
    expect(eligibilityBadge(sum({ status: "not_audited", classification: "confirmed_60plus", review_source: "human_review" }))?.label).toBe("60+ confirmado");
    expect(eligibilityBadge(sum({ status: "mismatch", classification: "likely_suitable", review_source: "human_review" }))?.label).toBe("Provavelmente adequada");
    expect(eligibilityBadge(sum({ status: "mismatch", classification: null }))?.label).toBe("Dados não correspondem");
  });

  it("Aprovar só aparece quando a API o permite (revisão humana válida confirmed_60plus)", () => {
    expect(visibleReviewActions(["approve", "reject"], sum({ status: "not_audited", classification: null, approval_allowed: false }))).toEqual(["reject"]);
    expect(visibleReviewActions(["approve", "reject"], sum({ status: "not_audited", classification: "confirmed_60plus", review_source: "human_review", approval_allowed: true }))).toEqual(["approve", "reject"]);
  });

  it("formulário: pré-preenchido com a proposta do colector e o URL oficial", () => {
    const d = reviewFormDefaults({ external_url: "https://x.org/a/", raw_payload: { eligibility_proposal: {
      classification: "likely_suitable", confidence: "medium", evidence: "A organização apoia pessoas mais velhas.", availability: "open",
      additional_costs: "£5.00 per session", membership_required: true, access_notes: "Público restrito: pessoa com demência e cuidador (ambos)" } } }, "2026-11-27");
    expect(d).toMatchObject({ classification: "likely_suitable", evidence_url: "https://x.org/a/", availability: "open",
      additional_costs: "£5.00 per session", membership_required: true, verified_at: "2026-11-27", audience: "Público restrito: pessoa com demência e cuidador (ambos)" });
    expect(reviewFormDefaults({}, "2026-11-27")).toMatchObject({ classification: "unclear", evidence_text: "", evidence_url: "", availability: "unknown" });
  });

  it("formulário: validação imediata", () => {
    const ok = reviewFormDefaults({ external_url: "https://x.org/a/" }, "2026-11-27");
    expect(validateReviewForm({ ...ok, evidence_text: "Texto com mais de vinte caracteres." }, "2026-11-27")).toEqual([]);
    expect(validateReviewForm(ok, "2026-11-27")).toContain("A evidência tem de ter pelo menos 20 caracteres.");
    expect(validateReviewForm({ ...ok, evidence_text: "Ligar 020 8876 0000 para saber a idade mínima.", evidence_url: "http://x" }, "2026-11-27").length).toBe(2);
    expect(validateReviewForm({ ...ok, evidence_text: "x".repeat(25), verified_at: "2026-12-01" }, "2026-11-27")).toContain("A data de verificação não pode ser no futuro.");
    expect(validateReviewForm({ ...ok, evidence_text: "x".repeat(25), classification: "confirmed_60plus", confidence: "low" }, "2026-11-27")).toHaveLength(1);
  });
});

describe('formulário de revisão: regressões da revisão independente', () => {
  const base = { ...reviewFormDefaults({ external_url: 'https://x.org/a/' }, '2026-11-27'), evidence_text: 'Texto com mais de vinte caracteres.' };

  it('data de calendário inexistente é inválida (antes passava no formulário e no servidor)', () => {
    for (const d of ['2026-02-31', '2026-04-31', '2026-11-00']) {
      expect(validateReviewForm({ ...base, verified_at: d }, '2026-11-27')).toContain('Data de verificação inválida.');
    }
    expect(isCalendarYmd('2024-02-29')).toBe(true);
    expect(isCalendarYmd('2026-02-29')).toBe(false);
  });
  it('"hoje" usa UTC, como o servidor: 00:30 BST de 28/11 ainda é 27/11', () => {
    expect(todayYmd(new Date('2026-06-27T23:30:00Z'))).toBe('2026-06-27');
    expect(validateReviewForm({ ...base, verified_at: '2026-06-28' }, todayYmd(new Date('2026-06-27T23:30:00Z'))))
      .toContain('A data de verificação não pode ser no futuro.');
  });
  it('idade da verificação espelha o servidor (180 dias para 60+ confirmado; 365 no máximo)', () => {
    expect(validateReviewForm({ ...base, classification: 'confirmed_60plus', verified_at: '2026-05-31' }, '2026-11-27')).toEqual([]);
    expect(validateReviewForm({ ...base, classification: 'confirmed_60plus', verified_at: '2026-05-30' }, '2026-11-27'))
      .toContain('Para "60+ confirmado", a verificação tem de ter no máximo 180 dias.');
    expect(validateReviewForm({ ...base, classification: 'unsuitable', verified_at: '2026-01-01' }, '2026-11-27')).toEqual([]);
    expect(validateReviewForm({ ...base, classification: 'unsuitable', verified_at: '2025-11-01' }, '2026-11-27'))
      .toContain('A data de verificação tem mais de 365 dias.');
  });
  it('limites de tamanho dos campos espelham o servidor (antes o servidor devolvia 400 inesperado)', () => {
    expect(validateReviewForm({ ...base, notes: 'x' }, '2026-11-27')).toContain('O campo notas tem de ter entre 2 e 1000 caracteres.');
    expect(validateReviewForm({ ...base, audience: 'a'.repeat(301) }, '2026-11-27')).toContain('O campo público-alvo tem de ter entre 2 e 300 caracteres.');
    expect(validateReviewForm({ ...base, evidence_text: 'e'.repeat(2001) }, '2026-11-27')).toContain('A evidência tem de ter no máximo 2000 caracteres.');
    expect(validateReviewForm({ ...base, notes: '  ', booking: '', additional_costs: 'x' }, '2026-11-27')).toEqual([]);
  });
});

describe('verificação prévia da revisão humana (flag REVIEW_API_ELIGIBILITY_REVIEWS desligada → 400)', () => {
  // Regra anterior (inline no componente): botão = !open && !unavailable; formulário = open.
  const legacy = (unavailable: boolean, open: boolean) => ({ showButton: !open && !unavailable, showForm: open });

  it('reprodução: com a flag desligada, a regra anterior mostrava o botão durante a verificação e mantinha o formulário aberto após o 400', () => {
    expect(legacy(false, false).showButton).toBe(true); // a verificar: botão visível
    expect(legacy(true, true).showForm).toBe(true);     // 400 recebido com o formulário já aberto: continuava visível
  });
  it('estados da verificação', () => {
    expect(reviewPreflight({ isSuccess: false, isError: false })).toBe('checking');
    expect(reviewPreflight({ isSuccess: true, isError: false })).toBe('available');
    expect(reviewPreflight({ isSuccess: false, isError: true, httpStatus: 400 })).toBe('unavailable');
    expect(reviewPreflight({ isSuccess: false, isError: true, httpStatus: 500 })).toBe('error');
    expect(reviewPreflight({ isSuccess: false, isError: true, httpStatus: null })).toBe('error');
  });
  it('falha fechada: botão e formulário só com a verificação concluída com sucesso', () => {
    for (const p of ['checking', 'unavailable', 'error'] as const) {
      expect(reviewControls(p, false)).toEqual({ showButton: false, showForm: false });
      expect(reviewControls(p, true)).toEqual({ showButton: false, showForm: false }); // formulário aberto fecha-se
    }
    expect(reviewControls('available', false)).toEqual({ showButton: true, showForm: false });
    expect(reviewControls('available', true)).toEqual({ showButton: false, showForm: true });
  });
});
