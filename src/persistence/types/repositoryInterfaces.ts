import type { RawVenueItem } from '../../types/RawVenueItem';
import type { RawActivityItem } from '../../types/RawActivityItem';
import type { PersistedRawVenueItem, PersistedRawActivityItem } from './persistenceTypes';
import type { FilteredVenueItem } from '../../pipeline/stages/00-filter-venue/index';
import type { RecurrenceDetectedItem } from '../../pipeline/stages/02-recurrence-detection';
import type {
  ReviewFilter,
  ReviewContext,
  VenueStagingRow,
  ActivityStagingRow,
} from '../../review-api/types/reviewTypes';

/**
 * Interfaces de repositório que o IngestionOrchestrator depende.
 * As classes concretas (IngestionRunRepository, etc.) implementam
 * estas interfaces — o Orchestrator importa apenas os tipos, nunca
 * as classes.
 *
 * Isso permite que a RepositoryFactory retorne mocks, stubs, ou
 * implementações alternativas (Postgres direto, SQLite em testes de
 * integração, DynamoDB no futuro) sem alterar nenhuma linha do
 * Orchestrator.
 */

export interface IIngestionRunRepository {
  start(sourceKey: string): Promise<string>;
  finish(runId: string, stats: { itemsCollected: number; itemsErrored: number }): Promise<void>;
  markFailed(runId: string, reason: string): Promise<void>;
}

export interface IRawVenueItemRepository {
  insertBatch(items: RawVenueItem[], ingestionRunId: string): Promise<PersistedRawVenueItem[]>;
  /**
   * Leitura da Camada A por source_key + source_region_label — NUNCA
   * por product_key, que não existe em raw_venue_items (só a partir
   * de venues_staging). Usado pelo reprocessamento
   * (IngestionOrchestrator.reprocessVenuesFromRaw) para reaproveitar
   * dados já coletados e pagos, sem nova chamada à fonte externa.
   * Devolve o item reconstruído junto com o {id, source_item_id} já
   * persistido — nunca passa por insertBatch/upsert, que devolveria
   * lista vazia para linhas já existentes (ON CONFLICT DO NOTHING).
   *
   * Opcional: nem todo repositório/mock precisa desta capacidade —
   * mesmo padrão de SourceConfigContract.regions (opcional). Testes
   * que só exercitam runVenueIngestion continuam válidos sem
   * implementar isto.
   */
  findByRegionLabel?(
    sourceKey: string,
    regionLabel: string,
  ): Promise<{ item: RawVenueItem; persisted: PersistedRawVenueItem }[]>;
}

export interface IRawActivityItemRepository {
  insertBatch(items: RawActivityItem[], ingestionRunId: string): Promise<PersistedRawActivityItem[]>;
}

export interface IVenueStagingRepository {
  insertBatch(
    filteredItems: FilteredVenueItem<string, string>[],
    persistedRaw: PersistedRawVenueItem[],
    productKey: string,
  ): Promise<number>;
  /**
   * Idempotência de venues entre execuções (04/12/2026): nº de linhas em
   * venues_staging por source_item_id (mesma fonte e produto). SÓ LEITURA,
   * completa ou erro. Opcional para não obrigar os fakes antigos; o
   * repositório real implementa-o (teste em VenueStagingRepository) e,
   * sem ele, a escrita real é RECUSADA pelo orquestrador.
   */
  stagedCountsBySourceItem?(
    sourceKey: string,
    productKey: string,
    sourceItemIds: readonly string[],
  ): Promise<Map<string, number>>;
}

/**
 * Activity 8/26, 2026-09-26 — Recurrence Detection. Assinatura mudou
 * de RawActivityItem[] para RecurrenceDetectedItem[] — mesmo padrão
 * já usado por IVenueStagingRepository com FilteredVenueItem. Cada
 * item chega já emparelhado com o resultado do estágio
 * 02-recurrence-detection, corrido em memória antes da persistência raw.
 */
export interface IActivityStagingRepository {
  insertBatch(
    items: RecurrenceDetectedItem[],
    persistedRaw: PersistedRawActivityItem[],
    productKey: string,
  ): Promise<number>;
  /**
   * Idempotência entre execuções (04/12/2026): nº de linhas já em
   * activities_staging do produto para cada source_item_id da fonte, em
   * QUALQUER ingestion_run anterior. A chave de conflito da BD
   * (raw_activity_item_id) é por execução, por isso não chega sozinha.
   * Leitura completa ou erro (nunca corte silencioso).
   */
  stagedCountsBySourceItem(
    sourceKey: string,
    productKey: string,
    sourceItemIds: readonly string[],
  ): Promise<Map<string, number>>;
  /**
   * Mudanças na fonte (08/12/2026): impressão guardada de cada source_item_id
   * já em staging do produto. SÓ LEITURA. Opcional: sem ele, as mudanças ficam
   * "não verificadas".
   */
  storedFingerprintsBySourceItem?(
    sourceKey: string,
    productKey: string,
    sourceItemIds: readonly string[],
  ): Promise<Map<string, import('../sourceChanges').SourceFingerprint>>;
  /**
   * Desaparecidas da fonte (09/12/2026): source_item_ids pending_review da
   * fonte no produto. SÓ LEITURA. Opcional: sem ele, fica "não verificado".
   */
  pendingSourceItemIds?(sourceKey: string, productKey: string): Promise<string[]>;
}

/** O conjunto completo de repositórios que o Orchestrator recebe. */
export interface IRepositorySet {
  ingestionRun: IIngestionRunRepository;
  rawVenueItem: IRawVenueItemRepository;
  rawActivityItem: IRawActivityItemRepository;
  venueStaging: IVenueStagingRepository;
  activityStaging: IActivityStagingRepository;
}

export interface IVenueReviewRepository {
  list(filter: ReviewFilter): Promise<VenueStagingRow[]>;
  getById(id: string): Promise<VenueStagingRow | null>;
  updateStatus(id: string, ctx: ReviewContext): Promise<void>;
  markPromoted(id: string, reviewedBy: string): Promise<void>;
}

export interface IActivityReviewRepository {
  list(filter: ReviewFilter): Promise<ActivityStagingRow[]>;
  getById(id: string): Promise<ActivityStagingRow | null>;
  updateStatus(id: string, ctx: ReviewContext): Promise<void>;
  markPromoted(id: string, reviewedBy: string): Promise<void>;
}

export interface IIngestionRunReadRepository {
  list(limit?: number): Promise<Array<{
    id: string;
    source_key: string;
    status: string;
    items_collected: number;
    items_errored: number;
    started_at: string;
    finished_at: string | null;
  }>>;
}
