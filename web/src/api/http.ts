/**
 * HttpClient : implémentation d'ApiClient contre l'API REST du serveur (docs/API.md).
 * Session par cookie, en-tête anti-CSRF sur toute requête de modification,
 * erreurs traduites en ApiError lisibles, événements SSE avec reconnexion.
 */
import type {
  Account,
  AccountCreate,
  AccountUpdate,
  Address,
  ApiClient,
  ApiErrorBody,
  ApiToken,
  AttachmentMeta,
  AuthStatus,
  ConnectionTestResult,
  ConversationAction,
  ConversationDetail,
  ConversationQuery,
  ConversationSummary,
  ConversationUpdate,
  DeepPartial,
  DiscoverResult,
  Draft,
  DraftInput,
  ExternalAction,
  ExternalActionInput,
  ExternalActionResult,
  ExternalLink,
  ExternalLinkInput,
  Folder,
  Id,
  Label,
  LabelInput,
  MessageAction,
  MessageDetail,
  MessageQuery,
  MessageSummary,
  Overview,
  Page,
  Priority,
  PushSubscriptionInput,
  ReplyMode,
  Rule,
  RuleInput,
  RulePreview,
  ServerEvent,
  Settings,
  Webhook,
  WebhookInput,
} from '@courrier/shared';
import { ApiError } from './errors';

export interface HttpClientOptions {
  /** Racine de l'API ; « /api/v1 » par défaut. */
  baseUrl?: string;
  /** Appelé sur un 401 : la session a expiré. */
  onUnauthorized?: () => void;
  /** Appelé quand le flux d'événements se rétablit après une coupure (l'état a pu changer entre-temps). */
  onReconnect?: () => void;
  /** Injection pour les tests. */
  fetch?: typeof fetch;
}

type Query = Record<string, string | number | boolean | undefined | null>;

const STATUS_MESSAGES: Record<number, string> = {
  400: 'Requête invalide.',
  401: 'Session expirée : reconnectez-vous.',
  403: 'Action non autorisée.',
  404: 'Élément introuvable.',
  409: 'Conflit : cet élément a changé entre-temps.',
  429: 'Trop de requêtes : patientez un instant.',
  502: 'Le serveur de courrier ne répond pas.',
};

const enc = encodeURIComponent;

export class HttpClient implements ApiClient {
  private readonly base: string;
  private readonly options: HttpClientOptions;
  private readonly handlers = new Set<(event: ServerEvent) => void>();
  private source: EventSource | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryDelay = 1000;
  private hadFailure = false;

  constructor(options: HttpClientOptions = {}) {
    this.base = (options.baseUrl ?? '/api/v1').replace(/\/$/, '');
    this.options = options;
  }

  private url(path: string, query?: Query): string {
    let url = `${this.base}${path}`;
    if (query) {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null || value === '') continue;
        params.set(key, typeof value === 'boolean' ? (value ? '1' : '0') : String(value));
      }
      const qs = params.toString();
      if (qs) url += `?${qs}`;
    }
    return url;
  }

  private async request<T>(method: string, path: string, options: { body?: unknown; query?: Query; form?: FormData } = {}): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    // Anti-CSRF : exigé par le serveur pour toute requête de modification par cookie.
    if (method !== 'GET') headers['X-Requested-With'] = 'courrier';
    let body: BodyInit | undefined;
    if (options.form) {
      body = options.form;
    } else if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.body);
    }
    const doFetch = this.options.fetch ?? fetch;
    let response: Response;
    try {
      response = await doFetch(this.url(path, options.query), { method, headers, body, credentials: 'same-origin' });
    } catch {
      throw new ApiError('network', 'Serveur injoignable. Vérifiez votre connexion.', 0);
    }
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    let data: unknown;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = undefined;
      }
    }
    if (!response.ok) {
      if (response.status === 401) this.options.onUnauthorized?.();
      const error = (data as Partial<ApiErrorBody> | undefined)?.error;
      if (response.status === 404 && (!error || error.message?.startsWith('Page'))) {
        throw new ApiError('not_available', "Cette fonction n'est pas encore disponible sur ce serveur.", 404);
      }
      if (error && typeof error.message === 'string') {
        throw new ApiError(error.code ?? 'error', error.message, response.status, error.details);
      }
      throw new ApiError(
        'http',
        STATUS_MESSAGES[response.status] ?? `Le serveur a répondu par une erreur (${response.status}).`,
        response.status,
      );
    }
    return data as T;
  }

  private get<T>(path: string, query?: Query): Promise<T> {
    return this.request<T>('GET', path, { query });
  }

  private send<T>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
    return this.request<T>(method, path, { body });
  }

  // Authentification
  authStatus(): Promise<AuthStatus> {
    return this.get('/auth/status');
  }
  setup(password: string): Promise<void> {
    return this.send('POST', '/auth/setup', { password });
  }
  login(password: string): Promise<void> {
    return this.send('POST', '/auth/login', { password });
  }
  logout(): Promise<void> {
    return this.send('POST', '/auth/logout');
  }

  // Comptes
  discoverAccount(email: string): Promise<DiscoverResult> {
    return this.send('POST', '/accounts/discover', { email });
  }
  testAccount(input: AccountCreate): Promise<ConnectionTestResult> {
    return this.send('POST', '/accounts/test', input);
  }
  listAccounts(): Promise<Account[]> {
    return this.get('/accounts');
  }
  createAccount(input: AccountCreate): Promise<Account> {
    return this.send('POST', '/accounts', input);
  }
  updateAccount(id: Id, patch: AccountUpdate): Promise<Account> {
    return this.send('PATCH', `/accounts/${enc(id)}`, patch);
  }
  deleteAccount(id: Id): Promise<void> {
    return this.send('DELETE', `/accounts/${enc(id)}`);
  }
  syncAccount(id?: Id): Promise<void> {
    return this.send('POST', id ? `/accounts/${enc(id)}/sync` : '/accounts/sync');
  }
  listFolders(accountId: Id): Promise<Folder[]> {
    return this.get(`/accounts/${enc(accountId)}/folders`);
  }
  updateFolder(id: Id, patch: { syncEnabled?: boolean; role?: Folder['role'] }): Promise<Folder> {
    return this.send('PATCH', `/folders/${enc(id)}`, patch);
  }

  // Vue d'ensemble
  getOverview(): Promise<Overview> {
    return this.get('/overview');
  }

  // Conversations
  listConversations(query: ConversationQuery): Promise<Page<ConversationSummary>> {
    return this.get('/conversations', { ...query });
  }
  getConversation(id: Id): Promise<ConversationDetail> {
    return this.get(`/conversations/${enc(id)}`);
  }
  updateConversation(id: Id, patch: ConversationUpdate): Promise<ConversationSummary> {
    return this.send('PATCH', `/conversations/${enc(id)}`, patch);
  }
  conversationAction(id: Id, action: ConversationAction): Promise<void> {
    return this.send('POST', `/conversations/${enc(id)}/actions`, action);
  }
  recordConversationView(id: Id): Promise<void> {
    return this.send('POST', `/conversations/${enc(id)}/view`);
  }
  addConversationLabel(id: Id, labelId: Id): Promise<ConversationSummary> {
    return this.send('PUT', `/conversations/${enc(id)}/labels/${enc(labelId)}`);
  }
  removeConversationLabel(id: Id, labelId: Id): Promise<ConversationSummary> {
    return this.send('DELETE', `/conversations/${enc(id)}/labels/${enc(labelId)}`);
  }
  mergeConversations(ids: Id[]): Promise<ConversationSummary> {
    return this.send('POST', '/conversations/merge', { ids });
  }
  splitConversation(id: Id, messageIds: Id[]): Promise<ConversationSummary> {
    return this.send('POST', `/conversations/${enc(id)}/split`, { messageIds });
  }

  // Messages
  listMessages(query: MessageQuery): Promise<Page<MessageSummary>> {
    return this.get('/messages', { ...query });
  }
  getMessage(id: Id, options?: { remoteImages?: boolean }): Promise<MessageDetail> {
    return this.get(`/messages/${enc(id)}`, options?.remoteImages ? { remoteImages: 1 } : undefined);
  }
  messageAction(id: Id, action: MessageAction): Promise<void> {
    return this.send('POST', `/messages/${enc(id)}/actions`, action);
  }
  moveMessageToConversation(id: Id, conversationId: Id): Promise<ConversationSummary> {
    return this.send('POST', `/messages/${enc(id)}/conversation`, { conversationId });
  }
  addMessageLabel(id: Id, labelId: Id): Promise<void> {
    return this.send('PUT', `/messages/${enc(id)}/labels/${enc(labelId)}`);
  }
  removeMessageLabel(id: Id, labelId: Id): Promise<void> {
    return this.send('DELETE', `/messages/${enc(id)}/labels/${enc(labelId)}`);
  }
  attachmentUrl(messageId: Id, attachmentId: string): string {
    return this.url(`/messages/${enc(messageId)}/attachments/${enc(attachmentId)}`);
  }

  // Brouillons et envoi
  listDrafts(): Promise<Draft[]> {
    return this.get('/drafts');
  }
  getDraft(id: Id): Promise<Draft> {
    return this.get(`/drafts/${enc(id)}`);
  }
  prepareDraft(mode: ReplyMode, relatedMessageId?: Id): Promise<DraftInput> {
    return this.send('POST', '/drafts/prepare', { mode, relatedMessageId });
  }
  createDraft(input: DraftInput): Promise<Draft> {
    return this.send('POST', '/drafts', input);
  }
  updateDraft(id: Id, input: DraftInput): Promise<Draft> {
    return this.send('PUT', `/drafts/${enc(id)}`, input);
  }
  deleteDraft(id: Id): Promise<void> {
    return this.send('DELETE', `/drafts/${enc(id)}`);
  }
  sendDraft(id: Id): Promise<void> {
    return this.send('POST', `/drafts/${enc(id)}/send`);
  }
  uploadDraftAttachment(id: Id, file: Blob, filename: string): Promise<AttachmentMeta> {
    const form = new FormData();
    form.append('file', file, filename);
    return this.request('POST', `/drafts/${enc(id)}/attachments`, { form });
  }
  removeDraftAttachment(id: Id, attachmentId: string): Promise<void> {
    return this.send('DELETE', `/drafts/${enc(id)}/attachments/${enc(attachmentId)}`);
  }
  searchContacts(q: string): Promise<Address[]> {
    return this.get('/contacts', { q });
  }

  // Libellés
  listLabels(): Promise<Label[]> {
    return this.get('/labels');
  }
  createLabel(input: LabelInput): Promise<Label> {
    return this.send('POST', '/labels', input);
  }
  updateLabel(id: Id, patch: Partial<LabelInput>): Promise<Label> {
    return this.send('PATCH', `/labels/${enc(id)}`, patch);
  }
  deleteLabel(id: Id): Promise<void> {
    return this.send('DELETE', `/labels/${enc(id)}`);
  }
  recordLabelView(id: Id): Promise<void> {
    return this.send('POST', `/labels/${enc(id)}/view`);
  }
  reorderLabels(ids: Id[]): Promise<void> {
    return this.send('POST', '/labels/reorder', { ids });
  }

  // Règles
  listRules(): Promise<Rule[]> {
    return this.get('/rules');
  }
  createRule(input: RuleInput): Promise<Rule> {
    return this.send('POST', '/rules', input);
  }
  updateRule(id: Id, input: Partial<RuleInput>): Promise<Rule> {
    return this.send('PATCH', `/rules/${enc(id)}`, input);
  }
  deleteRule(id: Id): Promise<void> {
    return this.send('DELETE', `/rules/${enc(id)}`);
  }
  previewRule(input: Pick<RuleInput, 'conditions'>): Promise<RulePreview> {
    return this.send('POST', '/rules/preview', { conditions: input.conditions });
  }
  applyRule(id: Id): Promise<{ matched: number }> {
    return this.send('POST', `/rules/${enc(id)}/apply`);
  }
  reorderRules(ids: Id[]): Promise<void> {
    return this.send('POST', '/rules/reorder', { ids });
  }

  suggestRule(messageId: Id): Promise<RuleInput> {
    return this.send('POST', '/rules/suggest', { messageId });
  }

  // Réglages
  getSettings(): Promise<Settings> {
    return this.get('/settings');
  }
  updateSettings(patch: DeepPartial<Settings>): Promise<Settings> {
    return this.send('PATCH', '/settings', patch);
  }

  // Notifications push
  getPushPublicKey(): Promise<{ publicKey: string | null }> {
    return this.get('/push/public-key');
  }
  subscribePush(subscription: PushSubscriptionInput): Promise<void> {
    return this.send('POST', '/push/subscriptions', subscription);
  }
  unsubscribePush(endpoint: string): Promise<void> {
    return this.send('DELETE', '/push/subscriptions', { endpoint });
  }
  testPush(priority: Priority): Promise<void> {
    return this.send('POST', '/push/test', { priority });
  }

  // Interopérabilité
  listTokens(): Promise<ApiToken[]> {
    return this.get('/tokens');
  }
  createToken(input: { name: string; scopes: Array<'read' | 'write'> }): Promise<ApiToken> {
    return this.send('POST', '/tokens', input);
  }
  deleteToken(id: Id): Promise<void> {
    return this.send('DELETE', `/tokens/${enc(id)}`);
  }
  listWebhooks(): Promise<Webhook[]> {
    return this.get('/webhooks');
  }
  createWebhook(input: WebhookInput): Promise<Webhook> {
    return this.send('POST', '/webhooks', input);
  }
  updateWebhook(id: Id, patch: Partial<WebhookInput>): Promise<Webhook> {
    return this.send('PATCH', `/webhooks/${enc(id)}`, patch);
  }
  deleteWebhook(id: Id): Promise<void> {
    return this.send('DELETE', `/webhooks/${enc(id)}`);
  }
  testWebhook(id: Id): Promise<{ ok: boolean; status?: number; error?: string }> {
    return this.send('POST', `/webhooks/${enc(id)}/test`);
  }
  listExternalActions(): Promise<ExternalAction[]> {
    return this.get('/external-actions');
  }
  createExternalAction(input: ExternalActionInput): Promise<ExternalAction> {
    return this.send('POST', '/external-actions', input);
  }
  updateExternalAction(id: Id, patch: Partial<ExternalActionInput>): Promise<ExternalAction> {
    return this.send('PATCH', `/external-actions/${enc(id)}`, patch);
  }
  deleteExternalAction(id: Id): Promise<void> {
    return this.send('DELETE', `/external-actions/${enc(id)}`);
  }
  runExternalAction(conversationId: Id, actionId: Id): Promise<ExternalActionResult> {
    return this.send('POST', `/conversations/${enc(conversationId)}/external-actions/${enc(actionId)}`);
  }
  addLink(conversationId: Id, input: ExternalLinkInput): Promise<ExternalLink> {
    return this.send('POST', `/conversations/${enc(conversationId)}/links`, input);
  }
  removeLink(conversationId: Id, linkId: Id): Promise<void> {
    return this.send('DELETE', `/conversations/${enc(conversationId)}/links/${enc(linkId)}`);
  }

  // Temps réel : une seule connexion SSE partagée, rétablie avec attente progressive.
  subscribe(handler: (event: ServerEvent) => void): () => void {
    this.handlers.add(handler);
    if (!this.source && this.retryTimer === null) this.connect();
    return () => {
      this.handlers.delete(handler);
      if (this.handlers.size === 0) this.disconnect();
    };
  }

  private connect(): void {
    if (typeof EventSource === 'undefined' || this.handlers.size === 0) return;
    const source = new EventSource(this.url('/events'), { withCredentials: true });
    this.source = source;
    source.onopen = () => {
      this.retryDelay = 1000;
      if (this.hadFailure) {
        this.hadFailure = false;
        this.options.onReconnect?.();
      }
    };
    source.onmessage = (message) => {
      let event: ServerEvent;
      try {
        event = JSON.parse(String(message.data)) as ServerEvent;
      } catch {
        return;
      }
      for (const h of [...this.handlers]) h(event);
    };
    source.onerror = () => {
      // On reprend la main sur la reconnexion pour maîtriser l'attente (1 s → 30 s).
      source.close();
      if (this.source === source) this.source = null;
      this.hadFailure = true;
      if (this.handlers.size === 0 || this.retryTimer !== null) return;
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this.connect();
      }, this.retryDelay);
      this.retryDelay = Math.min(this.retryDelay * 2, 30_000);
    };
  }

  private disconnect(): void {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.source?.close();
    this.source = null;
  }
}
