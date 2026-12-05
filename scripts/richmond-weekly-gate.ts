/**
 * Porta e relatório da execução semanal de Richmond (GitHub Actions).
 * Só lê ficheiros já escritos pelo run-richmond-weekly.ts; sem BD, sem rede,
 * sem variáveis de ambiente.
 *
 *   npx tsx scripts/richmond-weekly-gate.ts preflight <pasta do preflight>
 *     → código 0 só se a porta passar (staging, ligação chave↔projecto
 *       confirmada, sem falhas nem runs em "running"); escreve porta.json.
 *   npx tsx scripts/richmond-weekly-gate.ts report <pasta do preflight> [<pasta da execução>] --modo=<preflight|simulacao|escrita>
 *     → escreve relatorio.json e relatorio.md (na pasta da execução, ou na do
 *       preflight) e imprime o Markdown; código 1 se o resultado for FALHOU.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildWeeklyRunReport, preflightGate, renderWeeklyRunReport, type CheckpointFile, type PreflightFile } from '../src/operations/richmondWeeklyGate';
import type { RunSummary } from '../src/operations/richmondWeeklyReport';

const MODES = ['preflight', 'simulacao', 'escrita'] as const;

function readJson<T>(path: string): T | null {
  if (!existsSync(path)) return null;
  try { return JSON.parse(readFileSync(path, 'utf8')) as T; } catch { return null; }
}

export function main(argv: readonly string[] = process.argv): number {
  const [cmd, ...rest] = argv.slice(2);
  const positional = rest.filter((a) => !a.startsWith('--'));
  const pfDir = positional[0] ? resolve(positional[0]) : undefined;
  if (!pfDir) throw new Error('uso: preflight <pasta> | report <pasta preflight> [<pasta execução>] --modo=…');
  const gate = preflightGate(readJson<PreflightFile>(join(pfDir, 'preflight.json')));

  if (cmd === 'preflight') {
    writeFileSync(join(pfDir, 'porta.json'), JSON.stringify(gate, null, 2));
    console.log(`ligacao_chave_projecto=${gate.ligacao_chave_projecto} porta=${gate.ok ? 'OK' : 'FALHOU'}`);
    for (const f of gate.falhas) console.log(`  - ${f}`);
    return gate.ok && gate.ligacao_chave_projecto === 'confirmada' ? 0 : 1;
  }
  if (cmd === 'report') {
    const modo = rest.find((a) => a.startsWith('--modo='))?.slice('--modo='.length) ?? '';
    if (!(MODES as readonly string[]).includes(modo)) throw new Error(`--modo tem de ser ${MODES.join('|')}`);
    const runDir = positional[1] ? resolve(positional[1]) : pfDir;
    const report = buildWeeklyRunReport({
      modo, preflight: gate,
      resumo: modo === 'preflight' ? null : readJson<RunSummary>(join(runDir, 'resumo.json')),
      checkpoint: modo === 'escrita' ? readJson<CheckpointFile>(join(runDir, 'checkpoint.json')) : null,
    });
    const md = renderWeeklyRunReport(report);
    writeFileSync(join(runDir, 'relatorio.json'), JSON.stringify(report, null, 2));
    writeFileSync(join(runDir, 'relatorio.md'), md);
    console.log(md);
    // OK_FONTES_SELECCIONADAS é PASS só para as fontes executadas (as pendentes ficam no relatório).
    return report.resultado === 'FALHOU' ? 1 : 0;
  }
  throw new Error(`comando desconhecido: ${cmd ?? '(nenhum)'}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try { process.exit(main()); } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }
}
