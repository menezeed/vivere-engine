/**
 * Vigia do agendamento semanal de Richmond (workflow richmond-vigia.yml).
 * Lê um ficheiro JSON com as execuções do workflow semanal e os seus jobs
 * (produzido pelo `gh` no workflow, só leitura) e decide se a recolha desta
 * semana aconteceu. Sem rede, sem segredos, sem escrita em nenhum sistema.
 *
 *   npx tsx scripts/richmond-schedule-watchdog.ts --runs=<execucoes.json> [--now=<ISO>]
 *
 * Saída: 0 = ok/pending; 1 = missing/failed (o GitHub notifica a falha do workflow).
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { watchdogVerdict, type WatchdogRun, type WatchdogVerdict } from '../src/operations/scheduleWatchdog';

const arg = (argv: string[], name: string) => argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);

export function main(argv = process.argv.slice(2), env: NodeJS.ProcessEnv = process.env): { code: number; verdict: WatchdogVerdict } {
  const file = arg(argv, 'runs');
  if (!file) throw new Error('uso: --runs=<execucoes.json> [--now=<ISO>]');
  const runs = JSON.parse(readFileSync(file, 'utf8')) as WatchdogRun[];
  if (!Array.isArray(runs)) throw new Error('execuções: esperado um array JSON');
  const now = arg(argv, 'now') ? new Date(arg(argv, 'now')!) : new Date();
  const verdict = watchdogVerdict(runs, now);
  const alert = verdict.level === 'missing' || verdict.level === 'failed';
  const line = `Richmond semanal: ${verdict.level.toUpperCase()}: ${verdict.message}`;
  console.log(alert ? `::error title=Richmond semanal::${verdict.message}` : verdict.level === 'pending' ? `::notice title=Richmond semanal::${verdict.message}` : line);
  if (env['GITHUB_STEP_SUMMARY']) {
    appendFileSync(env['GITHUB_STEP_SUMMARY'], `## Vigia do agendamento de Richmond\n\n- Estado: **${verdict.level}**\n- ${verdict.message}\n- Semana desde ${verdict.weekStart}; prazo ${verdict.deadline}\n`);
  }
  return { code: alert ? 1 : 0, verdict };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try { process.exit(main().code); } catch (err) { console.error(err instanceof Error ? err.message : String(err)); process.exit(2); }
}
