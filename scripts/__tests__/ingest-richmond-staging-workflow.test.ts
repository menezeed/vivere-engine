/**
 * Invariantes do workflow semanal de Richmond (.github/workflows/ingest-richmond-staging.yml).
 * Verificação textual (sem dependência de YAML): só staging, agendamento
 * desactivado, sem concorrência, segredos nunca impressos nem interpolados em scripts.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const wf = readFileSync(join(__dirname, '..', '..', '.github', 'workflows', 'ingest-richmond-staging.yml'), 'utf8').replace(/\r\n/g, '\n'); // CRLF em checkouts Windows
const active = wf.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

describe('workflow semanal de Richmond', () => {
  it('só execução manual: agendamento desactivado (cron apenas em comentário)', () => {
    expect(active).toMatch(/^on:\n {2}workflow_dispatch:/m);
    expect(active).not.toMatch(/schedule:|cron:/);
    expect(wf).toMatch(/#\s+schedule:/);
  });

  it('permissões mínimas, Environment staging, só a main, sem concorrência', () => {
    expect(active).toMatch(/^permissions:\n {2}contents: read\n/m);
    expect(active).not.toMatch(/write-all|contents: write|id-token/);
    expect(active).toMatch(/environment: staging/);
    expect(active).toMatch(/github\.ref == 'refs\/heads\/main'/);
    expect(active).toMatch(/concurrency:\n {2}group: richmond-staging-ingest\n {2}cancel-in-progress: false/);
  });

  it('projecto do staging fixo; nada da produção', () => {
    expect(active).toContain('SUPABASE_URL: https://jvtcgomwbfojsttepcfc.supabase.co');
    expect(active).toContain('VIVERE_ENV: staging');
    expect(wf).not.toContain('ccpqngyupukdefaqvzgl');
    expect(active).not.toMatch(/^\s+VIVERE_PRODUCTION_CONFIRM:\s/m);
  });

  it('reutiliza o comando validado; escrita só com --apply --confirm=staging depois da porta', () => {
    expect(active).toContain('npx tsx scripts/run-richmond-weekly.ts');
    expect(active).toContain('--preflight --confirm=staging');
    expect(active).toContain('--apply --confirm=staging');
    expect(active.indexOf('richmond-weekly-gate.ts preflight')).toBeLessThan(active.indexOf('--apply --confirm=staging'));
    expect(active).not.toMatch(/publish|approve|promote|migration|db push/i);
  });

  it('segredo só por env nos passos que o usam; inputs nunca interpolados em run', () => {
    const secretUses = active.match(/\$\{\{\s*secrets\.[A-Z_]+\s*\}\}/g) ?? [];
    expect(new Set(secretUses)).toEqual(new Set(['${{ secrets.STAGING_SUPABASE_SERVICE_KEY }}']));
    for (const m of active.matchAll(/^\s+SUPABASE_SERVICE_KEY: (.+)$/gm)) expect(m[1]).toBe('${{ secrets.STAGING_SUPABASE_SERVICE_KEY }}');
    // Nenhuma expressão ${{ }} dentro dos blocos run: (evita injecção e impressão de segredos).
    const runBlocks = [...active.matchAll(/run: \|\n((?:\s{10}.*\n?)+)/g)].map((m) => m[1]!);
    expect(runBlocks.length).toBeGreaterThan(4);
    for (const b of runBlocks) expect(b).not.toContain('${{');
    expect(active).not.toMatch(/echo[^\n]*SUPABASE_SERVICE_KEY"?\s*$/m);
  });

  it('fontes: disponiveis por omissão (FiSH pendente), passadas por env à simulação e à escrita', () => {
    expect(active).toMatch(/fontes:\n(?:\s+.*\n)*?\s+options: \[disponiveis, todas\]\n\s+default: disponiveis/);
    expect(active).toContain("FONTES: ${{ inputs.fontes || 'disponiveis' }}");
    expect(active.match(/--fontes="\$FONTES"/g)).toHaveLength(2);
  });

  it('relatório sempre gerado; artefacto só se nenhum ficheiro contiver a chave', () => {
    expect(active).toMatch(/Relatório da execução\n\s+if: always\(\)/);
    expect(active).toContain('GITHUB_STEP_SUMMARY');
    expect(active).toMatch(/grep -rqF -- "\$SUPABASE_SERVICE_KEY" "\$OUT"/);
    expect(active).toMatch(/if: always\(\) && steps\.sem_chave\.outcome == 'success'\n\s+uses: actions\/upload-artifact@v4/);
  });
});
