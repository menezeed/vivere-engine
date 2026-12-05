import { describe, it, expect } from 'vitest';
import { catalogFingerprint } from '../catalog-fingerprint';

const a = { id: 'a', title: 'A', engine_activity_id: null, venue: { name: 'X' } };
const b = { id: 'b', title: 'B', engine_activity_id: 'e1', venue: null };

describe('catalogFingerprint', () => {
  it('estável: não depende da ordem das linhas nem das chaves', () => {
    const f1 = catalogFingerprint([a, b]);
    const f2 = catalogFingerprint([{ venue: b.venue, engine_activity_id: 'e1', title: 'B', id: 'b' }, a]);
    expect(f1).toEqual(f2);
    expect(f1).toMatchObject({ linhas: 2, legadas: 1 });
  });

  it('qualquer alteração numa linha existente muda o hash', () => {
    expect(catalogFingerprint([a, b]).sha256).not.toBe(catalogFingerprint([{ ...a, title: 'mexido' }, b]).sha256);
  });

  it('--exclude: a linha nova da publicação não entra na comparação', () => {
    const nova = { id: 'n', title: 'Nova', engine_activity_id: 'e2', venue: null };
    expect(catalogFingerprint([a, b, nova], ['n'])).toEqual(catalogFingerprint([a, b]));
  });
});
