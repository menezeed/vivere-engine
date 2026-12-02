/**
 * PR #68 — repositórios usados pelo filtro de elegibilidade efectiva. BD falsa.
 */
import { describe, it, expect } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ActivityReviewRepository } from '../ActivityReviewRepository';
import { EligibilityReviewRepository } from '../EligibilityReviewRepository';

type Call = unknown[];
function fakeDb(result: { data: unknown[]; count: number | null }) {
  const calls: Call[] = [];
  const b: Record<string, unknown> = {};
  for (const m of ['schema', 'from', 'select', 'order', 'range', 'eq', 'ilike', 'in', 'not', 'or', 'limit']) {
    b[m] = (...a: unknown[]) => { calls.push([m, ...a]); return b; };
  }
  b['then'] = (res: (v: unknown) => unknown) => res({ ...result, error: null });
  return { db: b as unknown as SupabaseClient, calls };
}

describe('ActivityReviewRepository.keysForProduct', () => {
  it('devolve a chave de cada actividade do produto (só leitura)', async () => {
    const { db, calls } = fakeDb({ count: 1, data: [{ id: 'a1', product_key: 'p', raw_activity_items: { source_key: 's', source_item_id: 'series:x', external_url: 'https://x/' } }] });
    const rows = await new ActivityReviewRepository(db).keysForProduct('p');
    expect(rows).toEqual([{ id: 'a1', product_key: 'p', source_key: 's', source_item_id: 'series:x', external_url: 'https://x/' }]);
    expect(calls).toContainEqual(['eq', 'product_key', 'p']);
    expect(calls.some(([m]) => ['insert', 'update', 'upsert', 'delete'].includes(m as string))).toBe(false);
  });
  it('leitura incompleta (contagem ≠ linhas) → erro, nunca um filtro parcial', async () => {
    const { db } = fakeDb({ count: 5, data: [{ id: 'a1', product_key: 'p', raw_activity_items: {} }] });
    await expect(new ActivityReviewRepository(db).keysForProduct('p')).rejects.toThrow(/incompleta/);
    const nullCount = fakeDb({ count: null, data: [] });
    await expect(new ActivityReviewRepository(nullCount.db).keysForProduct('p')).rejects.toThrow(/incompleta/);
  });
});

describe('ActivityReviewRepository.list com activity_ids', () => {
  it('aplica in(id) antes do range', async () => {
    const { db, calls } = fakeDb({ count: 2, data: [] });
    await new ActivityReviewRepository(db).list({ product_key: 'p', activity_ids: ['a1', 'a2'] });
    expect(calls).toContainEqual(['in', 'id', ['a1', 'a2']]);
  });
  it('lista vazia → resposta vazia sem consultar (nunca "sem filtro")', async () => {
    const { db, calls } = fakeDb({ count: 99, data: [{ id: 'x' }] });
    const res = await new ActivityReviewRepository(db).list({ product_key: 'p', activity_ids: [] });
    expect(res.totalItems).toBe(0);
    expect(res.items).toEqual([]);
    expect(calls.some(([m]) => m === 'in')).toBe(false);
  });
});

describe('EligibilityReviewRepository.latestByProduct', () => {
  const row = (id: string, act: string, at: string) => ({ id, activity_staging_id: act, reviewed_at: at, classification: 'unclear' });
  it('última revisão por actividade (a lista vem ordenada da mais recente)', async () => {
    const { db, calls } = fakeDb({ count: 3, data: [row('r3', 'a1', '2026-12-02'), row('r2', 'a2', '2026-12-01'), row('r1', 'a1', '2026-11-27')] });
    const m = await new EligibilityReviewRepository(db).latestByProduct('p');
    expect(m.get('a1')!.id).toBe('r3');
    expect(m.get('a2')!.id).toBe('r2');
    expect(calls).toContainEqual(['eq', 'product_key', 'p']);
    expect(calls).toContainEqual(['order', 'reviewed_at', { ascending: false }]);
  });
  it('leitura incompleta → erro', async () => {
    const { db } = fakeDb({ count: 10, data: [row('r1', 'a1', '2026-12-01')] });
    await expect(new EligibilityReviewRepository(db).latestByProduct('p')).rejects.toThrow(/incompleta/);
  });
});
