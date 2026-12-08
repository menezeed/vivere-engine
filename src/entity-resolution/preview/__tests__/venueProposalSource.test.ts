/**
 * Fonte de propostas de venue para a triagem: só SELECT; produto sem
 * configuração → nenhuma leitura e nenhuma proposta.
 */
import { describe, it, expect } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createVenueProposalSource } from '../venueProposalSource';
import { UK_PILOT_PRODUCT } from '../../../collectors/u3a-siteworks/config';

const P = UK_PILOT_PRODUCT;
function fakeDb() {
  const calls: unknown[][] = [];
  const data: Record<string, { data: unknown[]; count: number | null }> = {
    activities_staging: { count: 2, data: [
      { id: 'a1', product_key: P, proposal_status: 'pending_review', venue_resolution_status: 'unresolved', raw_activity_items: { title: 'Walk', source_key: 'u3a_richmond', venue_mention_raw_text: 'ETNA', postcode: null, venue_source_item_id: null } },
      { id: 'a2', product_key: P, proposal_status: 'pending_review', venue_resolution_status: 'unresolved', raw_activity_items: { title: 'Choir', source_key: 'u3a_richmond', venue_mention_raw_text: 'Teddington', postcode: null, venue_source_item_id: null } },
    ] },
    venues_staging: { count: 1, data: [{ id: 'v1', product_key: P, name: 'ETNA', city: null, proposal_status: 'approved', raw_venue_items: { address: '13 Rosslyn Road TW1 2AR', lat: 51.454999, lng: -0.315091, source_key: 'u3a_richmond', source_item_id: 'venue:508' } }] },
    venue_resolution_decisions: { count: null, data: [] },
  };
  const db = { schema: () => {
    let t = '';
    const b: Record<string, unknown> = {};
    for (const m of ['from', 'select', 'eq', 'order', 'range', 'insert', 'update', 'upsert', 'delete']) b[m] = (...a: unknown[]) => { calls.push([m, ...a]); if (m === 'from') t = a[0] as string; return b; };
    b['then'] = (res: (v: unknown) => unknown) => res({ ...data[t]!, error: null });
    return b;
  } };
  return { db: db as unknown as SupabaseClient, calls };
}

describe('createVenueProposalSource', () => {
  it('produto com configuração (ficheiro real): propostas por actividade, só SELECT', async () => {
    const { db, calls } = fakeDb();
    const m = await createVenueProposalSource(db)(P);
    expect(m.get('a1')).toMatchObject({ outcome: 'safe', venue_name: 'ETNA', needs_approval: false });
    expect(m.get('a2')).toMatchObject({ outcome: 'not_found', venue_name: null });
    expect(calls.some(c => ['insert', 'update', 'upsert', 'delete'].includes(c[0] as string))).toBe(false);
  });

  it('produto sem configuração → mapa vazio, sem ler a BD', async () => {
    const { db, calls } = fakeDb();
    expect((await createVenueProposalSource(db)('vivere-60-mais')).size).toBe(0);
    expect(calls).toEqual([]);
  });
});
