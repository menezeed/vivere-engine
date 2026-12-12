/**
 * Caminho de escrita na PRODUÇÃO: gates objectivos (ACTIVADO na Fase E do
 * RUNBOOK-PRODUCAO-RICHMOND, por PR autorizado pelo PO).
 *
 * Este módulo NÃO escreve, não cria clientes e não faz pedidos de rede. O único
 * comando que o usa é scripts/publish-production.ts, só no workflow manual
 * publish-production.yml (Environment `production`, com aprovação humana);
 * publish.ts continua a usar só o staging pelo envGuard. Toda a publicação em
 * produção tem de passar TODOS os gates abaixo, avaliados em conjunto e a falhar fechado.
 *
 * Segregação de permissões (desenho em docs/operacao/RICHMOND-PRODUCAO-PRONTIDAO.md §8):
 *   - LEITURA da fila revista: staging (envGuard actual, inalterado);
 *   - ESCRITA no catálogo: papel mínimo `vivere_engine_publisher` na produção
 *     (migração 0035, aplicada a 06/12/2026), nunca service_role;
 *   - quem aprova a execução (aprovador do Environment `production`) não é quem a
 *     dispara. Única excepção: o administrador único (SINGLE_ADMIN_LOGIN) pode
 *     disparar e aprovar, só com a frase SELF_APPROVAL_PHRASE escrita à mão na
 *     execução; continua a exigir a aprovação registada no Environment e todos os
 *     outros gates.
 *
 * Desactivar: PRODUCTION_PUBLISH_ENABLED = false, por PR. Uma variável de
 * ambiente nunca o activa nem desactiva.
 */
import { SUPABASE_PROJECT_REFS, supabaseUrlFor } from '../config/environments.js';
import { PRODUCT_TIME_ZONES } from './productTimeZones.js';

/** Interruptor de código. Só um PR autorizado o muda; nenhum env o sobrepõe. */
export const PRODUCTION_PUBLISH_ENABLED: boolean = true;

/** Papel Postgres mínimo previsto para a escrita do Engine na produção. */
export const PRODUCTION_PUBLISHER_ROLE = 'vivere_engine_publisher';

/** Tecto da primeira publicação num produto (gate 5). */
export const FIRST_PUBLICATION_LIMIT = 1;

export const MAX_BACKUP_AGE_HOURS = 24;

/** Única conta que pode disparar e aprovar a mesma execução (o Vivere tem um só administrador). */
export const SINGLE_ADMIN_LOGIN = 'menezeed';
/** Autorização manual explícita da auto-aprovação; nunca tem valor por omissão. */
export const SELF_APPROVAL_PHRASE = 'AUTORIZO PUBLICAR COMO ADMINISTRADOR UNICO';

export interface PreviewItem {
  readonly stagingId: string;
  readonly productKey: string;
  readonly proposalStatus: string;
  readonly eligibility: string | null;
  readonly venueHasCoordinates: boolean;
}

export interface ProductionPublishGateInput {
  readonly productKey: string;
  /** Gate 1: commit em execução está na main e o CI desse commit está verde (não skipped). */
  readonly ci: { readonly onMain: boolean; readonly conclusion: 'success' | 'failure' | 'skipped' | 'cancelled' | 'pending' };
  /** Gate 2: último run semanal. */
  readonly weeklyRun: {
    readonly resultado: 'OK' | 'OK_FONTES_SELECCIONADAS' | 'FALHOU';
    /** null ou 'não verificado' = catálogo não verificado. */
    readonly catalogo: string | null;
    readonly confirmadosEntrePromovidas: number | null;
  };
  /** Gate 3: backup verificado da produção. */
  readonly backup: { readonly verified: boolean; readonly takenAt: Date | null };
  /** Gate 4: --preview (só leitura) e o número que o PO espera. */
  readonly preview: readonly PreviewItem[];
  readonly expectedCountByPO: number | null;
  /** Gate 5: limite da execução e se é a primeira publicação do produto. */
  readonly firstPublication: boolean;
  readonly maxActivities: number;
  /** Segregação: quem aprovou o Environment `production` e quem disparou. */
  readonly approvedBy: string | null;
  readonly triggeredBy: string;
  /** Frase escrita à mão por quem dispara; só conta se for exactamente SELF_APPROVAL_PHRASE. */
  readonly selfApprovalAck: string | null;
  /** Alvo: só nomes/URLs, nunca valores de chaves. */
  readonly readUrl: string;
  readonly writeUrl: string;
  /** Role declarado no JWT da credencial de escrita (lido sem a imprimir). */
  readonly writeRole: string | null;
  readonly now: Date;
}

export interface GateResult {
  readonly ok: boolean;
  readonly falhas: readonly string[];
}

/** Avalia todos os gates e devolve TODAS as falhas (não pára na primeira). */
export function evaluateProductionPublishGates(i: ProductionPublishGateInput): GateResult {
  const f: string[] = [];

  if (!PRODUCTION_PUBLISH_ENABLED) f.push('desactivado: PRODUCTION_PUBLISH_ENABLED = false (exige PR autorizado pelo PO)');
  if (!(i.productKey in PRODUCT_TIME_ZONES)) f.push(`produto ${i.productKey} sem fuso definido (U8)`);

  // Gate 1 — CI skipped NÃO é aprovado.
  if (!i.ci.onMain) f.push('gate 1: o commit não está na main');
  if (i.ci.conclusion !== 'success') f.push(`gate 1: CI ${i.ci.conclusion} (só success conta)`);

  // Gate 2
  if (i.weeklyRun.resultado === 'FALHOU') f.push('gate 2: último run semanal FALHOU');
  if (i.weeklyRun.catalogo === null || i.weeklyRun.catalogo === 'não verificado') f.push('gate 2: catálogo publicado NÃO VERIFICADO no último run');
  if (i.weeklyRun.confirmadosEntrePromovidas === null) f.push('gate 2: duplicados confirmados entre as promovidas desconhecidos');
  else if (i.weeklyRun.confirmadosEntrePromovidas > 0) f.push(`gate 2: ${i.weeklyRun.confirmadosEntrePromovidas} duplicado(s) confirmado(s) entre as promovidas`);

  // Gate 3
  if (!i.backup.verified || i.backup.takenAt === null) f.push('gate 3: sem backup verificado da produção');
  else {
    const ageH = (i.now.getTime() - i.backup.takenAt.getTime()) / 3_600_000;
    if (ageH < 0 || ageH > MAX_BACKUP_AGE_HOURS) f.push(`gate 3: backup com ${ageH.toFixed(1)} h (máximo ${MAX_BACKUP_AGE_HOURS} h)`);
  }

  // Gate 4 — só decisões humanas: promoted + confirmed_60plus + coordenadas.
  if (i.preview.length === 0) f.push('gate 4: pré-visualização vazia');
  for (const p of i.preview) {
    if (p.productKey !== i.productKey) f.push(`gate 4: ${p.stagingId} é de outro produto (${p.productKey})`);
    if (p.proposalStatus !== 'promoted') f.push(`gate 4: ${p.stagingId} não está promoted (${p.proposalStatus}); nunca se publica sem decisão humana`);
    if (p.eligibility !== 'confirmed_60plus') f.push(`gate 4: ${p.stagingId} sem confirmed_60plus`);
    if (!p.venueHasCoordinates) f.push(`gate 4: ${p.stagingId} com venue sem coordenadas`);
  }
  if (i.expectedCountByPO === null) f.push('gate 4: número esperado pelo PO em falta');
  else if (i.expectedCountByPO !== i.preview.length) f.push(`gate 4: pré-visualização com ${i.preview.length}, PO espera ${i.expectedCountByPO}`);

  // Gate 5
  if (!Number.isInteger(i.maxActivities) || i.maxActivities < 1) f.push('gate 5: limite de actividades inválido');
  if (i.firstPublication && i.maxActivities > FIRST_PUBLICATION_LIMIT) f.push(`gate 5: primeira publicação limitada a ${FIRST_PUBLICATION_LIMIT} actividade`);
  if (i.preview.length > i.maxActivities) f.push(`gate 5: ${i.preview.length} na pré-visualização acima do limite ${i.maxActivities}`);

  // Segregação de funções
  if (!i.approvedBy) f.push('segregação: sem aprovador humano registado');
  else if (i.approvedBy === i.triggeredBy) {
    if (i.selfApprovalAck !== SELF_APPROVAL_PHRASE) f.push('segregação: quem aprova não pode ser quem dispara');
    else if (i.approvedBy !== SINGLE_ADMIN_LOGIN) f.push(`segregação: auto-aprovação só para o administrador único (${SINGLE_ADMIN_LOGIN})`);
  }

  // Alvo: lê do staging, escreve na produção, com o papel mínimo.
  if (i.readUrl !== supabaseUrlFor('staging')) f.push('alvo: a leitura da fila revista tem de ser o staging');
  if (i.writeUrl !== supabaseUrlFor('production')) f.push('alvo: a escrita tem de ser o projecto de produção');
  if (i.writeRole === 'service_role') f.push('credencial: service_role recusada; usar o papel mínimo');
  else if (i.writeRole !== PRODUCTION_PUBLISHER_ROLE) f.push(`credencial: role tem de ser ${PRODUCTION_PUBLISHER_ROLE}`);

  return { ok: f.length === 0, falhas: f };
}

/** Lê só a claim `role` de um JWT, sem validar assinatura nem devolver o token. */
export function jwtRoleClaim(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const claims = JSON.parse(Buffer.from(parts[1] ?? '', 'base64url').toString('utf8')) as Record<string, unknown>;
    if (claims['ref'] !== SUPABASE_PROJECT_REFS.production) return null;
    return typeof claims['role'] === 'string' ? claims['role'] : null;
  } catch {
    return null;
  }
}
