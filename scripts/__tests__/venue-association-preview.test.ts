/**
 * CLI da pré-visualização de venues: só SELECT no staging, leitura completa
 * ou erro, e execução offline a partir de um instantâneo. Sem rede nem BD.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { SupabaseClient } from '@supabase/supabase-js';
import { main, readSnapshot, type VenueSnapshot } from '../venue-association-preview';
import { UK_PILOT_PRODUCT } from '../../src/collectors/u3a-siteworks/config';

const P = UK_PILOT_PRODUCT;
const ACT = { id: 'a1', product_key: P, proposal_status: 'pending_review', venue_resolution_status: 'unresolved',
  raw_activity_items: { title: 'Walking', source_key: 'u3a_richmond', venue_mention_raw_text: 'ETNA', postcode: null, venue_source_item_id: null } };
const VEN = { id: 'v1', product_key: P, name: 'ETNA', city: 'Richmond upon Thames, London', proposal_status: 'approved',
  raw_venue_items: { address: '13 Rosslyn Road TWICKENHAM TW1 2AR', lat: 51.454999, lng: -0.315091, source_key: 'u3a_richmond', source_item_id: 'venue:508' } };

/** BD falsa: devolve por tabela; regista todas as chamadas para provar que só há SELECT. */
function fakeDb(byTable: Record<string, { data: unknown[]; count: number | null }>) {
  const calls: unknown[][] = [];
  const make = () => {
    let table = '';
    const b: Record<string, unknown> = {};
    for (const m of ['schema', 'from', 'select', 'order', 'range', 'eq', 'in', 'insert', 'update', 'upsert', 'delete']) {
      b[m] = (...a: unknown[]) => { calls.push([m, ...a]); if (m === 'from') table = a[0] as string; return b; };
    }
    b['then'] = (res: (v: unknown) => unknown) => res({ ...(byTable[table] ?? { data: [], count: 0 }), error: null });
    return b;
  };
  const db = { schema: (...a: unknown[]) => { calls.push(['schema', ...a]); return make(); } };
  return { db: db as unknown as SupabaseClient, calls };
}

describe('readSnapshot', () => {
  it('só SELECT, filtrado pelo produto; mapeia actividades, venues e decisões humanas', async () => {
    const { db, calls } = fakeDb({
      activities_staging: { data: [ACT], count: 1 },
      venues_staging: { data: [VEN], count: 1 },
      venue_resolution_decisions: { data: [{ activity_staging_id: 'a9' }, { activity_staging_id: 'a9' }], count: null },
    });
    const snap = await readSnapshot(db, P);
    expect(snap.activities).toEqual([{ id: 'a1', product_key: P, proposal_status: 'pending_review', venue_resolution_status: 'unresolved',
      title: 'Walking', source_key: 'u3a_richmond', venue_mention: 'ETNA', postcode: null, venue_source_item_id: null }]);
    expect(snap.venues[0]).toMatchObject({ id: 'v1', name: 'ETNA', lat: 51.454999, source_item_id: 'venue:508' });
    expect(snap.human_decisions).toEqual(['a9']);
    expect(calls.filter(c => c[0] === 'eq').every(c => c[1] === 'product_key' && c[2] === P)).toBe(true);
    expect(calls.some(c => ['insert', 'update', 'upsert', 'delete'].includes(c[0] as string))).toBe(false);
  });

  it('leitura incompleta (contagem ≠ linhas) → erro, nunca uma pré-visualização parcial', async () => {
    const { db } = fakeDb({ activities_staging: { data: [ACT], count: 2 }, venues_staging: { data: [VEN], count: 1 }, venue_resolution_decisions: { data: [], count: 0 } });
    await expect(readSnapshot(db, P)).rejects.toThrow(/incompleta/);
  });
});

describe('main', () => {
  it('offline a partir de um instantâneo: escreve JSON (read_only) e Markdown', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'venues-'));
    const snap: VenueSnapshot = {
      activities: [
        { id: 'a1', product_key: P, title: 'Walking', source_key: 'u3a_richmond', proposal_status: 'pending_review', venue_resolution_status: 'unresolved', venue_mention: 'ETNA', postcode: null, venue_source_item_id: null },
        { id: 'a2', product_key: P, title: 'Choir', source_key: 'u3a_richmond', proposal_status: 'pending_review', venue_resolution_status: 'unresolved', venue_mention: 'Teddington', postcode: null, venue_source_item_id: null },
      ],
      venues: [{ id: 'v1', product_key: P, name: 'ETNA', city: null, proposal_status: 'approved', address: '13 Rosslyn Road TW1 2AR', lat: 51.454999, lng: -0.315091, source_key: 'u3a_richmond', source_item_id: 'venue:508' }],
      human_decisions: [],
    };
    const f = join(dir, 'snap.json');
    writeFileSync(f, JSON.stringify(snap));
    const r = await main([`--product-key=${P}`, `--out=${dir}`, `--from-snapshot=${f}`], () => { throw new Error('não deve ligar à BD'); });
    expect(r!.summary).toMatchObject({ total: 2, safe: 1, not_found: 1 });
    const json = JSON.parse(readFileSync(join(dir, 'previa-venues.json'), 'utf8'));
    expect(json.read_only).toBe(true);
    const md = readFileSync(join(dir, 'previa-venues.md'), 'utf8');
    expect(md).toContain('Só leitura');
    expect(md).toContain('| Walking | ETNA | ETNA |');
    expect(md).toContain('"Teddington" é uma localidade');
    expect(md).toContain('## Plano de escrita (o que --apply gravaria; nada foi gravado)');
    expect(md).toContain('--esperado=1');
    expect(md).toContain('| Walking (`a1`) | ETNA |');
    const plano = JSON.parse(readFileSync(join(dir, 'plano-escrita.json'), 'utf8'));
    expect(plano).toMatchObject({ written: false, held: 0, plan: [{ activity_id: 'a1', venue_id: 'v1' }] });
  });

  it('--apply relê o staging: número diferente do aprovado → nada escrito; igual → escreve, regista e verifica', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'venues-'));
    const tables = { activities_staging: { data: [ACT], count: 1 }, venues_staging: { data: [VEN], count: 1 }, venue_resolution_decisions: { data: [], count: 0 } };
    const a = fakeDb(tables);
    await expect(main([`--product-key=${P}`, `--out=${dir}`, '--apply', '--confirm=staging', '--esperado=2'], () => a.db)).rejects.toThrow(/plano com 1 associações, aprovadas 2/);
    expect(a.calls.some(c => c[0] === 'update')).toBe(false);

    // A BD falsa devolve a linha ainda 'unresolved' na releitura: a verificação tem de o apanhar.
    const b = fakeDb(tables);
    await expect(main([`--product-key=${P}`, `--out=${dir}`, '--apply', '--confirm=staging', '--esperado=1'], () => b.db)).rejects.toThrow(/verificação falhou em 1: a1 \(desfazer com --desfazer=/);
    expect(b.calls).toContainEqual(['update', { venue_resolution_status: 'matched', resolved_venue_staging_id: 'v1', resolution_confidence: 1 }]);
    const rec = JSON.parse(readFileSync(join(dir, 'aplicacao-venues.json'), 'utf8'));
    expect(rec).toMatchObject({ product_key: P, applied: [{ activity_id: 'a1', venue_id: 'v1' }], verification: { ok: 0, divergent: ['a1'] } });
  });

  it('argumentos em falta ou configuração de outro produto → erro', async () => {
    await expect(main([])).rejects.toThrow(/uso/);
    const dir = mkdtempSync(join(tmpdir(), 'venues-'));
    const cfg = join(dir, 'cfg.json');
    writeFileSync(cfg, JSON.stringify({ product: 'outro' }));
    await expect(main([`--product-key=${P}`, `--out=${dir}`, `--config=${cfg}`])).rejects.toThrow(/configuração de outro/);
  });
});
