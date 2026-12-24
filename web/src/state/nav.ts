/**
 * Navigation en mémoire : une pile d'écrans, sans dépendre de l'URL ni du hash.
 * Hors aperçu autonome, la pile est doublée dans l'historique du navigateur
 * pour que le bouton « retour » du téléphone fonctionne.
 */
import type { ConversationView, Id, ReplyMode } from '@courrier/shared';

export type SettingsSection = 'display' | 'heat' | 'accounts' | 'rules' | 'notifications' | 'interop';

export type SecondaryView = Exclude<ConversationView, 'inbox' | `label:${string}`>;

export type Route =
  | { name: 'inbox' }
  | { name: 'list'; view: SecondaryView }
  | { name: 'labels' }
  | { name: 'label'; id: Id }
  | { name: 'drafts' }
  | { name: 'settings' }
  | { name: 'settings-section'; section: SettingsSection }
  | { name: 'conversation'; id: Id; messageId?: Id }
  | { name: 'compose'; key: number; draftId?: Id; mode?: ReplyMode; relatedMessageId?: Id }
  | { name: 'rule-editor'; messageId?: Id };

export type Tab = 'inbox' | 'labels' | 'drafts' | 'settings';

/** Écrans « liste » (volet gauche sur grand écran) ; les autres sont des écrans de détail. */
export function isListRoute(route: Route): boolean {
  return (
    route.name === 'inbox' ||
    route.name === 'list' ||
    route.name === 'labels' ||
    route.name === 'label' ||
    route.name === 'drafts' ||
    route.name === 'settings'
  );
}

export function tabOf(stack: Route[]): Tab | null {
  const root = stack[0];
  if (!root) return null;
  if (root.name === 'inbox' || root.name === 'labels' || root.name === 'drafts' || root.name === 'settings') return root.name;
  return null;
}

type Listener = () => void;

export class NavStore {
  private stack: Route[] = [{ name: 'inbox' }];
  private readonly listeners = new Set<Listener>();
  private readonly useHistory: boolean;
  private ignorePops = 0;
  private composeSeq = 1;

  constructor(options: { history: boolean }) {
    this.useHistory = options.history && typeof window !== 'undefined' && typeof history !== 'undefined';
    if (this.useHistory) {
      try {
        history.replaceState({ depth: 0 }, '');
        window.addEventListener('popstate', (event) => this.onPop(event));
      } catch {
        // Historique indisponible (page en bac à sable) : navigation purement en mémoire.
      }
    }
  }

  getStack = (): Route[] => this.stack;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private commit(stack: Route[]): void {
    this.stack = stack;
    for (const l of [...this.listeners]) l();
  }

  private onPop(event: PopStateEvent): void {
    if (this.ignorePops > 0) {
      this.ignorePops--;
      return;
    }
    const depth = typeof (event.state as { depth?: unknown } | null)?.depth === 'number' ? (event.state as { depth: number }).depth : 0;
    if (depth + 1 < this.stack.length) this.commit(this.stack.slice(0, depth + 1));
  }

  private pushHistory(): void {
    if (!this.useHistory) return;
    try {
      history.pushState({ depth: this.stack.length - 1 }, '');
    } catch {
      // Sans historique, le retour reste possible par les boutons de l'interface.
    }
  }

  /** Ouvre un écran. Un écran de détail remplace celui du même type déjà affiché. */
  go(route: Route): void {
    const top = this.stack[this.stack.length - 1];
    if (top && !isListRoute(top) && top.name === route.name) {
      this.commit([...this.stack.slice(0, -1), route]);
      return;
    }
    this.commit([...this.stack, route]);
    this.pushHistory();
  }

  replace(route: Route): void {
    this.commit([...this.stack.slice(0, -1), route]);
  }

  back(): void {
    if (this.stack.length <= 1) return;
    if (this.useHistory) {
      try {
        history.back();
        return;
      } catch {
        // On retombe sur la pile en mémoire.
      }
    }
    this.commit(this.stack.slice(0, -1));
  }

  /** Revient à la racine d'un onglet (ou d'une vue secondaire). */
  reset(route: Route): void {
    const depth = this.stack.length - 1;
    this.commit([route]);
    if (this.useHistory && depth > 0) {
      try {
        this.ignorePops++;
        history.go(-depth);
      } catch {
        this.ignorePops = 0;
      }
    }
  }

  compose(options: { draftId?: Id; mode?: ReplyMode; relatedMessageId?: Id } = {}): void {
    this.go({ name: 'compose', key: this.composeSeq++, ...options });
  }
}
