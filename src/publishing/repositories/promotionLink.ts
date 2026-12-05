/**
 * Colunas do staging que ligam uma linha revista à linha pública publicada.
 *
 * - SAME_PROJECT_LINK (actual, por omissão): public.* no MESMO projecto do
 *   staging; colunas da 0005 com FK da 0016.
 * - PRODUCTION_LINK (publicador entre projectos, preparado e desactivado): o
 *   id público é da PRODUÇÃO, por isso vive em colunas próprias sem FK
 *   (rascunho docs/operacao/rascunhos/STAGING-ligacao-promocao-entre-projectos).
 *
 * Os nomes vêm só desta allowlist (nunca de input), e o código lê sempre o
 * valor com o alias canónico, para que o mapeamento das linhas não mude.
 */
export interface PromotionLinkColumns {
  readonly activity: 'promoted_activity_id' | 'promoted_prod_activity_id';
  readonly venue: 'promoted_venue_id' | 'promoted_prod_venue_id';
}

export const SAME_PROJECT_LINK: PromotionLinkColumns = Object.freeze({ activity: 'promoted_activity_id', venue: 'promoted_venue_id' });
export const PRODUCTION_LINK: PromotionLinkColumns = Object.freeze({ activity: 'promoted_prod_activity_id', venue: 'promoted_prod_venue_id' });

/** `promoted_x_id` ou `promoted_x_id:promoted_prod_x_id` (alias PostgREST). */
export function aliasedColumn(canonical: string, actual: string): string {
  return canonical === actual ? canonical : `${canonical}:${actual}`;
}
