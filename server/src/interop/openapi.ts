/**
 * Description OpenAPI 3.1 de l'API. Les schémas sont vérifiés à la compilation contre shared/ : un champ ajouté, retiré
 * ou devenu facultatif dans types.ts fait échouer `npm run typecheck`. Un test compare la liste des routes à celle du serveur
 * et valide de vraies réponses contre ces schémas.
 */
import { LOOK_CHOICES, ROW_LINES, TEXT_SCALE_RANGE } from '@courrier/shared';
import type * as T from '@courrier/shared';
import type { Config } from '../config';

type Schema = Record<string, unknown>;
interface Optional {
  optional: Schema;
}

type IsOptional<O, K extends keyof O> = Record<never, never> extends Pick<O, K> ? true : false;
type Fields<O> = { [K in keyof O]-?: IsOptional<O, K> extends true ? Optional : Schema };

const str: Schema = { type: 'string' };
const id: Schema = { type: 'string', description: 'Identifiant opaque.' };
const date: Schema = { type: 'string', format: 'date-time' };
const int: Schema = { type: 'integer' };
const num: Schema = { type: 'number' };
const bool: Schema = { type: 'boolean' };
const color: Schema = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' };
const oneOf = (...values: string[]): Schema => ({ type: 'string', enum: values });
const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
const list = (items: Schema): Schema => ({ type: 'array', items });
const map = (values: Schema): Schema => ({ type: 'object', additionalProperties: values });
const nullable = (s: Schema): Schema => ({ anyOf: [s, { type: 'null' }] });
const opt = (s: Schema): Optional => ({ optional: s });
const constant = (value: string): Schema => ({ const: value });

function object(fields: Record<string, Schema | Optional>): Schema {
  const properties: Record<string, Schema> = {};
  const required: string[] = [];
  for (const [key, f] of Object.entries(fields)) {
    if ('optional' in f) properties[key] = (f as Optional).optional;
    else {
      properties[key] = f as Schema;
      required.push(key);
    }
  }
  return { type: 'object', properties, ...(required.length ? { required } : {}) };
}
const def = <O>(fields: Fields<O>): Schema => object(fields as Record<string, Schema | Optional>);
/** Même objet, tous champs facultatifs (corps d'un PATCH). */
const partial = (name: string): Schema => ({ description: `Champs de ${name}, tous facultatifs : seuls ceux fournis changent.`, type: 'object', properties: (schemas[name] as { properties: Schema }).properties });

const endpoint = ref('ServerEndpoint');
const priority = ref('Priority');
const address = ref('Address');
const flagSet = { enabled: bool, sound: bool, urgency: oneOf('low', 'normal', 'high'), persistent: bool, bypassQuietHours: bool };
const folderRole = oneOf('inbox', 'sent', 'drafts', 'trash', 'spam', 'archive', 'all', 'other');
const swipe = oneOf('none', 'archive', 'trash', 'toggleRead', 'flag', 'label', 'priority');
const sort = oneOf('heat', 'date', 'priority');
const scopes = list(oneOf('read', 'write'));

const accountInput = {
  label: opt(str), color: opt(color), providerId: opt(str), signature: opt(str), syncDays: opt(int),
};
const size: Schema = { type: 'integer', minimum: 0, description: 'Octets, pièces jointes comprises. Pour une conversation : son dernier message.' };
const messageSummary: Fields<T.MessageSummary> = {
  id, accountId: id, folderId: id, folderRole, conversationId: id, subject: str, from: address, to: list(address), cc: list(address), date, snippet: str,
  flags: ref('MessageFlags'), hasAttachments: bool, direction: oneOf('in', 'out'), labelIds: list(id),
  size: opt(size), folderName: opt(str),
};
const conversationSummary: Fields<T.ConversationSummary> = {
  id, title: str, participants: list(address), accountIds: list(id), messageCount: int, unreadCount: int, hasAttachments: bool, hasDraft: bool, flagged: bool,
  lastMessageAt: date, lastIncomingAt: opt(date), snippet: str, lastFrom: address, lastDirection: oneOf('in', 'out'), labelIds: list(id),
  priority: nullable(priority), effectivePriority: priority, colorMode: oneOf('manual', 'auto', 'inherit'), color: nullable(color), effectiveColor: color,
  heat: num, pinned: bool, muted: bool, inInbox: bool, identity: oneOf('thread', 'rule', 'manual'),
  size: opt(size), lastFolder: opt(object({ accountId: id, role: folderRole, name: str })),
};
const rowState = def<T.RowStateStyle>({ subject: nullable(color), bold: nullable(bool), background: nullable(color) });
const rowTheme = object({ unread: rowState, read: rowState });
const choice = (key: keyof typeof LOOK_CHOICES): Schema => ({ enum: [...LOOK_CHOICES[key]] });
const textScale: Schema = { type: 'number', minimum: TEXT_SCALE_RANGE.min, maximum: TEXT_SCALE_RANGE.max };
const lineOrder: Schema = { type: 'array', items: oneOf(...ROW_LINES), minItems: 3, maxItems: 3, uniqueItems: true };
/** Présentation des lignes, commune aux réglages et aux préréglages. */
const look: Fields<Omit<T.DisplayLook, 'lineOrder'>> = {
  density: choice('density'), previewLines: choice('previewLines'), previewHeight: choice('previewHeight'), senderFormat: choice('senderFormat'), boldWho: bool,
  textScale: object({ subject: textScale, who: textScale, preview: textScale }), showAvatars: bool, showAccountStripe: bool, accountTab: choice('accountTab'),
  sizePlace: choice('sizePlace'), datePlace: choice('datePlace'), dateFormat: choice('dateFormat'), starPlace: choice('starPlace'), showLabelChips: bool,
  chipsPlace: choice('chipsPlace'), showAttachmentIcon: bool, attachmentPlace: choice('attachmentPlace'), showPriorityBadge: bool, priorityPlace: choice('priorityPlace'),
  showMessageCount: bool, showUnreadCount: bool, showHeatBar: bool, colorTarget: choice('colorTarget'), colorSource: choice('colorSource'), cornerMarker: choice('cornerMarker'),
  rowColors: def<T.RowColors>({ light: rowTheme, dark: rowTheme }),
};
const draftInput: Fields<T.DraftInput> = {
  accountId: id, to: list(address), cc: list(address), bcc: list(address), subject: str, bodyText: str, bodyHtml: opt(str),
  replyMode: opt(oneOf('new', 'reply', 'replyAll', 'forward')), relatedMessageId: opt(id),
};
const webhookEvent = oneOf('message.received', 'message.sent', 'conversation.updated', 'conversation.label_added', 'conversation.priority_changed', 'label.updated');

const schemas: Record<string, Schema> = {
  Error: def<T.ApiErrorBody>({ error: object({ code: str, message: str, details: opt({}) }) }),
  Priority: { type: 'integer', minimum: 0, maximum: 4, description: '0 muette, 1 basse, 2 normale, 3 haute, 4 urgente.' },
  Address: def<T.Address>({ name: opt(str), address: str }),
  AuthStatus: def<T.AuthStatus>({ setupRequired: bool, authenticated: bool, demo: bool, version: str }),
  ServerEndpoint: def<T.ServerEndpoint>({ host: str, port: int, security: oneOf('tls', 'starttls', 'none'), allowInvalidCert: opt(bool) }),
  AccountStatus: def<T.AccountStatus>({
    state: oneOf('idle', 'syncing', 'error', 'auth-error', 'offline', 'disabled'), lastSyncAt: opt(date), error: opt(str),
    progress: opt(object({ done: int, total: int, folder: opt(str) })),
  }),
  Account: def<T.Account>({
    id, email: str, displayName: str, label: str, color, providerId: opt(str), imap: endpoint, smtp: endpoint, username: str,
    authKind: oneOf('password', 'app-password', 'oauth2'), enabled: bool, signature: opt(str), syncDays: int, status: ref('AccountStatus'), createdAt: date,
  }),
  AccountCreate: def<T.AccountCreate>({
    email: str, displayName: str, imap: endpoint, smtp: endpoint, username: str, password: str, authKind: oneOf('password', 'app-password', 'oauth2'), ...accountInput,
  }),
  DiscoverResult: def<T.DiscoverResult>({
    email: str, domain: str, providerId: opt(str), providerName: opt(str), imap: opt(endpoint), smtp: opt(endpoint), username: opt(str),
    authKind: oneOf('password', 'app-password', 'oauth2'), source: oneOf('preset', 'ispdb', 'mx', 'srv', 'guess', 'none'), confidence: oneOf('high', 'medium', 'low'),
    help: opt(object({ title: str, steps: list(str), url: opt(str) })), alternatives: opt(list(object({ label: str, imap: endpoint, smtp: endpoint }))), warnings: opt(list(str)),
  }),
  ConnectionCheck: def<T.ConnectionCheck>({ ok: bool, code: opt(oneOf('auth', 'network', 'tls', 'timeout', 'unknown')), error: opt(str) }),
  ConnectionTestResult: def<T.ConnectionTestResult>({ imap: ref('ConnectionCheck'), smtp: ref('ConnectionCheck') }),
  Folder: def<T.Folder>({ id, accountId: id, path: str, name: str, role: folderRole, syncEnabled: bool, total: int, unread: int }),
  MessageFlags: def<T.MessageFlags>({ seen: bool, flagged: bool, answered: bool, draft: bool }),
  AttachmentMeta: def<T.AttachmentMeta>({ id: str, filename: str, contentType: str, size: int, inline: bool, contentId: opt(str) }),
  MessageSummary: def<T.MessageSummary>(messageSummary),
  MessageDetail: def<T.MessageDetail>({
    ...messageSummary, bcc: list(address), replyTo: list(address), messageId: opt(str), inReplyTo: opt(str), references: list(str), bodyHtml: opt(str), bodyText: opt(str),
    attachments: list(ref('AttachmentMeta')), hasRemoteImages: bool, size: int,
  }),
  MessageAction: object({ action: oneOf('markRead', 'markUnread', 'flag', 'unflag', 'archive', 'trash', 'spam', 'moveToInbox') }),
  ConversationSummary: def<T.ConversationSummary>(conversationSummary),
  ConversationDetail: def<T.ConversationDetail>({ ...conversationSummary, messages: list(ref('MessageSummary')), links: list(ref('ExternalLink')), ruleIds: list(id) }),
  ConversationUpdate: def<T.ConversationUpdate>({
    title: opt(nullable(str)), priority: opt(nullable(priority)), colorMode: opt(oneOf('manual', 'auto', 'inherit')), color: opt(nullable(color)), pinned: opt(bool), muted: opt(bool),
  }),
  NotifyPolicy: def<T.NotifyPolicy>(flagSet),
  NotifyOverride: def<T.NotifyOverride>({ enabled: opt(bool), sound: opt(bool), urgency: opt(flagSet.urgency), persistent: opt(bool), bypassQuietHours: opt(bool) }),
  Label: def<T.Label>({
    id, name: str, description: opt(str), colorMode: oneOf('manual', 'auto'), color, effectiveColor: color, priority, pinned: bool, position: int,
    notify: nullable(ref('NotifyOverride')), conversationCount: int, unreadCount: int, heat: num, lastActivityAt: opt(date), ruleCount: int, createdAt: date,
  }),
  LabelInput: def<T.LabelInput>({ name: str, description: opt(str), colorMode: opt(oneOf('manual', 'auto')), color: opt(color), priority: opt(priority), pinned: opt(bool), notify: opt(nullable(ref('NotifyOverride'))) }),
  RuleConditions: def<T.RuleConditions>({
    match: oneOf('all', 'any'),
    participants: opt(def<T.ParticipantCondition>({ values: list(str), fields: list(oneOf('from', 'to', 'cc')), mode: oneOf('any', 'all') })),
    subject: opt(def<T.SubjectCondition>({ mode: oneOf('contains', 'equals', 'variant', 'regex'), value: str, threshold: opt(num) })),
    body: opt(object({ contains: str })), accountIds: opt(list(id)), hasAttachment: opt(bool),
  }),
  RuleTarget: {
    oneOf: [
      object({ kind: constant('label'), labelId: id, scope: oneOf('conversation', 'message') }),
      object({ kind: constant('conversation'), conversationId: nullable(id), title: opt(str) }),
    ],
  },
  RuleActions: def<T.RuleActions>({ setPriority: opt(priority), markRead: opt(bool), archive: opt(bool) }),
  Rule: def<T.Rule>({
    id, name: str, enabled: bool, conditions: ref('RuleConditions'), target: ref('RuleTarget'), actions: ref('RuleActions'), position: int, matchCount: int,
    lastMatchedAt: opt(date), createdAt: date, error: opt(str),
  }),
  RuleInput: def<T.RuleInput>({ name: str, enabled: opt(bool), conditions: ref('RuleConditions'), target: ref('RuleTarget'), actions: opt(ref('RuleActions')), applyToExisting: opt(bool) }),
  RulePreview: def<T.RulePreview>({ matchCount: int, sample: list(ref('MessageSummary')) }),
  DraftInput: def<T.DraftInput>(draftInput),
  Draft: def<T.Draft>({ ...draftInput, id, conversationId: opt(id), attachments: list(ref('AttachmentMeta')), updatedAt: date, status: oneOf('draft', 'sending', 'error'), error: opt(str), origin: oneOf('local', 'remote') }),
  DisplayPreset: def<T.DisplayPreset>({ id: str, name: str, look: def<T.DisplayLook>({ ...look, lineOrder }) }),
  Settings: def<T.Settings>({
    display: def<T.DisplaySettings>({
      theme: oneOf('system', 'light', 'dark'), fontScale: num, senderFirst: bool, groupByDate: bool,
      defaultSort: sort, inboxMode: oneOf('conversations', 'messages'), swipeLeft: swipe, swipeRight: swipe,
      ...look, lineOrder: opt(lineOrder), presetId: str, presets: list(ref('DisplayPreset')),
    }),
    heat: def<T.HeatSettings>({
      recencyWeight: num, unreadWeight: num, viewsWeight: num, priorityWeight: num, recencyHalfLifeHours: num, viewsHalfLifeDays: num, coldColor: color, warmColor: color, hotColor: color,
    }),
    notifications: def<T.NotificationSettings>({
      byPriority: { type: 'array', items: ref('NotifyPolicy'), minItems: 5, maxItems: 5 }, quietHours: def<T.QuietHours>({ enabled: bool, start: str, end: str }), onlyInbox: bool,
    }),
    sync: def<T.SyncSettings>({ pollMinutes: num, defaultSyncDays: num, remoteImages: oneOf('never', 'ask', 'always') }),
  }),
  Overview: def<T.Overview>({
    inboxUnread: int, inboxCount: int, draftCount: int, byAccount: map(object({ unread: int })), byLabel: map(object({ unread: int, heat: num })), syncing: bool,
  }),
  PushSubscriptionInput: def<T.PushSubscriptionInput>({ endpoint: str, keys: object({ p256dh: str, auth: str }) }),
  ApiToken: def<T.ApiToken>({ id, name: str, scopes, createdAt: date, lastUsedAt: opt(date), token: opt({ type: 'string', description: 'Uniquement dans la réponse de création.' }) }),
  WebhookEvent: webhookEvent,
  Webhook: def<T.Webhook>({
    id, name: str, url: str, events: list(ref('WebhookEvent')), enabled: bool, labelIds: list(id), minPriority: opt(priority), hasSecret: bool,
    lastStatus: opt(object({ at: date, ok: bool, status: opt(int), error: opt(str) })), createdAt: date,
  }),
  WebhookInput: def<T.WebhookInput>({ name: str, url: str, events: list(ref('WebhookEvent')), enabled: opt(bool), labelIds: opt(list(id)), minPriority: opt(priority), secret: opt({ type: 'string', writeOnly: true }) }),
  WebhookPayload: def<T.WebhookPayload>({
    event: { anyOf: [ref('WebhookEvent'), oneOf('action.run', 'test')] }, at: date, conversation: opt(ref('ConversationSummary')), message: opt(ref('MessageSummary')), label: opt(ref('Label')), actionId: opt(id),
  }),
  CallResult: object({ ok: bool, status: opt(int), error: opt(str) }),
  ExternalLink: def<T.ExternalLink>({ id, conversationId: id, app: str, kind: str, externalId: str, title: opt(str), url: opt(str), createdAt: date }),
  ExternalLinkInput: def<T.ExternalLinkInput>({ app: str, kind: str, externalId: str, title: opt(str), url: opt(str) }),
  ExternalAction: def<T.ExternalAction>({ id, name: str, app: str, url: str, icon: opt(str), enabled: bool }),
  ExternalActionInput: def<T.ExternalActionInput>({ name: str, app: str, url: str, icon: opt(str), enabled: bool }),
  ExternalActionResult: def<T.ExternalActionResult>({ ok: bool, status: opt(int), error: opt(str), link: opt(ref('ExternalLink')) }),
};

interface Route {
  /** Corps JSON attendu. */
  body?: Schema;
  /** Réponse JSON ; absente : 204 sans contenu. */
  ok?: Schema;
  query?: Record<string, Schema>;
  /** Réponse autre que JSON. */
  media?: string;
  /** Interdit aux jetons. */
  owner?: true;
  public?: true;
  multipart?: true;
}

const page = (item: string): Schema => object({ items: list(ref(item)), nextCursor: nullable(str), total: opt(int) });
const paging = { cursor: str, limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 } };
const password = object({ password: str });
const ids = object({ ids: list(id) });

/** « MÉTHODE /chemin | étiquette | résumé » → description. */
const ROUTES: Record<string, Route> = {
  'GET /auth/status | Accès | État de l’accès': { ok: ref('AuthStatus'), public: true },
  'POST /auth/setup | Accès | Définir le mot de passe (premier lancement)': { body: password, public: true },
  'POST /auth/login | Accès | Ouvrir une session': { body: password, public: true },
  'POST /auth/logout | Accès | Fermer la session': { owner: true },
  'GET /events | Temps réel | Flux d’événements (SSE) : une ligne « data: » par événement, en JSON': { media: 'text/event-stream' },
  'GET /overview | Vue d’ensemble | Compteurs': { ok: ref('Overview') },
  'POST /accounts/discover | Comptes | Détecter les serveurs d’une adresse': { body: object({ email: str }), ok: ref('DiscoverResult'), owner: true },
  'POST /accounts/test | Comptes | Essayer une connexion': { body: ref('AccountCreate'), ok: ref('ConnectionTestResult'), owner: true },
  'GET /accounts | Comptes | Lister les comptes': { ok: list(ref('Account')) },
  'POST /accounts | Comptes | Ajouter un compte': { body: ref('AccountCreate'), ok: ref('Account'), owner: true },
  'PATCH /accounts/:id | Comptes | Modifier un compte': { body: partial('AccountCreate'), ok: ref('Account'), owner: true },
  'DELETE /accounts/:id | Comptes | Retirer un compte': { owner: true },
  'POST /accounts/sync | Comptes | Relever tous les comptes': {},
  'POST /accounts/:id/sync | Comptes | Relever un compte': {},
  'GET /accounts/:id/folders | Comptes | Dossiers d’un compte': { ok: list(ref('Folder')) },
  'PATCH /folders/:id | Comptes | Régler un dossier': { body: object({ syncEnabled: opt(bool), role: opt(folderRole) }), ok: ref('Folder') },
  'GET /conversations | Conversations | Lister ou rechercher des conversations': {
    ok: page('ConversationSummary'),
    query: { view: { type: 'string', default: 'inbox', description: 'inbox, all, unread, flagged, sent, archive, trash, spam, ou label:<id>.' }, sort, accountId: id, q: { type: 'string', description: 'Recherche plein texte : tous les mots, préfixes admis ; "expression exacte" entre guillemets.' }, minPriority: priority, ...paging },
  },
  'GET /conversations/:id | Conversations | Lire une conversation': { ok: ref('ConversationDetail') },
  'PATCH /conversations/:id | Conversations | Titre, priorité, couleur, épinglage, sourdine': { body: ref('ConversationUpdate'), ok: ref('ConversationSummary') },
  'POST /conversations/:id/actions | Conversations | Marquer, archiver, jeter…': { body: ref('MessageAction') },
  'POST /conversations/:id/view | Conversations | Enregistrer une consultation (chaleur)': {},
  'PUT /conversations/:id/labels/:labelId | Conversations | Poser un libellé': { ok: ref('ConversationSummary') },
  'DELETE /conversations/:id/labels/:labelId | Conversations | Retirer un libellé': { ok: ref('ConversationSummary') },
  'POST /conversations/merge | Conversations | Fusionner': { body: ids, ok: ref('ConversationSummary') },
  'POST /conversations/:id/split | Conversations | Scinder : renvoie la nouvelle conversation': { body: object({ messageIds: list(id) }), ok: ref('ConversationSummary') },
  'POST /conversations/:id/links | Liens | Relier à un objet d’un autre logiciel (met à jour le lien s’il existe)': { body: ref('ExternalLinkInput'), ok: ref('ExternalLink') },
  'DELETE /conversations/:id/links/:linkId | Liens | Retirer un lien': {},
  'GET /links | Liens | Recherche inverse, par objet externe': { ok: list(ref('ExternalLink')), query: { app: str, kind: str, externalId: str } },
  'POST /conversations/:id/external-actions/:actionId | Actions externes | Envoyer la conversation à un autre logiciel': { ok: ref('ExternalActionResult') },
  'GET /messages | Messages | Listes à plat, tous comptes': { ok: page('MessageSummary'), query: { view: oneOf('inbox', 'sent', 'drafts', 'all'), accountId: id, q: str, ...paging } },
  'GET /messages/:id | Messages | Lire un message': { ok: ref('MessageDetail'), query: { remoteImages: oneOf('1') } },
  'POST /messages/:id/actions | Messages | Marquer, archiver, jeter…': { body: ref('MessageAction') },
  'POST /messages/:id/conversation | Messages | Rattacher à une autre conversation': { body: object({ conversationId: id }), ok: ref('ConversationSummary') },
  'PUT /messages/:id/labels/:labelId | Messages | Poser un libellé': {},
  'DELETE /messages/:id/labels/:labelId | Messages | Retirer un libellé': {},
  'GET /messages/:id/attachments/:attachmentId | Messages | Télécharger une pièce jointe': { media: 'application/octet-stream', query: { inline: oneOf('1') } },
  'GET /drafts | Brouillons | Lister': { ok: list(ref('Draft')) },
  'GET /drafts/:id | Brouillons | Lire': { ok: ref('Draft') },
  'POST /drafts/prepare | Brouillons | Préparer une réponse ou un transfert': { body: object({ mode: oneOf('new', 'reply', 'replyAll', 'forward'), relatedMessageId: opt(id) }), ok: ref('DraftInput') },
  'POST /drafts | Brouillons | Créer': { body: ref('DraftInput'), ok: ref('Draft') },
  'PUT /drafts/:id | Brouillons | Remplacer': { body: ref('DraftInput'), ok: ref('Draft') },
  'DELETE /drafts/:id | Brouillons | Supprimer': {},
  'POST /drafts/:id/send | Brouillons | Envoyer': {},
  'POST /drafts/:id/attachments | Brouillons | Joindre un fichier': { multipart: true, ok: ref('AttachmentMeta') },
  'DELETE /drafts/:id/attachments/:attachmentId | Brouillons | Retirer un fichier': {},
  'GET /contacts | Brouillons | Compléter une adresse': { ok: list(address), query: { q: str } },
  'GET /labels | Libellés | Lister, dans l’ordre choisi': { ok: list(ref('Label')) },
  'POST /labels | Libellés | Créer': { body: ref('LabelInput'), ok: ref('Label') },
  'PATCH /labels/:id | Libellés | Modifier': { body: partial('LabelInput'), ok: ref('Label') },
  'DELETE /labels/:id | Libellés | Supprimer, avec les règles qui l’alimentent': {},
  'POST /labels/:id/view | Libellés | Enregistrer une consultation (chaleur)': {},
  'POST /labels/reorder | Libellés | Ordonner': { body: ids },
  'GET /rules | Règles | Lister': { ok: list(ref('Rule')) },
  'POST /rules | Règles | Créer': { body: ref('RuleInput'), ok: ref('Rule') },
  'PATCH /rules/:id | Règles | Modifier': { body: partial('RuleInput'), ok: ref('Rule') },
  'DELETE /rules/:id | Règles | Supprimer, avec ce qu’elle seule avait posé': {},
  'POST /rules/preview | Règles | Voir ce qu’une règle attraperait': { body: object({ conditions: ref('RuleConditions') }), ok: ref('RulePreview') },
  'POST /rules/:id/apply | Règles | Appliquer au courrier déjà reçu': { ok: object({ matched: int }) },
  'POST /rules/reorder | Règles | Ordonner': { body: ids },
  'POST /rules/suggest | Règles | Règle préremplie depuis un message': { body: object({ messageId: id }), ok: ref('RuleInput') },
  'GET /settings | Réglages | Lire': { ok: ref('Settings') },
  'PATCH /settings | Réglages | Modifier (correctif partiel, en profondeur)': { body: { type: 'object' }, ok: ref('Settings') },
  'GET /push/public-key | Notifications | Clé publique VAPID': { ok: object({ publicKey: nullable(str) }) },
  'POST /push/subscriptions | Notifications | Abonner un appareil': { body: ref('PushSubscriptionInput') },
  'DELETE /push/subscriptions | Notifications | Désabonner un appareil': { body: object({ endpoint: str }) },
  'POST /push/test | Notifications | Notification d’essai': { body: object({ priority }) },
  'GET /tokens | Jetons | Lister': { ok: list(ref('ApiToken')), owner: true },
  'POST /tokens | Jetons | Créer (le jeton n’est montré qu’ici)': { body: object({ name: str, scopes }), ok: ref('ApiToken'), owner: true },
  'DELETE /tokens/:id | Jetons | Révoquer': { owner: true },
  'GET /webhooks | Webhooks | Lister': { ok: list(ref('Webhook')) },
  'POST /webhooks | Webhooks | Créer': { body: ref('WebhookInput'), ok: ref('Webhook') },
  'PATCH /webhooks/:id | Webhooks | Modifier (secret vide : signature retirée)': { body: partial('WebhookInput'), ok: ref('Webhook') },
  'DELETE /webhooks/:id | Webhooks | Supprimer': {},
  'POST /webhooks/:id/test | Webhooks | Envoyer un événement « test »': { ok: ref('CallResult') },
  'GET /external-actions | Actions externes | Lister': { ok: list(ref('ExternalAction')) },
  'POST /external-actions | Actions externes | Créer': { body: ref('ExternalActionInput'), ok: ref('ExternalAction') },
  'PATCH /external-actions/:id | Actions externes | Modifier': { body: partial('ExternalActionInput'), ok: ref('ExternalAction') },
  'DELETE /external-actions/:id | Actions externes | Supprimer': {},
  'GET /openapi.json | Interopérabilité | Ce document': { ok: { type: 'object' } },
};

const json = (schema: Schema): Schema => ({ 'application/json': { schema } });

function operation(method: string, path: string, tag: string, summary: string, r: Route): Schema {
  const parameters = [
    ...[...path.matchAll(/:(\w+)/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: str })),
    ...Object.entries(r.query ?? {}).map(([name, schema]) => ({ name, in: 'query', schema })),
  ];
  const safe = method === 'GET';
  return {
    operationId: `${method.toLowerCase()}${path.replace(/[/:.-]+(\w)/g, (_m, c: string) => c.toUpperCase())}`,
    tags: [tag],
    summary,
    ...(r.owner ? { description: 'Session de l’interface uniquement : interdit aux jetons.' } : {}),
    ...(parameters.length ? { parameters } : {}),
    ...(r.body ? { requestBody: { required: true, content: json(r.body) } } : {}),
    ...(r.multipart ? { requestBody: { required: true, content: { 'multipart/form-data': { schema: object({ file: { type: 'string', contentMediaType: 'application/octet-stream' } }) } } } } : {}),
    responses: {
      ...(r.ok ? { 200: { description: 'Succès', content: json(r.ok) } } : r.media ? { 200: { description: 'Succès', content: { [r.media]: { schema: str } } } } : { 204: { description: 'Fait, sans contenu' } }),
      default: { $ref: '#/components/responses/Error' },
    },
    security: r.public ? [] : r.owner ? [{ session: [] }] : [{ token: [safe ? 'read' : 'write'] }, { session: [] }],
  };
}

export function openApiDocument(config: Pick<Config, 'version'>): Schema {
  const paths: Record<string, Record<string, Schema>> = {};
  for (const [key, route] of Object.entries(ROUTES)) {
    const [head = '', tag = '', summary = ''] = key.split(' | ');
    const [method = '', path = ''] = head.split(' ');
    const url = path.replace(/:(\w+)/g, '{$1}');
    (paths[url] ??= {})[method.toLowerCase()] = operation(method, path, tag, summary, route);
  }
  return {
    openapi: '3.1.0',
    info: { title: 'Courrier', version: config.version, description: 'Client e-mail unifié et auto-hébergé. Guide d’intégration : docs/INTEROP.md.' },
    servers: [{ url: '/api/v1' }],
    paths,
    webhooks: Object.fromEntries(
      webhookEventNames().map((event) => [
        event,
        {
          post: {
            summary: `Envoyé à l’adresse du webhook : ${event}`,
            parameters: ['X-Courrier-Event', 'X-Courrier-Delivery', 'X-Courrier-Signature'].map((name) => ({ name, in: 'header', required: name !== 'X-Courrier-Signature', schema: str })),
            requestBody: { content: json(ref('WebhookPayload')) },
            responses: { '2XX': { description: 'Reçu' } },
          },
        },
      ]),
    ),
    components: {
      schemas,
      responses: { Error: { description: 'Erreur', content: json(ref('Error')) } },
      securitySchemes: {
        token: { type: 'http', scheme: 'bearer', description: 'Jeton créé dans les réglages. Portée « read » : GET ; « write » : tout le reste.' },
        session: { type: 'apiKey', in: 'cookie', name: 'courrier_sid', description: 'Session de l’interface ; X-Requested-With: courrier exigé hors GET.' },
      },
    },
  };
}

function webhookEventNames(): string[] {
  return webhookEvent.enum as string[];
}
