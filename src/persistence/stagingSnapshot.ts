/**
 * Instantâneo SÓ DE LEITURA do staging (04/12/2026), para simulações sem
 * cliente Supabase: que séries já estão em activities_staging e em que estado.
 *
 * Formato (CSV com cabeçalho, uma linha por linha de activities_staging do produto):
 *   source_key,source_item_id,proposal_status
 *
 * Gerado pela consulta só de leitura em docs/operacao/RICHMOND-OPERACAO-SEMANAL.md.
 * Nunca é usado na escrita real: aí o estado é lido da BD (stagingState.ts).
 */

export interface StagingSnapshotRow {
  readonly source_key: string;
  readonly source_item_id: string;
  readonly proposal_status: string;
}

const HEADER = ['source_key', 'source_item_id', 'proposal_status'] as const;
const STATUSES = new Set(['pending_review', 'approved', 'rejected', 'promoted']);

/** Lê o CSV; recusa (lança) cabeçalho errado, linhas mal formadas ou estados desconhecidos. */
export function parseStagingSnapshot(text: string): StagingSnapshotRow[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
  if (lines.length === 0) throw new Error('instantâneo do staging vazio');
  const header = lines[0]!.split(',').map((h) => h.trim());
  if (header.join(',') !== HEADER.join(',')) {
    throw new Error(`cabeçalho do instantâneo do staging inválido: esperado "${HEADER.join(',')}"`);
  }
  return lines.slice(1).map((line, i) => {
    const parts = line.split(',').map((p) => p.trim());
    const [source_key, source_item_id, proposal_status] = parts;
    if (parts.length !== 3 || !source_key || !source_item_id || !proposal_status) {
      throw new Error(`instantâneo do staging: linha ${i + 2} mal formada`);
    }
    if (!/^[a-z0-9_]+$/.test(source_key)) throw new Error(`instantâneo do staging: source_key inválido na linha ${i + 2}`);
    if (!STATUSES.has(proposal_status)) throw new Error(`instantâneo do staging: estado desconhecido na linha ${i + 2}`);
    return { source_key, source_item_id, proposal_status };
  });
}

/** source_item_ids já em staging para uma fonte. */
export function stagedIdsForSource(rows: readonly StagingSnapshotRow[], sourceKey: string): Set<string> {
  return new Set(rows.filter((r) => r.source_key === sourceKey).map((r) => r.source_item_id));
}

/** Contagens por fonte e estado (ex.: { u3a_richmond: { pending_review: 133 } }). */
export function statusCountsBySource(rows: readonly StagingSnapshotRow[]): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const r of rows) {
    const bySource = (out[r.source_key] ??= {});
    bySource[r.proposal_status] = (bySource[r.proposal_status] ?? 0) + 1;
  }
  return out;
}
