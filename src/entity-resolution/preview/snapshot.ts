/**
 * Instantâneo SÓ LEITURA (SELECT) do staging para a associação de venues:
 * actividades do produto, venues do produto e actividades com decisão humana
 * de venue. Usado pelo CLI de pré-visualização e pela triagem do Admin.
 * Leitura incompleta (contagem ≠ linhas) → erro, nunca um resultado parcial.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { PreviewActivity, PreviewVenue } from './venueAssociationPreview.js';

export interface VenueSnapshot {
  activities: PreviewActivity[];
  venues: PreviewVenue[];
  human_decisions: string[];
}

const one = <T>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null));
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

/** Lê o instantâneo do staging com SELECTs apenas (verificado nos testes). */
export async function readSnapshot(db: SupabaseClient, productKey: string): Promise<VenueSnapshot> {
  const [acts, vens, decs] = await Promise.all([
    db.schema('staging').from('activities_staging').select(
      'id, product_key, proposal_status, venue_resolution_status, raw_activity_items!inner ( title, source_key, venue_mention_raw_text, postcode:raw_payload->>postcode, venue_source_item_id:raw_payload->>venue_source_item_id )',
      { count: 'exact' },
    ).eq('product_key', productKey).order('id').range(0, 4999),
    db.schema('staging').from('venues_staging').select(
      'id, product_key, name, city, proposal_status, raw_venue_items!inner ( address, lat, lng, source_key, source_item_id )',
      { count: 'exact' },
    ).eq('product_key', productKey).order('id').range(0, 4999),
    db.schema('staging').from('venue_resolution_decisions').select('activity_staging_id').eq('product_key', productKey).range(0, 9999),
  ]);
  for (const [name, r] of [['activities', acts], ['venues', vens], ['decisões', decs]] as const) {
    if (r.error) throw new Error(`leitura de ${name}: ${r.error.message}`);
  }
  for (const [name, r] of [['activities', acts], ['venues', vens]] as const) {
    if (typeof r.count !== 'number' || r.count !== (r.data ?? []).length) throw new Error(`leitura incompleta de ${name} (${(r.data ?? []).length} de ${r.count ?? '?'})`);
  }
  const activities = (acts.data ?? []).map((row) => {
    const r = row as Record<string, unknown>;
    const raw = one(r['raw_activity_items'] as Record<string, unknown> | Record<string, unknown>[]) ?? {};
    return {
      id: r['id'] as string, product_key: r['product_key'] as string, proposal_status: r['proposal_status'] as string,
      venue_resolution_status: r['venue_resolution_status'] as string, title: (raw['title'] as string) ?? '',
      source_key: raw['source_key'] as string, venue_mention: str(raw['venue_mention_raw_text']),
      postcode: str(raw['postcode']), venue_source_item_id: str(raw['venue_source_item_id']),
    };
  });
  const venues = (vens.data ?? []).map((row) => {
    const r = row as Record<string, unknown>;
    const raw = one(r['raw_venue_items'] as Record<string, unknown> | Record<string, unknown>[]) ?? {};
    return {
      id: r['id'] as string, product_key: r['product_key'] as string, name: (r['name'] as string) ?? '', city: str(r['city']),
      proposal_status: r['proposal_status'] as string, address: str(raw['address']),
      lat: typeof raw['lat'] === 'number' ? raw['lat'] : null, lng: typeof raw['lng'] === 'number' ? raw['lng'] : null,
      source_key: raw['source_key'] as string, source_item_id: raw['source_item_id'] as string,
    };
  });
  const human_decisions = [...new Set((decs.data ?? []).map((d) => (d as Record<string, unknown>)['activity_staging_id'] as string))];
  return { activities, venues, human_decisions };
}
