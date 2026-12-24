import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';

export function registerSettingsRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/v1/settings', async () => ctx.settings.get());
  app.patch('/api/v1/settings', async (request) => ctx.settings.update(request.body));
}
