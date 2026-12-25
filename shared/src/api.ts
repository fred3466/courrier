/**
 * Interface unique d'accès aux données pour l'interface web.
 * Deux implémentations : HttpClient (API REST réelle, voir docs/API.md)
 * et DemoClient (données fictives en mémoire, sans serveur).
 */
import type {
  Account,
  AccountCreate,
  AccountUpdate,
  Address,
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
} from './types';

export interface ApiClient {
  // Authentification
  authStatus(): Promise<AuthStatus>;
  setup(password: string): Promise<void>;
  login(password: string): Promise<void>;
  logout(): Promise<void>;

  // Comptes
  discoverAccount(email: string): Promise<DiscoverResult>;
  testAccount(input: AccountCreate): Promise<ConnectionTestResult>;
  listAccounts(): Promise<Account[]>;
  createAccount(input: AccountCreate): Promise<Account>;
  updateAccount(id: Id, patch: AccountUpdate): Promise<Account>;
  deleteAccount(id: Id): Promise<void>;
  /** Sans identifiant : tous les comptes. */
  syncAccount(id?: Id): Promise<void>;
  listFolders(accountId: Id): Promise<Folder[]>;
  updateFolder(id: Id, patch: { syncEnabled?: boolean; role?: Folder['role'] }): Promise<Folder>;

  // Vue d'ensemble
  getOverview(): Promise<Overview>;

  // Conversations
  listConversations(query: ConversationQuery): Promise<Page<ConversationSummary>>;
  getConversation(id: Id): Promise<ConversationDetail>;
  updateConversation(id: Id, patch: ConversationUpdate): Promise<ConversationSummary>;
  conversationAction(id: Id, action: ConversationAction): Promise<void>;
  /** Enregistre une consultation (alimente la chaleur). */
  recordConversationView(id: Id): Promise<void>;
  addConversationLabel(id: Id, labelId: Id): Promise<ConversationSummary>;
  removeConversationLabel(id: Id, labelId: Id): Promise<ConversationSummary>;
  mergeConversations(ids: Id[]): Promise<ConversationSummary>;
  /** Sort des messages d'une conversation pour en créer une nouvelle. */
  splitConversation(id: Id, messageIds: Id[]): Promise<ConversationSummary>;

  // Messages
  listMessages(query: MessageQuery): Promise<Page<MessageSummary>>;
  getMessage(id: Id, options?: { remoteImages?: boolean }): Promise<MessageDetail>;
  messageAction(id: Id, action: MessageAction): Promise<void>;
  /** Regroupement arbitraire : rattache un message à une autre conversation. */
  moveMessageToConversation(id: Id, conversationId: Id): Promise<ConversationSummary>;
  addMessageLabel(id: Id, labelId: Id): Promise<void>;
  removeMessageLabel(id: Id, labelId: Id): Promise<void>;
  attachmentUrl(messageId: Id, attachmentId: string): string;

  // Brouillons et envoi (unifiés, tous comptes)
  listDrafts(): Promise<Draft[]>;
  getDraft(id: Id): Promise<Draft>;
  /** Prépare une réponse ou un transfert (destinataires, sujet, citation). */
  prepareDraft(mode: ReplyMode, relatedMessageId?: Id): Promise<DraftInput>;
  createDraft(input: DraftInput): Promise<Draft>;
  updateDraft(id: Id, input: DraftInput): Promise<Draft>;
  deleteDraft(id: Id): Promise<void>;
  sendDraft(id: Id): Promise<void>;
  uploadDraftAttachment(id: Id, file: Blob, filename: string): Promise<AttachmentMeta>;
  removeDraftAttachment(id: Id, attachmentId: string): Promise<void>;
  searchContacts(q: string): Promise<Address[]>;

  // Libellés
  listLabels(): Promise<Label[]>;
  createLabel(input: LabelInput): Promise<Label>;
  updateLabel(id: Id, patch: Partial<LabelInput>): Promise<Label>;
  deleteLabel(id: Id): Promise<void>;
  recordLabelView(id: Id): Promise<void>;
  reorderLabels(ids: Id[]): Promise<void>;

  // Règles
  listRules(): Promise<Rule[]>;
  createRule(input: RuleInput): Promise<Rule>;
  updateRule(id: Id, input: Partial<RuleInput>): Promise<Rule>;
  deleteRule(id: Id): Promise<void>;
  /** Aperçu en direct de ce qu'une règle attraperait. */
  previewRule(input: Pick<RuleInput, 'conditions'>): Promise<RulePreview>;
  applyRule(id: Id): Promise<{ matched: number }>;
  /** Règle préremplie à partir d'un message (interlocuteurs + variante du sujet). */
  suggestRule(messageId: Id): Promise<RuleInput>;
  /** Nouvel ordre d'application ; les règles non citées suivent, dans leur ordre actuel. */
  reorderRules?(ids: Id[]): Promise<void>;

  // Réglages
  getSettings(): Promise<Settings>;
  updateSettings(patch: DeepPartial<Settings>): Promise<Settings>;

  // Notifications push
  getPushPublicKey(): Promise<{ publicKey: string | null }>;
  subscribePush(subscription: PushSubscriptionInput): Promise<void>;
  unsubscribePush(endpoint: string): Promise<void>;
  testPush(priority: Priority): Promise<void>;

  // Interopérabilité
  listTokens(): Promise<ApiToken[]>;
  createToken(input: { name: string; scopes: Array<'read' | 'write'> }): Promise<ApiToken>;
  deleteToken(id: Id): Promise<void>;
  listWebhooks(): Promise<Webhook[]>;
  createWebhook(input: WebhookInput): Promise<Webhook>;
  updateWebhook(id: Id, patch: Partial<WebhookInput>): Promise<Webhook>;
  deleteWebhook(id: Id): Promise<void>;
  testWebhook(id: Id): Promise<{ ok: boolean; status?: number; error?: string }>;
  listExternalActions(): Promise<ExternalAction[]>;
  createExternalAction(input: ExternalActionInput): Promise<ExternalAction>;
  updateExternalAction(id: Id, patch: Partial<ExternalActionInput>): Promise<ExternalAction>;
  deleteExternalAction(id: Id): Promise<void>;
  runExternalAction(conversationId: Id, actionId: Id): Promise<ExternalActionResult>;
  addLink(conversationId: Id, input: ExternalLinkInput): Promise<ExternalLink>;
  removeLink(conversationId: Id, linkId: Id): Promise<void>;

  // Temps réel
  /** S'abonne aux événements du serveur ; renvoie la fonction de désabonnement. */
  subscribe(handler: (event: ServerEvent) => void): () => void;
}
