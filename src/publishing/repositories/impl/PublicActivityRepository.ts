/**
 * src/publishing/repositories/impl/PublicActivityRepository.ts
 * Escreve em public.activities. Whitelist ADR-0018.
 * NUNCA escreve: category, schedule, price, is_free, is_sponsored,
 *                interested_count.
 * Activity 9/26, 2026-09-27 — recurrence_type/recurrence_days/
 * recurrence_time SAÍRAM da lista de "nunca escreve" — ver ADR-0018,
 * secção "Revisão 2026-09-27", e PublicationTransformer.transformActivity()
 * para a resolução explícita destes valores antes de chegarem aqui.
 * NOTA: image_url → imagem_url (typo existente — ADR-0015).
 *
 * Level 3, 2026-09-23 — findByEngineId()/findPublicationStateByEngineId()
 * passam a receber EngineActivityId (identidade estável de fonte,
 * source_key+source_item_id via UUIDv5), não mais StagingActivityId. O
 * valor efectivamente gravado em engine_activity_id continua a vir de
 * `activity.stagingId` em insert()/update() — sem mudança aqui, porque
 * ActivityPublisher.adaptToPublishableActivity() já garante que esse campo
 * carrega a identidade estável derivada no momento em que activity chega
 * a este repositório (ver nota nesse método).
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { SAME_PROJECT_LINK, type PromotionLinkColumns } from '../promotionLink.js';
import type { IPublicActivityRepository } from '../interfaces.js';
import type {
  PublishableActivity,
  PublicActivityId,
  StagingActivityId,
  EngineActivityId,
  PublicationRunId,
  PublicActivityPublicationState,
  EngineStatus,
} from '../../types/domain.js';

/**
 * end_date gravado ao arquivar: início do dia UTC de há DOIS dias. Com um
 * só dia, um relógio do processo adiantado poucos segundos perto da
 * meia-noite UTC gravaria um end_date igual ao current_date da base, que a
 * vista ainda mostra (revisão r0). Dois dias toleram até 24 h de desvio.
 */
export const ARCHIVE_END_DATE_DAYS_BACK = 2;
export function archivedEndDate(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - ARCHIVE_END_DATE_DAYS_BACK));
}

export class PublicActivityRepository implements IPublicActivityRepository {
  /**
   * `staging`: onde gravar a ligação de promoção. Por omissão, o mesmo cliente e
   * as colunas da 0005 (publicação no próprio projecto). No publicador entre
   * projectos: o cliente do STAGING e PRODUCTION_LINK (o `db` é o da produção).
   */
  constructor(
    private readonly db: SupabaseClient,
    private readonly staging: { readonly db: SupabaseClient; readonly link: PromotionLinkColumns } = { db, link: SAME_PROJECT_LINK },
  ) {}

  async insert(activity: PublishableActivity, _runId: PublicationRunId): Promise<PublicActivityId> {
    const { data, error } = await this.db
      .from('activities')
      .insert({
        // Campos do app (whitelist ADR-0018)
        title:             activity.title,
        description:       activity.description,
        start_date:        activity.startDate?.toISOString() ?? null,
        end_date:          activity.endDate?.toISOString()   ?? null,
        imagem_url:        activity.imageUrl,     // typo intencional (ADR-0015)
        url:               activity.sourceUrl,
        phone:             activity.phone,
        venue_id:          activity.resolvedPublicVenueId ?? null,
        // Activity 9/26 — recurrence_type é sempre resolvido pelo
        // PublicationTransformer (nunca null aqui); days/time podem ser
        // null (não recorrente, ou loss-aware).
        recurrence_type:   activity.recurrenceType ?? 'none',
        recurrence_days:   activity.recurrenceDays ?? null,
        recurrence_time:   activity.recurrenceTime ?? null,
        // Campos da engine
        engine_activity_id: activity.stagingId,
        source_key:         activity.sourceKey,
        product_key:        activity.productKey,
        engine_status:      'active',
        last_published_at:  new Date().toISOString(),
        // category, schedule, price, is_free, is_sponsored,
        // interested_count → NUNCA aqui (ADR-0018)
      })
      .select('id')
      .single();

    if (error || !data) throw new Error(`PublicActivityRepository.insert: ${error?.message ?? 'no data'}`);
    return data.id as PublicActivityId;
  }

  async update(publicActivityId: PublicActivityId, activity: PublishableActivity): Promise<void> {
    const { error } = await this.db
      .from('activities')
      .update({
        title:             activity.title,
        description:       activity.description,
        start_date:        activity.startDate?.toISOString() ?? null,
        end_date:          activity.endDate?.toISOString()   ?? null,
        imagem_url:        activity.imageUrl,
        url:               activity.sourceUrl,
        phone:             activity.phone,
        venue_id:          activity.resolvedPublicVenueId ?? null,
        recurrence_type:   activity.recurrenceType ?? 'none',
        recurrence_days:   activity.recurrenceDays ?? null,
        recurrence_time:   activity.recurrenceTime ?? null,
        // Uma activity arquivada que volta a ser publicada fica activa outra vez.
        engine_status:     'active',
        last_published_at: new Date().toISOString(),
      })
      .eq('id', publicActivityId);

    if (error) throw new Error(`PublicActivityRepository.update: ${error.message}`);
  }

  /**
   * Arquiva a activity pública (engine_status = archived) E esconde-a no app.
   *
   * 15/11/2026 — a vista public.active_activities (baseline 0000), que é o
   * que o app lê, NÃO filtra engine_status: só end_date, start_date e
   * recurrence_type. Marcar só engine_status deixava a activity arquivada
   * visível no app (retirar conteúdo errado não tinha efeito). Sem
   * migration: fecha-se também end_date dois dias antes (UTC), que a vista
   * exclui por `end_date >= current_date` para qualquer recurrence_type.
   * Uma republicação posterior (update) repõe end_date e engine_status.
   */
  async archive(publicActivityId: PublicActivityId): Promise<void> {
    const now = new Date();
    const { error } = await this.db
      .from('activities')
      .update({
        engine_status:     'archived',
        end_date:          archivedEndDate(now).toISOString(),
        last_published_at: now.toISOString(),
      })
      .eq('id', publicActivityId);

    if (error) throw new Error(`PublicActivityRepository.archive: ${error.message}`);
  }

  async linkToStaging(stagingActivityId: StagingActivityId, publicActivityId: PublicActivityId): Promise<void> {
    const { error } = await this.staging.db
      .schema('staging')
      .from('activities_staging')
      .update({ [this.staging.link.activity]: publicActivityId })
      .eq('id', stagingActivityId);

    if (error) throw new Error(`PublicActivityRepository.linkToStaging: ${error.message}`);
  }

  async findByEngineId(engineActivityId: EngineActivityId): Promise<PublicActivityId | null> {
    const { data, error } = await this.db
      .from('activities')
      .select('id')
      .eq('engine_activity_id', engineActivityId)
      .maybeSingle();

    if (error) throw new Error(`PublicActivityRepository.findByEngineId: ${error.message}`);
    return data ? (data.id as PublicActivityId) : null;
  }

  async findPublicationStateByEngineId(engineActivityId: EngineActivityId): Promise<PublicActivityPublicationState | null> {
    const { data, error } = await this.db
      .from('activities')
      .select('id, last_published_at, engine_status')
      .eq('engine_activity_id', engineActivityId)
      .maybeSingle();

    if (error) throw new Error(`PublicActivityRepository.findPublicationStateByEngineId: ${error.message}`);
    if (!data) return null;

    return {
      publicActivityId: data.id as PublicActivityId,
      lastPublishedAt:  new Date(data.last_published_at as string),
      engineStatus:     data.engine_status as EngineStatus,
    };
  }
}
