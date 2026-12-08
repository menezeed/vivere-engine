/**
 * Triagem do Admin: regras puras (sem BD). "ready" nunca é aprovação.
 * Definição do PO (08/12/2026): pronta = 60+ confirmado + venue resolvido +
 * horário + disponibilidade aberta, sem restrições por decidir.
 */
import { describe, it, expect } from 'vitest';
import { triageActivity, parseTriageFilter, type TriageInput } from '../triage';
import { audienceRestrictionLabel } from '../audienceRestriction';

const el = (over: Partial<NonNullable<TriageInput['eligibility']>> = {}): NonNullable<TriageInput['eligibility']> => ({
  status: 'matched', classification: 'confirmed_60plus', availability: 'open', approval_allowed: true, human_review: null, ...over,
});
const base = (over: Partial<TriageInput> = {}): TriageInput => ({
  proposal_status: 'pending_review', venue_resolution_status: 'matched', title: 'Seated Exercise',
  occurrence_count: 0, last_date: null, has_recurrence_text: true, today: '2026-12-08',
  audience_restriction: null, eligibility: el(), ...over,
});
const COSTS = 'confirmar custos e condições na fonte antes de aprovar';

describe('triageActivity — pronta', () => {
  it('60+ confirmado, venue resolvido, recorrência em texto, aberta → ready, com a verificação de custos', () => {
    expect(triageActivity(base())).toEqual({ group: 'ready', reasons: [], checks: [COSTS] });
  });

  it('datas futuras em vez de recorrência também contam como horário', () => {
    expect(triageActivity(base({ has_recurrence_text: false, occurrence_count: 3, last_date: '2026-12-24' })).group).toBe('ready');
  });

  it('lista de espera não bloqueia, mas aparece como verificação', () => {
    expect(triageActivity(base({ eligibility: el({ availability: 'waiting_list' }) })).checks).toEqual(['lista de espera', COSTS]);
  });

  it('sem dataset mas com revisão humana válida (classificação efectiva) → pode ficar pronta', () => {
    expect(triageActivity(base({ eligibility: el({ status: 'not_audited' }) })).group).toBe('ready');
  });
});

describe('triageActivity — precisa de atenção', () => {
  it('cada lacuna manda para attention com o motivo à vista', () => {
    const cases: Array<[Partial<TriageInput>, string]> = [
      [{ eligibility: el({ classification: 'likely_suitable', approval_allowed: false }) }, '60+ provável mas não confirmado: registar a revisão de elegibilidade'],
      [{ eligibility: el({ classification: 'unclear', approval_allowed: false }) }, 'elegibilidade incerta: decisão de âmbito ou dados em falta'],
      [{ eligibility: el({ status: 'not_audited', classification: null, availability: null }) }, 'sem avaliação 60+'],
      [{ eligibility: null }, 'sem avaliação 60+'],
      [{ eligibility: el({ status: 'mismatch', classification: null, availability: null }) }, 'avaliação 60+ não corresponde à fonte actual (URL mudou)'],
      [{ eligibility: el({ availability: 'closed' }) }, 'inscrições fechadas na fonte'],
      [{ eligibility: el({ availability: 'unknown' }) }, 'disponibilidade por confirmar'],
      [{ venue_resolution_status: 'unresolved' }, 'venue por associar (sem correspondência segura)'],
      [{ venue_resolution_status: 'ambiguous' }, 'venue ambíguo: mais de um venue existente corresponde'],
      [{ venue_resolution_status: 'proposed_new' }, 'venue novo proposto: confirmar que não existe já'],
      [{ has_recurrence_text: false }, 'sem horário'],
      [{ has_recurrence_text: false, occurrence_count: 4, last_date: '2026-12-04' }, 'sem datas futuras na fonte (última: 2026-12-04); confirmar se continua'],
      [{ audience_restriction: { condition: 'dementia', target: 'both', label: audienceRestrictionLabel('dementia', 'both') } }, 'Público restrito: pessoa com demência e cuidador (ambos)'],
    ];
    for (const [over, reason] of cases) {
      const t = triageActivity(base(over));
      expect(t.group, reason).toBe('attention');
      expect(t.reasons, reason).toEqual([reason]);
      expect(t.checks, reason).not.toContain(COSTS); // só quando não há motivos
    }
  });

  it('revisão humana obsoleta ou expirada → attention', () => {
    const hr = (state: 'stale_key' | 'expired') => ({ classification: 'confirmed_60plus' as const, confidence: 'high' as const, verified_at: '2026-01-01', reviewed_by: 'u', reviewed_at: '2026-01-01T00:00:00Z', state });
    expect(triageActivity(base({ eligibility: el({ human_review: hr('stale_key') }) })).reasons).toEqual(['revisão humana obsoleta (a fonte mudou)']);
    expect(triageActivity(base({ eligibility: el({ human_review: hr('expired') }) })).reasons).toEqual(['revisão humana expirada']);
  });

  it('acumula vários motivos (caso típico u3a hoje: provável + venue por associar)', () => {
    const t = triageActivity(base({ venue_resolution_status: 'unresolved', eligibility: el({ classification: 'likely_suitable' }) }));
    expect(t.group).toBe('attention');
    expect(t.reasons).toHaveLength(2);
  });
});

describe('triageActivity — não elegível', () => {
  it('unsuitable (prevalece sobre os outros motivos)', () => {
    expect(triageActivity(base({ venue_resolution_status: 'unresolved', has_recurrence_text: false, eligibility: el({ classification: 'unsuitable' }) })))
      .toEqual({ group: 'not_eligible', reasons: ['classificação 60+: não adequada'], checks: [] });
  });

  it('evento único já passado → expirado; série sem datas futuras fica em atenção', () => {
    expect(triageActivity(base({ has_recurrence_text: false, occurrence_count: 1, last_date: '2026-12-02' })))
      .toEqual({ group: 'not_eligible', reasons: ['evento expirado (2026-12-02)'], checks: [] });
    expect(triageActivity(base({ has_recurrence_text: false, occurrence_count: 1, last_date: '2026-12-08' })).group).toBe('ready'); // hoje ainda conta
    expect(triageActivity(base({ has_recurrence_text: true, occurrence_count: 1, last_date: '2026-12-02' })).group).toBe('attention'); // recorrente
  });

  it('cancelada no título', () => {
    for (const t of ['Pub Lunch CANCELLED', 'Walk (postponed)', 'Choir - Cancelled']) {
      expect(triageActivity(base({ title: t })).group, t).toBe('not_eligible');
    }
    expect(triageActivity(base({ title: 'Cancellation policy talk' })).group).toBe('ready');
  });
});

describe('triageActivity — fora da fila', () => {
  it('approved, rejected e promoted → decided, seja qual for a elegibilidade', () => {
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

describe('triageActivity — proposta automática do colector (sem avaliação)', () => {
  const none = el({ status: 'not_audited', classification: null, availability: null });
  it('sem avaliação + proposta → o motivo diz a proposta, mas continua em atenção', () => {
    const t = triageActivity(base({ eligibility: none, proposed_classification: 'likely_suitable' }));
    expect(t.group).toBe('attention');
    expect(t.reasons).toEqual(['sem avaliação 60+ (proposta automática: provável; registar a revisão)']);
  });
  it('proposta "confirmado no texto" também não deixa pronta sem revisão humana', () => {
    expect(triageActivity(base({ eligibility: none, proposed_classification: 'confirmed_60plus' })).group).toBe('attention');
  });
  it('com avaliação efectiva, a proposta é ignorada; classe desconhecida → motivo simples', () => {
    expect(triageActivity(base({ proposed_classification: 'unsuitable' })).group).toBe('ready');
    expect(triageActivity(base({ eligibility: none, proposed_classification: 'xyz' })).reasons).toEqual(['sem avaliação 60+']);
  });
});

describe('triageActivity — proposta de venue (pré-visualização, só leitura)', () => {
  const vp = (outcome: 'safe' | 'review' | 'not_found', needs_approval = false, reason = 'r') => ({ outcome, venue_name: 'ETNA', needs_approval, reason });
  const unresolved = (p: TriageInput['venue_proposal']) => base({ venue_resolution_status: 'unresolved', venue_proposal: p });

  it('associação segura a um venue aprovado conta como venue resolvido, visível como verificação', () => {
    const t = triageActivity(unresolved(vp('safe')));
    expect(t.group).toBe('ready');
    expect(t.checks[0]).toBe('venue proposto: ETNA (associação segura, ainda por gravar)');
  });

  it('associação segura a um venue por aprovar, a rever ou sem venue → atenção com o porquê', () => {
    expect(triageActivity(unresolved(vp('safe', true))).reasons).toEqual(['venue proposto ETNA: o venue ainda está por aprovar']);
    expect(triageActivity(unresolved(vp('review', false, 'nome abreviado'))).reasons).toEqual(['venue a rever: nome abreviado']);
    expect(triageActivity(unresolved(vp('not_found', false, '"Teddington" é uma localidade'))).reasons).toEqual(['venue: "Teddington" é uma localidade']);
  });

  it('sem proposta → motivo pelo estado gravado; venue já resolvido ignora a proposta', () => {
    expect(triageActivity(unresolved(null)).reasons).toEqual(['venue por associar (sem correspondência segura)']);
    expect(triageActivity(base({ venue_proposal: vp('not_found') })).group).toBe('ready');
  });
});

describe('triageActivity — venue proposto para o painel', () => {
  const unresolved = (p: TriageInput['venue_proposal']) => base({ venue_resolution_status: 'unresolved', venue_proposal: p });
  it('associação segura → proposed_venue com id e se precisa de aprovação humana', () => {
    expect(triageActivity(unresolved({ outcome: 'safe', venue_id: 'v1', venue_status: 'pending_review', venue_name: 'Park Hotel Teddington', needs_approval: true, reason: '' })).proposed_venue)
      .toEqual({ id: 'v1', name: 'Park Hotel Teddington', status: 'pending_review', needs_approval: true });
  });
  it('rever, sem venue, sem id ou venue já resolvido → sem proposed_venue', () => {
    expect(triageActivity(unresolved({ outcome: 'review', venue_id: 'v1', venue_name: 'X', needs_approval: false, reason: 'r' })).proposed_venue).toBeUndefined();
    expect(triageActivity(unresolved({ outcome: 'safe', venue_name: 'X', needs_approval: false, reason: '' })).proposed_venue).toBeUndefined();
    expect(triageActivity(base({ venue_proposal: { outcome: 'safe', venue_id: 'v1', venue_name: 'X', needs_approval: false, reason: '' } })).proposed_venue).toBeUndefined();
  });
});
