/**
 * Revisão 60+ em lote (lógica pura da UI). A decisão é do revisor; a API
 * grava um registo de auditoria por actividade e valida tudo outra vez.
 */
import type { EligibilityReviewInput } from '@/types/eligibility';
import { reviewFormDefaults, validateReviewForm } from './eligibilityView';

export const MAX_BATCH_REVIEW = 50;

interface Selectable {
  id: string;
  title?: string | null;
  proposal_status: string;
  external_url?: string | null;
  raw_payload?: Record<string, unknown>;
}

/**
 * Pré-preenchimento: a proposta automática só é usada se for IGUAL em todas
 * as seleccionadas (senão fica "unclear" e a evidência em branco). O URL fica
 * vazio: cada registo usa a página da fonte da própria actividade.
 */
export function batchFormDefaults(items: readonly Selectable[], today?: string): EligibilityReviewInput {
  const forms = items.map(i => reviewFormDefaults(i, today));
  const first = forms[0] ?? reviewFormDefaults({}, today);
  const same = forms.every(f => f.classification === first.classification && f.evidence_text === first.evidence_text);
  const base = same ? first : reviewFormDefaults({}, today);
  return { ...base, evidence_url: '' };
}

/** Problemas da selecção (antes de abrir o formulário). */
export function batchSelectionIssues(items: readonly Selectable[], usesSourceUrl: boolean): string[] {
  const out: string[] = [];
  if (items.length === 0) out.push('Seleccione pelo menos uma actividade.');
  if (items.length > MAX_BATCH_REVIEW) out.push(`No máximo ${MAX_BATCH_REVIEW} actividades por lote.`);
  const decided = items.filter(i => i.proposal_status !== 'pending_review');
  if (decided.length) out.push(`${decided.length} já decidida(s): retire-as da selecção.`);
  if (usesSourceUrl) {
    const noUrl = items.filter(i => !i.external_url?.startsWith('https://'));
    if (noUrl.length) out.push(`${noUrl.length} sem página https da fonte: indique um URL de evidência comum.`);
  }
  return out;
}

/** Validação do formulário (espelho da individual; URL vazio = página de cada actividade). */
export function validateBatchForm(f: EligibilityReviewInput, today?: string): string[] {
  const url = f.evidence_url.trim();
  return validateReviewForm({ ...f, evidence_url: url || 'https://pagina-da-fonte-de-cada-actividade' }, today);
}

export function batchPayload(ids: readonly string[], f: EligibilityReviewInput): { activity_ids: string[]; review: Record<string, unknown> } {
  const { evidence_url, ...rest } = f;
  const url = evidence_url.trim();
  return { activity_ids: [...ids], review: { ...rest, evidence_text: f.evidence_text.trim(), ...(url ? { evidence_url: url } : {}) } };
}
