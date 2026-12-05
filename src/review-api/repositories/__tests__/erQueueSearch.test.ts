/**
 * Fila de Entity Resolution: a pesquisa tem de ir ao SERVIDOR. Antes, a UI carregava
 * 100 de 148 linhas e filtrava só no browser; a FLexercise (posição 147) nunca aparecia.
 * Cliente supabase-js REAL com fetch capturado: verifica o pedido PostgREST exacto. Sem rede.
 */
import { describe, it, expect } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { EntityResolutionReviewRepository, erSearchTerm } from '../EntityResolutionReviewRepository';

function capture() {
  const urls: URL[] = [];
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    urls.push(u);
    if ((init?.method ?? 'GET') === 'HEAD') return new Response(null, { status: 200, headers: { 'content-range': '*/1' } });
    const body = u.pathname.endsWith('/activities_staging')
      ? [{ id: '7430d092-eef9-49c2-982c-633c7579f895', product_key: 'p', venue_resolution_status: 'unresolved', resolution_confidence: null,
           resolved_venue_staging_id: null, created_at: '2026-11-26T12:00:00Z',
           raw_activity_items: { title: 'FLexercise Over 60s', venue_mention_raw_text: 'Greenwood Community Centre', venue_mention_confidence_hint: 'explicit_name' } }]
      : [];
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', 'content-range': '0-0/1' } });
  };
  const db = createClient('http://stub.local', 'stub', { global: { fetch: fetchImpl as typeof fetch }, auth: { persistSession: false } });
  return { db, urls };
}

describe('EntityResolutionReviewRepository.listQueue — pesquisa no servidor', () => {
  it('pesquisa → filtro or() no título OU na menção do local, aplicado pelo PostgREST (inner join)', async () => {
    const { db, urls } = capture();
    const r = await new EntityResolutionReviewRepository(db as never).listQueue({ product_key: 'p', search: 'FLexercise', pageSize: 100 });
    const q = urls[0]!;
    expect(q.pathname).toMatch(/\/activities_staging$/);
    expect(q.searchParams.get('raw_activity_items.or')).toBe('(title.ilike.*FLexercise*,venue_mention_raw_text.ilike.*FLexercise*)');
    expect(q.searchParams.get('select')).toMatch(/raw_activity_items!inner/);
    expect(q.searchParams.get('order')).toBe('resolution_confidence.desc.nullslast,id.asc');
    expect(r.items.map((i) => i.title)).toEqual(['FLexercise Over 60s']);
    expect(r.items[0]!.candidateCount).toBe(1);
  });

  it('sem pesquisa: nenhum filtro de texto (comportamento anterior), ordem estável', async () => {
    const { db, urls } = capture();
    await new EntityResolutionReviewRepository(db as never).listQueue({ product_key: 'p', status: 'unresolved' });
    expect(urls[0]!.searchParams.has('raw_activity_items.or')).toBe(false);
    expect(urls[0]!.searchParams.get('venue_resolution_status')).toBe('eq.unresolved');
  });

  it('só leitura: nenhum pedido de escrita', async () => {
    const { db, urls } = capture();
    await new EntityResolutionReviewRepository(db as never).listQueue({ product_key: 'p', search: 'Greenwood' });
    expect(urls.every((u) => !u.searchParams.has('on_conflict'))).toBe(true);
  });
});

describe('erSearchTerm', () => {
  it('retira a sintaxe do filtro e curingas; vazio → null', () => {
    expect(erSearchTerm('FLexercise')).toBe('FLexercise');
    expect(erSearchTerm('  a,b(c)"d\\e%f_g*h:i.j  ')).toBe('a b c d e f g h i j');
    expect(erSearchTerm('   ')).toBeNull();
    expect(erSearchTerm(undefined)).toBeNull();
    expect(erSearchTerm('x'.repeat(300))).toHaveLength(100);
  });
});
