/**
 * Pré-visualização da associação de venues: regras puras, sem BD nem rede.
 * Fixtures modelados nos casos reais de Richmond (staging, leitura a 08/12/2026).
 */
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { loadPreviewConfig } from '../config';
import {
  previewVenueAssociations, duplicateVenues, extractPostcode, venueKey,
  type PreviewActivity, type PreviewVenue, type PreviewConfig,
} from '../venueAssociationPreview';

const P = 'vivere-60-plus-uk-test';
const cfg: PreviewConfig = loadPreviewConfig(fileURLToPath(new URL('../config/vivere-60-plus-uk-test.json', import.meta.url)));

const venue = (id: string, name: string, over: Partial<PreviewVenue> = {}): PreviewVenue => ({
  id, product_key: P, name, city: 'Richmond upon Thames, London', proposal_status: 'pending_review',
  address: null, lat: 51.45, lng: -0.32, source_key: 'u3a_richmond', source_item_id: `venue:${id}`, ...over,
});
const act = (id: string, mention: string | null, over: Partial<PreviewActivity> = {}): PreviewActivity => ({
  id, product_key: P, title: `Actividade ${id}`, source_key: 'u3a_richmond', proposal_status: 'pending_review',
  venue_resolution_status: 'unresolved', venue_mention: mention, postcode: null, venue_source_item_id: null, ...over,
});

const VENUES: PreviewVenue[] = [
  venue('etna', 'ETNA', { proposal_status: 'approved', source_item_id: 'venue:508', address: '13 Rosslyn Road TWICKENHAM TW1 2AR', lat: 51.454999, lng: -0.315091 }),
  venue('park', 'Park Hotel Teddington', { address: '19 Park Road Teddington TW11 0AB', lat: 51.424756, lng: -0.334501 }),
  venue('stmary', "St Mary's Church", { address: 'Church Street Twickenham TW1 3NJ', lat: 51.446906, lng: -0.327061 }),
  venue('club', 'The Twickenham Club', { address: '7 Church Street Twickenham TW1 3NJ', lat: 51.446906, lng: -0.327061 }),
  venue('crossway', 'Crossway Centre, St Stephen’s Church', { address: '306, Richmond Road Twickenham TW1 2PD' }),
  venue('greenwood', 'Greenwood Community Centre', { proposal_status: 'promoted', source_key: 'greenwood_hhhvc', source_item_id: 'venue:greenwood-community-centre', address: '1a School Road, Hampton Hill, TW12 1QL', lat: 51.425848, lng: -0.360267 }),
];

const run = (activities: PreviewActivity[], venues = VENUES, decided: string[] = []) =>
  previewVenueAssociations({ activities, venues, humanDecisions: new Set(decided), config: cfg });
const one = (a: PreviewActivity, venues = VENUES, decided: string[] = []) => run([a], venues, decided).proposals[0]!;

describe('previewVenueAssociations — regras', () => {
  it('mesma fonte + nome igual ao registo de venue da fonte → seguro (ETNA, já aprovado)', () => {
    const p = one(act('a1', 'ETNA'));
    expect(p).toMatchObject({ outcome: 'safe', rule: 'same_source_record', venue: { id: 'etna', needs_approval: false } });
  });

  it('venue pendente: associação segura mas marcada "venue por aprovar"; nunca o aprova', () => {
    const p = one(act('a2', 'Park Hotel Teddington'));
    expect(p).toMatchObject({ outcome: 'safe', venue: { id: 'park', status: 'pending_review', needs_approval: true } });
  });

  it('apóstrofos tipográficos e maiúsculas não impedem o nome igual', () => {
    expect(one(act('a3', 'crossway centre, st stephen\'s church')).venue?.id).toBe('crossway');
  });

  it('localidade nunca vira venue ("Teddington" ≠ "Park Hotel Teddington")', () => {
    for (const m of ['Teddington', 'Twickenham', 'Richmond', 'East Sheen']) {
      expect(one(act('l', m))).toMatchObject({ outcome: 'not_found', rule: 'locality_only', venue: null, candidates: [] });
    }
  });

  it('sem menção ou "Various locations" → não encontrado', () => {
    expect(one(act('n1', null)).rule).toBe('no_mention');
    expect(one(act('n2', 'Various locations')).rule).toBe('no_mention');
  });

  it('identificador estável no payload → seguro, mesmo com nome diferente', () => {
    const p = one(act('s1', 'Rosslyn Road hall', { venue_source_item_id: 'venue:508' }));
    expect(p).toMatchObject({ outcome: 'safe', rule: 'stable_id', venue: { id: 'etna' } });
  });

  it('identificador estável de OUTRA fonte não conta', () => {
    const p = one(act('s2', 'Hall', { source_key: 'fish_neighbourhood_care', venue_source_item_id: 'venue:508' }));
    expect(p.outcome).not.toBe('safe');
  });

  it('alias confirmado (config) → seguro: "ETNA Community Centre" → ETNA', () => {
    const p = one(act('al', 'ETNA Community Centre'));
    expect(p).toMatchObject({ outcome: 'safe', rule: 'alias', venue: { id: 'etna' } });
  });

  it('nome abreviado sem alias → rever, com o candidato e o porquê', () => {
    const p = one(act('ab', 'Crossway Centre'));
    expect(p.outcome).toBe('review');
    expect(p.candidates.map(c => c.venue_id)).toContain('crossway');
    expect(p.candidates.find(c => c.venue_id === 'crossway')!.why).toMatch(/abreviado/);
  });

  it('outra fonte: nome igual + mesmo código postal → seguro; sem código postal → rever; código postal diferente → rever', () => {
    const fish = (pc: string | null) => act('f', 'Greenwood Community Centre', { source_key: 'curadoria_x', postcode: pc });
    expect(one(fish('TW12 1QL'))).toMatchObject({ outcome: 'safe', rule: 'name_and_postcode', venue: { id: 'greenwood' } });
    expect(one(fish('tw121ql')).outcome).toBe('safe'); // normalização do código postal
    expect(one(fish(null))).toMatchObject({ outcome: 'review', candidates: [{ venue_id: 'greenwood', why: expect.stringMatching(/sem código postal/) }] });
    expect(one(fish('SW13 9HE'))).toMatchObject({ outcome: 'review', candidates: [{ venue_id: 'greenwood', why: expect.stringMatching(/código postal diferente/) }] });
  });

  it('só o mesmo código postal com nome diferente → rever (nunca seguro)', () => {
    const p = one(act('pc', 'Hall by the church', { source_key: 'curadoria_x', postcode: 'TW1 3NJ' }));
    expect(p.outcome).toBe('review');
    expect(p.candidates.map(c => c.venue_id).sort()).toEqual(['club', 'stmary']);
  });

  it('dois registos da mesma fonte com o mesmo nome → ambíguo (rever)', () => {
    const dup = [...VENUES, venue('etna2', 'ETNA', { source_item_id: 'venue:999' })];
    expect(one(act('am', 'ETNA'), dup)).toMatchObject({ outcome: 'review', rule: 'ambiguous' });
  });

  it('nada parecido → não encontrado (venue novo a propor)', () => {
    expect(one(act('nf', 'Orleans Park School'))).toMatchObject({ outcome: 'not_found', rule: 'no_candidate' });
  });

  it('preserva decisões humanas e venues já resolvidos', () => {
    expect(one(act('h', 'ETNA'), VENUES, ['h'])).toMatchObject({ outcome: 'kept', rule: 'human_decision' });
    expect(one(act('m', 'ETNA', { venue_resolution_status: 'matched' }))).toMatchObject({ outcome: 'kept', rule: 'already_matched' });
  });

  it('protecção entre produtos e regiões: venue de outro produto, fora do raio, sem coordenadas ou rejeitado nunca é candidato', () => {
    const others = [
      venue('x1', 'ETNA', { product_key: 'vivere-60-mais', source_item_id: 'venue:1' }),
      venue('x2', 'Park Hotel Teddington', { lat: -22.88, lng: -42.02, source_item_id: 'venue:2' }),
      venue('x3', 'Bill\'s Cafe', { lat: null, lng: null }),
      venue('x4', 'The Old Ship', { proposal_status: 'rejected' }),
    ];
    const r = run([act('p1', 'ETNA'), act('p2', 'Park Hotel Teddington'), act('p3', "Bill's Cafe"), act('p4', 'The Old Ship')], others);
    expect(r.proposals.every(p => p.outcome === 'not_found')).toBe(true);
    expect(r.excluded_venues.map(e => e.id).sort()).toEqual(['x1', 'x2', 'x3', 'x4']);
    expect(r.excluded_venues.find(e => e.id === 'x2')!.why).toMatch(/fora da região/);
  });

  it('só actividades pendentes do produto entram; resumo, regras e venues que desbloqueiam', () => {
    const r = run([
      act('a', 'ETNA'), act('b', 'Park Hotel Teddington'), act('c', 'Park Hotel Teddington'), act('d', 'Teddington'),
      act('e', 'ETNA', { proposal_status: 'approved' }), act('f', 'ETNA', { product_key: 'outro' }),
    ]);
    expect(r.summary).toEqual({ total: 4, safe: 3, review: 0, not_found: 1, kept: 0, safe_needing_venue_approval: 2 });
    expect(r.by_rule).toEqual({ same_source_record: 3, locality_only: 1 });
    expect(r.venues_unlocking).toEqual([{ venue_id: 'park', venue_name: 'Park Hotel Teddington', status: 'pending_review', activities: 2 }]);
  });
});

describe('duplicateVenues', () => {
  it('mesmo código postal e coordenadas com nomes diferentes → local partilhado, não duplicado', () => {
    const d = duplicateVenues(VENUES);
    expect(d).toEqual([expect.objectContaining({ kind: 'shared_location', a: expect.objectContaining({ id: 'stmary' }), b: expect.objectContaining({ id: 'club' }) })]);
  });
  it('nome igual e perto → possível duplicado', () => {
    const d = duplicateVenues([VENUES[0]!, venue('etna-b', 'ETNA', { address: '13 Rosslyn Rd, Twickenham TW1 2AR', lat: 51.45501, lng: -0.31510 })]);
    expect(d).toEqual([expect.objectContaining({ kind: 'possible_duplicate', why: expect.stringMatching(/nome igual.*TW1 2AR/) })]);
  });
});

describe('auxiliares', () => {
  it('extractPostcode e venueKey', () => {
    expect(extractPostcode('13 Rosslyn Road TWICKENHAM TW1 2AR')).toBe('TW1 2AR');
    expect(extractPostcode('sw148lp')).toBe('SW14 8LP');
    expect(extractPostcode('sem código')).toBeNull();
    expect(venueKey('The Duke’s Head')).toBe(venueKey("the duke's head"));
  });
});
