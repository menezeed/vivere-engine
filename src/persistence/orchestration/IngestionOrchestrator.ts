import { logger } from '../../lib/logger';
import type { IngestionSummary } from '../types/persistenceTypes';
import type { ActivityCollectorError } from '../../types/RawActivityItem';

/**
 * Agrega erros de collector pela CLASSE: o prefixo "motivo:" da
 * mensagem quando é um identificador simples (ex.: 'narrative_ambiguous',
 * 'no_extractable_schedule_found'); qualquer outra forma conta como
 * 'other'. Nunca guarda o resto da mensagem (títulos/conteúdo dos posts).
 */
export function countErrorsByReason(errors: readonly Pick<ActivityCollectorError, 'message'>[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of errors) {
    const m = /^([a-z][a-z0-9_]{0,63}):/.exec(e.message);
    const key = m ? m[1]! : 'other';
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}
import type { IRepositorySet } from '../types/repositoryInterfaces';
import type {
  VenueCollectorContract,
  ActivityCollectorContract,
  SourceConfigContract,
} from '../types/collectorContracts';
import type { VenueFilterRuleSet } from '../../pipeline/stages/00-filter-venue/types';
import { filterVenueItems } from '../../pipeline/stages/00-filter-venue';
import type { FilteredVenueItem } from '../../pipeline/stages/00-filter-venue/index';
import { applyGeographicGate } from '../../pipeline/stages/01-geographic-gate';
import { detectRecurrenceItems } from '../../pipeline/stages/02-recurrence-detection';
import type { RawVenueItem } from '../../types/RawVenueItem';
import type { PersistedRawVenueItem } from '../types/persistenceTypes';
import { fingerprintOf, missingFromSource, sourceChanges, type SourceChange } from '../sourceChanges';

/**
 * Coordena o fluxo completo de ingestão: coleta → Camada A → filtro
 * → Camada B. Depende apenas de interfaces (IRepositorySet,
 * VenueCollectorContract, ActivityCollectorContract, SourceConfigContract)
 * — nunca de classes concretas como GooglePlacesCollector ou
 * WordPressContentCollector.
 *
 * Isso permite que a RepositoryFactory forneça implementações
 * alternativas (mocks em testes, Supabase em produção, SQLite em
 * integração local) sem alterar uma linha deste arquivo.
 *
 * DRY-RUN: quando dryRun=true, coleta e filtra normalmente mas não
 * chama nenhum repositório. Útil para validação sem banco configurado.
 *
 * TRANSAÇÕES: não usa uma transação englobando toda a coleta.
 * A idempotência por ON CONFLICT DO NOTHING em cada tabela é a
 * garantia de segurança em reexecuções — mais robusta que uma
 * transação longa sujeita a timeout.
 *
 * REPROCESSAMENTO (reprocessVenuesFromRaw): IngestionRun representa
 * uma EXECUÇÃO AUDITÁVEL DO PIPELINE, não necessariamente uma coleta
 * de dados nova — reprocessar itens já persistidos em
 * raw_venue_items também abre/fecha um IngestionRun, pela mesma
 * razão que uma coleta ao vivo abre: "quando isto rodou, com que
 * regras, e qual foi o resultado" é uma pergunta de auditoria válida
 * em ambos os casos. runVenueIngestion e reprocessVenuesFromRaw
 * partilham a mesma lógica de filtro/gate/staging/métricas via
 * stageVenues() privado — a ÚNICA diferença entre os dois caminhos é
 * a origem de items/persistedRaw (Collector vs. leitura da Camada A).
 *
 * Activity 8/26, 2026-09-26 — Recurrence Detection. runActivityIngestion()
 * ganha um novo passo, 02-recurrence-detection, entre a coleta e a
 * persistência raw — função pura, corre em memória, nunca modifica
 * RawActivityItem in-place (devolve objectos novos). O resultado
 * (RecurrenceDetectedItem[]) alimenta tanto rawActivityItem.insertBatch()
 * (via .map(d => d.item), já com recurrence_text_hint populado quando
 * detectado) quanto activityStaging.insertBatch() (o array completo,
 * com a regra estruturada). Mesmo padrão já usado para venues
 * (00-filter-venue/01-geographic-gate entre coleta e venueStaging).
 */
export class IngestionOrchestrator {
  constructor(private readonly repos: IRepositorySet) {}

  /**
   * Sequência partilhada: filtro (00-filter-venue) → Regional
   * Geographic Gate (01-geographic-gate, ADR-0022) → contagens →
   * persistência em venues_staging. Usado por runVenueIngestion e
   * reprocessVenuesFromRaw — nunca duplicado entre os dois.
   */
  private async stageVenues<TRuleId extends string, TAmbiguityLabel extends string>(
    items: RawVenueItem[],
    persistedRaw: PersistedRawVenueItem[],
    sourceConfig: SourceConfigContract,
    venueFilterRuleSet: VenueFilterRuleSet<TRuleId, TAmbiguityLabel>,
    dryRun: boolean,
  ): Promise<{ stagedItems: number; rejectedItems: number; geoExcludedItems: number }> {
    const { source_key: sourceKey, product_key } = sourceConfig;

    const filtered = filterVenueItems(items, venueFilterRuleSet);

    // ADR-0022 (Regional Geographic Gate) — só aplica quando a fonte
    // declara regions (aditivo em SourceConfigContract). Fontes sem
    // regions (ex: WordPress) seguem sem alteração de comportamento:
    // 'filtered' já satisfaz estruturalmente o tipo esperado por
    // insertBatch (geographic é opcional).
    const geoGated: readonly (FilteredVenueItem<TRuleId, TAmbiguityLabel> & { geographic?: import('../../pipeline/stages/01-geographic-gate/types').GeographicMetadata })[] = sourceConfig.regions
      ? applyGeographicGate(filtered, sourceConfig.regions)
      : filtered;

    const geoExcludedCount = geoGated.filter((f) => f.geographic?.bucket === 'outside_region').length;

    if (geoExcludedCount > 0) {
      logger.info(
        {
          sourceKey,
          productKey: product_key,
          geoExcludedCount,
          excluded: geoGated
            .filter((f) => f.geographic?.bucket === 'outside_region')
            .map((f) => ({ name: f.item.name, distanceMeters: Math.round(f.geographic!.distanceMeters) })),
        },
        'itens classificados outside_region pelo Regional Geographic Gate (ADR-0022) — persistidos em venues_staging com geographic_status próprio, proposal_status inalterado; fora da fila normal de Human Review e não elegíveis para publicação nesta região',
      );
    }

    const rejectedCount = geoGated.filter((f) => f.filter.decision === 'rejected').length;

    const stagedCount = dryRun
      ? 0
      : await this.repos.venueStaging.insertBatch(
          [...geoGated] as FilteredVenueItem<string, string>[],
          persistedRaw,
          product_key,
        );

    return { stagedItems: stagedCount, rejectedItems: rejectedCount, geoExcludedItems: geoExcludedCount };
  }

  async runVenueIngestion<TRuleId extends string, TAmbiguityLabel extends string>(
    collector: VenueCollectorContract,
    sourceConfig: SourceConfigContract,
    venueFilterRuleSet: VenueFilterRuleSet<TRuleId, TAmbiguityLabel>,
    options: {
      dryRun?: boolean;
      limitQueries?: number;
      /** Só dry-run: source_item_ids de venues já em venues_staging (instantâneo só de leitura). */
      knownStagedIds?: ReadonlySet<string>;
    } = {},
  ): Promise<IngestionSummary> {
    const dryRun = options.dryRun ?? false;
    const { source_key: sourceKey, product_key } = sourceConfig;

    logger.info({ sourceKey, productKey: product_key, dryRun }, 'iniciando ingestão de venues');

    // Idempotência de venues (04/12/2026): sem esta leitura, cada execução
    // gravava de novo todos os venues em venues_staging (a chave de conflito
    // é o raw_venue_item_id, novo em cada run). Na escrita real, um
    // repositório sem a leitura é recusado ANTES de abrir a run.
    // Em dry-run os repositórios não podem ser tocados (nem lidos).
    const venueCounts = dryRun ? undefined : this.repos.venueStaging.stagedCountsBySourceItem?.bind(this.repos.venueStaging);
    if (!dryRun && !venueCounts) {
      throw new Error('RECUSA: o repositório de venues_staging não lê o estado existente (idempotência); nada foi escrito');
    }

    let runId: string | null = null;

    try {
      if (!dryRun) {
        runId = await this.repos.ingestionRun.start(sourceKey);
      }

      // ingestionRunId: ligação de auditoria do orçamento persistente (L5);
      // null em dry-run. Collectors que não a usam ignoram-na.
      const collected = await collector.collect({ limitQueries: options.limitQueries, ingestionRunId: runId });

      const ids = collected.items.map((i) => i.source_item_id);
      const existing = dryRun
        ? new Set(ids.filter((id) => options.knownStagedIds?.has(id)))
        : new Set([...(await venueCounts!(sourceKey, product_key, ids))].filter(([, n]) => n > 0).map(([id]) => id));
      const toInsert = collected.items.filter((i) => !existing.has(i.source_item_id));
      if (existing.size > 0) {
        logger.info({ sourceKey, productKey: product_key, skippedExisting: existing.size }, 'venues já em venues_staging saltados (idempotência entre execuções)');
      }

      const persistedRaw = dryRun || toInsert.length === 0
        ? []
        : await this.repos.rawVenueItem.insertBatch(toInsert, runId!);

      const staged = toInsert.length === 0
        ? { stagedItems: 0, rejectedItems: 0, geoExcludedItems: 0 }
        : await this.stageVenues(toInsert, persistedRaw, sourceConfig, venueFilterRuleSet, dryRun);

      if (!dryRun && toInsert.length > 0) {
        const after = await venueCounts!(sourceKey, product_key, toInsert.map((i) => i.source_item_id));
        const dup = [...after].filter(([, n]) => n > 1).map(([id]) => id);
        if (dup.length > 0) {
          throw new Error(`duplicados em venues_staging depois da escrita (execução concorrente?): ${dup.slice(0, 20).join(', ')}`);
        }
      }

      if (!dryRun && runId) {
        await this.repos.ingestionRun.finish(runId, {
          itemsCollected: collected.items.length,
          itemsErrored: collected.errors.length,
        });
      }

      const summary: IngestionSummary = {
        ingestionRunId: runId,
        dryRun,
        rawItemsCollected: collected.items.length,
        rawItemsPersisted: persistedRaw.length,
        skippedExistingItems: existing.size,
        rawItemsErrored: collected.errors.length,
        ...staged,
      };

      logger.info(summary, 'ingestão de venues concluída');
      return summary;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!dryRun && runId) {
        await this.repos.ingestionRun.markFailed(runId, message);
      }
      logger.error({ sourceKey, runId, error: message }, 'ingestão de venues falhou');
      throw err;
    }
  }

  /**
   * Reprocessa venues já persistidos em raw_venue_items (Camada A),
   * sem nenhuma chamada à fonte externa — zero custo. Usa a MESMA
   * sequência de filtro/gate/staging que runVenueIngestion
   * (stageVenues privado) — a única diferença é a origem dos dados:
   * leitura de raw_venue_items em vez de collector.collect().
   *
   * Útil para: validar uma nova versão das regras de filtro contra
   * dados já coletados; recuperar de uma falha na etapa de staging
   * sem repetir a coleta (ex: bug que impediu a ingestão original de
   * completar depois de já ter pago pela coleta); comparar o
   * resultado do pipeline antes/depois de uma mudança, mantendo os
   * dados de entrada idênticos.
   *
   * Abre/fecha um IngestionRun como qualquer outra execução do
   * pipeline — IngestionRun audita "quando isto rodou e qual foi o
   * resultado", não "quando uma coleta aconteceu".
   */
  async reprocessVenuesFromRaw<TRuleId extends string, TAmbiguityLabel extends string>(
    sourceConfig: SourceConfigContract,
    venueFilterRuleSet: VenueFilterRuleSet<TRuleId, TAmbiguityLabel>,
    regionLabel: string,
    options: { dryRun?: boolean } = {},
  ): Promise<IngestionSummary> {
    const dryRun = options.dryRun ?? false;
    const { source_key: sourceKey, product_key } = sourceConfig;

    logger.info({ sourceKey, productKey: product_key, regionLabel, dryRun }, 'iniciando reprocessamento de venues a partir de raw_venue_items');

    let runId: string | null = null;

    try {
      if (!dryRun) {
        runId = await this.repos.ingestionRun.start(sourceKey);
      }

      if (!this.repos.rawVenueItem.findByRegionLabel) {
        throw new Error(
          'Este IRawVenueItemRepository não implementa findByRegionLabel — reprocessamento indisponível',
        );
      }

      const rows = await this.repos.rawVenueItem.findByRegionLabel(sourceKey, regionLabel);
      const items = rows.map((r) => r.item);
      const persistedRaw = rows.map((r) => r.persisted);

      const staged = await this.stageVenues(items, persistedRaw, sourceConfig, venueFilterRuleSet, dryRun);

      if (!dryRun && runId) {
        await this.repos.ingestionRun.finish(runId, {
          itemsCollected: items.length,
          itemsErrored: 0, // leitura de dados já validados — não há "erro de coleta" neste caminho
        });
      }

      const summary: IngestionSummary = {
        ingestionRunId: runId,
        dryRun,
        rawItemsCollected: items.length,
        rawItemsPersisted: persistedRaw.length, // itens lidos, já persistidos antes desta execução
        rawItemsErrored: 0,
        ...staged,
      };

      logger.info(summary, 'reprocessamento de venues concluído');
      return summary;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!dryRun && runId) {
        await this.repos.ingestionRun.markFailed(runId, message);
      }
      logger.error({ sourceKey, runId, regionLabel, error: message }, 'reprocessamento de venues falhou');
      throw err;
    }
  }

  async runActivityIngestion(
    collector: ActivityCollectorContract,
    sourceConfig: SourceConfigContract,
    options: {
      dryRun?: boolean;
      sinceDays?: number;
      /**
       * Só dry-run: source_item_ids já em activities_staging (lidos à parte,
       * só leitura), para a simulação contar o que seria saltado sem criar
       * cliente Supabase. Fora de dry-run é ignorado: lê-se sempre da BD.
       */
      knownStagedIds?: ReadonlySet<string>;
      /**
       * Verificar pendentes que a recolha já não traz. Só para colectores que
       * listam a fonte INTEIRA em cada execução (u3a); os WordPress têm janela
       * de dias e dariam falsos "removidos". Por omissão: não verificado.
       */
      checkMissingAtSource?: boolean;
    } = {},
  ): Promise<IngestionSummary> {
    const dryRun = options.dryRun ?? false;
    const { source_key: sourceKey, product_key } = sourceConfig;

    logger.info({ sourceKey, productKey: product_key, dryRun }, 'iniciando ingestão de atividades');

    let runId: string | null = null;

    try {
      if (!dryRun) {
        runId = await this.repos.ingestionRun.start(sourceKey);
      }

      const collected = await collector.collect({ sinceDays: options.sinceDays });

      // Activity 8/26, 2026-09-26 — 02-recurrence-detection, em
      // memória, ANTES da persistência raw. Nunca modifica
      // collected.items in-place; detected[i].item pode ser um
      // objecto novo (com recurrence_text_hint populado) ou o mesmo
      // objecto de entrada (nada detectado).
      const detected = detectRecurrenceItems(collected.items);

      // Idempotência entre execuções (04/12/2026). A chave de conflito de
      // raw_activity_items inclui o ingestion_run_id e a de activities_staging
      // é o raw_activity_item_id, por isso uma execução nova criava uma linha
      // nova em pending_review para cada item já existente. Agora um item com
      // linha em activities_staging (mesma fonte + source_item_id + produto)
      // é saltado: nem raw nem staging novos, e a linha existente (com a
      // decisão humana, se houver) não é tocada. Mesma leitura da FiSH.
      const ids = detected.map((d) => d.item.source_item_id);
      const existing = dryRun
        ? new Set(ids.filter((id) => options.knownStagedIds?.has(id)))
        : new Set(
            [...(await this.repos.activityStaging.stagedCountsBySourceItem(sourceKey, product_key, ids))]
              .filter(([, n]) => n > 0)
              .map(([id]) => id),
          );
      const toInsert = detected.filter((d) => !existing.has(d.item.source_item_id));
      if (existing.size > 0) {
        logger.info({ sourceKey, productKey: product_key, skippedExisting: existing.size }, 'itens já em activities_staging saltados (idempotência entre execuções)');
      }

      // Mudanças na fonte nos itens saltados: SÓ LEITURA e só reporte (nada é actualizado).
      // Uma falha nesta leitura não interrompe a ingestão: fica "não verificado".
      let changes: SourceChange[] | undefined;
      // Dry-run nunca toca nos repositórios (nem para ler a propriedade).
      const readStored = !dryRun && existing.size > 0
        ? this.repos.activityStaging.storedFingerprintsBySourceItem?.bind(this.repos.activityStaging)
        : undefined;
      if (readStored) {
        try {
          const skipped = detected.filter((d) => existing.has(d.item.source_item_id));
          const stored = await readStored(sourceKey, product_key, skipped.map((d) => d.item.source_item_id));
          changes = sourceChanges(stored, skipped.map((d) => fingerprintOf(d.item)));
          if (changes.length > 0) logger.warn({ sourceKey, productKey: product_key, changed: changes.length, examples: changes.slice(0, 5) }, 'itens existentes mudaram na fonte (não actualizados; rever)');
        } catch (err) {
          logger.warn({ sourceKey, err: err instanceof Error ? err.message : String(err) }, 'mudanças na fonte não verificadas (leitura falhou)');
          changes = undefined;
        }
      }

      // Pendentes que a recolha já não traz: SÓ LEITURA e só reporte (nada é rejeitado).
      let missing: Pick<IngestionSummary, 'missingAtSource' | 'missingAtSourceNotChecked'> = {};
      const readPending = !dryRun && options.checkMissingAtSource ? this.repos.activityStaging.pendingSourceItemIds?.bind(this.repos.activityStaging) : undefined;
      if (readPending && options.sinceDays !== undefined) {
        // Recolha só dos últimos N dias: um item antigo não recolhido não está "desaparecido".
        missing = { missingAtSourceNotChecked: `recolha parcial (sinceDays=${options.sinceDays})` };
      } else if (readPending) {
        try {
          const m = missingFromSource(await readPending(sourceKey, product_key), collected);
          if (m.status === 'checked') {
            const examples = [...m.gone.map((id) => ({ source_item_id: id, reason: 'removida da fonte' })), ...m.excluded].slice(0, 50);
            missing = { missingAtSource: { gone: m.gone.length, excluded: m.excluded.length, examples } };
            if (examples.length > 0) logger.warn({ sourceKey, productKey: product_key, gone: m.gone.length, excluded: m.excluded.length, examples: examples.slice(0, 5) }, 'pendentes que a fonte já não traz (não rejeitadas; rever)');
          } else {
            missing = { missingAtSourceNotChecked: m.reason };
          }
        } catch (err) {
          missing = { missingAtSourceNotChecked: `leitura falhou: ${err instanceof Error ? err.message : String(err)}` };
        }
      }

      const persistedRaw = dryRun || toInsert.length === 0
        ? []
        : await this.repos.rawActivityItem.insertBatch(toInsert.map((d) => d.item), runId!);

      const stagedCount = dryRun || toInsert.length === 0
        ? 0
        : await this.repos.activityStaging.insertBatch(toInsert, persistedRaw, product_key);

      // Verificação depois da escrita (como na FiSH): uma execução concorrente
      // pode ter gravado o mesmo item entre a leitura e a escrita. Sem índice
      // único na BD (migração, decisão do PO) isto detecta, não impede.
      if (!dryRun && toInsert.length > 0) {
        const after = await this.repos.activityStaging.stagedCountsBySourceItem(sourceKey, product_key, toInsert.map((d) => d.item.source_item_id));
        const dup = [...after].filter(([, n]) => n > 1).map(([id]) => id);
        if (dup.length > 0) {
          throw new Error(`duplicados em activities_staging depois da escrita (execução concorrente?): ${dup.slice(0, 20).join(', ')}`);
        }
      }

      if (!dryRun && runId) {
        await this.repos.ingestionRun.finish(runId, {
          itemsCollected: collected.items.length,
          itemsErrored: collected.errors.length,
        });
      }

      const summary: IngestionSummary = {
        ingestionRunId: runId,
        dryRun,
        rawItemsCollected: collected.items.length,
        rawItemsPersisted: persistedRaw.length,
        skippedExistingItems: existing.size,
        ...(changes ? { changedAtSourceItems: changes.length, changedAtSource: changes.slice(0, 50) } : {}),
        ...missing,
        rawItemsErrored: collected.errors.length,
        rawItemsErroredByReason: countErrorsByReason(collected.errors),
        stagedItems: stagedCount,
        rejectedItems: 0,
        geoExcludedItems: 0, // activities não têm o Regional Geographic Gate (ADR-0022) — só venues têm lat/lng
      };

      logger.info(summary, 'ingestão de atividades concluída');
      return summary;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!dryRun && runId) {
        await this.repos.ingestionRun.markFailed(runId, message);
      }
      logger.error({ sourceKey, runId, error: message }, 'ingestão de atividades falhou');
      throw err;
    }
  }
}
