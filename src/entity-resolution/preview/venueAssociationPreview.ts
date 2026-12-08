/**
 * Pré-visualização da associação actividade → venue existente (piloto UK).
 *
 * SÓ LEITURA e pura: recebe instantâneos (actividades, venues, decisões) e
 * devolve, por actividade, uma proposta explicada. Nada aqui escreve, aprova
 * venues nem muda proposal_status. A escrita (venue_resolution_status) é um
 * passo separado que exige autorização do PO.
 *
 * Reutiliza o Entity Resolution existente (NameMatcher en-GB, haversine) em vez
 * de um segundo sistema. Diferenças deliberadas face ao Engine:
 *   - considera TODOS os venues do produto, incluindo pending_review: associar
 *     não aprova o venue (a proposta diz se o venue ainda precisa de aprovação);
 *   - antes de pontuar nomes, recusa menções que são só uma localidade
 *     ("Teddington" nunca vira "Park Hotel Teddington");
 *   - "segura" exige prova independente do nome: identificador estável da fonte,
 *     o mesmo registo de venue da mesma fonte, um alias confirmado, ou nome igual
 *     corroborado por código postal / coordenadas. Tudo o resto é "rever".
 *
 * Ordem das regras (a primeira que decide, ganha):
 *   0. preservar: decisão humana anterior ou venue já resolvido → kept
 *   1. sem menção / "various locations" → not_found
 *   2. menção = localidade conhecida → not_found
 *   3. venue_source_item_id no payload (mesma fonte) → safe
 *   4. mesma fonte e nome igual ao registo de venue dessa fonte → safe
 *   5. alias confirmado (config do produto) → safe
 *   6. outras fontes: nome igual + (código postal igual ou ≤ 150 m) → safe;
 *      nome igual sem corroboração, nome abreviado, semelhante, ou só o mesmo
 *      código postal → review (com candidatos);
 *   7. nada → not_found.
 * Mais de um venue "seguro" → review (ambíguo).
 */
import { createNameMatcherEnGB } from '../matchers/NameMatcher.js';
import { haversineDistance } from '../utils/geo.js';
import { normalize, STOPWORDS_EN_GB } from '../utils/text.js';
import type { VenueCandidate, VenueStagingId } from '../types/domain.js';

export interface PreviewActivity {
  id: string;
  product_key: string;
  title: string;
  source_key: string;
  proposal_status: string;
  venue_resolution_status: string;
  venue_mention: string | null;
  /** Código postal declarado pela fonte (FiSH, curadoria). */
  postcode: string | null;
  /** Identificador estável do venue na mesma fonte (ex.: "venue:508"), quando o colector o regista. */
  venue_source_item_id: string | null;
}

export interface PreviewVenue {
  id: string;
  product_key: string;
  name: string;
  city: string | null;
  proposal_status: string;
  address: string | null;
  lat: number | null;
  lng: number | null;
  source_key: string;
  source_item_id: string;
}

export interface PreviewConfig {
  product_key: string;
  /** Centro e raio do produto: venues fora ficam fora (protecção entre regiões). */
  centre: { lat: number; lng: number };
  radius_km: number;
  /** Nomes de localidades/bairros: menção só com isto não é um local. */
  localities: string[];
  /** Menções genéricas sem local (ex.: "Various locations"). */
  unspecified: string[];
  /** Aliases confirmados: texto da menção → venue (fonte + id estável na fonte). */
  aliases: Array<{ mention: string; venue_source_key: string; venue_source_item_id: string; note: string }>;
}

export type PreviewOutcome = 'safe' | 'review' | 'not_found' | 'kept';

export interface PreviewCandidate {
  venue_id: string;
  venue_name: string;
  venue_status: string;
  why: string;
}

export interface ActivityProposal {
  activity_id: string;
  title: string;
  source_key: string;
  mention: string | null;
  outcome: PreviewOutcome;
  /** Rule that decided (stable code for counting and tests). */
  rule: string;
  reason: string;
  venue: { id: string; name: string; status: string; needs_approval: boolean } | null;
  candidates: PreviewCandidate[];
}

export interface DuplicateVenuePair {
  a: { id: string; name: string; status: string };
  b: { id: string; name: string; status: string };
  kind: 'possible_duplicate' | 'shared_location';
  why: string;
}

export interface VenuePreviewReport {
  product_key: string;
  summary: Record<PreviewOutcome, number> & { total: number; safe_needing_venue_approval: number };
  by_rule: Record<string, number>;
  /** Venues pendentes cuja aprovação desbloqueia associações seguras (maior impacto primeiro). */
  venues_unlocking: Array<{ venue_id: string; venue_name: string; status: string; activities: number }>;
  excluded_venues: Array<{ id: string; name: string; why: string }>;
  duplicates: DuplicateVenuePair[];
  proposals: ActivityProposal[];
}

const SAFE_DISTANCE_M = 150;
const DUPLICATE_DISTANCE_M = 200;
const APPROVED = new Set(['approved', 'promoted']);

const UK_POSTCODE = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/i;
export function extractPostcode(text: string | null | undefined): string | null {
  const m = text ? UK_POSTCODE.exec(text) : null;
  return m ? `${m[1]!.toUpperCase()} ${m[2]!.toUpperCase()}` : null;
}

/** Normalização para comparar nomes: minúsculas, sem acentos/pontuação, apóstrofos tipográficos incluídos. */
export function venueKey(s: string): string {
  return normalize(s.replace(/[’‘`´]/g, "'"), { removeStopwords: false });
}

/** Tokens significativos (sem stopwords en-GB nem "the"). */
function tokens(s: string): string[] {
  return normalize(s.replace(/[’‘`´]/g, "'"), { removeStopwords: true, stopwords: STOPWORDS_EN_GB }).split(' ').filter(Boolean);
}

const nameMatcher = createNameMatcherEnGB();
function nameScore(mention: string, v: PreviewVenue): { value: number; how: string } {
  const s = nameMatcher.score({ raw_text: mention, raw_address_text: null, confidence_hint: 'explicit_name' }, asCandidate(v));
  return { value: s.value, how: s.subMethod ?? 'name' };
}
function asCandidate(v: PreviewVenue): VenueCandidate {
  return {
    id: v.id as VenueStagingId, product_key: v.product_key, name: v.name, address: v.address, city: v.city,
    lat: v.lat, lng: v.lng, google_types: [], source_category_hint: null, proposal_status: 'approved',
  };
}

const ref = (v: PreviewVenue) => ({ id: v.id, name: v.name, status: v.proposal_status, needs_approval: !APPROVED.has(v.proposal_status) });
const cand = (v: PreviewVenue, why: string): PreviewCandidate => ({ venue_id: v.id, venue_name: v.name, venue_status: v.proposal_status, why });

function distanceM(a: { lat: number | null; lng: number | null }, b: { lat: number | null; lng: number | null }): number | null {
  if (a.lat === null || a.lng === null || b.lat === null || b.lng === null) return null;
  return haversineDistance({ lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng }).meters;
}

/** Venues elegíveis: mesmo produto e dentro do raio do produto (com coordenadas). */
function eligibleVenues(venues: readonly PreviewVenue[], cfg: PreviewConfig): { ok: PreviewVenue[]; excluded: VenuePreviewReport['excluded_venues'] } {
  const ok: PreviewVenue[] = [];
  const excluded: VenuePreviewReport['excluded_venues'] = [];
  for (const v of venues) {
    if (v.product_key !== cfg.product_key) { excluded.push({ id: v.id, name: v.name, why: `outro produto (${v.product_key})` }); continue; }
    if (v.proposal_status === 'rejected') { excluded.push({ id: v.id, name: v.name, why: 'venue rejeitado por revisão humana' }); continue; }
    const d = distanceM(v, cfg.centre);
    if (d === null) { excluded.push({ id: v.id, name: v.name, why: 'sem coordenadas (não verificável na região)' }); continue; }
    if (d > cfg.radius_km * 1000) { excluded.push({ id: v.id, name: v.name, why: `fora da região (${(d / 1000).toFixed(1)} km do centro)` }); continue; }
    ok.push(v);
  }
  return { ok, excluded };
}

function decide(a: PreviewActivity, venues: readonly PreviewVenue[], cfg: PreviewConfig, humanDecided: ReadonlySet<string>): Omit<ActivityProposal, 'activity_id' | 'title' | 'source_key' | 'mention'> {
  const none = { venue: null, candidates: [] as PreviewCandidate[] };
  if (humanDecided.has(a.id)) return { ...none, outcome: 'kept', rule: 'human_decision', reason: 'Já existe uma decisão humana de venue: preservada.' };
  if (a.venue_resolution_status === 'matched') return { ...none, outcome: 'kept', rule: 'already_matched', reason: 'Venue já resolvido: preservado.' };

  const mention = a.venue_mention?.trim() || null;
  if (!mention || cfg.unspecified.some(u => venueKey(u) === venueKey(mention))) {
    return { ...none, outcome: 'not_found', rule: 'no_mention', reason: mention ? `A fonte não indica um local ("${mention}").` : 'A fonte não indica local.' };
  }
  const mk = venueKey(mention);
  if (cfg.localities.some(l => venueKey(l) === mk)) {
    return { ...none, outcome: 'not_found', rule: 'locality_only', reason: `"${mention}" é uma localidade, não um local; não se associa a um venue dessa zona.` };
  }

  // 3. Identificador estável da fonte.
  if (a.venue_source_item_id) {
    const hit = venues.filter(v => v.source_key === a.source_key && v.source_item_id === a.venue_source_item_id);
    if (hit.length === 1) return { outcome: 'safe', rule: 'stable_id', reason: `Identificador estável da fonte (${a.source_key} ${a.venue_source_item_id}).`, venue: ref(hit[0]!), candidates: [] };
  }

  // 4. Mesma fonte e o mesmo nome que o registo de venue dessa fonte (é a resolução que o colector fez).
  const sameSource = venues.filter(v => v.source_key === a.source_key && venueKey(v.name) === mk);
  if (sameSource.length === 1) {
    const v = sameSource[0]!;
    return { outcome: 'safe', rule: 'same_source_record', reason: `Mesmo nome do registo de venue da mesma fonte (${v.source_key} ${v.source_item_id}).`, venue: ref(v), candidates: [] };
  }
  if (sameSource.length > 1) {
    return { outcome: 'review', rule: 'ambiguous', reason: `${sameSource.length} venues da mesma fonte com este nome.`, venue: null, candidates: sameSource.map(v => cand(v, 'mesmo nome, mesma fonte')) };
  }

  // 5. Alias confirmado.
  const alias = cfg.aliases.find(x => venueKey(x.mention) === mk);
  if (alias) {
    const hit = venues.filter(v => v.source_key === alias.venue_source_key && v.source_item_id === alias.venue_source_item_id);
    if (hit.length === 1) return { outcome: 'safe', rule: 'alias', reason: `Alias confirmado: ${alias.note}`, venue: ref(hit[0]!), candidates: [] };
  }

  // 6. Outras fontes: nome + corroboração.
  const pc = a.postcode ? extractPostcode(a.postcode) : null;
  const safe: PreviewVenue[] = [];
  const review: PreviewCandidate[] = [];
  const mt = tokens(mention);
  for (const v of venues) {
    const vpc = extractPostcode(v.address);
    const samePc = !!pc && pc === vpc;
    const exact = venueKey(v.name) === mk;
    const vt = tokens(v.name);
    // Nome abreviado nos dois sentidos ("ETNA" ↔ "ETNA Community Centre"): nunca seguro sem alias.
    const subset = (x: string[], y: string[]) => x.length > 0 && y.length > x.length && x.every(t => y.includes(t));
    const abbreviated = !exact && (subset(mt, vt) || subset(vt, mt));
    const s = nameScore(mention, v);
    if (exact && samePc) { safe.push(v); continue; }
    if (exact) { review.push(cand(v, pc ? `nome igual mas código postal diferente (${pc} ≠ ${vpc ?? '—'})` : 'nome igual, sem código postal da fonte para confirmar')); continue; }
    if (abbreviated) { review.push(cand(v, `nome abreviado ("${mention}" / "${v.name}")${samePc ? ', mesmo código postal' : ''}`)); continue; }
    if (s.value >= 0.6) { review.push(cand(v, `nome semelhante (${s.how}, ${s.value.toFixed(2)})${samePc ? ', mesmo código postal' : ''}`)); continue; }
    if (samePc) review.push(cand(v, `mesmo código postal (${pc}), nome diferente`));
  }
  if (safe.length === 1) {
    const v = safe[0]!;
    return { outcome: 'safe', rule: 'name_and_postcode', reason: `Nome igual e mesmo código postal (${pc}).`, venue: ref(v), candidates: [] };
  }
  if (safe.length > 1) return { outcome: 'review', rule: 'ambiguous', reason: `${safe.length} venues com o mesmo nome e código postal.`, venue: null, candidates: safe.map(v => cand(v, 'nome e código postal iguais')) };
  if (review.length) return { outcome: 'review', rule: 'needs_review', reason: 'Há candidatos, mas nenhum com prova suficiente para associar sem revisão.', venue: null, candidates: review };
  return { ...none, outcome: 'not_found', rule: 'no_candidate', reason: `Nenhum venue existente corresponde a "${mention}" (venue novo a propor ou local por confirmar).` };
}

/** Pares de venues que parecem o mesmo local (nome semelhante e perto) ou partilham o local. */
export function duplicateVenues(venues: readonly PreviewVenue[]): DuplicateVenuePair[] {
  const out: DuplicateVenuePair[] = [];
  for (let i = 0; i < venues.length; i++) {
    for (let j = i + 1; j < venues.length; j++) {
      const a = venues[i]!, b = venues[j]!;
      const d = distanceM(a, b);
      const pa = extractPostcode(a.address), pb = extractPostcode(b.address);
      const samePc = !!pa && pa === pb;
      const near = d !== null && d <= DUPLICATE_DISTANCE_M;
      const s = nameScore(a.name, b).value;
      const sameName = venueKey(a.name) === venueKey(b.name);
      const sa = { id: a.id, name: a.name, status: a.proposal_status }, sb = { id: b.id, name: b.name, status: b.proposal_status };
      if ((sameName || s >= 0.8) && (samePc || near || d === null)) {
        out.push({ a: sa, b: sb, kind: 'possible_duplicate', why: `nome ${sameName ? 'igual' : `semelhante (${s.toFixed(2)})`}${samePc ? `, mesmo código postal ${pa}` : ''}${near ? `, a ${Math.round(d!)} m` : ''}` });
      } else if (samePc && near) {
        out.push({ a: sa, b: sb, kind: 'shared_location', why: `mesmo código postal ${pa} e a ${Math.round(d!)} m, nomes diferentes (edifício partilhado ou duplicado a confirmar)` });
      }
    }
  }
  return out;
}

export function previewVenueAssociations(input: {
  activities: readonly PreviewActivity[];
  venues: readonly PreviewVenue[];
  /** Actividades com decisão humana de venue registada (venue_resolution_decisions). */
  humanDecisions: ReadonlySet<string>;
  config: PreviewConfig;
}): VenuePreviewReport {
  const { config: cfg } = input;
  const { ok: venues, excluded } = eligibleVenues(input.venues, cfg);
  const proposals: ActivityProposal[] = input.activities
    .filter(a => a.product_key === cfg.product_key && a.proposal_status === 'pending_review')
    .map(a => ({ activity_id: a.id, title: a.title, source_key: a.source_key, mention: a.venue_mention, ...decide(a, venues, cfg, input.humanDecisions) }));

  const summary = { total: proposals.length, safe: 0, review: 0, not_found: 0, kept: 0, safe_needing_venue_approval: 0 };
  const by_rule: Record<string, number> = {};
  const unlock = new Map<string, { venue_id: string; venue_name: string; status: string; activities: number }>();
  for (const p of proposals) {
    summary[p.outcome]++;
    by_rule[p.rule] = (by_rule[p.rule] ?? 0) + 1;
    if (p.outcome === 'safe' && p.venue?.needs_approval) {
      summary.safe_needing_venue_approval++;
      const u = unlock.get(p.venue.id) ?? { venue_id: p.venue.id, venue_name: p.venue.name, status: p.venue.status, activities: 0 };
      u.activities++;
      unlock.set(p.venue.id, u);
    }
  }
  return {
    product_key: cfg.product_key, summary, by_rule,
    venues_unlocking: [...unlock.values()].sort((x, y) => y.activities - x.activities || x.venue_name.localeCompare(y.venue_name)),
    excluded_venues: excluded,
    duplicates: duplicateVenues(venues),
    proposals,
  };
}
