/**
 * Leituras de estado do staging partilhadas pela ingestão (só escrita real).
 * Origem: FiSH (só --apply). Desde 04/12/2026 usadas também pelo
 * IngestionOrchestrator (u3a e regiões WordPress), para que reexecuções não
 * criem linhas novas em activities_staging para itens que já lá estão.
 *
 * Codex r0, achado 2: as leituras são LIMITADAS às séries do plano (nunca a
 * fonte inteira), com limite explícito e falha se o limite for atingido —
 * não há corte silencioso por paginação. A concorrência é tratada por:
 *   1. recusa se já houver um ingestion_run "running" desta fonte;
 *   2. verificação depois da escrita: uma série com mais de uma linha em
 *      activities_staging falha a execução (exit 1) com a lista.
 * Resíduo: sem um índice único (fonte, série, produto) na BD, dois --apply
 * lançados no mesmo segundo ainda podem duplicar; a verificação 2 detecta-o.
 * O índice único é uma migração e precisa de autorização do PO.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { RawActivityItem } from '../types/RawActivityItem';

export const READ_LIMIT = 1000;
/** Nº máximo de ids por leitura (`in` no URL do PostgREST). */
export const ID_CHUNK = 100;

/*
 * Sem leitura de public.sources: o role do Engine (service_role) não tem
 * privilégios em public.sources/products por desenho (migração 0019, menor
 * privilégio). A existência da fonte é garantida pela FK de
 * staging.ingestion_runs.source_key: sem a fonte, o primeiro INSERT (a run)
 * falha e nada é gravado.
 */

export async function assertNoRunningRun(db: SupabaseClient, sourceKey: string): Promise<void> {
  const r = await db.schema('staging').from('ingestion_runs').select('id').eq('source_key', sourceKey).eq('status', 'running').limit(1);
  if (r.error) throw new Error(`leitura de ingestion_runs: ${r.error.message}`);
  if ((r.data ?? []).length > 0) throw new Error(`RECUSA: já existe um ingestion_run "running" para ${sourceKey} (outra execução em curso ou interrompida). Verificar antes de repetir.`);
}

/**
 * Leitura completa ou recusa (Codex r1, achado 2): a contagem exacta do
 * servidor tem de bater com as linhas recebidas. Um limite do servidor
 * menor que READ_LIMIT (corte silencioso) é detectado aqui.
 */
export function assertComplete(table: string, count: number | null | undefined, received: number): void {
  if (typeof count !== 'number') throw new Error(`RECUSA: ${table} sem contagem exacta — leitura não verificável`);
  if (count !== received || received >= READ_LIMIT) {
    throw new Error(`RECUSA: leitura incompleta de ${table} (${received} de ${count}) — verificar antes de continuar`);
  }
}

/**
 * Nº de linhas em activities_staging (produto) por source_item_id da fonte.
 * Lê em blocos de ID_CHUNK ids; cada bloco tem de vir completo (assertComplete).
 * Um raw sem linha em activities_staging conta 0 (o item é reinserido).
 */
export async function stagedCountsBySeries(
  db: SupabaseClient, sourceKey: string, productKey: string, seriesIds: readonly string[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>(seriesIds.map(id => [id, 0]));
  const unique = [...new Set(seriesIds)];
  for (let i = 0; i < unique.length; i += ID_CHUNK) {
    const chunk = unique.slice(i, i + ID_CHUNK);
    const raw = await db.schema('staging').from('raw_activity_items').select('id, source_item_id', { count: 'exact' })
      .eq('source_key', sourceKey).in('source_item_id', chunk).limit(READ_LIMIT);
    if (raw.error) throw new Error(`leitura de raw_activity_items: ${raw.error.message}`);
    const rows = (raw.data ?? []) as Array<{ id: string; source_item_id: string }>;
    assertComplete('raw_activity_items', raw.count, rows.length);
    if (rows.length === 0) continue;
    const staged = await db.schema('staging').from('activities_staging').select('raw_activity_item_id', { count: 'exact' })
      .eq('product_key', productKey).in('raw_activity_item_id', rows.map(r => r.id)).limit(READ_LIMIT);
    if (staged.error) throw new Error(`leitura de activities_staging: ${staged.error.message}`);
    assertComplete('activities_staging', staged.count, (staged.data ?? []).length);
    const seriesByRaw = new Map(rows.map(r => [r.id, r.source_item_id]));
    for (const s2 of (staged.data ?? []) as Array<{ raw_activity_item_id: string }>) {
      const id = seriesByRaw.get(s2.raw_activity_item_id);
      if (id !== undefined) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return counts;
}

/** Separa os itens a inserir dos que já existem em staging (por source_item_id). */
export function splitByExisting<T extends Pick<RawActivityItem, 'source_item_id'>>(items: readonly T[], existing: ReadonlySet<string>): { insert: T[]; skip: string[] } {
  return { insert: items.filter(i => !existing.has(i.source_item_id)), skip: items.filter(i => existing.has(i.source_item_id)).map(i => i.source_item_id) };
}

/**
 * Estado actual de activities_staging de um produto, por fonte (04/12/2026):
 * SÓ LEITURA, paginado, com contagem exacta. Serve o relatório da execução
 * semanal (pending_review por fonte) e gera o instantâneo para a simulação
 * da semana seguinte (stagingSnapshot.ts).
 */
export async function stagingRowsForProduct(
  db: SupabaseClient, productKey: string,
): Promise<Array<{ source_key: string; source_item_id: string; proposal_status: string }>> {
  const staged: Array<{ raw_activity_item_id: string; proposal_status: string }> = [];
  for (let from = 0; ; from += READ_LIMIT) {
    const r = await db.schema('staging').from('activities_staging').select('raw_activity_item_id, proposal_status', { count: 'exact' })
      .eq('product_key', productKey).order('raw_activity_item_id').range(from, from + READ_LIMIT - 1);
    if (r.error) throw new Error(`leitura de activities_staging: ${r.error.message}`);
    if (typeof r.count !== 'number') throw new Error('RECUSA: activities_staging sem contagem exacta — leitura não verificável');
    const page = (r.data ?? []) as Array<{ raw_activity_item_id: string; proposal_status: string }>;
    staged.push(...page);
    if (page.length === 0 || staged.length >= r.count) {
      if (staged.length !== r.count) throw new Error(`RECUSA: leitura incompleta de activities_staging (${staged.length} de ${r.count})`);
      break;
    }
  }
  const rawIds = [...new Set(staged.map(s => s.raw_activity_item_id))];
  const rawById = new Map<string, { source_key: string; source_item_id: string }>();
  for (let i = 0; i < rawIds.length; i += ID_CHUNK) {
    const chunk = rawIds.slice(i, i + ID_CHUNK);
    const raw = await db.schema('staging').from('raw_activity_items').select('id, source_key, source_item_id', { count: 'exact' })
      .in('id', chunk).limit(READ_LIMIT);
    if (raw.error) throw new Error(`leitura de raw_activity_items: ${raw.error.message}`);
    const rows = (raw.data ?? []) as Array<{ id: string; source_key: string; source_item_id: string }>;
    assertComplete('raw_activity_items', raw.count, rows.length);
    for (const r of rows) rawById.set(r.id, { source_key: r.source_key, source_item_id: r.source_item_id });
  }
  return staged.map(s => {
    const raw = rawById.get(s.raw_activity_item_id);
    if (!raw) throw new Error('RECUSA: activities_staging aponta para raw_activity_items em falta');
    return { ...raw, proposal_status: s.proposal_status };
  });
}

/** Nº de revisões humanas de elegibilidade (0033), SÓ LEITURA, contagem exacta sem trazer linhas. */
export async function eligibilityReviewCount(db: SupabaseClient): Promise<number> {
  const r = await db.schema('staging').from('activity_eligibility_reviews').select('id', { count: 'exact', head: true });
  if (r.error) throw new Error(`leitura de activity_eligibility_reviews: ${r.error.message}`);
  if (typeof r.count !== 'number') throw new Error('RECUSA: activity_eligibility_reviews sem contagem exacta');
  return r.count;
}

/** Fontes (de entre as dadas) com ingestion_runs em "running". SÓ LEITURA. */
export async function runningRunSources(db: SupabaseClient, sourceKeys: readonly string[]): Promise<string[]> {
  const r = await db.schema('staging').from('ingestion_runs').select('source_key').eq('status', 'running').in('source_key', [...sourceKeys]).limit(READ_LIMIT);
  if (r.error) throw new Error(`leitura de ingestion_runs: ${r.error.message}`);
  return [...new Set(((r.data ?? []) as Array<{ source_key: string }>).map(x => x.source_key))].sort();
}

/**
 * Nº de linhas em venues_staging por source_item_id (mesma fonte e produto).
 * SÓ LEITURA, por blocos de ID_CHUNK, completa ou erro. venues_staging tem
 * source_key/source_item_id próprios (não é preciso passar por raw_venue_items).
 */
export async function stagedVenueCountsBySourceItem(
  db: SupabaseClient, sourceKey: string, productKey: string, sourceItemIds: readonly string[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>(sourceItemIds.map(id => [id, 0]));
  const unique = [...new Set(sourceItemIds)];
  for (let i = 0; i < unique.length; i += ID_CHUNK) {
    const chunk = unique.slice(i, i + ID_CHUNK);
    const r = await db.schema('staging').from('venues_staging').select('source_item_id', { count: 'exact' })
      .eq('source_key', sourceKey).eq('product_key', productKey).in('source_item_id', chunk).limit(READ_LIMIT);
    if (r.error) throw new Error(`leitura de venues_staging: ${r.error.message}`);
    const rows = (r.data ?? []) as Array<{ source_item_id: string }>;
    assertComplete('venues_staging', r.count, rows.length);
    for (const row of rows) counts.set(row.source_item_id, (counts.get(row.source_item_id) ?? 0) + 1);
  }
  return counts;
}

/** Venues do produto em venues_staging (fonte, item, estado). SÓ LEITURA, paginado. */
export async function stagingVenueRowsForProduct(
  db: SupabaseClient, productKey: string,
): Promise<Array<{ source_key: string; source_item_id: string; proposal_status: string }>> {
  const out: Array<{ source_key: string; source_item_id: string; proposal_status: string }> = [];
  for (let from = 0; ; from += READ_LIMIT) {
    const r = await db.schema('staging').from('venues_staging').select('source_key, source_item_id, proposal_status', { count: 'exact' })
      .eq('product_key', productKey).order('id').range(from, from + READ_LIMIT - 1);
    if (r.error) throw new Error(`leitura de venues_staging: ${r.error.message}`);
    if (typeof r.count !== 'number') throw new Error('RECUSA: venues_staging sem contagem exacta — leitura não verificável');
    const page = (r.data ?? []) as Array<{ source_key: string; source_item_id: string; proposal_status: string }>;
    out.push(...page);
    if (page.length === 0 || out.length >= r.count) {
      if (out.length !== r.count) throw new Error(`RECUSA: leitura incompleta de venues_staging (${out.length} de ${r.count})`);
      return out;
    }
  }
}
