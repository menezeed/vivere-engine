/**
 * src/publishing/services/PublicationTransformer.ts
 *
 * Sprint 8.3 — Publishing Engine.
 *
 * Componente puro. Zero acesso a banco, zero chamadas a repositórios,
 * zero efeitos colaterais. Apenas transformação determinística entre:
 *
 *   PublishableVenue    → OperationalVenueInput
 *   PublishableActivity → OperationalActivityInput
 *
 * Mesma entrada + mesmo `publishedAt`/`asOf` injectados → sempre a mesma saída.
 * O Transformer nunca chama new Date(), Date.now() nem qualquer fonte de
 * tempo/aleatoriedade — ver ADR-0019 (Invariante 4, Publicação Determinística),
 * a decisão da revisão arquitectural da Sprint 8.3 (Questão B), e ADR-0020
 * (Sprint 8.7 — política de ocorrência futura para activities).
 *
 * Mapeamento de campos: whitelist definitiva do ADR-0018. Qualquer campo
 * fora da whitelist (category, schedule, price, is_free, is_sponsored,
 * interested_count, city) nunca é lido nem escrito aqui — lista positiva,
 * não lista negativa. Activity 9/26, 2026-09-27 — ADR-0018 revisto:
 * recurrence_type/recurrence_days/recurrence_time SAÍRAM da lista de
 * campos preservados/nunca-escritos e ENTRARAM na whitelist real — ver
 * nota completa em transformActivity() e em ADR-0018.
 *
 * Integração com os repositórios: NÃO é feita nesta sprint. Ver decisão
 * arquitectural da Sprint 8.3 (Questão C) — VenuePublisher/ActivityPublisher
 * (Sprint 8.4) actuam como Anti-Corruption Layer entre este componente e
 * IPublicVenueRepository/IPublicActivityRepository, que continuam a aceitar
 * PublishableVenue/PublishableActivity (contratos congelados da Sprint 8.2).
 *
 * CORRECÇÃO (Level 3, 2026-09-23) — Stable Source Activity Identity.
 * engine_activity_id deixou de ser activity.stagingId (efémero — novo em
 * cada ingestion_run, ver ADR sobre raw_activity_items append-only) e
 * passou a ser deriveEngineActivityId(activity.sourceKey,
 * activity.sourceItemId) — determinístico, estável entre execuções para a
 * mesma activity real. Backfill Safety Audit (2026-09-23) confirmou 0 de
 * 48 public.activities com engine_activity_id não-nulo — sem dados
 * existentes a reconciliar, mudança limpa antes da primeira publicação
 * real da Engine.
 */

import type {
  PublishableVenue,
  PublishableActivity,
  OperationalVenueInput,
  OperationalActivityInput,
  RecurrenceType,
  ActivityOccurrence,
} from '../types/domain.js';
import { selectNextOccurrence, occurrenceToDateRange } from './occurrenceSelection.js';
import { productTimeZone } from '../productTimeZones.js';
import { deriveEngineActivityId } from './activityIdentity.js';

// Activity 9/26, 2026-09-27 — mesmos valores já suportados pelo app
// (Activity 7/26), confirmados por código real (ExploreScreen.js,
// OnboardingScreen.js, services/notifications.js).
const VALID_RECURRENCE_TYPES = new Set<RecurrenceType>(['daily', 'weekly', 'biweekly', 'monthly']);

/**
 * Activity 9/26, 2026-09-27 — decide se (recurrenceType, recurrenceDays,
 * recurrenceTime) representa uma regra de recorrência ESTRUTURADA VÁLIDA,
 * suficiente para publicar uma activity só com base nela (sem ocorrência
 * concreta). Decisão Level 3 explícita: nunca usar apenas
 * `recurrence_type !== null` como critério — um estado incompleto (ex:
 * 'weekly' sem recurrence_days, ou um valor de tipo desconhecido) nunca é
 * tratado como recorrência publicável, mesmo que recurrence_type não seja
 * null/none.
 *
 * recurrence_time NULL é sempre permitido, para qualquer tipo válido —
 * loss-aware por desenho (Activity 8/26, Caso D: horários diferentes por
 * dia, recurrence_time explicitamente NULL, nunca inventado).
 *
 * daily/monthly não exigem recurrence_days aqui — nenhuma fonte real
 * observada até agora produz estes tipos (Activity 8/26 só implementa
 * detecção de weekly); a validação fica pronta para quando existir
 * evidência real, sem inventar uma exigência não confirmada.
 */
function isValidStructuredRecurrence(
  type: RecurrenceType | null,
  days: readonly number[] | null,
): boolean {
  if (type === null || type === 'none') return false;
  if (!VALID_RECURRENCE_TYPES.has(type)) return false;
  if ((type === 'weekly' || type === 'biweekly') && (!days || days.length === 0)) return false;
  return true;
}

/**
 * 15/11/2026 — hora de um evento pontual para recurrence_time, a partir da
 * ocorrência seleccionada (a mesma que dá start_date). Só aceita 'HH:MM'
 * válido (00:00–23:59); qualquer outra coisa → null (nunca inventada nem
 * "corrigida"). Sem ocorrência → null.
 */
export function eventTimeFromOccurrence(occurrence: ActivityOccurrence | null): string | null {
  const time = occurrence?.time ?? null;
  if (time === null) return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  return m ? `${m[1]}:${m[2]}` : null;
}

export class PublicationTransformer {
  /**
   * PublishableVenue → OperationalVenueInput.
   *
   * @param venue        Venue lido de staging (venues_staging + raw_venue_items).
   * @param publishedAt  Timestamp a gravar em last_published_at — sempre injectado
   *                     pelo chamador (VenuePublisher, Sprint 8.4). O Transformer
   *                     nunca gera o seu próprio timestamp.
   */
  static transformVenue(venue: PublishableVenue, publishedAt: Date): OperationalVenueInput {
    return {
      name:              venue.name,
      address:           venue.address,
      lat:               venue.lat,
      lng:               venue.lng,
      phone:             venue.phone,
      website:           venue.website,
      // TODO(Sprint futura, quando existir spec canónica de formato):
      // Architecture Book v1.1 §5.1 pede TRANSFORM ("normalizar formato") para
      // opening_hours_raw → opening_hours. Decisão da revisão arquitectural da
      // Sprint 8.3 (Questão A): normalização fica fora do âmbito desta sprint.
      // COPY puro, sem qualquer transformação inventada.
      opening_hours:     venue.openingHoursRaw,
      image_url:         venue.imageUrl,
      engine_venue_id:   venue.stagingId,
      source_key:        venue.sourceKey,
      product_key:       venue.productKey,
      engine_status:     'active',
      last_published_at: publishedAt,
    };
  }

  /**
   * PublishableActivity → OperationalActivityInput, ou null se não existir
   * nenhuma ocorrência futura NEM recorrência estruturada válida (ADR-0020,
   * revisto Activity 9/26) — activity efectivamente sem representação
   * operacional válida agora. O chamador (ActivityPublisher) decide a acção
   * sobre null: nunca inserir (se nunca publicada) ou arquivar (se já
   * publicada). O Transformer não toma essa decisão de negócio — apenas
   * sinaliza "sem representação operacional válida agora", continuando puro
   * e determinístico.
   *
   * Activity 9/26, 2026-09-27 — elegibilidade revista (Decision 2,
   * aprovada): uma activity recorrente (recurrence estruturada válida,
   * ver isValidStructuredRecurrence) é publicável mesmo com
   * occurrences=[] — não materializa ocorrências futuras, não inventa
   * start_date/end_date. Quando não há ocorrência concreta E a recorrência
   * não é válida, o comportamento é EXACTAMENTE o mesmo de antes desta
   * Activity: null (skip/archive). Quando existe ocorrência concreta E
   * recorrência válida simultaneamente (Activity 8/26, Caso E), o
   * comportamento temporal existente é preservado — start_date/end_date
   * vêm da ocorrência concreta, recurrence_* é escrito de qualquer forma.
   *
   * recurrence_type no OperationalActivityInput é SEMPRE resolvido
   * explicitamente aqui — nunca null, nunca depende do DEFAULT 'none' da
   * coluna Postgres (que só se aplica a campos OMITIDOS do INSERT, nunca a
   * um valor null explícito).
   *
   * @param activity     Activity lida de staging, com occurrences já parseado
   *                     (PublishableActivityRepository) e resolvedPublicVenueId
   *                     resolvido (pode ser null — proposed_new, Architecture
   *                     Book v1.1 §5.3).
   * @param publishedAt  Timestamp a gravar em last_published_at — sempre
   *                     injectado pelo chamador (ActivityPublisher).
   * @param asOf         Instante de referência para "ocorrência futura"
   *                     (ADR-0020) — sempre injectado, nunca new Date() aqui.
   *                     Mesma entrada + mesmo publishedAt + mesmo asOf →
   *                     sempre a mesma saída.
   */
  static transformActivity(
    activity: PublishableActivity,
    publishedAt: Date,
    asOf: Date,
  ): OperationalActivityInput | null {
    // U8: "futuro" decide-se no fuso do produto (Europe/London no piloto UK).
    const nextOccurrence = selectNextOccurrence(activity.occurrences, asOf, productTimeZone(activity.productKey));
    const hasValidRecurrence = isValidStructuredRecurrence(activity.recurrenceType, activity.recurrenceDays);

    if (nextOccurrence === null && !hasValidRecurrence) {
      // ADR-0020, regra 5, inalterada: nem ocorrência futura, nem
      // recorrência estruturada válida → sem representação operacional.
      return null;
    }

    const { startDate, endDate } = nextOccurrence !== null
      ? occurrenceToDateRange(nextOccurrence)
      // Recurrence-only (Activity 9/26, Decision 2): sem ocorrência
      // concreta, sem boundary inventado — NULL, nunca um placeholder.
      : { startDate: null, endDate: null };

    return {
      title:              activity.title,
      description:        activity.description,
      start_date:         startDate,
      end_date:           endDate,
      // imagem_url (typo intencional) — ADR-0015: raw_activity_items.image_url →
      // public.activities.imagem_url. Typo não corrigido nesta fase.
      imagem_url:         activity.imageUrl,
      url:                activity.sourceUrl,
      phone:              activity.phone,
      // null permitido — activity com venue_resolution_status = proposed_new.
      venue_id:           activity.resolvedPublicVenueId,
      // Level 3, 2026-09-23 — identidade estável, não mais activity.stagingId.
      engine_activity_id: deriveEngineActivityId(activity.sourceKey, activity.sourceItemId) as OperationalActivityInput['engine_activity_id'],
      source_key:         activity.sourceKey,
      product_key:        activity.productKey,
      engine_status:      'active',
      last_published_at:  publishedAt,
      // Activity 9/26, 2026-09-27 — recurrence_type sempre resolvido,
      // nunca null. Um estado inválido/incompleto (hasValidRecurrence
      // false) é tratado exactamente como ausência de recorrência —
      // nunca publicado como uma regra estruturada quebrada.
      recurrence_type: hasValidRecurrence ? (activity.recurrenceType as RecurrenceType) : 'none',
      recurrence_days: hasValidRecurrence ? activity.recurrenceDays : null,
      // 15/11/2026 — evento pontual (recurrence_type='none'): o app mostra a
      // hora a partir de recurrence_time e usa start_date só pela data
      // (slice(0,10)). Sem isto, a hora da ocorrência (ex.: 06:00 da Corrida
      // da Virada) perdia-se no app. A hora vem da MESMA ocorrência que dá o
      // start_date, só se for HH:MM válido; nunca inventada. O ramo
      // recorrente fica exactamente como estava (ver eventTimeFromOccurrence).
      recurrence_time: hasValidRecurrence
        ? activity.recurrenceTime
        : eventTimeFromOccurrence(nextOccurrence),
    };
  }
}
