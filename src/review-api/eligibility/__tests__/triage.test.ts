/**
 * Triagem do Admin: regras puras (sem BD). "ready" nunca é aprovação.
 */
import { describe, it, expect } from 'vitest';
import { triageActivity, parseTriageFilter, type TriageInput } from '../triage';
import { audienceRestrictionLabel } from '../audienceRestriction';

const el = (over: Partial<NonNullable<TriageInput['eligibility']>> = {}): NonNullable<TriageInput['eligibility']> => ({
  status: 'matched', classification: 'likely_suitable', availability: 'open', approval_allowed: false, human_review: null, ...over,
});
const base = (over: Partial<TriageInput> = {}): TriageInput => ({
  proposal_status: 'pending_review', venue_resolution_status: 'matched', has_schedule: true, audience_restriction: null, eligibility: el(), ...over,
});

describe('triageActivity', () => {
  it('likely_suitable com venue, horário e vagas → ready, mas com a confirmação 60+ como verificação obrigatória', () => {
    const t = triageActivity(base());
    expect(t.group).toBe('ready');
    expect(t.reasons).toEqual([]);
    expect(t.checks).toEqual(['confirmar 60+ (registar a revisão de elegibilidade antes de aprovar)']);
  });

  it('confirmed_60plus completo → ready sem verificações; lista de espera aparece como verificação', () => {
    expect(triageActivity(base({ eligibility: el({ classification: 'confirmed_60plus', approval_allowed: true }) }))).toEqual({ group: 'ready', reasons: [], checks: [] });
    expect(triageActivity(base({ eligibility: el({ classification: 'confirmed_60plus', availability: 'waiting_list' }) })).checks).toEqual(['lista de espera']);
  });

  it('unsuitable → not_eligible (prevalece sobre os outros motivos)', () => {
    const t = triageActivity(base({ venue_resolution_status: 'unresolved', has_schedule: false, eligibility: el({ classification: 'unsuitable' }) }));
    expect(t).toEqual({ group: 'not_eligible', reasons: ['classificação 60+: não adequada'], checks: [] });
  });

  it('cada lacuna manda para attention com o motivo à vista', () => {
    const cases: Array<[Partial<TriageInput>, string]> = [
      [{ venue_resolution_status: 'unresolved' }, 'venue por associar (sem correspondência segura)'],
      [{ venue_resolution_status: 'ambiguous' }, 'venue ambíguo: mais de um venue existente corresponde'],
      [{ venue_resolution_status: 'proposed_new' }, 'venue novo proposto: confirmar que não existe já'],
      [{ has_schedule: false }, 'sem horário'],
      [{ eligibility: el({ classification: 'unclear' }) }, 'elegibilidade incerta: decisão de âmbito ou dados em falta'],
      [{ eligibility: el({ availability: 'closed' }) }, 'inscrições fechadas na fonte'],
      [{ eligibility: el({ status: 'not_audited', classification: null }) }, 'sem avaliação 60+'],
      [{ eligibility: null }, 'sem avaliação 60+'],
      [{ eligibility: el({ status: 'mismatch', classification: null }) }, 'avaliação 60+ não corresponde à fonte actual (URL mudou)'],
      [{ audience_restriction: { condition: 'dementia', target: 'both', label: audienceRestrictionLabel('dementia', 'both') } }, 'Público restrito: pessoa com demência e cuidador (ambos)'],
    ];
    for (const [over, reason] of cases) {
      const t = triageActivity(base(over));
      expect(t.group, reason).toBe('attention');
      expect(t.reasons, reason).toEqual([reason]);
    }
  });

  it('revisão humana obsoleta ou expirada → attention', () => {
    const hr = (state: 'stale_key' | 'expired') => ({ classification: 'confirmed_60plus' as const, confidence: 'high' as const, verified_at: '2026-01-01', reviewed_by: 'u', reviewed_at: '2026-01-01T00:00:00Z', state });
    expect(triageActivity(base({ eligibility: el({ human_review: hr('stale_key') }) })).reasons).toEqual(['revisão humana obsoleta (a fonte mudou)']);
    expect(triageActivity(base({ eligibility: el({ human_review: hr('expired') }) })).reasons).toEqual(['revisão humana expirada']);
  });

  it('sem dataset mas com revisão humana válida (classificação efectiva) → não conta como "sem avaliação"', () => {
    const t = triageActivity(base({ eligibility: el({ status: 'not_audited', classification: 'confirmed_60plus', approval_allowed: true }) }));
    expect(t.group).toBe('ready');
  });

  it('acumula vários motivos', () => {
    const t = triageActivity(base({ venue_resolution_status: 'unresolved', has_schedule: false, eligibility: el({ classification: 'unclear' }) }));
    expect(t.reasons).toHaveLength(3);
  });

  it('actividades já decididas ficam fora da fila (decided), seja qual for a elegibilidade', () => {
    for (const s of ['approved', 'rejected', 'promoted']) {
      expect(triageActivity(base({ proposal_status: s, eligibility: el({ classification: 'unsuitable' }) })).group).toBe('decided');
    }
  });
});

describe('parseTriageFilter', () => {
  it('aceita grupos válidos (sem repetições) e recusa o resto', () => {
    expect(parseTriageFilter(undefined)).toBeNull();
    expect(parseTriageFilter('')).toBeNull();
    expect(parseTriageFilter('ready')).toEqual(['ready']);
    expect(parseTriageFilter('ready, attention,ready')).toEqual(['ready', 'attention']);
    expect(parseTriageFilter('decided')).toBe('invalid');
    expect(parseTriageFilter('ready,approved')).toBe('invalid');
    expect(parseTriageFilter(',')).toBe('invalid');
  });
});
