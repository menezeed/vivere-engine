import { describe, it, expect } from 'vitest';
import { neighbours, parseTriageParam, scheduleLines, triageSummary, TRIAGE_TABS } from '../triageView';

describe('triageView', () => {
  it('três separadores, na ordem do contrato', () => {
    expect(TRIAGE_TABS.map(t => t.value)).toEqual(['ready', 'attention', 'not_eligible']);
  });

  it('parseTriageParam aceita só os três grupos', () => {
    expect(parseTriageParam('ready')).toBe('ready');
    expect(parseTriageParam('not_eligible')).toBe('not_eligible');
    expect(parseTriageParam('decided')).toBeUndefined();
    expect(parseTriageParam('approved')).toBeUndefined();
    expect(parseTriageParam(undefined)).toBeUndefined();
  });

  it('neighbours: anterior/seguinte e posição; id fora da página → nada', () => {
    const ids = ['a', 'b', 'c'];
    expect(neighbours(ids, 'a')).toEqual({ prev: null, next: 'b', position: 1 });
    expect(neighbours(ids, 'b')).toEqual({ prev: 'a', next: 'c', position: 2 });
    expect(neighbours(ids, 'c')).toEqual({ prev: 'b', next: null, position: 3 });
    expect(neighbours(ids, 'z')).toEqual({ prev: null, next: null, position: null });
    expect(neighbours(ids, undefined)).toEqual({ prev: null, next: null, position: null });
  });

  it('triageSummary: primeiro motivo com contagem; senão a verificação; decidida → nada', () => {
    expect(triageSummary({ group: 'attention', reasons: ['sem horário', 'venue por associar'], checks: [] })).toBe('sem horário (+1)');
    expect(triageSummary({ group: 'attention', reasons: ['sem horário'], checks: ['x'] })).toBe('sem horário');
    expect(triageSummary({ group: 'ready', reasons: [], checks: ['confirmar 60+'] })).toBe('confirmar 60+');
    expect(triageSummary({ group: 'ready', reasons: [], checks: [] })).toBeNull();
    expect(triageSummary({ group: 'decided', reasons: [], checks: [] })).toBeNull();
    expect(triageSummary(undefined)).toBeNull();
  });

  it('scheduleLines: hora, fim, período e excedente', () => {
    const r = scheduleLines([
      { date: '2026-12-14', time: '10:00', end_date: null, end_time: '11:30' },
      { date: '2026-12-21', time: null, end_date: '2026-12-22', end_time: null },
      { date: '2026-12-28', time: '10:00', end_date: '2026-12-28', end_time: null },
      { date: '2027-01-04', time: '10:00', end_date: null, end_time: null },
    ]);
    expect(r.lines).toEqual(['2026-12-14 10:00–11:30', '2026-12-21 até 2026-12-22', '2026-12-28 10:00']);
    expect(r.more).toBe(1);
    expect(scheduleLines(undefined)).toEqual({ lines: [], more: 0 });
  });
});
