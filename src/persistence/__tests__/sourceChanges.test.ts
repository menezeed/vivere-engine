/**
 * Mudanças na fonte em itens já em staging (só reporte; nada é actualizado).
 * Regras puras, leitura do staging (BD falsa) e o orquestrador (BD em memória).
 */
import { describe, it, expect } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { compareFingerprints, fingerprintOf, missingFromSource, sourceChanges, storedFingerprints, type SourceFingerprint } from '../sourceChanges';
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

describe('missingFromSource (pendentes que a recolha já não traz)', () => {
  const items = (...ids: string[]) => ids.map(source_item_id => ({ source_item_id }));
  it('removida (nem item nem erro) vs excluída pelo colector (com o motivo, sem "skip:")', () => {
    const m = missingFromSource(['group:1', 'group:2', 'group:3', 'group:2'], {
      items: items('group:1'), errors: [{ message: 'skip:inactive_group', source_item_id: 'group:3' }],
    });
    expect(m).toEqual({ status: 'checked', gone: ['group:2'], excluded: [{ source_item_id: 'group:3', reason: 'inactive_group' }] });
  });
  it('recolha vazia, com erro de página (sem item) ou suspeita (mais de metade em falta) → não verificado', () => {
    expect(missingFromSource(['g:1'], { items: [], errors: [] })).toEqual({ status: 'not_checked', reason: 'recolha vazia' });
    expect(missingFromSource(['g:1'], { items: items('g:1'), errors: [{ message: 'HTTP 500', source_item_id: null }] }))
      .toEqual({ status: 'not_checked', reason: 'recolha incompleta (1 erro(s) sem item)' });
    const pending = Array.from({ length: 10 }, (_, i) => `g:${i}`);
    expect(missingFromSource(pending, { items: items('g:0', 'g:1', 'g:2', 'g:3'), errors: [] }))
      .toEqual({ status: 'not_checked', reason: 'recolha suspeita: faltariam 6 de 10 pendentes' });
    expect(missingFromSource(pending, { items: items('g:0', 'g:1', 'g:2', 'g:3', 'g:4'), errors: [] }))
      .toMatchObject({ status: 'checked', gone: ['g:5', 'g:6', 'g:7', 'g:8', 'g:9'] });
  });
  it('tudo presente → nada a reportar', () => {
    expect(missingFromSource(['g:1'], { items: items('g:1', 'g:2'), errors: [] })).toEqual({ status: 'checked', gone: [], excluded: [] });
  });
});

describe('IngestionOrchestrator — pendentes que a fonte já não traz (só reporte)', () => {
  const SRC = { source_key: 'u3a_richmond', product_key: UK };
  function repos(pending: string[] | 'erro' | null) {
    const writes: string[] = [];
    const r: IRepositorySet = {
      ingestionRun: { start: async () => 'run-1', finish: async () => undefined, markFailed: async () => undefined },
      rawVenueItem: { insertBatch: async () => { throw new Error('fora do teste'); } },
      venueStaging: { insertBatch: async () => { throw new Error('fora do teste'); } },
      rawActivityItem: { insertBatch: async (its) => { writes.push(...its.map(i => `raw:${i.source_item_id}`)); return its.map((i, n) => ({ id: `r${n}`, source_item_id: i.source_item_id })); } },
      activityStaging: {
        insertBatch: async (its) => { writes.push(...its.map(d => `staging:${d.item.source_item_id}`)); return its.length; },
        stagedCountsBySourceItem: async (_s, _p, ids) => new Map(ids.map(id => [id, ['group:1', 'group:2'].includes(id) || writes.includes(`staging:${id}`) ? 1 : 0])),
        ...(pending === null ? {} : { pendingSourceItemIds: async () => { if (pending === 'erro') throw new Error('rede'); return pending; } }),
      },
    };
    return { r, writes };
  }
  const run = (r: IRepositorySet, errors: Array<{ message: string; source_item_id: string | null }> = [], opts: Record<string, unknown> = {}) =>
    new IngestionOrchestrator(r).runActivityIngestion({ sourceKey: 'u3a_richmond', collect: async () => ({ items: [u3a('group:1'), u3a('group:2'), u3a('group:new')], errors }) } as never, SRC, { checkMissingAtSource: true, ...opts });

  it('contadas com exemplos (removida primeiro, depois excluídas); nada é rejeitado nem escrito além do novo', async () => {
    const { r, writes } = repos(['group:1', 'group:2', 'group:9', 'group:7']);
    const s = await run(r, [{ message: 'skip:cancelled', source_item_id: 'group:7' }]);
    expect(s.missingAtSource).toEqual({ gone: 1, excluded: 1, examples: [{ source_item_id: 'group:9', reason: 'removida da fonte' }, { source_item_id: 'group:7', reason: 'cancelled' }] });
    expect(s.missingAtSourceNotChecked).toBeUndefined();
    expect(writes).toEqual(['raw:group:new', 'staging:group:new']);
  });

  it('leitura falhada, sinceDays (recolha parcial) ou dry-run → não verificado; a ingestão continua', async () => {
    const a = await run(repos('erro').r);
    expect(a).toMatchObject({ stagedItems: 1, missingAtSourceNotChecked: 'leitura falhou: rede' });
    const b = await run(repos(['group:9']).r, [], { sinceDays: 7 });
    expect(b).toMatchObject({ missingAtSourceNotChecked: 'recolha parcial (sinceDays=7)' });
    expect(b.missingAtSource).toBeUndefined();
    const c = await run(repos(['group:9']).r, [], { dryRun: true });
    expect(c.missingAtSource).toBeUndefined();
    expect(c.missingAtSourceNotChecked).toBeUndefined();
    const d = await run(repos(null).r);
    expect(d.missingAtSource).toBeUndefined();
    // Sem opt-in (colectores com janela de dias, ex. WordPress): nem lê o staging.
    const e = await run(repos('erro').r, [], { checkMissingAtSource: false });
    expect(e.missingAtSource).toBeUndefined();
    expect(e.missingAtSourceNotChecked).toBeUndefined();
  });
});
