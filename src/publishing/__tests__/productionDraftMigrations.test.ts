/**
 * Migrações do publicador entre projectos (0034 staging, 0035 produção; Fase C do
 * runbook): invariantes estáticas e coerência com o código que vai escrever. Sem BD.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PRODUCTION_LINK } from '../repositories/promotionLink';
import { PRODUCTION_PUBLISHER_ROLE } from '../productionPublishGates';

const ROOT = join(__dirname, '..', '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const PROD = read('db/migrations/0035_prod_papel_publicador.sql');
const PROD_RB = read('db/migrations/0035_prod_papel_publicador.rollback.sql');
const STG = read('db/migrations/0034_staging_promocao_ids_producao.sql');
const STG_RB = read('db/migrations/0034_staging_promocao_ids_producao.rollback.sql');
const active = (sql: string) => sql.split('\n').filter((l) => !/^\s*--/.test(l)).join('\n');

/** Colunas literais num `.insert({ … })` / `.update({ … })` de um repositório. */
function writtenColumns(file: string, op: 'insert' | 'update'): string[] {
  const src = read(file);
  const blocks = [...src.matchAll(new RegExp(`\\.${op}\\(\\{([\\s\\S]*?)\\}\\)`, 'g'))].map((m) => m[1]!);
  return [...new Set(blocks.flatMap((b) => [...b.matchAll(/^\s*([a-z_]+)\s*:/gm)].map((m) => m[1]!)))];
}
function granted(sql: string, op: 'insert' | 'update', table: string): string[] {
  const m = new RegExp(`grant ${op} \\(([^)]*)\\)\\s+on public\\.${table} to ${PRODUCTION_PUBLISHER_ROLE}`).exec(sql);
  return m ? m[1]!.split(',').map((c) => c.trim()) : [];
}

describe('migrações do publicador de produção (0034/0035)', () => {
  it('numeradas a seguir à 0033, com rollback; os rascunhos deixaram de existir', () => {
    const numbered = readdirSync(join(ROOT, 'db', 'migrations'));
    for (const f of ['0034_staging_promocao_ids_producao', '0035_prod_papel_publicador']) {
      expect(numbered).toContain(`${f}.sql`);
      expect(numbered).toContain(`${f}.rollback.sql`);
    }
    expect(existsSync(join(ROOT, 'docs', 'operacao', 'rascunhos'))).toBe(false);
  });

  it('0035 aborta antes de alterar se o papel já existir ou a 0032 não estiver aplicada', () => {
    const sql = active(PROD);
    const guard = sql.indexOf('$pre$');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(sql.indexOf('create role'));
    expect(sql).toMatch(/rolname = 'vivere_engine_publisher'/);
    expect(sql).toContain("not like 'vivere:0032 aplicada %'");
  });

  it('papel mínimo: sem DELETE/TRUNCATE, sem LOGIN, nada para anon/authenticated/service_role', () => {
    const sql = active(PROD);
    expect(sql).toContain(`create role ${PRODUCTION_PUBLISHER_ROLE} nologin noinherit;`);
    expect(sql).not.toMatch(/grant[^;]*(delete|truncate|all)/i);
    expect(sql).not.toMatch(/to (anon|authenticated|service_role|public)\b/i);
    expect(sql).not.toMatch(/drop table|alter table|delete from/i);
    // Rollback completo e simétrico, em ficheiro próprio.
    expect(active(PROD_RB)).toMatch(/drop role vivere_engine_publisher;/);
    expect((active(PROD_RB).match(/drop policy "Engine/g) ?? []).length).toBe((sql.match(/create policy "Engine/g) ?? []).length);
  });

  it('o PostgREST consegue assumir o papel (pertença do authenticator), com rollback simétrico', () => {
    // Sem isto, o JWT com role = vivere_engine_publisher é recusado no SET ROLE e nada corre.
    expect(active(PROD)).toContain(`grant ${PRODUCTION_PUBLISHER_ROLE} to authenticator;`);
    expect(active(PROD_RB)).toContain(`revoke ${PRODUCTION_PUBLISHER_ROLE} from authenticator;`);
    // O papel continua sem herança nem login: só o PostgREST o assume, por pedido.
    expect(active(PROD)).not.toMatch(/grant [a-z_]+ to vivere_engine_publisher|create role[^;]*\blogin\b(?!.*nologin)/i);
  });

  it('as colunas concedidas cobrem exactamente o que os repositórios escrevem', () => {
    const sql = active(PROD);
    const cases: Array<[string, 'activities' | 'venues']> = [
      ['src/publishing/repositories/impl/PublicActivityRepository.ts', 'activities'],
      ['src/publishing/repositories/impl/PublicVenueRepository.ts', 'venues'],
    ];
    for (const [file, table] of cases) {
      for (const op of ['insert', 'update'] as const) {
        const code = writtenColumns(file, op).filter((c) => !c.startsWith('promoted_'));
        expect(code).toEqual(expect.arrayContaining(['engine_status', 'last_published_at']));
        if (op === 'insert') expect(code).toEqual(expect.arrayContaining(['source_key', 'product_key']));
        expect(granted(sql, op, table).sort(), `${table} ${op}`).toEqual(expect.arrayContaining(code.sort()));
      }
    }
  });

  it('staging: as colunas sem FK são as de PRODUCTION_LINK, e as da 0016 não são tocadas', () => {
    const sql = active(STG);
    expect(sql).toContain(`add column if not exists ${PRODUCTION_LINK.activity} uuid`);
    expect(sql).toContain(`add column if not exists ${PRODUCTION_LINK.venue} uuid`);
    expect(sql).not.toMatch(/references|constraint|promoted_activity_id\b|promoted_venue_id\b/i);
    expect(active(STG_RB)).toContain(`drop column if exists ${PRODUCTION_LINK.activity}`);
    expect(active(STG_RB)).toContain(`drop column if exists ${PRODUCTION_LINK.venue}`);
    expect(active(STG_RB)).not.toMatch(/promoted_activity_id\b|promoted_venue_id\b/);
  });
});
