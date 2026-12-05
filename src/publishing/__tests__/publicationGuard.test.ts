/**
 * Allowlist de publicação por produto (piloto UK 26/11/2026; U8 05/12/2026):
 * só produtos com fuso horário definido são publicáveis.
 */
import { describe, it, expect, vi } from 'vitest';
import { assertPublishableProduct, InternationalPublicationBlockedError, PUBLISHABLE_PRODUCT_KEYS } from '../publicationGuard';
import { PRODUCT_TIME_ZONES, productTimeZone } from '../productTimeZones';
import { PublishingEngine } from '../services/PublishingEngine';

describe('publicationGuard (U8)', () => {
  it('publicáveis = produtos com fuso: BR (America/Sao_Paulo) e piloto UK (Europe/London)', () => {
    expect([...PUBLISHABLE_PRODUCT_KEYS].sort()).toEqual(['vivere-60-mais', 'vivere-60-plus-uk-test']);
    expect(productTimeZone('vivere-60-mais')).toBe('America/Sao_Paulo');
    expect(productTimeZone('vivere-60-plus-uk-test')).toBe('Europe/London');
    expect(Object.isFrozen(PRODUCT_TIME_ZONES)).toBe(true);
    expect(() => assertPublishableProduct('vivere-60-plus-uk-test')).not.toThrow();
  });

  it('produto sem fuso: recusado (guard e productTimeZone)', () => {
    expect(() => assertPublishableProduct('qualquer-outro')).toThrow(InternationalPublicationBlockedError);
    expect(() => assertPublishableProduct('qualquer-outro')).toThrow(/sem fuso horário/);
    expect(() => productTimeZone('qualquer-outro')).toThrow(/sem fuso horário/);
  });

  it('PublishingEngine.publish recusa produto sem fuso ANTES de qualquer escrita (nem start da run)', async () => {
    const runRepo = { start: vi.fn(), finish: vi.fn(), fail: vi.fn() };
    const eventRepo = { record: vi.fn(), hasVenuePublishedEvent: vi.fn() };
    const venuePublisher = { publish: vi.fn(), preview: vi.fn() };
    const activityPublisher = { publish: vi.fn(), preview: vi.fn() };
    const engine = new PublishingEngine(
      venuePublisher as never, activityPublisher as never, runRepo as never, eventRepo as never,
    );
    await expect(engine.publish('qualquer-outro', 'test')).rejects.toThrow(InternationalPublicationBlockedError);
    expect(runRepo.start).not.toHaveBeenCalled();
    expect(venuePublisher.publish).not.toHaveBeenCalled();
    expect(activityPublisher.publish).not.toHaveBeenCalled();
    expect(eventRepo.record).not.toHaveBeenCalled();
  });
});
