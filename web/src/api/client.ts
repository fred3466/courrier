/** Choix du client de données : démonstration en mémoire ou API REST du serveur. */
import type { ApiClient } from '@courrier/shared';
import { DemoClient } from './demo';
import { HttpClient } from './http';
import type { HttpClientOptions } from './http';

/** Aperçu autonome : un seul fichier, navigation en mémoire, rien ne dépend de l'URL. */
export const STANDALONE = import.meta.env.VITE_STANDALONE === '1';

/** Mode démonstration : forcé à la construction (VITE_DEMO=1) ou demandé par « ?demo=1 ». */
export function isDemoMode(): boolean {
  if (STANDALONE || import.meta.env.VITE_DEMO === '1') return true;
  try {
    return new URLSearchParams(window.location.search).get('demo') === '1';
  } catch {
    return false;
  }
}

export function createClient(options: HttpClientOptions = {}): { client: ApiClient; demo: DemoClient | null } {
  if (isDemoMode()) {
    const demo = new DemoClient({ latencyMs: 70, autoIncoming: true });
    return { client: demo, demo };
  }
  return { client: new HttpClient(options), demo: null };
}
