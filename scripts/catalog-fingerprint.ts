/**
 * Impressão digital do catálogo publicado (sem rede): lê o catalogo-publicado.json
 * gerado por scripts/catalog-snapshot.ts (artefacto do workflow semanal) e imprime
 * o número de linhas, as legadas (engine_activity_id nulo) e um SHA-256 estável.
 * Serve de pré-check e pós-check da produção: as linhas existentes não podem mudar.
 *
 *   npx tsx scripts/catalog-fingerprint.ts <catalogo-publicado.json> [--exclude=<id>,...]
 *
 * --exclude retira linhas novas (ex.: a da primeira publicação) antes de comparar.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

type Row = Record<string, unknown>;

export function catalogFingerprint(items: readonly Row[], exclude: readonly string[] = []): { linhas: number; legadas: number; sha256: string } {
  const kept = items.filter((r) => !exclude.includes(String(r['id'])));
  const lines = kept.map((r) => JSON.stringify(Object.keys(r).sort().map((k) => [k, r[k]]))).sort();
  return {
    linhas: kept.length,
    legadas: kept.filter((r) => r['engine_activity_id'] == null).length,
    sha256: createHash('sha256').update(lines.join('\n')).digest('hex'),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const file = process.argv[2];
  if (!file) { console.error('uso: catalog-fingerprint.ts <catalogo-publicado.json> [--exclude=id,...]'); process.exit(2); }
  const ex = process.argv.find((a) => a.startsWith('--exclude='))?.slice('--exclude='.length).split(',').filter(Boolean) ?? [];
  const j = JSON.parse(readFileSync(file, 'utf8')) as { items?: Row[] };
  if (!Array.isArray(j.items)) { console.error('ficheiro sem items[]'); process.exit(2); }
  const f = catalogFingerprint(j.items, ex);
  console.log(`linhas=${f.linhas} legadas=${f.legadas} sha256=${f.sha256}`);
}
