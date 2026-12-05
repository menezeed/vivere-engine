/**
 * Duplicados contra o CATÁLOGO PUBLICADO (04/12/2026).
 *
 * Causa das 6 séries FiSH duplicadas: a deduplicação entre fontes
 * (crossSourceDuplicates) só comparava a FiSH com o dataset da u3a. O
 * catálogo de produção tem registos antigos (source_key 'legacy',
 * introduzidos à mão a partir do site da FiSH, sem engine_activity_id) que
 * o Engine nunca via. Além disso, os títulos diferem ligeiramente
 * ("FiSH Bridge" / "Bridge", "Tuesday Talk" / "Tuesday Talks"), abaixo do
 * limiar de semelhança.
 *
 * Esta função compara candidatos com um instantâneo SÓ DE LEITURA do
 * catálogo publicado: título canónico (sem a marca da fonte, singular) e
 * horário (dia da semana, hora, código postal). Não junta nem apaga nada:
 * devolve evidência para a revisão humana e para o plano de inserção.
 */
import type { RawActivityItem } from '../../types/RawActivityItem';
import { normalizeVenueName } from '../../publishing/services/duplicateDetection';
import { tokens } from './proposal';

export interface ScheduledCandidate {
  source_key: string;
  source_item_id: string;
  title: string;
  weekdays: number[] | null; // 0 = domingo … 6 = sábado (convenção da app)
  time: string | null;       // HH:MM
  postcode: string | null;
  url: string | null;
}

export interface PublishedActivityRef {
  ref: string;               // id em public.activities, ou "inventario:<linha>"
  title: string;
  source_key: string | null; // 'legacy' = introduzido à mão
  engine_activity_id: string | null;
  weekdays: number[] | null;
  time: string | null;
  postcode: string | null;
  venue: string | null;
  url: string | null;
}

export type CatalogDuplicateLevel = 'confirmado' | 'provavel' | 'so_titulo';

export interface CatalogDuplicate {
  candidate: ScheduledCandidate;
  published: PublishedActivityRef;
  level: CatalogDuplicateLevel;
  title_similarity: number;
  evidence: string[];
  conflicts: string[];
}

/** Marcas de fonte que aparecem nos títulos e não distinguem a actividade. */
const SOURCE_BRAND_TOKENS: Record<string, readonly string[]> = {
  fish_neighbourhood_care: ['fish'],
  u3a_richmond: ['u3a'],
};

const UK_POSTCODE = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/i;

export function extractPostcode(text: string | null | undefined): string | null {
  const m = text ? UK_POSTCODE.exec(text) : null;
  return m ? `${m[1]!.toUpperCase()} ${m[2]!.toUpperCase()}` : null;
}

function singular(t: string): string {
  return t.length > 4 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t;
}

/** Tokens do título sem marcas de fonte e no singular. */
export function canonicalTitleTokens(title: string, brandTokens: readonly string[] = []): Set<string> {
  const brands = new Set([...Object.values(SOURCE_BRAND_TOKENS).flat(), ...brandTokens]);
  return new Set([...tokens(title)].map(singular).filter((t) => !brands.has(t)));
}

export function canonicalTitleSimilarity(a: string, b: string): number {
  const ta = canonicalTitleTokens(a), tb = canonicalTitleTokens(b);
  if (ta.size === 0 || tb.size === 0) {
    return normalizeVenueName(a) === normalizeVenueName(b) ? 1 : 0;
  }
  const inter = [...ta].filter((t) => tb.has(t)).length;
  return inter / new Set([...ta, ...tb]).size;
}

function hhmm(t: string | null | undefined): string | null {
  const m = t ? /^(\d{1,2}):(\d{2})/.exec(t.trim()) : null;
  return m ? `${m[1]!.padStart(2, '0')}:${m[2]}` : null;
}

/**
 * Compara candidatos com o catálogo publicado.
 * - confirmado: título equivalente + mesmo dia da semana + (mesma hora, mesmo código postal ou URL da mesma série);
 * - provavel: título equivalente + mesmo dia, hora e local diferentes ou desconhecidos (conflito anotado);
 * - so_titulo: título equivalente mas o horário de um dos lados é desconhecido.
 * Título equivalente com dias da semana conhecidos e disjuntos NÃO é duplicado.
 */
export function publishedCatalogDuplicates(
  candidates: readonly ScheduledCandidate[],
  published: readonly PublishedActivityRef[],
  threshold = 0.75,
): CatalogDuplicate[] {
  const out: CatalogDuplicate[] = [];
  for (const c of candidates) {
    for (const p of published) {
      if (p.engine_activity_id !== null && p.source_key === c.source_key) continue; // é a própria publicação do Engine
      const sim = canonicalTitleSimilarity(c.title, p.title);
      if (sim < threshold) continue;
      const evidence = [sim === 1 ? 'título equivalente' : `título semelhante (${Math.round(sim * 100)}%)`];
      const conflicts: string[] = [];
      const daysKnown = (c.weekdays?.length ?? 0) > 0 && (p.weekdays?.length ?? 0) > 0;
      const sameDay = daysKnown && c.weekdays!.some((d) => p.weekdays!.includes(d));
      if (daysKnown && !sameDay) continue;
      const ct = hhmm(c.time), pt = hhmm(p.time);
      const sameTime = ct !== null && ct === pt;
      const samePostcode = c.postcode !== null && c.postcode === p.postcode;
      if (sameDay) evidence.push('mesmo dia da semana');
      if (sameTime) evidence.push(`mesma hora (${ct})`);
      else if (ct && pt) conflicts.push(`hora: fonte ${ct}, catálogo ${pt}`);
      if (samePostcode) evidence.push(`mesmo código postal (${c.postcode})`);
      else if (c.postcode && p.postcode) conflicts.push(`código postal: fonte ${c.postcode}, catálogo ${p.postcode}`);
      // Identidade de fonte: o mesmo URL (normalizado) ou o URL da mesma série.
      const exactUrl = c.url !== null && p.url !== null && normalizedUrl(c.url) !== null && normalizedUrl(c.url) === normalizedUrl(p.url);
      const sameUrl = exactUrl || (c.url !== null && p.url !== null && sameSeriesUrl(c.url, p.url));
      if (exactUrl) evidence.push('mesmo URL na fonte');
      else if (sameUrl) evidence.push('URL da mesma série na fonte');
      const level: CatalogDuplicateLevel = !daysKnown ? 'so_titulo' : (sameTime || samePostcode || sameUrl) ? 'confirmado' : 'provavel';
      out.push({ candidate: c, published: p, level, title_similarity: Math.round(sim * 100) / 100, evidence, conflicts });
    }
  }
  return out;
}

/** URL comparável: host em minúsculas, sem www., sem barra final nem fragmento. */
function normalizedUrl(u: string): string | null {
  try {
    const x = new URL(u.trim());
    return `${x.host.toLowerCase().replace(/^www\./, '')}${x.pathname.replace(/\/+$/, '')}${x.search}`;
  } catch { return null; }
}

/** URLs da FiSH por ocorrência: /event/<slug>-2-2-2/<data>/ — compara o slug base. */
function sameSeriesUrl(a: string, b: string): boolean {
  const slug = (u: string) => {
    try {
      const parts = new URL(u).pathname.split('/').filter(Boolean);
      const s = parts[0] === 'event' || parts[0] === 'series' ? parts[1] : undefined;
      return s ? `${new URL(u).host}|${s.replace(/(-\d+)+$/, '')}` : null;
    } catch { return null; }
  };
  const sa = slug(a), sb = slug(b);
  return sa !== null && sa === sb;
}

// ── Construção dos candidatos ───────────────────────────────────────────────

export function candidateFromRawItem(
  item: RawActivityItem,
  recurrence?: { recurrence_type: string | null; recurrence_days: readonly number[] | null; recurrence_time: string | null } | null,
): ScheduledCandidate {
  let weekdays: number[] | null = null;
  if (recurrence?.recurrence_days?.length && (recurrence.recurrence_type === 'weekly' || recurrence.recurrence_type === 'biweekly')) {
    weekdays = [...recurrence.recurrence_days];
  } else if (item.occurrences.length > 0) {
    weekdays = [...new Set(item.occurrences.map((o) => new Date(`${o.date}T12:00:00Z`).getUTCDay()))];
  } else {
    // FiSH: a chave da série traz o dia (series:<slug>:<mon|tue…>:<hhmm>)
    const m = /:(sun|mon|tue|wed|thu|fri|sat)(?:-\d)?:/.exec(item.source_item_id);
    if (m) weekdays = [['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(m[1]!)];
  }
  const postcode = (item.raw_payload?.['postcode'] as string | null | undefined) ?? extractPostcode(item.venue_mention?.raw_text);
  return {
    source_key: item.source_key, source_item_id: item.source_item_id, title: item.title, weekdays,
    time: hhmm(recurrence?.recurrence_time) ?? hhmm(item.occurrences[0]?.time) ?? null,
    postcode: postcode ? extractPostcode(postcode) ?? postcode : null, url: item.external_url,
  };
}

// ── Instantâneo do catálogo publicado (ficheiro local, só leitura) ──────────

function parseCsv(text: string): Array<Record<string, string>> {
  text = text.replace(/^﻿/, '');
  const rows: string[][] = []; let row: string[] = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); f = ''; if (row.some((x) => x !== '')) rows.push(row); row = []; }
    else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  const h = rows.shift() ?? [];
  return rows.map((r) => Object.fromEntries(h.map((k, i) => [k, r[i] ?? ''])));
}

const days = (v: unknown): number[] | null => {
  const arr = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,{}\s]+/) : [];
  const n = arr.map((x) => Number(x)).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6);
  return n.length > 0 ? n : null;
};

/**
 * Lê um instantâneo do catálogo publicado:
 * - CSV do inventário (colunas mercado,titulo,local,endereco,url_registrada,…,dias,hora);
 * - JSON: array de CatalogActivity (Review API /catalog, só leitura) ou { items: [...] }.
 */
export function parsePublishedSnapshot(text: string, fileName = ''): PublishedActivityRef[] {
  const trimmed = text.replace(/^﻿/, '').trimStart();
  if (fileName.toLowerCase().endsWith('.json') || trimmed.startsWith('[') || trimmed.startsWith('{')) {
    const j = JSON.parse(trimmed) as unknown;
    const arr = (Array.isArray(j) ? j : (j as { items?: unknown[] }).items ?? []) as Array<Record<string, unknown>>;
    return arr.map((a) => ({
      ref: String(a['id']), title: String(a['title'] ?? ''),
      source_key: (a['source_key'] as string | null) ?? null, engine_activity_id: (a['engine_activity_id'] as string | null) ?? null,
      weekdays: days(a['recurrence_days']), time: hhmm(a['recurrence_time'] as string | null),
      postcode: extractPostcode((a['venue'] as { address?: string } | null)?.address ?? null),
      venue: (a['venue'] as { name?: string } | null)?.name ?? null, url: (a['url'] as string | null) ?? null,
    }));
  }
  return parseCsv(text).map((r, i) => ({
    ref: `inventario:${i + 2}`, title: r['titulo'] ?? '', source_key: r['source_key'] || null, engine_activity_id: null,
    weekdays: days(r['dias']), time: hhmm(r['hora']), postcode: extractPostcode(r['endereco']),
    venue: r['local'] || null, url: r['url_registrada'] || null,
  }));
}

// ── Plano de inserção (FiSH, curadoria) ─────────────────────────────────────

export interface CatalogGateResult<T> {
  /** false = sem instantâneo do catálogo (--catalog): nada foi verificado. */
  checked: boolean;
  insert: T[];
  held: Array<{ source_item_id: string; title: string; level: CatalogDuplicateLevel; published_ref: string; published_title: string; reason: string }>;
  duplicates: CatalogDuplicate[];
}

/**
 * Tira do plano de inserção os itens que duplicam o catálogo publicado
 * (níveis confirmado e provavel). so_titulo fica só no relatório. Com
 * includeDuplicates (decisão humana explícita) nada é retido. Nunca
 * altera nem apaga o registo publicado.
 */
export function gateCatalogDuplicates<T extends RawActivityItem>(
  items: readonly T[],
  published: readonly PublishedActivityRef[] | null,
  opts: { includeDuplicates?: boolean } = {},
): CatalogGateResult<T> {
  if (published === null) return { checked: false, insert: [...items], held: [], duplicates: [] };
  const duplicates = publishedCatalogDuplicates(items.map((i) => candidateFromRawItem(i)), published);
  const blocking = new Map<string, CatalogDuplicate>();
  for (const d of duplicates) {
    if (d.level === 'so_titulo' || blocking.has(d.candidate.source_item_id)) continue;
    blocking.set(d.candidate.source_item_id, d);
  }
  if (opts.includeDuplicates) return { checked: true, insert: [...items], held: [], duplicates };
  return {
    checked: true,
    insert: items.filter((i) => !blocking.has(i.source_item_id)),
    held: [...blocking.values()].map((d) => ({
      source_item_id: d.candidate.source_item_id, title: d.candidate.title, level: d.level,
      published_ref: d.published.ref, published_title: d.published.title,
      reason: `duplica o catálogo publicado (${d.level}): ${d.evidence.join('; ')}${d.conflicts.length ? ` — conflitos: ${d.conflicts.join('; ')}` : ''}`,
    })),
    duplicates,
  };
}

/** Linha de relatório (sem dados pessoais). */
export function catalogDuplicateReport(d: CatalogDuplicate) {
  return {
    nivel: d.level, novo: `${d.candidate.source_key}: ${d.candidate.title}`, novo_id: d.candidate.source_item_id,
    publicado: `${d.published.source_key ?? 'sem source_key'}: ${d.published.title}`, publicado_ref: d.published.ref,
    evidencia: d.evidence, conflitos: d.conflicts,
  };
}
