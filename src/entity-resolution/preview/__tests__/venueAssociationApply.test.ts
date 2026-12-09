/**
 * Escrita das associações seguras (só com autorização do PO). BD falsa:
 * nenhum teste toca no staging.
 */
import { describe, it, expect } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { applyAssociations, assertExpectedCount, planApply, undoAssociations, verifyApplied } from '../venueAssociationApply';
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

function fakeDb(rowsUpdated: (id: string) => number, selectRows: unknown[] = []) {
  const calls: unknown[][] = [];
  const db = {
    schema: () => {
      let id = '';
      const b: Record<string, unknown> = {};
      let updating = false;
      for (const m of ['from', 'update', 'eq', 'in', 'select']) {
        b[m] = (...a: unknown[]) => { calls.push([m, ...a]); if (m === 'update') updating = true; if (m === 'eq' && a[0] === 'id') id = a[1] as string; return b; };
      }
      b['then'] = (res: (v: unknown) => unknown) => res({ data: updating ? Array.from({ length: rowsUpdated(id) }, () => ({ id })) : selectRows, error: null });
      return b;
    },
  };
  return { db: db as unknown as SupabaseClient, calls };
}

describe('applyAssociations', () => {
  it('compare-and-set: mesmo produto, ainda pending_review e unresolved; só as colunas do ER', async () => {
    const { db, calls } = fakeDb(() => 1);
    const r = await applyAssociations(db, P, [{ activity_id: 'a', venue_id: 'v1', venue_name: 'V', rule: 'alias' }]);
    expect(r).toEqual({ applied: [{ activity_id: 'a', venue_id: 'v1', venue_name: 'V', rule: 'alias' }], skipped: [] });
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
    expect(r.applied.map(x => x.activity_id)).toEqual(['a']);
    expect(r.skipped).toEqual(['b']);
  });
});

describe('assertExpectedCount', () => {
  const plan = [{ activity_id: 'a', venue_id: 'v', venue_name: 'V', rule: 'x' }];
  it('exige o número aprovado e recusa qualquer diferença', () => {
    expect(() => assertExpectedCount(plan, undefined)).toThrow(/--esperado/);
    expect(() => assertExpectedCount(plan, 2)).toThrow(/plano com 1 associações, aprovadas 2: nada foi escrito/);
    expect(() => assertExpectedCount(plan, 1)).not.toThrow();
  });
});

describe('verifyApplied', () => {
  const applied = [{ activity_id: 'a', venue_id: 'v1', venue_name: 'V', rule: 'x' }, { activity_id: 'b', venue_id: 'v2', venue_name: 'V', rule: 'x' }];
  it('só SELECT; divergente se não estiver matched no venue gravado (ou desaparecer)', async () => {
    const { db, calls } = fakeDb(() => 0, [{ id: 'a', venue_resolution_status: 'matched', resolved_venue_staging_id: 'v1' }]);
    expect(await verifyApplied(db, P, applied)).toEqual({ ok: 1, divergent: ['b'] });
    expect(calls.some(c => c[0] === 'update')).toBe(false);
    const other = fakeDb(() => 0, [
      { id: 'a', venue_resolution_status: 'matched', resolved_venue_staging_id: 'v9' }, { id: 'b', venue_resolution_status: 'unresolved', resolved_venue_staging_id: null }]);
    expect(await verifyApplied(other.db, P, applied)).toEqual({ ok: 0, divergent: ['a', 'b'] });
  });
});

describe('undoAssociations', () => {
  it('só reverte o que continua exactamente como foi gravado; o resto fica', async () => {
    const { db, calls } = fakeDb((id) => (id === 'b' ? 0 : 1));
    const r = await undoAssociations(db, P, [{ activity_id: 'a', venue_id: 'v1', venue_name: 'V', rule: 'x' }, { activity_id: 'b', venue_id: 'v1', venue_name: 'V', rule: 'x' }]);
    expect(r).toEqual({ reverted: ['a'], kept: ['b'] });
    expect(calls).toContainEqual(['update', { venue_resolution_status: 'unresolved', resolved_venue_staging_id: null, resolution_confidence: null }]);
    for (const f of [['product_key', P], ['proposal_status', 'pending_review'], ['venue_resolution_status', 'matched'], ['resolved_venue_staging_id', 'v1'], ['resolution_confidence', 1]]) {
      expect(calls).toContainEqual(['eq', ...f]);
    }
  });
});

describe('CLI: guardas da escrita', () => {
  it('--apply sem --confirm=staging, ou com instantâneo, é recusado antes de qualquer leitura', async () => {
    const never = () => { throw new Error('não deve ligar à BD'); };
    await expect(main([`--product-key=${P}`, '--out=x', '--apply'], never)).rejects.toThrow(/--confirm=staging/);
    await expect(main([`--product-key=${P}`, '--out=x', '--apply', '--confirm=producao'], never)).rejects.toThrow(/--confirm=staging/);
    await expect(main([`--product-key=${P}`, '--out=x', '--apply', '--confirm=staging', '--from-snapshot=s.json'], never)).rejects.toThrow(/não aceita --from-snapshot/);
    await expect(main([`--product-key=${P}`, '--out=x', '--apply', '--confirm=staging'], never)).rejects.toThrow(/--esperado/);
    await expect(main([`--product-key=${P}`, '--out=x', '--apply', '--confirm=staging', '--esperado=abc'], never)).rejects.toThrow(/--esperado/);
    await expect(main([`--product-key=${P}`, '--out=x', '--desfazer=a.json'], never)).rejects.toThrow(/--desfazer exige --confirm=staging/);
    await expect(main([`--product-key=${P}`, '--out=x', '--apply', '--desfazer=a.json', '--confirm=staging'], never)).rejects.toThrow(/exclusivos/);
  });
});
