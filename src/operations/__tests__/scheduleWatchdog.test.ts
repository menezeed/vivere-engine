import { describe, it, expect } from 'vitest';
import { londonMonday, londonTimeToUtc, watchdogVerdict, type WatchdogRun } from '../scheduleWatchdog';

const run = (id: number, event: string, createdAt: string, job: string | null, conclusion: string | null = 'success'): WatchdogRun => ({
  id, event, createdAt,
  jobs: [{ name: 'Hora de Londres (08:17, GMT/BST)', conclusion: 'success' }, ...(job ? [{ name: job, conclusion }] : [])],
});
const ESCRITA_AGENDADA = 'Richmond (escrita agendada) em staging';

describe('datas de Londres', () => {
  it('segunda-feira da semana, incluindo a noite de domingo UTC que já é segunda em Londres (BST)', () => {
    expect(londonMonday(new Date('2026-12-08T10:43:00Z'))).toBe('2026-12-07');
    expect(londonMonday(new Date('2026-12-13T23:30:00Z'))).toBe('2026-12-07'); // domingo em GMT
    expect(londonMonday(new Date('2027-07-11T23:30:00Z'))).toBe('2027-07-12'); // 00:30 de segunda em BST
  });
  it('hora de Londres → UTC em GMT e BST', () => {
    expect(londonTimeToUtc('2026-12-14', 8, 17).toISOString()).toBe('2026-12-14T08:17:00.000Z');
    expect(londonTimeToUtc('2027-07-12', 8, 17).toISOString()).toBe('2027-07-12T07:17:00.000Z');
    expect(londonTimeToUtc('2027-07-12', 0, 0).toISOString()).toBe('2027-07-11T23:00:00.000Z');
  });
});

describe('watchdogVerdict', () => {
  it('caso real de 07/12/2026: o disparo das 20:30 ficou bloqueado e o das 21:37 escreveu → ok', () => {
    const v = watchdogVerdict([
      run(47912137031, 'schedule', '2026-12-07T20:30:16Z', ESCRITA_AGENDADA, 'skipped'),
      run(47925035914, 'schedule', '2026-12-07T21:37:40Z', ESCRITA_AGENDADA, 'success'),
    ], new Date('2026-12-08T10:43:00Z'));
    expect(v.level).toBe('ok');
    expect(v.message).toContain('47925035914');
  });

  it('execução manual em modo escrita também conta; preflight e simulação não', () => {
    const now = new Date('2026-12-15T10:43:00Z');
    expect(watchdogVerdict([run(1, 'workflow_dispatch', '2026-12-14T15:00:00Z', 'Richmond (escrita) em staging')], now).level).toBe('ok');
    expect(watchdogVerdict([run(2, 'workflow_dispatch', '2026-12-14T15:00:00Z', 'Richmond (preflight) em staging')], now).level).toBe('missing');
    expect(watchdogVerdict([run(3, 'workflow_dispatch', '2026-12-14T15:00:00Z', 'Richmond (simulacao) em staging')], now).level).toBe('missing');
  });

  it('dentro do prazo sem execução → pending; depois do prazo → missing (alerta)', () => {
    const monday = watchdogVerdict([], new Date('2026-12-14T10:43:00Z'));
    expect(monday.level).toBe('pending');
    expect(monday.deadline).toBe('2026-12-15T00:17:00.000Z'); // 08:17 GMT + 16 h
    const tuesday = watchdogVerdict([], new Date('2026-12-15T10:43:00Z'));
    expect(tuesday.level).toBe('missing');
    expect(tuesday.message).toMatch(/Run workflow/);
  });

  it('só disparos bloqueados pela porta (skipped) não contam', () => {
    expect(watchdogVerdict([run(4, 'schedule', '2026-12-14T07:20:00Z', ESCRITA_AGENDADA, 'skipped')], new Date('2026-12-15T10:43:00Z')).level).toBe('missing');
  });

  it('escrita falhada sem nenhuma com sucesso → failed; uma repetição com sucesso → ok', () => {
    const now = new Date('2026-12-14T12:00:00Z');
    const fail = run(5, 'schedule', '2026-12-14T08:20:00Z', ESCRITA_AGENDADA, 'failure');
    expect(watchdogVerdict([fail], now).level).toBe('failed');
    expect(watchdogVerdict([fail, run(6, 'workflow_dispatch', '2026-12-14T11:00:00Z', 'Richmond (escrita) em staging')], now).level).toBe('ok');
  });

  it('a correr → pending; execuções da semana anterior não contam', () => {
    const now = new Date('2026-12-15T10:43:00Z');
    expect(watchdogVerdict([run(7, 'schedule', '2026-12-14T09:00:00Z', ESCRITA_AGENDADA, null)], now).level).toBe('pending');
    expect(watchdogVerdict([run(8, 'schedule', '2026-12-07T21:37:40Z', ESCRITA_AGENDADA)], now).level).toBe('missing');
  });

  it('semana em BST: execução às 00:30 de segunda em Londres (domingo 23:30 UTC) conta', () => {
    expect(watchdogVerdict([run(9, 'workflow_dispatch', '2027-07-11T23:30:00Z', 'Richmond (escrita) em staging')], new Date('2027-07-13T10:00:00Z')).level).toBe('ok');
  });
});
