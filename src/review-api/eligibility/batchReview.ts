/**
 * Revisão 60+ em lote: uma decisão HUMANA aplicada a várias actividades
 * escolhidas pelo revisor (ex.: grupos u3a com a mesma evidência da
 * organização). Cada actividade recebe o seu próprio registo de auditoria
 * (append-only, com a sua chave e o revisor). Classificação ≠ aprovação:
 * nada muda de proposal_status.
 *
 * Validação "tudo ou nada": se UMA actividade não puder ser revista, nada é
 * gravado e a resposta diz qual e porquê.
 *
 * Evidência: se o revisor não indicar um URL comum, cada registo usa a
 * página da fonte da própria actividade (external_url, https).
 */
import { parseEligibilityReviewInput, ReviewValidationError, type EligibilityReviewInput } from './humanReview';

export const MAX_BATCH_REVIEW = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface BatchReviewRequest { activity_ids: string[]; review: Record<string, unknown>; perActivityUrl: boolean }

/** Forma do corpo: ids (1..50, UUID, sem repetidos) e o objecto da revisão. */
export function parseBatchReviewBody(body: unknown): BatchReviewRequest {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const issues: string[] = [];
  const ids = b['activity_ids'];
  if (!Array.isArray(ids) || ids.length === 0) issues.push('activity_ids tem de ser uma lista não vazia');
  else {
    if (ids.length > MAX_BATCH_REVIEW) issues.push(`no máximo ${MAX_BATCH_REVIEW} actividades por lote`);
    if (!ids.every(i => typeof i === 'string' && UUID.test(i))) issues.push('activity_ids tem de conter só UUIDs');
    else if (new Set(ids).size !== ids.length) issues.push('activity_ids tem ids repetidos');
  }
  const review = b['review'];
  if (!review || typeof review !== 'object' || Array.isArray(review)) issues.push('review tem de ser um objecto');
  if (issues.length) throw new ReviewValidationError(issues);
  const r = review as Record<string, unknown>;
  const url = r['evidence_url'];
  const perActivityUrl = url === undefined || url === null || (typeof url === 'string' && url.trim() === '');
  return { activity_ids: ids as string[], review: r, perActivityUrl };
}

export interface BatchTarget {
  id: string;
  title: string | null;
  product_key: string;
  proposal_status: string;
  source_key: string | null;
  source_item_id: string | null;
  external_url: string | null;
}

export interface PlannedReview { target: BatchTarget; input: EligibilityReviewInput }

/**
 * Pré-verificação de todas as actividades. `found` tem as que existem (por id);
 * `covers` diz se o produto tem auditoria 60+. Lança ReviewValidationError com
 * TODOS os problemas (por actividade) ou devolve o plano completo.
 */
export function planBatchReview(
  req: BatchReviewRequest, found: ReadonlyMap<string, BatchTarget>, covers: (productKey: string) => boolean, now: Date,
): PlannedReview[] {
  const issues: string[] = [];
  const plan: PlannedReview[] = [];
  const products = new Set<string>();
  for (const id of req.activity_ids) {
    const t = found.get(id);
    const who = t?.title ? `${t.title} (${id})` : id;
    if (!t) { issues.push(`${id}: actividade não encontrada`); continue; }
    products.add(t.product_key);
    if (!covers(t.product_key)) { issues.push(`${who}: produto sem auditoria 60+`); continue; }
    if (t.proposal_status !== 'pending_review') { issues.push(`${who}: já decidida (${t.proposal_status})`); continue; }
    if (!t.source_key || !t.source_item_id) { issues.push(`${who}: sem chave de fonte`); continue; }
    if (req.perActivityUrl && !(t.external_url && /^https:\/\//.test(t.external_url))) {
      issues.push(`${who}: sem página https da fonte (indicar um URL de evidência comum)`); continue;
    }
    try {
      plan.push({ target: t, input: parseEligibilityReviewInput(req.perActivityUrl ? { ...req.review, evidence_url: t.external_url } : req.review, now) });
    } catch (err) {
      if (!(err instanceof ReviewValidationError)) throw err;
      // Os problemas do formulário são iguais para todas: mostrá-los uma vez.
      for (const i of err.issues) if (!issues.includes(i)) issues.push(i);
    }
  }
  if (products.size > 1) issues.push('todas as actividades do lote têm de ser do mesmo produto');
  if (issues.length) throw new ReviewValidationError(issues);
  return plan;
}

/** Falha a meio da gravação: o que ficou gravado é devolvido (nunca se esconde). */
export class BatchInsertError extends Error {
  constructor(message: string, readonly inserted: string[]) { super(message); this.name = 'BatchInsertError'; }
}
