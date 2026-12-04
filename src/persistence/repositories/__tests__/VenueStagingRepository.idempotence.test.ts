/**
 * O repositório REAL de venues_staging tem de expor a leitura de idempotência:
 * sem ela, o orquestrador recusa a escrita (IngestionOrchestrator.venueIdempotence).
 */
import { describe, it, expect } from 'vitest';
import { VenueStagingRepository } from '../VenueStagingRepository';

describe('VenueStagingRepository', () => {
  it('implementa stagedCountsBySourceItem (idempotência de venues)', () => {
    expect(typeof VenueStagingRepository.prototype.stagedCountsBySourceItem).toBe('function');
  });
});
