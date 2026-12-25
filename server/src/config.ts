import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Délais internes du moteur de courrier. Les valeurs par défaut conviennent en production ; les tests les raccourcissent. */
export interface Tuning {
  /** Messages par lot lors de la synchro (enveloppes). */
  batchSize: number;
  /** Fermeture de la connexion d'actions après cette durée sans usage. */
  opsIdleMs: number;
  /** Première attente avant reconnexion ; double à chaque échec. */
  reconnectBaseMs: number;
  reconnectMaxMs: number;
  /** Regroupe les événements IMAP rapprochés avant de resynchroniser. */
  wakeDebounceMs: number;
  /** Attente avant de déposer un brouillon modifié sur le serveur (regroupe les enregistrements automatiques). */
  draftUploadDelayMs: number;
  /** Au-delà, une action répond sans attendre la fin de l'opération IMAP. */
  actionWaitMs: number;
  /** Délai de connexion aux serveurs de courrier. */
  connectTimeoutMs: number;
  /** Regroupe les événements « overview ». */
  overviewThrottleMs: number;
  /** Appels sortants (webhooks, actions externes) : délai maximal d'une requête. */
  webhookTimeoutMs: number;
  /** Attentes avant les 2e et 3e essais d'un webhook. */
  webhookRetryDelaysMs: number[];
  /** Volume d'extraits téléchargés en arrière-plan par compte et par jour (Gmail plafonne le compte entier à 2,5 Go). */
  excerptBytesPerDay: number;
  /** Attente avant de retenter une action de règle (lu, archivé) refusée par le serveur de courrier. */
  ruleActionRetryMs: number;
}

export const DEFAULT_TUNING: Tuning = {
  batchSize: 100,
  opsIdleMs: 5 * 60_000,
  reconnectBaseMs: 5_000,
  reconnectMaxMs: 10 * 60_000,
  wakeDebounceMs: 250,
  draftUploadDelayMs: 4_000,
  actionWaitMs: 12_000,
  connectTimeoutMs: 20_000,
  overviewThrottleMs: 400,
  webhookTimeoutMs: 10_000,
  webhookRetryDelaysMs: [10_000, 60_000],
  excerptBytesPerDay: 500 * 1024 * 1024,
  ruleActionRetryMs: 30_000,
};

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
  /** Journal écrit dans ce fichier plutôt que sur la sortie standard (tâche planifiée Windows). */
  logFile?: string;
  version: string;
  tuning: Tuning;
}

export const VERSION = '0.1.0';

// src/config.ts en développement, dist/index.js une fois construit : même profondeur dans les deux cas.
const DEFAULT_WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');

/** Lit la configuration dans les variables d'environnement (ARCHITECTURE §13). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd(), argv: string[] = process.argv.slice(2)): Config {
  const port = parseInt(env.COURRIER_PORT ?? '', 10);
  return {
    port: Number.isFinite(port) && port >= 0 ? port : 8080,
    // Cette seule machine : l'accès depuis ailleurs passe par un tunnel, ou se décide.
    host: env.COURRIER_HOST || '127.0.0.1',
    dataDir: path.resolve(cwd, env.COURRIER_DATA_DIR || './data'),
    secret: env.COURRIER_SECRET || undefined,
    demo: env.COURRIER_DEMO === '1' || env.COURRIER_DEMO === 'true' || argv.includes('--demo'),
    baseUrl: env.COURRIER_BASE_URL || undefined,
    webDir: env.COURRIER_WEB_DIR ? path.resolve(cwd, env.COURRIER_WEB_DIR) : DEFAULT_WEB_DIR,
    password: env.COURRIER_PASSWORD || undefined,
    logLevel: env.COURRIER_LOG_LEVEL || 'info',
    logFile: env.COURRIER_LOG_FILE ? path.resolve(cwd, env.COURRIER_LOG_FILE) : undefined,
    version: VERSION,
    tuning: { ...DEFAULT_TUNING },
  };
}
