import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';

export function registerOverviewRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/v1/overview', async () => ctx.overview.get());
}
