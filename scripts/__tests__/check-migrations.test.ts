import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error — módulo .mjs sem tipos
import { checkMigrations, sha256Lf } from '../check-migrations.mjs';

function dirWith(files: Record<string, string>) {
  const d = mkdtempSync(join(tmpdir(), 'mig-'));
  for (const [f, c] of Object.entries(files)) writeFileSync(join(d, f), c);
  return d;
}

const ok = {
  '0000_a.sql': 'select 1;\n', '0000_a.rollback.sql': 'select 0;\n',
  '0001_b.sql': 'select 2;\r\n', '0001_b.rollback.sql': 'select 0;\n',
};

describe('check-migrations', () => {
  it('aceita cadeia válida com manifesto (CRLF normalizado)', () => {
    const d = dirWith({ ...ok, 'APPLIED.sha256': `# c\n${sha256Lf('select 2;\n')}  0001_b.sql  staging\n` });
    expect(checkMigrations(d)).toEqual([]);
    rmSync(d, { recursive: true });
  });
  it('detecta migração aplicada alterada', () => {
    const d = dirWith({ ...ok, 'APPLIED.sha256': `${sha256Lf('outra coisa\n')}  0001_b.sql\n` });
    expect(checkMigrations(d).join()).toMatch(/aplicada foi alterada: 0001_b\.sql/);
    rmSync(d, { recursive: true });
  });
  it('detecta rollback em falta, número repetido, buraco e nome inválido', () => {
    const d = dirWith({
      '0000_a.sql': '', '0000_a.rollback.sql': '',
      '0002_c.sql': '', '0002_d.sql': '', '0002_d.rollback.sql': '',
      'x.sql': '', 'APPLIED.sha256': '',
    });
    const p = checkMigrations(d).join('\n');
    expect(p).toMatch(/número repetido 0002/);
    expect(p).toMatch(/buraco/);
    expect(p).toMatch(/nome inválido: x\.sql/);
    expect(p).toMatch(/sem rollback: 0002_c/);
    rmSync(d, { recursive: true });
  });
  it('exige o manifesto', () => {
    const d = dirWith(ok);
    expect(checkMigrations(d)).toContain('APPLIED.sha256 em falta');
    rmSync(d, { recursive: true });
  });
  it('migração transitória exige a revogação diferida, posterior', () => {
    const t = '-- REVOGAÇÃO DEFINITIVA: 0002_rev.sql.\nselect 1;\n';
    const good = dirWith({ ...ok, '0001_b.sql': t, '0002_rev.sql': '', '0002_rev.rollback.sql': '', 'APPLIED.sha256': '' });
    expect(checkMigrations(good)).toEqual([]);
    rmSync(good, { recursive: true });
    const missing = dirWith({ ...ok, '0001_b.sql': t, 'APPLIED.sha256': '' });
    expect(checkMigrations(missing).join()).toMatch(/transitória mas a revogação 0002_rev\.sql não existe/);
    rmSync(missing, { recursive: true });
    const before = dirWith({ ...ok, '0001_b.sql': '-- REVOGAÇÃO DEFINITIVA: 0000_a.sql\n', 'APPLIED.sha256': '' });
    expect(checkMigrations(before).join()).toMatch(/tem de vir depois/);
    rmSync(before, { recursive: true });
  });
  describe('números reservados noutro branch (RESERVED)', () => {
    // Limpeza sem remoção recursiva: apaga só os ficheiros criados e a pasta vazia.
    function clean(d: string, files: Record<string, string>) {
      for (const f of Object.keys(files)) unlinkSync(join(d, f));
      rmdirSync(d);
    }
    const chain = {
      '0000_a.sql': '', '0000_a.rollback.sql': '',
      '0002_c.sql': '', '0002_c.rollback.sql': '', 'APPLIED.sha256': '',
    };

    it('sem reserva: o buraco 0001 falha (comportamento anterior)', () => {
      const d = dirWith(chain);
      expect(checkMigrations(d).join()).toMatch(/buraco: esperado 0001, encontrado 0002/);
      clean(d, chain);
    });
    it('reserva explícita preenche o buraco', () => {
      const files = { ...chain, RESERVED: '# c\n0001  fix/x (PR #1): proposta\n' };
      const d = dirWith(files);
      expect(checkMigrations(d)).toEqual([]);
      clean(d, files);
    });
    it('reserva obsoleta (a migração já existe nesta cadeia) falha', () => {
      const files = { ...chain, '0001_b.sql': '', '0001_b.rollback.sql': '', RESERVED: '0001  fix/x (PR #1)\n' };
      const d = dirWith(files);
      expect(checkMigrations(d).join()).toMatch(/reserva obsoleta 0001 .*0001_b\.sql já existe/);
      clean(d, files);
    });
    it('reserva acima da última migração falha (não preenche buraco)', () => {
      const files = { ...chain, RESERVED: '0001  fix/x\n0009  fix/y\n' };
      const d = dirWith(files);
      expect(checkMigrations(d).join()).toMatch(/reserva 0009 .*acima da última migração/);
      clean(d, files);
    });
    it('linha inválida ou número repetido em RESERVED falha', () => {
      const files = { ...chain, RESERVED: '0001  fix/x\n0001  fix/z\nabc\n' };
      const d = dirWith(files);
      const p = checkMigrations(d).join('\n');
      expect(p).toMatch(/RESERVED: número repetido 0001/);
      expect(p).toMatch(/RESERVED: linha inválida: abc/);
      clean(d, files);
    });
    it('a reserva não afecta a verificação das migrações aplicadas (congeladas)', () => {
      const files = { ...chain, RESERVED: '0001  fix/x\n', 'APPLIED.sha256': `${sha256Lf('outra\n')}  0002_c.sql  staging\n` };
      const d = dirWith(files);
      expect(checkMigrations(d).join()).toMatch(/aplicada foi alterada: 0002_c\.sql/);
      clean(d, files);
    });
  });

  it('a cadeia real do repositório passa', () => {
    expect(checkMigrations(fileURLToPath(new URL('../../db/migrations', import.meta.url)))).toEqual([]);
  });
});
