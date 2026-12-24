/** Contexte partagé par tous les modules : configuration, base, bus et services. */
import path from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import { loadMasterKey, SecretBox } from './auth/crypto';
import { AuthService } from './auth/service';
import type { Config } from './config';
import { openDatabase, type Db } from './db/index';
import { EventBus } from './events';
import { AccountService } from './mail/accounts';
import { ActionService } from './mail/actions';
import { BodyService } from './mail/bodies';
import { ContactService } from './mail/contacts';
import { defaultNetDeps, type NetDeps } from './mail/discover';
import { DraftService } from './mail/drafts';
import { MessageService } from './mail/messages';
import { MailPipeline } from './mail/pipeline';
import { SyncManager } from './mail/sync/manager';
import { ConversationService } from './organizer/conversations';
import { ThreadOrganizer } from './organizer/index';
import { GroupingService } from './organizer/grouping';
import { OrganizationJournal } from './organizer/journal';
import { LabelService } from './organizer/label-service';
import { RuleService } from './organizer/rules';
import { LinkService } from './interop/links';
import { TokenService } from './interop/tokens';
import { WebhookService } from './interop/webhooks';
import { sendWebPush, type PushSender } from './notify/push';
import { NotificationService } from './notify/service';
import { OverviewService } from './overview/service';
import { SettingsService } from './settings/service';
import { errorMessage } from './util';

export interface AppContext {
  config: Config;
  db: Db;
  log: FastifyBaseLogger;
  bus: EventBus;
  /** Horloge, injectable dans les tests. */
  now: () => number;
  net: NetDeps;
  secrets: SecretBox;
  settings: SettingsService;
  auth: AuthService;
  accounts: AccountService;
  contacts: ContactService;
  organizer: ThreadOrganizer;
  conversations: ConversationService;
  pipeline: MailPipeline;
  sync: SyncManager;
  bodies: BodyService;
  messages: MessageService;
  actions: ActionService;
  drafts: DraftService;
  overview: OverviewService;
  labels: LabelService;
  rules: RuleService;
  grouping: GroupingService;
  journal: OrganizationJournal;
  notifications: NotificationService;
  tokens: TokenService;
  webhooks: WebhookService;
  links: LinkService;
  /** Routes de l'API réellement enregistrées (contrôle du document OpenAPI). */
  routes: Array<{ method: string; url: string }>;
}

export interface ContextDeps {
  net?: NetDeps;
  now?: () => number;
  /** Envoi Web Push ; remplacé dans les tests. */
  push?: PushSender;
}

export function createContext(config: Config, log: FastifyBaseLogger, deps: ContextDeps = {}): AppContext {
  const db = openDatabase(path.join(config.dataDir, 'courrier.db'));
  const now = deps.now ?? Date.now;
  // Les services se connaissent par `ctx` et ne se servent les uns des autres qu'à l'appel, jamais à la construction.
  const ctx = { config, db, log, now, net: deps.net ?? defaultNetDeps(), routes: [] as AppContext['routes'] } as AppContext;
  ctx.bus = new EventBus((err) => log.error({ err: errorMessage(err) }, 'abonné en erreur'));
  ctx.secrets = new SecretBox(loadMasterKey(config.dataDir, config.secret));
  ctx.settings = new SettingsService(db);
  ctx.auth = new AuthService(db, now);
  ctx.accounts = new AccountService(ctx);
  ctx.contacts = new ContactService(ctx);
  ctx.organizer = new ThreadOrganizer(ctx);
  ctx.conversations = new ConversationService(ctx);
  ctx.pipeline = new MailPipeline(ctx);
  ctx.sync = new SyncManager(ctx);
  ctx.bodies = new BodyService(ctx);
  ctx.messages = new MessageService(ctx);
  ctx.actions = new ActionService(ctx);
  ctx.drafts = new DraftService(ctx);
  ctx.overview = new OverviewService(ctx);
  ctx.journal = new OrganizationJournal(ctx);
  ctx.labels = new LabelService(ctx);
  ctx.grouping = new GroupingService(ctx);
  ctx.rules = new RuleService(ctx);
  ctx.notifications = new NotificationService(ctx, deps.push ?? sendWebPush);
  ctx.tokens = new TokenService(ctx);
  ctx.webhooks = new WebhookService(ctx);
  ctx.links = new LinkService(ctx);
  ctx.bus.onInternal((event) => {
    // Dans cet ordre : la décision de notification tient compte de ce que les règles vont archiver ou marquer lu.
    if (event.type === 'messages.ingested') ctx.notifications.onIngested(event);
    ctx.journal.flush();
    ctx.rules.flushActions();
    // Non-lus et chaleur des libellés suivent le courrier.
    if (event.type === 'messages.ingested' || event.type === 'messages.changed') ctx.labels.refreshFor(event.conversationIds);
  });
  return ctx;
}
