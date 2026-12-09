/**
 * Relatório por execução da recolha semanal de Richmond: contagens por
 * fonte, pending_review, Age UK bloqueada e alertas que fazem falhar.
 */
import { describe, it, expect } from 'vitest';
import { buildRunSummary, renderRunSummaryMarkdown, blockingDuplicateCount, type SummaryInput, type StepResult } from '../richmondWeeklyReport';
import { parseStagingSnapshot, stagedIdsForSource, statusCountsBySource } from '../../persistence/stagingSnapshot';

const OK: StepResult[] = (['u3a', 'fish-preview', 'fish', 'curadoria'] as const).map((step) => ({ step, status: 'ok', exit_code: 0 }));

const SNAPSHOT = [
  'source_key,source_item_id,proposal_status',
  'u3a_richmond,group:1,pending_review',
  'u3a_richmond,group:2,pending_review',
  'u3a_richmond,group:3,rejected',
  'fish_neighbourhood_care,series:a:mon:1000,pending_review',
  'greenwood_hhhvc,series:g:thu:1415,pending_review',
].join('\r\n');

function input(over: Partial<SummaryInput> = {}): SummaryInput {
  return {
    now: '2026-12-04T00:00:00Z', apply: false, steps: OK,
    u3a: {
      dry_run: true,
      activity_summary: { rawItemsCollected: 3, stagedItems: 1, skippedExistingItems: 2, rawItemsErrored: 4 },
      catalog_duplicates: [{ nivel: 'confirmado', novo_id: 'group:9' }, { nivel: 'so_titulo', novo_id: 'group:8' }],
      activities: [{ source_item_id: 'group:1' }, { source_item_id: 'group:2' }, { source_item_id: 'group:9' }],
    },
    fish: {
      escrita_efetuada: false, linhas_gravadas: 0,
      contagens: { series_no_snapshot: 5, fundidas: 1, fora_da_insercao: 1, a_inserir: 1, ja_existentes_saltadas: 1,
        proposta_elegibilidade: { likely_suitable: 2 }, duplicados_catalogo_publicado: 1, retidas_por_duplicar_catalogo: 1 },
      duplicados_em_staging_apos_escrita: [],
    },
    curated: {
      linhas_gravadas: 0, proposta_elegibilidade: { confirmed_60plus: 1 }, catalogo_publicado: { linhas: 10 },
      duplicados_catalogo_publicado: [], retidas_por_duplicar_catalogo: [], fora_da_insercao: [],
      por_fonte: { greenwood_hhhvc: { a_inserir: 0, ja_existentes_saltadas: 1, resultado_escrita: null } },
      duplicados_em_staging_apos_escrita: [],
    },
    u3aAudit: new Map([['group:1', 'likely_suitable'], ['group:2', 'unclear']]),
    blockedOrganisations: ['age_uk_richmond'],
    staging: parseStagingSnapshot(SNAPSHOT), stagingLabel: 'instantâneo', catalogLabel: 'inventario.csv',
    ...over,
  };
}

describe('instantâneo do staging', () => {
  it('lê o CSV e conta por fonte e estado', () => {
    const rows = parseStagingSnapshot(SNAPSHOT);
    expect(rows).toHaveLength(5);
    expect([...stagedIdsForSource(rows, 'u3a_richmond')]).toEqual(['group:1', 'group:2', 'group:3']);
    expect(statusCountsBySource(rows)).toEqual({
      u3a_richmond: { pending_review: 2, rejected: 1 }, fish_neighbourhood_care: { pending_review: 1 }, greenwood_hhhvc: { pending_review: 1 },
    });
  });

  it('recusa cabeçalho errado, linhas mal formadas e estados desconhecidos', () => {
    expect(() => parseStagingSnapshot('a,b,c\nx,y,z')).toThrow(/cabeçalho/);
    expect(() => parseStagingSnapshot('source_key,source_item_id,proposal_status\nu3a_richmond,group:1')).toThrow(/linha 2 mal formada/);
    expect(() => parseStagingSnapshot('source_key,source_item_id,proposal_status\nu3a_richmond,group:1,published')).toThrow(/estado desconhecido/);
    expect(() => parseStagingSnapshot('')).toThrow(/vazio/);
  });
});

describe('buildRunSummary', () => {
  it('simulação: uma linha por fonte, novos como previsão, pending_review = instantâneo + novos', () => {
    const s = buildRunSummary(input());
    const by = Object.fromEntries(s.fontes.map((f) => [f.fonte, f]));
    expect(by['u3a_richmond']).toMatchObject({
      recolhidos: 3, novos: 1, novos_sao_previsao: true, ja_em_staging: 2, duplicados_catalogo: 1, excluidos: 4, pending_review: 3,
      elegibilidade: { likely_suitable: 1, unclear: 1, sem_auditoria: 1 },
    });
    // 5 recolhidas = 1 nova + 1 já em staging + 1 retida + 2 excluídas (fora de âmbito + fundida)
    expect(by['fish_neighbourhood_care']).toMatchObject({ recolhidos: 5, novos: 1, ja_em_staging: 1, retidos_por_catalogo: 1, excluidos: 2, pending_review: 2 });
    expect(by['greenwood_hhhvc']).toMatchObject({ novos: 0, ja_em_staging: 1, pending_review: 1 });
    expect(by['age_uk_richmond']).toMatchObject({ estado: 'bloqueada (termos)', novos: 0 });
    expect(s.totais).toMatchObject({ novos: 2, pending_review: 6 });
    expect(s.falhou).toBe(false);
    expect(s.alertas).toEqual([]);
  });

  it('escrita: pending_review é o estado lido depois (sem somar), novos = gravados', () => {
    const s = buildRunSummary(input({ apply: true }));
    expect(s.modo).toBe('ESCRITA EM STAGING');
    expect(s.fontes.find((f) => f.fonte === 'u3a_richmond')).toMatchObject({ pending_review: 2, novos_sao_previsao: false });
    expect(s.fontes.find((f) => f.fonte === 'fish_neighbourhood_care')).toMatchObject({ novos: 0, pending_review: 1 });
  });

  it('duplicados em staging depois da escrita fazem falhar', () => {
    const base = input({ apply: true });
    const s = buildRunSummary({ ...base, fish: { ...base.fish!, duplicados_em_staging_apos_escrita: ['series:a:mon:1000'] } });
    expect(s.falhou).toBe(true);
    expect(s.alertas[0]).toMatch(/^FALHA fish: duplicados/);
  });

  it('passo falhado: a fonte aparece como falhou e a execução falha; FiSH saltada se o preview falhar', () => {
    const steps: StepResult[] = [
      { step: 'u3a', status: 'falhou', exit_code: 1, error: 'RECUSA: já existe um ingestion_run "running"' },
      { step: 'fish-preview', status: 'falhou', exit_code: 1, error: 'HTTP 503' },
      { step: 'fish', status: 'saltado', exit_code: null, error: 'preview-fish falhou' },
      { step: 'curadoria', status: 'ok', exit_code: 0 },
    ];
    const s = buildRunSummary(input({ steps, u3a: null, fish: null }));
    expect(s.fontes.find((f) => f.fonte === 'u3a_richmond')?.estado).toBe('falhou');
    expect(s.fontes.find((f) => f.fonte === 'fish_neighbourhood_care')?.estado).toBe('falhou');
    expect(s.falhou).toBe(true);
    expect(s.alertas).toEqual(expect.arrayContaining([expect.stringContaining('u3a: RECUSA'), expect.stringContaining('fish-preview: HTTP 503')]));
  });

  it('FiSH com HTTP 403 na escrita: as outras fontes correm, FiSH falhou e o pending_review já em staging continua no total', () => {
    const steps: StepResult[] = [
      { step: 'u3a', status: 'ok', exit_code: 0 },
      { step: 'fish-preview', status: 'falhou', exit_code: 1, error: 'ICS FiSH: HTTP 403 (acesso recusado pela origem)' },
      { step: 'fish', status: 'saltado', exit_code: null, error: 'preview-fish falhou' },
      { step: 'curadoria', status: 'ok', exit_code: 0 },
    ];
    const full = buildRunSummary(input({ apply: true }));
    const s = buildRunSummary(input({ apply: true, steps, fish: null }));
    expect(s.fontes.find((f) => f.fonte === 'u3a_richmond')?.estado).toBe('ok');
    expect(s.fontes.find((f) => f.fonte === 'fish_neighbourhood_care')).toMatchObject({ estado: 'falhou', novos: null, pending_review: 1 });
    expect(s.totais.pending_review).toBe(full.totais.pending_review);
    expect(s.falhou).toBe(true);
    expect(s.alertas).toContainEqual(expect.stringContaining('fish-preview: ICS FiSH: HTTP 403'));
  });

  it('--fontes=disponiveis: FiSH pendente (não falhou, não ok), total de pending_review inteiro, resultado só para as seleccionadas', () => {
    const steps: StepResult[] = [
      { step: 'u3a', status: 'ok', exit_code: 0 },
      { step: 'fish-preview', status: 'excluido', exit_code: null, error: 'não seleccionada' },
      { step: 'fish', status: 'excluido', exit_code: null, error: 'não seleccionada' },
      { step: 'curadoria', status: 'ok', exit_code: 0 },
    ];
    const full = buildRunSummary(input({ apply: true }));
    const s = buildRunSummary(input({ apply: true, steps, fish: null }));
    expect(s.fontes.find((f) => f.fonte === 'fish_neighbourhood_care')).toMatchObject({ estado: 'pendente (não seleccionada)', novos: null, pending_review: 1 });
    expect(s.totais.pending_review).toBe(full.totais.pending_review);
    expect(s.falhou).toBe(false);
    expect(s.fontes_pendentes).toEqual(['fish_neighbourhood_care']);
    expect(s.alertas).toContainEqual(expect.stringMatching(/^PENDENTE: fish_neighbourhood_care/));
    expect(renderRunSummaryMarkdown(s)).toContain('OK só para as fontes seleccionadas; PENDENTE: fish_neighbourhood_care');
  });

  it('--fontes=fish: u3a e curadoria pendentes, o pending_review delas continua no total', () => {
    const steps: StepResult[] = [
      { step: 'u3a', status: 'excluido', exit_code: null }, { step: 'fish-preview', status: 'ok', exit_code: 0 },
      { step: 'fish', status: 'ok', exit_code: 0 }, { step: 'curadoria', status: 'excluido', exit_code: null },
    ];
    const full = buildRunSummary(input({ apply: true }));
    const s = buildRunSummary(input({ apply: true, steps, u3a: null, curated: null }));
    expect(s.fontes_pendentes).toEqual(['u3a_richmond', 'curadoria']);
    expect(s.totais.pending_review).toBe(full.totais.pending_review);
    expect(s.falhou).toBe(false);
  });

  it('sem instantâneo nem catálogo: pending_review desconhecido e avisos (não falha)', () => {
    const base = input();
    const s = buildRunSummary({ ...base, staging: null, catalogLabel: null,
      u3a: { ...base.u3a!, activity_summary: { rawItemsCollected: 3, stagedItems: 3, rawItemsErrored: 0 } } });
    expect(s.totais.pending_review).toBeNull();
    expect(s.alertas).toEqual(expect.arrayContaining([expect.stringContaining('u3a: estado do staging não verificado'), expect.stringContaining('catálogo publicado não verificado')]));
    expect(s.falhou).toBe(false);
  });

  it('duplicados do catálogo: só confirmado/provável, por série distinta', () => {
    expect(blockingDuplicateCount([{ nivel: 'confirmado', novo_id: 'a' }, { nivel: 'provavel', novo_id: 'a' }, { nivel: 'so_titulo', novo_id: 'b' }])).toBe(1);
  });

  it('Markdown: tabela por fonte e nota de que nada foi publicado', () => {
    const md = renderRunSummaryMarkdown(buildRunSummary(input()));
    expect(md).toContain('| u3a_richmond | ok | 3 | 1 | 2 | 1 |');
    expect(md).toContain('| age_uk_richmond | bloqueada (termos) |');
    expect(md).toContain('Nada foi aprovado, promovido ou publicado.');
  });
});

describe('catalogDuplicateLevels (relatório semanal)', () => {
  it('melhor nível por candidato; fontes sem catálogo ficam "não verificadas"', async () => {
    const { catalogDuplicateLevels } = await import('../richmondWeeklyReport');
    const r = catalogDuplicateLevels([
      { fonte: 'u3a_richmond', lines: [{ nivel: 'provavel', novo_id: 'a' }, { nivel: 'confirmado', novo_id: 'a' }, { nivel: 'so_titulo', novo_id: 'b' }] },
      { fonte: 'curadoria', lines: [{ nivel: 'provavel', novo_id: 'c' }] },
      { fonte: 'fish_neighbourhood_care', lines: null },
    ]);
    expect(r).toEqual({ confirmados: 1, provaveis: 1, incertos: 1, fontes_nao_verificadas: ['fish_neighbourhood_care'] });
  });

  it('o resumo inclui a linha do catálogo (sinalização, nunca rejeição)', () => {
    const md = renderRunSummaryMarkdown(buildRunSummary(input()));
    expect(md).toMatch(/Catálogo publicado \(candidatos sinalizados para revisão humana; nada é apagado nem rejeitado\): confirmados \d+, prováveis \d+, incertos \d+/);
  });
});

describe('mudanças na fonte (u3a, só reporte)', () => {
  it('itens existentes mudados → alerta informativo com exemplos; a execução NÃO falha por isso', () => {
    const base = input();
    const s = buildRunSummary(input({
      u3a: { ...base.u3a!, activity_summary: { ...base.u3a!.activity_summary, changedAtSourceItems: 2,
        changedAtSource: [{ source_item_id: 'group:1', fields: ['horário (texto)'] }, { source_item_id: 'group:2', fields: ['local', 'data de modificação'] }] } },
    }));
    const a = s.alertas.find((x) => x.startsWith('MUDANÇAS NA FONTE'));
    expect(a).toBe('MUDANÇAS NA FONTE u3a: 2 actividade(s) já em staging mudaram e NÃO foram actualizadas; rever: group:1 (horário (texto)); group:2 (local, data de modificação)');
    expect(s.falhou).toBe(buildRunSummary(input()).falhou);
    expect(renderRunSummaryMarkdown(s)).toContain('- MUDANÇAS NA FONTE u3a: 2');
  });
  it('pendentes que a fonte já não traz → alerta informativo (não FALHA); nada é rejeitado', () => {
    const base = input();
    const s = buildRunSummary(input({
      u3a: { ...base.u3a!, activity_summary: { ...base.u3a!.activity_summary,
        missingAtSource: { gone: 1, excluded: 1, examples: [{ source_item_id: 'group:9', reason: 'removida da fonte' }, { source_item_id: 'group:7', reason: 'inactive_group' }] } } },
    }));
    const a = s.alertas.find((x) => x.startsWith('JÁ NÃO ESTÃO NA FONTE'));
    expect(a).toBe('JÁ NÃO ESTÃO NA FONTE u3a: 1 pendente(s) removida(s) e 1 agora excluída(s) pelo colector; NÃO foram rejeitadas (decisão humana): group:9 (removida da fonte); group:7 (inactive_group)');
    expect(s.falhou).toBe(buildRunSummary(input()).falhou);
    const none = buildRunSummary(input({ u3a: { ...base.u3a!, activity_summary: { ...base.u3a!.activity_summary, missingAtSource: { gone: 0, excluded: 0, examples: [] } } } }));
    expect(none.alertas.some((x) => x.startsWith('JÁ NÃO ESTÃO'))).toBe(false);
  });
  it('sem mudanças ou não verificado → sem alerta', () => {
    expect(buildRunSummary(input()).alertas.some((x) => x.startsWith('MUDANÇAS'))).toBe(false);
  });
});
