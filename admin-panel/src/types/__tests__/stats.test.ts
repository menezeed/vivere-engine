import { describe, it, expect } from 'vitest';
import { outcomeLabel } from '../stats';

describe('outcomeLabel (Dashboard)', () => {
  it('sem novidades é distinto de falha; plural das novas', () => {
    expect(outcomeLabel('no_news', 0)).toEqual({ label: 'concluída sem novidades', tone: 'gray' });
    expect(outcomeLabel('failed', 0)).toEqual({ label: 'falhou', tone: 'red' });
    expect(outcomeLabel('new_items', 1)).toEqual({ label: '1 nova', tone: 'green' });
    expect(outcomeLabel('new_items', 3)?.label).toBe('3 novas');
    expect(outcomeLabel('running', 0)?.tone).toBe('yellow');
    expect(outcomeLabel(undefined, null)).toBeNull(); // API antiga: sem campo → sem rótulo
  });
});
