/**
 * Mudanças na fonte em itens já em staging (só reporte; nada é actualizado).
 * Regras puras, leitura do staging (BD falsa) e o orquestrador (BD em memória).
 */
import { describe, it, expect } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { compareFingerprints, fingerprintOf, sourceChanges, storedFingerprints, type SourceFingerprint } from '../sourceChanges';
import { IngestionOrchestrator } from '../orchestration/IngestionOrchestrator';
import type { IRepositorySet } from '../types/repositoryInterfaces';
import type { RawActivityItem } from '../../types/RawActivityItem';

const UK = ['vivere', '60', 'plus', 'uk', 'test'].join('-');
function u3a(id: string, over: Partial<RawActivityItem> = {}, payload: Record<string, unknown> = {}): RawActivityItem {
  return {
    source_key: 'u3a_richmond', source_item_id: id, collected_at: '2026-12-08T10:00:00Z', title: 'Nordic Walking', description: null,
    raw_category_text: null, occurrences: [], recurrence_text_hint: null,
    venue_mention: { raw_text: 'ETNA', raw_address_text: null, confidence_hint: 'explicit_name' },
    price_text: null, is_free_hint: null, image_url: null, external_url: null, contact_phone: null, contact_email: null, language: 'en',
    raw_payload: { when_text: 'Weekly on Thursday 10:00', status_text: 'Active', modified_gmt: '2026-11-01T10:00:00', ...payload }, ...over,
  } as RawActivityItem;
}
const fp = (id: string, over: Partial<RawActivityItem> = {}, payload: Record<string, unknown> = {}) => fingerprintOf(u3a(id, over, payload));

describe('compareFingerprints', () => {
  it('igual → sem mudanças; espaços extra não contam', () => {
    expect(compareFingerprints(fp('g'), fingerprintOf(u3a('g', { title: '  Nordic   Walking ' })))).toEqual([]);
  });
  it('cada campo que muda é nomeado', () => {
    expect(compareFingerprints(fp('g'), fp('g', {}, { when_text: 'Weekly on Friday 10:00', modified_gmt: '2026-12-01T09:00:00' }))).toEqual(['horário (texto)', 'data de modificação']);
    expect(compareFingerprints(fp('g'), fp('g', { venue_mention: { raw_text: 'Clarendon Hall', raw_address_text: null, confidence_hint: 'explicit_name' } }))).toEqual(['local']);
    expect(compareFingerprints(fp('g'), fp('g', {}, { status_text: 'Full, waiting list' }))).toEqual(['estado na fonte']);
    expect(compareFingerprints(fp('g'), fp('g', { occurrences: [{ date: '2026-12-16', time: '12:00', end_date: null, end_time: null }] }))).toEqual(['datas']);
  });
  it('só a data de modificação mudou → reportado (edição noutro campo)', () => {
    expect(compareFingerprints(fp('g'), fp('g', {}, { modified_gmt: '2026-12-07T08:00:00' }))).toEqual(['data de modificação']);
  });
  it('campo que só um dos lados tem (null) não é mudança de conteúdo', () => {
    expect(compareFingerprints(fp('g', {}, { modified_gmt: null }), fp('g'))).toEqual([]);
  });
});

describe('sourceChanges', () => {
  it('só os itens guardados com mudanças', () => {
    const stored = new Map<string, SourceFingerprint>([['a', fp('a')], ['b', fp('b')]]);
    expect(sourceChanges(stored, [fp('a'), fp('b', { title: 'Nordic Walking (new time)' }), fp('c')]))
      .toEqual([{ source_item_id: 'b', fields: ['título'] }]);
  });
});

describe('storedFingerprints (staging, só leitura)', () => {
  it('usa só a linha raw ligada a activities_staging do produto; só SELECT', async () => {
    const calls: unknown[][] = [];
    const data: Record<string, { data: unknown[]; count: number }> = {
      raw_activity_items: { count: 2, data: [
        { id: 'r-old', source_item_id: 'group:1', title: 'Old title', venue_mention_raw_text: 'ETNA', occurrences: [], recurrence_text_hint: null, raw_payload: {} },
        { id: 'r1', source_item_id: 'group:1', title: 'Nordic Walking', venue_mention_raw_text: 'ETNA', occurrences: [], recurrence_text_hint: null, raw_payload: { when_text: 'Weekly on Thursday 10:00', status_text: 'Active', modified_gmt: '2026-11-01T10:00:00' } },
      ] },
      activities_staging: { count: 1, data: [{ raw_activity_item_id: 'r1' }] },
    };
    const db = { schema: () => {
      let t = '';
      const b: Record<string, unknown> = {};
      for (const m of ['from', 'select', 'eq', 'in', 'limit', 'insert', 'update', 'delete']) b[m] = (...a: unknown[]) => { calls.push([m, ...a]); if (m === 'from') t = a[0] as string; return b; };
      b['then'] = (res: (v: unknown) => unknown) => res({ ...data[t]!, error: null });
      return b;
    } } as unknown as SupabaseClient;
    const m = await storedFingerprints(db, 'u3a_richmond', UK, ['group:1']);
    expect(m.get('group:1')).toEqual(fp('group:1'));
    expect(calls).toContainEqual(['eq', 'product_key', UK]);
    expect(calls.some(c => ['insert', 'update', 'delete'].includes(c[0] as string))).toBe(false);
  });
});

describe('IngestionOrchestrator — mudanças na fonte (só reporte)', () => {
  function repos(stored: Map<string, SourceFingerprint> | 'erro' | null) {
    const writes: string[] = [];
    const r: IRepositorySet = {
      ingestionRun: { start: async () => 'run-1', finish: async () => undefined, markFailed: async () => undefined },
      rawVenueItem: { insertBatch: async () => { throw new Error('fora do teste'); } },
      venueStaging: { insertBatch: async () => { throw new Error('fora do teste'); } },
      rawActivityItem: { insertBatch: async (items) => { writes.push(...items.map(i => `raw:${i.source_item_id}`)); return items.map((i, n) => ({ id: `r${n}`, source_item_id: i.source_item_id })); } },
      activityStaging: {
        insertBatch: async (items) => { writes.push(...items.map(d => `staging:${d.item.source_item_id}`)); return items.length; },
        stagedCountsBySourceItem: async (_s, _p, ids) => new Map(ids.map(id => [id, id === 'group:new' ? (writes.includes('staging:group:new') ? 1 : 0) : 1])),
        ...(stored === null ? {} : {
          storedFingerprintsBySourceItem: async () => { if (stored === 'erro') throw new Error('rede'); return stored; },
        }),
      },
    };
    return { r, writes };
  }
  const collect = (items: RawActivityItem[]) => ({ sourceKey: 'u3a_richmond', collect: async () => ({ items, errors: [] }) });
  const SRC = { source_key: 'u3a_richmond', product_key: UK };

  it('item existente mudado → contado e com campos; nada é actualizado, só o novo é inserido', async () => {
    const { r, writes } = repos(new Map([['group:1', fp('group:1')], ['group:2', fp('group:2')]]));
    const s = await new IngestionOrchestrator(r).runActivityIngestion(collect([
      u3a('group:1', {}, { when_text: 'Weekly on Friday 10:00' }), u3a('group:2'), u3a('group:new'),
    ]), SRC);
    expect(s).toMatchObject({ skippedExistingItems: 2, stagedItems: 1, changedAtSourceItems: 1, changedAtSource: [{ source_item_id: 'group:1', fields: ['horário (texto)'] }] });
    expect(writes).toEqual(['raw:group:new', 'staging:group:new']);
  });

  it('leitura falhada ou repositório sem leitura → não verificado, e a ingestão continua', async () => {
    for (const stored of ['erro', null] as const) {
      const { r } = repos(stored);
      const s = await new IngestionOrchestrator(r).runActivityIngestion(collect([u3a('group:1'), u3a('group:new')]), SRC);
      expect(s.stagedItems).toBe(1);
      expect(s.changedAtSourceItems).toBeUndefined();
    }
  });
});
