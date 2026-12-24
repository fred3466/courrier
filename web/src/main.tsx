import '@fontsource-variable/instrument-sans/wdth.css';
import './styles/base.css';
import './styles/layout.css';
import './styles/list.css';
import './styles/conversation.css';
import './styles/forms.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { STANDALONE, createClient } from './api/client';
import { ServicesContext } from './state/context';
import type { Services } from './state/context';
import { NavStore } from './state/nav';
import { AppStore } from './state/store';

// Le client peut signaler une session expirée ou un flux d'événements rétabli avant que le magasin existe.
const hooks: { store: AppStore | null } = { store: null };
const { client, demo } = createClient({
  onUnauthorized: () => hooks.store?.sessionExpired(),
  onReconnect: () => hooks.store?.resync(),
});
const store = new AppStore(client, demo !== null);
hooks.store = store;
// Aperçu autonome : navigation purement en mémoire, rien ne dépend de l'URL ni de l'historique.
const nav = new NavStore({ history: !STANDALONE });
const services: Services = { store, nav };

if (demo) {
  // Point d'entrée pour piloter la démonstration (captures d'écran, essais).
  (window as unknown as { __courrier?: unknown }).__courrier = { store, nav, demo };
}

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <ServicesContext.Provider value={services}>
        <App />
      </ServicesContext.Provider>
    </StrictMode>,
  );
}
