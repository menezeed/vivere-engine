/**
 * Resultado de cada execução de ingestão para o Dashboard, sem migrações:
 * ingestion_runs não tem produto nem contagem de novas, por isso derivam-se
 * de activities_staging (created_at dentro da janela da execução, mesma fonte).
 *
 *   running    ainda a correr;
 *   failed     terminou com falha (distinto de "sem novidades");
 *   no_news    concluída sem actividades novas;
 *   new_items  concluída com N actividades novas.
 *
 * Fontes do produto: as que têm actividades nesse produto; execuções de outras
 * fontes (outros produtos) não entram no Dashboard do produto.
 */
export type RunOutcome = 'running' | 'failed' | 'no_news' | 'new_items';

export interface RunRow {
  source_key: string;
  status: string;
  started_at: string;
  finished_at: string | null;
  items_collected: number | null;
  items_errored: number | null;
}

export interface ActivityCreated { source_key: string; created_at: string }

export interface SourceSummary {
  source_key: string;
  last_status: string;
  last_run_at: string;
  last_run_items: number;
  last_run_errors: number;
  duration_ms: number | null;
  new_items: number;
  outcome: RunOutcome;
}

/** Folga da janela: as linhas são gravadas durante a execução; o relógio da BD pode divergir uns segundos. */
const BEFORE_MS = 60_000;
const AFTER_MS = 10 * 60_000;

export function runOutcome(run: RunRow, activities: readonly ActivityCreated[], now: Date): { new_items: number; outcome: RunOutcome } {
  const from = Date.parse(run.started_at) - BEFORE_MS;
  const to = (run.finished_at ? Date.parse(run.finished_at) : now.getTime()) + AFTER_MS;
  const new_items = activities.filter(a => a.source_key === run.source_key && Date.parse(a.created_at) >= from && Date.parse(a.created_at) <= to).length;
  if (run.status === 'running' && !run.finished_at) return { new_items, outcome: 'running' };
  if (run.status !== 'success') return { new_items, outcome: 'failed' };
  return { new_items, outcome: new_items > 0 ? 'new_items' : 'no_news' };
}

/** Última execução por fonte do produto (as mais recentes primeiro), com novas e resultado. */
export function summarizeSources(runs: readonly RunRow[], activities: readonly ActivityCreated[], now: Date): SourceSummary[] {
  const productSources = new Set(activities.map(a => a.source_key));
  const seen = new Set<string>();
  const out: SourceSummary[] = [];
  for (const run of runs) {
    if (seen.has(run.source_key)) continue;
    if (productSources.size > 0 && !productSources.has(run.source_key)) continue;
    seen.add(run.source_key);
    out.push({
      source_key: run.source_key,
      last_status: run.status,
      last_run_at: run.started_at,
      last_run_items: run.items_collected ?? 0,
      last_run_errors: run.items_errored ?? 0,
      duration_ms: run.finished_at && run.started_at ? Date.parse(run.finished_at) - Date.parse(run.started_at) : null,
      ...runOutcome(run, activities, now),
    });
  }
  return out;
}

export function newSince(activities: readonly ActivityCreated[], days: number, now: Date): number {
  const from = now.getTime() - days * 86_400_000;
  return activities.filter(a => Date.parse(a.created_at) >= from).length;
}
