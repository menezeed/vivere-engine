import { describe, it, expect } from 'vitest';
import { parseStagedIds, main } from '../ingest-u3a';

describe('ingest-u3a --staged-ids (simulação de idempotência)', () => {
  it('aceita ids por linha, espaço ou vírgula e ignora lixo', () => {
    expect([...parseStagedIds('event:1235\r\ngroup:1012 group:1013,group:99\n\n"x" drop table;')]).toEqual(['event:1235', 'group:1012', 'group:1013', 'group:99']);
  });

  it('--staging-snapshot só em --dry-run e nunca junto com --staged-ids (recusa antes de qualquer pedido)', async () => {
    await expect(main(['node', 'x', '--staging-snapshot=s.csv'])).rejects.toThrow(/só é aceite com --dry-run/);
    await expect(main(['node', 'x', '--dry-run', '--staging-snapshot=s.csv', '--staged-ids=i.txt'])).rejects.toThrow(/não os dois/);
  });
});
