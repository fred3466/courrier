/**
 * État global de l'application : comptes, libellés, réglages, vue d'ensemble,
 * messages éphémères et confirmations. Alimenté par l'API et par les événements du serveur.
 */
import { DEFAULT_SETTINGS, mergeSettings } from '@courrier/shared';
import type {
  Account,
  ApiClient,
  AuthStatus,
  DeepPartial,
  DisplaySettings,
  HeatSettings,
  Id,
  Label,
  Overview,
  ServerEvent,
  Settings,
} from '@courrier/shared';
import { errorMessage } from '../api/errors';

export interface Toast {
  id: number;
  message: string;
  tone: 'info' | 'success' | 'error';
  action?: { label: string; run: () => void };
}

export interface ConfirmRequest {
  title: string;
  message?: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
}

export interface AppState {
  phase: 'loading' | 'auth' | 'ready' | 'error';
  error: string | null;
  auth: AuthStatus | null;
  demo: boolean;
  accounts: Account[];
  labels: Label[];
  settings: Settings;
  overview: Overview | null;
  /** Incrémentés quand les listes doivent être relues. */
  conversationsVersion: number;
  draftsVersion: number;
  /** Conversations où du courrier vient d'arriver (mise en avant brève). */
  fresh: Record<Id, true>;
  /** Filtre de compte de la réception unifiée ; null = tous les comptes. */
  accountFilter: Id | null;
  toasts: Toast[];
  confirm: (ConfirmRequest & { resolve: (ok: boolean) => void }) | null;
  /** Horloge de l'interface, rafraîchie chaque minute (dates relatives). */
  now: number;
}

type Listener = () => void;

export class AppStore {
  readonly client: ApiClient;
  private state: AppState;
  private readonly listeners = new Set<Listener>();
  private notifyQueued = false;
  private unsubscribe: (() => void) | null = null;
  private clockTimer: ReturnType<typeof setInterval> | null = null;
  private pendingSettings: DeepPartial<Settings> | null = null;
  private settingsTimer: ReturnType<typeof setTimeout> | null = null;
  private toastSeq = 1;
  /** Ouverture d'une conversation depuis une notification (branchée par la navigation). */
  openConversation: (id: Id) => void = () => {};

  constructor(client: ApiClient, demo: boolean) {
    this.client = client;
    this.state = {
      phase: 'loading',
      error: null,
      auth: null,
      demo,
      accounts: [],
      labels: [],
      settings: DEFAULT_SETTINGS,
      overview: null,
      conversationsVersion: 0,
      draftsVersion: 0,
      fresh: {},
      accountFilter: null,
      toasts: [],
      confirm: null,
      now: Date.now(),
    };
  }

  getState = (): AppState => this.state;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Met à jour l'état ; les abonnés sont prévenus une seule fois par micro-tâche. */
  private set(patch: Partial<AppState>): void {
    this.state = { ...this.state, ...patch };
    if (this.notifyQueued) return;
    this.notifyQueued = true;
    queueMicrotask(() => {
      this.notifyQueued = false;
      for (const l of [...this.listeners]) l();
    });
  }

  // ───────────────────────────── Démarrage ─────────────────────────────

  async start(): Promise<void> {
    this.set({ phase: 'loading', error: null });
    try {
      const auth = await this.client.authStatus();
      if (auth.setupRequired || !auth.authenticated) {
        this.set({ phase: 'auth', auth });
        return;
      }
      this.set({ auth, demo: this.state.demo || auth.demo });
      await this.load();
    } catch (error) {
      this.set({ phase: 'error', error: errorMessage(error) });
    }
  }

  private async load(): Promise<void> {
    const [accounts, labels, settings, overview] = await Promise.all([
      this.client.listAccounts(),
      this.client.listLabels(),
      this.client.getSettings(),
      this.client.getOverview(),
    ]);
    this.set({ phase: 'ready', accounts, labels, settings, overview, now: Date.now() });
    this.unsubscribe?.();
    this.unsubscribe = this.client.subscribe((event) => this.handleEvent(event));
    if (this.clockTimer === null) this.clockTimer = setInterval(() => this.set({ now: Date.now() }), 60_000);
  }

  /** La session a expiré (401) : retour à l'écran de connexion. */
  sessionExpired(): void {
    if (this.state.phase === 'ready') void this.start();
  }

  /** Le flux d'événements s'est rétabli : l'état a pu changer pendant la coupure. */
  resync(): void {
    if (this.state.phase !== 'ready') return;
    void this.reloadShared();
    this.set({
      conversationsVersion: this.state.conversationsVersion + 1,
      draftsVersion: this.state.draftsVersion + 1,
    });
  }

  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.clockTimer !== null) clearInterval(this.clockTimer);
    this.clockTimer = null;
  }

  private async reloadShared(): Promise<void> {
    try {
      const [accounts, labels, overview] = await Promise.all([
        this.client.listAccounts(),
        this.client.listLabels(),
        this.client.getOverview(),
      ]);
      this.set({ accounts, labels, overview });
    } catch (error) {
      this.toast(errorMessage(error), 'error');
    }
  }

  // ───────────────────────────── Événements du serveur ─────────────────────────────

  private handleEvent(event: ServerEvent): void {
    const s = this.state;
    switch (event.type) {
      case 'overview':
        this.set({ overview: event.overview });
        break;
      case 'label.updated': {
        const exists = s.labels.some((l) => l.id === event.label.id);
        const labels = exists ? s.labels.map((l) => (l.id === event.label.id ? event.label : l)) : [...s.labels, event.label];
        labels.sort((a, b) => a.position - b.position);
        this.set({ labels });
        break;
      }
      case 'label.removed':
        this.set({ labels: s.labels.filter((l) => l.id !== event.id) });
        break;
      case 'account.status':
        this.set({
          accounts: s.accounts.map((a) => (a.id === event.accountId ? { ...a, status: event.status } : a)),
        });
        break;
      case 'message.new': {
        const id = event.conversation.id;
        this.set({ conversationsVersion: s.conversationsVersion + 1, fresh: { ...s.fresh, [id]: true } });
        setTimeout(() => {
          const { [id]: _gone, ...rest } = this.state.fresh;
          this.set({ fresh: rest });
        }, 4000);
        break;
      }
      case 'conversation.updated':
      case 'conversation.removed':
        this.set({ conversationsVersion: s.conversationsVersion + 1 });
        break;
      case 'draft.updated':
      case 'draft.removed':
        this.set({ draftsVersion: s.draftsVersion + 1 });
        break;
      case 'notification': {
        const n = event.notification;
        this.toast(`${n.title} : ${n.body}`, 'info', n.conversationId ? { label: 'Ouvrir', run: () => this.openConversation(n.conversationId) } : undefined);
        break;
      }
    }
  }

  // ───────────────────────────── Réglages ─────────────────────────────

  /** Applique tout de suite un changement de réglages, puis l'enregistre (regroupé). */
  updateSettings(patch: DeepPartial<Settings>): void {
    this.set({ settings: mergeSettings(this.state.settings, patch) });
    this.pendingSettings = mergeSettings(this.pendingSettings ?? {}, patch);
    if (this.settingsTimer !== null) clearTimeout(this.settingsTimer);
    this.settingsTimer = setTimeout(() => void this.flushSettings(), 350);
  }

  setDisplay(patch: Partial<DisplaySettings>): void {
    this.updateSettings({ display: patch });
  }

  setHeat(patch: Partial<HeatSettings>): void {
    this.updateSettings({ heat: patch });
  }

  private async flushSettings(): Promise<void> {
    const patch = this.pendingSettings;
    this.pendingSettings = null;
    this.settingsTimer = null;
    if (!patch) return;
    try {
      await this.client.updateSettings(patch);
      // La chaleur et le tri par défaut changent l'ordre et les couleurs : on relit.
      if (patch.heat) {
        const labels = await this.client.listLabels();
        this.set({ labels, conversationsVersion: this.state.conversationsVersion + 1 });
      }
    } catch (error) {
      this.toast(`Réglages non enregistrés. ${errorMessage(error)}`, 'error');
      try {
        this.set({ settings: await this.client.getSettings() });
      } catch {
        // On garde l'état local ; la prochaine modification réessaiera.
      }
    }
  }

  // ───────────────────────────── Actions partagées ─────────────────────────────

  setAccountFilter(accountId: Id | null): void {
    this.set({ accountFilter: accountId });
  }

  /** Relève tous les comptes et relit les listes. */
  async refresh(): Promise<void> {
    try {
      await this.client.syncAccount();
      await this.reloadShared();
      this.set({
        conversationsVersion: this.state.conversationsVersion + 1,
        draftsVersion: this.state.draftsVersion + 1,
        now: Date.now(),
      });
    } catch (error) {
      this.toast(errorMessage(error), 'error');
    }
  }

  async refreshLabels(): Promise<void> {
    try {
      this.set({ labels: await this.client.listLabels() });
    } catch (error) {
      this.toast(errorMessage(error), 'error');
    }
  }

  /** Exécute une action ; en cas d'échec, affiche l'erreur et renvoie undefined. */
  async run<T>(action: () => Promise<T>, success?: string): Promise<T | undefined> {
    try {
      const result = await action();
      if (success) this.toast(success, 'success');
      return result;
    } catch (error) {
      this.toast(errorMessage(error), 'error');
      return undefined;
    }
  }

  /** Comme `run`, pour une action sans résultat : vrai si elle a réussi. */
  async attempt(action: () => Promise<unknown>, success?: string): Promise<boolean> {
    try {
      await action();
      if (success) this.toast(success, 'success');
      return true;
    } catch (error) {
      this.toast(errorMessage(error), 'error');
      return false;
    }
  }

  // ───────────────────────────── Messages éphémères et confirmations ─────────────────────────────

  toast(message: string, tone: Toast['tone'] = 'info', action?: Toast['action']): void {
    const id = this.toastSeq++;
    const toasts = [...this.state.toasts.slice(-2), { id, message, tone, action }];
    this.set({ toasts });
    setTimeout(() => this.dismissToast(id), action ? 7000 : 4200);
  }

  dismissToast(id: number): void {
    if (!this.state.toasts.some((t) => t.id === id)) return;
    this.set({ toasts: this.state.toasts.filter((t) => t.id !== id) });
  }

  /** Dialogue de confirmation intégré (jamais window.confirm). */
  confirm(request: ConfirmRequest): Promise<boolean> {
    return new Promise((resolve) => {
      this.state.confirm?.resolve(false);
      this.set({ confirm: { ...request, resolve } });
    });
  }

  answerConfirm(ok: boolean): void {
    const current = this.state.confirm;
    if (!current) return;
    this.set({ confirm: null });
    current.resolve(ok);
  }

  /** Connexion ou premier lancement (écran provisoire, complété en phase 5). */
  async authenticate(password: string): Promise<string | null> {
    try {
      if (this.state.auth?.setupRequired) await this.client.setup(password);
      else await this.client.login(password);
      await this.start();
      return null;
    } catch (error) {
      return errorMessage(error);
    }
  }
}
