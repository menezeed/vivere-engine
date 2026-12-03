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
   * Leitura COMPLETA, paginada por REVIEWS_PAGE (ordem ascendente estável:
   * inserções concorrentes vão para o fim e não deslocam páginas já lidas).
   * A contagem exacta da 1.ª página é o instantâneo a ler:
   * - contagem > REVIEWS_MAX_ROWS → recusa logo (sem ler o resto);
   * - pára ao atingir a contagem ou numa página curta (sem pedido extra);
   * - total lido abaixo da contagem (ex.: max-rows < REVIEWS_PAGE) → erro.
   * Exactamente REVIEWS_MAX_ROWS é aceite (antes era recusado: erro de um).
   * Revisões gravadas durante a leitura (mais recentes) podem ficar de fora,
   * como numa leitura feita um instante antes; nunca se perde uma anterior.
   * Antes: .limit(1000) cortava em silêncio e o badge divergia do filtro.
   */
  private async readAll(
    label: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    filter: (q: any) => any,
  ): Promise<EligibilityReviewRow[]> {
    const rows: EligibilityReviewRow[] = [];
    let expected: number | null = null;
    for (let from = 0; ; from += REVIEWS_PAGE) {
      const { data, error, count } = await filter(this.table().select(COLUMNS, { count: 'exact' }))
        .order('reviewed_at', { ascending: true }).order('id', { ascending: true })
        .range(from, from + REVIEWS_PAGE - 1);
      if (error) throw new Error(`EligibilityReviewRepository.${label}: ${error.message}`);
      if (from === 0) {
        if (typeof count !== 'number') throw new Error(`EligibilityReviewRepository.${label}: leitura incompleta (contagem indisponível)`);
        if (count > REVIEWS_MAX_ROWS) throw new Error(`EligibilityReviewRepository.${label}: mais de ${REVIEWS_MAX_ROWS} revisões (${count}); leitura recusada`);
        expected = count;
      }
      const page = (data ?? []) as unknown as EligibilityReviewRow[];
      rows.push(...page);
      if (page.length < REVIEWS_PAGE || rows.length >= expected!) break;
      // Defesa contra um ciclo sem fim (ex.: servidor que ignora o range).
      if (rows.length >= REVIEWS_MAX_ROWS) break;
    }
    if (expected === null || rows.length < expected) {
      throw new Error(`EligibilityReviewRepository.${label}: leitura incompleta (${rows.length} de ${expected ?? '?'})`);
    }
    return rows;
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
