/**
 * Idempotência entre execuções (04/12/2026): reexecutar ingest-u3a /
 * ingest-region não pode recriar linhas em activities_staging nem tocar
 * nas decisões humanas. Repositórios em memória com as chaves de conflito
 * REAIS (raw: source_key + source_item_id + ingestion_run_id; staging:
 * raw_activity_item_id) e estado de revisão por linha. Sem rede, sem BD.
 */
import { describe, it, expect } from 'vitest';
import { IngestionOrchestrator } from '../IngestionOrchestrator';
import { dryRunRepositories } from '../reposForRun';
import type { IRepositorySet } from '../../types/repositoryInterfaces';
import type { ActivityCollectorContract, SourceConfigContract } from '../../types/collectorContracts';
import type { RawActivityItem } from '../../../types/RawActivityItem';

const UK_PRODUCT = ['vivere', '60', 'plus', 'uk', 'test'].join('-');
const U3A: SourceConfigContract = { source_key: 'u3a_richmond', product_key: UK_PRODUCT };

function item(id: string, sourceKey = U3A.source_key, title = `Grupo ${id}`): RawActivityItem {
  return {
    source_key: sourceKey, source_item_id: id, collected_at: '2026-12-04T10:00:00Z',
    title, description: null, raw_category_text: null,
    occurrences: [], recurrence_text_hint: null, venue_mention: null,
    price_text: null, is_free_hint: null, image_url: null, external_url: `https://example.test/${id}`,
    contact_phone: null, contact_email: null, language: 'en', raw_payload: {},
  } as RawActivityItem;
}

function collector(items: RawActivityItem[]): ActivityCollectorContract {
  return { sourceKey: items[0]?.source_key ?? U3A.source_key, collect: async () => ({ items: items.map((i) => ({ ...i })), errors: [] }) };
}

interface StagedRow { rawId: string; product: string; sourceKey: string; sourceItemId: string; status: string; title: string }

/** BD em memória: raw por execução + activities_staging com proposal_status. */
function memoryDb() {
  const raw = new Map<string, { id: string; item: RawActivityItem }>(); // key: source|id|run
  const staged: StagedRow[] = [];
  const runs: Array<{ id: string; failed?: string }> = [];
  let reads = 0;
  const repos: IRepositorySet = {
    ingestionRun: {
      start: async () => { const id = `run-${runs.length + 1}`; runs.push({ id }); return id; },
      finish: async () => undefined,
      markFailed: async (id, reason) => { runs.find((r) => r.id === id)!.failed = reason; },
    },
    rawVenueItem: { insertBatch: async () => { throw new Error('fora do teste'); } },
    venueStaging: { insertBatch: async () => { throw new Error('fora do teste'); } },
    rawActivityItem: {
      insertBatch: async (items, runId) => items.flatMap((i) => {
        const key = `${i.source_key}|${i.source_item_id}|${runId}`;
        if (raw.has(key)) return [];
        const id = `raw-${raw.size + 1}`;
        raw.set(key, { id, item: i });
        return [{ id, source_item_id: i.source_item_id }];
      }),
    },
    activityStaging: {
      insertBatch: async (items, persisted, product) => {
        let n = 0;
        for (const d of items) {
          const p = persisted.find((x) => x.source_item_id === d.item.source_item_id);
          if (!p || staged.some((s) => s.rawId === p.id)) continue; // ON CONFLICT (raw_activity_item_id) DO NOTHING
          staged.push({ rawId: p.id, product, sourceKey: d.item.source_key, sourceItemId: d.item.source_item_id, status: 'pending_review', title: d.item.title });
          n++;
        }
        return n;
      },
      stagedCountsBySourceItem: async (sourceKey, product, ids) => {
        reads++;
        return new Map(ids.map((id) => [id, staged.filter((s) => s.sourceKey === sourceKey && s.product === product && s.sourceItemId === id).length]));
      },
    },
  };
  return { repos, raw, staged, runs, reads: () => reads };
}

const ids = (n: number) => Array.from({ length: n }, (_, i) => `group:${100 + i}`);

describe('IngestionOrchestrator — idempotência entre execuções', () => {
  it('reexecução com a mesma fonte: 0 raw, 0 staging, todos contados como já existentes', async () => {
    const db = memoryDb();
    const o = new IngestionOrchestrator(db.repos);
    const items = ids(133).map((id) => item(id));
    const first = await o.runActivityIngestion(collector(items), U3A);
    const stagedBefore = structuredClone(db.staged);
    const second = await o.runActivityIngestion(collector(items), U3A);

    expect(first).toMatchObject({ rawItemsCollected: 133, rawItemsPersisted: 133, stagedItems: 133, skippedExistingItems: 0 });
    expect(second).toMatchObject({ rawItemsCollected: 133, rawItemsPersisted: 0, stagedItems: 0, skippedExistingItems: 133 });
    expect(db.raw.size).toBe(133);
    expect(db.staged).toEqual(stagedBefore);
    expect(db.runs.map((r) => r.id)).toEqual(['run-1', 'run-2']); // a execução fica auditável
  });

  it('decisões humanas (aprovada / rejeitada / pending) ficam intactas depois de reexecutar', async () => {
    const db = memoryDb();
    const o = new IngestionOrchestrator(db.repos);
    const items = ids(3).map((id) => item(id));
    await o.runActivityIngestion(collector(items), U3A);
    db.staged[0]!.status = 'approved';
    db.staged[1]!.status = 'rejected';
    const snapshot = structuredClone(db.staged);

    // a fonte mudou o título: mesmo assim a linha existente não é sobrescrita
    await o.runActivityIngestion(collector(items.map((i) => ({ ...i, title: `${i.title} (novo título)` }))), U3A);
    expect(db.staged).toEqual(snapshot);
    expect(db.staged.map((s) => s.status)).toEqual(['approved', 'rejected', 'pending_review']);
  });

  it('só o item novo entra numa reexecução (os outros são saltados)', async () => {
    const db = memoryDb();
    const o = new IngestionOrchestrator(db.repos);
    await o.runActivityIngestion(collector(ids(2).map((id) => item(id))), U3A);
    const r = await o.runActivityIngestion(collector([...ids(2), 'event:999'].map((id) => item(id))), U3A);
    expect(r).toMatchObject({ rawItemsPersisted: 1, stagedItems: 1, skippedExistingItems: 2 });
    expect(db.staged.map((s) => s.sourceItemId)).toEqual(['group:100', 'group:101', 'event:999']);
  });

  it('identidade = fonte + source_item_id + produto: o mesmo id noutra fonte ou noutro produto NÃO é saltado', async () => {
    const db = memoryDb();
    const o = new IngestionOrchestrator(db.repos);
    await o.runActivityIngestion(collector([item('group:1')]), U3A);
    const otherSource = await o.runActivityIngestion(collector([item('group:1', 'fish_neighbourhood_care')]), { source_key: 'fish_neighbourhood_care', product_key: U3A.product_key });
    const otherProduct = await o.runActivityIngestion(collector([item('group:1')]), { ...U3A, product_key: 'vivere-60-mais' });
    expect(otherSource).toMatchObject({ stagedItems: 1, skippedExistingItems: 0 });
    expect(otherProduct).toMatchObject({ stagedItems: 1, skippedExistingItems: 0 });
    expect(db.staged).toHaveLength(3);
  });

  it('raw de uma execução anterior SEM linha em staging (falha a meio) é reinserido', async () => {
    const db = memoryDb();
    db.raw.set('u3a_richmond|group:7|run-0', { id: 'raw-old', item: item('group:7') }); // nunca chegou a staging
    const r = await new IngestionOrchestrator(db.repos).runActivityIngestion(collector([item('group:7')]), U3A);
    expect(r).toMatchObject({ stagedItems: 1, skippedExistingItems: 0 });
  });

  it('execução concorrente detectada depois da escrita → falha e a run fica failed', async () => {
    const db = memoryDb();
    const realInsert = db.repos.activityStaging.insertBatch;
    db.repos.activityStaging.insertBatch = async (items, persisted, product) => {
      // outra execução grava o mesmo item entre a leitura e a escrita
      db.staged.push({ rawId: 'raw-concorrente', product, sourceKey: U3A.source_key, sourceItemId: 'group:100', status: 'pending_review', title: 'x' });
      return realInsert(items, persisted, product);
    };
    await expect(new IngestionOrchestrator(db.repos).runActivityIngestion(collector([item('group:100')]), U3A)).rejects.toThrow(/duplicados em activities_staging.*group:100/);
    expect(db.runs[0]!.failed).toMatch(/duplicados/);
  });

  it('dry-run: com knownStagedIds conta os saltados sem tocar em repositórios', async () => {
    const o = new IngestionOrchestrator(dryRunRepositories());
    const r = await o.runActivityIngestion(collector(ids(3).map((id) => item(id))), U3A, { dryRun: true, knownStagedIds: new Set(['group:100', 'group:102', 'outro']) });
    expect(r).toMatchObject({ dryRun: true, rawItemsCollected: 3, rawItemsPersisted: 0, stagedItems: 0, skippedExistingItems: 2 });
    const semIds = await o.runActivityIngestion(collector(ids(3).map((id) => item(id))), U3A, { dryRun: true });
    expect(semIds.skippedExistingItems).toBe(0);
  });

  it('tudo já existente: não chama insertBatch nem a verificação pós-escrita', async () => {
    const db = memoryDb();
    const o = new IngestionOrchestrator(db.repos);
    await o.runActivityIngestion(collector([item('group:1')]), U3A);
    const readsBefore = db.reads();
    db.repos.rawActivityItem.insertBatch = async () => { throw new Error('não devia gravar raw'); };
    db.repos.activityStaging.insertBatch = async () => { throw new Error('não devia gravar staging'); };
    await expect(o.runActivityIngestion(collector([item('group:1')]), U3A)).resolves.toMatchObject({ skippedExistingItems: 1 });
    expect(db.reads() - readsBefore).toBe(1);
  });
});
