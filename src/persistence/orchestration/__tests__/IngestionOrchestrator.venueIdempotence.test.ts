/**
 * Idempotência de VENUES entre execuções (04/12/2026). Antes, cada escrita
 * gravava de novo todos os venues em venues_staging (a chave de conflito é
 * o raw_venue_item_id, novo em cada run): a 1.ª execução semanal da u3a
 * duplicaria os 26 venues já em staging. Sem rede, sem BD.
 */
import { describe, it, expect } from 'vitest';
import { IngestionOrchestrator } from '../IngestionOrchestrator';
import type { IRepositorySet } from '../../types/repositoryInterfaces';
import type { SourceConfigContract, VenueCollectorContract } from '../../types/collectorContracts';
import type { RawVenueItem } from '../../../types/RawVenueItem';
import { VIVERE_60_MAIS_VENUE_FILTER_RULES } from '../../../pipeline/stages/00-filter-venue/products/vivere-60-mais';

const UK_PRODUCT = ['vivere', '60', 'plus', 'uk', 'test'].join('-');
const CFG: SourceConfigContract = { source_key: 'u3a_richmond', product_key: UK_PRODUCT };
// Regras reais (mesmo fixture do IngestionOrchestrator.test): um teatro é aceite. Sem regions → sem gate geográfico.
const ACCEPT_ALL = VIVERE_60_MAIS_VENUE_FILTER_RULES;

function venue(id: string): RawVenueItem {
  return {
    source_key: CFG.source_key, source_item_id: id, collected_at: '2026-12-04T10:00:00Z', name: `Venue ${id}`,
    address: null, lat: 51.46, lng: -0.30, phone: null, website: null, opening_hours_raw: null, image_url: null,
    source_category_hint: 'teatro', source_query_text: 'teatro', source_query_kind: 'place_type',
    google_types: ['performing_arts_theater'], google_business_status: 'OPERATIONAL', raw_payload: {},
  } as unknown as RawVenueItem;
}
const collector = (ids: string[]): VenueCollectorContract =>
  ({ sourceKey: CFG.source_key, collect: async () => ({ items: ids.map(venue), errors: [] }) }) as VenueCollectorContract;

function memoryDb(opts: { withCounts?: boolean; duplicateAfterWrite?: boolean } = {}) {
  const staged: Array<{ sourceItemId: string; runId: string }> = [];
  const runs: string[] = [];
  const rawInserted: string[] = [];
  let currentRun = '';
  const repos = {
    ingestionRun: {
      start: async () => { currentRun = `run-${runs.length + 1}`; runs.push(currentRun); return currentRun; },
      finish: async () => undefined,
      markFailed: async () => undefined,
    },
    rawVenueItem: {
      insertBatch: async (items: RawVenueItem[]) => items.map((i) => { rawInserted.push(i.source_item_id); return { id: `raw-${rawInserted.length}`, source_item_id: i.source_item_id }; }),
    },
    venueStaging: {
      insertBatch: async (items: Array<{ item: RawVenueItem }>, _persisted: unknown, _product: string) => {
        for (const f of items) {
          staged.push({ sourceItemId: f.item.source_item_id, runId: currentRun });
          if (opts.duplicateAfterWrite) staged.push({ sourceItemId: f.item.source_item_id, runId: 'concorrente' });
        }
        return items.length;
      },
      ...(opts.withCounts === false ? {} : {
        stagedCountsBySourceItem: async (_s: string, _p: string, ids: readonly string[]) =>
          new Map(ids.map((id) => [id, staged.filter((s) => s.sourceItemId === id).length])),
      }),
    },
    rawActivityItem: { insertBatch: async () => { throw new Error('fora do teste'); } },
    activityStaging: { insertBatch: async () => { throw new Error('fora do teste'); }, stagedCountsBySourceItem: async () => new Map() },
  } as unknown as IRepositorySet;
  return { repos, staged, runs, rawInserted };
}

describe('runVenueIngestion: idempotência entre execuções', () => {
  it('2.ª execução com os mesmos venues: 0 raw, 0 staged, nada duplicado', async () => {
    const db = memoryDb();
    const o = new IngestionOrchestrator(db.repos);
    const first = await o.runVenueIngestion(collector(['v1', 'v2']), CFG, ACCEPT_ALL);
    expect(first.stagedItems).toBe(2);
    const second = await o.runVenueIngestion(collector(['v1', 'v2']), CFG, ACCEPT_ALL);
    expect(second).toMatchObject({ stagedItems: 0, rawItemsPersisted: 0, skippedExistingItems: 2 });
    expect(db.staged).toHaveLength(2);
    expect(db.rawInserted).toEqual(['v1', 'v2']);
  });

  it('só os venues novos entram', async () => {
    const db = memoryDb();
    const o = new IngestionOrchestrator(db.repos);
    await o.runVenueIngestion(collector(['v1']), CFG, ACCEPT_ALL);
    const r = await o.runVenueIngestion(collector(['v1', 'v3']), CFG, ACCEPT_ALL);
    expect(r).toMatchObject({ stagedItems: 1, skippedExistingItems: 1 });
    expect(db.staged.map((s) => s.sourceItemId)).toEqual(['v1', 'v3']);
  });

  it('repositório sem leitura do estado: escrita RECUSADA antes de abrir a run', async () => {
    const db = memoryDb({ withCounts: false });
    await expect(new IngestionOrchestrator(db.repos).runVenueIngestion(collector(['v1']), CFG, ACCEPT_ALL)).rejects.toThrow(/RECUSA/);
    expect(db.runs).toEqual([]);
    expect(db.staged).toEqual([]);
  });

  it('duplicado depois da escrita (execução concorrente) faz falhar', async () => {
    const db = memoryDb({ duplicateAfterWrite: true });
    await expect(new IngestionOrchestrator(db.repos).runVenueIngestion(collector(['v1']), CFG, ACCEPT_ALL)).rejects.toThrow(/duplicados em venues_staging/);
  });

  it('dry-run com knownStagedIds: conta os saltados sem tocar nos repositórios', async () => {
    const forbidden = new Proxy({}, { get: () => { throw new Error('repositório tocado em dry-run'); } }) as IRepositorySet;
    const r = await new IngestionOrchestrator(forbidden).runVenueIngestion(collector(['v1', 'v2']), CFG, ACCEPT_ALL, { dryRun: true, knownStagedIds: new Set(['v1']) });
    expect(r.skippedExistingItems).toBe(1);
  });
});
