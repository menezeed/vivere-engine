/**
 * Triagem da fila de revisão (Admin, piloto UK). Só leitura e só sugestão.
 *
 * Arruma cada actividade em `pending_review` num de três grupos, com os
 * motivos à vista, para o revisor não ter de abrir várias páginas
 * (definição do PO, 08/12/2026):
 *   - ready         pronta para aprovação: 60+ CONFIRMADO (revisão humana válida
 *                   ou dataset), venue resolvido, horário (datas ou recorrência),
 *                   disponibilidade conhecida e aberta, sem público restrito;
 *   - attention     precisa de atenção: falta um destes pontos (os motivos dizem qual),
 *                   incluindo likely_suitable (60+ provável mas não confirmado);
 *   - not_eligible  não elegível: unsuitable, evento único já passado, cancelado.
 * Actividades já decididas (approved/rejected/promoted) ficam em `decided`
 * (as rejeitadas por revisão humana estão no separador de estado "Rejeitadas").
 *
 * NADA aqui aprova, rejeita, promove nem muda proposal_status: "ready" não é
 * aprovação; o servidor continua a exigir confirmed_60plus para approve.
 */
import type { EligibilitySummary } from './eligibilityAudit';
import type { AudienceRestriction } from './audienceRestriction';

export const TRIAGE_GROUPS = ['ready', 'attention', 'not_eligible'] as const;
export type TriageGroup = (typeof TRIAGE_GROUPS)[number];

export interface TriageInput {
  proposal_status: string;
  venue_resolution_status: string;
  title: string | null;
  /** Número de datas e última data (fim ou início) das ocorrências da fonte. */
  occurrence_count: number;
  last_date: string | null;
  /** A fonte descreve a recorrência em texto (ex.: "Weekly on Thursday mornings"). */
  has_recurrence_text: boolean;
  /** Data de hoje em Londres (AAAA-MM-DD). */
  today: string;
  audience_restriction: AudienceRestriction | null;
  /** Proposta automática do colector (não é avaliação: só aparece no motivo). */
  proposed_classification?: string | null;
  /**
   * Proposta de venue da pré-visualização (só leitura), quando o venue ainda não
   * está resolvido. Associação segura a um venue aprovado conta como "venue
   * resolvido" para a triagem (a escrita continua a exigir autorização).
   */
  venue_proposal?: { outcome: 'safe' | 'review' | 'not_found' | 'kept'; venue_id?: string | null; venue_status?: string | null; venue_name: string | null; needs_approval: boolean; reason: string } | null;
  /** Elegibilidade efectiva (revisão humana válida > auditoria); null = produto sem auditoria. */
  eligibility: Pick<EligibilitySummary, 'status' | 'classification' | 'availability' | 'approval_allowed' | 'human_review'> | null;
}

export interface Triage {
  group: TriageGroup | 'decided';
  /** Porque não está pronta (só em attention/not_eligible). */
  reasons: string[];
  /** Pontos a confirmar pelo revisor que não bloqueiam o grupo "ready". */
  checks: string[];
  /**
   * Venue proposto (associação segura da pré-visualização), para o painel do
   * Admin mostrar e, se estiver por aprovar, permitir a aprovação HUMANA do venue.
   */
  proposed_venue?: { id: string; name: string; status: string; needs_approval: boolean };
}

const PROPOSAL_PT: Record<string, string> = {
  confirmed_60plus: '60+ confirmado no texto', likely_suitable: 'provável', unclear: 'incerta', unsuitable: 'não adequada',
};

const CANCELLED = /\b(cancell?ed|postponed)\b/i;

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
  if (a.title && CANCELLED.test(a.title)) return { group: 'not_eligible', reasons: ['cancelada na fonte'], checks: [] };
  const past = a.occurrence_count > 0 && !!a.last_date && a.last_date < a.today;
  if (past && a.occurrence_count === 1 && !a.has_recurrence_text) {
    return { group: 'not_eligible', reasons: [`evento expirado (${a.last_date})`], checks: [] };
  }
  // Sem classificação efectiva: nem dataset (ou URL divergente) nem revisão humana válida.
  if (!el?.classification) {
    const proposal = a.proposed_classification ? PROPOSAL_PT[a.proposed_classification] : undefined;
    reasons.push(el?.status === 'mismatch' ? 'avaliação 60+ não corresponde à fonte actual (URL mudou)'
      : proposal ? `sem avaliação 60+ (proposta automática: ${proposal}; registar a revisão)` : 'sem avaliação 60+');
  }
  if (el?.classification === 'unclear') reasons.push('elegibilidade incerta: decisão de âmbito ou dados em falta');
  if (el?.classification === 'likely_suitable') reasons.push('60+ provável mas não confirmado: registar a revisão de elegibilidade');
  const hr = el?.human_review;
  if (hr && hr.state !== 'valid') reasons.push(hr.state === 'expired' ? 'revisão humana expirada' : 'revisão humana obsoleta (a fonte mudou)');
  if (a.audience_restriction) reasons.push(a.audience_restriction.label);
  if (el?.availability === 'closed') reasons.push('inscrições fechadas na fonte');
  if (el?.classification && (el.availability === 'unknown' || el.availability === null)) reasons.push('disponibilidade por confirmar');
  if (a.venue_resolution_status !== 'matched') {
    const vp = a.venue_proposal;
    if (vp?.outcome === 'safe' && !vp.needs_approval) checks.push(`venue proposto: ${vp.venue_name} (associação segura, ainda por gravar)`);
    else if (vp?.outcome === 'safe') reasons.push(`venue proposto ${vp.venue_name}: o venue ainda está por aprovar`);
    else if (vp?.outcome === 'review') reasons.push(`venue a rever: ${vp.reason}`);
    else if (vp?.outcome === 'not_found') reasons.push(`venue: ${vp.reason}`);
    else reasons.push(VENUE_PT[a.venue_resolution_status] ?? `venue: ${a.venue_resolution_status}`);
  }
  if (a.occurrence_count === 0 && !a.has_recurrence_text) reasons.push('sem horário');
  else if (past) reasons.push(`sem datas futuras na fonte (última: ${a.last_date}); confirmar se continua`);

  if (el?.availability === 'waiting_list') checks.push('lista de espera');
  if (reasons.length === 0) checks.push('confirmar custos e condições na fonte antes de aprovar');

  const vp = a.venue_resolution_status !== 'matched' ? a.venue_proposal : null;
  const proposed_venue = vp?.outcome === 'safe' && vp.venue_id && vp.venue_name
    ? { id: vp.venue_id, name: vp.venue_name, status: vp.venue_status ?? 'pending_review', needs_approval: vp.needs_approval }
    : undefined;
  return { group: reasons.length ? 'attention' : 'ready', reasons, checks, ...(proposed_venue ? { proposed_venue } : {}) };
}

export function parseTriageFilter(raw: string | undefined): TriageGroup[] | null | 'invalid' {
  if (raw === undefined || raw.trim() === '') return null;
  const parts = [...new Set(raw.split(',').map(s => s.trim()).filter(Boolean))];
  if (parts.length === 0 || !parts.every(p => (TRIAGE_GROUPS as readonly string[]).includes(p))) return 'invalid';
  return parts as TriageGroup[];
}
