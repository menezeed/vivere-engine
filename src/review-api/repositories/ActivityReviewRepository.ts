import type { SupabaseClient } from '@supabase/supabase-js';
import { parseAudienceRestriction } from '../eligibility/audienceRestriction';
import type { ReviewContext, ActivityStagingRow } from '../types/reviewTypes';
import { ALLOWED_TRANSITIONS } from '../types/reviewTypes';
import { parseListParams, buildListResponse, ilikeContains, type ListResponse } from '../types/listTypes';
import { logger } from '../../lib/logger';

export interface ActivityListQuery {
  page?: number;
  pageSize?: number;
  search?: string;
  status?: string;
  product_key?: string;
  venue_resolution?: string;
  source?: string;
  sort?: string;
  order?: 'asc' | 'desc';
  /**
   * Issue #62: filtro por source_item_id calculado a partir da auditoria de
   * elegibilidade. Aplicado no servidor, antes do range, para a paginação
   * reflectir o filtro.
   */
  /** Filtro de elegibilidade: mesma chave da classificação (fonte + id + URL). */
  source_item_ids?: { mode: 'in' | 'not_in'; source_key: string; ids: string[]; urls: string[] };
  /**
   * Filtro de elegibilidade EFECTIVA (revisão humana válida > auditoria),
   * calculado no serviço por actividade. Lista vazia → nenhuma linha.
   */
  activity_ids?: string[];
}

/** Valor PostgREST entre aspas (para filtros dentro de or()). */
function postgrestValue(v: string): string {
  return `"${v.replace(/["\\]/g, '')}"`;
}

/** Lista PostgREST para `not.in.(...)`: valores entre aspas (contêm ':'). */
function postgrestInList(ids: string[]): string {
  return `(${ids.map(v => `"${v.replace(/["\\]/g, '')}"`).join(',')})`;
}

/** Máximo de actividades por produto lidas para o filtro de elegibilidade. */
export const KEYS_LIMIT = 2000;

export interface ActivityKeyRow {
  id: string;
  product_key: string;
  source_key: string | null;
  source_item_id: string | null;
  external_url: string | null;
  /** Campos da triagem do Admin (só leitura). Opcionais para os duplos de teste antigos. */
  proposal_status?: string;
  venue_resolution_status?: string;
  title?: string | null;
  occurrence_count?: number;
  last_date?: string | null;
  has_recurrence_text?: boolean;
  /** Classe da proposta automática do colector (raw_payload.eligibility_proposal), se houver. */
  proposed_classification?: string | null;
  audience_restriction?: import('../eligibility/audienceRestriction').AudienceRestriction | null;
}

const LIST_SELECT = `
  id, raw_activity_item_id, product_key,
  proposal_status, venue_resolution_status,
  reviewed_by, reviewed_at, promoted_at, promoted_activity_id, created_at,
  raw_activity_items!inner (
    title, description, source_key, source_item_id, image_url, external_url,
    venue_mention_raw_text, venue_mention_confidence_hint, occurrences, recurrence_text_hint,
    restricted_audience:raw_payload->restricted_audience
  )
`;

const DETAIL_SELECT = `
  id, raw_activity_item_id, product_key,
  proposal_status, venue_resolution_status,
  reviewed_by, reviewed_at, promoted_at, promoted_activity_id, created_at,
  raw_activity_items!inner (
    title, description, source_key, source_item_id, image_url, external_url,
    venue_mention_raw_text, venue_mention_confidence_hint,
    occurrences, recurrence_text_hint, raw_payload
  )
`;

function parseOccurrences(raw: unknown): ActivityStagingRow['occurrences'] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw as ActivityStagingRow['occurrences'];
  try { return JSON.parse(raw as string); } catch { return []; }
}

function flattenRow(data: Record<string, unknown>, includePayload = false): ActivityStagingRow {
  const raw = data['raw_activity_items'] as Record<string, unknown> | null ?? {};
  return {
    id:                      data['id'] as string,
    raw_activity_item_id:    data['raw_activity_item_id'] as string,
    product_key:             data['product_key'] as string,
    proposal_status:         data['proposal_status'] as ActivityStagingRow['proposal_status'],
    venue_resolution_status: data['venue_resolution_status'] as string,
    reviewed_by:             data['reviewed_by'] as string | null,
    reviewed_at:             data['reviewed_at'] as string | null,
    promoted_at:             data['promoted_at'] as string | null,
    promoted_activity_id:    data['promoted_activity_id'] as string | null,
    created_at:              data['created_at'] as string,
    title:                   raw['title'] as string,
    description:             raw['description'] as string | null,
    source_key:              raw['source_key'] as string,
    source_item_id:          (raw['source_item_id'] as string | undefined) ?? null,
    image_url:               raw['image_url'] as string | null,
    external_url:            raw['external_url'] as string | null,
    venue_mention_raw_text:  raw['venue_mention_raw_text'] as string | null,
    venue_mention_confidence_hint: raw['venue_mention_confidence_hint'] as string | null,
    occurrences:             parseOccurrences(raw['occurrences']),
    recurrence_text_hint:    (raw['recurrence_text_hint'] as string | null | undefined) ?? null,
    // Público restrito (piloto UK): só valores enumerados; rótulo gerado no servidor.
    audience_restriction:    parseAudienceRestriction(
      raw['restricted_audience'] ?? (raw['raw_payload'] as Record<string, unknown> | null | undefined)?.['restricted_audience'],
    ),
    ...(includePayload ? { raw_payload: raw['raw_payload'] as Record<string, unknown> } : {}),
  };
}

/** Factos de horário para a triagem: nº de datas, última data e se há recorrência em texto. */
export function scheduleFacts(occ: NonNullable<ActivityStagingRow['occurrences']>, recurrence: unknown, whenText: unknown): { occurrence_count: number; last_date: string | null; has_recurrence_text: boolean } {
  const dates = occ.map(o => o.end_date ?? o.date).filter((d): d is string => typeof d === 'string' && d.length > 0).sort();
  const text = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
  return { occurrence_count: occ.length, last_date: dates.at(-1) ?? null, has_recurrence_text: text(recurrence) || text(whenText) };
}

export class ActivityReviewRepository {
  constructor(private readonly db: SupabaseClient) {}

  async list(query: ActivityListQuery): Promise<ListResponse<ActivityStagingRow>> {
    const { page, pageSize, offset, search, status, product_key, sort, order } =
      parseListParams(query as Record<string, string | undefined>);

    const validSorts: Record<string, string> = {
      created_at:  'created_at',
      reviewed_at: 'reviewed_at',
    };
    const sortCol = validSorts[sort] ?? 'created_at';

    let q = this.db
      .schema('staging')
      .from('activities_staging')
      .select(LIST_SELECT, { count: 'exact' })
      .order(sortCol, { ascending: order === 'asc' })
      // Desempate estável (Issue #60): ingestões em lote dão created_at repetido
      // (133 linhas UK com 3 valores) e o OFFSET repetia/saltava linhas entre páginas.
      .order('id', { ascending: true })
      .range(offset, offset + pageSize - 1);

    if (status)                  q = q.eq('proposal_status', status);
    if (product_key)             q = q.eq('product_key', product_key);
    if (query.venue_resolution)  q = q.eq('venue_resolution_status', query.venue_resolution);
    if (query.source)            q = q.eq('raw_activity_items.source_key', query.source);
    // Pesquisa por título NO SERVIDOR (o embed é !inner, logo o filtro
    // restringe as linhas-pai, como o de source acima). Antes filtrava em
    // memória só a página já cortada por .range(): a pesquisa ignorava as
    // outras páginas e totalItems/totalPages não reflectiam o filtro.
    if (search)                  q = q.ilike('raw_activity_items.title', ilikeContains(search));
    if (query.activity_ids) {
      if (query.activity_ids.length === 0) return buildListResponse([], 0, page, pageSize);
      q = q.in('id', query.activity_ids);
    }
    const idf = query.source_item_ids;
    if (idf) {
      // Lista vazia com 'in' → nenhuma linha (sem ir à base).
      if (idf.mode === 'in' && idf.ids.length === 0) return buildListResponse([], 0, page, pageSize);
      if (idf.mode === 'in') {
        q = q.eq('raw_activity_items.source_key', idf.source_key)
          .in('raw_activity_items.source_item_id', idf.ids)
          .in('raw_activity_items.external_url', idf.urls);
      } else if (idf.ids.length > 0) {
        // NOT (fonte = S AND id IN E AND url IN U) — exclui só as linhas que casam.
        // url NULL é mismatch (não casa): sem o is.null, NOT IN com NULL dá NULL e
        // a linha sairia de not_audited (Codex r1, achado 3).
        q = q.or(
          `source_key.neq.${postgrestValue(idf.source_key)},source_item_id.not.in.${postgrestInList(idf.ids)},external_url.is.null,external_url.not.in.${postgrestInList(idf.urls)}`,
          { referencedTable: 'raw_activity_items' },
        );
      }
    }

    const { data, error, count } = await q;
    if (error) throw new Error(`ActivityReviewRepository.list: ${error.message}`);

    const items = (data ?? []).map(row => flattenRow(row as Record<string, unknown>));

    return buildListResponse(items, count ?? 0, page, pageSize);
  }

  /**
   * Chave de cada actividade de um produto (para calcular a elegibilidade
   * efectiva no filtro). Só leitura; limitada e verificada pela contagem
   * exacta: um corte silencioso daria um filtro errado, por isso recusa.
   */
  async keysForProduct(productKey: string, limit = KEYS_LIMIT): Promise<ActivityKeyRow[]> {
    const { data, error, count } = await this.db
      .schema('staging')
      .from('activities_staging')
      .select('id, product_key, proposal_status, venue_resolution_status, raw_activity_items!inner ( title, source_key, source_item_id, external_url, occurrences, recurrence_text_hint, when_text:raw_payload->>when_text, proposed_classification:raw_payload->eligibility_proposal->>classification, restricted_audience:raw_payload->restricted_audience )', { count: 'exact' })
      .eq('product_key', productKey)
      .order('id', { ascending: true })
      .range(0, limit - 1);
    if (error) throw new Error(`ActivityReviewRepository.keysForProduct: ${error.message}`);
    const rows = data ?? [];
    if (typeof count !== 'number' || count !== rows.length) {
      throw new Error(`ActivityReviewRepository.keysForProduct: leitura incompleta (${rows.length} de ${count ?? '?'})`);
    }
    return rows.map(r => {
      const raw = (r as Record<string, unknown>)['raw_activity_items'] as Record<string, unknown> | null ?? {};
      return {
        id: (r as Record<string, unknown>)['id'] as string,
        product_key: (r as Record<string, unknown>)['product_key'] as string,
        source_key: (raw['source_key'] as string | undefined) ?? null,
        source_item_id: (raw['source_item_id'] as string | undefined) ?? null,
        external_url: (raw['external_url'] as string | undefined) ?? null,
        proposal_status: (r as Record<string, unknown>)['proposal_status'] as string,
        venue_resolution_status: (r as Record<string, unknown>)['venue_resolution_status'] as string,
        ...scheduleFacts(parseOccurrences(raw['occurrences']) ?? [], raw['recurrence_text_hint'], raw['when_text']),
        title: (raw['title'] as string | undefined) ?? null,
        proposed_classification: (raw['proposed_classification'] as string | null | undefined) ?? null,
        audience_restriction: parseAudienceRestriction(raw['restricted_audience']),
      };
    });
  }

  async getById(id: string): Promise<ActivityStagingRow | null> {
    const { data, error } = await this.db
      .schema('staging')
      .from('activities_staging')
      .select(DETAIL_SELECT)
      .eq('id', id)
      .single();

    if (error) {
      if (error.code === 'PGRST116') return null;
      throw new Error(`ActivityReviewRepository.getById: ${error.message}`);
    }
    return flattenRow(data as Record<string, unknown>, true);
  }

  async updateStatus(id: string, ctx: ReviewContext): Promise<void> {
    const current = await this.getById(id);
    if (!current) throw new Error(`Activity ${id} não encontrada`);

    const transition = ALLOWED_TRANSITIONS[current.proposal_status];
    const nextStatus = transition?.[ctx.action];
    if (!nextStatus) throw new Error(`Transição inválida: ${current.proposal_status} → ${ctx.action}`);

    const { error } = await this.db
      .schema('staging')
      .from('activities_staging')
      .update({ proposal_status: nextStatus, reviewed_by: ctx.reviewedBy, reviewed_at: new Date().toISOString() })
      .eq('id', id);

    if (error) throw new Error(`ActivityReviewRepository.updateStatus: ${error.message}`);
    logger.info({ id, action: ctx.action, nextStatus, reviewedBy: ctx.reviewedBy }, 'activity status atualizado');
  }

  async markPromoted(id: string, reviewedBy: string): Promise<void> {
    const { error } = await this.db
      .schema('staging')
      .from('activities_staging')
      .update({ proposal_status: 'promoted', promoted_at: new Date().toISOString(), promoted_activity_id: null, reviewed_by: reviewedBy, reviewed_at: new Date().toISOString() })
      .eq('id', id)
      .eq('proposal_status', 'approved');

    if (error) throw new Error(`ActivityReviewRepository.markPromoted: ${error.message}`);
    logger.info({ id, reviewedBy }, 'activity marcada como promoted (staging only)');
  }
}
