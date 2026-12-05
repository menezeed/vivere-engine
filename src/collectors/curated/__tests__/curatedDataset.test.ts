/**
 * Curadoria manual 60+ (piloto UK). Sem rede.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseCuratedDataset, planFromCurated, occurrencesFor, recurrenceHint, recurrenceDetectionHint, factualDescription, type CuratedDataset, type CuratedItem } from '../curatedDataset';
import { detectRecurrenceEn } from '../../../pipeline/stages/02-recurrence-detection/detectRecurrenceEn';
import { main } from '../../../../scripts/ingest-curated';

const REAL = JSON.parse(readFileSync(new URL('../richmond-curated-60plus.v1.json', import.meta.url), 'utf8')) as CuratedDataset;
const clone = (): CuratedDataset => JSON.parse(JSON.stringify(REAL));

afterEach(() => vi.restoreAllMocks());

describe('parseCuratedDataset', () => {
  it('aceita o dataset versionado', () => {
    expect(parseCuratedDataset(clone()).items).toHaveLength(5);
  });
  it.each([
    ['URL fora do site oficial', (d: CuratedDataset) => { d.items[0]!.url = 'https://evil.example/x'; }, /site oficial/],
    ['URL com query', (d: CuratedDataset) => { d.items[0]!.url += '?x=1'; }, /query/],
    ['sem sinal 60+', (d: CuratedDataset) => { const i = d.items[0]!; i.organised_by_org = false; i.explicit_60plus_quote = null; i.audience_snippets = []; }, /regra de inclusão/],
    ['telefone num campo', (d: CuratedDataset) => { d.items[0]!.cost_text = 'call 020 8876 0000'; }, /dados pessoais/],
    ['e-mail num campo', (d: CuratedDataset) => { d.items[0]!.venue.address = 'x@y.org'; }, /dados pessoais/],
    ['código postal inválido', (d: CuratedDataset) => { d.items[0]!.venue.postcode = 'TW12'; }, /código postal/],
    ['hora inválida', (d: CuratedDataset) => { d.items[0]!.schedule.start = '25:00'; }, /hora/],
    ['inscrição desconhecida', (d: CuratedDataset) => { (d.items[0] as { booking: string }).booking = 'x'; }, /inscrição/],
    ['id repetido', (d: CuratedDataset) => { d.items[1]!.id = d.items[0]!.id; d.items[1]!.source = d.items[0]!.source; }, /repetido/],
    ['organização desconhecida', (d: CuratedDataset) => { d.items[0]!.source = 'nope_org'; }, /desconhecida/],
    ['produto errado', (d: CuratedDataset) => { d.product = 'vivere-60-mais'; }, /produto/],
    ['organização sem reuse_basis', (d: CuratedDataset) => { delete (d.organisations['greenwood_hhhvc'] as Partial<CuratedDataset['organisations'][string]>).reuse_basis; }, /reuse_basis/],
    ['consentimento sem referência', (d: CuratedDataset) => { d.organisations['age_uk_richmond']!.reuse_basis = 'written_consent'; }, /reuse_reference/],
    ['decisão do PO sem referência', (d: CuratedDataset) => { d.organisations['age_uk_richmond']!.reuse_basis = 'po_legal_decision'; d.organisations['age_uk_richmond']!.reuse_reference = ' '; }, /reuse_reference/],
  ])('%s → recusa', (_n, mutate, err) => {
    const d = clone(); mutate(d);
    expect(() => parseCuratedDataset(d)).toThrow(err);
  });
});

describe('Age UK Richmond: base legal da reutilização (04/12/2026)', () => {
  const ageUkItem = (): CuratedItem => ({
    source: 'age_uk_richmond', id: 'series:exemplo-sintetico:tue:1000', title: 'Exemplo sintético (não é um registo Age UK)',
    schedule: { type: 'weekly', days: ['tue'], start: '10:00', end: '11:00' },
    venue: { name: 'Local sintético', address: null, postcode: 'TW12 3RN' },
    cost_text: null, booking: 'drop_in', audience_snippets: [], explicit_60plus_quote: null, organised_by_org: true,
    url: 'https://www.ageuk.org.uk/richmonduponthames/activities-and-events/',
  });

  it('o dataset regista a Age UK como blocked_terms, com a cláusula e o URL dos termos, e sem itens', () => {
    const org = REAL.organisations['age_uk_richmond']!;
    expect(org.reuse_basis).toBe('blocked_terms');
    expect(org.terms_url).toBe('https://www.ageuk.org.uk/richmonduponthames/terms-and-conditions/');
    expect(org.terms_note).toMatch(/cl. 5: "Unauthorised use of the material including reproduction, storage/);
    expect(REAL.items.some((i) => i.source === 'age_uk_richmond')).toBe(false);
  });

  it('um item da Age UK é RECUSADO enquanto blocked_terms (nunca chega ao plano nem a pending_review)', () => {
    const d = clone(); d.items.push(ageUkItem());
    expect(() => parseCuratedDataset(d)).toThrow(/RECUSA.*Age UK Richmond.*terms-and-conditions/);
  });

  it('com consentimento escrito registado (reuse_reference), o mesmo item é aceite e entra só como facto', () => {
    const d = clone(); d.items.push(ageUkItem());
    d.organisations['age_uk_richmond']!.reuse_basis = 'written_consent';
    d.organisations['age_uk_richmond']!.reuse_reference = 'teste: e-mail sintético de consentimento';
    const plan = planFromCurated(parseCuratedDataset(d), '2026-12-04');
    const item = plan.bySource.get('age_uk_richmond')![0]!;
    expect(item.description).toBe("Organised by Age UK Richmond upon Thames. Every Tuesday, 10:00–11:00 at Local sintético (TW12 3RN). Cost not stated by the organiser. Drop-in, no booking needed. Check the organiser's page for changes.");
    expect(item.image_url).toBeNull();
    expect(item.contact_email).toBeNull();
    expect(item.contact_phone).toBeNull();
    expect(item.external_url).toBe('https://www.ageuk.org.uk/richmonduponthames/activities-and-events/');
  });
});

describe('ocorrências e recorrência declarada', () => {
  it('semanal: todas as quintas na janela (inclui hoje)', () => {
    const o = occurrencesFor({ type: 'weekly', days: ['thu'], start: '13:30', end: '15:15' }, '2026-11-26', 14);
    expect(o.map(x => x.date)).toEqual(['2026-11-26', '2026-12-03', '2026-12-10']);
    expect(o[0]).toEqual({ date: '2026-11-26', time: '13:30', end_date: null, end_time: '15:15' });
  });
  it('mensal: segunda quarta-feira do mês', () => {
    const o = occurrencesFor({ type: 'monthly_nth', days: ['wed'], nth: 2, start: '14:30', end: '15:30' }, '2026-11-26', 62);
    expect(o.map(x => x.date)).toEqual(['2026-12-09', '2027-01-13']);
  });
  it('texto de recorrência', () => {
    expect(recurrenceHint({ type: 'weekly', days: ['thu'], start: '13:30', end: null })).toBe('Every Thursday');
    expect(recurrenceHint({ type: 'monthly_nth', days: ['wed'], nth: 2, start: '14:30', end: null })).toBe('Second Wednesday of each month');
  });
});

describe('planFromCurated (dataset real)', () => {
  const p = planFromCurated(parseCuratedDataset(clone()), '2026-11-26');
  const all = [...p.bySource.values()].flat();
  const cls = (t: string) => p.proposals.find(x => x.title === t)!.classification;

  it('4 actividades gravaveis (Greenwood); Cambrian Teas retida por obras (datas incertas)', () => {
    expect(all).toHaveLength(4);
    expect([...p.bySource.keys()]).toEqual(['greenwood_hhhvc']);
    expect(p.held).toHaveLength(1);
    expect(p.held[0]!.title).toBe('Cambrian Teas');
    expect(p.held[0]!.reason).toMatch(/Refurbishment/);
  });
  it('elegibilidade: 60+ explícito → confirmed; Parkinson → unclear; grupos da organização → likely', () => {
    expect(cls('FLexercise Over 60s')).toBe('confirmed_60plus');
    expect(cls("Parkinson's Exercise Class")).toBe('unclear');
    expect(cls("H&HHVC Women's Social Group")).toBe('likely_suitable');
    expect(p.proposals.every(x => x.confidence !== 'high')).toBe(true);
    expect(p.proposals.every(x => x.human_review_notes.some(n => /Curadoria manual/.test(n)))).toBe(true);
  });
  it('privacidade: descrição própria só com factos (sem texto da fonte), sem contactos; recorrência declarada', () => {
    for (const i of all) {
      const src = REAL.items.find((x) => x.id === i.source_item_id)!;
      expect(i.description).toBe(factualDescription(src, REAL.organisations[src.source]!.name));
      for (const snippet of [...src.audience_snippets, src.explicit_60plus_quote].filter(Boolean)) expect(i.description).not.toContain(snippet);
      expect(i.contact_email).toBeNull();
      expect(i.contact_phone).toBeNull();
      expect(i.recurrence_text_hint).toMatch(/^(Weekly on|Second)/);
    }
  });
});

describe('recorrência detectada (02-recurrence-detection, caminho EN)', () => {
  // Antes: o hint era "Every Thursday" e as 4 séries da Greenwood ficavam sem recorrência no staging.
  const p = planFromCurated(parseCuratedDataset(clone()), '2026-11-26');
  const byId = new Map([...p.bySource.values()].flat().map((i) => [i.source_item_id, detectRecurrenceEn(i).recurrence]));
  it('FLexercise: semanal, quinta (4), 14:15', () => {
    expect(byId.get('series:flexercise-over-60s:thu:1415')).toMatchObject({ recurrence_type: 'weekly', recurrence_days: [4], recurrence_time: '14:15' });
  });
  it('todas as séries semanais gravadas ficam com tipo, dia e hora', () => {
    expect(byId.size).toBe(4);
    for (const r of byId.values()) {
      expect(r.recurrence_type).toBe('weekly');
      expect(r.recurrence_days).toHaveLength(1);
      expect(r.recurrence_time).toMatch(/^\d{2}:\d{2}$/);
    }
  });
  it('mensal por ordinal continua a ir para revisão (não inventa recorrência)', () => {
    const r = detectRecurrenceEn({ recurrence_text_hint: recurrenceDetectionHint({ type: 'monthly_nth', days: ['wed'], nth: 2, start: '14:30', end: null }) } as never).recurrence;
    expect(r.recurrence_type).toBeNull();
    expect(r.review_reasons).toContain('recurrence_ordinal_month_not_representable');
  });
  it('a descrição continua com o texto natural ("Every Thursday")', () => {
    expect(recurrenceDetectionHint({ type: 'weekly', days: ['thu'], start: '14:15', end: '15:15' })).toBe('Weekly on Thursday 14:15-15:15');
  });
});

describe('scripts/ingest-curated.ts', () => {
  it('--apply sem --confirm=staging é recusado', async () => {
    await expect(main(['node', 'x', '--apply'])).rejects.toThrow(/confirm=staging/);
  });
  it('dry-run: sem fetch e sem BD', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await main(['node', 'x', '--today=2026-11-26']);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(log.mock.calls[0]![0]).toMatch(/NADA FOI GRAVADO/);
  });
});
