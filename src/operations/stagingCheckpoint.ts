/**
 * Checkpoint da escrita em staging (04/12/2026). Funções PURAS que comparam
 * o estado do staging ANTES e DEPOIS de uma execução e verificam os
 * critérios combinados com o PO:
 *   - nenhuma linha existente removida;
 *   - nenhuma decisão humana alterada (proposal_status igual em todas as
 *     linhas que já existiam; nº de revisões de elegibilidade igual);
 *   - nenhuma série duplicada (mesma fonte + source_item_id mais de uma vez);
 *   - novos e pending_review iguais aos esperados, quando indicados.
 *
 * Não lê a BD: recebe as linhas já lidas (stagingRowsForProduct).
 */
import type { StagingSnapshotRow } from '../persistence/stagingSnapshot';

export interface CheckpointExpectations {
  /** Nº esperado de linhas novas (ex.: 0 na primeira escrita). */
  readonly newRows?: number;
  /** Nº esperado de linhas em pending_review depois (ex.: 148). */
  readonly pendingAfter?: number;
}

export interface StagingComparison {
  readonly before_total: number;
  readonly after_total: number;
  readonly added: readonly StagingSnapshotRow[];
  readonly removed: readonly StagingSnapshotRow[];
  readonly status_changed: ReadonlyArray<{ key: string; from: string; to: string }>;
  readonly duplicated: readonly string[];
  readonly pending_before: number;
  readonly pending_after: number;
  readonly eligibility_reviews_before: number | null;
  readonly eligibility_reviews_after: number | null;
}

const keyOf = (r: StagingSnapshotRow) => `${r.source_key}/${r.source_item_id}`;

function duplicatedKeys(rows: readonly StagingSnapshotRow[]): string[] {
  const n = new Map<string, number>();
  for (const r of rows) n.set(keyOf(r), (n.get(keyOf(r)) ?? 0) + 1);
  return [...n].filter(([, c]) => c > 1).map(([k]) => k).sort();
}

export function compareStaging(
  before: readonly StagingSnapshotRow[], after: readonly StagingSnapshotRow[],
  reviews: { before: number | null; after: number | null } = { before: null, after: null },
): StagingComparison {
  const b = new Map(before.map((r) => [keyOf(r), r]));
  const a = new Map(after.map((r) => [keyOf(r), r]));
  const status_changed: Array<{ key: string; from: string; to: string }> = [];
  for (const [k, r] of b) {
    const now = a.get(k);
    if (now && now.proposal_status !== r.proposal_status) status_changed.push({ key: k, from: r.proposal_status, to: now.proposal_status });
  }
  const pending = (rows: readonly StagingSnapshotRow[]) => rows.filter((r) => r.proposal_status === 'pending_review').length;
  return {
    before_total: before.length,
    after_total: after.length,
    added: [...a].filter(([k]) => !b.has(k)).map(([, r]) => r),
    removed: [...b].filter(([k]) => !a.has(k)).map(([, r]) => r),
    status_changed,
    duplicated: duplicatedKeys(after),
    pending_before: pending(before),
    pending_after: pending(after),
    eligibility_reviews_before: reviews.before,
    eligibility_reviews_after: reviews.after,
  };
}

/** Alertas "FALHA …" quando um critério não se cumpre (lista vazia = checkpoint cumprido). */
export function checkpointFailures(c: StagingComparison, expect: CheckpointExpectations = {}): string[] {
  const out: string[] = [];
  if (c.removed.length > 0) out.push(`FALHA checkpoint: ${c.removed.length} linha(s) existente(s) desapareceram do staging`);
  if (c.status_changed.length > 0) {
    out.push(`FALHA checkpoint: decisão humana alterada em ${c.status_changed.length} linha(s): ${c.status_changed.slice(0, 5).map((s) => `${s.key} ${s.from}→${s.to}`).join(', ')}`);
  }
  if (c.duplicated.length > 0) out.push(`FALHA checkpoint: séries duplicadas em staging: ${c.duplicated.join(', ')}`);
  if (c.eligibility_reviews_before !== null && c.eligibility_reviews_after !== null && c.eligibility_reviews_before !== c.eligibility_reviews_after) {
    out.push(`FALHA checkpoint: revisões de elegibilidade mudaram (${c.eligibility_reviews_before} → ${c.eligibility_reviews_after})`);
  }
  if (expect.newRows !== undefined && c.added.length !== expect.newRows) {
    out.push(`FALHA checkpoint: novos ${c.added.length}, esperado ${expect.newRows}`);
  }
  if (expect.pendingAfter !== undefined && c.pending_after !== expect.pendingAfter) {
    out.push(`FALHA checkpoint: pending_review ${c.pending_after}, esperado ${expect.pendingAfter}`);
  }
  return out;
}

/** Pré-condições do preflight (antes de escrever): estado actual vs esperado. */
export function preflightFailures(
  rows: readonly StagingSnapshotRow[], runningRuns: readonly string[], expect: CheckpointExpectations = {},
): string[] {
  const out: string[] = [];
  if (runningRuns.length > 0) out.push(`FALHA preflight: ingestion_runs em "running" para ${runningRuns.join(', ')}`);
  const dup = duplicatedKeys(rows);
  if (dup.length > 0) out.push(`FALHA preflight: o staging já tem séries duplicadas: ${dup.join(', ')}`);
  const pending = rows.filter((r) => r.proposal_status === 'pending_review').length;
  // Com 0 novos esperados, o pending_review de antes tem de ser já o de depois.
  if (expect.pendingAfter !== undefined && expect.newRows === 0 && pending !== expect.pendingAfter) {
    out.push(`FALHA preflight: pending_review actual ${pending}, esperado ${expect.pendingAfter} (o staging mudou desde o checkpoint)`);
  }
  return out;
}
