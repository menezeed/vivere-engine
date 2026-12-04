/**
 * Duplicados contra o catálogo publicado (04/12/2026). Os 6 casos reais da
 * FiSH (séries do ICS de 04/12 contra o inventário de produção de 03/12),
 * transcritos aqui só com título, dia, hora, código postal e URL.
 */
import { describe, it, expect } from 'vitest';
import {
  publishedCatalogDuplicates, parsePublishedSnapshot, gateCatalogDuplicates, candidateFromRawItem,
  canonicalTitleSimilarity, extractPostcode, type ScheduledCandidate, type PublishedActivityRef,
} from '../catalogDuplicates';
import { crossSourceDuplicates } from '../proposal';
import type { RawActivityItem } from '../../../types/RawActivityItem';

const FISH = 'fish_neighbourhood_care';
const cand = (id: string, title: string, day: number, time: string, postcode: string | null, url: string | null = null): ScheduledCandidate =>
  ({ source_key: FISH, source_item_id: id, title, weekdays: [day], time, postcode, url });

// Inventário de produção 03/12/2026 (colunas do CSV real; só as linhas relevantes).
const INVENTARIO_CSV = [
  '"mercado","titulo","local","endereco","url_registrada","inicio","fim","recorrencia","dias","hora"',
  '"Richmond UK","Board Games","FISH","Church Rd, London SW13 9HE, UK","https://www.fishhelp.org.uk/event/board-games-2-2-2-2-2-2-2-2-2/2026-06-08/","2026-06-19 00:00:00+00","","weekly","1","04:30"',
  '"Richmond UK","Bridge","FISH","Church Rd, London SW13 9HE, UK","","2026-06-19 00:00:00+00","","weekly","3","14:00"',
  '"Richmond UK","Coffee Corner","FISH","Church Rd, London SW13 9HE, UK","https://www.fishhelp.org.uk/series/coffee-corner/","2026-06-19 00:00:00+00","","weekly","3","10:30"',
  '"Richmond UK","Good Afternoon Choir","FISH","Church Rd, London SW13 9HE, UK","","2026-06-19 00:00:00+00","","weekly","4","15:00"',
  '"Richmond UK","StarFiSH","FISH","Church Rd, London SW13 9HE, UK","https://www.fishhelp.org.uk/event/starfish-2-2-2-2-2-2/2026-06-12/","2026-06-12 00:00:00+00","","weekly","5","10:30"',
  '"Richmond UK","Tuesday Talks","FISH","Church Rd, London SW13 9HE, UK","","2026-06-19 00:00:00+00","","weekly","2","11:00"',
  '"Richmond UK","Bridge for experienced players or beginners","Twickenham Wellbeing Centre","104 Arragon Rd, Twickenham TW1 3NH, UK","","2026-08-01 00:00:00+00","","weekly","1","10:30"',
  '"Richmond UK","Friday Bingo","Barnes Green Centre","Church Road, Barnes SW13 9HE","","2026-06-26 00:00:00+00","","biweekly","5","23:00"',
].join('\r\n');

// Séries FiSH do ICS de 04/12/2026 (ingest-fish dry-run).
const FISH_SERIES: ScheduledCandidate[] = [
  cand('series:board-games:mon:1630', 'Board Games', 1, '16:30', null, 'https://www.fishhelp.org.uk/event/board-games-2-2-2-2-2-2-2-2-2-2-2/2026-12-07/'),
  cand('series:coffee-corner:wed:1030', 'Coffee Corner', 3, '10:30', 'SW14 8LP'),
  cand('series:fish-bridge:wed:1400', 'FiSH Bridge', 3, '14:00', null),
  cand('series:good-afternoon-choir:thu:1500', 'Good Afternoon Choir', 4, '15:00', 'SW13 9HE'),
  cand('series:meetupmondays:mon:1100', 'MeetUpMondays™', 1, '11:00', 'SW14 8AH'),
  cand('series:picassos-in-the-park-art:tue:1330', 'Picassos in the Park Art', 2, '13:30', 'SW13 9HE'),
  cand('series:retro-club-east-sheen:fri:1430', 'Retro Club East Sheen', 5, '14:30', 'SW14 7AW'),
  cand('series:singing-for-the-brain:thu:1330', 'Singing for the Brain', 4, '13:30', 'SW13 9HE'),
  cand('series:starfish:fri:1030', 'StarFiSH', 5, '10:30', 'SW13 9HE', 'https://www.fishhelp.org.uk/event/starfish-2-2-2-2-2-2-2-2/2026-12-05/'),
  cand('series:tuesday-talk:tue:1100', 'Tuesday Talk', 2, '11:00', 'SW13 9HE'),
];

const SEIS = ['series:board-games:mon:1630', 'series:coffee-corner:wed:1030', 'series:fish-bridge:wed:1400',
  'series:good-afternoon-choir:thu:1500', 'series:starfish:fri:1030', 'series:tuesday-talk:tue:1100'];

describe('catálogo publicado: as 6 séries FiSH duplicadas', () => {
  const published = parsePublishedSnapshot(INVENTARIO_CSV, 'inventario.csv');

  it('ANTES: a deduplicação existente não via o catálogo e, mesmo que visse, falhava "Bridge" e "Tuesday Talks"', () => {
    const asExisting = published.map((p) => ({ title: p.title, source_key: 'legacy', source_item_id: p.ref }));
    const old = crossSourceDuplicates(FISH_SERIES.map((c) => ({ title: c.title, source_key: c.source_key, source_item_id: c.source_item_id })), asExisting);
    const found = new Set(old.map((d) => d.candidate.source_item_id));
    expect(found.has('series:fish-bridge:wed:1400')).toBe(false);
    expect(found.has('series:tuesday-talk:tue:1100')).toBe(false);
    expect(found.size).toBe(4);
  });

  it('DEPOIS: detecta exactamente as 6, todas "confirmado", e nenhuma das outras 4 séries', () => {
    const d = publishedCatalogDuplicates(FISH_SERIES, published);
    expect([...new Set(d.map((x) => x.candidate.source_item_id))].sort()).toEqual([...SEIS].sort());
    expect(d.every((x) => x.level === 'confirmado')).toBe(true);
    expect(d).toHaveLength(6);
  });

  it('regista conflitos sem os esconder: Board Games 16:30 vs 04:30 (P0-1), Coffee Corner SW14 8LP vs SW13 9HE (P1-1)', () => {
    const d = publishedCatalogDuplicates(FISH_SERIES, published);
    const bg = d.find((x) => x.candidate.source_item_id === 'series:board-games:mon:1630')!;
    expect(bg.conflicts).toEqual(['hora: fonte 16:30, catálogo 04:30']);
    expect(bg.evidence).toContain('URL da mesma série na fonte');
    const cc = d.find((x) => x.candidate.source_item_id === 'series:coffee-corner:wed:1030')!;
    expect(cc.conflicts).toEqual(['código postal: fonte SW14 8LP, catálogo SW13 9HE']);
    expect(cc.evidence).toContain('mesma hora (10:30)');
  });

  it('"Bridge" de outro local e outro dia (Twickenham, segunda) não é duplicado da FiSH Bridge (quarta)', () => {
    const d = publishedCatalogDuplicates(FISH_SERIES, published);
    expect(d.some((x) => x.published.title.startsWith('Bridge for'))).toBe(false);
  });
});

describe('regras', () => {
  const pub = (over: Partial<PublishedActivityRef>): PublishedActivityRef =>
    ({ ref: 'p1', title: 'Coffee Corner', source_key: 'legacy', engine_activity_id: null, weekdays: [3], time: '10:30', postcode: null, venue: null, url: null, ...over });

  it('mesmo título, dias diferentes → não é duplicado', () => {
    expect(publishedCatalogDuplicates([cand('a', 'Coffee Corner', 4, '10:30', null)], [pub({})])).toEqual([]);
  });

  it('mesmo título e dia, hora e local diferentes → provavel; horário desconhecido → so_titulo', () => {
    expect(publishedCatalogDuplicates([cand('a', 'Coffee Corner', 3, '15:00', null)], [pub({})])[0]!.level).toBe('provavel');
    expect(publishedCatalogDuplicates([{ ...cand('a', 'Coffee Corner', 3, '10:30', null), weekdays: null }], [pub({})])[0]!.level).toBe('so_titulo');
  });

  it('a própria publicação do Engine (mesma fonte, engine_activity_id) não conta como duplicado', () => {
    expect(publishedCatalogDuplicates([cand('a', 'Coffee Corner', 3, '10:30', null)], [pub({ source_key: FISH, engine_activity_id: 'e1' })])).toEqual([]);
  });

  it('título canónico: sem marca da fonte e no singular; títulos diferentes não colidem', () => {
    expect(canonicalTitleSimilarity('FiSH Bridge', 'Bridge')).toBe(1);
    expect(canonicalTitleSimilarity('Tuesday Talk', 'Tuesday Talks')).toBe(1);
    expect(canonicalTitleSimilarity('Singing for the Brain', 'Good Afternoon Choir')).toBe(0);
    expect(canonicalTitleSimilarity('Fitness', 'Fitness Class')).toBeLessThan(0.75);
  });

  it('código postal UK normalizado', () => {
    expect(extractPostcode('Church Rd, London sw13 9he, UK')).toBe('SW13 9HE');
    expect(extractPostcode('sem código')).toBeNull();
  });

  it('JSON da Review API /catalog (só leitura) também é aceite', () => {
    const p = parsePublishedSnapshot(JSON.stringify({ items: [{ id: 'uuid-1', title: 'Bridge', source_key: 'legacy', engine_activity_id: null, recurrence_days: ['3'], recurrence_time: '14:00:00', venue: { id: 'v', name: 'FISH' }, url: null }] }));
    expect(p).toEqual([expect.objectContaining({ ref: 'uuid-1', weekdays: [3], time: '14:00', venue: 'FISH', postcode: null })]);
  });
});

describe('gateCatalogDuplicates (plano de inserção FiSH/curadoria)', () => {
  const raw = (id: string, title: string, date: string, time: string, postcode: string | null): RawActivityItem => ({
    source_key: FISH, source_item_id: id, collected_at: '2026-12-04T00:00:00Z', title, description: null, raw_category_text: null,
    occurrences: [{ date, time, end_date: null, end_time: null }], recurrence_text_hint: null, venue_mention: null,
    price_text: null, is_free_hint: null, image_url: null, external_url: null, contact_phone: null, contact_email: null,
    language: 'en', raw_payload: { postcode },
  } as unknown as RawActivityItem);
  const published = parsePublishedSnapshot(INVENTARIO_CSV, 'inventario.csv');
  const items = [raw('series:tuesday-talk:tue:1100', 'Tuesday Talk', '2026-12-08', '11:00', 'SW13 9HE'), raw('series:the-reader:wed:1100', 'The Reader', '2026-12-09', '11:00', null)];

  it('retém os duplicados, deixa passar os outros e nunca toca no registo publicado', () => {
    const before = structuredClone(published);
    const g = gateCatalogDuplicates(items, published);
    expect(g.checked).toBe(true);
    expect(g.insert.map((i) => i.source_item_id)).toEqual(['series:the-reader:wed:1100']);
    expect(g.held).toEqual([expect.objectContaining({ source_item_id: 'series:tuesday-talk:tue:1100', level: 'confirmado', published_title: 'Tuesday Talks' })]);
    expect(published).toEqual(before);
  });

  it('--incluir-duplicados-catalogo: nada retido, duplicados continuam no relatório', () => {
    const g = gateCatalogDuplicates(items, published, { includeDuplicates: true });
    expect(g.insert).toHaveLength(2);
    expect(g.held).toEqual([]);
    expect(g.duplicates).toHaveLength(1);
  });

  it('sem --catalog: não verificado (checked=false), nada retido', () => {
    expect(gateCatalogDuplicates(items, null)).toMatchObject({ checked: false, held: [], duplicates: [] });
  });

  it('candidato a partir do item: dia pelas ocorrências, hora e código postal', () => {
    expect(candidateFromRawItem(items[0]!)).toMatchObject({ weekdays: [2], time: '11:00', postcode: 'SW13 9HE' });
    expect(candidateFromRawItem(items[0]!, { recurrence_type: 'weekly', recurrence_days: [4], recurrence_time: '15:00' })).toMatchObject({ weekdays: [4], time: '15:00' });
  });
});
