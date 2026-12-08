/**
 * Vigia do agendamento semanal de Richmond. SÓ LEITURA (lista de execuções do
 * GitHub Actions). Decide se a recolha de segunda-feira desta semana aconteceu.
 *
 * Conta como recolha feita: uma execução do workflow semanal (agendada ou
 * manual) desde segunda 00:00 de Londres cujo job de escrita ("Richmond
 * (escrita…) em staging") terminou com success. Disparos bloqueados pela porta
 * horária (job skipped) e execuções preflight/simulação não contam.
 *
 * Veredicto:
 *   ok       recolha feita esta semana;
 *   failed   houve tentativa de escrita e falhou (e nenhuma teve sucesso);
 *   pending  ainda dentro do prazo (o GitHub pode atrasar: 07/12/2026 foram 13h37);
 *   missing  prazo passado e nenhuma recolha → alerta.
 */
export interface WatchdogRun {
  id: number;
  event: string;
  createdAt: string;
  /** Jobs da execução: nome e conclusão (null = ainda a correr). */
  jobs: Array<{ name: string; conclusion: string | null }>;
}

export type WatchdogLevel = 'ok' | 'failed' | 'pending' | 'missing';
export interface WatchdogVerdict { level: WatchdogLevel; message: string; weekStart: string; deadline: string }

/** Desvio de Londres face a UTC em minutos, num instante (mesma técnica ICU do workflow). */
function londonOffsetMinutes(d: Date): number {
  const t = (z: string) => new Date(d.toLocaleString('en-US', { timeZone: z })).getTime();
  return Math.round((t('Europe/London') - t('UTC')) / 60_000);
}

/** Instante UTC de uma hora local de Londres numa data (AAAA-MM-DD). */
export function londonTimeToUtc(ymd: string, hh: number, mm: number): Date {
  const guess = new Date(`${ymd}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00Z`);
  return new Date(guess.getTime() - londonOffsetMinutes(guess) * 60_000);
}

/** Segunda-feira (data de Londres) da semana de `now`. */
export function londonMonday(now: Date): string {
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const d = new Date(`${ymd}T12:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7; // segunda = 0
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}

const WRITE_JOB = /^Richmond \(escrita[^)]*\) em staging$/;

export function watchdogVerdict(runs: readonly WatchdogRun[], now: Date, opts: { hour?: number; minute?: number; graceHours?: number } = {}): WatchdogVerdict {
  const { hour = 8, minute = 17, graceHours = 16 } = opts;
  const monday = londonMonday(now);
  const weekStart = londonTimeToUtc(monday, 0, 0);
  const deadline = new Date(londonTimeToUtc(monday, hour, minute).getTime() + graceHours * 3_600_000);
  const base = { weekStart: weekStart.toISOString(), deadline: deadline.toISOString() };

  const thisWeek = runs.filter(r => (r.event === 'schedule' || r.event === 'workflow_dispatch') && Date.parse(r.createdAt) >= weekStart.getTime());
  const writes = thisWeek.flatMap(r => r.jobs.filter(j => WRITE_JOB.test(j.name)).map(j => ({ run: r, conclusion: j.conclusion })));
  const ok = writes.find(w => w.conclusion === 'success');
  if (ok) return { ...base, level: 'ok', message: `recolha desta semana feita (execução ${ok.run.id}, ${ok.run.event}, ${ok.run.createdAt})` };
  const running = writes.find(w => w.conclusion === null);
  if (running) return { ...base, level: 'pending', message: `recolha a correr (execução ${running.run.id})` };
  const failed = writes.find(w => w.conclusion !== 'skipped');
  if (failed) return { ...base, level: 'failed', message: `a recolha desta semana falhou (execução ${failed.run.id}: ${failed.conclusion}); nenhuma outra teve sucesso` };
  if (now.getTime() < deadline.getTime()) return { ...base, level: 'pending', message: `ainda sem recolha esta semana; prazo até ${deadline.toISOString()} (o GitHub pode atrasar o disparo)` };
  return { ...base, level: 'missing', message: `nenhuma recolha de escrita desde ${weekStart.toISOString()} (segunda ${monday}); o agendamento não ocorreu ou ficou bloqueado. Correr manualmente: Actions → Richmond semanal (staging) → Run workflow (modo escrita).` };
}
