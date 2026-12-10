/**
 * Vigia do agendamento: CLI (ficheiro → veredicto, código de saída, resumo) e
 * invariantes do workflow (só leitura, sem segredos, sem staging/produção).
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { main } from '../richmond-schedule-watchdog';

const WRITE = { name: 'Richmond (escrita agendada) em staging', conclusion: 'success' };
function files(runs: unknown) {
  const dir = mkdtempSync(join(tmpdir(), 'vigia-'));
  const f = join(dir, 'runs.json');
  const summary = join(dir, 'summary.md');
  writeFileSync(f, JSON.stringify(runs));
  writeFileSync(summary, '');
  return { f, summary };
}

describe('CLI do vigia', () => {
  it('recolha feita → 0 e resumo', () => {
    const { f, summary } = files([{ id: 1, event: 'schedule', createdAt: '2026-12-07T21:37:40Z', jobs: [WRITE] }]);
    const r = main([`--runs=${f}`, '--now=2026-12-08T10:43:00Z'], { GITHUB_STEP_SUMMARY: summary });
    expect(r).toMatchObject({ code: 0, verdict: { level: 'ok' } });
    expect(readFileSync(summary, 'utf8')).toContain('Estado: **ok**');
  });
  it('prazo passado sem recolha → 1 (o GitHub notifica)', () => {
    const { f } = files([]);
    expect(main([`--runs=${f}`, '--now=2026-12-15T10:43:00Z'], {}).code).toBe(1);
  });
  it('entrada inválida → erro', () => {
    expect(() => main([], {})).toThrow(/uso/);
    const { f } = files({ nao: 'array' });
    expect(() => main([`--runs=${f}`], {})).toThrow(/array/);
  });
});

describe('workflow richmond-vigia.yml', () => {
  const wf = readFileSync(join(__dirname, '..', '..', '.github', 'workflows', 'richmond-vigia.yml'), 'utf8').replace(/\r\n/g, '\n');
  const active = wf.split('\n').filter(l => !/^\s*#/.test(l)).join('\n');

  it('diário e manual; permissões só de leitura', () => {
    expect(active).toMatch(/schedule:\n\s+- cron: '43 10 \* \* \*'\n\s+workflow_dispatch:/);
    expect(active).toMatch(/permissions:\n {2}actions: read\n {2}contents: read\n\n/);
    expect(active).not.toMatch(/: write/);
  });
  it('sem segredos, sem Environment, sem staging nem produção', () => {
    expect(active).not.toMatch(/secrets\.|environment:|supabase|SUPABASE|VIVERE_ENV|--apply/i);
    expect(active.match(/\$\{\{ github\.token \}\}/g)).toHaveLength(1);
  });
  it('lista execuções do workflow semanal e entrega ao veredicto', () => {
    expect(active).toContain('gh run list --repo "$REPO" --workflow ingest-richmond-staging.yml');
    expect(active).toContain('npx tsx scripts/richmond-schedule-watchdog.ts --runs=com-jobs.json');
    // Nenhuma expressão ${{ }} dentro dos blocos run.
    for (const m of active.matchAll(/run: \|\n((?:\s{10}.*\n?)+)/g)) expect(m[1]).not.toContain('${{');
  });
});
