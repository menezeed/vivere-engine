/**
 * Triagem da fila de revisão (Admin, piloto UK). Só leitura e só sugestão.
 *
 * Arruma cada actividade em `pending_review` num de três grupos, com os
 * motivos à vista, para o revisor não ter de abrir várias páginas:
 *   - ready         pronta para revisão/aprovação: avaliação 60+ positiva
 *                   (confirmed_60plus ou likely_suitable), venue associado,
 *                   horário presente, sem público restrito nem inscrições fechadas;
 *   - attention     precisa de atenção: falta um destes pontos (os motivos dizem qual);
 *   - not_eligible  não elegível: classificação efectiva unsuitable.
 * Actividades já decididas (approved/rejected/promoted) ficam em `decided`.
 *
 * NADA aqui aprova, rejeita, promove nem muda proposal_status: "ready" não é
 * aprovação. likely_suitable continua a exigir a confirmação 60+ registada por
 * um humano (revisão de elegibilidade) antes de o servidor aceitar approve.
 */
import type { EligibilitySummary } from './eligibilityAudit';
import type { AudienceRestriction } from './audienceRestriction';

export const TRIAGE_GROUPS = ['ready', 'attention', 'not_eligible'] as const;
export type TriageGroup = (typeof TRIAGE_GROUPS)[number];

export interface TriageInput {
  proposal_status: string;
  venue_resolution_status: string;
  has_schedule: boolean;
  audience_restriction: AudienceRestriction | null;
  /** Elegibilidade efectiva (revisão humana válida > auditoria); null = produto sem auditoria. */
  eligibility: Pick<EligibilitySummary, 'status' | 'classification' | 'availability' | 'approval_allowed' | 'human_review'> | null;
}

export interface Triage {
  group: TriageGroup | 'decided';
  /** Porque não está pronta (só em attention/not_eligible). */
  reasons: string[];
  /** Pontos a confirmar pelo revisor que não bloqueiam o grupo "ready". */
  checks: string[];
}

const VENUE_PT: Record<string, string> = {
  unresolved: 'venue por associar (sem correspondência segura)',
  ambiguous: 'venue ambíguo: mais de um venue existente corresponde',
  proposed_new: 'venue novo proposto: confirmar que não existe já',
};

export function triageActivity(a: TriageInput): Triage {
  if (a.proposal_status !== 'pending_review') return { group: 'decided', reasons: [], checks: [] };
  const el = a.eligibility;
  const reasons: string[] = [];
  const checks: string[] = [];

  if (el?.classification === 'unsuitable') {
    return { group: 'not_eligible', reasons: ['classificação 60+: não adequada'], checks: [] };
  }
  // Sem classificação efectiva: nem dataset (ou URL divergente) nem revisão humana válida.
  if (!el?.classification) {
    reasons.push(el?.status === 'mismatch' ? 'avaliação 60+ não corresponde à fonte actual (URL mudou)' : 'sem avaliação 60+');
  }
  if (el?.classification === 'unclear') reasons.push('elegibilidade incerta: decisão de âmbito ou dados em falta');
  const hr = el?.human_review;
  if (hr && hr.state !== 'valid') reasons.push(hr.state === 'expired' ? 'revisão humana expirada' : 'revisão humana obsoleta (a fonte mudou)');
  if (a.audience_restriction) reasons.push(a.audience_restriction.label);
  if (el?.availability === 'closed') reasons.push('inscrições fechadas na fonte');
  if (a.venue_resolution_status !== 'matched') reasons.push(VENUE_PT[a.venue_resolution_status] ?? `venue: ${a.venue_resolution_status}`);
  if (!a.has_schedule) reasons.push('sem horário');

  if (el?.classification === 'likely_suitable') checks.push('confirmar 60+ (registar a revisão de elegibilidade antes de aprovar)');
  if (el?.availability === 'waiting_list') checks.push('lista de espera');

  return { group: reasons.length ? 'attention' : 'ready', reasons, checks };
}

export function parseTriageFilter(raw: string | undefined): TriageGroup[] | null | 'invalid' {
  if (raw === undefined || raw.trim() === '') return null;
  const parts = [...new Set(raw.split(',').map(s => s.trim()).filter(Boolean))];
  if (parts.length === 0 || !parts.every(p => (TRIAGE_GROUPS as readonly string[]).includes(p))) return 'invalid';
  return parts as TriageGroup[];
}
