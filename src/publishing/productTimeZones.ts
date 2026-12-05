/**
 * U8 (05/12/2026): fuso horário IANA de cada produto publicável.
 *
 * As ocorrências das fontes estão em hora LOCAL da região. A publicação
 * usa este fuso para decidir o que é futuro (instante real, com horário de
 * verão via ICU), em vez do deslocamento fixo do Brasil (-03:00).
 * O armazenamento não muda (hora local com sufixo Z, convenção do app).
 *
 * Um produto só é publicável se tiver fuso aqui (publicationGuard). A
 * publicação continua a exigir revisão humana (proposal_status = promoted).
 */
export const PRODUCT_TIME_ZONES: Readonly<Record<string, string>> = Object.freeze({
  'vivere-60-mais': 'America/Sao_Paulo',
  // Piloto UK Richmond (ADR-0010; regions.ts: richmond_upon_thames, Europe/London).
  'vivere-60-plus-uk-test': 'Europe/London',
});

export const DEFAULT_SOURCE_TIME_ZONE = 'America/Sao_Paulo';

export function productTimeZone(productKey: string): string {
  const tz = PRODUCT_TIME_ZONES[productKey];
  if (!tz) throw new Error(`produto "${productKey}" sem fuso horário definido (U8): publicação recusada`);
  return tz;
}

/**
 * Instante real (UTC) de uma data/hora LOCAL num fuso IANA, com horário de
 * verão. Só as horas dentro da própria transição (01:00–02:00 locais na
 * madrugada da mudança) podem ficar a 1 h; irrelevante para actividades 60+.
 */
export function zonedLocalToUtc(date: string, time: string, timeZone: string): Date {
  const naiveUtc = Date.parse(`${date}T${time}:00Z`);
  // Data/hora inválida → Invalid Date (comportamento anterior: nunca é seleccionada).
  if (Number.isNaN(naiveUtc)) return new Date(Number.NaN);
  const offsetAt = (instant: number): number => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(instant)).map((p) => [p.type, p.value]));
    const asUtc = Date.UTC(Number(parts['year']), Number(parts['month']) - 1, Number(parts['day']), Number(parts['hour']), Number(parts['minute']), Number(parts['second']));
    return asUtc - instant;
  };
  // Duas iterações resolvem a mudança de desvio entre a hora "ingénua" e a real.
  const first = naiveUtc - offsetAt(naiveUtc);
  return new Date(naiveUtc - offsetAt(first));
}
