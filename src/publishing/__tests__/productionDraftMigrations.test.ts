/**
 * Rascunhos de migração do publicador de produção (NÃO aplicados): invariantes
 * estáticas e coerência com o código que vai escrever. Sem BD.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PRODUCTION_LINK } from '../repositories/promotionLink';
import { PRODUCTION_PUBLISHER_ROLE } from '../productionPublishGates';

const ROOT = join(__dirname, '..', '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const PROD = read('docs/operacao/rascunhos/PROD-papel-publicador.RASCUNHO.sql');
const STG = read('docs/operacao/rascunhos/STAGING-ligacao-promocao-entre-projectos.RASCUNHO.sql');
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

describe('rascunhos do publicador de produção', () => {
  it('ficam fora de db/migrations (não entram na sequência aplicável)', () => {
    const numbered = readdirSync(join(ROOT, 'db', 'migrations'));
    expect(numbered.some((f) => /RASCUNHO|publicador|promocao/i.test(f))).toBe(false);
    expect(existsSync(join(ROOT, 'db', 'migrations', '0032_prod_least_privilege_catalog_favorites.rollback.sql'))).toBe(true);
  });

  it('papel mínimo: sem DELETE/TRUNCATE, sem LOGIN, nada para anon/authenticated/service_role', () => {
    const sql = active(PROD);
    expect(sql).toContain(`create role ${PRODUCTION_PUBLISHER_ROLE} nologin noinherit;`);
    expect(sql).not.toMatch(/grant[^;]*(delete|truncate|all)/i);
    expect(sql).not.toMatch(/to (anon|authenticated|service_role|public)\b/i);
    expect(sql).not.toMatch(/drop table|alter table|delete from/i);
    // Rollback completo presente (comentado) e simétrico.
    expect(PROD).toMatch(/-- drop role vivere_engine_publisher;/);
  });

  it('o PostgREST consegue assumir o papel (pertença do authenticator), com rollback simétrico', () => {
    // Sem isto, o JWT com role = vivere_engine_publisher é recusado no SET ROLE e nada corre.
    expect(active(PROD)).toContain(`grant ${PRODUCTION_PUBLISHER_ROLE} to authenticator;`);
    expect(PROD).toContain(`-- revoke ${PRODUCTION_PUBLISHER_ROLE} from authenticator;`);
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
  });
});
