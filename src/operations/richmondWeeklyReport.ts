/**
 * Relatório por execução da recolha semanal de Richmond (04/12/2026).
 *
 * Funções PURAS: recebem os relatórios JSON que os scripts já escrevem
 * (ingest-u3a, ingest-fish, ingest-curated) e o estado do staging, e
 * devolvem uma linha por fonte com: recolhidos, novos, já em staging,
 * duplicados do catálogo, retidos, excluídos, elegibilidade e
 * pending_review, mais os alertas que fazem a execução falhar.
 *
 * Não lê ficheiros, não fala com a BD e não publica nada.
 */
import { statusCountsBySource, type StagingSnapshotRow } from '../persistence/stagingSnapshot';

/** 'excluido' = passo não seleccionado nesta execução (--fontes): fonte PENDENTE, nunca sucesso. */
export type StepStatus = 'ok' | 'falhou' | 'saltado' | 'excluido';

export interface StepResult {
  readonly step: 'u3a' | 'fish-preview' | 'fish' | 'curadoria';
  readonly status: StepStatus;
  readonly exit_code: number | null;
  readonly error?: string;
}

export interface SourceLine {
  readonly fonte: string;
  readonly estado: 'ok' | 'falhou' | 'bloqueada (termos)' | 'saltada' | 'pendente (não seleccionada)';
  readonly recolhidos: number | null;
  readonly novos: number | null;
  readonly novos_sao_previsao: boolean;
  readonly ja_em_staging: number | null;
  readonly duplicados_catalogo: number | 'não verificado' | null;
  readonly retidos_por_catalogo: number | null;
  readonly excluidos: number | null;
  readonly elegibilidade: Record<string, number> | null;
  readonly pending_review: number | null;
}

export interface RunSummary {
  readonly gerado_em: string;
  readonly modo: 'DRY-RUN' | 'ESCRITA EM STAGING';
  readonly estado_staging: string;
  readonly catalogo: string;
  readonly passos: readonly StepResult[];
  readonly fontes: readonly SourceLine[];
  readonly totais: { recolhidos: number; novos: number; ja_em_staging: number; duplicados_catalogo: number; pending_review: number | null };
  /**
   * Deduplicação contra o catálogo publicado, por candidato (melhor nível):
   * confirmados, prováveis, incertos (só título) e as fontes cujo catálogo NÃO foi
   * verificado. Só sinaliza: nada é apagado nem rejeitado automaticamente.
   */
  readonly duplicados_catalogo_niveis: CatalogDuplicateLevels;
  readonly alertas: readonly string[];
  readonly falhou: boolean;
  /** Fontes não executadas nesta execução (--fontes): o resultado só vale para as seleccionadas. */
  readonly fontes_pendentes: readonly string[];
}

export interface CatalogDuplicateLevels {
  readonly confirmados: number;
  readonly provaveis: number;
  readonly incertos: number;
  readonly fontes_nao_verificadas: readonly string[];
}

const LEVEL_RANK: Record<string, number> = { confirmado: 3, provavel: 2, so_titulo: 1 };

/** Melhor nível por candidato (novo_id), somado entre fontes. */
export function catalogDuplicateLevels(groups: ReadonlyArray<{ fonte: string; lines: readonly CatalogDuplicateLine[] | null }>): CatalogDuplicateLevels {
  const best = new Map<string, number>();
  const unchecked: string[] = [];
  for (const g of groups) {
    if (g.lines === null) { unchecked.push(g.fonte); continue; }
    for (const l of g.lines) {
      const k = `${g.fonte}|${l.novo_id}`;
      best.set(k, Math.max(best.get(k) ?? 0, LEVEL_RANK[l.nivel] ?? 0));
    }
  }
  const n = (r: number) => [...best.values()].filter((v) => v === r).length;
  return { confirmados: n(3), provaveis: n(2), incertos: n(1), fontes_nao_verificadas: unchecked };
}

/* Formas mínimas dos relatórios (só os campos usados). */
/** Linha de catalogDuplicateReport(). */
export interface CatalogDuplicateLine { nivel: string; novo_id: string }

/** Séries distintas com duplicado confirmado/provável (so_titulo não conta, como no ingest-fish). */
export function blockingDuplicateCount(lines: readonly CatalogDuplicateLine[]): number {
  return new Set(lines.filter((l) => l.nivel !== 'so_titulo').map((l) => l.novo_id)).size;
}
export interface U3aReport {
  dry_run: boolean;
  activity_summary: {
    rawItemsCollected: number; stagedItems: number; skippedExistingItems?: number; rawItemsErrored: number;
    /** Itens já em staging que mudaram na fonte (só reporte; não actualizados). */
    changedAtSourceItems?: number;
    changedAtSource?: Array<{ source_item_id: string; fields: string[] }>;
    /** Pendentes que a fonte já não traz (só reporte; não rejeitadas). */
    missingAtSource?: { gone: number; excluded: number; examples: Array<{ source_item_id: string; reason: string }> };
    missingAtSourceNotChecked?: string;
  };
  catalog_duplicates: CatalogDuplicateLine[] | string;
  activities: Array<{ source_item_id: string }>;
}
export interface FishReport {
  escrita_efetuada: boolean;
  linhas_gravadas: number | null;
  contagens: {
    series_no_snapshot: number; fundidas?: number; fora_da_insercao: number; a_inserir: number; ja_existentes_saltadas: number;
    proposta_elegibilidade: Record<string, number>; duplicados_catalogo_publicado: number | string; retidas_por_duplicar_catalogo: number;
  };
  duplicados_em_staging_apos_escrita: string[];
  /** Linhas de catalogDuplicateReport() (todas as séries do snapshot). */
  duplicados_catalogo_publicado?: CatalogDuplicateLine[];
}
export interface CuratedReport {
  linhas_gravadas: number;
  proposta_elegibilidade: Record<string, number>;
  catalogo_publicado: unknown;
  duplicados_catalogo_publicado: CatalogDuplicateLine[];
  retidas_por_duplicar_catalogo: Array<{ source_item_id: string }>;
  fora_da_insercao: unknown[];
  por_fonte: Record<string, { a_inserir: number; ja_existentes_saltadas: number; resultado_escrita: { stagedItems?: number } | null }>;
  duplicados_em_staging_apos_escrita: string[];
}

export interface SummaryInput {
  readonly now: string;
  readonly apply: boolean;
  readonly steps: readonly StepResult[];
  readonly u3a: U3aReport | null;
  readonly fish: FishReport | null;
  readonly curated: CuratedReport | null;
  /** Classificação auditada da u3a por source_item_id (dataset richmond-u3a-60plus.v1.json). */
  readonly u3aAudit: ReadonlyMap<string, string>;
  /** Organizações da curadoria com reuse_basis = blocked_terms (ex.: age_uk_richmond). */
  readonly blockedOrganisations: readonly string[];
  /** Estado do staging DEPOIS da execução (escrita) ou o instantâneo (dry-run); null = desconhecido. */
  readonly staging: readonly StagingSnapshotRow[] | null;
  readonly stagingLabel: string;
  readonly catalogLabel: string | null;
  /** Alertas externos (ex.: checkpoint antes/depois da escrita). Os "FALHA …" fazem falhar. */
  readonly extraAlerts?: readonly string[];
}

const U3A = 'u3a_richmond';
const FISH = 'fish_neighbourhood_care';

function stepOf(steps: readonly StepResult[], step: StepResult['step']): StepResult | undefined {
  return steps.find((s) => s.step === step);
}

function countBy(values: Iterable<string>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const v of values) out[v] = (out[v] ?? 0) + 1;
  return out;
}

export function buildRunSummary(input: SummaryInput): RunSummary {
  const statusBySource = input.staging ? statusCountsBySource(input.staging) : null;
  const pending = (source: string, predictedNew: number | null): number | null => {
    if (!statusBySource) return null;
    const now = statusBySource[source]?.['pending_review'] ?? 0;
    // Em dry-run o instantâneo é ANTES da execução: soma a previsão de novos.
    return input.apply ? now : now + (predictedNew ?? 0);
  };
  const fontes: SourceLine[] = [];
  const alertas: string[] = [];

  // u3a
  const u3aStep = stepOf(input.steps, 'u3a');
  if (input.u3a && u3aStep?.status === 'ok') {
    const s = input.u3a.activity_summary;
    const ids = input.u3a.activities.map((a) => a.source_item_id);
    const dup = Array.isArray(input.u3a.catalog_duplicates) ? blockingDuplicateCount(input.u3a.catalog_duplicates) : 'não verificado' as const;
    fontes.push({
      fonte: U3A, estado: 'ok', recolhidos: s.rawItemsCollected, novos: s.stagedItems, novos_sao_previsao: !input.apply,
      ja_em_staging: s.skippedExistingItems ?? null, duplicados_catalogo: dup, retidos_por_catalogo: 0,
      excluidos: s.rawItemsErrored,
      elegibilidade: countBy(ids.map((id) => input.u3aAudit.get(id) ?? 'sem_auditoria')),
      pending_review: pending(U3A, s.stagedItems),
    });
    if (s.skippedExistingItems === undefined && !input.apply) alertas.push('u3a: estado do staging não verificado (dry-run sem instantâneo)');
    // Informativo (não começa por FALHA): a execução não falha; a revisão humana decide se actualiza.
    if (s.changedAtSourceItems && s.changedAtSourceItems > 0) {
      const ex = (s.changedAtSource ?? []).slice(0, 5).map((c) => `${c.source_item_id} (${c.fields.join(', ')})`).join('; ');
      alertas.push(`MUDANÇAS NA FONTE u3a: ${s.changedAtSourceItems} actividade(s) já em staging mudaram e NÃO foram actualizadas; rever${ex ? `: ${ex}` : ''}`);
    }
    const miss = s.missingAtSource;
    if (miss && miss.gone + miss.excluded > 0) {
      const ex = miss.examples.slice(0, 5).map((m) => `${m.source_item_id} (${m.reason})`).join('; ');
      alertas.push(`JÁ NÃO ESTÃO NA FONTE u3a: ${miss.gone} pendente(s) removida(s) e ${miss.excluded} agora excluída(s) pelo colector; NÃO foram rejeitadas (decisão humana)${ex ? `: ${ex}` : ''}`);
    }
  } else {
    fontes.push(failedLine(U3A, u3aStep, pending(U3A, 0)));
  }

  // FiSH
  const fishStep = stepOf(input.steps, 'fish');
  if (input.fish && fishStep?.status === 'ok') {
    const c = input.fish.contagens;
    const novos = input.apply ? (input.fish.linhas_gravadas ?? 0) : c.a_inserir;
    fontes.push({
      fonte: FISH, estado: 'ok', recolhidos: c.series_no_snapshot, novos, novos_sao_previsao: !input.apply,
      ja_em_staging: c.ja_existentes_saltadas,
      duplicados_catalogo: typeof c.duplicados_catalogo_publicado === 'number' ? c.duplicados_catalogo_publicado : 'não verificado',
      // Excluídos = fora de âmbito + fundidas noutra série: recolhidos = novos + já em staging + retidos + excluídos.
      retidos_por_catalogo: c.retidas_por_duplicar_catalogo, excluidos: c.fora_da_insercao + (c.fundidas ?? 0),
      elegibilidade: c.proposta_elegibilidade, pending_review: pending(FISH, novos),
    });
    if (input.fish.duplicados_em_staging_apos_escrita.length > 0) {
      alertas.push(`FALHA fish: duplicados em staging depois da escrita: ${input.fish.duplicados_em_staging_apos_escrita.join(', ')}`);
    }
  } else {
    const prev = stepOf(input.steps, 'fish-preview');
    fontes.push(failedLine(FISH, fishStep?.status === 'saltado' && prev?.status === 'falhou' ? prev : fishStep, pending(FISH, 0)));
  }

  // Curadoria (uma linha por fonte; a elegibilidade e os duplicados do catálogo são do conjunto)
  const curStep = stepOf(input.steps, 'curadoria');
  if (input.curated && curStep?.status === 'ok') {
    const heldIds = new Set(input.curated.retidas_por_duplicar_catalogo.map((h) => h.source_item_id));
    const checked = typeof input.curated.catalogo_publicado !== 'string';
    for (const [source, v] of Object.entries(input.curated.por_fonte)) {
      const novos = input.apply ? (v.resultado_escrita?.stagedItems ?? 0) : v.a_inserir;
      fontes.push({
        fonte: source, estado: 'ok', recolhidos: null, novos, novos_sao_previsao: !input.apply,
        ja_em_staging: v.ja_existentes_saltadas, duplicados_catalogo: checked ? null : 'não verificado',
        retidos_por_catalogo: null, excluidos: null, elegibilidade: null, pending_review: pending(source, novos),
      });
    }
    fontes.push({
      fonte: 'curadoria (total)', estado: 'ok', recolhidos: null,
      novos: Object.values(input.curated.por_fonte).reduce((n, v) => n + (input.apply ? (v.resultado_escrita?.stagedItems ?? 0) : v.a_inserir), 0),
      novos_sao_previsao: !input.apply, ja_em_staging: Object.values(input.curated.por_fonte).reduce((n, v) => n + v.ja_existentes_saltadas, 0),
      duplicados_catalogo: checked ? blockingDuplicateCount(input.curated.duplicados_catalogo_publicado) : 'não verificado',
      retidos_por_catalogo: heldIds.size, excluidos: input.curated.fora_da_insercao.length,
      elegibilidade: input.curated.proposta_elegibilidade, pending_review: null,
    });
    if (input.curated.duplicados_em_staging_apos_escrita.length > 0) {
      alertas.push(`FALHA curadoria: duplicados em staging depois da escrita: ${input.curated.duplicados_em_staging_apos_escrita.join(', ')}`);
    }
  } else {
    // Sem a curadoria, o pending_review das suas fontes (tudo o que não é u3a nem FiSH) continua a contar.
    const others = statusBySource ? Object.entries(statusBySource).filter(([k]) => k !== U3A && k !== FISH).reduce((n, [, v]) => n + (v['pending_review'] ?? 0), 0) : null;
    fontes.push(failedLine('curadoria', curStep, others));
  }
  for (const org of input.blockedOrganisations) {
    fontes.push({
      fonte: org, estado: 'bloqueada (termos)', recolhidos: 0, novos: 0, novos_sao_previsao: false, ja_em_staging: null,
      duplicados_catalogo: null, retidos_por_catalogo: null, excluidos: null, elegibilidade: null, pending_review: null,
    });
  }

  const pendentes = fontes.filter((f) => f.estado === 'pendente (não seleccionada)').map((f) => f.fonte);
  if (pendentes.length) alertas.push(`PENDENTE: ${pendentes.join(', ')} não executada(s) nesta execução; o resultado só vale para as fontes seleccionadas`);
  for (const s of input.steps) if (s.status === 'falhou') alertas.push(`FALHA no passo ${s.step}${s.error ? `: ${s.error}` : ''}`);
  alertas.push(...(input.extraAlerts ?? []));
  if (!input.catalogLabel) alertas.push('catálogo publicado não verificado (sem --catalog): duplicados contra a produção não detectados');

  const real = fontes.filter((f) => f.fonte !== 'curadoria (total)');
  const sum = (pick: (f: SourceLine) => number | null | string) =>
    real.reduce((n, f) => { const v = pick(f); return n + (typeof v === 'number' ? v : 0); }, 0);
  const pendingTotal = statusBySource ? sum((f) => f.pending_review) : null;

  return {
    gerado_em: input.now,
    modo: input.apply ? 'ESCRITA EM STAGING' : 'DRY-RUN',
    estado_staging: input.stagingLabel,
    catalogo: input.catalogLabel ?? 'não verificado',
    passos: input.steps,
    fontes,
    totais: {
      recolhidos: sum((f) => f.recolhidos), novos: sum((f) => f.novos), ja_em_staging: sum((f) => f.ja_em_staging),
      duplicados_catalogo: sum((f) => f.duplicados_catalogo)
        + (typeof fontes.find((f) => f.fonte === 'curadoria (total)')?.duplicados_catalogo === 'number'
          ? (fontes.find((f) => f.fonte === 'curadoria (total)')!.duplicados_catalogo as number) : 0),
      pending_review: pendingTotal,
    },
    alertas,
    falhou: alertas.some((a) => a.startsWith('FALHA')),
    fontes_pendentes: pendentes,
    duplicados_catalogo_niveis: catalogDuplicateLevels([
      ...(input.u3a && stepOf(input.steps, 'u3a')?.status === 'ok' ? [{ fonte: U3A, lines: Array.isArray(input.u3a.catalog_duplicates) ? input.u3a.catalog_duplicates : null }] : []),
      ...(input.fish && stepOf(input.steps, 'fish')?.status === 'ok' ? [{ fonte: FISH, lines: typeof input.fish.contagens.duplicados_catalogo_publicado === 'number' ? input.fish.duplicados_catalogo_publicado ?? [] : null }] : []),
      ...(input.curated && stepOf(input.steps, 'curadoria')?.status === 'ok' ? [{ fonte: 'curadoria', lines: typeof input.curated.catalogo_publicado !== 'string' && input.curated.catalogo_publicado !== null ? input.curated.duplicados_catalogo_publicado : null }] : []),
    ]),
  };
}

/**
 * Fonte que falhou: sem números da execução, mas o pending_review que JÁ está
 * em staging continua a contar (as linhas não são tocadas), para o total não
 * esconder linhas existentes (ex.: FiSH com HTTP 403 → 148, não 137).
 */
function failedLine(fonte: string, step: StepResult | undefined, pendingNow: number | null = null): SourceLine {
  return {
    fonte, estado: step?.status === 'excluido' ? 'pendente (não seleccionada)' : step?.status === 'saltado' ? 'saltada' : 'falhou', recolhidos: null, novos: null, novos_sao_previsao: false,
    ja_em_staging: null, duplicados_catalogo: null, retidos_por_catalogo: null, excluidos: null, elegibilidade: null, pending_review: pendingNow,
  };
}

const cell = (v: unknown): string => (v === null || v === undefined ? '—' : typeof v === 'object' ? Object.entries(v as Record<string, number>).map(([k, n]) => `${k} ${n}`).join(', ') : String(v));

/** Relatório legível (Markdown) para anexar à revisão humana. */
export function renderRunSummaryMarkdown(s: RunSummary): string {
  const lines = [
    `# Richmond — execução ${s.modo} (${s.gerado_em})`,
    '',
    `- Estado do staging: ${s.estado_staging}`,
    `- Catálogo publicado: ${s.catalogo}`,
    `- Resultado: **${s.falhou ? 'FALHOU' : s.fontes_pendentes.length ? `OK só para as fontes seleccionadas; PENDENTE: ${s.fontes_pendentes.join(', ')}` : 'OK'}**${s.modo === 'DRY-RUN' ? ' (nada foi gravado; "novos" é uma previsão)' : ''}`,
    '',
    '| Fonte | Estado | Recolhidos | Novos | Já em staging | Dup. catálogo | Retidos | Excluídos | Elegibilidade | pending_review |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...s.fontes.map((f) => `| ${f.fonte} | ${f.estado} | ${cell(f.recolhidos)} | ${cell(f.novos)} | ${cell(f.ja_em_staging)} | ${cell(f.duplicados_catalogo)} | ${cell(f.retidos_por_catalogo)} | ${cell(f.excluidos)} | ${cell(f.elegibilidade)} | ${cell(f.pending_review)} |`),
    '',
    `Totais: recolhidos ${s.totais.recolhidos}, novos ${s.totais.novos}, já em staging ${s.totais.ja_em_staging}, duplicados do catálogo ${s.totais.duplicados_catalogo}, pending_review ${cell(s.totais.pending_review)}.`,
    `Catálogo publicado (candidatos sinalizados para revisão humana; nada é apagado nem rejeitado): confirmados ${s.duplicados_catalogo_niveis.confirmados}, prováveis ${s.duplicados_catalogo_niveis.provaveis}, incertos ${s.duplicados_catalogo_niveis.incertos}, fontes não verificadas: ${s.duplicados_catalogo_niveis.fontes_nao_verificadas.join(', ') || 'nenhuma'}.`,
    '',
    '## Passos',
    ...s.passos.map((p) => `- ${p.step}: ${p.status}${p.exit_code !== null ? ` (código ${p.exit_code})` : ''}${p.error ? ` — ${p.error}` : ''}`),
    '',
    '## Alertas',
    ...(s.alertas.length ? s.alertas.map((a) => `- ${a}`) : ['- nenhum']),
    '',
    'Nada foi aprovado, promovido ou publicado. Tudo o que entrou fica em pending_review para revisão humana.',
  ];
  return lines.join('\n') + '\n';
}
