/**
 * CLI da porta/relatório (scripts/richmond-weekly-gate.ts): códigos de saída.
 * Só ficheiros temporários; sem BD, sem rede.
 */
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../richmond-weekly-gate';

const REF = 'jvtcgomwbfojsttepcfc';
function dirs(fontesPendentes: string[], falhou = false) {
  const root = mkdtempSync(join(tmpdir(), 'richmond-gate-'));
  const pf = join(root, '1-preflight'); const run = join(root, '2-execucao');
  mkdirSync(pf); mkdirSync(run);
  writeFileSync(join(pf, 'preflight.json'), JSON.stringify({
    ambiente: { environment: 'staging', project_ref: REF, url: `https://${REF}.supabase.co` },
    staging: { linhas: 148, runs_em_running: [], venues: { linhas: 26 } }, falhas: [],
  }));
  writeFileSync(join(run, 'resumo.json'), JSON.stringify({
    modo: 'DRY-RUN', catalogo: 'não verificado', fontes: [], alertas: [], falhou, fontes_pendentes: fontesPendentes,
    totais: { recolhidos: 133, novos: 0, ja_em_staging: 137, duplicados_catalogo: 0, pending_review: 148 },
  }));
  return { pf, run };
}
const argv = (...a: string[]) => ['node', 'richmond-weekly-gate.ts', ...a];

describe('richmond-weekly-gate report: código de saída', () => {
  it('OK_FONTES_SELECCIONADAS (FiSH pendente) → 0; FALHOU → 1', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const a = dirs(['fish_neighbourhood_care']);
      expect(main(argv('report', a.pf, a.run, '--modo=simulacao'))).toBe(0);
      const b = dirs(['fish_neighbourhood_care'], true);
      expect(main(argv('report', b.pf, b.run, '--modo=simulacao'))).toBe(1);
      const c = dirs([]);
      expect(main(argv('report', c.pf, c.run, '--modo=simulacao'))).toBe(0);
    } finally { log.mockRestore(); }
  });
});
