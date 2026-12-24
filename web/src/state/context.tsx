/** Accès React à l'état global, à la navigation et au client de données. */
import { createContext, useContext, useSyncExternalStore } from 'react';
import type { ApiClient } from '@courrier/shared';
import type { NavStore, Route } from './nav';
import type { AppState, AppStore } from './store';

export interface Services {
  store: AppStore;
  nav: NavStore;
}

export const ServicesContext = createContext<Services | null>(null);

export function useServices(): Services {
  const services = useContext(ServicesContext);
  if (!services) throw new Error('ServicesContext manquant');
  return services;
}

export function useStore(): AppStore {
  return useServices().store;
}

export function useNav(): NavStore {
  return useServices().nav;
}

export function useClient(): ApiClient {
  return useServices().store.client;
}

/** Sélectionne une tranche de l'état global ; le composant ne se redessine que si elle change. */
export function useApp<T>(selector: (state: AppState) => T): T {
  const store = useStore();
  return useSyncExternalStore(store.subscribe, () => selector(store.getState()));
}

export function useStack(): Route[] {
  const nav = useNav();
  return useSyncExternalStore(nav.subscribe, nav.getStack);
}

/** Ce que la coquille de l'application met à disposition des écrans. */
export interface Shell {
  wide: boolean;
  openDrawer: () => void;
}

export const ShellContext = createContext<Shell>({ wide: false, openDrawer: () => {} });

export function useShell(): Shell {
  return useContext(ShellContext);
}
