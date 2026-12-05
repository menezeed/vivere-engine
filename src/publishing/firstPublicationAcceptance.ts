/**
 * Aceitação da PRIMEIRA publicação UK (1 actividade). Pura: compara
 * instantâneos lidos ANTES e DEPOIS (leituras só de SELECT), sem rede.
 * Uma falha aqui é NO-GO e dispara o rollback (rollbackProductionPublication).
 */
type Row = Readonly<Record<string, unknown>>;

export interface AcceptanceSnapshot {
  /** public.activities da produção (todas as linhas). */
  readonly activities: readonly Row[];
  /** public.venues da produção (pelo menos o venue da nova linha). */
  readonly venues: readonly Row[];
  /** staging.activities_staging do produto (id, proposal_status, promoted_prod_activity_id). */
  readonly staging: readonly Row[];
}

export interface AcceptanceInput {
  readonly before: AcceptanceSnapshot;
  readonly after: AcceptanceSnapshot;
  readonly productKey: string;
  readonly approvedStagingId: string;
  /** Linhas públicas que não são do Engine (legado); hoje 33. */
  readonly expectedLegacyCount: number;
  readonly centre: { readonly lat: number; readonly lng: number };
  readonly radiusKm: number;
  readonly timeZone: string;
  readonly now: Date;
}

const km = (a: { lat: number; lng: number }, b: { lat: number; lng: number }): number => {
  const r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
};
const stable = (r: Row): string => JSON.stringify(Object.keys(r).sort().map((k) => [k, r[k]]));

export function checkFirstPublication(i: AcceptanceInput): { ok: boolean; falhas: string[]; novaLinha: string | null } {
  const f: string[] = [];
  const beforeById = new Map(i.before.activities.map((r) => [r['id'] as string, r]));
  const afterById = new Map(i.after.activities.map((r) => [r['id'] as string, r]));

  // 1. Exactamente +1 linha; nenhuma linha anterior alterada ou removida.
  const added = i.after.activities.filter((r) => !beforeById.has(r['id'] as string));
  if (added.length !== 1) f.push(`esperada 1 linha nova em public.activities, encontradas ${added.length}`);
  for (const [id, b] of beforeById) {
    const a = afterById.get(id);
    if (!a) f.push(`linha ${id} desapareceu`);
    else if (stable(a) !== stable(b)) f.push(`linha ${id} foi alterada`);
  }
  const legacy = i.after.activities.filter((r) => r['engine_activity_id'] == null).length;
  if (legacy !== i.expectedLegacyCount) f.push(`legado: ${legacy} linhas, esperadas ${i.expectedLegacyCount}`);

  // 2. A linha nova é do produto, activa, do Engine e visível (vista active_activities, data local).
  const row = added[0];
  if (row) {
    if (row['product_key'] !== i.productKey) f.push(`product_key ${String(row['product_key'])}, esperado ${i.productKey}`);
    if (row['engine_status'] !== 'active') f.push(`engine_status ${String(row['engine_status'])}`);
    if (!row['engine_activity_id']) f.push('sem engine_activity_id');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: i.timeZone }).format(i.now);
    const end = row['end_date'] as string | null, start = row['start_date'] as string | null, rt = row['recurrence_type'] as string | null;
    const visible = (end === null || end.slice(0, 10) >= today) && ((rt !== null && rt !== 'none') || (start !== null && start.slice(0, 10) >= today));
    if (!visible) f.push('a linha nova não fica visível na app (datas)');

    // 3. Venue com coordenadas e dentro do raio da região.
    const venue = i.after.venues.find((v) => v['id'] === row['venue_id']);
    const lat = Number(venue?.['lat']), lng = Number(venue?.['lng']);
    if (!venue || !Number.isFinite(lat) || !Number.isFinite(lng) || lat === 0 || lng === 0) f.push('venue da linha nova sem coordenadas utilizáveis');
    else if (km(i.centre, { lat, lng }) > i.radiusKm) f.push(`venue a ${km(i.centre, { lat, lng }).toFixed(1)} km do centro (máximo ${i.radiusKm})`);
  }

  // 4. Staging: só a aprovada ficou ligada; nenhuma decisão humana mudou.
  const stBefore = new Map(i.before.staging.map((r) => [r['id'] as string, r]));
  for (const s of i.after.staging) {
    const b = stBefore.get(s['id'] as string);
    if (b && b['proposal_status'] !== s['proposal_status']) f.push(`decisão humana alterada em ${String(s['id'])}`);
    const linked = s['promoted_prod_activity_id'] ?? null;
    const wasLinked = b?.['promoted_prod_activity_id'] ?? null;
    if (s['id'] === i.approvedStagingId) {
      if (!row || linked !== row['id']) f.push('a actividade aprovada não ficou ligada à linha nova');
    } else if (linked !== wasLinked) f.push(`ligação inesperada em ${String(s['id'])}`);
  }
  if (!i.after.staging.some((s) => s['id'] === i.approvedStagingId)) f.push('actividade aprovada ausente do instantâneo do staging');

  return { ok: f.length === 0, falhas: f, novaLinha: row ? (row['id'] as string) : null };
}
