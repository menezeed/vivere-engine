/**
 * Porta e relatório da execução semanal de Richmond no GitHub Actions
 * (04/12/2026). Funções PURAS sobre os ficheiros que o
 * scripts/run-richmond-weekly.ts já escreve; não lê a BD nem a rede.
 *
 * Porta do preflight (obrigatória antes de qualquer escrita):
 *   - envGuard aceitou o ambiente: environment=staging, project_ref e URL
 *     do staging (jvtcgomwbfojsttepcfc), nunca o da produção;
 *   - o preflight leu o staging com a chave (contagens numéricas), sem falhas
 *     e sem ingestion_runs em "running" (outra execução em curso).
 *
 * Ligação chave↔projecto. Uma chave sb_secret não tem o ref (o envGuard diz
 * "unverified"). A prova usada é a leitura: o cliente fala só com o URL do
 * staging, o gateway do Supabase rejeita (401) chaves de outro projecto, e o
 * schema staging só é legível pelo service_role (RLS service_role_all;
 * anon/authenticated sem USAGE, verificado a 04/12/2026). Logo, uma leitura
 * aceite de staging.* prova uma chave service_role do projecto do staging.
 * Se as leituras não tiverem corrido, a ligação fica NAO_CONFIRMADA.
 */
import { SUPABASE_PROJECT_REFS, supabaseUrlFor } from '../config/environments';
import type { CatalogDuplicateLevels, RunSummary } from './richmondWeeklyReport';
import type { StagingComparison } from './stagingCheckpoint';

export const STAGING_REF = SUPABASE_PROJECT_REFS.staging;

export interface PreflightFile {
  ambiente?: { environment?: string; project_ref?: string; url?: string; formato_da_chave?: string; ligacao_chave_projecto?: string };
  staging?: { linhas?: unknown; runs_em_running?: unknown; venues?: { linhas?: unknown } };
  falhas?: unknown;
}

export interface PreflightGate {
  readonly ok: boolean;
  readonly ligacao_chave_projecto: 'confirmada' | 'NAO_CONFIRMADA';
  readonly falhas: readonly string[];
}

export function preflightGate(pf: PreflightFile | null): PreflightGate {
  if (!pf) return { ok: false, ligacao_chave_projecto: 'NAO_CONFIRMADA', falhas: ['preflight.json em falta ou ilegível'] };
  const f: string[] = [];
  const a = pf.ambiente ?? {};
  if (a.environment !== 'staging') f.push(`ambiente "${a.environment ?? '?'}" não é staging`);
  if (a.project_ref !== STAGING_REF) f.push(`project_ref "${a.project_ref ?? '?'}" não é o do staging (${STAGING_REF})`);
  if (a.url !== supabaseUrlFor('staging')) f.push('URL efectivo não é o do staging');
  const read = typeof pf.staging?.linhas === 'number' && typeof pf.staging?.venues?.linhas === 'number';
  if (!read) f.push('o preflight não leu o staging com a chave');
  if (!Array.isArray(pf.staging?.runs_em_running)) f.push('runs em "running" não verificadas');
  else if (pf.staging.runs_em_running.length > 0) f.push(`execução em curso ou interrompida: ${pf.staging.runs_em_running.join(', ')}`);
  if (!Array.isArray(pf.falhas)) f.push('falhas do preflight não verificadas');
  else f.push(...pf.falhas.map(String));
  const bound = read && a.project_ref === STAGING_REF && a.url === supabaseUrlFor('staging');
  return { ok: f.length === 0, ligacao_chave_projecto: bound ? 'confirmada' : 'NAO_CONFIRMADA', falhas: f };
}

export interface CheckpointFile {
  cumprido?: boolean;
  falhas?: string[];
  comparacao?: StagingComparison;
  comparacao_venues?: StagingComparison;
}

export interface WeeklyRunReport {
  readonly modo: string;
  /** OK_FONTES_SELECCIONADAS: PASS só para as fontes executadas; as pendentes ficam listadas. */
  readonly resultado: 'OK' | 'OK_FONTES_SELECCIONADAS' | 'FALHOU';
  readonly fontes_pendentes: readonly string[];
  readonly ligacao_chave_projecto: PreflightGate['ligacao_chave_projecto'];
  readonly recolhidos: number | null;
  readonly novos: number | null;
  readonly novos_sao_previsao: boolean;
  readonly ja_em_staging: number | null;
  readonly duplicados_catalogo: number | null;
  readonly catalogo_verificado: boolean;
  /** Sinalização para revisão humana (nunca apaga nem rejeita): confirmados, prováveis, incertos, fontes não verificadas. */
  readonly catalogo_niveis: CatalogDuplicateLevels | null;
  readonly duplicados_staging: number | null;
  readonly pendentes: number | null;
  readonly venues_novos: number | null;
  readonly decisoes_humanas_alteradas: number | null;
  /** Fontes obrigatórias que falharam ou foram saltadas: a execução nunca é OK com alguma. */
  readonly fontes_com_falha: readonly string[];
  readonly erros: readonly string[];
}

/** Relatório compacto de uma execução: recolhidos, novos, duplicados, pendentes e erros. */
export function buildWeeklyRunReport(input: {
  modo: string; preflight: PreflightGate; resumo: RunSummary | null; checkpoint: CheckpointFile | null;
}): WeeklyRunReport {
  const { resumo, checkpoint: k } = input;
  const escrita = resumo?.modo === 'ESCRITA EM STAGING';
  const erros = [
    ...input.preflight.falhas.map((x) => `preflight: ${x}`),
    ...(input.modo === 'escrita' && input.preflight.ok && !resumo ? ['resumo.json em falta (a execução não terminou)'] : []),
    ...(resumo?.alertas ?? []).filter((x) => /FALHA/.test(x)),
    ...(escrita && !k ? ['checkpoint.json em falta'] : []),
    ...(k?.falhas ?? []).filter((x) => !(resumo?.alertas ?? []).includes(x)),
  ];
  const dupStaging = k?.comparacao && k.comparacao_venues ? k.comparacao.duplicated.length + k.comparacao_venues.duplicated.length : null;
  const changed = k?.comparacao ? k.comparacao.status_changed.length + k.comparacao.removed.length
    + (k.comparacao.eligibility_reviews_before === k.comparacao.eligibility_reviews_after ? 0 : 1) : null;
  const fontesComFalha = (resumo?.fontes ?? []).filter((x) => x.estado === 'falhou' || x.estado === 'saltada').map((x) => x.fonte);
  return {
    modo: input.modo,
    resultado: !(erros.length === 0 && fontesComFalha.length === 0 && (resumo ? !resumo.falhou : input.modo === 'preflight')) ? 'FALHOU'
      : (resumo?.fontes_pendentes ?? []).length > 0 ? 'OK_FONTES_SELECCIONADAS' : 'OK',
    fontes_pendentes: resumo?.fontes_pendentes ?? [],
    ligacao_chave_projecto: input.preflight.ligacao_chave_projecto,
    recolhidos: resumo?.totais.recolhidos ?? null,
    novos: resumo?.totais.novos ?? null,
    novos_sao_previsao: !!resumo && !escrita,
    ja_em_staging: resumo?.totais.ja_em_staging ?? null,
    duplicados_catalogo: resumo?.totais.duplicados_catalogo ?? null,
    catalogo_verificado: !!resumo && resumo.catalogo !== 'não verificado',
    catalogo_niveis: resumo?.duplicados_catalogo_niveis ?? null,
    duplicados_staging: dupStaging,
    pendentes: k?.comparacao?.pending_after ?? resumo?.totais.pending_review ?? null,
    venues_novos: k?.comparacao_venues?.added.length ?? null,
    decisoes_humanas_alteradas: changed,
    fontes_com_falha: fontesComFalha,
    erros,
  };
}

const show = (v: number | null) => (v === null ? '—' : String(v));

export function renderWeeklyRunReport(r: WeeklyRunReport): string {
  return [
    `## Richmond semanal — ${r.modo} — **${r.resultado}**${r.fontes_com_falha.length ? ` (parcial: falhou ${r.fontes_com_falha.join(', ')})` : ''}`,
    '',
    `Ligação chave↔projecto staging (${STAGING_REF}): **${r.ligacao_chave_projecto}**`,
    '',
    '| Recolhidos | Novos | Já em staging | Duplicados (catálogo) | Duplicados (staging) | Pendentes (pending_review) | Venues novos | Decisões humanas alteradas | Erros |',
    '|---|---|---|---|---|---|---|---|---|',
    `| ${show(r.recolhidos)} | ${show(r.novos)}${r.novos_sao_previsao ? ' (previsão)' : ''} | ${show(r.ja_em_staging)} | ${show(r.duplicados_catalogo)}${r.catalogo_verificado ? '' : ' (catálogo não verificado)'} | ${show(r.duplicados_staging)} | ${show(r.pendentes)} | ${show(r.venues_novos)} | ${show(r.decisoes_humanas_alteradas)} | ${r.erros.length} |`,
    '',
    ...(r.catalogo_niveis ? [`**Catálogo publicado** (só sinaliza para revisão humana; nada é apagado nem rejeitado): confirmados ${r.catalogo_niveis.confirmados} · prováveis ${r.catalogo_niveis.provaveis} · incertos ${r.catalogo_niveis.incertos} · não verificadas: ${r.catalogo_niveis.fontes_nao_verificadas.join(', ') || 'nenhuma'}`, ''] : []),
    ...(r.fontes_pendentes.length ? [`**PENDENTE (não executada nesta execução):** ${r.fontes_pendentes.join(', ')}. O resultado só vale para as fontes seleccionadas; as linhas já em staging destas fontes não foram tocadas.`, ''] : []),
    ...(r.fontes_com_falha.length ? [`**Fontes com falha:** ${r.fontes_com_falha.join(', ')}. As outras fontes correram; as linhas já em staging destas fontes não foram tocadas.`, ''] : []),
    ...(r.erros.length ? ['**Erros**', ...r.erros.map((e) => `- ${e}`), ''] : []),
    'Nada foi aprovado, promovido ou publicado. A produção não é tocada (envGuard).',
    '',
  ].join('\n');
}
