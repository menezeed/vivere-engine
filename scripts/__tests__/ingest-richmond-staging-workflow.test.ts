/**
 * Invariantes do workflow semanal de Richmond (.github/workflows/ingest-richmond-staging.yml).
 * Verificação textual (sem dependência de YAML): só staging, agendamento
 * desactivado, sem concorrência, segredos nunca impressos nem interpolados em scripts.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const wf = readFileSync(join(__dirname, '..', '..', '.github', 'workflows', 'ingest-richmond-staging.yml'), 'utf8').replace(/\r\n/g, '\n'); // CRLF em checkouts Windows
const active = wf.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

describe('workflow semanal de Richmond', () => {
  it('agendamento: só os dois disparos de segunda (07:17 e 08:17 UTC) e execução manual', () => {
    expect(active).toMatch(/^on:\n {2}schedule:\n {4}- cron: '17 7 \* \* 1'.*\n {4}- cron: '17 8 \* \* 1'.*\n {2}workflow_dispatch:/m);
    expect(active.match(/cron:/g)).toHaveLength(2);
  });

  it('08:17 Europe/London: o job horario só deixa seguir o disparo do fuso certo (BST 07:17 UTC, GMT 08:17 UTC)', () => {
    expect(active).toContain('t("Europe/London")-t("UTC")');
    expect(active).toContain(`elif [ "$CRON" = '17 7 * * 1' ] && [ "$off" = 1 ]; then c=true`);
    expect(active).toContain(`elif [ "$CRON" = '17 8 * * 1' ] && [ "$off" = 0 ]; then c=true`);
    expect(active).toMatch(/needs: horario\n\s+if: needs\.horario\.outputs\.correr == 'true' && /);
    // O job horario não recebe segredos nem Environment.
    const horario = active.slice(active.indexOf('  horario:'), active.indexOf('  richmond:'));
    expect(horario).not.toMatch(/secrets\.|environment:/);
  });

  it('agendado: sempre escrita com fontes=disponiveis (nunca a FiSH pelo GitHub)', () => {
    expect(active).toContain("MODO: ${{ github.event_name == 'schedule' && 'escrita' || inputs.modo || 'escrita' }}");
    expect(active).toContain("FONTES: ${{ github.event_name == 'schedule' && 'disponiveis' || inputs.fontes || 'disponiveis' }}");
  });

  it('permissões mínimas, Environment staging, só a main, sem concorrência', () => {
    expect(active).toMatch(/^permissions:\n {2}contents: read\n/m);
    expect(active).not.toMatch(/write-all|contents: write|id-token/);
    expect(active).toMatch(/environment: staging/);
    expect(active).toMatch(/github\.ref == 'refs\/heads\/main'/);
    expect(active).toMatch(/concurrency:\n {6}group: richmond-staging-ingest\n {6}cancel-in-progress: false/);
  });

  it('projecto do staging fixo; a produção só aparece no passo do catálogo (chave publishable, só leitura)', () => {
    expect(active).toContain('SUPABASE_URL: https://jvtcgomwbfojsttepcfc.supabase.co');
    expect(active).toContain('VIVERE_ENV: staging');
    expect(active).not.toMatch(/^\s+VIVERE_PRODUCTION_CONFIRM:\s/m);
    const prodLines = active.split('\n').filter((l) => l.includes('ccpqngyupukdefaqvzgl'));
    expect(prodLines).toEqual(['          CATALOG_PROD_URL: https://ccpqngyupukdefaqvzgl.supabase.co']);
    const step = active.slice(active.indexOf('Catálogo publicado (produção'), active.indexOf('3. Simulação'));
    expect(step).toContain('CATALOG_MODE: production-readonly');
    expect(step).toContain('CATALOG_PROD_PUBLISHABLE_KEY: ${{ secrets.PROD_CATALOG_PUBLISHABLE_KEY }}');
    expect(step).toContain('npx tsx scripts/catalog-snapshot.ts');
    expect(step).not.toMatch(/SUPABASE_SERVICE_KEY|SUPABASE_URL/);
    // Sem a chave: segue com "catálogo não verificado" (não falha).
    expect(step).toMatch(/if \[ -z "\$CATALOG_PROD_PUBLISHABLE_KEY" \]; then echo "ficheiro=" >> "\$GITHUB_OUTPUT"/);
    expect(active.match(/\[ -z "\$\{CATALOGO:-\}" \] \|\| args\+=\(--catalog="\$CATALOGO"\)/g)).toHaveLength(2);
    // Run #13 (47521884291): CATALOGO nunca era definido → "unbound variable" com set -u.
    // A saída do passo do catálogo tem de chegar, por env, à simulação E à escrita.
    expect(active.match(/^ {10}CATALOGO: \$\{\{ steps\.catalogo\.outputs\.ficheiro \}\}$/gm)).toHaveLength(2);
    for (const name of ['3. Simulação (nada é gravado)', '3. Escrita em staging']) {
      const s = active.slice(active.indexOf(name), active.indexOf('run: |', active.indexOf(name)));
      expect(s, name).toContain('CATALOGO: ${{ steps.catalogo.outputs.ficheiro }}');
    }
    // Consulta falhada: não aborta a recolha; segue sem catálogo (não verificado) e só usa o ficheiro em caso de sucesso.
    expect(step).toMatch(/if npx tsx scripts\/catalog-snapshot\.ts --out="\$OUT\/catalogo-publicado\.json"; then\n\s+echo "ficheiro=\$OUT\/catalogo-publicado\.json" >> "\$GITHUB_OUTPUT"\n\s+else\n\s+echo "ficheiro=" >> "\$GITHUB_OUTPUT"/);
    expect(step).toContain('NÃO VERIFICADA');
    expect(step).not.toContain('continue-on-error');
  });

  it('reutiliza o comando validado; escrita só com --apply --confirm=staging depois da porta', () => {
    expect(active).toContain('npx tsx scripts/run-richmond-weekly.ts');
    expect(active).toContain('--preflight --confirm=staging');
    expect(active).toContain('--apply --confirm=staging');
    expect(active.indexOf('richmond-weekly-gate.ts preflight')).toBeLessThan(active.indexOf('--apply --confirm=staging'));
    expect(active).not.toMatch(/publish(?!able)|approve|promote|migration|db push/i);
  });

  it('segredo só por env nos passos que o usam; inputs nunca interpolados em run', () => {
    const secretUses = active.match(/\$\{\{\s*secrets\.[A-Z_]+\s*\}\}/g) ?? [];
    expect(new Set(secretUses)).toEqual(new Set(['${{ secrets.STAGING_SUPABASE_SERVICE_KEY }}', '${{ secrets.PROD_CATALOG_PUBLISHABLE_KEY }}']));
    // A chave do catálogo só entra no passo do catálogo, e só como publishable.
    expect(active.match(/secrets\.PROD_CATALOG_PUBLISHABLE_KEY/g)).toHaveLength(1);
    expect(active).not.toMatch(/PROD[A-Z_]*SERVICE|SERVICE_ROLE/);
    for (const m of active.matchAll(/^\s+SUPABASE_SERVICE_KEY: (.+)$/gm)) expect(m[1]).toBe('${{ secrets.STAGING_SUPABASE_SERVICE_KEY }}');
    // Nenhuma expressão ${{ }} dentro dos blocos run: (evita injecção e impressão de segredos).
    const runBlocks = [...active.matchAll(/run: \|\n((?:\s{10}.*\n?)+)/g)].map((m) => m[1]!);
    expect(runBlocks.length).toBeGreaterThan(4);
    for (const b of runBlocks) expect(b).not.toContain('${{');
    expect(active).not.toMatch(/echo[^\n]*SUPABASE_SERVICE_KEY"?\s*$/m);
  });

  it('fontes: disponiveis por omissão (FiSH pendente), passadas por env à simulação e à escrita', () => {
    expect(active).toMatch(/fontes:\n(?:\s+.*\n)*?\s+options: \[disponiveis, todas\]\n\s+default: disponiveis/);
    expect(active).toContain("FONTES: ${{ github.event_name == 'schedule' && 'disponiveis' || inputs.fontes || 'disponiveis' }}");
    expect(active.match(/--fontes="\$FONTES"/g)).toHaveLength(2);
  });

  it('relatório sempre gerado; artefacto só se nenhum ficheiro contiver a chave', () => {
    expect(active).toMatch(/Relatório da execução\n\s+if: always\(\)/);
    expect(active).toContain('GITHUB_STEP_SUMMARY');
    expect(active).toMatch(/grep -rqF -- "\$SUPABASE_SERVICE_KEY" "\$OUT"/);
    expect(active).toMatch(/if: always\(\) && steps\.sem_chave\.outcome == 'success'\n\s+uses: actions\/upload-artifact@v4/);
  });
});

describe('passos 3 executados de facto (bash, set -u): catálogo ausente, vazio ou presente', () => {
  const { execFileSync } = require('node:child_process') as typeof import('node:child_process');
  const { mkdtempSync, writeFileSync, chmodSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  let bash: string | null = null;
  try { execFileSync('bash', ['-c', 'true']); bash = 'bash'; } catch { bash = null; }

  /** Bloco `run: |` do passo, com o npx trocado por um stub que só imprime os argumentos. */
  function stepScript(name: string): string {
    const start = active.indexOf(`- name: ${name}`);
    const m = /run: \|\n((?: {10}.*\n?)+)/.exec(active.slice(start));
    return m![1]!.split('\n').map((l) => l.slice(10)).join('\n');
  }
  function runStep(name: string, extraEnv: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), 'wf-'));
    const stub = join(dir, 'npx');
    writeFileSync(stub, '#!/usr/bin/env bash\necho "ARGS: $*"\n');
    chmodSync(stub, 0o755);
    const env: Record<string, string> = {
      PATH: `${dir}:${process.env['PATH'] ?? ''}`, OUT: join(dir, 'out'), FONTES: 'disponiveis',
      EXPECT_NEW: '', EXPECT_PENDING: '148', EXPECT_NEW_VENUES: '', ...extraEnv,
    };
    return execFileSync(bash!, ['-e', '-c', stepScript(name)], { env, encoding: 'utf8' });
  }

  for (const name of ['3. Simulação (nada é gravado)', '3. Escrita em staging (idempotente; checkpoint antes/depois)']) {
    it.skipIf(!bash)(`${name}: sem CATALOGO definido → corre sem --catalog (não verificado), sem "unbound variable"`, () => {
      const out = runStep(name, {});
      expect(out).toContain('ARGS: tsx scripts/run-richmond-weekly.ts');
      expect(out).not.toContain('--catalog');
      expect(out).toContain('--expect-pending=148');
    });
    it.skipIf(!bash)(`${name}: CATALOGO vazio → sem --catalog`, () => {
      expect(runStep(name, { CATALOGO: '' })).not.toContain('--catalog');
    });
    it.skipIf(!bash)(`${name}: CATALOGO com ficheiro → --catalog passado`, () => {
      expect(runStep(name, { CATALOGO: 'richmond-out/catalogo-publicado.json' })).toContain('--catalog=richmond-out/catalogo-publicado.json');
    });
  }
});

describe('job horario executado de facto: GMT/BST', () => {
  const { execFileSync } = require('node:child_process') as typeof import('node:child_process');
  const { mkdtempSync, writeFileSync, chmodSync, readFileSync: read } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  let bash: string | null = null;
  try { execFileSync('bash', ['-c', 'true']); bash = 'bash'; } catch { bash = null; }

  const script = /run: \|\n((?: {10}.*\n?)+)/.exec(active.slice(active.indexOf('  horario:')))![1]!
    .split('\n').map((l) => l.slice(10)).join('\n');
  const nodeExpr = /node -e '([^']+)'/.exec(script)![1]!;

  /** A expressão do workflow, com `new Date()` fixado no instante dado. */
  function londonOffset(iso: string): number {
    let out = NaN;
    new Function('console', nodeExpr.replace('new Date()', `new Date(${JSON.stringify(iso)})`))({ log: (v: number) => { out = v; } });
    return out;
  }

  it('desvio de Londres: 0 em GMT, 1 em BST (segundas antes e depois das mudanças de hora)', () => {
    expect(londonOffset('2027-01-11T08:17:00Z')).toBe(0); // inverno
    expect(londonOffset('2027-03-22T08:17:00Z')).toBe(0); // última segunda em GMT (BST começa a 28/03/2027)
    expect(londonOffset('2027-03-29T07:17:00Z')).toBe(1); // primeira segunda em BST
    expect(londonOffset('2027-07-12T07:17:00Z')).toBe(1); // verão
    expect(londonOffset('2027-10-25T07:17:00Z')).toBe(1); // última segunda em BST (GMT começa a 31/10/2027)
    expect(londonOffset('2027-11-01T08:17:00Z')).toBe(0); // primeira segunda em GMT
  });

  /** Corre o bloco run com um `node` falso que devolve o desvio pedido. */
  /** Corre o bloco run com um `node` falso que devolve o desvio pedido; agora = instante simulado (UTC). */
  function horario(evento: string, cron: string, off: 0 | 1, agora = '2027-01-11T08:17:00Z'): { gh: Record<string, string>; stdout: string; summary: string } {
    const dir = mkdtempSync(join(tmpdir(), 'wf-h-'));
    writeFileSync(join(dir, 'node'), `#!/usr/bin/env bash\necho ${off}\n`);
    chmodSync(join(dir, 'node'), 0o755);
    const output = join(dir, 'gh-output');
    const summary = join(dir, 'summary');
    writeFileSync(output, '');
    writeFileSync(summary, '');
    const stdout = execFileSync(bash!, ['-e', '-c', script], {
      env: { PATH: `${dir}:${process.env['PATH'] ?? ''}`, EVENTO: evento, CRON: cron, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary,
        AGORA_EPOCH: String(Math.floor(Date.parse(agora) / 1000)) }, encoding: 'utf8',
    });
    const gh = Object.fromEntries(read(output, 'utf8').trim().split('\n').filter(Boolean).map((l) => l.split('=') as [string, string]));
    return { gh, stdout, summary: read(summary, 'utf8') };
  }
  const correr = (evento: string, cron: string, off: 0 | 1) => horario(evento, cron, off).gh['correr'];

  it.skipIf(!bash)('em cada fuso corre exactamente um dos dois disparos (08:17 em Londres)', () => {
    expect(correr('schedule', '17 7 * * 1', 1)).toBe('true'); //  BST: 07:17 UTC = 08:17 Londres
    expect(correr('schedule', '17 8 * * 1', 1)).toBe('false'); // BST: 08:17 UTC = 09:17 Londres
    expect(correr('schedule', '17 8 * * 1', 0)).toBe('true'); //  GMT: 08:17 UTC = 08:17 Londres
    expect(correr('schedule', '17 7 * * 1', 0)).toBe('false'); // GMT: 07:17 UTC = 07:17 Londres
    expect(correr('schedule', '0 8 * * 1', 0)).toBe('false'); //  cron antigo nunca passa
    expect(correr('workflow_dispatch', '', 0)).toBe('true'); //   manual não depende da hora
  });

  it.skipIf(!bash)('atraso do GitHub: medido no disparo que corre; aviso acima de 2 h, sem impedir a recolha', () => {
    const pontual = horario('schedule', '17 8 * * 1', 0, '2027-01-11T08:25:00Z');
    expect(pontual.gh).toEqual({ correr: 'true', atraso_min: '8' });
    expect(pontual.stdout).not.toContain('::warning');
    expect(pontual.summary).toBe('');

    // Caso real de 07/12/2026: previsto 08:00 UTC, disparado às 21:37 UTC (agora com :17).
    const atrasado = horario('schedule', '17 8 * * 1', 0, '2027-01-11T21:37:00Z');
    expect(atrasado.gh).toEqual({ correr: 'true', atraso_min: '800' });
    expect(atrasado.stdout).toContain('::warning title=Agendamento atrasado::o GitHub disparou 800 min');
    expect(atrasado.summary).toContain('Agendamento atrasado: 800 min');

    const bst = horario('schedule', '17 7 * * 1', 1, '2027-07-12T07:47:00Z');
    expect(bst.gh).toEqual({ correr: 'true', atraso_min: '30' });

    // Disparo bloqueado e execução manual: sem medição de atraso.
    expect(horario('schedule', '17 7 * * 1', 0).gh).toEqual({ correr: 'false' });
    expect(horario('workflow_dispatch', '', 0).gh).toEqual({ correr: 'true' });
  });
});
