/**
 * Gates da futura publicação em produção (preparados, desactivados).
 * Puro: sem rede, sem BD, sem chaves reais (JWT sintéticos gerados no teste).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  evaluateProductionPublishGates, jwtRoleClaim, PRODUCTION_PUBLISH_ENABLED, PRODUCTION_PUBLISHER_ROLE,
  type ProductionPublishGateInput,
} from '../productionPublishGates';

const UK = 'vivere-60-plus-uk-test';
const NOW = new Date('2026-12-07T12:00:00Z');
const DESACTIVADO = 'desactivado: PRODUCTION_PUBLISH_ENABLED = false (exige PR autorizado pelo PO)';

function good(over: Partial<ProductionPublishGateInput> = {}): ProductionPublishGateInput {
  return {
    productKey: UK,
    ci: { onMain: true, conclusion: 'success' },
    weeklyRun: { resultado: 'OK_FONTES_SELECCIONADAS', catalogo: 'catalogo-publicado.json', confirmadosEntrePromovidas: 0 },
    backup: { verified: true, takenAt: new Date('2026-12-07T02:00:00Z') },
    preview: [{ stagingId: 'sa-1', productKey: UK, proposalStatus: 'promoted', eligibility: 'confirmed_60plus', venueHasCoordinates: true }],
    expectedCountByPO: 1, firstPublication: true, maxActivities: 1,
    approvedBy: 'po', triggeredBy: 'operador',
    readUrl: 'https://jvtcgomwbfojsttepcfc.supabase.co', writeUrl: 'https://ccpqngyupukdefaqvzgl.supabase.co',
    writeRole: PRODUCTION_PUBLISHER_ROLE, now: NOW, ...over,
  };
}

describe('gates de publicação em produção (desactivados)', () => {
  it('está desactivado no código: mesmo com todos os gates cumpridos, ok = false', () => {
    expect(PRODUCTION_PUBLISH_ENABLED).toBe(false);
    expect(evaluateProductionPublishGates(good())).toEqual({ ok: false, falhas: [DESACTIVADO] });
  });

  it('nenhuma variável de ambiente o activa', () => {
    const src = readFileSync(join(__dirname, '..', 'productionPublishGates.ts'), 'utf8');
    expect(src).not.toMatch(/process\.env/);
    expect(src).not.toMatch(/createClient|fetch\(|\.insert\(|\.update\(/);
  });

  const extra = (over: Partial<ProductionPublishGateInput>) => evaluateProductionPublishGates(good(over)).falhas.filter((x) => x !== DESACTIVADO);

  it('gate 1: CI skipped ou fora da main não conta como aprovado', () => {
    expect(extra({ ci: { onMain: true, conclusion: 'skipped' } })).toEqual(['gate 1: CI skipped (só success conta)']);
    expect(extra({ ci: { onMain: false, conclusion: 'success' } })).toEqual(['gate 1: o commit não está na main']);
  });

  it('gate 2: run falhado, catálogo não verificado ou duplicados confirmados bloqueiam', () => {
    expect(extra({ weeklyRun: { resultado: 'OK', catalogo: 'não verificado', confirmadosEntrePromovidas: 0 } })).toEqual(['gate 2: catálogo publicado NÃO VERIFICADO no último run']);
    expect(extra({ weeklyRun: { resultado: 'FALHOU', catalogo: null, confirmadosEntrePromovidas: null } })).toHaveLength(3);
    expect(extra({ weeklyRun: { resultado: 'OK', catalogo: 'x.json', confirmadosEntrePromovidas: 2 } })).toEqual(['gate 2: 2 duplicado(s) confirmado(s) entre as promovidas']);
  });

  it('gate 3: backup ≤ 24 h e verificado', () => {
    expect(extra({ backup: { verified: true, takenAt: new Date('2026-12-06T11:00:00Z') } })).toEqual(['gate 3: backup com 25.0 h (máximo 24 h)']);
    expect(extra({ backup: { verified: false, takenAt: NOW } })).toEqual(['gate 3: sem backup verificado da produção']);
  });

  it('gate 4: pending_review, approved ou rejected nunca passam; exige confirmed_60plus, coordenadas e número do PO', () => {
    for (const s of ['pending_review', 'approved', 'rejected']) {
      const f = extra({ preview: [{ stagingId: 'sa-2', productKey: UK, proposalStatus: s, eligibility: 'confirmed_60plus', venueHasCoordinates: true }] });
      expect(f).toEqual([`gate 4: sa-2 não está promoted (${s}); nunca se publica sem decisão humana`]);
    }
    expect(extra({ preview: [{ stagingId: 'sa-3', productKey: UK, proposalStatus: 'promoted', eligibility: 'needs_review', venueHasCoordinates: false }] }))
      .toEqual(['gate 4: sa-3 sem confirmed_60plus', 'gate 4: sa-3 com venue sem coordenadas']);
    expect(extra({ expectedCountByPO: null })).toEqual(['gate 4: número esperado pelo PO em falta']);
    expect(extra({ preview: [] , expectedCountByPO: 0 })).toEqual(['gate 4: pré-visualização vazia']);
  });

  it('gate 5: primeira publicação limitada a 1', () => {
    expect(extra({ maxActivities: 5 })).toEqual(['gate 5: primeira publicação limitada a 1 actividade']);
  });

  it('segregação: aprovador obrigatório e diferente de quem dispara', () => {
    expect(extra({ approvedBy: null })).toEqual(['segregação: sem aprovador humano registado']);
    expect(extra({ approvedBy: 'operador' })).toEqual(['segregação: quem aprova não pode ser quem dispara']);
  });

  it('alvo e credencial: lê do staging, escreve na produção, nunca com service_role', () => {
    expect(extra({ writeRole: 'service_role' })).toEqual(['credencial: service_role recusada; usar o papel mínimo']);
    expect(extra({ writeUrl: 'https://jvtcgomwbfojsttepcfc.supabase.co' })).toEqual(['alvo: a escrita tem de ser o projecto de produção']);
    expect(extra({ readUrl: 'https://ccpqngyupukdefaqvzgl.supabase.co' })).toEqual(['alvo: a leitura da fila revista tem de ser o staging']);
  });

  it('jwtRoleClaim: só a claim role de um token da produção; ilegível → null', () => {
    const tok = (claims: object) => ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.');
    expect(jwtRoleClaim(tok({ ref: 'ccpqngyupukdefaqvzgl', role: PRODUCTION_PUBLISHER_ROLE }))).toBe(PRODUCTION_PUBLISHER_ROLE);
    expect(jwtRoleClaim(tok({ ref: 'jvtcgomwbfojsttepcfc', role: PRODUCTION_PUBLISHER_ROLE }))).toBeNull();
    expect(jwtRoleClaim('sb_publishable_x')).toBeNull();
  });
});

describe('nenhuma escrita na produção acessível', () => {
  it('nenhum script, workflow ou módulo operacional importa o publicador de produção', async () => {
    const { readdirSync, statSync } = await import('node:fs');
    const root = join(__dirname, '..', '..', '..');
    const files: string[] = [];
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        const p = join(d, n);
        if (statSync(p).isDirectory()) { if (n !== '__tests__' && n !== 'node_modules') walk(p); }
        else if (/\.(ts|mjs|js|ya?ml)$/.test(n)) files.push(p);
      }
    };
    for (const d of ['src', 'scripts', join('.github', 'workflows')]) walk(join(root, d));
    const importers = files.filter((p) => !p.endsWith('publishProduction.ts') && /publishProduction|executeApprovedPublication/.test(readFileSync(p, 'utf8')));
    expect(importers).toEqual([]);
  });
});
