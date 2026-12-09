/**
 * Mudanças na fonte em actividades JÁ em staging (08/12/2026). SÓ LEITURA.
 *
 * A idempotência entre execuções salta os itens existentes (a linha e a decisão
 * humana não são tocadas). Isto deixava passar mudanças na fonte (ex.: um grupo
 * u3a que muda de dia, de local ou de estado). Aqui compara-se o que está
 * guardado com o que foi recolhido agora e reporta-se o que mudou. NÃO actualiza
 * nada: actualizar conteúdo sob revisão humana é uma decisão do PO.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { RawActivityItem } from '../types/RawActivityItem';
import { assertComplete, ID_CHUNK, READ_LIMIT } from './stagingState';

/** O que se compara de cada item (guardado ou recolhido). */
export interface SourceFingerprint {
  source_item_id: string;
  title: string | null;
  venue: string | null;
  schedule_text: string | null;
  status_text: string | null;
  dates: string[];
  modified_gmt: string | null;
}

export interface SourceChange { source_item_id: string; fields: string[] }

const txt = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ') : null);
const datesOf = (occ: unknown): string[] =>
  (Array.isArray(occ) ? occ : []).map((o: Record<string, unknown>) => `${o['date'] ?? ''} ${o['time'] ?? ''}`.trim()).filter(Boolean).sort();

export function fingerprintOf(item: Pick<RawActivityItem, 'source_item_id' | 'title' | 'venue_mention' | 'occurrences' | 'recurrence_text_hint' | 'raw_payload'>): SourceFingerprint {
  const p = (item.raw_payload ?? {}) as Record<string, unknown>;
  return {
    source_item_id: item.source_item_id,
    title: txt(item.title),
    venue: txt(item.venue_mention?.raw_text ?? null),
    schedule_text: txt(p['when_text']) ?? txt(item.recurrence_text_hint),
    status_text: txt(p['status_text']),
    dates: datesOf(item.occurrences),
    modified_gmt: txt(p['modified_gmt']),
  };
}

const LABEL: Record<Exclude<keyof SourceFingerprint, 'source_item_id'>, string> = {
  title: 'título', venue: 'local', schedule_text: 'horário (texto)', status_text: 'estado na fonte', dates: 'datas', modified_gmt: 'data de modificação',
};

/** Campos que mudaram; data de modificação sozinha também conta (edição noutro campo não guardado). */
export function compareFingerprints(stored: SourceFingerprint, now: SourceFingerprint): string[] {
  const fields: string[] = [];
  for (const k of Object.keys(LABEL) as Array<keyof typeof LABEL>) {
    const a = stored[k], b = now[k];
    const same = Array.isArray(a) && Array.isArray(b) ? a.join('|') === b.join('|') : a === b;
    // Campo que a fonte deixou de/passou a não ter guardado (null) não é mudança de conteúdo, excepto datas.
    if (!same && (k === 'dates' || (a !== null && b !== null))) fields.push(LABEL[k]);
  }
  return fields;
}

export function sourceChanges(stored: ReadonlyMap<string, SourceFingerprint>, collected: readonly SourceFingerprint[]): SourceChange[] {
  const out: SourceChange[] = [];
  for (const now of collected) {
    const s = stored.get(now.source_item_id);
    if (!s) continue;
    const fields = compareFingerprints(s, now);
    if (fields.length) out.push({ source_item_id: now.source_item_id, fields });
  }
  return out;
}

/**
 * Impressão guardada de cada source_item_id JÁ em activities_staging do produto
 * (a linha raw ligada à linha de staging). SÓ LEITURA, completa ou erro.
 */
export async function storedFingerprints(
  db: SupabaseClient, sourceKey: string, productKey: string, sourceItemIds: readonly string[],
): Promise<Map<string, SourceFingerprint>> {
  const out = new Map<string, SourceFingerprint>();
  const unique = [...new Set(sourceItemIds)];
  for (let i = 0; i < unique.length; i += ID_CHUNK) {
    const chunk = unique.slice(i, i + ID_CHUNK);
    const raw = await db.schema('staging').from('raw_activity_items')
      .select('id, source_item_id, title, venue_mention_raw_text, occurrences, recurrence_text_hint, raw_payload', { count: 'exact' })
      .eq('source_key', sourceKey).in('source_item_id', chunk).limit(READ_LIMIT);
    if (raw.error) throw new Error(`leitura de raw_activity_items: ${raw.error.message}`);
    const rows = (raw.data ?? []) as Array<Record<string, unknown>>;
    assertComplete('raw_activity_items', raw.count, rows.length);
    if (rows.length === 0) continue;
    const staged = await db.schema('staging').from('activities_staging').select('raw_activity_item_id', { count: 'exact' })
      .eq('product_key', productKey).in('raw_activity_item_id', rows.map(r => r['id'] as string)).limit(READ_LIMIT);
    if (staged.error) throw new Error(`leitura de activities_staging: ${staged.error.message}`);
    assertComplete('activities_staging', staged.count, (staged.data ?? []).length);
    const linked = new Set(((staged.data ?? []) as Array<{ raw_activity_item_id: string }>).map(s => s.raw_activity_item_id));
    for (const r of rows) {
      if (!linked.has(r['id'] as string)) continue;
      const id = r['source_item_id'] as string;
      if (out.has(id)) continue;
      out.set(id, fingerprintOf({
        source_item_id: id, title: r['title'] as string,
        venue_mention: txt(r['venue_mention_raw_text']) ? { raw_text: r['venue_mention_raw_text'] as string, raw_address_text: null, confidence_hint: 'explicit_name' } : null,
        occurrences: (r['occurrences'] ?? []) as RawActivityItem['occurrences'],
        recurrence_text_hint: (r['recurrence_text_hint'] as string | null) ?? null,
        raw_payload: (r['raw_payload'] ?? {}) as Record<string, unknown>,
      }));
    }
  }
  return out;
}

/**
 * Pendentes que a recolha de hoje já não traz (09/12/2026). SÓ REPORTE: nada é
 * rejeitado; um humano decide.
 * - "excluded": o item continua na fonte mas o colector excluiu-o agora (ex.:
 *   inactive_group, cancelled, past_event), com o motivo do colector;
 * - "gone": nem item nem erro com esse id (removido da fonte).
 * Só se verifica com uma recolha completa: vazia, com erros sem item (página
 * que falhou) ou com mais de metade das pendentes em falta → "não verificado".
 */
export const MISSING_SUSPICIOUS_FRACTION = 0.5;

export type MissingAtSource =
  | { status: 'checked'; gone: string[]; excluded: Array<{ source_item_id: string; reason: string }> }
  | { status: 'not_checked'; reason: string };

export function missingFromSource(
  pendingIds: readonly string[],
  collected: { items: ReadonlyArray<{ source_item_id: string }>; errors: ReadonlyArray<{ message: string; source_item_id: string | null }> },
): MissingAtSource {
  if (collected.items.length === 0) return { status: 'not_checked', reason: 'recolha vazia' };
  const pageErrors = collected.errors.filter((e) => !e.source_item_id).length;
  if (pageErrors > 0) return { status: 'not_checked', reason: `recolha incompleta (${pageErrors} erro(s) sem item)` };
  const present = new Set(collected.items.map((i) => i.source_item_id));
  const skipped = new Map<string, string>();
  for (const e of collected.errors) if (e.source_item_id && !skipped.has(e.source_item_id)) skipped.set(e.source_item_id, e.message.replace(/^skip:/, ''));
  const pending = [...new Set(pendingIds)].sort();
  const gone: string[] = [];
  const excluded: Array<{ source_item_id: string; reason: string }> = [];
  for (const id of pending) {
    if (present.has(id)) continue;
    const reason = skipped.get(id);
    if (reason) excluded.push({ source_item_id: id, reason }); else gone.push(id);
  }
  if (pending.length >= 10 && gone.length > pending.length * MISSING_SUSPICIOUS_FRACTION) {
    return { status: 'not_checked', reason: `recolha suspeita: faltariam ${gone.length} de ${pending.length} pendentes` };
  }
  return { status: 'checked', gone, excluded };
}
