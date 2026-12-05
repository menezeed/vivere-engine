/**
 * U8 — fluxo ponta a ponta ISOLADO do piloto UK (05/12/2026). Sem rede, sem BD:
 *   staging (fila da revisão) → PublishingEngine real → ActivityPublisher real →
 *   PublicActivityRepository real sobre um cliente falso que só grava em memória →
 *   linha pública → visibilidade no app (predicado da vista active_activities 0029
 *   e filtro de raio do app, replicados aqui).
 * Dados SINTÉTICOS de teste; nada real é publicado.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../lib/logger.js', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

import { PublishingEngine } from '../services/PublishingEngine.js';
import { ActivityPublisher } from '../services/ActivityPublisher.js';
import { PublicActivityRepository } from '../repositories/impl/PublicActivityRepository.js';
import { selectNextOccurrence } from '../services/occurrenceSelection.js';
import { zonedLocalToUtc } from '../productTimeZones.js';
import type { IPublishableActivityRepository, IPublicActivityRepository, IPublicationEventRepository, IPublicationRunRepository } from '../repositories/interfaces.js';
import type { PublishableActivity, PublicActivityId, PublicVenueId, PublicationRunId, PublicationEventId, StagingActivityId, StagingVenueId } from '../types/domain.js';

const UK = 'vivere-60-plus-uk-test';

type StagingRow = PublishableActivity & { proposalStatus: 'pending_review' | 'approved' | 'rejected' | 'promoted' };

function ukActivity(id: string, status: StagingRow['proposalStatus'], over: Partial<PublishableActivity> = {}): StagingRow {
  return {
    proposalStatus: status,
    stagingId: `sa-${id}` as StagingActivityId, productKey: UK, sourceKey: 'u3a_richmond', sourceItemId: `group:${id}`,
    title: `Teste UK ${id}`, description: 'Actividade sintética de teste', occurrences: [], startDate: null, endDate: null,
    imageUrl: null, sourceUrl: `https://example.test/${id}`, phone: null,
    resolvedPublicVenueId: 'venue-richmond' as PublicVenueId, venueResolutionStatus: 'matched', resolvedVenueStagingId: 'sv-1' as StagingVenueId,
    promotedActivityId: null, stagingUpdatedAt: new Date('2026-12-01T00:00:00Z'),
    recurrenceType: null, recurrenceDays: null, recurrenceTime: null, ...over,
  };
}

/** Cliente falso: só a cadeia usada por PublicActivityRepository.insert; grava em memória. */
function memoryDb() {
  const rows: Array<Record<string, unknown>> = [];
  const db = {
    from: (table: string) => ({
      insert: (row: Record<string, unknown>) => ({
        select: () => ({
          single: async () => {
            if (table !== 'activities') throw new Error(`tabela inesperada ${table}`);
            const id = `pub-${rows.length + 1}`;
            rows.push({ id, ...row });
            return { data: { id }, error: null };
          },
        }),
      }),
    }),
  };
  return { db, rows };
}

function engineFor(staging: StagingRow[], now: Date) {
  // Mesmo critério do PublishableActivityRepository real: só proposal_status = 'promoted'
  // (decisão humana; ver PublishableActivityRepository.humanReviewGate.test.ts).
  const publishable: IPublishableActivityRepository = {
    findUnpublished: async (p) => staging.filter((a) => a.productKey === p && a.proposalStatus === 'promoted'),
    findDirty: async () => [],
    describeFunnel: async () => ({ total: staging.length, byVenueResolutionStatus: {}, alreadyPublished: 0 }),
  };
  const mem = memoryDb();
  const real = new PublicActivityRepository(mem.db as never);
  const publicRepo: IPublicActivityRepository = {
    insert: (a, r) => real.insert(a, r),
    update: vi.fn(), archive: vi.fn(), linkToStaging: vi.fn(async () => undefined),
    findByEngineId: vi.fn(async () => null), findPublicationStateByEngineId: vi.fn(async () => null),
  };
  const eventRepo: IPublicationEventRepository = { record: vi.fn(async () => 'evt' as PublicationEventId), hasVenuePublishedEvent: vi.fn(async () => false) };
  const runRepo: IPublicationRunRepository = {
    start: vi.fn(async () => 'run-uk' as PublicationRunId), finish: vi.fn(), markFailed: vi.fn(),
    findActive: vi.fn(async () => null), findLastCompleted: vi.fn(async () => null),
  };
  const venuePublisher = { publish: vi.fn(async () => ({ venuesPublished: 0, venuesUpdated: 0, venuesSkipped: 0, venuesArchived: 0, errors: 0, durationMs: 0 })), preview: vi.fn(async () => []) };
  const activityPublisher = new ActivityPublisher(publishable, publicRepo, eventRepo, () => now);
  return { engine: new PublishingEngine(venuePublisher as never, activityPublisher, runRepo, eventRepo, () => now), rows: mem.rows };
}

// ── Réplica do app (vivere-60plus): vista active_activities (0029) + raio ─────
const spToday = (now: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(now);
function activeView(row: Record<string, unknown>, now: Date): boolean {
  const today = spToday(now);
  const end = row['end_date'] as string | null, start = row['start_date'] as string | null, rt = row['recurrence_type'] as string;
  return (end === null || end.slice(0, 10) >= today) && ((rt !== null && rt !== 'none') || (rt === 'none' && start !== null && start.slice(0, 10) >= today));
}
function withinKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }, km: number): boolean {
  const r = (d: number) => (d * Math.PI) / 180, R = 6371;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h)) <= km;
}
const RICHMOND_VENUE = { lat: 51.4613, lng: -0.3037 };

describe('U8 — fuso Europe/London na selecção de ocorrências', () => {
  it('BST: 10:00 em Londres = 09:00 UTC (o deslocamento fixo do Brasil daria 13:00 UTC)', () => {
    expect(zonedLocalToUtc('2026-07-06', '10:00', 'Europe/London').toISOString()).toBe('2026-07-06T09:00:00.000Z');
    expect(zonedLocalToUtc('2026-12-07', '10:00', 'Europe/London').toISOString()).toBe('2026-12-07T10:00:00.000Z');
    expect(zonedLocalToUtc('2026-12-07', '10:00', 'America/Sao_Paulo').toISOString()).toBe('2026-12-07T13:00:00.000Z');
  });

  it('às 09:30 UTC de um dia de BST, a sessão das 10:00 de Londres já passou; a de amanhã é a seguinte', () => {
    const occ = [{ date: '2026-07-06', time: '10:00', endDate: null, endTime: null }, { date: '2026-07-07', time: '10:00', endDate: null, endTime: null }];
    const asOf = new Date('2026-07-06T09:30:00Z');
    expect(selectNextOccurrence(occ, asOf, 'Europe/London')?.date).toBe('2026-07-07');
    expect(selectNextOccurrence(occ, asOf)?.date).toBe('2026-07-06'); // comportamento BR inalterado
  });

  it('só com data: vale até ao fim do dia de Londres (inclui dia de 25 h na mudança de hora)', () => {
    const occ = [{ date: '2026-10-25', time: null, endDate: null, endTime: null }];
    expect(selectNextOccurrence(occ, new Date('2026-10-25T23:59:00Z'), 'Europe/London')).not.toBeNull();
    expect(selectNextOccurrence(occ, new Date('2026-10-26T00:00:00Z'), 'Europe/London')).toBeNull();
  });
});

describe('U8 — publicação UK ponta a ponta (isolada, dados sintéticos)', () => {
  const NOW = new Date('2026-12-07T09:00:00Z'); // segunda, 09:00 em Londres (GMT)

  it('só a actividade aprovada por humano (promoted) é publicada; pending_review/approved/rejected nunca', async () => {
    const staging = [
      ukActivity('promovida', 'promoted', { recurrenceType: 'weekly', recurrenceDays: [1], recurrenceTime: '14:00',
        occurrences: [{ date: '2026-12-07', time: '14:00', endDate: null, endTime: null }] }),
      ukActivity('pendente', 'pending_review', { occurrences: [{ date: '2026-12-08', time: '10:00', endDate: null, endTime: null }] }),
      ukActivity('aprovada-sem-promover', 'approved', { occurrences: [{ date: '2026-12-08', time: '10:00', endDate: null, endTime: null }] }),
      ukActivity('rejeitada', 'rejected', { occurrences: [{ date: '2026-12-08', time: '10:00', endDate: null, endTime: null }] }),
    ];
    const { engine, rows } = engineFor(staging, NOW);
    const summary = await engine.publish(UK, 'teste-e2e');
    expect(summary.status).toBe('success');
    expect(summary.metrics?.activitiesPublished).toBe(1);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row).toMatchObject({
      title: 'Teste UK promovida', product_key: UK, source_key: 'u3a_richmond', engine_status: 'active',
      recurrence_type: 'weekly', recurrence_days: [1], recurrence_time: '14:00', venue_id: 'venue-richmond',
      // Convenção do app: hora LOCAL com sufixo Z (app usa start_date.slice(0,10) e recurrence_time).
      start_date: '2026-12-07T14:00:00.000Z',
    });
    // Estado em staging não é tocado pelo publisher (decisões humanas preservadas).
    expect(staging.map((s) => s.proposalStatus)).toEqual(['promoted', 'pending_review', 'approved', 'rejected']);

    // Disponibilização no app: visível pela vista e dentro do raio de Richmond; fora do raio no Brasil.
    expect(activeView(row, NOW)).toBe(true);
    expect(withinKm(RICHMOND_VENUE, { lat: 51.4700, lng: -0.2900 }, 10)).toBe(true);
    expect(withinKm(RICHMOND_VENUE, { lat: -22.8794, lng: -42.0187 }, 50)).toBe(false);
  });

  it('sessão pontual de hoje que já passou em Londres não é publicada (antes de U8 seria, por 3 h)', async () => {
    const asOf = new Date('2026-07-06T09:30:00Z'); // 10:30 BST
    const staging = [ukActivity('passada', 'promoted', { occurrences: [{ date: '2026-07-06', time: '10:00', endDate: null, endTime: null }] })];
    const { engine, rows } = engineFor(staging, asOf);
    const s = await engine.publish(UK, 'teste-e2e');
    expect(s.metrics?.activitiesPublished).toBe(0);
    expect(rows).toHaveLength(0);
  });
});
