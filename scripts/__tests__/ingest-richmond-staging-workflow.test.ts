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
  it('agendamento: só os dois disparos de segunda (07:00 e 08:00 UTC) e execução manual', () => {
    expect(active).toMatch(/^on:\n {2}schedule:\n {4}- cron: '0 7 \* \* 1'.*\n {4}- cron: '0 8 \* \* 1'.*\n {2}workflow_dispatch:/m);
    expect(active.match(/cron:/g)).toHaveLength(2);
  });

  it('08:00 Europe/London: o job horario só deixa seguir o disparo do fuso certo (BST 07 UTC, GMT 08 UTC)', () => {
    expect(active).toContain('t("Europe/London")-t("UTC")');
    expect(active).toContain(`elif [ "$CRON" = '0 7 * * 1' ] && [ "$off" = 1 ]; then c=true`);
    expect(active).toContain(`elif [ "$CRON" = '0 8 * * 1' ] && [ "$off" = 0 ]; then c=true`);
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
    expect(active.match(/\[ -z "\$CATALOGO" \] \|\| args\+=\(--catalog="\$CATALOGO"\)/g)).toHaveLength(2);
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
