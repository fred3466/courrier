import path from 'node:path';

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  /** Clé maîtresse fournie par l'environnement (sinon fichier data/secret.key). */
  secret?: string;
  demo: boolean;
  baseUrl?: string;
  /** Dossier de l'interface construite. */
  webDir: string;
  /** Mot de passe d'accès imposé au démarrage (installation sans écran). */
  password?: string;
  logLevel: string;
  version: string;
}

export const VERSION = '0.1.0';

/** Lit la configuration dans les variables d'environnement (ARCHITECTURE §13). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): Config {
  const port = parseInt(env.COURRIER_PORT ?? '', 10);
  return {
    port: Number.isFinite(port) && port >= 0 ? port : 8080,
    host: env.COURRIER_HOST || '0.0.0.0',
    dataDir: path.resolve(cwd, env.COURRIER_DATA_DIR || './data'),
    secret: env.COURRIER_SECRET || undefined,
    demo: env.COURRIER_DEMO === '1' || env.COURRIER_DEMO === 'true',
    baseUrl: env.COURRIER_BASE_URL || undefined,
    webDir: path.resolve(cwd, env.COURRIER_WEB_DIR || '../web/dist'),
    password: env.COURRIER_PASSWORD || undefined,
    logLevel: env.COURRIER_LOG_LEVEL || 'info',
    version: VERSION,
  };
}
