/**
 * Gates da publicação em produção (activados na Fase E por PR autorizado).
 * Puro: sem rede, sem BD, sem chaves reais (JWT sintéticos gerados no teste).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  evaluateProductionPublishGates, jwtRoleClaim, PRODUCTION_PUBLISH_ENABLED, PRODUCTION_PUBLISHER_ROLE,
  SELF_APPROVAL_PHRASE, SINGLE_ADMIN_LOGIN, type ProductionPublishGateInput,
} from '../productionPublishGates';

const UK = 'vivere-60-plus-uk-test';
const NOW = new Date('2026-12-07T12:00:00Z');

function good(over: Partial<ProductionPublishGateInput> = {}): ProductionPublishGateInput {
  return {
    productKey: UK,
    ci: { onMain: true, conclusion: 'success' },
    weeklyRun: { resultado: 'OK_FONTES_SELECCIONADAS', catalogo: 'catalogo-publicado.json', confirmadosEntrePromovidas: 0 },
    backup: { verified: true, takenAt: new Date('2026-12-07T02:00:00Z') },
    preview: [{ stagingId: 'sa-1', productKey: UK, proposalStatus: 'promoted', eligibility: 'confirmed_60plus', venueHasCoordinates: true }],
    expectedCountByPO: 1, firstPublication: true, maxActivities: 1,
    approvedBy: 'po', triggeredBy: 'operador', selfApprovalAck: null,
    readUrl: 'https://jvtcgomwbfojsttepcfc.supabase.co', writeUrl: 'https://ccpqngyupukdefaqvzgl.supabase.co',
    writeRole: PRODUCTION_PUBLISHER_ROLE, now: NOW, ...over,
  };
}

describe('gates de publicação em produção (activados)', () => {
  it('activado no código: com todos os gates cumpridos, ok = true; qualquer falha recusa', () => {
    expect(PRODUCTION_PUBLISH_ENABLED).toBe(true);
    expect(evaluateProductionPublishGates(good())).toEqual({ ok: true, falhas: [] });
    expect(evaluateProductionPublishGates(good({ approvedBy: null })).ok).toBe(false);
  });

  it('nenhuma variável de ambiente o activa', () => {
    const src = readFileSync(join(__dirname, '..', 'productionPublishGates.ts'), 'utf8');
    expect(src).not.toMatch(/process\.env/);
    expect(src).not.toMatch(/createClient|fetch\(|\.insert\(|\.update\(/);
  });

  const extra = (over: Partial<ProductionPublishGateInput>) => evaluateProductionPublishGates(good(over)).falhas;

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

  describe('administrador único: dispara e aprova só com autorização manual explícita', () => {
    const self = { triggeredBy: SINGLE_ADMIN_LOGIN, approvedBy: SINGLE_ADMIN_LOGIN };

    it('sem a frase, com outra frase ou sem aprovação registada: recusa', () => {
      for (const ack of [null, '', 'sim', SELF_APPROVAL_PHRASE.toLowerCase(), `${SELF_APPROVAL_PHRASE}.`]) {
        expect(extra({ ...self, selfApprovalAck: ack })).toEqual(['segregação: quem aprova não pode ser quem dispara']);
      }
      expect(extra({ ...self, approvedBy: null, selfApprovalAck: SELF_APPROVAL_PHRASE })).toEqual(['segregação: sem aprovador humano registado']);
    });

    it('só a conta do administrador único pode auto-aprovar', () => {
      expect(extra({ triggeredBy: 'turinaa', approvedBy: 'turinaa', selfApprovalAck: SELF_APPROVAL_PHRASE }))
        .toEqual([`segregação: auto-aprovação só para o administrador único (${SINGLE_ADMIN_LOGIN})`]);
    });

    it('com a frase exacta: passa a segregação e nada mais muda', () => {
      expect(evaluateProductionPublishGates(good({ ...self, selfApprovalAck: SELF_APPROVAL_PHRASE }))).toEqual({ ok: true, falhas: [] });
    });

    it('todos os outros gates continuam activos com a auto-aprovação', () => {
      const ack = { ...self, selfApprovalAck: SELF_APPROVAL_PHRASE };
      const cases: Array<[Partial<ProductionPublishGateInput>, string]> = [
        [{ ci: { onMain: true, conclusion: 'skipped' } }, 'gate 1: CI skipped (só success conta)'],
        [{ weeklyRun: { resultado: 'OK', catalogo: 'não verificado', confirmadosEntrePromovidas: 0 } }, 'gate 2: catálogo publicado NÃO VERIFICADO no último run'],
        [{ weeklyRun: { resultado: 'OK', catalogo: 'x.json', confirmadosEntrePromovidas: 1 } }, 'gate 2: 1 duplicado(s) confirmado(s) entre as promovidas'],
        [{ backup: { verified: true, takenAt: new Date('2026-12-06T11:00:00Z') } }, 'gate 3: backup com 25.0 h (máximo 24 h)'],
        [{ backup: { verified: false, takenAt: NOW } }, 'gate 3: sem backup verificado da produção'],
        [{ preview: [{ stagingId: 'sa-1', productKey: UK, proposalStatus: 'approved', eligibility: 'confirmed_60plus', venueHasCoordinates: true }] }, 'gate 4: sa-1 não está promoted (approved); nunca se publica sem decisão humana'],
        [{ expectedCountByPO: 2 }, 'gate 4: pré-visualização com 1, PO espera 2'],
        [{ maxActivities: 5 }, 'gate 5: primeira publicação limitada a 1 actividade'],
        [{ writeRole: null }, `credencial: role tem de ser ${PRODUCTION_PUBLISHER_ROLE}`],
        [{ writeRole: 'service_role' }, 'credencial: service_role recusada; usar o papel mínimo'],
        [{ writeUrl: 'https://jvtcgomwbfojsttepcfc.supabase.co' }, 'alvo: a escrita tem de ser o projecto de produção'],
      ];
      for (const [over, falha] of cases) expect(extra({ ...ack, ...over })).toEqual([falha]);
    });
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

describe('escrita na produção: um único ponto de entrada', () => {
  it('só scripts/publish-production.ts importa o publicador de produção, e só o workflow manual o corre', async () => {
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
    const rel = (p: string) => p.slice(root.length + 1).replace(/\\/g, '/');
    const importers = files.filter((p) => !p.endsWith('publishProduction.ts') && /publishProduction|executeApprovedPublication/.test(readFileSync(p, 'utf8')));
    expect(importers.map(rel)).toEqual(['scripts/publish-production.ts']);
    const runners = files.filter((p) => /\.ya?ml$/.test(p) && /publish-production\.ts/.test(readFileSync(p, 'utf8'))).map(rel);
    expect(runners).toEqual(['.github/workflows/publish-production.yml']);
    // O workflow é só manual, só da main e espera a aprovação do Environment production.
    const wf = readFileSync(join(root, '.github', 'workflows', 'publish-production.yml'), 'utf8').replace(/\r\n/g, '\n');
    expect(wf).not.toMatch(/^\s*(schedule|push|pull_request|workflow_run):/m);
    expect(wf).toMatch(/^\s*environment: production$/m);
    expect(wf).toContain("github.ref == 'refs/heads/main'");
    // A auto-aprovação é só manual: o input existe, vazio por omissão, e a frase nunca está fixada no workflow.
    expect(wf).toMatch(/autoaprovacao:\n(?:\s+[a-z]+: .*\n)*?\s+default: ''/);
    expect(wf).toContain('AUTOAPROVACAO: ${{ inputs.autoaprovacao }}');
    expect(wf.match(/AUTOAPROVACAO: .*/g)).toEqual(['AUTOAPROVACAO: ${{ inputs.autoaprovacao }}']);
    // Só estes segredos; nunca uma service_role da produção.
    expect([...new Set([...wf.matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1]))].sort())
      .toEqual(['PROD_CATALOG_PUBLISHABLE_KEY', 'PROD_PUBLISHER_JWT', 'STAGING_SUPABASE_SERVICE_KEY']);
  });
});
