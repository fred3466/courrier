/** Thème réellement affiché (posé sur la racine du document par App). */
import { useSyncExternalStore } from 'react';
import type { ThemeName } from '../lib/contrast';

function subscribe(notify: () => void): () => void {
  const observer = new MutationObserver(notify);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}

export function useThemeName(): ThemeName {
  return useSyncExternalStore(subscribe, () => (document.documentElement.dataset['theme'] === 'dark' ? 'dark' : 'light'));
}
