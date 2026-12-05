/**
 * Instantâneo SÓ DE LEITURA do catálogo publicado (produção) para a
 * deduplicação da execução semanal.
 *
 *   CATALOG_MODE=production-readonly CATALOG_PROD_URL=… CATALOG_PROD_PUBLISHABLE_KEY=… \
 *   CATALOG_PROD_READONLY_ACK="PRODUÇÃO — SOMENTE LEITURA" \
 *   npx tsx scripts/catalog-snapshot.ts --out=<ficheiro.json>
 *
 * Falha fechada (catalogConfig): só a chave publishable/anon do projecto de
 * produção; sb_secret_, service_role e o staging são recusados. Só GET.
 * Não usa SUPABASE_URL/SUPABASE_SERVICE_KEY nem o envGuard (staging).
 * Imprime só contagens; nunca valores de chaves.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveCatalogConfig } from '../src/review-api/catalog/catalogConfig';
import { PostgrestCatalogSource } from '../src/review-api/catalog/PostgrestCatalogSource';
import { fetchPublishedCatalogSnapshot } from '../src/review-api/catalog/publishedCatalogSnapshot';

export async function main(argv: readonly string[] = process.argv, env: NodeJS.ProcessEnv = process.env, fetchImpl?: typeof fetch): Promise<number> {
  const out = argv.find((a) => a.startsWith('--out='))?.slice('--out='.length);
  if (!out) throw new Error('--out=<ficheiro.json> é obrigatório');
  const cfg = resolveCatalogConfig(env);
  if (cfg.mode !== 'production-readonly') throw new Error('RECUSA: CATALOG_MODE tem de ser production-readonly');
  const source = new PostgrestCatalogSource({ baseUrl: cfg.baseUrl, publishableKey: cfg.publishableKey, ...(fetchImpl ? { fetchImpl } : {}) });
  const snap = await fetchPublishedCatalogSnapshot(source);
  writeFileSync(resolve(out), JSON.stringify(snap, null, 2));
  console.log(`catálogo publicado: ${snap.items.length} actividades visíveis (${snap.actividades_lidas} lidas, ${snap.arquivadas_excluidas} arquivadas excluídas) → ${resolve(out)}`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().then((c) => process.exit(c)).catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
