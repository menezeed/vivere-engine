/**
 * Publicador ENTRE PROJECTOS (lê a fila revista no staging, escreve o
 * catálogo na produção). Activado na Fase E; único comando: scripts/publish-production.ts.
 *
 * Ordem fixa, a falhar fechado:
 *   1. evaluateProductionPublishGates(): qualquer gate falhado (ou
 *      PRODUCTION_PUBLISH_ENABLED = false) recusa, antes de `connect()`. Nenhum
 *      cliente é criado e nenhum pedido de rede é feito;
 *   2. só depois, `connect()` devolve os dois clientes (injectado: este módulo
 *      não lê variáveis de ambiente nem conhece chaves);
 *   3. a escrita fica restrita à lista EXACTA de stagingIds aprovada pelo PO
 *      (a mesma da pré-visualização do gate 4) e aos venues que essas
 *      actividades usam. Tudo o resto é ignorado, mesmo que esteja `promoted`.
 *
 * Segregação: leitura e auditoria (publication_runs/events, decisões de
 * entity resolution) ficam no staging; a produção só recebe activities/venues
 * (papel vivere_engine_publisher). A ligação de promoção vai para as colunas
 * PRODUCTION_LINK no staging (sem FK; a fonte de verdade na produção é
 * engine_activity_id/engine_venue_id).
 *
 * Rollback: rollbackProductionPublication() arquiva (não apaga) as linhas
 * públicas indicadas: engine_status = archived e end_date no passado.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { evaluateProductionPublishGates, type GateResult, type ProductionPublishGateInput } from './productionPublishGates.js';
import { PRODUCTION_LINK } from './repositories/promotionLink.js';
import { PublishableActivityRepository } from './repositories/impl/PublishableActivityRepository.js';
import { PublishableVenueRepository } from './repositories/impl/PublishableVenueRepository.js';
import { PublicActivityRepository } from './repositories/impl/PublicActivityRepository.js';
import { PublicVenueRepository, venueCoordinatesChecker } from './repositories/impl/PublicVenueRepository.js';
import { PublicationRunRepository } from './repositories/impl/PublicationRunRepository.js';
import { PublicationEventRepository } from './repositories/impl/PublicationEventRepository.js';
import type { IPublishableActivityRepository, IPublishableVenueRepository, IPublicActivityRepository } from './repositories/interfaces.js';
import type { IVenueResolutionDecisionRepository } from '../entity-resolution/repositories/interfaces.js';
import type { PublicActivityId, PublicationRunSummary } from './types/domain.js';
import { VenuePublisher } from './services/VenuePublisher.js';
import { ActivityPublisher } from './services/ActivityPublisher.js';
import { PublishingEngine } from './services/PublishingEngine.js';

export interface ProductionClients {
  readonly stagingDb: SupabaseClient;
  readonly productionDb: SupabaseClient;
  /** Decisões humanas de entity resolution (staging). */
  readonly decisionRepo?: IVenueResolutionDecisionRepository;
}

export interface ProductionPublishRequest {
  readonly gates: ProductionPublishGateInput;
  /** stagingIds aprovados pelo PO; tem de coincidir com gates.preview. */
  readonly approvedStagingIds: readonly string[];
  readonly connect: () => Promise<ProductionClients>;
  readonly clock?: () => Date;
}

export type ProductionPublishOutcome =
  | { readonly status: 'refused'; readonly gates: GateResult }
  | { readonly status: 'published'; readonly gates: GateResult; readonly summary: PublicationRunSummary };

export class ProductionPublishRefused extends Error {}

/** Filtra a fila revista para a lista aprovada (actividades e os seus venues). */
export function restrictToApproved(
  activities: IPublishableActivityRepository,
  venues: IPublishableVenueRepository,
  approvedStagingIds: readonly string[],
): { activities: IPublishableActivityRepository; venues: IPublishableVenueRepository } {
  const allowed = new Set(approvedStagingIds);
  const venueIds = new Set<string>();
  let venuesKnown = false;
  const loadVenueIds = async (productKey: string): Promise<void> => {
    if (venuesKnown) return;
    for (const a of [...await activities.findUnpublished(productKey), ...await activities.findDirty(productKey)]) {
      if (allowed.has(a.stagingId) && a.resolvedVenueStagingId) venueIds.add(a.resolvedVenueStagingId);
    }
    venuesKnown = true;
  };
  return {
    activities: {
      findUnpublished: async (p) => (await activities.findUnpublished(p)).filter((a) => allowed.has(a.stagingId)),
      findDirty: async (p) => (await activities.findDirty(p)).filter((a) => allowed.has(a.stagingId)),
      describeFunnel: (p) => activities.describeFunnel(p),
    },
    venues: {
      findUnpublished: async (p) => { await loadVenueIds(p); return (await venues.findUnpublished(p)).filter((v) => venueIds.has(v.stagingId)); },
      findDirty: async (p) => { await loadVenueIds(p); return (await venues.findDirty(p)).filter((v) => venueIds.has(v.stagingId)); },
      // Arquivo de venues rejeitados fica fora da publicação limitada.
      findToArchive: async () => [],
    },
  };
}

export async function publishToProduction(req: ProductionPublishRequest): Promise<ProductionPublishOutcome> {
  const gates = evaluateProductionPublishGates(req.gates);
  const previewIds = req.gates.preview.map((p) => p.stagingId).sort();
  const approved = [...req.approvedStagingIds].sort();
  const sameList = previewIds.length === approved.length && previewIds.every((id, i) => id === approved[i]);
  const falhas = sameList ? gates.falhas : [...gates.falhas, 'lista aprovada pelo PO diferente da pré-visualização'];
  if (falhas.length > 0) return { status: 'refused', gates: { ok: false, falhas } };

  const summary = await executeApprovedPublication(await req.connect(), req.gates.productKey, approved, req.clock ?? (() => new Date()));
  return { status: 'published', gates, summary };
}

/**
 * Corpo da publicação DEPOIS dos gates. Só publishToProduction() o chama em
 * código operacional; exportado para os testes isolados (clientes em memória).
 */
export async function executeApprovedPublication(
  { stagingDb, productionDb, decisionRepo }: ProductionClients,
  productKey: string,
  approved: readonly string[],
  clock: () => Date,
): Promise<PublicationRunSummary> {
  const scoped = restrictToApproved(
    new PublishableActivityRepository(stagingDb, PRODUCTION_LINK),
    new PublishableVenueRepository(stagingDb, PRODUCTION_LINK),
    approved,
  );
  const staging = { db: stagingDb, link: PRODUCTION_LINK };
  const publicVenue = new PublicVenueRepository(productionDb, staging);
  const publicActivity = new PublicActivityRepository(productionDb, staging);
  const run = new PublicationRunRepository(stagingDb);
  const event = new PublicationEventRepository(stagingDb);

  const venuePublisher = new VenuePublisher(scoped.venues, publicVenue, event, clock);
  const activityPublisher = new ActivityPublisher(scoped.activities, publicActivity, event, clock, decisionRepo,
    { requireVenueForNew: { venueHasCoordinates: venueCoordinatesChecker(productionDb) } });
  return new PublishingEngine(venuePublisher, activityPublisher, run, event, clock).publish(productKey, 'manual');
}

/** Rollback: arquiva (nunca apaga) as linhas públicas indicadas. */
export async function rollbackProductionPublication(
  publicActivity: Pick<IPublicActivityRepository, 'archive'>,
  publicActivityIds: readonly string[],
): Promise<{ archived: number }> {
  for (const id of publicActivityIds) await publicActivity.archive(id as PublicActivityId);
  return { archived: publicActivityIds.length };
}
