/**
 * Instantâneo do CATÁLOGO PUBLICADO para a deduplicação semanal (05/12/2026).
 *
 * Reutiliza a CatalogSource só de leitura (PostgrestCatalogSource: só GET,
 * chave publishable/anon validada em catalogConfig, colunas em allowlist).
 * As políticas públicas da produção dão SELECT a activities e venues
 * ("Leitura pública …", 0020), por isso NÃO é precisa nenhuma credencial
 * privilegiada nem service_role de produção.
 *
 * Saída: JSON no formato que parsePublishedSnapshot() já lê (catalogDuplicates.ts),
 * com venue.address para o código postal. Actividades arquivadas ficam de fora.
 * Paginação até ao fim, com tecto e falha explícita (nunca corta em silêncio).
 */
import type { CatalogActivity, CatalogSource, CatalogVenue } from './catalogTypes';

export interface PublishedSnapshotItem {
  id: string;
  title: string;
  source_key: string | null;
  product_key: string | null;
  engine_activity_id: string | null;
  recurrence_days: string[] | null;
  recurrence_time: string | null;
  url: string | null;
  venue: { name: string; address: string | null } | null;
}

export interface PublishedSnapshot {
  gerado_em: string;
  acesso: 'PRODUÇÃO — SOMENTE LEITURA (chave publishable/anon, só GET)';
  actividades_lidas: number;
  arquivadas_excluidas: number;
  items: PublishedSnapshotItem[];
}

async function readAll<T>(page: (n: number) => Promise<{ items: T[]; totalPages: number }>, maxPages: number): Promise<T[]> {
  const out: T[] = [];
  for (let n = 1; ; n++) {
    if (n > maxPages) throw new Error(`catálogo com mais de ${maxPages} páginas: leitura recusada (verificar antes de continuar)`);
    const r = await page(n);
    out.push(...r.items);
    if (n >= r.totalPages || r.items.length === 0) return out;
  }
}

export async function fetchPublishedCatalogSnapshot(
  source: CatalogSource, opts: { pageSize?: number; maxPages?: number; now?: Date } = {},
): Promise<PublishedSnapshot> {
  if (source.target !== 'production') throw new Error('o instantâneo do catálogo só lê a fonte de produção só de leitura');
  const pageSize = opts.pageSize ?? 200, maxPages = opts.maxPages ?? 50;
  const activities = await readAll<CatalogActivity>((page) => source.listActivities({ page, pageSize, sort: 'created_at', order: 'asc' }), maxPages);
  const venues = await readAll<CatalogVenue>((page) => source.listVenues({ page, pageSize, sort: 'created_at', order: 'asc' }), maxPages);
  const address = new Map(venues.map((v) => [v.id, v.address]));
  const visible = activities.filter((a) => a.engine_status !== 'archived');
  return {
    gerado_em: (opts.now ?? new Date()).toISOString(),
    acesso: 'PRODUÇÃO — SOMENTE LEITURA (chave publishable/anon, só GET)',
    actividades_lidas: activities.length,
    arquivadas_excluidas: activities.length - visible.length,
    items: visible.map((a) => ({
      id: a.id, title: a.title, source_key: a.source_key, product_key: a.product_key, engine_activity_id: a.engine_activity_id,
      recurrence_days: a.recurrence_days, recurrence_time: a.recurrence_time, url: a.url,
      venue: a.venue ? { name: a.venue.name, address: a.venue_id ? address.get(a.venue_id) ?? null : null } : null,
    })),
  };
}
