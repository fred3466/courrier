/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** « 1 » : DemoClient forcé à la construction. */
  readonly VITE_DEMO?: string;
  /** « 1 » : aperçu autonome (navigation en mémoire, aucune dépendance à l'URL). */
  readonly VITE_STANDALONE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
