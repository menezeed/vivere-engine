/**
 * Compatibilidade: as leituras de estado do staging passaram para
 * src/persistence/stagingState.ts, partilhadas pela FiSH, pela curadoria
 * e pelo IngestionOrchestrator (u3a e regiões WordPress).
 */
export { READ_LIMIT, ID_CHUNK, assertComplete, assertNoRunningRun, stagedCountsBySeries, splitByExisting } from '../../persistence/stagingState';
