/**
 * staging.activity_eligibility_reviews (migração 0033). Só SELECT e INSERT:
 * append-only, a trilha de auditoria nunca é alterada nem apagada pelo runtime.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { EligibilityReviewInput, EligibilityReviewRow } from '../eligibility/humanReview';

const COLUMNS = `id, activity_staging_id, product_key, source_key, source_item_id, external_url,
  classification, confidence, evidence_text, evidence_url, audience, membership_required, booking,
  availability, additional_costs, verified_at, notes, reviewed_by, reviewed_role, reviewed_at`;

export interface NewEligibilityReview extends EligibilityReviewInput {
  activity_staging_id: string;
  product_key: string;
  source_key: string;
  source_item_id: string;
  external_url: string | null;
  reviewed_by: string;
  reviewed_role: 'reviewer' | 'admin';
}

export interface IEligibilityReviewRepository {
  listByActivity(activityId: string): Promise<EligibilityReviewRow[]>;
  latestByActivityIds(activityIds: readonly string[]): Promise<Map<string, EligibilityReviewRow>>;
  /** Última revisão de cada actividade de um produto (filtro de elegibilidade efectiva). */
  latestByProduct(productKey: string): Promise<Map<string, EligibilityReviewRow>>;
  insert(review: NewEligibilityReview): Promise<EligibilityReviewRow>;
}

/** Página de leitura (o max-rows por omissão do PostgREST no Supabase é 1000). */
export const REVIEWS_PAGE = 1000;
/** Tecto de segurança: acima disto a leitura é recusada (falha explícita), nunca cortada. */
export const REVIEWS_MAX_ROWS = 20_000;
/** Pedidos para ler REVIEWS_MAX_ROWS (+1 para a página curta final, +1 de folga para escrita concorrente). */
export const MAX_PAGE_REQUESTS = Math.ceil(REVIEWS_MAX_ROWS / REVIEWS_PAGE) + 2;

/** A revisão mais recente: maior reviewed_at; empate → maior id (a mesma ordem do histórico). */
/** timestamptz → microssegundos (o Postgres guarda µs; Date.parse só tem ms). */
export function tsMicros(ts: string): number {
  const frac = ts.match(/\.(\d+)/)?.[1] ?? '';
  const base = Date.parse(ts.replace(/\.\d+/, ''));
  if (Number.isNaN(base)) throw new Error(`reviewed_at inválido: ${ts}`);
  return base * 1000 + Number((frac + '000000').slice(0, 6));
}

function isNewer(a: EligibilityReviewRow, b: EligibilityReviewRow): boolean {
  const ta = tsMicros(a.reviewed_at), tb = tsMicros(b.reviewed_at);
  return ta !== tb ? ta > tb : a.id > b.id;
}

function latestPerActivity(rows: readonly EligibilityReviewRow[]): Map<string, EligibilityReviewRow> {
  const out = new Map<string, EligibilityReviewRow>();
  for (const r of rows) {
    const cur = out.get(r.activity_staging_id);
    if (!cur || isNewer(r, cur)) out.set(r.activity_staging_id, r);
  }
  return out;
}

export class EligibilityReviewRepository implements IEligibilityReviewRepository {
  constructor(private readonly db: SupabaseClient) {}

  private table() { return this.db.schema('staging').from('activity_eligibility_reviews'); }

  /**
   * Leitura COMPLETA, paginada por REVIEWS_PAGE (offset, ordem (reviewed_at, id)).
   *
   * Escrita concorrente: a tabela é append-only (sem UPDATE/DELETE), mas o
   * reviewed_at por omissão é now() = INÍCIO da transacção do INSERT, por isso
   * uma revisão gravada durante a leitura pode ordenar-se ANTES de linhas já
   * lidas. Isso desloca as seguintes uma posição: a página seguinte relê uma
   * linha (duplicado), mas nenhuma linha pré-existente é saltada (as posições
   * só aumentam). Por isso:
   * - desduplica por id (o duplicado não conta nem aparece no histórico);
   * - pára só numa página curta (parar ao atingir a contagem perdia a última
   *   linha quando havia um duplicado — achado da revisão de 8f9473e);
   * - a contagem da 1.ª página: > REVIEWS_MAX_ROWS → recusa logo; linhas
   *   únicas abaixo dela (ex.: max-rows < REVIEWS_PAGE) → erro explícito;
   * - no máximo MAX_PAGE_REQUESTS pedidos (escrita contínua ou servidor que
   *   ignora o range) → erro explícito, nunca resultado parcial.
   * Revisões gravadas durante a leitura podem ou não entrar; as anteriores
   * ao início da leitura entram sempre. Exactamente REVIEWS_MAX_ROWS é aceite.
   */
  private async readAll(
    label: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    filter: (q: any) => any,
  ): Promise<EligibilityReviewRow[]> {
    const byId = new Map<string, EligibilityReviewRow>();
    let expected = 0;
    for (let req = 0, from = 0; ; req++, from += REVIEWS_PAGE) {
      if (req >= MAX_PAGE_REQUESTS) {
        throw new Error(`EligibilityReviewRepository.${label}: leitura não estabilizou em ${MAX_PAGE_REQUESTS} pedidos; recusada`);
      }
      const { data, error, count } = await filter(this.table().select(COLUMNS, { count: 'exact' }))
        .order('reviewed_at', { ascending: true }).order('id', { ascending: true })
        .range(from, from + REVIEWS_PAGE - 1);
      if (error) throw new Error(`EligibilityReviewRepository.${label}: ${error.message}`);
      if (req === 0) {
        if (typeof count !== 'number') throw new Error(`EligibilityReviewRepository.${label}: leitura incompleta (contagem indisponível)`);
        if (count > REVIEWS_MAX_ROWS) throw new Error(`EligibilityReviewRepository.${label}: mais de ${REVIEWS_MAX_ROWS} revisões (${count}); leitura recusada`);
        expected = count;
      }
      const page = (data ?? []) as unknown as EligibilityReviewRow[];
      for (const r of page) byId.set(r.id, r);
      if (page.length < REVIEWS_PAGE) break;
    }
    if (byId.size < expected) {
      throw new Error(`EligibilityReviewRepository.${label}: leitura incompleta (${byId.size} de ${expected})`);
    }
    return [...byId.values()];
  }

  /**
   * Histórico COMPLETO de uma actividade, mais recente primeiro. Antes:
   * .limit(200) sem contagem cortava a trilha de auditoria em silêncio.
   * Agora usa a mesma leitura completa (readAll: erro explícito se incompleta).
   */
  async listByActivity(activityId: string): Promise<EligibilityReviewRow[]> {
    const rows = await this.readAll('listByActivity', q => q.eq('activity_staging_id', activityId));
    return rows.sort((a, b) => (isNewer(a, b) ? -1 : isNewer(b, a) ? 1 : 0));
  }

  /** Última revisão de cada actividade (para a página da lista). */
  async latestByActivityIds(activityIds: readonly string[]): Promise<Map<string, EligibilityReviewRow>> {
    if (activityIds.length === 0) return new Map();
    const ids = [...activityIds];
    return latestPerActivity(await this.readAll('latestByActivityIds', q => q.in('activity_staging_id', ids)));
  }

  /** Mesma leitura completa e mesma regra de "mais recente" que latestByActivityIds (badge = filtro). */
  async latestByProduct(productKey: string): Promise<Map<string, EligibilityReviewRow>> {
    return latestPerActivity(await this.readAll('latestByProduct', q => q.eq('product_key', productKey)));
  }

  async insert(review: NewEligibilityReview): Promise<EligibilityReviewRow> {
    const { data, error } = await this.table().insert(review).select(COLUMNS).single();
    if (error) throw new Error(`EligibilityReviewRepository.insert: ${error.message}`);
    return data as unknown as EligibilityReviewRow;
  }
}
