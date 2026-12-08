/**
 * Triagem da fila (Admin). Espelho do contrato da Review API:
 * docs/operacao/CONTRATO-ELEGIBILIDADE-60PLUS.md §10. Só apresentação:
 * nada aqui aprova, rejeita nem promove.
 */
export type TriageGroup = 'ready' | 'attention' | 'not_eligible';

export interface Triage {
  group: TriageGroup | 'decided';
  reasons: string[];
  checks: string[];
  /** Venue proposto (associação segura); needs_approval = o venue ainda está por aprovar. */
  proposed_venue?: { id: string; name: string; status: string; needs_approval: boolean };
}

export type TriageCounts = Record<TriageGroup, number>;

export const TRIAGE_TABS: Array<{ value: TriageGroup; label: string; hint: string }> = [
  { value: 'ready', label: 'Prontas para aprovação', hint: '60+ confirmado, venue resolvido, horário e disponibilidade: só falta a decisão humana.' },
  { value: 'attention', label: 'Precisam de atenção', hint: '60+ por confirmar, venue por associar, dados ou condições em falta (ver os motivos).' },
  { value: 'not_eligible', label: 'Não elegíveis', hint: 'Não adequadas ao 60+, eventos expirados ou cancelados. As rejeitadas por revisão humana estão em "Rejeitadas".' },
];

export const TRIAGE_TONE: Record<Triage['group'], 'green' | 'yellow' | 'red' | 'gray'> = {
  ready: 'green', attention: 'yellow', not_eligible: 'red', decided: 'gray',
};

/** ?triage= do URL → grupo válido; qualquer outro valor → todos. */
export function parseTriageParam(raw: string | undefined): TriageGroup | undefined {
  return TRIAGE_TABS.some(t => t.value === raw) ? (raw as TriageGroup) : undefined;
}

/** Anterior e seguinte na página actual (navegação do painel de revisão). */
export function neighbours(ids: readonly string[], id: string | undefined): { prev: string | null; next: string | null; position: number | null } {
  const i = id ? ids.indexOf(id) : -1;
  if (i < 0) return { prev: null, next: null, position: null };
  return { prev: ids[i - 1] ?? null, next: ids[i + 1] ?? null, position: i + 1 };
}

/** Linha curta para a coluna da tabela: primeiro motivo (+N), ou a primeira verificação. */
export function triageSummary(t: Triage | undefined): string | null {
  if (!t || t.group === 'decided') return null;
  if (t.reasons.length) return t.reasons.length > 1 ? `${t.reasons[0]} (+${t.reasons.length - 1})` : t.reasons[0]!;
  return t.checks[0] ?? null;
}

export interface Occurrence { date: string; time: string | null; end_date: string | null; end_time: string | null }

/** Horário legível e compacto: primeiras N ocorrências e quantas faltam. */
export function scheduleLines(occ: readonly Occurrence[] | undefined, max = 3): { lines: string[]; more: number } {
  const list = occ ?? [];
  const lines = list.slice(0, max).map(o => {
    const time = o.time ? ` ${o.time}${o.end_time ? `–${o.end_time}` : ''}` : '';
    const until = o.end_date && o.end_date !== o.date ? ` até ${o.end_date}` : '';
    return `${o.date}${time}${until}`;
  });
  return { lines, more: Math.max(0, list.length - max) };
}
