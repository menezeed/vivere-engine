/**
 * Montagem da app Hono do Review API, separada de server.ts para que as
 * rotas e a autorização possam ser testadas sem base de dados nem rede.
 * server.ts continua a ser o único ponto de arranque.
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger as honoLogger } from 'hono/logger';
import type { IIngestionRunReadRepository } from '../persistence/types/repositoryInterfaces';
import type { StatsRepository } from './repositories/StatsRepository.js';
import type { ReviewService } from './services/ReviewService.js';
import { ER_ACTION_ROLES, type EntityResolutionService } from './services/EntityResolutionService.js';
import { authMiddleware, createAuthMiddleware, requireRole, VALID_ROLES } from './middleware/auth.js';
import type { JwtVerifier } from './middleware/jwtVerifier.js';
import { ACTION_ROLES, type UserRole } from './types/reviewTypes.js';
import { venueRoutes } from './routes/venues.js';
import { activityRoutes } from './routes/activities.js';
import { ingestionRunRoutes, statsRoutes } from './routes/ingestion-runs.js';
import { entityResolutionRoutes } from './routes/entity-resolution.js';
import { catalogRoutes } from './routes/catalog.js';
import type { CatalogSource } from './catalog/catalogTypes.js';

export interface ReviewApiDeps {
  corsOrigin:    string | string[];
  reviewService: ReviewService;
  erService:     EntityResolutionService;
  runRepo:       IIngestionRunReadRepository;
  statsRepo:     StatsRepository;
  /** Desligar o log de pedidos nos testes. */
  requestLogging?: boolean;
  /**
   * SEC-B: verificador de JWT. server.ts passa o verificador criado e
   * validado no arranque; os testes injectam um com fetch/relógio falsos.
   * Omisso → verificador por omissão, lido do ambiente (fail-closed).
   */
  jwtVerifier?: JwtVerifier;
  /**
   * Issue #52: catálogo de produção SÓ DE LEITURA. Omisso (CATALOG_MODE
   * disabled, a omissão) → /api/catalog/* responde 503 CATALOG_DISABLED.
   */
  catalogSource?: CatalogSource;
}

/**
 * SEC-A — matriz de permissões das rotas de escrita, derivada das MESMAS
 * tabelas que os serviços usam (ACTION_ROLES, ER_ACTION_ROLES). Os serviços
 * continuam a verificar o papel; isto é uma segunda camada, à entrada.
 */
export const MUTATION_ROLE_MATRIX: ReadonlyArray<{ method: 'PATCH' | 'POST'; path: string; roles: readonly UserRole[] }> = [
  ...(['venues', 'activities'] as const).flatMap((resource) =>
    (['approve', 'reject', 'promote'] as const).map((action) => ({
      method: 'PATCH' as const,
      path:   `/api/${resource}/:id/${action}`,
      roles:  ACTION_ROLES[action],
    })),
  ),
  { method: 'PATCH', path: '/api/entity-resolution/:activityId/accept',      roles: ER_ACTION_ROLES.accept },
  { method: 'PATCH', path: '/api/entity-resolution/:activityId/override',    roles: ER_ACTION_ROLES.override },
  { method: 'PATCH', path: '/api/entity-resolution/:activityId/propose-new', roles: ER_ACTION_ROLES.proposeNew },
  // Issue #62: revisão humana de elegibilidade 60+ (mesmos papéis que aprovam).
  { method: 'POST',  path: '/api/activities/:id/eligibility-reviews',       roles: ACTION_ROLES.approve },
  { method: 'POST',  path: '/api/activities/eligibility-reviews/batch',     roles: ACTION_ROLES.approve },
];

export function createApp(deps: ReviewApiDeps): Hono {
  const app = new Hono();

  app.use('*', cors({ origin: deps.corsOrigin }));
  if (deps.requestLogging !== false) app.use('*', honoLogger());

  // 1. Autenticação (401) + papel explícito obrigatório (403).
  app.use('/api/*', deps.jwtVerifier ? createAuthMiddleware(deps.jwtVerifier) : authMiddleware);
  // 2. Leitura: qualquer papel válido (viewer+), aplicado a toda a /api/*.
  app.use('/api/*', requireRole(...VALID_ROLES));
  // 3. Escrita: papel exigido por rota, antes de chegar ao serviço.
  for (const { method, path, roles } of MUTATION_ROLE_MATRIX) {
    app.on(method, path, requireRole(...roles));
  }

  app.get('/health', (c) => c.json({
    status:  'ok',
    service: 'vivere-review-api',
    version: '0.1.0',
    env:     process.env.NODE_ENV ?? 'development',
  }));

  app.route('/api/venues',            venueRoutes(deps.reviewService));
  app.route('/api/activities',        activityRoutes(deps.reviewService));
  app.route('/api/ingestion-runs',    ingestionRunRoutes(deps.runRepo));
  app.route('/api/stats',             statsRoutes(deps.statsRepo));
  app.route('/api/entity-resolution', entityResolutionRoutes(deps.erService));

  // Issue #52 — catálogo de produção, SÓ LEITURA, isolado da fila de staging.
  // Escritas recusadas ANTES de qualquer fonte (405), mesmo com o catálogo activo.
  // Middleware (não handlers de escrita): o catálogo não regista NENHUMA rota de escrita.
  const catalogReadOnly: import('hono').MiddlewareHandler = async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      return c.json({ error: 'Catálogo de produção é só de leitura nesta fase' }, 405);
    }
    await next();
  };
  app.use('/api/catalog', catalogReadOnly);
  app.use('/api/catalog/*', catalogReadOnly);
  if (deps.catalogSource) {
    app.route('/api/catalog', catalogRoutes(deps.catalogSource));
  } else {
    app.get('/api/catalog/*', (c) => c.json({ error: 'Catálogo de produção desactivado', code: 'CATALOG_DISABLED' }, 503));
  }

  return app;
}
