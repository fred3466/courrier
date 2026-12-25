/**
 * Contrat de données partagé entre le serveur et l'interface.
 * Source de vérité unique : toute réponse de l'API doit être conforme à ces types.
 */

// ───────────────────────────── Primitives ─────────────────────────────

/** Identifiant opaque (chaîne). Ne jamais en déduire un sens. */
export type Id = string;
/** Date ISO 8601 en UTC, ex. "2026-12-24T17:20:00.000Z". */
export type IsoDate = string;

/** 0 = muette, 1 = basse, 2 = normale, 3 = haute, 4 = urgente. */
export type Priority = 0 | 1 | 2 | 3 | 4;

export interface Address {
  name?: string;
  address: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
  total?: number;
}

export type DeepPartial<T> = T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;

/** Format d'erreur de l'API : statut HTTP + ce corps JSON. */
export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}

// ───────────────────────────── Authentification ─────────────────────────────

export interface AuthStatus {
  /** Vrai tant qu'aucun mot de passe d'accès n'a été défini (premier lancement). */
  setupRequired: boolean;
  authenticated: boolean;
  /** Mode démonstration : données fictives, aucun serveur de courrier réel. */
  demo: boolean;
  version: string;
}

// ───────────────────────────── Comptes ─────────────────────────────

export type AuthKind = 'password' | 'app-password' | 'oauth2';
export type Security = 'tls' | 'starttls' | 'none';

export interface ServerEndpoint {
  host: string;
  port: number;
  security: Security;
  /** Accepter un certificat non reconnu (serveur personnel auto-signé). Faux par défaut. */
  allowInvalidCert?: boolean;
}

export type AccountState = 'idle' | 'syncing' | 'error' | 'auth-error' | 'offline' | 'disabled';

export interface AccountStatus {
  state: AccountState;
  lastSyncAt?: IsoDate;
  error?: string;
  progress?: { done: number; total: number; folder?: string };
}

export interface Account {
  id: Id;
  email: string;
  /** Nom d'expéditeur affiché aux destinataires. */
  displayName: string;
  /** Nom court affiché dans l'interface (« Perso », « Pro »). */
  label: string;
  color: string;
  providerId?: string;
  imap: ServerEndpoint;
  smtp: ServerEndpoint;
  username: string;
  authKind: AuthKind;
  enabled: boolean;
  signature?: string;
  /** Profondeur d'historique synchronisée, en jours. */
  syncDays: number;
  status: AccountStatus;
  createdAt: IsoDate;
}

export interface AccountCreate {
  email: string;
  displayName: string;
  label?: string;
  color?: string;
  providerId?: string;
  imap: ServerEndpoint;
  smtp: ServerEndpoint;
  username: string;
  /** Jamais renvoyé par l'API ; chiffré au repos. */
  password: string;
  authKind: AuthKind;
  signature?: string;
  syncDays?: number;
}

export type AccountUpdate = Partial<Omit<AccountCreate, 'email'>> & { enabled?: boolean };

export interface SetupHelp {
  title: string;
  steps: string[];
  url?: string;
}

/** Résultat de la détection automatique à partir d'une adresse e-mail. */
export interface DiscoverResult {
  email: string;
  domain: string;
  providerId?: string;
  providerName?: string;
  imap?: ServerEndpoint;
  smtp?: ServerEndpoint;
  username?: string;
  authKind: AuthKind;
  source: 'preset' | 'ispdb' | 'mx' | 'srv' | 'guess' | 'none';
  confidence: 'high' | 'medium' | 'low';
  /** Aide contextuelle (ex. création d'un mot de passe d'application Gmail). */
  help?: SetupHelp;
  /** Autres configurations plausibles (ex. domaine avec plusieurs MX). */
  alternatives?: Array<{ label: string; imap: ServerEndpoint; smtp: ServerEndpoint }>;
  warnings?: string[];
}

export type ConnectionErrorCode = 'auth' | 'network' | 'tls' | 'timeout' | 'unknown';

export interface ConnectionCheck {
  ok: boolean;
  code?: ConnectionErrorCode;
  error?: string;
}

export interface ConnectionTestResult {
  imap: ConnectionCheck;
  smtp: ConnectionCheck;
}

export type FolderRole = 'inbox' | 'sent' | 'drafts' | 'trash' | 'spam' | 'archive' | 'all' | 'other';

export interface Folder {
  id: Id;
  accountId: Id;
  path: string;
  name: string;
  role: FolderRole;
  syncEnabled: boolean;
  total: number;
  unread: number;
}

// ───────────────────────────── Messages ─────────────────────────────

export interface MessageFlags {
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  draft: boolean;
}

export interface AttachmentMeta {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  inline: boolean;
  contentId?: string;
}

export interface MessageSummary {
  id: Id;
  accountId: Id;
  folderId: Id;
  folderRole: FolderRole;
  conversationId: Id;
  subject: string;
  from: Address;
  to: Address[];
  cc: Address[];
  date: IsoDate;
  snippet: string;
  flags: MessageFlags;
  hasAttachments: boolean;
  /** 'out' = envoyé par l'un des comptes de l'utilisateur. */
  direction: 'in' | 'out';
  /** Libellés posés sur ce message précis (en plus de ceux de la conversation). */
  labelIds: Id[];
  /** Taille du message en octets, pièces jointes comprises ; absente si inconnue. */
  size?: number;
  /** Nom du dossier, utile quand `folderRole` ne suffit pas ('other', 'all'). */
  folderName?: string;
}

export interface MessageDetail extends MessageSummary {
  bcc: Address[];
  replyTo: Address[];
  messageId?: string;
  inReplyTo?: string;
  references: string[];
  /** HTML assaini côté serveur ; images distantes bloquées sauf demande explicite. */
  bodyHtml?: string;
  bodyText?: string;
  attachments: AttachmentMeta[];
  /** Vrai si des images distantes ont été bloquées. */
  hasRemoteImages: boolean;
  size: number;
}

export type MessageAction =
  | { action: 'markRead' }
  | { action: 'markUnread' }
  | { action: 'flag' }
  | { action: 'unflag' }
  | { action: 'archive' }
  | { action: 'trash' }
  | { action: 'spam' }
  | { action: 'moveToInbox' };

export type MessageView = 'inbox' | 'sent' | 'drafts' | 'all';

export interface MessageQuery {
  view: MessageView;
  accountId?: Id;
  q?: string;
  cursor?: string;
  limit?: number;
}

// ───────────────────────────── Conversations ─────────────────────────────

/**
 * 'manual' : couleur choisie ; 'auto' : couleur calculée d'après la chaleur ;
 * 'inherit' (conversations uniquement) : couleur du libellé principal, sinon du compte.
 */
export type ColorMode = 'manual' | 'auto' | 'inherit';

/** Comment la conversation a été constituée. */
export type ConversationIdentity = 'thread' | 'rule' | 'manual';

export interface ConversationSummary {
  id: Id;
  title: string;
  /** Interlocuteurs hors utilisateur, du plus récent au plus ancien (6 au plus). */
  participants: Address[];
  accountIds: Id[];
  messageCount: number;
  unreadCount: number;
  hasAttachments: boolean;
  hasDraft: boolean;
  flagged: boolean;
  lastMessageAt: IsoDate;
  lastIncomingAt?: IsoDate;
  snippet: string;
  lastFrom: Address;
  lastDirection: 'in' | 'out';
  /** Libellés effectifs : ceux de la conversation et ceux de ses messages. */
  labelIds: Id[];
  /** Priorité fixée explicitement, sinon null. */
  priority: Priority | null;
  /** Priorité explicite, sinon la plus haute de ses libellés, sinon 2. */
  effectivePriority: Priority;
  colorMode: ColorMode;
  /** Couleur manuelle, sinon null. */
  color: string | null;
  /** Couleur à afficher, déjà résolue par le serveur. */
  effectiveColor: string;
  /** Score de chaleur, de 0 à 100. */
  heat: number;
  pinned: boolean;
  muted: boolean;
  /** Au moins un message dans une boîte de réception. */
  inInbox: boolean;
  identity: ConversationIdentity;
  /** Taille du dernier message, en octets ; absente si inconnue. */
  size?: number;
  /** Compte et dossier où se trouve le dernier message. */
  lastFolder?: { accountId: Id; role: FolderRole; name: string };
}

export interface ConversationDetail extends ConversationSummary {
  /** Tous les messages, reçus et envoyés, tous comptes confondus, du plus ancien au plus récent. */
  messages: MessageSummary[];
  links: ExternalLink[];
  ruleIds: Id[];
}

export interface ConversationUpdate {
  /** null = revenir au titre automatique. */
  title?: string | null;
  priority?: Priority | null;
  colorMode?: ColorMode;
  color?: string | null;
  pinned?: boolean;
  muted?: boolean;
}

export type ConversationAction = MessageAction;

export type SortMode = 'heat' | 'date' | 'priority';

/** Vue de liste. `label:<id>` = conversations d'un libellé. */
export type ConversationView =
  | 'inbox'
  | 'all'
  | 'unread'
  | 'flagged'
  | 'sent'
  | 'archive'
  | 'trash'
  | 'spam'
  | `label:${string}`;

export interface ConversationQuery {
  view: ConversationView;
  sort?: SortMode;
  accountId?: Id;
  /** Recherche plein texte. */
  q?: string;
  minPriority?: Priority;
  cursor?: string;
  limit?: number;
}

// ───────────────────────────── Libellés ─────────────────────────────

export interface NotifyPolicy {
  enabled: boolean;
  /** Notification sonore (sinon silencieuse). */
  sound: boolean;
  urgency: 'low' | 'normal' | 'high';
  /** Reste affichée jusqu'à action de l'utilisateur. */
  persistent: boolean;
  bypassQuietHours: boolean;
}

export type NotifyOverride = Partial<NotifyPolicy>;

export interface Label {
  id: Id;
  name: string;
  description?: string;
  colorMode: 'manual' | 'auto';
  color: string;
  effectiveColor: string;
  priority: Priority;
  pinned: boolean;
  position: number;
  /** Surcharge de la politique de notification ; null = suit la priorité. */
  notify: NotifyOverride | null;
  conversationCount: number;
  unreadCount: number;
  heat: number;
  lastActivityAt?: IsoDate;
  ruleCount: number;
  createdAt: IsoDate;
}

export interface LabelInput {
  name: string;
  description?: string;
  colorMode?: 'manual' | 'auto';
  color?: string;
  priority?: Priority;
  pinned?: boolean;
  notify?: NotifyOverride | null;
}

// ───────────────────────────── Règles ─────────────────────────────

export type ParticipantField = 'from' | 'to' | 'cc';

export interface ParticipantCondition {
  /** Adresses complètes, domaines (« @exemple.fr ») ou jokers (« *@exemple.fr »). */
  values: string[];
  fields: ParticipantField[];
  /** 'any' : au moins une valeur trouvée ; 'all' : toutes. */
  mode: 'any' | 'all';
}

export interface SubjectCondition {
  /** 'variant' : même sujet aux préfixes, balises et petites différences près. */
  mode: 'contains' | 'equals' | 'variant' | 'regex';
  value: string;
  /** Seuil de ressemblance pour 'variant', de 0 à 1 (défaut 0,75). */
  threshold?: number;
}

export interface RuleConditions {
  /** 'all' : toutes les conditions présentes ; 'any' : au moins une. */
  match: 'all' | 'any';
  participants?: ParticipantCondition;
  subject?: SubjectCondition;
  body?: { contains: string };
  accountIds?: Id[];
  hasAttachment?: boolean;
}

export type RuleTarget =
  | {
      kind: 'label';
      labelId: Id;
      /** 'conversation' : toute la conversation reçoit le libellé ; 'message' : le message seul. */
      scope: 'conversation' | 'message';
    }
  | {
      /** Les messages correspondants rejoignent une conversation unique. */
      kind: 'conversation';
      /** null à la création = le serveur crée la conversation (avec `title`). */
      conversationId: Id | null;
      title?: string;
    };

export interface RuleActions {
  setPriority?: Priority;
  markRead?: boolean;
  archive?: boolean;
}

export interface Rule {
  id: Id;
  name: string;
  enabled: boolean;
  conditions: RuleConditions;
  target: RuleTarget;
  actions: RuleActions;
  position: number;
  matchCount: number;
  lastMatchedAt?: IsoDate;
  createdAt: IsoDate;
  /** Règle désactivée par le serveur : raison à afficher (ex. expression régulière trop lente). */
  error?: string;
}

export interface RuleInput {
  name: string;
  enabled?: boolean;
  conditions: RuleConditions;
  target: RuleTarget;
  actions?: RuleActions;
  /** Appliquer aussi au courrier déjà reçu. */
  applyToExisting?: boolean;
}

export interface RulePreview {
  matchCount: number;
  sample: MessageSummary[];
}

/** Faits minimaux sur un message, pour évaluer une règle. */
export interface RuleFacts {
  accountId: Id;
  from: Address;
  to: Address[];
  cc: Address[];
  subject: string;
  text?: string;
  hasAttachments: boolean;
}

// ───────────────────────────── Brouillons et envoi ─────────────────────────────

export type ReplyMode = 'new' | 'reply' | 'replyAll' | 'forward';

export interface DraftInput {
  accountId: Id;
  to: Address[];
  cc: Address[];
  bcc: Address[];
  subject: string;
  bodyText: string;
  bodyHtml?: string;
  replyMode?: ReplyMode;
  /** Message auquel on répond ou que l'on transfère. */
  relatedMessageId?: Id;
}

export interface Draft extends DraftInput {
  id: Id;
  conversationId?: Id;
  attachments: AttachmentMeta[];
  updatedAt: IsoDate;
  status: 'draft' | 'sending' | 'error';
  error?: string;
  /** 'remote' : trouvé dans le dossier Brouillons d'un compte. */
  origin: 'local' | 'remote';
}

// ───────────────────────────── Réglages ─────────────────────────────

export type SwipeAction = 'none' | 'archive' | 'trash' | 'toggleRead' | 'flag' | 'label' | 'priority';

/** Lignes de texte d'un élément de liste. */
export type RowLine = 'subject' | 'who' | 'preview';

/** Aspect d'une ligne lue ou non lue ; null = valeur du thème. */
export interface RowStateStyle {
  subject: string | null;
  bold: boolean | null;
  background: string | null;
}

/** Couleurs des lignes, séparément pour chaque thème et chaque état. */
export interface RowColors {
  light: { unread: RowStateStyle; read: RowStateStyle };
  dark: { unread: RowStateStyle; read: RowStateStyle };
}

/** Ce qu'un préréglage mémorise : la présentation des lignes, ni le thème, ni le tri, ni les balayages. */
export type DisplayLook = Required<
  Pick<
    DisplaySettings,
    | 'density' | 'lineOrder' | 'previewLines' | 'previewHeight' | 'senderFormat' | 'boldWho' | 'textScale'
    | 'showAvatars' | 'showAccountStripe' | 'accountTab' | 'sizePlace' | 'datePlace' | 'dateFormat' | 'starPlace'
    | 'showLabelChips' | 'chipsPlace' | 'showAttachmentIcon' | 'attachmentPlace' | 'showPriorityBadge' | 'priorityPlace'
    | 'showMessageCount' | 'showUnreadCount' | 'showHeatBar' | 'colorTarget' | 'colorSource' | 'cornerMarker' | 'rowColors'
  >
>;

/** Préréglage enregistré par l'utilisateur. */
export interface DisplayPreset {
  id: Id;
  name: string;
  look: DisplayLook;
}

/** Présentation des listes, entièrement réglable (inspirée d'AquaMail). */
export interface DisplaySettings {
  theme: 'system' | 'light' | 'dark';
  density: 'compact' | 'normal' | 'comfortable';
  /** Échelle du texte, de 0,85 à 1,3. */
  fontScale: number;
  /** Lignes d'aperçu du contenu : 0 à 3. */
  previewLines: 0 | 1 | 2 | 3;
  showAvatars: boolean;
  showAccountStripe: boolean;
  showLabelChips: boolean;
  showHeatBar: boolean;
  showPriorityBadge: boolean;
  showAttachmentIcon: boolean;
  /** Expéditeur en première ligne (sinon le sujet) ; ignoré si `lineOrder` est fourni. */
  senderFirst: boolean;
  groupByDate: boolean;
  /** Comment la couleur de repère est rendue. */
  colorTarget: 'none' | 'stripe' | 'background' | 'dot';
  dateFormat: 'relative' | 'absolute' | 'absoluteTime';
  defaultSort: SortMode;
  /** Boîte de réception en conversations ou en messages à plat. */
  inboxMode: 'conversations' | 'messages';
  swipeLeft: SwipeAction;
  swipeRight: SwipeAction;

  /** Ordre des trois lignes ; absent : déduit de `senderFirst`. */
  lineOrder?: RowLine[];
  /** 'content' : la hauteur suit le texte ; 'fixed' : `previewLines` lignes toujours réservées. */
  previewHeight: 'content' | 'fixed';
  senderFormat: 'name' | 'nameAddress' | 'address';
  /** Interlocuteurs en gras tant qu'il reste du non lu. */
  boldWho: boolean;
  /** Taille de chaque texte, de 0,7 à 1,5, multipliée par `fontScale`. */
  textScale: { subject: number; who: number; preview: number };
  /** Onglet à la couleur du compte, collé au bord supérieur. */
  accountTab: 'none' | 'name' | 'address' | 'addressFolder';
  /** Taille du message : onglet en haut à droite, ou colonne de droite. */
  sizePlace: 'none' | 'tab' | 'column';
  datePlace: 'none' | 'line' | 'column';
  /** 'icons' : seulement si le suivi est posé ; 'column' : toujours visible, à toucher. */
  starPlace: 'none' | 'icons' | 'column';
  chipsPlace: 'auto' | 'line' | 'below';
  /** 'line' : au bout de la deuxième ligne ; 'date' : à côté de la date. */
  attachmentPlace: 'line' | 'date';
  /** 'start' : en tête de la première ligne. */
  priorityPlace: 'date' | 'start';
  showMessageCount: boolean;
  showUnreadCount: boolean;
  /** D'où vient la couleur de repère (liseré, fond, point). */
  colorSource: 'conversation' | 'heat' | 'account';
  /** Triangle de couleur dans le coin supérieur gauche. */
  cornerMarker: 'none' | 'conversation' | 'heat' | 'priority' | 'unread';
  rowColors: RowColors;
  /** Préréglage d'où part la présentation actuelle : identifiant intégré ou enregistré. */
  presetId: Id;
  /** Préréglages enregistrés par l'utilisateur. */
  presets: DisplayPreset[];
}

export interface HeatSettings {
  /** Poids relatifs, de 0 à 1. */
  recencyWeight: number;
  unreadWeight: number;
  viewsWeight: number;
  priorityWeight: number;
  recencyHalfLifeHours: number;
  viewsHalfLifeDays: number;
  coldColor: string;
  warmColor: string;
  hotColor: string;
}

export interface QuietHours {
  enabled: boolean;
  /** "HH:MM", heure locale du serveur. */
  start: string;
  end: string;
}

export interface NotificationSettings {
  /** Politique par priorité, indexée de 0 à 4. */
  byPriority: [NotifyPolicy, NotifyPolicy, NotifyPolicy, NotifyPolicy, NotifyPolicy];
  quietHours: QuietHours;
  /** Ne notifier que le courrier arrivant en boîte de réception. */
  onlyInbox: boolean;
}

export interface SyncSettings {
  pollMinutes: number;
  defaultSyncDays: number;
  remoteImages: 'never' | 'ask' | 'always';
}

export interface Settings {
  display: DisplaySettings;
  heat: HeatSettings;
  notifications: NotificationSettings;
  sync: SyncSettings;
}

// ───────────────────────────── Vue d'ensemble et notifications ─────────────────────────────

export interface Overview {
  inboxUnread: number;
  inboxCount: number;
  draftCount: number;
  byAccount: Record<Id, { unread: number }>;
  byLabel: Record<Id, { unread: number; heat: number }>;
  syncing: boolean;
}

export interface AppNotification {
  id: Id;
  conversationId: Id;
  messageId: Id;
  title: string;
  body: string;
  priority: Priority;
  sound: boolean;
  createdAt: IsoDate;
}

/** Abonnement Web Push tel que fourni par le navigateur (PushSubscription.toJSON()). */
export interface PushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

// ───────────────────────────── Interopérabilité ─────────────────────────────

export interface ApiToken {
  id: Id;
  name: string;
  scopes: Array<'read' | 'write'>;
  createdAt: IsoDate;
  lastUsedAt?: IsoDate;
  /** Présent uniquement dans la réponse de création. */
  token?: string;
}

export type WebhookEvent =
  | 'message.received'
  | 'message.sent'
  | 'conversation.updated'
  | 'conversation.label_added'
  | 'conversation.priority_changed'
  | 'label.updated';

export interface Webhook {
  id: Id;
  name: string;
  url: string;
  events: WebhookEvent[];
  enabled: boolean;
  /** Filtre : uniquement ces libellés (vide = tous). */
  labelIds: Id[];
  minPriority?: Priority;
  hasSecret: boolean;
  lastStatus?: { at: IsoDate; ok: boolean; status?: number; error?: string };
  createdAt: IsoDate;
}

export interface WebhookInput {
  name: string;
  url: string;
  events: WebhookEvent[];
  enabled?: boolean;
  labelIds?: Id[];
  minPriority?: Priority;
  /** Clé de signature HMAC-SHA256 (en-tête X-Courrier-Signature). */
  secret?: string;
}

/** Corps envoyé aux webhooks et aux actions externes. */
export interface WebhookPayload {
  event: WebhookEvent | 'action.run' | 'test';
  at: IsoDate;
  conversation?: ConversationSummary;
  message?: MessageSummary;
  label?: Label;
  actionId?: Id;
}

/** Lien entre une conversation et un objet d'un autre logiciel de la suite. */
export interface ExternalLink {
  id: Id;
  conversationId: Id;
  /** Identifiant du logiciel, ex. "projets". */
  app: string;
  /** Type d'objet, ex. "projet", "tache". */
  kind: string;
  externalId: string;
  title?: string;
  url?: string;
  createdAt: IsoDate;
}

export type ExternalLinkInput = Omit<ExternalLink, 'id' | 'conversationId' | 'createdAt'>;

/** Bouton d'action affiché dans une conversation : envoie la conversation à un autre logiciel. */
export interface ExternalAction {
  id: Id;
  name: string;
  app: string;
  url: string;
  icon?: string;
  enabled: boolean;
}

export type ExternalActionInput = Omit<ExternalAction, 'id'>;

export interface ExternalActionResult {
  ok: boolean;
  status?: number;
  error?: string;
  /** Lien créé si le logiciel distant a renvoyé { link: ExternalLinkInput }. */
  link?: ExternalLink;
}

// ───────────────────────────── Événements temps réel (SSE) ─────────────────────────────

export type ServerEvent =
  | { type: 'account.status'; accountId: Id; status: AccountStatus }
  | { type: 'message.new'; message: MessageSummary; conversation: ConversationSummary }
  | { type: 'conversation.updated'; conversation: ConversationSummary }
  | { type: 'conversation.removed'; id: Id }
  | { type: 'label.updated'; label: Label }
  | { type: 'label.removed'; id: Id }
  | { type: 'draft.updated'; draft: Draft }
  | { type: 'draft.removed'; id: Id }
  | { type: 'overview'; overview: Overview }
  | { type: 'notification'; notification: AppNotification };
