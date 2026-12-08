/**
 * Escrita das associações seguras (só com autorização do PO). BD falsa:
 * nenhum teste toca no staging.
 */
import { describe, it, expect } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { applyAssociations, planApply } from '../venueAssociationApply';
import type { VenuePreviewReport, ActivityProposal } from '../venueAssociationPreview';
import { main } from '../../../../scripts/venue-association-preview';

const P = 'vivere-60-plus-uk-test';
const prop = (id: string, outcome: ActivityProposal['outcome'], needs_approval = false): ActivityProposal => ({
  activity_id: id, title: id, source_key: 'u3a_richmond', mention: 'x', outcome, rule: outcome === 'safe' ? 'same_source_record' : 'no_candidate', reason: '',
  venue: outcome === 'safe' ? { id: `v-${id}`, name: `V ${id}`, status: needs_approval ? 'pending_review' : 'approved', needs_approval } : null, candidates: [],
});
const report = (proposals: ActivityProposal[]) => ({ proposals } as unknown as VenuePreviewReport);

describe('planApply', () => {
  it('só as seguras; venues por aprovar retidos por omissão e incluídos só com a opção', () => {
    const r = report([prop('a', 'safe'), prop('b', 'safe', true), prop('c', 'review'), prop('d', 'not_found'), prop('e', 'kept')]);
    expect(planApply(r, { includePendingVenues: false })).toEqual({ plan: [{ activity_id: 'a', venue_id: 'v-a', venue_name: 'V a', rule: 'same_source_record' }], held: 1 });
    expect(planApply(r, { includePendingVenues: true }).plan.map(p => p.activity_id)).toEqual(['a', 'b']);
  });
});

function fakeDb(rowsUpdated: (id: string) => number) {
  const calls: unknown[][] = [];
  const db = {
    schema: () => {
      let id = '';
      const b: Record<string, unknown> = {};
      for (const m of ['from', 'update', 'eq', 'select']) {
        b[m] = (...a: unknown[]) => { calls.push([m, ...a]); if (m === 'eq' && a[0] === 'id') id = a[1] as string; return b; };
      }
      b['then'] = (res: (v: unknown) => unknown) => res({ data: Array.from({ length: rowsUpdated(id) }, () => ({ id })), error: null });
      return b;
    },
  };
  return { db: db as unknown as SupabaseClient, calls };
}

describe('applyAssociations', () => {
  it('compare-and-set: mesmo produto, ainda pending_review e unresolved; só as colunas do ER', async () => {
    const { db, calls } = fakeDb(() => 1);
    const r = await applyAssociations(db, P, [{ activity_id: 'a', venue_id: 'v1', venue_name: 'V', rule: 'alias' }]);
    expect(r).toEqual({ applied: ['a'], skipped: [] });
    expect(calls).toContainEqual(['update', { venue_resolution_status: 'matched', resolved_venue_staging_id: 'v1', resolution_confidence: 1 }]);
    for (const f of [['id', 'a'], ['product_key', P], ['proposal_status', 'pending_review'], ['venue_resolution_status', 'unresolved']]) {
      expect(calls).toContainEqual(['eq', ...f]);
    }
    expect(JSON.stringify(calls)).not.toMatch(/approved|promoted|proposal_status":/);
  });

  it('linha que mudou desde a leitura (0 actualizadas) → saltada, nunca forçada', async () => {
    const { db } = fakeDb((id) => (id === 'b' ? 0 : 1));
    const r = await applyAssociations(db, P, [
      { activity_id: 'a', venue_id: 'v', venue_name: 'V', rule: 'x' }, { activity_id: 'b', venue_id: 'v', venue_name: 'V', rule: 'x' },
    ]);
    expect(r).toEqual({ applied: ['a'], skipped: ['b'] });
  });
});

describe('CLI: guardas da escrita', () => {
  it('--apply sem --confirm=staging, ou com instantâneo, é recusado antes de qualquer leitura', async () => {
    const never = () => { throw new Error('não deve ligar à BD'); };
    await expect(main([`--product-key=${P}`, '--out=x', '--apply'], never)).rejects.toThrow(/--confirm=staging/);
    await expect(main([`--product-key=${P}`, '--out=x', '--apply', '--confirm=producao'], never)).rejects.toThrow(/--confirm=staging/);
    await expect(main([`--product-key=${P}`, '--out=x', '--apply', '--confirm=staging', '--from-snapshot=s.json'], never)).rejects.toThrow(/não aceita --from-snapshot/);
  });
});
