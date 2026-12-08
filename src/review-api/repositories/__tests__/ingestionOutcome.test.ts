/**
 * Dashboard: resultado de cada execução (sem novidades ≠ falhada), novas por
 * execução e só as fontes do produto. Sem BD real.
 */
import { describe, it, expect } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { newSince, runOutcome, summarizeSources, type RunRow } from '../ingestionOutcome';
import { StatsRepository } from '../StatsRepository';

const NOW = new Date('2026-12-08T22:00:00Z');
const run = (source_key: string, started_at: string, finished_at: string | null, status = 'success'): RunRow =>
  ({ source_key, status, started_at, finished_at, items_collected: 10, items_errored: 0 });
const act = (source_key: string, created_at: string) => ({ source_key, created_at });

describe('runOutcome', () => {
  const r = run('u3a_richmond', '2026-12-07T21:38:00Z', '2026-12-07T21:38:20Z');
  it('concluída com novas dentro da janela da execução (mesma fonte)', () => {
    expect(runOutcome(r, [act('u3a_richmond', '2026-12-07T21:38:10Z'), act('fish_neighbourhood_care', '2026-12-07T21:38:10Z')], NOW))
      .toEqual({ new_items: 1, outcome: 'new_items' });
  });
  it('concluída sem novas → sem novidades (não é falha)', () => {
    expect(runOutcome(r, [act('u3a_richmond', '2026-12-05T13:00:00Z')], NOW)).toEqual({ new_items: 0, outcome: 'no_news' });
  });
  it('falhada e a correr', () => {
    expect(runOutcome(run('u3a_richmond', '2026-12-07T21:38:00Z', '2026-12-07T21:39:00Z', 'failed'), [], NOW).outcome).toBe('failed');
    expect(runOutcome(run('u3a_richmond', '2026-12-08T21:58:00Z', null, 'running'), [act('u3a_richmond', '2026-12-08T21:59:00Z')], NOW))
      .toEqual({ new_items: 1, outcome: 'running' });
  });
});

describe('summarizeSources', () => {
  it('última execução por fonte, só as fontes com actividades no produto', () => {
    const runs = [
      run('prefeitura_cabo_frio', '2026-12-08T10:00:00Z', '2026-12-08T10:01:00Z'),
      run('u3a_richmond', '2026-12-07T21:38:00Z', '2026-12-07T21:38:20Z'),
      run('u3a_richmond', '2026-12-06T17:00:00Z', '2026-12-06T17:00:30Z'),
      run('greenwood_hhhvc', '2026-12-07T21:38:30Z', '2026-12-07T21:38:40Z', 'failed'),
    ];
    const acts = [act('u3a_richmond', '2026-12-06T17:00:10Z'), act('greenwood_hhhvc', '2026-12-01T00:00:00Z')];
    const s = summarizeSources(runs, acts, NOW);
    expect(s.map(x => [x.source_key, x.outcome, x.new_items])).toEqual([['u3a_richmond', 'no_news', 0], ['greenwood_hhhvc', 'failed', 0]]);
    expect(s[0]!.duration_ms).toBe(20_000);
  });
  it('produto sem actividades → sem filtro (comportamento anterior)', () => {
    expect(summarizeSources([run('x', '2026-12-08T10:00:00Z', '2026-12-08T10:01:00Z')], [], NOW)).toHaveLength(1);
  });
});

describe('newSince', () => {
  it('conta as criadas nos últimos N dias', () => {
    expect(newSince([act('a', '2026-12-08T10:00:00Z'), act('a', '2026-11-30T10:00:00Z')], 7, NOW)).toBe(1);
  });
});

describe('StatsRepository.getPlatformStats', () => {
  it('só SELECT; última execução e novas só das fontes do produto', async () => {
    const calls: unknown[][] = [];
    const tables: Record<string, unknown[]> = {
      venues_staging: [{ proposal_status: 'pending_review' }],
      activities_staging: [
        { proposal_status: 'pending_review', venue_resolution_status: 'unresolved', created_at: '2026-12-07T21:38:10Z', raw_activity_items: { source_key: 'u3a_richmond' } },
        { proposal_status: 'promoted', venue_resolution_status: 'matched', created_at: '2026-11-20T10:00:00Z', raw_activity_items: { source_key: 'greenwood_hhhvc' } },
      ],
      ingestion_runs: [
        { source_key: 'prefeitura_cabo_frio', status: 'failed', started_at: '2026-12-08T21:00:00Z', finished_at: '2026-12-08T21:01:00Z', items_collected: 3, items_errored: 3 },
        { source_key: 'u3a_richmond', status: 'success', started_at: '2026-12-07T21:38:00Z', finished_at: '2026-12-07T21:38:20Z', items_collected: 149, items_errored: 0 },
      ],
    };
    const db = { schema: () => {
      let t = '';
      const b: Record<string, unknown> = {};
      for (const m of ['from', 'select', 'eq', 'gte', 'order', 'limit', 'insert', 'update', 'upsert', 'delete']) {
        b[m] = (...a: unknown[]) => { calls.push([m, ...a]); if (m === 'from') t = a[0] as string; return b; };
      }
      b['then'] = (res: (v: unknown) => unknown) => res({ data: tables[t] ?? [], count: 1, error: null });
      return b;
    } } as unknown as SupabaseClient;

    const s = await new StatsRepository(db).getPlatformStats('p');
    expect(s.ingestion.by_source.map(x => x.source_key)).toEqual(['u3a_richmond']); // cabo_frio é de outro produto
    expect(s.ingestion).toMatchObject({ last_run_source: 'u3a_richmond', last_run_status: 'success', last_run_outcome: 'new_items', last_run_new_items: 1 });
    expect(calls.some(c => ['insert', 'update', 'upsert', 'delete'].includes(c[0] as string))).toBe(false);
  });
});
