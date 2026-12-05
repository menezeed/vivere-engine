/**
 * Instantâneo do catálogo publicado para a deduplicação semanal. Sem rede:
 * fonte falsa e fetch falso. Só GET; chave publishable; nada é escrito.
 */
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fetchPublishedCatalogSnapshot } from '../publishedCatalogSnapshot';
import type { CatalogActivity, CatalogSource, CatalogVenue } from '../catalogTypes';
import { parsePublishedSnapshot, publishedCatalogDuplicates } from '../../eligibility/catalogDuplicates';
import { main as snapshotMain } from '../../../../scripts/catalog-snapshot';

const act = (id: string, over: Partial<CatalogActivity> = {}): CatalogActivity => ({
  id, title: `A ${id}`, description: null, category: null, venue_id: 'v1', venue: { id: 'v1', name: 'Hall' }, schedule: null, price: null,
  is_free: null, is_sponsored: null, imagem_url: null, start_date: null, end_date: null, recurrence_type: 'weekly', recurrence_days: ['2'],
  recurrence_time: '10:30:00', phone: null, url: null, interested_count: null, created_at: null, source_key: 'legacy', product_key: 'legacy',
  engine_status: 'active', engine_activity_id: null, last_published_at: null, ...over,
});
const venue = (id: string, address: string | null): CatalogVenue => ({
  id, name: 'Hall', address, category: null, lat: null, lng: null, website: null, opening_hours: null, image_url: null, phone: null,
  created_at: null, source_key: null, product_key: null, engine_status: null, engine_venue_id: null, last_published_at: null,
});

function fakeSource(acts: CatalogActivity[], venues: CatalogVenue[], target: 'production' | 'fixture' = 'production'): CatalogSource {
  const pageOf = <T>(all: T[], page: number, pageSize: number) => ({
    items: all.slice((page - 1) * pageSize, page * pageSize), page, pageSize, totalItems: all.length, totalPages: Math.max(1, Math.ceil(all.length / pageSize)),
  });
  return {
    target,
    listActivities: vi.fn(async (q) => pageOf(acts, q.page, q.pageSize)),
    listVenues: vi.fn(async (q) => pageOf(venues, q.page, q.pageSize)),
    getActivity: vi.fn(), getVenue: vi.fn(), listCategories: vi.fn(),
  } as CatalogSource;
}

describe('fetchPublishedCatalogSnapshot', () => {
  it('lê todas as páginas, exclui arquivadas e junta a morada do venue (código postal)', async () => {
    const acts = [act('1'), act('2', { engine_status: 'archived' }), act('3', { title: 'FiSH Bridge', url: 'https://www.fishhelp.org.uk/event/bridge/' })];
    const snap = await fetchPublishedCatalogSnapshot(fakeSource(acts, [venue('v1', 'Sheen Lane, London SW14 8LP')]), { pageSize: 2, now: new Date('2026-12-05T00:00:00Z') });
    expect(snap).toMatchObject({ actividades_lidas: 3, arquivadas_excluidas: 1 });
    expect(snap.items.map((i) => i.id)).toEqual(['1', '3']);
    const parsed = parsePublishedSnapshot(JSON.stringify(snap), 'catalogo.json');
    expect(parsed[1]).toMatchObject({ title: 'FiSH Bridge', postcode: 'SW14 8LP', weekdays: [2], time: '10:30', source_key: 'legacy' });
  });

  it('recusa a fonte fixture e catálogos acima do tecto de páginas', async () => {
    await expect(fetchPublishedCatalogSnapshot(fakeSource([], [], 'fixture'))).rejects.toThrow(/só lê a fonte de produção/);
    await expect(fetchPublishedCatalogSnapshot(fakeSource([act('1'), act('2'), act('3')], []), { pageSize: 1, maxPages: 2 })).rejects.toThrow(/mais de 2 páginas/);
  });
});

describe('scripts/catalog-snapshot.ts (falha fechada, só GET)', () => {
  const out = () => join(mkdtempSync(join(tmpdir(), 'catalogo-')), 'catalogo.json');
  const PUB = `sb_publishable_${'a'.repeat(24)}`;
  const env = (key: string) => ({
    CATALOG_MODE: 'production-readonly', CATALOG_PROD_URL: 'https://ccpqngyupukdefaqvzgl.supabase.co',
    CATALOG_PROD_PUBLISHABLE_KEY: key, CATALOG_PROD_READONLY_ACK: 'PRODUÇÃO — SOMENTE LEITURA',
  });

  it('recusa chave secreta, staging e modo em falta, sem nenhum pedido', async () => {
    const f = vi.fn();
    await expect(snapshotMain(['n', 's', `--out=${out()}`], env(`sb_secret_${'x'.repeat(24)}`), f as never)).rejects.toThrow(/SECRETA/);
    await expect(snapshotMain(['n', 's', `--out=${out()}`], { ...env(PUB), CATALOG_PROD_URL: 'https://jvtcgomwbfojsttepcfc.supabase.co' }, f as never)).rejects.toThrow(/staging/);
    await expect(snapshotMain(['n', 's', `--out=${out()}`], {}, f as never)).rejects.toThrow(/production-readonly/);
    expect(f).not.toHaveBeenCalled();
  });

  it('com a chave publishable: só GET às tabelas públicas, sem Authorization, e grava o instantâneo', async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
    const f = vi.fn(async (url: string, init: { method: string; headers: Record<string, string> }) => {
      calls.push({ url, method: init.method, headers: init.headers });
      const rows = url.includes('/rest/v1/activities') ? [act('1')] : [venue('v1', 'Richmond TW9 1AA')];
      return new Response(JSON.stringify(rows), { status: 200, headers: { 'content-range': '0-0/1' } });
    });
    const file = out();
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      expect(await snapshotMain(['n', 's', `--out=${file}`], env(PUB), f as never)).toBe(0);
    } finally { log.mockRestore(); }
    expect(calls.map((c) => c.method)).toEqual(['GET', 'GET']);
    expect(calls.every((c) => c.url.startsWith('https://ccpqngyupukdefaqvzgl.supabase.co/rest/v1/'))).toBe(true);
    expect(calls.every((c) => c.headers['Authorization'] === undefined && c.headers['apikey'] === PUB)).toBe(true);
    const snap = JSON.parse(readFileSync(file, 'utf8'));
    expect(snap.items[0]).toMatchObject({ id: '1', venue: { address: 'Richmond TW9 1AA' } });
  });
});

describe('deduplicação: identidade de fonte por URL', () => {
  const pub = parsePublishedSnapshot(JSON.stringify({ items: [{ id: 'p1', title: 'Walking Group', source_key: 'legacy', engine_activity_id: null, recurrence_days: ['3'], recurrence_time: '11:00', url: 'https://www.example.org/groups/walking/', venue: null }] }));
  it('mesmo URL (normalizado) + mesmo dia → confirmado, mesmo com hora diferente (conflito anotado)', () => {
    const d = publishedCatalogDuplicates([{ source_key: 'u3a_richmond', source_item_id: 'g1', title: 'Walking', weekdays: [3], time: '14:00', postcode: null, url: 'https://example.org/groups/walking' }], pub);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ level: 'confirmado' });
    expect(d[0]!.evidence).toContain('mesmo URL na fonte');
    expect(d[0]!.conflicts).toEqual(['hora: fonte 14:00, catálogo 11:00']);
  });
  it('título equivalente sem URL, hora nem local iguais → provável (só sinaliza)', () => {
    const d = publishedCatalogDuplicates([{ source_key: 'u3a_richmond', source_item_id: 'g2', title: 'Walking', weekdays: [3], time: null, postcode: null, url: null }], pub);
    expect(d[0]?.level).toBe('provavel');
  });
});
