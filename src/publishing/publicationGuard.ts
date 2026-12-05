/**
 * Bloqueio de publicação internacional (piloto UK, 26/11/2026).
 *
 * U8 (05/12/2026): a comparação de ocorrências passou a usar o fuso IANA do
 * produto (productTimeZones.ts). A allowlist é agora a dos produtos COM fuso
 * definido; vivere-60-plus-uk-test (Europe/London) entra. A publicação continua
 * a exigir revisão humana (só proposal_status = promoted é lido) e a gate de
 * elegibilidade 60+ da Review API. Histórico abaixo.
 *
 * A publicação converte as horas locais das fontes com um deslocamento
 * fixo do Brasil (SOURCE_LOCAL_UTC_OFFSET = '-03:00', occurrenceSelection.ts)
 * e a vista active_activities usa America/Sao_Paulo (0029). Publicar um
 * produto de outro país gravaria horas erradas. Até U8 (fuso por região)
 * estar implementado e validado, só os produtos desta allowlist podem ser
 * publicados — qualquer outro é recusado ANTES de qualquer escrita.
 *
 * Remover um produto desta lista NÃO é suficiente para o desbloquear:
 * U8 tem de substituir o deslocamento fixo primeiro.
 */
import { PRODUCT_TIME_ZONES } from './productTimeZones.js';

export const PUBLISHABLE_PRODUCT_KEYS: ReadonlySet<string> = new Set(Object.keys(PRODUCT_TIME_ZONES));

export class InternationalPublicationBlockedError extends Error {
  constructor(productKey: string) {
    super(
      `publicação recusada para o produto "${productKey}": só ${[...PUBLISHABLE_PRODUCT_KEYS].join(', ')} ` +
        'pode ser publicado: produto sem fuso horário definido (U8, productTimeZones.ts)',
    );
    this.name = 'InternationalPublicationBlockedError';
  }
}

export function assertPublishableProduct(productKey: string): void {
  if (!PUBLISHABLE_PRODUCT_KEYS.has(productKey)) throw new InternationalPublicationBlockedError(productKey);
}
