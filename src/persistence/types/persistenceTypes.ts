/**
 * Tipos internos da camada de persistência da Vivere Engine.
 * Distintos dos contratos de Collector (RawVenueItem, RawActivityItem)
 * porque representam registros JÁ PERSISTIDOS, com id gerado pelo banco.
 */

/** Um RawVenueItem após INSERT bem-sucedido — tem o uuid gerado pelo banco. */
export interface PersistedRawVenueItem {
  id: string;             // uuid gerado pelo banco (staging.raw_venue_items.id)
  source_item_id: string; // para correlacionar com FilteredVenueItem original
}

/** Um RawActivityItem após INSERT bem-sucedido — tem o uuid gerado pelo banco. */
export interface PersistedRawActivityItem {
  id: string;             // uuid gerado pelo banco (staging.raw_activity_items.id)
  source_item_id: string;
}

/** Sumário retornado pelo IngestionOrchestrator ao final de uma execução. */
export interface IngestionSummary {
  ingestionRunId: string | null; // null em dry-run
  dryRun: boolean;
  rawItemsCollected: number;
  rawItemsPersisted: number;     // pode diferir de collected em caso de conflito de idempotência
  /**
   * Itens recolhidos que JÁ estavam em activities_staging (mesma fonte,
   * source_item_id e produto, de uma execução anterior): não são gravados
   * de novo, e a linha existente (e a decisão humana) fica intacta.
   * Só actividades; 0 em venues. Em dry-run só é calculado se forem
   * dados os ids já existentes (knownStagedIds).
   */
  skippedExistingItems?: number;
  /**
   * Itens já em staging cujo conteúdo MUDOU na fonte (título, local, horário,
   * estado, datas ou data de modificação). NÃO são actualizados (a decisão
   * humana fica intacta); só reportados para revisão. undefined = não
   * verificado (dry-run, repositório sem leitura, ou leitura falhada).
   */
  changedAtSourceItems?: number;
  /** Até 50 exemplos: source_item_id e campos que mudaram. */
  changedAtSource?: Array<{ source_item_id: string; fields: string[] }>;
  /**
   * Pendentes que a recolha já não traz: removidas da fonte (gone) ou agora
   * excluídas pelo colector (excluded, com o motivo). Só reporte; nada é
   * rejeitado. Exemplos limitados a 50. undefined = não verificado.
   */
  missingAtSource?: { gone: number; excluded: number; examples: Array<{ source_item_id: string; reason: string }> };
  /** Porque não se verificou (recolha vazia, incompleta ou suspeita; leitura falhada). */
  missingAtSourceNotChecked?: string;
  /**
   * Entradas em errors[] do collector. Nas fontes WordPress de
   * actividades são posts DESCARTADOS (nenhum item gerado: narrativa
   * ambígua, sem programação extraível) — um item gerado sem data NÃO
   * conta aqui (já conta como "sem data" no L4 e leva review_reasons).
   */
  rawItemsErrored: number;
  /**
   * rawItemsErrored agregado pela CLASSE do erro (o prefixo do motivo,
   * ex.: 'narrative_ambiguous'), sem conteúdo dos posts. Só nas
   * ingestões de actividades.
   */
  rawItemsErroredByReason?: Record<string, number>;
  stagedItems: number;
  rejectedItems: number;
  /** ADR-0022 (Regional Geographic Gate) — itens excluídos da onda regional, nunca chegam a venues_staging. 0 quando a fonte não declara regions. */
  geoExcludedItems: number;
}
