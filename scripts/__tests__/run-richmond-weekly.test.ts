/**
 * Execução semanal de Richmond: só staging, simulação por omissão, recusas
 * e argumentos de cada passo. Não corre os passos (sem rede, sem BD).
 */
import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { parseWeeklyArgs, stepArgs } from '../run-richmond-weekly';

const argv = (...a: string[]) => ['node', 'run-richmond-weekly.ts', ...a];

describe('parseWeeklyArgs', () => {
  it('por omissão é simulação; caminhos ficam absolutos', () => {
    const o = parseWeeklyArgs(argv('--out=saida', '--staging-snapshot=snap.csv'));
    expect(o).toMatchObject({ apply: false, out: resolve('saida'), stagingSnapshot: resolve('snap.csv') });
  });

  it('recusa: sem --out, --apply sem --confirm=staging, snapshot na escrita, opção desconhecida', () => {
    expect(() => parseWeeklyArgs(argv())).toThrow(/--out/);
    expect(() => parseWeeklyArgs(argv('--out=x', '--apply'))).toThrow(/--confirm=staging/);
    expect(() => parseWeeklyArgs(argv('--out=x', '--apply', '--confirm=production'))).toThrow(/--confirm=staging/);
    expect(() => parseWeeklyArgs(argv('--out=x', '--apply', '--confirm=staging', '--staging-snapshot=s.csv'))).toThrow(/só em simulação/);
    expect(() => parseWeeklyArgs(argv('--out=x', '--publish'))).toThrow(/opção desconhecida/);
  });

  it('preflight: só com --confirm=staging, nunca com --apply nem com instantâneo; expectativas inteiras', () => {
    expect(parseWeeklyArgs(argv('--out=x', '--preflight', '--confirm=staging', '--expect-new=0', '--expect-pending=148')))
      .toMatchObject({ preflight: true, apply: false, expect: { newRows: 0, pendingAfter: 148 } });
    expect(parseWeeklyArgs(argv('--out=x', '--apply', '--confirm=staging', '--expect-new-venues=0')).expectNewVenues).toBe(0);
    expect(() => parseWeeklyArgs(argv('--out=x', '--preflight'))).toThrow(/--preflight exige --confirm=staging/);
    expect(() => parseWeeklyArgs(argv('--out=x', '--preflight', '--apply', '--confirm=staging'))).toThrow(/não combina com --apply/);
    expect(() => parseWeeklyArgs(argv('--out=x', '--preflight', '--confirm=staging', '--staging-snapshot=s.csv'))).toThrow(/só em simulação/);
    expect(() => parseWeeklyArgs(argv('--out=x', '--expect-new=-1'))).toThrow(/inteiro/);
    expect(() => parseWeeklyArgs(argv('--out=x', '--expect-pending=abc'))).toThrow(/inteiro/);
  });
});

describe('--fontes', () => {
  it('por omissão todas; disponiveis = u3a + curadoria (sem FiSH); fish = só FiSH; outro valor recusado', async () => {
    const { SOURCE_SETS } = await import('../run-richmond-weekly');
    expect(parseWeeklyArgs(argv('--out=x')).fontes).toBe('todas');
    expect(parseWeeklyArgs(argv('--out=x', '--fontes=disponiveis', '--apply', '--confirm=staging')).fontes).toBe('disponiveis');
    expect(SOURCE_SETS.disponiveis).toEqual(['u3a', 'curadoria']);
    expect(SOURCE_SETS.fish).toEqual(['fish-preview', 'fish']);
    expect(() => parseWeeklyArgs(argv('--out=x', '--fontes=u3a'))).toThrow(/--fontes tem de ser/);
    expect(() => parseWeeklyArgs(argv('--out=x', '--fontes=toString'))).toThrow(/--fontes tem de ser/);
  });
});

describe('stepArgs', () => {
  it('simulação: u3a em --dry-run; FiSH e curadoria sem --apply; snapshot e catálogo passados a todos', () => {
    const a = stepArgs(parseWeeklyArgs(argv('--out=o', '--staging-snapshot=s.csv', '--catalog=c.csv', '--today=2026-12-07')));
    expect(a.u3a).toContain('--dry-run');
    for (const k of ['u3a', 'fish', 'curadoria'] as const) {
      expect(a[k]).toContain(`--staging-snapshot=${resolve('s.csv')}`);
      expect(a[k]).toContain(`--catalog=${resolve('c.csv')}`);
      expect(a[k]).not.toContain('--apply');
    }
    expect(a.fish[0]).toBe(`--snapshot=${resolve('o', 'fish-preview.json')}`);
    expect(a['fish-preview']).toContain('--today=2026-12-07');
  });

  it('escrita: --apply --confirm=staging na FiSH e na curadoria; u3a sem --dry-run; nunca snapshot', () => {
    const a = stepArgs(parseWeeklyArgs(argv('--out=o', '--apply', '--confirm=staging')));
    expect(a.u3a).not.toContain('--dry-run');
    expect(a.fish).toEqual(expect.arrayContaining(['--apply', '--confirm=staging']));
    expect(a.curadoria).toEqual(expect.arrayContaining(['--apply', '--confirm=staging']));
    expect([...a.u3a, ...a.fish, ...a.curadoria].some((x) => x.startsWith('--staging-snapshot'))).toBe(false);
    expect([...a.u3a, ...a.fish, ...a.curadoria].some((x) => /publish|approve|promote/i.test(x))).toBe(false);
  });
});

describe('preflight/escrita: o envGuard recusa antes de qualquer ligação', () => {
  it('sem VIVERE_ENV, ou com o URL da produção, recusa (nenhum pedido de rede)', async () => {
    const { vi } = await import('vitest');
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { main } = await import('../run-richmond-weekly');
    const { _resetSupabaseClient } = await import('../../src/persistence/client/supabase');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const out = mkdtempSync(join(tmpdir(), 'richmond-preflight-'));
    try {
      _resetSupabaseClient();
      vi.stubEnv('VIVERE_ENV', '');
      await expect(main(argv(`--out=${out}`, '--preflight', '--confirm=staging'))).rejects.toThrow(/VIVERE_ENV/);
      _resetSupabaseClient();
      vi.stubEnv('VIVERE_ENV', 'staging');
      vi.stubEnv('SUPABASE_URL', 'https://ccpqngyupukdefaqvzgl.supabase.co');
      await expect(main(argv(`--out=${out}`, '--apply', '--confirm=staging'))).rejects.toThrow(/produção/i);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      fetchSpy.mockRestore();
      _resetSupabaseClient();
    }
  });
});
