export interface SourceStatus {
  source_key: string;
  last_status: string;
  last_run_at: string;
  last_run_items: number;
  last_run_errors: number;
  duration_ms: number | null;
  /** Actividades novas desta execução (mesma fonte, janela da execução). */
  new_items?: number;
  /** running | failed | no_news | new_items — "sem novidades" não é falha. */
  outcome?: RunOutcome;
}

export type RunOutcome = 'running' | 'failed' | 'no_news' | 'new_items';

/** Rótulo e tom do resultado de uma execução (Dashboard). */
export function outcomeLabel(outcome: RunOutcome | null | undefined, newItems: number | null | undefined): { label: string; tone: 'green' | 'gray' | 'red' | 'yellow' } | null {
  switch (outcome) {
    case 'new_items': return { label: `${newItems ?? 0} nova${newItems === 1 ? '' : 's'}`, tone: 'green' };
    case 'no_news':   return { label: 'concluída sem novidades', tone: 'gray' };
    case 'failed':    return { label: 'falhou', tone: 'red' };
    case 'running':   return { label: 'a correr', tone: 'yellow' };
    default:          return null;
  }
}

export interface PlatformStats {
  venues: {
    pending_review: number;
    approved: number;
    rejected: number;
    promoted: number;
    total: number;
  };
  activities: {
    pending_review: number;
    approved: number;
    rejected: number;
    promoted: number;
    total: number;
    unresolved_venue: number;
    new_last_7_days?: number;
  };
  ingestion: {
    last_run_at: string | null;
    last_run_source: string | null;
    last_run_items: number | null;
    last_run_status: string | null;
    last_run_outcome?: RunOutcome | null;
    last_run_new_items?: number | null;
    runs_this_month: number;
    by_source: SourceStatus[];
  };
  budget: {
    monthly_limit_usd: number;
    estimated_spent_usd: number;
    estimated_remaining_usd: number;
    usage_pct: number;
    alert: boolean;
  };
}

export interface IngestionRun {
  id: string;
  source_key: string;
  status: 'running' | 'success' | 'failed' | 'partial';
  items_collected: number;
  items_errored: number;
  started_at: string;
  finished_at: string | null;
}
