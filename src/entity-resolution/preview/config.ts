/**
 * Configuração da pré-visualização por produto (config/<produto>.json).
 * No ficheiro o produto vem em "product" (como nos datasets de elegibilidade).
 */
import { readFileSync } from 'node:fs';
import type { PreviewConfig } from './venueAssociationPreview.js';

export function loadPreviewConfig(path: string): PreviewConfig {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Omit<PreviewConfig, 'product_key'> & { product?: string };
  if (typeof raw.product !== 'string' || !raw.product) throw new Error(`${path}: "product" obrigatório`);
  const { product, ...rest } = raw;
  return { ...rest, product_key: product };
}
