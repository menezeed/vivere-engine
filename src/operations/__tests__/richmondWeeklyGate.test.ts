/**
 * Porta e relatório da execução semanal de Richmond (GitHub Actions). Sem BD, sem rede.
 */
import { describe, it, expect } from 'vitest';
import { buildWeeklyRunReport, preflightGate, renderWeeklyRunReport, type PreflightFile } from '../richmondWeeklyGate';
import type { RunSummary } from '../richmondWeeklyReport';
import type { StagingComparison } from '../stagingCheckpoint';

const STAGING = 'jvtcgomwbfojsttepcfc';
const PROD = 'ccpqngyupukdefaqvzgl';

const pf = (over: Partial<PreflightFile> = {}): PreflightFile => ({
  ambiente: { environment: 'staging', project_ref: STAGING, url: `https://${STAGING}.supabase.co`, formato_da_chave: 'sb_secret', ligacao_chave_projecto: 'unverified' },
  staging: { linhas: 148, runs_em_running: [], venues: { linhas: 26 } },
  falhas: [],
  ...over,
});

const cmp = (o: Partial<StagingComparison> = {}): StagingComparison => ({
  before_total: 148, after_total: 148, added: [], removed: [], status_changed: [], duplicated: [],
  pending_before: 148, pending_after: 148, eligibility_reviews_before: 1, eligibility_reviews_after: 1, ...o,
});

const resumo = (o: Partial<RunSummary> = {}): RunSummary => ({
  gerado_em: '2026-12-04T17:47:59Z', modo: 'ESCRITA EM STAGING', estado_staging: 'lido da BD', catalogo: 'não verificado',
  passos: [], fontes: [], totais: { recolhidos: 145, novos: 0, ja_em_staging: 147, duplicados_catalogo: 6, pending_review: 148 },
  alertas: [], falhou: false, fontes_pendentes: [], duplicados_catalogo_niveis: { confirmados: 0, provaveis: 0, incertos: 0, fontes_nao_verificadas: [] }, ...o,
});

describe('preflightGate', () => {
  it('staging lido com a chave, sem falhas: porta OK e ligação confirmada (mesmo com sb_secret "unverified")', () => {
    expect(preflightGate(pf())).toEqual({ ok: true, ligacao_chave_projecto: 'confirmada', falhas: [] });
  });

  it('preflight em falta: NAO_CONFIRMADA', () => {
    expect(preflightGate(null)).toMatchObject({ ok: false, ligacao_chave_projecto: 'NAO_CONFIRMADA' });
  });

  it('ref ou URL da produção: recusa e NAO_CONFIRMADA', () => {
    const g = preflightGate(pf({ ambiente: { environment: 'staging', project_ref: PROD, url: `https://${PROD}.supabase.co` } }));
    expect(g.ok).toBe(false);
    expect(g.ligacao_chave_projecto).toBe('NAO_CONFIRMADA');
    expect(g.falhas.join(' ')).toMatch(/não é o do staging/);
  });

  it('sem leitura do staging (contagens em falta): NAO_CONFIRMADA', () => {
    const g = preflightGate(pf({ staging: { runs_em_running: [] } }));
    expect(g).toMatchObject({ ok: false, ligacao_chave_projecto: 'NAO_CONFIRMADA' });
  });

  it('execução concorrente (run em "running") ou falhas do preflight: porta falha', () => {
    expect(preflightGate(pf({ staging: { linhas: 148, runs_em_running: ['u3a_richmond'], venues: { linhas: 26 } } })).falhas)
      .toEqual(['execução em curso ou interrompida: u3a_richmond']);
    expect(preflightGate(pf({ falhas: ['FALHA preflight: x'] })).ok).toBe(false);
    expect(preflightGate(pf({ ambiente: { ...pf().ambiente, environment: 'production' } })).ok).toBe(false);
  });
});

describe('buildWeeklyRunReport', () => {
  it('escrita idempotente (dados reais de 04/12): OK, 0 novos, 0 duplicados, 148 pendentes, 0 erros', () => {
    const r = buildWeeklyRunReport({ modo: 'escrita', preflight: preflightGate(pf()), resumo: resumo(), checkpoint: { cumprido: true, falhas: [], comparacao: cmp(), comparacao_venues: cmp({ before_total: 26, after_total: 26, pending_before: 26, pending_after: 26 }) } });
    expect(r).toMatchObject({ resultado: 'OK', recolhidos: 145, novos: 0, novos_sao_previsao: false, duplicados_staging: 0, pendentes: 148, venues_novos: 0, decisoes_humanas_alteradas: 0, erros: [], catalogo_verificado: false });
    const md = renderWeeklyRunReport(r);
    expect(md).toContain('**OK**');
    expect(md).toContain('| 145 | 0 | 147 | 6 (catálogo não verificado) | 0 | 148 | 0 | 0 | 0 |');
  });

  it('duplicados, decisão humana alterada ou checkpoint falhado: FALHOU com os erros', () => {
    const k = { cumprido: false, falhas: ['FALHA checkpoint: séries duplicadas: u3a_richmond/1'], comparacao: cmp({ duplicated: ['u3a_richmond/1'], status_changed: [{ key: 'u3a_richmond/2', from: 'pending_review', to: 'approved' }], eligibility_reviews_after: 2 }), comparacao_venues: cmp() };
    const r = buildWeeklyRunReport({ modo: 'escrita', preflight: preflightGate(pf()), resumo: resumo({ falhou: true, alertas: k.falhas }), checkpoint: k });
    expect(r).toMatchObject({ resultado: 'FALHOU', duplicados_staging: 1, decisoes_humanas_alteradas: 2 });
    expect(r.erros).toEqual(['FALHA checkpoint: séries duplicadas: u3a_richmond/1']);
  });

  it('escrita sem checkpoint ou sem resumo (interrompida): FALHOU', () => {
    expect(buildWeeklyRunReport({ modo: 'escrita', preflight: preflightGate(pf()), resumo: resumo(), checkpoint: null }).erros).toContain('checkpoint.json em falta');
    expect(buildWeeklyRunReport({ modo: 'escrita', preflight: preflightGate(pf()), resumo: null, checkpoint: null }).resultado).toBe('FALHOU');
  });

  it('preflight só: OK sem números de execução; preflight falhado: FALHOU com a causa', () => {
    expect(buildWeeklyRunReport({ modo: 'preflight', preflight: preflightGate(pf()), resumo: null, checkpoint: null }))
      .toMatchObject({ resultado: 'OK', novos: null, erros: [] });
    const bad = buildWeeklyRunReport({ modo: 'preflight', preflight: preflightGate(null), resumo: null, checkpoint: null });
    expect(bad).toMatchObject({ resultado: 'FALHOU', ligacao_chave_projecto: 'NAO_CONFIRMADA' });
  });

  it('simulação: novos marcados como previsão, sem checkpoint', () => {
    const r = buildWeeklyRunReport({ modo: 'simulacao', preflight: preflightGate(pf()), resumo: resumo({ modo: 'DRY-RUN', totais: { recolhidos: 145, novos: 2, ja_em_staging: 145, duplicados_catalogo: 0, pending_review: 150 } }), checkpoint: null });
    expect(r).toMatchObject({ resultado: 'OK', novos: 2, novos_sao_previsao: true, pendentes: 150 });
    expect(renderWeeklyRunReport(r)).toContain('2 (previsão)');
  });
});

describe('falha isolada de uma fonte (run #3, FiSH HTTP 403)', () => {
  it('u3a e curadoria OK, FiSH falhou: FALHOU (parcial), fonte listada, pendentes do staging inteiros', () => {
    const fontes = [
      { fonte: 'u3a_richmond', estado: 'ok' }, { fonte: 'fish_neighbourhood_care', estado: 'falhou' }, { fonte: 'greenwood_hhhvc', estado: 'ok' },
    ] as unknown as RunSummary['fontes'];
    const alerta = 'FALHA no passo fish-preview: ICS FiSH: HTTP 403 (acesso recusado pela origem)';
    const r = buildWeeklyRunReport({ modo: 'escrita', preflight: preflightGate(pf()), resumo: resumo({ fontes, falhou: true, alertas: [alerta] }), checkpoint: { cumprido: true, falhas: [], comparacao: cmp(), comparacao_venues: cmp() } });
    expect(r).toMatchObject({ resultado: 'FALHOU', fontes_com_falha: ['fish_neighbourhood_care'], novos: 0, duplicados_staging: 0, pendentes: 148, decisoes_humanas_alteradas: 0 });
    expect(r.erros).toEqual([alerta]);
    const md = renderWeeklyRunReport(r);
    expect(md).toContain('**FALHOU** (parcial: falhou fish_neighbourhood_care)');
    expect(md).not.toMatch(/\*\*OK\*\*/);
  });

  it('fonte saltada também impede OK, mesmo sem erros', () => {
    const fontes = [{ fonte: 'fish_neighbourhood_care', estado: 'saltada' }] as unknown as RunSummary['fontes'];
    expect(buildWeeklyRunReport({ modo: 'simulacao', preflight: preflightGate(pf()), resumo: resumo({ modo: 'DRY-RUN', fontes }), checkpoint: null }).resultado).toBe('FALHOU');
  });
});

describe('modo fontes disponíveis (FiSH pendente)', () => {
  it('fontes seleccionadas OK: OK_FONTES_SELECCIONADAS (nunca OK pleno) e FiSH listada como pendente', () => {
    const fontes = [{ fonte: 'u3a_richmond', estado: 'ok' }, { fonte: 'fish_neighbourhood_care', estado: 'pendente (não seleccionada)' }] as unknown as RunSummary['fontes'];
    const r = buildWeeklyRunReport({ modo: 'escrita', preflight: preflightGate(pf()), resumo: resumo({ fontes, fontes_pendentes: ['fish_neighbourhood_care'] }), checkpoint: { cumprido: true, falhas: [], comparacao: cmp(), comparacao_venues: cmp() } });
    expect(r).toMatchObject({ resultado: 'OK_FONTES_SELECCIONADAS', fontes_pendentes: ['fish_neighbourhood_care'], fontes_com_falha: [], pendentes: 148 });
    const md = renderWeeklyRunReport(r);
    expect(md).toContain('**OK_FONTES_SELECCIONADAS**');
    expect(md).toContain('**PENDENTE (não executada nesta execução):** fish_neighbourhood_care');
  });

  it('fonte seleccionada falhou com outra pendente: FALHOU', () => {
    const fontes = [{ fonte: 'u3a_richmond', estado: 'falhou' }, { fonte: 'fish_neighbourhood_care', estado: 'pendente (não seleccionada)' }] as unknown as RunSummary['fontes'];
    const r = buildWeeklyRunReport({ modo: 'simulacao', preflight: preflightGate(pf()), resumo: resumo({ modo: 'DRY-RUN', fontes, fontes_pendentes: ['fish_neighbourhood_care'], falhou: true }), checkpoint: null });
    expect(r.resultado).toBe('FALHOU');
  });
});
