import type { Hono } from 'hono';
import { getSupabaseClient } from '../persistence/client/supabase.js';
import { VenueReviewRepository } from './repositories/VenueReviewRepository.js';
import { ActivityReviewRepository } from './repositories/ActivityReviewRepository.js';
import { IngestionRunReadRepository } from './repositories/IngestionRunReadRepository.js';
import { StatsRepository } from './repositories/StatsRepository.js';
import { EntityResolutionReviewRepository } from './repositories/EntityResolutionReviewRepository.js';
import { ReviewService } from './services/ReviewService.js';
import { EntityResolutionService } from './services/EntityResolutionService.js';
import { createApp } from './app.js';
import { logger } from '../lib/logger.js';
import { createJwtVerifier, resolveJwtEnvConfig, type JwtVerifier } from './middleware/jwtVerifier.js';
import { resolveCatalogConfig } from './catalog/catalogConfig.js';
import { PostgrestCatalogSource } from './catalog/PostgrestCatalogSource.js';
import { FixtureCatalogSource } from './catalog/FixtureCatalogSource.js';
import type { CatalogSource } from './catalog/catalogTypes.js';
import { loadEligibilityIndex, isEligibilityExposed } from './eligibility/eligibilityAudit.js';
import { EligibilityReviewRepository } from './repositories/EligibilityReviewRepository.js';
import { isHumanReviewEnabled } from './eligibility/humanReview.js';
import { createVenueProposalSource } from '../entity-resolution/preview/venueProposalSource.js';

// Issue #52 — catálogo de produção SÓ LEITURA. Desligado por omissão; uma
// configuração inválida impede o arranque (falha fechada). Nunca regista chaves.
function buildCatalogSource(): CatalogSource | undefined {
  try {
    const cfg = resolveCatalogConfig(process.env);
    logger.info({ catalogMode: cfg.mode }, 'catálogo de produção: modo');
    if (cfg.mode === 'fixture') return new FixtureCatalogSource();
    if (cfg.mode === 'production-readonly') {
      return new PostgrestCatalogSource({ baseUrl: cfg.baseUrl, publishableKey: cfg.publishableKey });
    }
    return undefined;
  } catch (err) {
    logger.error({ err: err instanceof Error ? err.message : 'erro desconhecido' }, 'catálogo: configuração inválida — a Review API não arranca');
    process.exit(1);
  }
}

const PORT     = Number(process.env.REVIEW_API_PORT ?? 3001);
const NODE_ENV = process.env.NODE_ENV ?? 'development';

// C5 — CORS seguro: wildcard apenas em desenvolvimento
function resolveCorsOrigin(): string | string[] {
  const envOrigin = process.env.CORS_ORIGIN;

  if (envOrigin) return envOrigin;

  if (NODE_ENV === 'production') {
    // Em produção sem CORS_ORIGIN definido: erro crítico no startup
    logger.error(
      'CORS_ORIGIN não está definido em NODE_ENV=production. ' +
      'A API não deve aceitar requests de origens arbitrárias em produção. ' +
      'Defina CORS_ORIGIN=https://admin.vivere.com.br no ambiente.',
    );
    process.exit(1);
  }

  // Desenvolvimento: aceita localhost nas portas padrão do Vite e outros
  logger.warn('CORS_ORIGIN não definido — a aceitar localhost em modo desenvolvimento');
  return ['http://localhost:5173', 'http://localhost:3000', 'http://localhost:4173'];
}

// SEC-B — configuração JWT validada no arranque (como CORS_ORIGIN): sem
// SUPABASE_URL https válido o processo não arranca.
function buildJwtVerifier(): JwtVerifier {
  try {
    return createJwtVerifier(resolveJwtEnvConfig(process.env));
  } catch (err) {
    logger.error(
      { err: err instanceof Error ? err.message : 'erro desconhecido' },
      'SEC-B: configuração JWT inválida — a Review API não arranca',
    );
    process.exit(1);
  }
}

async function buildApp(): Promise<Hono> {
  const corsOrigin  = resolveCorsOrigin();
  const db          = getSupabaseClient();
  const jwtVerifier = buildJwtVerifier();

  // Pré-aquecimento do JWKS: não bloqueia o arranque se falhar.
  if (!(await jwtVerifier.warmUp())) {
    logger.warn('SEC-B: JWKS indisponível no arranque — pedidos autenticados darão 401 até carregar');
  }

  const venueRepo    = new VenueReviewRepository(db);
  const activityRepo = new ActivityReviewRepository(db);
  const runRepo      = new IngestionRunReadRepository(db);
  const statsRepo    = new StatsRepository(db);
  const erRepo       = new EntityResolutionReviewRepository(db);
  // Issue #62: auditoria 60+ (ficheiro versionado). Dados inválidos → não arranca.
  // Revisões humanas (0033): só com REVIEW_API_ELIGIBILITY_REVIEWS=on, depois de aplicar a migração.
  const humanReviews = isHumanReviewEnabled(process.env);
  const eligibility = {
    index: loadEligibilityIndex(), expose: isEligibilityExposed(process.env),
    ...(humanReviews ? { reviews: new EligibilityReviewRepository(db) } : {}),
    // Propostas de venue (só leitura) na triagem; só para produtos com configuração.
    venueProposals: createVenueProposalSource(db),
  };
  logger.info({ exposed: eligibility.expose, humanReviews }, 'Elegibilidade 60+ carregada');
  const reviewService = new ReviewService(venueRepo, activityRepo, eligibility);
  const erService     = new EntityResolutionService(erRepo);

  // Rotas, autenticação e autorização (SEC-A) vivem em app.ts.
  const catalogSource = buildCatalogSource();
  return createApp({ corsOrigin, reviewService, erService, runRepo, statsRepo, jwtVerifier, catalogSource });
}

const app = await buildApp();
const { serve } = await import('@hono/node-server');
serve({ fetch: app.fetch, port: PORT }, () => {
  logger.info({ port: PORT, env: NODE_ENV }, 'Vivere Review API iniciada');
  console.log(`Vivere Review API rodando em http://localhost:${PORT}`);
  console.log(`Health: http://localhost:${PORT}/health`);
});
