import { describe, it, expect } from 'vitest';
import { parseStagedIds } from '../ingest-u3a';

describe('ingest-u3a --staged-ids (simulação de idempotência)', () => {
  it('aceita ids por linha, espaço ou vírgula e ignora lixo', () => {
    expect([...parseStagedIds('event:1235\r\ngroup:1012 group:1013,group:99\n\n"x" drop table;')]).toEqual(['event:1235', 'group:1012', 'group:1013', 'group:99']);
  });
});
