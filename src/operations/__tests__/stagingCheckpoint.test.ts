/**
 * Checkpoint da primeira escrita em staging: 0 novos, 148 pending_review,
 * sem duplicados e sem decisões humanas alteradas.
 */
import { describe, it, expect } from 'vitest';
import { compareStaging, checkpointFailures, preflightFailures } from '../stagingCheckpoint';
import type { StagingSnapshotRow } from '../../persistence/stagingSnapshot';

const row = (source_key: string, source_item_id: string, proposal_status = 'pending_review'): StagingSnapshotRow => ({ source_key, source_item_id, proposal_status });
const BEFORE = [row('u3a_richmond', 'group:1'), row('u3a_richmond', 'group:2'), row('fish_neighbourhood_care', 'series:a:mon:1000')];

describe('compareStaging / checkpointFailures', () => {
  it('execução idempotente: igual antes e depois → checkpoint cumprido (0 novos, pending igual)', () => {
    const c = compareStaging(BEFORE, [...BEFORE].reverse(), { before: 1, after: 1 });
    expect(c).toMatchObject({ added: [], removed: [], status_changed: [], duplicated: [], pending_before: 3, pending_after: 3 });
    expect(checkpointFailures(c, { newRows: 0, pendingAfter: 3 })).toEqual([]);
  });

  it('linha nova quando se esperavam 0 → falha; pending diferente do esperado → falha', () => {
    const c = compareStaging(BEFORE, [...BEFORE, row('greenwood_hhhvc', 'series:g:thu:1415')]);
    expect(c.added).toHaveLength(1);
    expect(checkpointFailures(c, { newRows: 0, pendingAfter: 3 })).toEqual([
      'FALHA checkpoint: novos 1, esperado 0',
      'FALHA checkpoint: pending_review 4, esperado 3',
    ]);
    expect(checkpointFailures(c)).toEqual([]); // sem expectativas, uma linha nova é legítima
  });

  it('decisão humana alterada, linha removida, duplicado ou revisões a mudar → falha', () => {
    const after = [row('u3a_richmond', 'group:1', 'rejected'), row('fish_neighbourhood_care', 'series:a:mon:1000'), row('fish_neighbourhood_care', 'series:a:mon:1000')];
    const f = checkpointFailures(compareStaging(BEFORE, after, { before: 1, after: 2 }));
    expect(f).toEqual([
      'FALHA checkpoint: 1 linha(s) existente(s) desapareceram do staging',
      'FALHA checkpoint: decisão humana alterada em 1 linha(s): u3a_richmond/group:1 pending_review→rejected',
      'FALHA checkpoint: séries duplicadas em staging: fish_neighbourhood_care/series:a:mon:1000',
      'FALHA checkpoint: revisões de elegibilidade mudaram (1 → 2)',
    ]);
  });
});

describe('preflightFailures', () => {
  it('staging conforme o checkpoint → sem falhas', () => {
    expect(preflightFailures(BEFORE, [], { newRows: 0, pendingAfter: 3 })).toEqual([]);
  });

  it('run em curso, duplicado prévio ou staging alterado desde o checkpoint → falha', () => {
    expect(preflightFailures([...BEFORE, BEFORE[0]!], ['u3a_richmond'], { newRows: 0, pendingAfter: 3 })).toEqual([
      'FALHA preflight: ingestion_runs em "running" para u3a_richmond',
      'FALHA preflight: o staging já tem séries duplicadas: u3a_richmond/group:1',
      'FALHA preflight: pending_review actual 4, esperado 3 (o staging mudou desde o checkpoint)',
    ]);
  });
});
