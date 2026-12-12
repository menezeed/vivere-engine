/**
 * Publicador entre projectos (staging → produção), ISOLADO: dois clientes em
 * memória e os repositórios REAIS. Dados sintéticos; sem rede; nada real.
 *   decisão humana (promoted) → gates → escrita só da lista aprovada →
 *   ligação de promoção nas colunas sem FK → rollback por arquivo.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../lib/logger.js', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

import { MemoryDb } from './fakes/memorySupabase';
import { executeApprovedPublication, publishToProduction, rollbackProductionPublication } from '../publishProduction';
import { PublicActivityRepository } from '../repositories/impl/PublicActivityRepository';
import { PublishableActivityRepository } from '../repositories/impl/PublishableActivityRepository';
import { PRODUCTION_PUBLISHER_ROLE, SELF_APPROVAL_PHRASE, SINGLE_ADMIN_LOGIN, type ProductionPublishGateInput } from '../productionPublishGates';
import { checkFirstPublication } from '../firstPublicationAcceptance';

const UK = 'vivere-60-plus-uk-test';
const NOW = new Date('2026-12-07T09:00:00Z');

function rawActivity(id: string) {
  return { source_key: 'u3a_richmond', source_item_id: `group:${id}`, title: `Teste ${id}`, description: null,
    occurrences: [{ date: '2026-12-07', time: '14:00', endDate: null, endTime: null }], image_url: null,
    external_url: `https://example.test/${id}`, contact_phone: null, collected_at: '2026-12-01T00:00:00Z' };
}
function rawVenue(lat: number | null) {
  return { source_key: 'u3a_richmond', name: 'Hall', address: 'Sheen Lane, London SW14 8LP', lat, lng: lat === null ? null : -0.30,
    phone: null, website: null, opening_hours_raw: null, image_url: null, collected_at: '2026-12-01T00:00:00Z' };
}

function world() {
  const staging = new MemoryDb('stg');
  const prod = new MemoryDb('prd');
  staging.rows('staging.venues_staging').push(
    // Já publicado no PRÓPRIO staging (coluna da 0016): não conta para a produção.
    { id: 'sv-1', product_key: UK, proposal_status: 'promoted', geographic_status: null, name: 'Hall', promoted_venue_id: 'stg-public-venue', promoted_prod_venue_id: null, raw_venue_items: rawVenue(51.46) },
    { id: 'sv-2', product_key: UK, proposal_status: 'promoted', geographic_status: null, name: 'Outro', promoted_venue_id: null, promoted_prod_venue_id: null, raw_venue_items: rawVenue(51.47) },
  );
  const act = (id: string, proposal_status: string, venue: string) => ({
    id, product_key: UK, proposal_status, venue_resolution_status: 'proposed_new', resolved_venue_staging_id: venue,
    promoted_activity_id: null, promoted_prod_activity_id: null, recurrence_type: 'weekly', recurrence_days: [1], recurrence_time: '14:00',
    raw_activity_items: rawActivity(id),
  });
  staging.rows('staging.activities_staging').push(
    act('sa-ok', 'promoted', 'sv-1'),
    act('sa-promovida-nao-aprovada', 'promoted', 'sv-2'),
    act('sa-pendente', 'pending_review', 'sv-1'),
    act('sa-aprovada', 'approved', 'sv-1'),
    act('sa-rejeitada', 'rejected', 'sv-1'),
  );
  // Catálogo público existente (legado): nunca pode ser alterado.
  for (let i = 1; i <= 33; i++) prod.rows('public.activities').push({ id: `legado-${i}`, title: `Legado ${i}`, source_key: 'legacy', engine_activity_id: null, engine_status: null });
  return { staging, prod, clients: { stagingDb: staging.client() as never, productionDb: prod.client() as never } };
}

describe('publicador staging → produção (isolado)', () => {
  it('publica só a actividade aprovada pelo PO; escreve só activities/venues na produção; auditoria e ligação no staging', async () => {
    const w = world();
    const legacyBefore = JSON.stringify(w.prod.rows('public.activities'));
    const summary = await executeApprovedPublication(w.clients, UK, ['sa-ok'], () => NOW);

    expect(summary.status).toBe('success');
    expect(summary.metrics).toMatchObject({ venuesPublished: 1, activitiesPublished: 1, errors: 0 });

    // Produção: só activities e venues, só inserts; +1 actividade, 33 legadas intactas.
    expect(new Set(w.prod.writes.map((x) => `${x.table}:${x.op}`))).toEqual(new Set(['public.venues:insert', 'public.activities:insert']));
    const acts = w.prod.rows('public.activities');
    expect(acts).toHaveLength(34);
    expect(JSON.stringify(acts.slice(0, 33))).toBe(legacyBefore);
    const pub = acts[33]!;
    const venue = w.prod.rows('public.venues')[0]!;
    expect(pub).toMatchObject({ title: 'Teste sa-ok', product_key: UK, engine_status: 'active', venue_id: venue['id'], start_date: '2026-12-07T14:00:00.000Z' });
    expect(venue).toMatchObject({ name: 'Hall', product_key: UK, lat: 51.46 });

    // Staging: ligação nas colunas SEM FK; as da 0016 não mudam; decisões humanas intactas.
    const st = w.staging.rows('staging.activities_staging');
    expect(st.find((r) => r['id'] === 'sa-ok')).toMatchObject({ promoted_prod_activity_id: pub['id'], promoted_activity_id: null });
    expect(w.staging.rows('staging.venues_staging')[0]).toMatchObject({ promoted_prod_venue_id: venue['id'], promoted_venue_id: 'stg-public-venue' });
    expect(st.map((r) => r['proposal_status'])).toEqual(['promoted', 'promoted', 'pending_review', 'approved', 'rejected']);
    expect(st.filter((r) => r['promoted_prod_activity_id'])).toHaveLength(1);
    // Auditoria no staging, nunca na produção.
    expect(w.staging.rows('public.publication_runs')).toHaveLength(1);
    expect(w.prod.tables.has('public.publication_runs')).toBe(false);

    // Segunda execução: idempotente (nada novo).
    const again = await executeApprovedPublication(w.clients, UK, ['sa-ok'], () => NOW);
    expect(again.metrics?.activitiesPublished).toBe(0);
    expect(w.prod.rows('public.activities')).toHaveLength(34);
  });

  it('a fila do publicador lê a coluna da produção (alias), não a do staging', async () => {
    const w = world();
    w.staging.rows('staging.activities_staging')[0]!['promoted_activity_id'] = 'stg-public-activity';
    const repo = new PublishableActivityRepository(w.clients.stagingDb, { activity: 'promoted_prod_activity_id', venue: 'promoted_prod_venue_id' });
    expect((await repo.findUnpublished(UK)).map((a) => a.stagingId)).toEqual(['sa-ok', 'sa-promovida-nao-aprovada']);
  });

  it('rollback: arquiva (não apaga) a linha publicada e esconde-a da vista', async () => {
    // PublicActivityRepository.archive() lê o relógio real (new Date()); sem relógio fixo, a comparação
    // com a data de referência abaixo passava a falhar a partir de 2026-12-08. Fixa-se só Date em NOW.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    try {
      const w = world();
      await executeApprovedPublication(w.clients, UK, ['sa-ok'], () => NOW);
      const id = w.prod.rows('public.activities')[33]!['id'] as string;
      const r = await rollbackProductionPublication(new PublicActivityRepository(w.clients.productionDb), [id]);
      expect(r.archived).toBe(1);
      const row = w.prod.rows('public.activities').find((x) => x['id'] === id)!;
      expect(row['engine_status']).toBe('archived');
      expect((row['end_date'] as string) < '2026-12-07').toBe(true);
      expect(w.prod.rows('public.activities')).toHaveLength(34);
    } finally {
      vi.useRealTimers();
    }
  });

  it('publishToProduction: gate falhado ou lista diferente → recusa sem chamar connect; todos OK → connect e publica', async () => {
    const connect = vi.fn();
    const gates: ProductionPublishGateInput = {
      productKey: UK, ci: { onMain: true, conclusion: 'success' },
      weeklyRun: { resultado: 'OK', catalogo: 'catalogo-publicado.json', confirmadosEntrePromovidas: 0 },
      backup: { verified: true, takenAt: new Date('2026-12-07T02:00:00Z') },
      preview: [{ stagingId: 'sa-ok', productKey: UK, proposalStatus: 'promoted', eligibility: 'confirmed_60plus', venueHasCoordinates: true }],
      expectedCountByPO: 1, firstPublication: true, maxActivities: 1, approvedBy: 'po', triggeredBy: 'operador', selfApprovalAck: null,
      readUrl: 'https://jvtcgomwbfojsttepcfc.supabase.co', writeUrl: 'https://ccpqngyupukdefaqvzgl.supabase.co',
      writeRole: PRODUCTION_PUBLISHER_ROLE, now: NOW,
    };
    const out = await publishToProduction({ gates: { ...gates, approvedBy: 'operador' }, approvedStagingIds: ['sa-ok'], connect });
    expect(out.status === 'refused' && out.gates.falhas).toEqual(['segregação: quem aprova não pode ser quem dispara']);
    expect(connect).not.toHaveBeenCalled();
    const out2 = await publishToProduction({ gates, approvedStagingIds: ['sa-ok', 'sa-promovida-nao-aprovada'], connect });
    expect(out2.status === 'refused' && out2.gates.falhas).toContain('lista aprovada pelo PO diferente da pré-visualização');
    expect(connect).not.toHaveBeenCalled();

    const w = world();
    const ok = await publishToProduction({ gates, approvedStagingIds: ['sa-ok'], connect: async () => w.clients, clock: () => NOW });
    expect(ok.status).toBe('published');
    expect(ok.status === 'published' && ok.summary.metrics).toMatchObject({ activitiesPublished: 1, venuesPublished: 1 });
    expect(w.prod.rows('public.activities')).toHaveLength(34);

    // Administrador único: dispara e aprova só com a frase; publica uma vez e nunca duplica.
    const self = { ...gates, triggeredBy: SINGLE_ADMIN_LOGIN, approvedBy: SINGLE_ADMIN_LOGIN };
    const semFrase = await publishToProduction({ gates: self, approvedStagingIds: ['sa-ok'], connect });
    expect(semFrase.status === 'refused' && semFrase.gates.falhas).toEqual(['segregação: quem aprova não pode ser quem dispara']);
    expect(connect).not.toHaveBeenCalled();
    const w2 = world();
    const comFrase = { ...self, selfApprovalAck: SELF_APPROVAL_PHRASE };
    const pub = await publishToProduction({ gates: comFrase, approvedStagingIds: ['sa-ok'], connect: async () => w2.clients, clock: () => NOW });
    expect(pub.status === 'published' && pub.summary.metrics?.activitiesPublished).toBe(1);
    const again = await publishToProduction({ gates: comFrase, approvedStagingIds: ['sa-ok'], connect: async () => w2.clients, clock: () => NOW });
    expect(again.status === 'published' && again.summary.metrics?.activitiesPublished).toBe(0);
    expect(w2.prod.rows('public.activities')).toHaveLength(34);
  });
});

describe('aceitação da primeira publicação UK (1 actividade), sem executar nada real', () => {
  const RICHMOND = { lat: 51.4613, lng: -0.3037 };
  const snap = (w: ReturnType<typeof world>) => structuredClone({
    activities: w.prod.rows('public.activities'), venues: w.prod.rows('public.venues'), staging: w.staging.rows('staging.activities_staging'),
  });
  const accept = (before: ReturnType<typeof snap>, after: ReturnType<typeof snap>) => checkFirstPublication({
    before, after, productKey: UK, approvedStagingId: 'sa-ok', expectedLegacyCount: 33, centre: RICHMOND, radiusKm: 15, timeZone: 'Europe/London', now: NOW,
  });

  it('GO: +1 linha UK activa, visível, venue no raio de Richmond, 33 legadas iguais, só a aprovada ligada', async () => {
    const w = world();
    const before = snap(w);
    await executeApprovedPublication(w.clients, UK, ['sa-ok'], () => NOW);
    const r = accept(before, snap(w));
    expect(r.falhas).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it('NO-GO: nada publicado, linha legada alterada, ou decisão humana mudada', async () => {
    const w = world();
    const before = snap(w);
    expect(accept(before, snap(w)).falhas).toContain('esperada 1 linha nova em public.activities, encontradas 0');

    await executeApprovedPublication(w.clients, UK, ['sa-ok'], () => NOW);
    const after = snap(w);
    after.activities[0] = { ...after.activities[0], title: 'mexido' };
    after.staging[2] = { ...after.staging[2], proposal_status: 'promoted' };
    const r = accept(before, after);
    expect(r.ok).toBe(false);
    expect(r.falhas).toEqual(expect.arrayContaining(['linha legado-1 foi alterada', 'decisão humana alterada em sa-pendente']));
  });

  it('NO-GO: venue fora do raio (ex.: Brasil) ou sem coordenadas', async () => {
    const w = world();
    const before = snap(w);
    await executeApprovedPublication(w.clients, UK, ['sa-ok'], () => NOW);
    const after = snap(w);
    after.venues[0] = { ...after.venues[0], lat: -22.88, lng: -42.02 };
    expect(accept(before, after).falhas.some((x) => x.startsWith('venue a '))).toBe(true);
    after.venues[0] = { ...after.venues[0], lat: null, lng: null };
    expect(accept(before, after).falhas).toContain('venue da linha nova sem coordenadas utilizáveis');
  });
});
