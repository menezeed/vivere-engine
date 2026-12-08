/**
 * PR #68 — repositórios usados pelo filtro de elegibilidade efectiva. BD falsa.
 */
import { describe, it, expect } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ActivityReviewRepository } from '../ActivityReviewRepository';
import { EligibilityReviewRepository, MAX_PAGE_REQUESTS, REVIEWS_MAX_ROWS, REVIEWS_PAGE, tsMicros } from '../EligibilityReviewRepository';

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
    const { db, calls } = fakeDb({ count: 1, data: [{ id: 'a1', product_key: 'p', proposal_status: 'pending_review', venue_resolution_status: 'unresolved',
      raw_activity_items: { title: 'Walk', source_key: 's', source_item_id: 'series:x', external_url: 'https://x/', recurrence_text_hint: null, when_text: 'Weekly',
        occurrences: [{ date: '2026-12-14', time: '10:00', end_date: null, end_time: null }, { date: '2026-12-21', time: '10:00', end_date: null, end_time: null }],
        restricted_audience: { condition: 'dementia', target: 'carer' } } }] });
    const rows = await new ActivityReviewRepository(db).keysForProduct('p');
    expect(rows).toEqual([{ id: 'a1', product_key: 'p', source_key: 's', source_item_id: 'series:x', external_url: 'https://x/',
      // Campos da triagem do Admin.
      proposal_status: 'pending_review', venue_resolution_status: 'unresolved', title: 'Walk',
      occurrence_count: 2, last_date: '2026-12-21', has_recurrence_text: true,
      proposed_classification: null,
      audience_restriction: { condition: 'dementia', target: 'carer', label: 'Público restrito: cuidador de pessoa com demência' } }]);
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
  it('última revisão por actividade, independentemente da ordem das linhas', async () => {
    const { db, calls } = fakeDb({ count: 3, data: [row('r1', 'a1', '2026-11-27'), row('r3', 'a1', '2026-12-02'), row('r2', 'a2', '2026-12-01')] });
    const m = await new EligibilityReviewRepository(db).latestByProduct('p');
    expect(m.get('a1')!.id).toBe('r3');
    expect(m.get('a2')!.id).toBe('r2');
    expect(calls).toContainEqual(['eq', 'product_key', 'p']);
    expect(calls).toContainEqual(['order', 'reviewed_at', { ascending: true }]);
  });
  it('leitura incompleta → erro', async () => {
    const { db } = fakeDb({ count: 10, data: [row('r1', 'a1', '2026-12-01')] });
    await expect(new EligibilityReviewRepository(db).latestByProduct('p')).rejects.toThrow(/incompleta/);
  });
});

/**
 * Revisão independente: latestByActivityIds tinha .limit(1000) sem contagem.
 * Com mais de 1000 revisões, a última de uma actividade podia ficar de fora:
 * o badge mostrava a auditoria e o filtro (latestByProduct) a revisão humana.
 */
describe('EligibilityReviewRepository: leitura completa paginada (sem corte silencioso)', () => {
  type R = { id: string; activity_staging_id: string; reviewed_at: string; classification: string };
  /**
   * BD falsa com paginação real: aplica in/eq, ordena por (reviewed_at, id) e
   * corta por range e max-rows. `beforeRange(n, all)` corre antes do n-ésimo
   * pedido (0-based) e pode INSERIR linhas em `all` (escrita concorrente): cada
   * pedido vê o estado da tabela nesse momento, como o PostgREST.
   */
  function pagingDb(all: R[], maxRows = 1000, beforeRange?: (n: number, all: R[]) => void) {
    const ranges: Array<[number, number]> = [];
    const db = {
      schema: () => db,
      from: () => {
        const preds: Array<(r: R) => boolean> = [];
        const q: Record<string, unknown> = {};
        q['select'] = () => q;
        q['eq'] = (c: string, v: string) => {
          preds.push(r => (c === 'activity_staging_id' ? r.activity_staging_id === v : v === 'p'));
          return q;
        };
        q['in'] = (_c: string, ids: string[]) => { preds.push(r => ids.includes(r.activity_staging_id)); return q; };
        q['order'] = () => q;
        q['range'] = (from: number, to: number) => {
          beforeRange?.(ranges.length, all);
          ranges.push([from, to]);
          const rows = all.filter(r => preds.every(p => p(r)))
            .sort((a, b) => a.reviewed_at.localeCompare(b.reviewed_at) || a.id.localeCompare(b.id));
          const page = rows.slice(from, Math.min(to + 1, from + maxRows));
          return Promise.resolve({ data: page, count: rows.length, error: null });
        };
        return q;
      },
    };
    return { db: db as unknown as SupabaseClient, ranges };
  }
  // 2500 revisões: a1..a9 com muitas revisões antigas; a revisão mais recente de a1 é a última de todas.
  const many: R[] = Array.from({ length: 2499 }, (_, i) => ({
    id: `r${String(i).padStart(5, '0')}`, activity_staging_id: `a${i % 9 + 1}`,
    reviewed_at: new Date(Date.UTC(2026, 10, 1) + i * 60_000).toISOString(), classification: 'unclear',
  }));
  many.push({ id: 'rzz-final', activity_staging_id: 'a1', reviewed_at: '2026-12-02T10:00:00.000Z', classification: 'confirmed_60plus' });
  const ALL = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9'];

  it('regressão: histórico com mais de 200 revisões vem COMPLETO e do mais recente para o mais antigo', async () => {
    const expected = many.filter(r => r.activity_staging_id === 'a1').length;
    expect(expected).toBeGreaterThan(200);
    const hist = await new EligibilityReviewRepository(pagingDb(many).db).listByActivity('a1');
    expect(hist).toHaveLength(expected);
    expect(hist[0]!.id).toBe('rzz-final');
    for (let i = 1; i < hist.length; i++) expect(hist[i - 1]!.reviewed_at >= hist[i]!.reviewed_at).toBe(true);
    expect(new Set(hist.map(r => r.id)).size).toBe(expected);
  });
  it('histórico: leitura incompleta (max-rows abaixo da página) → erro explícito, nunca trilha cortada', async () => {
    const big: R[] = Array.from({ length: 1200 }, (_, i) => ({
      id: `h${String(i).padStart(5, '0')}`, activity_staging_id: 'a1',
      reviewed_at: new Date(Date.UTC(2026, 10, 1) + i * 60_000).toISOString(), classification: 'unclear',
    }));
    await expect(new EligibilityReviewRepository(pagingDb(big, 500).db).listByActivity('a1')).rejects.toThrow(/listByActivity: leitura incompleta/);
  });
  it('latestByActivityIds lê todas as páginas: a revisão mais recente da página 3 conta', async () => {
    const { db, ranges } = pagingDb(many);
    const m = await new EligibilityReviewRepository(db).latestByActivityIds(ALL);
    expect(m.get('a1')!.id).toBe('rzz-final');
    expect(ranges).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });
  it('badge = filtro: latestByActivityIds e latestByProduct dão a mesma última revisão', async () => {
    const repo = new EligibilityReviewRepository(pagingDb(many).db);
    const byIds = await repo.latestByActivityIds(ALL);
    const byProduct = await repo.latestByProduct('p');
    for (const a of byIds.keys()) expect(byIds.get(a)!.id).toBe(byProduct.get(a)!.id);
    expect(byIds.size).toBe(9);
  });
  it('max-rows do servidor abaixo da página (500) → erro explícito, nunca resultado parcial', async () => {
    const { db } = pagingDb(many, 500);
    await expect(new EligibilityReviewRepository(db).latestByActivityIds(ALL)).rejects.toThrow(/incompleta/);
    await expect(new EligibilityReviewRepository(db).latestByProduct('p')).rejects.toThrow(/incompleta/);
  });
  // Revisão independente (ronda 3): com EXACTAMENTE REVIEWS_MAX_ROWS linhas a
  // última página vinha cheia, o ciclo pedia mais uma e recusava ("mais de
  // 20000") um volume que está dentro do limite.
  const exactly = (n: number): R[] => Array.from({ length: n }, (_, i) => ({
    id: `x${String(i).padStart(6, '0')}`, activity_staging_id: `a${i % 3 + 1}`,
    reviewed_at: new Date(Date.UTC(2026, 9, 1) + i * 1000).toISOString(), classification: 'unclear',
  }));
  it('regressão: exactamente REVIEWS_MAX_ROWS revisões → lidas na íntegra (aceite, não recusado)', async () => {
    const all = exactly(REVIEWS_MAX_ROWS);
    const { db, ranges } = pagingDb(all);
    const m = await new EligibilityReviewRepository(db).latestByProduct('p');
    const last = all[all.length - 1]!;
    expect(m.get(last.activity_staging_id)!.id).toBe(last.id);
    expect(m.size).toBe(3);
    // 20 páginas cheias + 1 pedido que confirma o fim (página vazia), dentro de MAX_PAGE_REQUESTS.
    expect(ranges).toHaveLength(REVIEWS_MAX_ROWS / REVIEWS_PAGE + 1);
    expect(ranges.length).toBeLessThanOrEqual(MAX_PAGE_REQUESTS);
    expect(ranges[ranges.length - 1]).toEqual([REVIEWS_MAX_ROWS, REVIEWS_MAX_ROWS + REVIEWS_PAGE - 1]);
  });
  it('REVIEWS_MAX_ROWS + 1 → recusa logo na 1.ª página (pela contagem), sem ler o resto', async () => {
    const { db, ranges } = pagingDb(exactly(REVIEWS_MAX_ROWS + 1));
    await expect(new EligibilityReviewRepository(db).latestByProduct('p')).rejects.toThrow(/mais de 20000/);
    expect(ranges).toEqual([[0, REVIEWS_PAGE - 1]]);
  });
  it('total múltiplo da página (2000) → termina na página vazia (parar pela contagem perdia linhas: ver escrita concorrente)', async () => {
    const { db, ranges } = pagingDb(exactly(2000));
    expect((await new EligibilityReviewRepository(db).latestByProduct('p')).size).toBe(3);
    expect(ranges).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });

  /**
   * Revisão de 8f9473e (achado 1): reviewed_at = now() = início da transacção
   * do INSERT, por isso uma revisão gravada DURANTE a leitura pode ordenar-se
   * antes de linhas já lidas. As seguintes deslocam-se uma posição e a página
   * seguinte relê uma linha. Parar quando "linhas lidas ≥ contagem" (com o
   * duplicado contado) saltava a ÚLTIMA linha — a revisão mais recente.
   */
  describe('escrita concorrente durante a leitura (determinística)', () => {
    // 2000 revisões; a última (r01999) é a única da actividade "alvo" e é confirmed_60plus.
    const base = (): R[] => Array.from({ length: 2000 }, (_, i) => ({
      id: `r${String(i).padStart(5, '0')}`, activity_staging_id: i === 1999 ? 'alvo' : 'outra',
      reviewed_at: new Date(Date.UTC(2026, 10, 1) + i * 1000).toISOString(),
      classification: i === 1999 ? 'confirmed_60plus' : 'unclear',
    }));
    // Antes do 2.º pedido: INSERT concorrente ordenado na zona já lida (posição ~500).
    const insertBehindCursor = (n: number, all: R[]) => {
      if (n === 1) all.push({ id: 'r-concorrente', activity_staging_id: 'outra', classification: 'unclear',
        reviewed_at: new Date(Date.UTC(2026, 10, 1) + 500 * 1000 + 1).toISOString() });
    };

    it('regressão: a revisão mais recente (última linha) não se perde', async () => {
      const { db } = pagingDb(base(), 1000, insertBehindCursor);
      const m = await new EligibilityReviewRepository(db).latestByProduct('p');
      expect(m.get('alvo')?.id).toBe('r01999'); // em 8f9473e: undefined (perdida)
    });
    it('badge e filtro continuam iguais com a escrita concorrente', async () => {
      const byIds = await new EligibilityReviewRepository(pagingDb(base(), 1000, insertBehindCursor).db).latestByActivityIds(['alvo', 'outra']);
      const byProduct = await new EligibilityReviewRepository(pagingDb(base(), 1000, insertBehindCursor).db).latestByProduct('p');
      expect(byIds.get('alvo')?.id).toBe('r01999');
      expect(byProduct.get('alvo')?.id).toBe(byIds.get('alvo')?.id);
    });
    it('histórico: sem linha duplicada e sem perder nenhuma pré-existente', async () => {
      const hist = await new EligibilityReviewRepository(pagingDb(base(), 1000, insertBehindCursor).db).listByActivity('outra');
      const ids = hist.map(r => r.id);
      expect(new Set(ids).size).toBe(ids.length); // em 8f9473e: 1 duplicado
      for (let i = 0; i < 1999; i++) expect(ids).toContain(`r${String(i).padStart(5, '0')}`);
    });
    it('escrita contínua que nunca deixa a leitura terminar → erro explícito ao fim de MAX_PAGE_REQUESTS', async () => {
      // Cada pedido acrescenta 1000 linhas novas: a página nunca vem curta.
      let k = 0;
      const flood = (_n: number, all: R[]) => {
        for (let i = 0; i < REVIEWS_PAGE; i++) all.push({ id: `f${String(k++).padStart(7, '0')}`, activity_staging_id: 'outra',
          classification: 'unclear', reviewed_at: new Date(Date.UTC(2026, 11, 1) + k * 1000).toISOString() });
      };
      const { db, ranges } = pagingDb([], 1000, flood);
      await expect(new EligibilityReviewRepository(db).latestByProduct('p')).rejects.toThrow(/não estabilizou/);
      expect(ranges).toHaveLength(MAX_PAGE_REQUESTS);
    });
  });
  it('acima do tecto de segurança → recusa explícita', async () => {
    const huge: R[] = Array.from({ length: REVIEWS_MAX_ROWS + 1 }, (_, i) => ({
      id: `h${String(i).padStart(6, '0')}`, activity_staging_id: 'a1', reviewed_at: '2026-11-01T00:00:00.000Z', classification: 'unclear',
    }));
    await expect(new EligibilityReviewRepository(pagingDb(huge).db).latestByProduct('p')).rejects.toThrow(/mais de 20000/);
  });
  it('desempate ao microssegundo (o Postgres guarda µs; Date.parse só ms)', async () => {
    const rows: R[] = [
      { id: 'b', activity_staging_id: 'a1', reviewed_at: '2026-11-27T11:47:05.566029+00:00', classification: 'unclear' },
      { id: 'a', activity_staging_id: 'a1', reviewed_at: '2026-11-27T11:47:05.56603+00:00', classification: 'confirmed_60plus' },
    ];
    const m = await new EligibilityReviewRepository(pagingDb(rows).db).latestByProduct('p');
    expect(m.get('a1')!.id).toBe('a');
    expect(tsMicros('2026-11-27T11:47:05.56603+00:00') - tsMicros('2026-11-27T11:47:05.566029+00:00')).toBe(1);
  });
});
