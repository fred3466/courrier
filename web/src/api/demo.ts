/**
 * DemoClient : implémentation complète d'ApiClient en mémoire, sans serveur.
 * S'appuie sur la logique de `shared/` (règles, chaleur, couleurs, tri, notifications)
 * pour donner les mêmes résultats que le serveur.
 */
import {
  DAY_MS,
  DEFAULT_SETTINGS,
  HOUR_MS,
  PALETTE,
  bumpViewScore,
  compareConversations,
  computeHeat,
  computeLabelHeat,
  effectivePriority,
  foldText,
  matchRule,
  mergeSettings,
  resolveConversationColor,
  resolveLabelColor,
  resolveNotification,
  stripSubjectPrefixes,
  suggestRuleFromMessage,
  validateRuleConditions,
} from '@courrier/shared';
import type {
  Account,
  AccountCreate,
  AccountUpdate,
  Address,
  ApiClient,
  ApiToken,
  AttachmentMeta,
  AuthStatus,
  ColorMode,
  ConnectionTestResult,
  ConversationAction,
  ConversationDetail,
  ConversationIdentity,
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
  FolderRole,
  Id,
  Label,
  LabelInput,
  MessageAction,
  MessageDetail,
  MessageFlags,
  MessageQuery,
  MessageSummary,
  NotifyOverride,
  Overview,
  Page,
  Priority,
  PushSubscriptionInput,
  ReplyMode,
  Rule,
  RuleFacts,
  RuleInput,
  RulePreview,
  ServerEvent,
  Settings,
  ViewScore,
  Webhook,
  WebhookInput,
} from '@courrier/shared';
import {
  PEOPLE,
  SEED_ACCOUNTS,
  SEED_CONVERSATIONS,
  SEED_DRAFTS,
  SEED_INCOMING,
  SEED_LABELS,
  SEED_RULES,
} from './demo-data';
import type { AccountKey, SeedAttachment, SeedIncoming } from './demo-data';
import { ApiError } from './errors';

export interface DemoOptions {
  /** Horloge injectable (tests). */
  now?: () => number;
  /** Délai simulé des réponses, en millisecondes. */
  latencyMs?: number;
  /** Fait « arriver » du courrier pendant la démonstration. */
  autoIncoming?: boolean;
  /** Délais de l'arrivée simulée (première arrivée, puis intervalle), en millisecondes. */
  incomingDelays?: [number, number];
}

/** Origine d'un libellé posé : à la main, ou par une règle donnée. */
interface LabelLink {
  labelId: Id;
  origin: 'manual' | 'rule';
  ruleId?: Id;
}

interface StoredMessage {
  id: Id;
  accountId: Id;
  folderRole: FolderRole;
  conversationId: Id;
  subject: string;
  from: Address;
  to: Address[];
  cc: Address[];
  bcc: Address[];
  replyTo: Address[];
  date: number;
  bodyText: string;
  htmlKind?: 'invoice' | 'newsletter';
  attachments: AttachmentMeta[];
  flags: MessageFlags;
  direction: 'in' | 'out';
  messageId: string;
  inReplyTo?: string;
  references: string[];
  /** Déplacé à la main : ni les fils ni les règles ne le redéplacent. */
  locked: boolean;
  labels: LabelLink[];
}

interface StoredConversation {
  id: Id;
  customTitle: string | null;
  priority: Priority | null;
  colorMode: ColorMode;
  color: string | null;
  pinned: boolean;
  muted: boolean;
  identity: ConversationIdentity;
  views: ViewScore;
  labels: LabelLink[];
  links: ExternalLink[];
  createdAt: number;
}

interface StoredLabel {
  id: Id;
  name: string;
  description?: string;
  colorMode: 'manual' | 'auto';
  color: string;
  priority: Priority;
  pinned: boolean;
  position: number;
  notify: NotifyOverride | null;
  views: ViewScore;
  createdAt: number;
}

/** Agrégats d'une conversation, recalculés à la lecture. */
interface Aggregate {
  conv: StoredConversation;
  all: StoredMessage[];
  visible: StoredMessage[];
  status: 'live' | 'trash' | 'spam' | 'empty';
  summary: ConversationSummary;
}

interface Computed {
  aggregates: Map<Id, Aggregate>;
  labels: Map<Id, Label>;
}

const iso = (ms: number): string => new Date(ms).toISOString();

const FOLDER_NAMES: Record<FolderRole, string> = {
  inbox: 'Boîte de réception', sent: 'Envoyés', drafts: 'Brouillons', archive: 'Archives', trash: 'Corbeille', spam: 'Indésirables', all: 'Tous les messages', other: 'Autre',
};

/** Taille plausible : en-têtes, corps (un courrier HTML pèse bien plus que son texte) et pièces jointes en base64. */
function messageSize(m: Pick<StoredMessage, 'messageId' | 'bodyText' | 'htmlKind' | 'attachments'>): number {
  let seed = 0;
  for (const ch of m.messageId) seed = (seed * 31 + ch.charCodeAt(0)) % 9973;
  const body = m.htmlKind ? 22_000 + seed * 14 : m.bodyText.length * 3 + (seed % 9) * 700;
  return 2_600 + body + Math.round(m.attachments.reduce((sum, a) => sum + a.size, 0) * 1.37);
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function uniqueAddresses(list: Address[]): Address[] {
  const seen = new Set<string>();
  const out: Address[] = [];
  for (const a of list) {
    const key = a.address.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(a);
  }
  return out;
}

/** Extrait d'aperçu : sans citations, espaces réduits. */
export function makeSnippet(text: string): string {
  const lines = text
    .split('\n')
    .filter((line) => !line.startsWith('>') && !/a écrit :$/.test(line.trim()) && !line.startsWith('---------- '));
  return lines.join(' ').replace(/\s+/g, ' ').trim().slice(0, 180);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const IMAGE_TOKEN = '<!--image-distante-->';

/** Image « distante » simulée : un SVG embarqué, pour ne faire aucun appel réseau. */
function demoBanner(title: string, color: string): string {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="120" viewBox="0 0 600 120">` +
    `<rect width="600" height="120" fill="${color}"/>` +
    `<circle cx="540" cy="20" r="70" fill="#ffffff" fill-opacity="0.14"/>` +
    `<circle cx="470" cy="110" r="46" fill="#ffffff" fill-opacity="0.1"/>` +
    `<text x="28" y="70" font-family="sans-serif" font-size="30" font-weight="700" fill="#ffffff">${escapeHtml(title)}</text>` +
    `</svg>`;
  return `<img alt="" width="600" style="display:block;width:100%;max-width:600px;height:auto;border-radius:8px 8px 0 0" src="data:image/svg+xml;utf8,${encodeURIComponent(svg)}">`;
}

function demoHtml(m: StoredMessage, withImages: boolean): string {
  const paragraphs = m.bodyText
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 12px">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
  const sender = m.from.name ?? m.from.address;
  const color = m.htmlKind === 'invoice' ? '#1f4b7a' : '#3d6b4f';
  const banner = withImages ? demoBanner(sender, color) : IMAGE_TOKEN;
  if (m.htmlKind === 'invoice') {
    const amount = /(\d[\d\s ]*,\d{2})\s*€/.exec(m.bodyText)?.[1] ?? '—';
    return (
      `<div style="max-width:600px;margin:0 auto;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1c2530">` +
      banner +
      `<div style="padding:20px;border:1px solid #d7dde5;border-top:0;border-radius:0 0 8px 8px">` +
      `<h1 style="font-size:18px;margin:0 0 12px">${escapeHtml(stripSubjectPrefixes(m.subject))}</h1>` +
      paragraphs +
      `<table role="presentation" style="width:100%;border-collapse:collapse;margin:8px 0 16px">` +
      `<tr><td style="padding:8px 0;border-top:1px solid #d7dde5">Montant TTC</td><td style="padding:8px 0;border-top:1px solid #d7dde5;text-align:right;font-weight:700">${escapeHtml(amount)} €</td></tr>` +
      `<tr><td style="padding:8px 0;border-top:1px solid #d7dde5">Mode de règlement</td><td style="padding:8px 0;border-top:1px solid #d7dde5;text-align:right">Prélèvement</td></tr>` +
      `</table>` +
      `<p style="margin:0;font-size:12px;color:#5d6875">Message automatique, merci de ne pas y répondre.</p>` +
      `</div></div>`
    );
  }
  return (
    `<div style="max-width:600px;margin:0 auto;font-family:Georgia,'Times New Roman',serif;font-size:16px;line-height:1.6;color:#1c2530">` +
    banner +
    `<div style="padding:20px">` +
    `<h1 style="font-size:21px;line-height:1.3;margin:0 0 14px">${escapeHtml(stripSubjectPrefixes(m.subject))}</h1>` +
    paragraphs +
    `<p style="margin:18px 0 0;font-size:12px;color:#5d6875;font-family:Arial,Helvetica,sans-serif">Vous recevez cette lettre parce que vous y êtes abonné(e). <a href="https://exemple.org/desabonnement" target="_blank" rel="noopener noreferrer">Se désabonner</a></p>` +
    `</div></div>`
  );
}

const PRESET_PROVIDERS: Record<string, { name: string; imap: string; smtp: string; appPassword?: boolean }> = {
  'gmail.com': { name: 'Gmail', imap: 'imap.gmail.com', smtp: 'smtp.gmail.com', appPassword: true },
  'googlemail.com': { name: 'Gmail', imap: 'imap.gmail.com', smtp: 'smtp.gmail.com', appPassword: true },
  'outlook.com': { name: 'Outlook', imap: 'outlook.office365.com', smtp: 'smtp.office365.com' },
  'hotmail.com': { name: 'Outlook', imap: 'outlook.office365.com', smtp: 'smtp.office365.com' },
  'yahoo.fr': { name: 'Yahoo Mail', imap: 'imap.mail.yahoo.com', smtp: 'smtp.mail.yahoo.com', appPassword: true },
  'orange.fr': { name: 'Orange', imap: 'imap.orange.fr', smtp: 'smtp.orange.fr' },
  'free.fr': { name: 'Free', imap: 'imap.free.fr', smtp: 'smtp.free.fr' },
  'laposte.net': { name: 'La Poste', imap: 'imap.laposte.net', smtp: 'smtp.laposte.net' },
};

export class DemoClient implements ApiClient {
  private readonly clock: () => number;
  private readonly latency: number;
  private readonly incomingDelays: [number, number];
  private autoIncoming: boolean;

  private setupRequired = false;
  private authenticated = true;
  /** Prochain compte ajouté = premier compte : il reçoit le courrier de démonstration. */
  private firstRun = false;

  private accounts: Account[] = [];
  private readonly messages = new Map<Id, StoredMessage>();
  private readonly conversations = new Map<Id, StoredConversation>();
  private readonly labels = new Map<Id, StoredLabel>();
  private rules: Rule[] = [];
  private readonly drafts = new Map<Id, Draft>();
  private readonly folderPrefs = new Map<Id, { syncEnabled?: boolean; role?: FolderRole }>();
  private settings: Settings = clone(DEFAULT_SETTINGS);
  private tokens: ApiToken[] = [];
  private webhooks: Webhook[] = [];
  private externalActions: ExternalAction[] = [];

  private readonly handlers = new Set<(event: ServerEvent) => void>();
  private incomingQueue: SeedIncoming[] = [...SEED_INCOMING];
  private incomingTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pendingTimers = new Set<ReturnType<typeof setTimeout>>();
  private seq = 1;

  constructor(options: DemoOptions = {}) {
    this.clock = options.now ?? (() => Date.now());
    this.latency = options.latencyMs ?? 0;
    this.autoIncoming = options.autoIncoming ?? false;
    this.incomingDelays = options.incomingDelays ?? [25_000, 50_000];
    this.seed();
  }

  // ───────────────────────────── Outils internes ─────────────────────────────

  private nextId(prefix: string): Id {
    return `${prefix}_${(this.seq++).toString(36)}`;
  }

  private respond<T>(value: T): Promise<T> {
    if (this.latency <= 0) return Promise.resolve(value);
    return new Promise((resolve) => setTimeout(() => resolve(value), this.latency));
  }

  private emit(event: ServerEvent): void {
    for (const handler of [...this.handlers]) {
      try {
        handler(event);
      } catch {
        // Un abonné défaillant ne doit pas bloquer les autres.
      }
    }
  }

  private account(id: Id): Account {
    const account = this.accounts.find((a) => a.id === id);
    if (!account) throw new ApiError('not_found', 'Compte introuvable.', 404);
    return account;
  }

  private selfAddresses(): Set<string> {
    return new Set(this.accounts.map((a) => a.email.toLowerCase()));
  }

  private selfAddress(account: Account): Address {
    return { name: account.displayName, address: account.email };
  }

  private conversation(id: Id): StoredConversation {
    const conv = this.conversations.get(id);
    if (!conv) throw new ApiError('not_found', 'Conversation introuvable.', 404);
    return conv;
  }

  private message(id: Id): StoredMessage {
    const message = this.messages.get(id);
    if (!message) throw new ApiError('not_found', 'Message introuvable.', 404);
    return message;
  }

  private label(id: Id): StoredLabel {
    const label = this.labels.get(id);
    if (!label) throw new ApiError('not_found', 'Libellé introuvable.', 404);
    return label;
  }

  private viewsHalfLife(): number {
    return this.settings.heat.viewsHalfLifeDays * DAY_MS;
  }

  private newConversation(id: Id, identity: ConversationIdentity, title: string | null = null): StoredConversation {
    const conv: StoredConversation = {
      id,
      customTitle: title,
      priority: null,
      colorMode: 'inherit',
      color: null,
      pinned: false,
      muted: false,
      identity,
      views: { score: 0, at: null },
      labels: [],
      links: [],
      createdAt: this.clock(),
    };
    this.conversations.set(id, conv);
    return conv;
  }

  private attachments(messageId: Id, list: SeedAttachment[] | undefined): AttachmentMeta[] {
    return (list ?? []).map((a, i) => ({
      id: `${messageId}-pj${i + 1}`,
      filename: a.name,
      contentType: a.type,
      size: a.kb * 1024,
      inline: false,
    }));
  }

  // ───────────────────────────── Jeu de données ─────────────────────────────

  private seed(): void {
    const now = this.clock();
    this.accounts = SEED_ACCOUNTS.map((a, i) => ({
      id: a.id,
      email: a.email,
      displayName: a.displayName,
      label: a.label,
      color: a.color,
      providerId: a.providerId,
      imap: { host: `imap.${a.host}`, port: 993, security: 'tls' },
      smtp: { host: `smtp.${a.host}`, port: 465, security: 'tls' },
      username: a.email,
      authKind: 'password',
      enabled: true,
      signature: a.signature,
      syncDays: 90,
      status: { state: 'idle', lastSyncAt: iso(now - (i + 1) * 4 * 60_000) },
      createdAt: iso(now - 200 * DAY_MS),
    }));
    const accountByKey = (key: AccountKey): Account => {
      const seed = SEED_ACCOUNTS.find((a) => a.key === key);
      return this.account(seed?.id ?? '');
    };

    SEED_LABELS.forEach((l, i) => {
      this.labels.set(l.id, {
        id: l.id,
        name: l.name,
        description: l.description,
        colorMode: l.colorMode,
        color: l.color,
        priority: l.priority,
        pinned: l.pinned ?? false,
        position: i,
        notify: null,
        views: l.views ? { score: l.views[0], at: now - l.views[1] * HOUR_MS } : { score: 0, at: null },
        createdAt: now - 180 * DAY_MS,
      });
    });

    for (const c of SEED_CONVERSATIONS) {
      const conv = this.newConversation(c.id, 'thread', c.title ?? null);
      conv.priority = c.priority ?? null;
      conv.pinned = c.pinned ?? false;
      conv.muted = c.muted ?? false;
      conv.colorMode = c.colorMode ?? 'inherit';
      conv.color = c.color ?? null;
      if (c.views) conv.views = { score: c.views[0], at: now - c.views[1] * HOUR_MS };
      for (const labelId of c.labels ?? []) conv.labels.push({ labelId, origin: 'manual' });

      const chain: string[] = [];
      let lastIncoming: StoredMessage | null = null;
      c.messages.forEach((m, index) => {
        const account = accountByKey(m.acc ?? c.acc);
        const self = this.selfAddress(account);
        const direction = m.dir ?? 'in';
        const id = this.nextId('m');
        const others = (m.to ?? []).map((k) => PEOPLE[k]);
        const base: StoredMessage = {
          id,
          accountId: account.id,
          folderRole: m.folder ?? (direction === 'out' ? 'sent' : c.archived ? 'archive' : 'inbox'),
          conversationId: c.id,
          subject: m.subject ?? (index === 0 ? c.subject : `Re: ${c.subject}`),
          from: direction === 'out' ? self : PEOPLE[m.from ?? 'lea'],
          to:
            direction === 'out'
              ? m.toAccount
                ? [this.selfAddress(accountByKey(m.toAccount))]
                : others
              : [self, ...others],
          cc: (m.cc ?? []).map((k) => PEOPLE[k]),
          bcc: [],
          replyTo: [],
          date: now - m.ago * HOUR_MS,
          bodyText: m.text,
          htmlKind: m.html,
          attachments: this.attachments(id, m.att),
          flags: {
            seen: direction === 'out' ? true : !m.unread,
            flagged: m.flagged ?? false,
            answered: false,
            draft: false,
          },
          direction,
          messageId: `<${id}@${account.email.split('@')[1] ?? 'exemple.fr'}>`,
          inReplyTo: chain[chain.length - 1],
          references: [...chain],
          locked: false,
          labels: [],
        };
        this.messages.set(id, base);
        chain.push(base.messageId);
        if (direction === 'out' && lastIncoming) lastIncoming.flags.answered = true;
        if (direction === 'in') lastIncoming = base;
        if (direction === 'out' && m.toAccount) {
          // Copie reçue par l'autre compte : même Message-ID, une seule copie affichée.
          const target = accountByKey(m.toAccount);
          const copyId = this.nextId('m');
          this.messages.set(copyId, {
            ...base,
            id: copyId,
            accountId: target.id,
            folderRole: 'inbox',
            attachments: this.attachments(copyId, m.att),
            labels: [],
            references: [...base.references],
            flags: { ...base.flags },
          });
        }
      });
    }

    SEED_RULES.forEach((r, i) => {
      this.rules.push({
        id: r.id,
        name: r.name,
        enabled: r.enabled ?? true,
        conditions: clone(r.conditions),
        target: clone(r.target),
        actions: clone(r.actions ?? {}),
        position: i,
        matchCount: 0,
        createdAt: iso(now - 120 * DAY_MS),
      });
    });
    // Les libellés de la démonstration sont posés par les règles, comme sur le serveur.
    for (const rule of this.rules) {
      this.applyRuleToAll(rule);
      if (rule.target.kind === 'conversation' && rule.target.conversationId) {
        const conv = this.conversations.get(rule.target.conversationId);
        if (conv) conv.identity = 'rule';
      }
    }

    for (const d of SEED_DRAFTS) {
      const account = accountByKey(d.acc);
      const related = d.replyTo ? this.lastMessageOf(d.replyTo) : undefined;
      this.drafts.set(d.id, {
        id: d.id,
        accountId: account.id,
        to: d.to.map((k) => PEOPLE[k]),
        cc: (d.cc ?? []).map((k) => PEOPLE[k]),
        bcc: [],
        subject: d.subject,
        bodyText: d.text,
        replyMode: related ? 'reply' : 'new',
        relatedMessageId: related?.id,
        conversationId: d.replyTo,
        attachments: this.attachments(d.id, d.att),
        updatedAt: iso(now - d.ago * HOUR_MS),
        status: d.error ? 'error' : 'draft',
        error: d.error,
        origin: d.origin,
      });
    }

    this.externalActions = [
      { id: 'xa_projet', name: 'Créer un projet', app: 'projets', url: 'https://projets.exemple.fr/api/depuis-courrier', icon: 'folder', enabled: true },
      { id: 'xa_tache', name: 'Créer une tâche', app: 'projets', url: 'https://projets.exemple.fr/api/taches', icon: 'check', enabled: true },
    ];
    const helios = this.conversations.get('c_prod');
    if (helios) {
      helios.links.push({
        id: 'lk_helios',
        conversationId: 'c_prod',
        app: 'projets',
        kind: 'projet',
        externalId: 'PRJ-014',
        title: 'Hélios – facturation',
        url: 'https://projets.exemple.fr/p/PRJ-014',
        createdAt: iso(now - 20 * DAY_MS),
      });
    }
  }

  private lastMessageOf(conversationId: Id): StoredMessage | undefined {
    let last: StoredMessage | undefined;
    for (const m of this.messages.values()) {
      if (m.conversationId === conversationId && (!last || m.date > last.date)) last = m;
    }
    return last;
  }

  // ───────────────────────────── Agrégats, chaleur, couleurs ─────────────────────────────

  /** Une seule copie par Message-ID (préférence : copie reçue), corbeille et indésirables à part. */
  private visibleMessages(all: StoredMessage[]): { visible: StoredMessage[]; status: Aggregate['status'] } {
    const byMessageId = new Map<string, StoredMessage>();
    for (const m of all) {
      const existing = byMessageId.get(m.messageId);
      if (!existing || (m.folderRole === 'inbox' && existing.folderRole !== 'inbox')) byMessageId.set(m.messageId, m);
    }
    const unique = [...byMessageId.values()].sort((a, b) => a.date - b.date || a.id.localeCompare(b.id));
    if (unique.length === 0) return { visible: [], status: 'empty' };
    const live = unique.filter((m) => m.folderRole !== 'trash' && m.folderRole !== 'spam');
    if (live.length > 0) return { visible: live, status: 'live' };
    const status = unique.some((m) => m.folderRole === 'trash') ? 'trash' : 'spam';
    return { visible: unique, status };
  }

  private compute(): Computed {
    const now = this.clock();
    const heatSettings = this.settings.heat;
    const self = this.selfAddresses();

    const grouped = new Map<Id, StoredMessage[]>();
    for (const m of this.messages.values()) {
      const list = grouped.get(m.conversationId);
      if (list) list.push(m);
      else grouped.set(m.conversationId, [m]);
    }
    const draftConversations = new Set<Id>();
    for (const d of this.drafts.values()) if (d.conversationId) draftConversations.add(d.conversationId);

    // Passe 1 : agrégats et chaleur des conversations (sans les couleurs).
    interface Partial1 {
      conv: StoredConversation;
      all: StoredMessage[];
      visible: StoredMessage[];
      status: Aggregate['status'];
      labelIds: Id[];
      heat: number;
      effective: Priority;
    }
    const partials: Partial1[] = [];
    for (const conv of this.conversations.values()) {
      const all = grouped.get(conv.id) ?? [];
      const { visible, status } = this.visibleMessages(all);
      const linkIds = new Set<Id>();
      for (const link of conv.labels) linkIds.add(link.labelId);
      for (const m of visible) for (const link of m.labels) linkIds.add(link.labelId);
      const labelIds = [...linkIds]
        .filter((id) => this.labels.has(id))
        .sort((a, b) => (this.labels.get(a)?.position ?? 0) - (this.labels.get(b)?.position ?? 0));
      const effective = effectivePriority(
        conv.priority,
        labelIds.map((id) => this.labels.get(id)?.priority ?? 2),
      );
      const lastIncoming = [...visible].reverse().find((m) => m.direction === 'in');
      const last = visible[visible.length - 1];
      const heat = computeHeat(
        {
          lastIncomingAt: lastIncoming?.date ?? null,
          lastMessageAt: last?.date ?? null,
          unreadCount: visible.filter((m) => !m.flags.seen).length,
          viewScore: conv.views.score,
          viewScoreAt: conv.views.at,
          priority: effective,
        },
        heatSettings,
        now,
      );
      partials.push({ conv, all, visible, status, labelIds, heat, effective });
    }

    // Passe 2 : libellés (chaleur = leurs conversations les plus chaudes + leurs consultations).
    const labels = new Map<Id, Label>();
    for (const stored of [...this.labels.values()].sort((a, b) => a.position - b.position)) {
      const members = partials.filter((p) => p.status === 'live' && p.labelIds.includes(stored.id));
      const heat = computeLabelHeat(
        members.map((p) => p.heat),
        stored.views,
        heatSettings,
        now,
      );
      let lastActivity = 0;
      let unread = 0;
      for (const p of members) {
        const last = p.visible[p.visible.length - 1];
        if (last && last.date > lastActivity) lastActivity = last.date;
        unread += p.visible.filter((m) => !m.flags.seen).length;
      }
      labels.set(stored.id, {
        id: stored.id,
        name: stored.name,
        description: stored.description,
        colorMode: stored.colorMode,
        color: stored.color,
        effectiveColor: resolveLabelColor({ colorMode: stored.colorMode, color: stored.color, heat, heatSettings }),
        priority: stored.priority,
        pinned: stored.pinned,
        position: stored.position,
        notify: stored.notify,
        conversationCount: members.length,
        unreadCount: unread,
        heat,
        lastActivityAt: lastActivity ? iso(lastActivity) : undefined,
        ruleCount: this.rules.filter((r) => r.target.kind === 'label' && r.target.labelId === stored.id).length,
        createdAt: iso(stored.createdAt),
      });
    }

    // Passe 3 : résumés complets, couleur résolue.
    const aggregates = new Map<Id, Aggregate>();
    for (const p of partials) {
      const { conv, visible } = p;
      const first = visible[0];
      const last = visible[visible.length - 1];
      const lastIncoming = [...visible].reverse().find((m) => m.direction === 'in');
      const participants: Address[] = [];
      for (const m of [...visible].reverse()) {
        participants.push(m.from, ...m.to, ...m.cc);
      }
      const accountIds: Id[] = [];
      for (const m of p.all) if (!accountIds.includes(m.accountId)) accountIds.push(m.accountId);
      const firstAccount = this.accounts.find((a) => a.id === (first?.accountId ?? accountIds[0]));
      const title = conv.customTitle ?? (first ? stripSubjectPrefixes(first.subject) : '') ?? '';
      const summary: ConversationSummary = {
        id: conv.id,
        title: title || '(sans objet)',
        participants: uniqueAddresses(participants)
          .filter((a) => !self.has(a.address.toLowerCase()))
          .slice(0, 6),
        accountIds,
        messageCount: visible.length,
        unreadCount: visible.filter((m) => !m.flags.seen).length,
        hasAttachments: visible.some((m) => m.attachments.length > 0),
        hasDraft: draftConversations.has(conv.id),
        flagged: visible.some((m) => m.flags.flagged),
        lastMessageAt: iso(last?.date ?? conv.createdAt),
        lastIncomingAt: lastIncoming ? iso(lastIncoming.date) : undefined,
        snippet: last ? makeSnippet(last.bodyText) : '',
        lastFrom: last?.from ?? { address: '' },
        lastDirection: last?.direction ?? 'in',
        labelIds: p.labelIds,
        priority: conv.priority,
        effectivePriority: p.effective,
        colorMode: conv.colorMode,
        color: conv.color,
        effectiveColor: resolveConversationColor({
          colorMode: conv.colorMode,
          color: conv.color,
          heat: p.heat,
          labels: p.labelIds.map((id) => {
            const l = labels.get(id);
            return { effectiveColor: l?.effectiveColor ?? '#64748b', priority: l?.priority ?? 2, position: l?.position ?? 0 };
          }),
          accountColor: firstAccount?.color ?? '#64748b',
          heatSettings,
        }),
        heat: p.heat,
        pinned: conv.pinned,
        muted: conv.muted,
        inInbox: visible.some((m) => m.folderRole === 'inbox'),
        identity: conv.identity,
        ...(last ? { size: messageSize(last), lastFolder: { accountId: last.accountId, role: last.folderRole, name: FOLDER_NAMES[last.folderRole] } } : {}),
      };
      aggregates.set(conv.id, { conv, all: p.all, visible, status: p.status, summary });
    }
    return { aggregates, labels };
  }

  private overviewOf(computed: Computed): Overview {
    const byAccount: Overview['byAccount'] = {};
    for (const a of this.accounts) byAccount[a.id] = { unread: 0 };
    let inboxUnread = 0;
    let inboxCount = 0;
    for (const agg of computed.aggregates.values()) {
      if (agg.status !== 'live' || !agg.summary.inInbox) continue;
      inboxCount++;
      for (const m of agg.visible) {
        if (m.folderRole !== 'inbox' || m.flags.seen) continue;
        inboxUnread++;
        const entry = byAccount[m.accountId];
        if (entry) entry.unread++;
      }
    }
    const byLabel: Overview['byLabel'] = {};
    for (const l of computed.labels.values()) byLabel[l.id] = { unread: l.unreadCount, heat: l.heat };
    return { inboxUnread, inboxCount, draftCount: this.drafts.size, byAccount, byLabel, syncing: false };
  }

  /** Diffuse l'état à jour après une modification. */
  private changed(conversationIds: Id[], options: { labels?: boolean } = {}): void {
    if (this.handlers.size === 0) return;
    const computed = this.compute();
    for (const id of new Set(conversationIds)) {
      const agg = computed.aggregates.get(id);
      if (agg && agg.status !== 'empty') this.emit({ type: 'conversation.updated', conversation: agg.summary });
      else if (!agg) this.emit({ type: 'conversation.removed', id });
      else this.emit({ type: 'conversation.updated', conversation: agg.summary });
    }
    if (options.labels !== false) {
      for (const label of computed.labels.values()) this.emit({ type: 'label.updated', label });
    }
    this.emit({ type: 'overview', overview: this.overviewOf(computed) });
  }

  /** Supprime les conversations vides, sauf celles qu'une règle alimente. */
  private dropEmptyConversations(ids: Id[]): void {
    for (const id of ids) {
      if (!this.conversations.has(id)) continue;
      let hasMessage = false;
      for (const m of this.messages.values()) {
        if (m.conversationId === id) {
          hasMessage = true;
          break;
        }
      }
      if (hasMessage) continue;
      const targeted = this.rules.some((r) => r.target.kind === 'conversation' && r.target.conversationId === id);
      if (!targeted) this.conversations.delete(id);
    }
  }

  // ───────────────────────────── Règles ─────────────────────────────

  private facts(m: StoredMessage): RuleFacts {
    return {
      accountId: m.accountId,
      from: m.from,
      to: m.to,
      cc: m.cc,
      subject: m.subject,
      text: m.bodyText,
      hasAttachments: m.attachments.length > 0,
    };
  }

  /** Applique une règle à un message ; renvoie les conversations touchées, ou null si elle ne correspond pas. */
  private applyRuleToMessage(rule: Rule, m: StoredMessage): Id[] | null {
    if (!rule.enabled || m.flags.draft) return null;
    if (!matchRule(rule.conditions, this.facts(m))) return null;
    const touched: Id[] = [m.conversationId];
    const target = rule.target;
    if (target.kind === 'label') {
      if (this.labels.has(target.labelId)) {
        const holder = target.scope === 'message' ? m : this.conversations.get(m.conversationId);
        if (holder && !holder.labels.some((l) => l.labelId === target.labelId && l.ruleId === rule.id)) {
          holder.labels.push({ labelId: target.labelId, origin: 'rule', ruleId: rule.id });
        }
      }
    } else if (target.conversationId && !m.locked && m.conversationId !== target.conversationId) {
      const destination = this.conversations.get(target.conversationId);
      if (destination) {
        const previous = m.conversationId;
        m.conversationId = destination.id;
        touched.push(destination.id);
        this.dropEmptyConversations([previous]);
      }
    }
    const conv = this.conversations.get(m.conversationId);
    if (conv && rule.actions.setPriority !== undefined) conv.priority = rule.actions.setPriority;
    if (rule.actions.markRead) m.flags.seen = true;
    if (rule.actions.archive && m.folderRole === 'inbox') m.folderRole = 'archive';
    rule.matchCount++;
    if (!rule.lastMatchedAt || m.date > Date.parse(rule.lastMatchedAt)) rule.lastMatchedAt = iso(m.date);
    return touched;
  }

  private applyRuleToAll(rule: Rule): { matched: number; touched: Id[] } {
    const touched: Id[] = [];
    let matched = 0;
    const ordered = [...this.messages.values()].sort((a, b) => a.date - b.date);
    for (const m of ordered) {
      const result = this.applyRuleToMessage(rule, m);
      if (result) {
        matched++;
        touched.push(...result);
      }
    }
    return { matched, touched };
  }

  private removeRuleLinks(ruleId: Id): void {
    for (const conv of this.conversations.values()) conv.labels = conv.labels.filter((l) => l.ruleId !== ruleId);
    for (const m of this.messages.values()) m.labels = m.labels.filter((l) => l.ruleId !== ruleId);
  }

  private assertRuleInput(input: Pick<RuleInput, 'conditions' | 'target'>): void {
    const errors = validateRuleConditions(input.conditions);
    if (errors.length > 0) throw new ApiError('invalid', errors.join(' '), 400);
    if (input.target.kind === 'label' && !this.labels.has(input.target.labelId)) {
      throw new ApiError('invalid', 'Choisissez un libellé pour cette règle.', 400);
    }
    if (input.target.kind === 'conversation' && input.target.conversationId && !this.conversations.has(input.target.conversationId)) {
      throw new ApiError('invalid', 'La conversation visée par cette règle est introuvable.', 400);
    }
  }

  // ───────────────────────────── Arrivée de courrier ─────────────────────────────

  /** Classe un message entrant : conversation (règles, fils), libellés, actions. */
  private ingest(m: StoredMessage): Id[] {
    const touched: Id[] = [];
    const facts = this.facts(m);
    let conversationId: Id | undefined;
    // 1. Une règle qui verse dans une conversation unique.
    for (const rule of this.rules) {
      if (!rule.enabled || rule.target.kind !== 'conversation' || !rule.target.conversationId) continue;
      if (matchRule(rule.conditions, facts) && this.conversations.has(rule.target.conversationId)) {
        conversationId = rule.target.conversationId;
        break;
      }
    }
    // 2. Les fils : un message connu est cité.
    if (!conversationId) {
      const cited = new Set([m.inReplyTo, ...m.references].filter((x): x is string => !!x));
      if (cited.size > 0) {
        for (const other of this.messages.values()) {
          if (cited.has(other.messageId)) {
            conversationId = other.conversationId;
            break;
          }
        }
      }
    }
    // 3. Sinon, nouvelle conversation.
    if (!conversationId) conversationId = this.newConversation(this.nextId('c'), 'thread').id;
    m.conversationId = conversationId;
    this.messages.set(m.id, m);
    touched.push(conversationId);
    for (const rule of [...this.rules].sort((a, b) => a.position - b.position)) {
      const result = this.applyRuleToMessage(rule, m);
      if (result) touched.push(...result);
    }
    return touched;
  }

  /** Fait arriver le prochain courrier du scénario. Renvoie faux quand il est épuisé. */
  simulateIncoming(custom?: SeedIncoming): boolean {
    const next = custom ?? this.incomingQueue.shift();
    if (!next) return false;
    const seedAccount = SEED_ACCOUNTS.find((a) => a.key === next.acc);
    const account = this.accounts.find((a) => a.id === seedAccount?.id) ?? this.accounts[0];
    if (!account) return false;
    const related = next.replyTo ? this.lastMessageOf(next.replyTo) : undefined;
    const id = this.nextId('m');
    const message: StoredMessage = {
      id,
      accountId: account.id,
      folderRole: 'inbox',
      conversationId: '',
      subject: next.subject,
      from: PEOPLE[next.from],
      to: [this.selfAddress(account)],
      cc: (next.cc ?? []).map((k) => PEOPLE[k]),
      bcc: [],
      replyTo: [],
      date: this.clock(),
      bodyText: next.text,
      attachments: this.attachments(id, next.att),
      flags: { seen: false, flagged: false, answered: false, draft: false },
      direction: 'in',
      messageId: `<${id}@demo.exemple.fr>`,
      inReplyTo: related?.messageId,
      references: related ? [...related.references, related.messageId] : [],
      locked: false,
      labels: [],
    };
    this.deliver(message);
    return true;
  }

  /** Classe un message entrant, puis diffuse les événements et la notification éventuelle. */
  private deliver(message: StoredMessage): void {
    const touched = this.ingest(message);
    const computed = this.compute();
    const agg = computed.aggregates.get(message.conversationId);
    if (agg) {
      this.emit({ type: 'message.new', message: this.toSummary(message), conversation: agg.summary });
      const date = new Date(this.clock());
      const decision = resolveNotification({
        priority: agg.summary.effectivePriority,
        labelOverrides: agg.summary.labelIds.map((labelId) => {
          const l = computed.labels.get(labelId);
          return { priority: l?.priority ?? 2, notify: l?.notify ?? null };
        }),
        muted: agg.conv.muted,
        settings: this.settings.notifications,
        localMinutes: date.getHours() * 60 + date.getMinutes(),
      });
      if (decision.notify) {
        this.emit({
          type: 'notification',
          notification: {
            id: this.nextId('n'),
            conversationId: message.conversationId,
            messageId: message.id,
            title: message.from.name ?? message.from.address,
            body: `${message.subject} — ${makeSnippet(message.bodyText).slice(0, 90)}`,
            priority: agg.summary.effectivePriority,
            sound: decision.policy.sound,
            createdAt: iso(this.clock()),
          },
        });
      }
    }
    this.changed(touched);
  }

  private later(fn: () => void, ms: number): void {
    const timer = setTimeout(() => {
      this.pendingTimers.delete(timer);
      fn();
    }, ms);
    this.pendingTimers.add(timer);
  }

  private scheduleIncoming(delay: number): void {
    if (this.incomingTimer !== null) return;
    if (!this.autoIncoming || this.handlers.size === 0 || this.incomingQueue.length === 0) return;
    this.incomingTimer = setTimeout(() => {
      this.incomingTimer = null;
      if (this.simulateIncoming()) this.scheduleIncoming(this.incomingDelays[1]);
    }, delay);
  }

  /** Active ou coupe l'arrivée simulée de courrier. */
  setAutoIncoming(enabled: boolean): void {
    this.autoIncoming = enabled;
    if (!enabled) this.stopTimers();
    else this.scheduleIncoming(this.incomingDelays[0]);
  }

  private stopTimers(): void {
    if (this.incomingTimer !== null) clearTimeout(this.incomingTimer);
    this.incomingTimer = null;
    for (const t of this.pendingTimers) clearTimeout(t);
    this.pendingTimers.clear();
  }

  // ───────────────────────────── Conversions ─────────────────────────────

  private toSummary(m: StoredMessage): MessageSummary {
    return {
      id: m.id,
      accountId: m.accountId,
      folderId: `${m.accountId}:${m.folderRole}`,
      folderRole: m.folderRole,
      conversationId: m.conversationId,
      subject: m.subject,
      from: m.from,
      to: [...m.to],
      cc: [...m.cc],
      date: iso(m.date),
      snippet: makeSnippet(m.bodyText),
      flags: { ...m.flags },
      hasAttachments: m.attachments.length > 0,
      direction: m.direction,
      labelIds: [...new Set(m.labels.map((l) => l.labelId))].filter((id) => this.labels.has(id)),
      size: messageSize(m),
      folderName: FOLDER_NAMES[m.folderRole],
    };
  }

  private toDetail(m: StoredMessage, remoteImages: boolean): MessageDetail {
    const html = m.htmlKind ? demoHtml(m, remoteImages) : undefined;
    return {
      ...this.toSummary(m),
      bcc: [...m.bcc],
      replyTo: [...m.replyTo],
      messageId: m.messageId,
      inReplyTo: m.inReplyTo,
      references: [...m.references],
      bodyHtml: html?.replace(IMAGE_TOKEN, ''),
      bodyText: m.bodyText,
      attachments: clone(m.attachments),
      hasRemoteImages: !!m.htmlKind && !remoteImages,
      size: messageSize(m),
    };
  }

  private draftAsMessage(d: Draft): MessageSummary {
    const account = this.accounts.find((a) => a.id === d.accountId);
    return {
      id: d.id,
      accountId: d.accountId,
      folderId: `${d.accountId}:drafts`,
      folderRole: 'drafts',
      conversationId: d.conversationId ?? '',
      subject: d.subject,
      from: account ? this.selfAddress(account) : { address: '' },
      to: [...d.to],
      cc: [...d.cc],
      date: d.updatedAt,
      snippet: makeSnippet(d.bodyText),
      flags: { seen: true, flagged: false, answered: false, draft: true },
      hasAttachments: d.attachments.length > 0,
      direction: 'out',
      labelIds: [],
    };
  }

  // ───────────────────────────── Authentification ─────────────────────────────

  async authStatus(): Promise<AuthStatus> {
    return this.respond({ setupRequired: this.setupRequired, authenticated: this.authenticated, demo: true, version: '0.1.0-démo' });
  }

  async setup(password: string): Promise<void> {
    this.setupRequired = false;
    return this.login(password);
  }

  async login(password: string): Promise<void> {
    if (/^faux$/i.test(password)) throw new ApiError('unauthorized', 'Mot de passe incorrect.', 401);
    this.authenticated = true;
    return this.respond(undefined);
  }

  async logout(): Promise<void> {
    this.authenticated = false;
    return this.respond(undefined);
  }

  /** Rejoue l'installation : instance sans mot de passe ni compte ; le courrier revient avec le premier compte ajouté. */
  simulateFirstRun(): void {
    this.setupRequired = true;
    this.authenticated = false;
    this.firstRun = true;
    this.clearAll();
  }

  private clearAll(): void {
    this.stopTimers();
    this.accounts = [];
    this.rules = [];
    this.tokens = [];
    this.webhooks = [];
    this.externalActions = [];
    for (const map of [this.messages, this.conversations, this.labels, this.drafts, this.folderPrefs]) map.clear();
  }

  // ───────────────────────────── Comptes ─────────────────────────────

  async discoverAccount(email: string): Promise<DiscoverResult> {
    const trimmed = email.trim().toLowerCase();
    const at = trimmed.lastIndexOf('@');
    if (at < 1 || at === trimmed.length - 1) throw new ApiError('invalid', 'Adresse e-mail invalide.', 400);
    const domain = trimmed.slice(at + 1);
    const preset = PRESET_PROVIDERS[domain];
    if (preset) {
      return this.respond({
        email: trimmed,
        domain,
        providerId: preset.name.toLowerCase().replace(/\s+/g, '-'),
        providerName: preset.name,
        imap: { host: preset.imap, port: 993, security: 'tls' },
        smtp: { host: preset.smtp, port: 465, security: 'tls' },
        username: trimmed,
        authKind: preset.appPassword ? 'app-password' : 'password',
        source: 'preset',
        confidence: 'high',
        help: preset.appPassword
          ? {
              title: `Mot de passe d'application ${preset.name}`,
              steps: [
                'Activez la validation en deux étapes sur votre compte.',
                "Créez un mot de passe d'application nommé « Courrier ».",
                'Collez ici les 16 caractères obtenus ; les espaces sont sans importance.',
              ],
              url: preset.name === 'Gmail' ? 'https://myaccount.google.com/apppasswords' : undefined,
            }
          : undefined,
      });
    }
    return this.respond({
      email: trimmed,
      domain,
      imap: { host: `imap.${domain}`, port: 993, security: 'tls' },
      smtp: { host: `smtp.${domain}`, port: 465, security: 'tls' },
      username: trimmed,
      authKind: 'password',
      source: 'guess',
      confidence: 'low',
      warnings: ['Ce domaine a plusieurs serveurs possibles. Si la connexion échoue, essayez une autre configuration.'],
      alternatives: [
        { label: 'Serveur unique « mail »', imap: { host: `mail.${domain}`, port: 993, security: 'tls' }, smtp: { host: `mail.${domain}`, port: 587, security: 'starttls' } },
        { label: 'Hébergement OVH', imap: { host: 'ssl0.ovh.net', port: 993, security: 'tls' }, smtp: { host: 'ssl0.ovh.net', port: 465, security: 'tls' } },
      ],
    });
  }

  /** Mots de passe d'essai : « faux » est refusé, « lent » ne répond pas, « certificat » échoue sauf certificat accepté. */
  async testAccount(input: AccountCreate): Promise<ConnectionTestResult> {
    if (/^faux$/i.test(input.password)) {
      const refused = { ok: false, code: 'auth' as const, error: 'Identifiant ou mot de passe refusé.' };
      return this.respond({ imap: refused, smtp: refused });
    }
    if (/^lent$/i.test(input.password)) return this.respond({ imap: { ok: true }, smtp: { ok: false, code: 'timeout', error: 'Le serveur ne répond pas.' } });
    if (/^certificat$/i.test(input.password) && !input.imap.allowInvalidCert) {
      const tls = { ok: false, code: 'tls' as const, error: 'Certificat non reconnu.' };
      return this.respond({ imap: tls, smtp: tls });
    }
    return this.respond({ imap: { ok: true }, smtp: { ok: true } });
  }

  async listAccounts(): Promise<Account[]> {
    return this.respond(clone(this.accounts));
  }

  async createAccount(input: AccountCreate): Promise<Account> {
    if (this.accounts.some((a) => a.email.toLowerCase() === input.email.trim().toLowerCase() && a.imap.host.toLowerCase() === input.imap.host.toLowerCase())) {
      throw new ApiError('conflict', 'Ce compte est déjà configuré.', 409);
    }
    const account: Account = {
      id: this.nextId('acc'),
      email: input.email.trim(),
      displayName: input.displayName,
      label: input.label ?? input.email.split('@')[1] ?? input.email,
      color: input.color ?? PALETTE[this.accounts.length % PALETTE.length] ?? '#2563eb',
      providerId: input.providerId,
      imap: clone(input.imap),
      smtp: clone(input.smtp),
      username: input.username,
      authKind: input.authKind,
      enabled: true,
      signature: input.signature,
      syncDays: input.syncDays ?? this.settings.sync.defaultSyncDays,
      status: { state: 'syncing', progress: { done: 0, total: 0 } },
      createdAt: iso(this.clock()),
    };
    this.accounts.push(account);
    this.simulateInitialSync(account);
    this.changed([]);
    return this.respond(clone(account));
  }

  /** Première synchro simulée : progression, puis courrier (tout le jeu fictif si c'est le premier compte). */
  private simulateInitialSync(account: Account): void {
    const total = this.firstRun ? 96 : 0;
    const steps = 6;
    for (let i = 1; i <= steps; i++) {
      this.later(() => {
        if (!this.accounts.includes(account)) return;
        account.status = i < steps ? { state: 'syncing', progress: { done: Math.round((total * i) / steps), total, folder: i < 4 ? 'Réception' : 'Envoyés' } } : { state: 'idle', lastSyncAt: iso(this.clock()) };
        if (i === steps && this.firstRun) this.adoptSeed(account);
        this.emit({ type: 'account.status', accountId: account.id, status: account.status });
      }, 500 * i);
    }
  }

  /** Le compte ajouté prend la place du premier compte fictif, avec son courrier et ses libellés. */
  private adoptSeed(account: Account): void {
    this.firstRun = false;
    this.clearAll();
    this.seed();
    const [first, ...others] = this.accounts;
    if (!first) return;
    const { id } = first;
    Object.assign(first, clone(account), { id: account.id });
    for (const m of this.messages.values()) if (m.accountId === id) m.accountId = account.id;
    for (const d of this.drafts.values()) if (d.accountId === id) d.accountId = account.id;
    for (const other of others) void this.deleteAccount(other.id);
    this.accounts = [Object.assign(account, clone(first))];
    this.changed([...this.conversations.keys()]);
  }

  async updateAccount(id: Id, patch: AccountUpdate): Promise<Account> {
    const account = this.account(id);
    const { password: _password, ...rest } = patch;
    Object.assign(account, clone(rest));
    if (patch.enabled !== undefined) {
      account.status = { ...account.status, state: patch.enabled ? 'idle' : 'disabled' };
      this.emit({ type: 'account.status', accountId: id, status: account.status });
    }
    this.changed([...this.conversations.keys()]);
    return this.respond(clone(account));
  }

  async deleteAccount(id: Id): Promise<void> {
    this.account(id);
    const touched: Id[] = [];
    for (const m of [...this.messages.values()]) {
      if (m.accountId === id) {
        touched.push(m.conversationId);
        this.messages.delete(m.id);
      }
    }
    for (const d of [...this.drafts.values()]) {
      if (d.accountId === id) {
        this.drafts.delete(d.id);
        this.emit({ type: 'draft.removed', id: d.id });
      }
    }
    this.accounts = this.accounts.filter((a) => a.id !== id);
    this.dropEmptyConversations(touched);
    this.changed(touched);
    return this.respond(undefined);
  }

  async syncAccount(id?: Id): Promise<void> {
    const targets = id ? [this.account(id)] : this.accounts.filter((a) => a.enabled);
    for (const account of targets) {
      account.status = { state: 'syncing', lastSyncAt: account.status.lastSyncAt };
      this.emit({ type: 'account.status', accountId: account.id, status: account.status });
      this.later(() => {
        account.status = { state: 'idle', lastSyncAt: iso(this.clock()) };
        this.emit({ type: 'account.status', accountId: account.id, status: account.status });
      }, 700);
    }
    return this.respond(undefined);
  }

  async listFolders(accountId: Id): Promise<Folder[]> {
    this.account(accountId);
    const roles: Array<[FolderRole, string, string]> = [
      ['inbox', 'INBOX', 'Boîte de réception'],
      ['sent', 'Sent', 'Envoyés'],
      ['drafts', 'Drafts', 'Brouillons'],
      ['archive', 'Archive', 'Archives'],
      ['trash', 'Trash', 'Corbeille'],
      ['spam', 'Junk', 'Indésirables'],
    ];
    const folders = roles.map(([role, path, name]): Folder => {
      const id = `${accountId}:${role}`;
      const prefs = this.folderPrefs.get(id);
      let total = 0;
      let unread = 0;
      for (const m of this.messages.values()) {
        if (m.accountId !== accountId || m.folderRole !== role) continue;
        total++;
        if (!m.flags.seen) unread++;
      }
      if (role === 'drafts') total = [...this.drafts.values()].filter((d) => d.accountId === accountId).length;
      return {
        id,
        accountId,
        path,
        name,
        role: prefs?.role ?? role,
        syncEnabled: prefs?.syncEnabled ?? (role !== 'trash' && role !== 'spam'),
        total,
        unread,
      };
    });
    return this.respond(folders);
  }

  async updateFolder(id: Id, patch: { syncEnabled?: boolean; role?: Folder['role'] }): Promise<Folder> {
    const accountId = id.split(':')[0] ?? '';
    this.folderPrefs.set(id, { ...this.folderPrefs.get(id), ...patch });
    const folder = (await this.listFolders(accountId)).find((f) => f.id === id);
    if (!folder) throw new ApiError('not_found', 'Dossier introuvable.', 404);
    return folder;
  }

  // ───────────────────────────── Vue d'ensemble ─────────────────────────────

  async getOverview(): Promise<Overview> {
    return this.respond(this.overviewOf(this.compute()));
  }

  // ───────────────────────────── Conversations ─────────────────────────────

  private matchesView(agg: Aggregate, view: ConversationQuery['view']): boolean {
    if (agg.status === 'empty') return false;
    if (view === 'trash') return agg.all.some((m) => m.folderRole === 'trash');
    if (view === 'spam') return agg.all.some((m) => m.folderRole === 'spam');
    if (agg.status !== 'live') return false;
    const s = agg.summary;
    switch (view) {
      case 'inbox':
        return s.inInbox;
      case 'all':
        return true;
      case 'unread':
        return s.unreadCount > 0;
      case 'flagged':
        return s.flagged;
      case 'sent':
        return agg.visible.some((m) => m.direction === 'out');
      case 'archive':
        return !s.inInbox && agg.visible.some((m) => m.folderRole === 'archive');
      default:
        return view.startsWith('label:') && s.labelIds.includes(view.slice('label:'.length));
    }
  }

  private searchText(agg: Aggregate): string {
    const parts: string[] = [agg.summary.title];
    for (const m of agg.visible) {
      parts.push(m.subject, m.bodyText, m.from.name ?? '', m.from.address);
      for (const a of [...m.to, ...m.cc]) parts.push(a.name ?? '', a.address);
    }
    return foldText(parts.join(' '));
  }

  async listConversations(query: ConversationQuery): Promise<Page<ConversationSummary>> {
    const computed = this.compute();
    const sort = query.sort ?? this.settings.display.defaultSort;
    const terms = foldText(query.q ?? '').split(' ').filter(Boolean);
    const matches: ConversationSummary[] = [];
    for (const agg of computed.aggregates.values()) {
      if (!this.matchesView(agg, query.view)) continue;
      if (query.accountId && !agg.summary.accountIds.includes(query.accountId)) continue;
      if (query.minPriority !== undefined && agg.summary.effectivePriority < query.minPriority) continue;
      if (terms.length > 0) {
        const haystack = this.searchText(agg);
        if (!terms.every((t) => haystack.includes(t))) continue;
      }
      matches.push(agg.summary);
    }
    matches.sort((a, b) => compareConversations(a, b, sort));
    const offset = Math.max(0, parseInt(query.cursor ?? '0', 10) || 0);
    const limit = Math.min(200, Math.max(1, query.limit ?? 50));
    const items = matches.slice(offset, offset + limit);
    return this.respond({
      items,
      nextCursor: offset + limit < matches.length ? String(offset + limit) : null,
      total: matches.length,
    });
  }

  async getConversation(id: Id): Promise<ConversationDetail> {
    this.conversation(id);
    const agg = this.compute().aggregates.get(id);
    if (!agg) throw new ApiError('not_found', 'Conversation introuvable.', 404);
    const detail: ConversationDetail & { viewScore: number; viewScoreAt: string | null } = {
      ...agg.summary,
      messages: agg.visible.map((m) => this.toSummary(m)),
      links: clone(agg.conv.links),
      ruleIds: this.rules
        .filter(
          (r) =>
            (r.target.kind === 'conversation' && r.target.conversationId === id) ||
            agg.conv.labels.some((l) => l.ruleId === r.id) ||
            agg.visible.some((m) => m.labels.some((l) => l.ruleId === r.id)),
        )
        .map((r) => r.id),
      // Ajout facultatif (voir docs/CONTRACT-NOTES.md) : de quoi détailler la chaleur.
      viewScore: agg.conv.views.score,
      viewScoreAt: agg.conv.views.at === null ? null : iso(agg.conv.views.at),
    };
    return this.respond(detail);
  }

  private summaryOf(id: Id): ConversationSummary {
    const agg = this.compute().aggregates.get(id);
    if (!agg) throw new ApiError('not_found', 'Conversation introuvable.', 404);
    return agg.summary;
  }

  async updateConversation(id: Id, patch: ConversationUpdate): Promise<ConversationSummary> {
    const conv = this.conversation(id);
    if (patch.title !== undefined) conv.customTitle = patch.title && patch.title.trim() ? patch.title.trim() : null;
    if (patch.priority !== undefined) conv.priority = patch.priority;
    if (patch.colorMode !== undefined) conv.colorMode = patch.colorMode;
    if (patch.color !== undefined) conv.color = patch.color;
    if (conv.colorMode === 'manual' && !conv.color) conv.color = PALETTE[0] ?? '#2563eb';
    if (patch.pinned !== undefined) conv.pinned = patch.pinned;
    if (patch.muted !== undefined) conv.muted = patch.muted;
    this.changed([id]);
    return this.respond(this.summaryOf(id));
  }

  private applyAction(m: StoredMessage, action: MessageAction['action']): void {
    switch (action) {
      case 'markRead':
        m.flags.seen = true;
        break;
      case 'markUnread':
        m.flags.seen = false;
        break;
      case 'flag':
        m.flags.flagged = true;
        break;
      case 'unflag':
        m.flags.flagged = false;
        break;
      case 'archive':
        if (m.folderRole === 'inbox') m.folderRole = 'archive';
        break;
      case 'trash':
        m.folderRole = 'trash';
        break;
      case 'spam':
        m.folderRole = 'spam';
        break;
      case 'moveToInbox':
        if (m.direction === 'in' || m.folderRole !== 'sent') m.folderRole = 'inbox';
        break;
    }
  }

  async conversationAction(id: Id, action: ConversationAction): Promise<void> {
    this.conversation(id);
    const all = [...this.messages.values()].filter((m) => m.conversationId === id);
    const { visible } = this.visibleMessages(all);
    let targets: StoredMessage[];
    if (action.action === 'markUnread') {
      // Comme dans les clients usuels : on rend non lu le dernier message reçu.
      const lastIncoming = [...visible].reverse().find((m) => m.direction === 'in') ?? visible[visible.length - 1];
      targets = lastIncoming ? [lastIncoming] : [];
    } else if (action.action === 'flag') {
      const last = visible[visible.length - 1];
      targets = last ? [last] : [];
    } else if (action.action === 'archive') {
      targets = all.filter((m) => m.folderRole === 'inbox');
    } else if (action.action === 'moveToInbox') {
      targets = all.filter((m) => m.direction === 'in' && m.folderRole !== 'inbox');
      if (targets.length === 0) targets = all.filter((m) => m.folderRole !== 'sent');
    } else {
      targets = all;
    }
    for (const m of targets) this.applyAction(m, action.action);
    this.changed([id]);
    return this.respond(undefined);
  }

  async recordConversationView(id: Id): Promise<void> {
    const conv = this.conversation(id);
    conv.views = bumpViewScore(conv.views, this.clock(), this.viewsHalfLife());
    this.changed([id]);
    return this.respond(undefined);
  }

  async addConversationLabel(id: Id, labelId: Id): Promise<ConversationSummary> {
    const conv = this.conversation(id);
    this.label(labelId);
    if (!conv.labels.some((l) => l.labelId === labelId && l.origin === 'manual')) {
      conv.labels.push({ labelId, origin: 'manual' });
    }
    this.changed([id]);
    return this.respond(this.summaryOf(id));
  }

  async removeConversationLabel(id: Id, labelId: Id): Promise<ConversationSummary> {
    const conv = this.conversation(id);
    // Retrait explicite : on enlève le libellé d'où qu'il vienne (conversation et messages).
    conv.labels = conv.labels.filter((l) => l.labelId !== labelId);
    for (const m of this.messages.values()) {
      if (m.conversationId === id) m.labels = m.labels.filter((l) => l.labelId !== labelId);
    }
    this.changed([id]);
    return this.respond(this.summaryOf(id));
  }

  async mergeConversations(ids: Id[]): Promise<ConversationSummary> {
    const unique = [...new Set(ids)];
    if (unique.length < 2) throw new ApiError('invalid', 'Sélectionnez au moins deux conversations à fusionner.', 400);
    const convs = unique.map((id) => this.conversation(id));
    // Fusion vers la plus ancienne (premier message le plus ancien).
    const firstDate = (id: Id): number => {
      let min = Number.POSITIVE_INFINITY;
      for (const m of this.messages.values()) if (m.conversationId === id && m.date < min) min = m.date;
      return min;
    };
    const target = [...convs].sort((a, b) => firstDate(a.id) - firstDate(b.id) || a.id.localeCompare(b.id))[0];
    if (!target) throw new ApiError('invalid', 'Fusion impossible.', 400);
    for (const source of convs) {
      if (source.id === target.id) continue;
      for (const m of this.messages.values()) {
        if (m.conversationId === source.id) {
          m.conversationId = target.id;
          m.locked = true;
        }
      }
      for (const link of source.labels) {
        if (!target.labels.some((l) => l.labelId === link.labelId && l.origin === link.origin && l.ruleId === link.ruleId)) {
          target.labels.push(link);
        }
      }
      for (const d of this.drafts.values()) if (d.conversationId === source.id) d.conversationId = target.id;
      for (const link of source.links) target.links.push({ ...link, conversationId: target.id });
      for (const rule of this.rules) {
        if (rule.target.kind === 'conversation' && rule.target.conversationId === source.id) {
          rule.target.conversationId = target.id;
        }
      }
      if (target.priority === null) target.priority = source.priority;
      else if (source.priority !== null && source.priority > target.priority) target.priority = source.priority;
      target.pinned = target.pinned || source.pinned;
      if (source.views.at !== null && source.views.score > target.views.score) target.views = { ...source.views };
      this.conversations.delete(source.id);
    }
    target.identity = 'manual';
    this.changed(unique);
    return this.respond(this.summaryOf(target.id));
  }

  async splitConversation(id: Id, messageIds: Id[]): Promise<ConversationSummary> {
    const source = this.conversation(id);
    const moving = [...new Set(messageIds)].map((mid) => this.message(mid)).filter((m) => m.conversationId === id);
    if (moving.length === 0) throw new ApiError('invalid', 'Choisissez au moins un message à sortir de la conversation.', 400);
    const total = [...this.messages.values()].filter((m) => m.conversationId === id);
    const movingKeys = new Set(moving.map((m) => m.messageId));
    if (total.every((m) => movingKeys.has(m.messageId))) {
      throw new ApiError('invalid', 'Impossible de sortir tous les messages : la conversation resterait vide.', 400);
    }
    const created = this.newConversation(this.nextId('c'), 'manual');
    // Les autres copies du même courrier (autre compte) suivent.
    for (const m of total) {
      if (movingKeys.has(m.messageId)) {
        m.conversationId = created.id;
        m.locked = true;
      }
    }
    for (const link of source.labels) if (link.origin === 'manual') created.labels.push({ ...link });
    source.identity = 'manual';
    this.changed([id, created.id]);
    return this.respond(this.summaryOf(created.id));
  }

  // ───────────────────────────── Messages ─────────────────────────────

  async listMessages(query: MessageQuery): Promise<Page<MessageSummary>> {
    const terms = foldText(query.q ?? '').split(' ').filter(Boolean);
    let items: MessageSummary[];
    if (query.view === 'drafts') {
      items = [...this.drafts.values()].map((d) => this.draftAsMessage(d));
    } else {
      const source = [...this.messages.values()].filter((m) => {
        if (query.view === 'inbox') return m.folderRole === 'inbox';
        if (query.view === 'sent') return m.folderRole === 'sent';
        return m.folderRole !== 'trash' && m.folderRole !== 'spam';
      });
      // Vue « tout » : une seule copie par Message-ID.
      const unique = query.view === 'all' ? this.visibleMessages(source).visible : source;
      items = unique
        .filter((m) => {
          if (terms.length === 0) return true;
          const hay = foldText(
            [m.subject, m.bodyText, m.from.name ?? '', m.from.address, ...m.to.flatMap((a) => [a.name ?? '', a.address])].join(' '),
          );
          return terms.every((t) => hay.includes(t));
        })
        .map((m) => this.toSummary(m));
    }
    if (query.accountId) items = items.filter((m) => m.accountId === query.accountId);
    items.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
    const offset = Math.max(0, parseInt(query.cursor ?? '0', 10) || 0);
    const limit = Math.min(200, Math.max(1, query.limit ?? 50));
    return this.respond({
      items: items.slice(offset, offset + limit),
      nextCursor: offset + limit < items.length ? String(offset + limit) : null,
      total: items.length,
    });
  }

  async getMessage(id: Id, options?: { remoteImages?: boolean }): Promise<MessageDetail> {
    const m = this.message(id);
    const allowed = options?.remoteImages === true || this.settings.sync.remoteImages === 'always';
    return this.respond(this.toDetail(m, allowed));
  }

  async messageAction(id: Id, action: MessageAction): Promise<void> {
    const m = this.message(id);
    // Les autres copies du même courrier suivent l'état lu / suivi.
    const copies = [...this.messages.values()].filter((x) => x.messageId === m.messageId);
    const flagOnly = action.action === 'markRead' || action.action === 'markUnread' || action.action === 'flag' || action.action === 'unflag';
    for (const target of flagOnly ? copies : [m]) this.applyAction(target, action.action);
    this.changed([m.conversationId]);
    return this.respond(undefined);
  }

  async moveMessageToConversation(id: Id, conversationId: Id): Promise<ConversationSummary> {
    const m = this.message(id);
    this.conversation(conversationId);
    const previous = m.conversationId;
    if (previous !== conversationId) {
      for (const copy of this.messages.values()) {
        if (copy.messageId === m.messageId) {
          copy.conversationId = conversationId;
          copy.locked = true;
        }
      }
      const destination = this.conversation(conversationId);
      if (destination.identity === 'thread') destination.identity = 'manual';
      this.dropEmptyConversations([previous]);
    }
    this.changed([previous, conversationId]);
    return this.respond(this.summaryOf(conversationId));
  }

  async addMessageLabel(id: Id, labelId: Id): Promise<void> {
    const m = this.message(id);
    this.label(labelId);
    if (!m.labels.some((l) => l.labelId === labelId && l.origin === 'manual')) m.labels.push({ labelId, origin: 'manual' });
    this.changed([m.conversationId]);
    return this.respond(undefined);
  }

  async removeMessageLabel(id: Id, labelId: Id): Promise<void> {
    const m = this.message(id);
    m.labels = m.labels.filter((l) => l.labelId !== labelId);
    this.changed([m.conversationId]);
    return this.respond(undefined);
  }

  /** Pas de fichier réel en démonstration : chaîne vide = pièce jointe non téléchargeable. */
  attachmentUrl(_messageId: Id, _attachmentId: string): string {
    return '';
  }

  // ───────────────────────────── Brouillons et envoi ─────────────────────────────

  async listDrafts(): Promise<Draft[]> {
    const drafts = [...this.drafts.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return this.respond(clone(drafts));
  }

  async getDraft(id: Id): Promise<Draft> {
    const draft = this.drafts.get(id);
    if (!draft) throw new ApiError('not_found', 'Brouillon introuvable.', 404);
    return this.respond(clone(draft));
  }

  private defaultAccount(): Account {
    const account = this.accounts.find((a) => a.enabled) ?? this.accounts[0];
    if (!account) throw new ApiError('invalid', "Ajoutez d'abord un compte.", 400);
    return account;
  }

  private signatureBlock(account: Account): string {
    return account.signature ? `\n\n-- \n${account.signature}` : '';
  }

  async prepareDraft(mode: ReplyMode, relatedMessageId?: Id): Promise<DraftInput> {
    if (mode === 'new' || !relatedMessageId) {
      const account = this.defaultAccount();
      return this.respond({
        accountId: account.id,
        to: [],
        cc: [],
        bcc: [],
        subject: '',
        bodyText: this.signatureBlock(account),
        replyMode: 'new',
      });
    }
    const m = this.message(relatedMessageId);
    const self = this.selfAddresses();
    const notSelf = (a: Address): boolean => !self.has(a.address.toLowerCase());
    // Compte d'envoi : celui qui a reçu le message.
    const account = this.accounts.find((a) => a.id === m.accountId) ?? this.defaultAccount();
    const sender = m.replyTo.length > 0 ? m.replyTo : [m.from];
    let to: Address[] = [];
    let cc: Address[] = [];
    if (mode === 'reply') {
      to = m.direction === 'out' ? m.to.filter(notSelf) : sender;
      if (to.length === 0) to = m.to;
    } else if (mode === 'replyAll') {
      to = uniqueAddresses(m.direction === 'out' ? m.to : [...sender, ...m.to]).filter(notSelf);
      const inTo = new Set(to.map((a) => a.address.toLowerCase()));
      cc = uniqueAddresses(m.cc).filter((a) => notSelf(a) && !inTo.has(a.address.toLowerCase()));
      if (to.length === 0) to = sender;
    }
    const bare = stripSubjectPrefixes(m.subject);
    const subject = mode === 'forward' ? `TR: ${bare}` : `Re: ${bare}`;
    const when = new Date(m.date).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' });
    const who = m.from.name ? `${m.from.name} <${m.from.address}>` : m.from.address;
    let quote: string;
    if (mode === 'forward') {
      quote =
        `---------- Message transféré ----------\n` +
        `De : ${who}\nDate : ${when}\nObjet : ${m.subject}\n` +
        `À : ${m.to.map((a) => a.name ?? a.address).join(', ')}\n\n${m.bodyText}`;
    } else {
      quote = `Le ${when}, ${m.from.name ?? m.from.address} a écrit :\n${m.bodyText
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n')}`;
    }
    return this.respond({
      accountId: account.id,
      to,
      cc,
      bcc: [],
      subject,
      bodyText: `${this.signatureBlock(account)}\n\n${quote}`,
      replyMode: mode,
      relatedMessageId,
    });
  }

  private normalizeDraftInput(input: DraftInput): DraftInput {
    this.account(input.accountId);
    return {
      accountId: input.accountId,
      to: uniqueAddresses(input.to),
      cc: uniqueAddresses(input.cc),
      bcc: uniqueAddresses(input.bcc),
      subject: input.subject,
      bodyText: input.bodyText,
      bodyHtml: input.bodyHtml,
      replyMode: input.replyMode ?? 'new',
      relatedMessageId: input.relatedMessageId,
    };
  }

  private draftChanged(draft: Draft): void {
    this.emit({ type: 'draft.updated', draft: clone(draft) });
    this.changed(draft.conversationId ? [draft.conversationId] : [], { labels: false });
  }

  async createDraft(input: DraftInput): Promise<Draft> {
    const normalized = this.normalizeDraftInput(input);
    const related = normalized.relatedMessageId ? this.messages.get(normalized.relatedMessageId) : undefined;
    const draft: Draft = {
      ...normalized,
      id: this.nextId('d'),
      conversationId: related && normalized.replyMode !== 'forward' ? related.conversationId : undefined,
      attachments: [],
      updatedAt: iso(this.clock()),
      status: 'draft',
      origin: 'local',
    };
    this.drafts.set(draft.id, draft);
    this.draftChanged(draft);
    return this.respond(clone(draft));
  }

  async updateDraft(id: Id, input: DraftInput): Promise<Draft> {
    const existing = this.drafts.get(id);
    if (!existing) throw new ApiError('not_found', 'Brouillon introuvable.', 404);
    const updated: Draft = {
      ...existing,
      ...this.normalizeDraftInput(input),
      updatedAt: iso(this.clock()),
      status: 'draft',
      error: undefined,
    };
    this.drafts.set(id, updated);
    this.draftChanged(updated);
    return this.respond(clone(updated));
  }

  async deleteDraft(id: Id): Promise<void> {
    const draft = this.drafts.get(id);
    if (!draft) throw new ApiError('not_found', 'Brouillon introuvable.', 404);
    this.drafts.delete(id);
    this.emit({ type: 'draft.removed', id });
    this.changed(draft.conversationId ? [draft.conversationId] : [], { labels: false });
    return this.respond(undefined);
  }

  async sendDraft(id: Id): Promise<void> {
    const draft = this.drafts.get(id);
    if (!draft) throw new ApiError('not_found', 'Brouillon introuvable.', 404);
    const recipients = [...draft.to, ...draft.cc, ...draft.bcc];
    if (recipients.length === 0) throw new ApiError('invalid', 'Ajoutez au moins un destinataire.', 400);
    const invalid = recipients.find((a) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.address));
    if (invalid) throw new ApiError('invalid', `Adresse invalide : ${invalid.address}`, 400);
    const account = this.account(draft.accountId);
    const related = draft.relatedMessageId ? this.messages.get(draft.relatedMessageId) : undefined;
    const inThread = !!related && draft.replyMode !== 'forward' && draft.replyMode !== 'new';
    const conversationId = inThread && related ? related.conversationId : this.newConversation(this.nextId('c'), 'thread').id;
    const messageId = this.nextId('m');
    const sent: StoredMessage = {
      id: messageId,
      accountId: account.id,
      folderRole: 'sent',
      conversationId,
      subject: draft.subject || '(sans objet)',
      from: this.selfAddress(account),
      to: [...draft.to],
      cc: [...draft.cc],
      bcc: [...draft.bcc],
      replyTo: [],
      date: this.clock(),
      bodyText: draft.bodyText,
      attachments: draft.attachments.map((a, i) => ({ ...a, id: `${messageId}-pj${i + 1}` })),
      flags: { seen: true, flagged: false, answered: false, draft: false },
      direction: 'out',
      messageId: `<${messageId}@${account.email.split('@')[1] ?? 'exemple.fr'}>`,
      inReplyTo: inThread && related ? related.messageId : undefined,
      references: inThread && related ? [...related.references, related.messageId] : [],
      locked: false,
      labels: [],
    };
    this.messages.set(sent.id, sent);
    if (inThread && related) related.flags.answered = true;
    this.drafts.delete(id);
    this.emit({ type: 'draft.removed', id });
    const touched: Id[] = [conversationId];
    for (const rule of [...this.rules].sort((a, b) => a.position - b.position)) {
      // Les règles de libellé s'appliquent aussi au courrier envoyé (interlocuteurs, sujet).
      if (rule.target.kind !== 'label') continue;
      const result = this.applyRuleToMessage(rule, sent);
      if (result) touched.push(...result);
    }
    // Destinataire = un autre compte de l'utilisateur : la copie reçue arrive dans sa réception.
    for (const other of this.accounts) {
      if (other.id === account.id) continue;
      if (!recipients.some((a) => a.address.toLowerCase() === other.email.toLowerCase())) continue;
      const copyId = this.nextId('m');
      this.messages.set(copyId, {
        ...sent,
        id: copyId,
        accountId: other.id,
        folderRole: 'inbox',
        flags: { seen: false, flagged: false, answered: false, draft: false },
        attachments: sent.attachments.map((a, i) => ({ ...a, id: `${copyId}-pj${i + 1}` })),
        labels: [],
        references: [...sent.references],
      });
    }
    this.changed(touched);
    // Démonstration : le premier destinataire extérieur accuse réception un peu plus tard.
    const self = this.selfAddresses();
    const outside = draft.to.find((a) => !self.has(a.address.toLowerCase()));
    if (this.autoIncoming && outside && this.handlers.size > 0) {
      this.later(() => {
        if (!this.messages.has(sent.id)) return;
        const replyId = this.nextId('m');
        this.deliver({
          id: replyId,
          accountId: account.id,
          folderRole: 'inbox',
          conversationId: '',
          subject: `Re: ${stripSubjectPrefixes(sent.subject)}`,
          from: outside,
          to: [this.selfAddress(account)],
          cc: [],
          bcc: [],
          replyTo: [],
          date: this.clock(),
          bodyText: 'Bien reçu, merci. Je regarde cela et je reviens vers vous rapidement.',
          attachments: [],
          flags: { seen: false, flagged: false, answered: false, draft: false },
          direction: 'in',
          messageId: `<${replyId}@demo.exemple.fr>`,
          inReplyTo: sent.messageId,
          references: [...sent.references, sent.messageId],
          locked: false,
          labels: [],
        });
      }, 7000);
    }
    return this.respond(undefined);
  }

  async uploadDraftAttachment(id: Id, file: Blob, filename: string): Promise<AttachmentMeta> {
    const draft = this.drafts.get(id);
    if (!draft) throw new ApiError('not_found', 'Brouillon introuvable.', 404);
    const meta: AttachmentMeta = {
      id: this.nextId('pj'),
      filename,
      contentType: file.type || 'application/octet-stream',
      size: file.size,
      inline: false,
    };
    draft.attachments.push(meta);
    draft.updatedAt = iso(this.clock());
    this.emit({ type: 'draft.updated', draft: clone(draft) });
    return this.respond(clone(meta));
  }

  async removeDraftAttachment(id: Id, attachmentId: string): Promise<void> {
    const draft = this.drafts.get(id);
    if (!draft) throw new ApiError('not_found', 'Brouillon introuvable.', 404);
    draft.attachments = draft.attachments.filter((a) => a.id !== attachmentId);
    draft.updatedAt = iso(this.clock());
    this.emit({ type: 'draft.updated', draft: clone(draft) });
    return this.respond(undefined);
  }

  async searchContacts(q: string): Promise<Address[]> {
    const self = this.selfAddresses();
    const counts = new Map<string, { address: Address; count: number; last: number }>();
    for (const m of this.messages.values()) {
      for (const a of [m.from, ...m.to, ...m.cc]) {
        const key = a.address.toLowerCase();
        if (!key || self.has(key)) continue;
        const entry = counts.get(key);
        if (entry) {
          entry.count++;
          if (m.date > entry.last) entry.last = m.date;
          if (!entry.address.name && a.name) entry.address = a;
        } else {
          counts.set(key, { address: a, count: 1, last: m.date });
        }
      }
    }
    const needle = foldText(q);
    const compact = q.trim().toLowerCase();
    const results = [...counts.values()]
      .filter((e) => {
        if (!needle && !compact) return true;
        const hay = `${foldText(e.address.name ?? '')} ${e.address.address.toLowerCase()}`;
        return (needle !== '' && hay.includes(needle)) || (compact !== '' && e.address.address.toLowerCase().includes(compact));
      })
      .sort((a, b) => b.count - a.count || b.last - a.last)
      .slice(0, 10)
      .map((e) => ({ ...e.address }));
    return this.respond(results);
  }

  // ───────────────────────────── Libellés ─────────────────────────────

  async listLabels(): Promise<Label[]> {
    return this.respond([...this.compute().labels.values()]);
  }

  private computedLabel(id: Id): Label {
    const label = this.compute().labels.get(id);
    if (!label) throw new ApiError('not_found', 'Libellé introuvable.', 404);
    return label;
  }

  private assertLabelName(name: string, exceptId?: Id): string {
    const trimmed = name.trim();
    if (!trimmed) throw new ApiError('invalid', 'Donnez un nom au libellé.', 400);
    const folded = foldText(trimmed);
    for (const l of this.labels.values()) {
      if (l.id !== exceptId && foldText(l.name) === folded) {
        throw new ApiError('conflict', `Un libellé « ${l.name} » existe déjà.`, 409);
      }
    }
    return trimmed;
  }

  async createLabel(input: LabelInput): Promise<Label> {
    const name = this.assertLabelName(input.name);
    const position = Math.max(-1, ...[...this.labels.values()].map((l) => l.position)) + 1;
    const stored: StoredLabel = {
      id: this.nextId('l'),
      name,
      description: input.description?.trim() || undefined,
      colorMode: input.colorMode ?? 'manual',
      color: input.color ?? PALETTE[position % PALETTE.length] ?? '#2563eb',
      priority: input.priority ?? 2,
      pinned: input.pinned ?? false,
      position,
      notify: input.notify ?? null,
      views: { score: 0, at: null },
      createdAt: this.clock(),
    };
    this.labels.set(stored.id, stored);
    this.changed([]);
    return this.respond(this.computedLabel(stored.id));
  }

  async updateLabel(id: Id, patch: Partial<LabelInput>): Promise<Label> {
    const stored = this.label(id);
    if (patch.name !== undefined) stored.name = this.assertLabelName(patch.name, id);
    if (patch.description !== undefined) stored.description = patch.description.trim() || undefined;
    if (patch.colorMode !== undefined) stored.colorMode = patch.colorMode;
    if (patch.color !== undefined) stored.color = patch.color;
    if (patch.priority !== undefined) stored.priority = patch.priority;
    if (patch.pinned !== undefined) stored.pinned = patch.pinned;
    if (patch.notify !== undefined) stored.notify = patch.notify;
    this.changed(this.conversationsWithLabel(id));
    return this.respond(this.computedLabel(id));
  }

  private conversationsWithLabel(labelId: Id): Id[] {
    const ids = new Set<Id>();
    for (const conv of this.conversations.values()) if (conv.labels.some((l) => l.labelId === labelId)) ids.add(conv.id);
    for (const m of this.messages.values()) if (m.labels.some((l) => l.labelId === labelId)) ids.add(m.conversationId);
    return [...ids];
  }

  async deleteLabel(id: Id): Promise<void> {
    this.label(id);
    const touched = this.conversationsWithLabel(id);
    for (const conv of this.conversations.values()) conv.labels = conv.labels.filter((l) => l.labelId !== id);
    for (const m of this.messages.values()) m.labels = m.labels.filter((l) => l.labelId !== id);
    // Les règles qui visaient ce libellé n'ont plus de cible : elles disparaissent avec lui.
    this.rules = this.rules.filter((r) => !(r.target.kind === 'label' && r.target.labelId === id));
    this.labels.delete(id);
    this.emit({ type: 'label.removed', id });
    this.changed(touched);
    return this.respond(undefined);
  }

  async recordLabelView(id: Id): Promise<void> {
    const stored = this.label(id);
    stored.views = bumpViewScore(stored.views, this.clock(), this.viewsHalfLife());
    this.changed([]);
    return this.respond(undefined);
  }

  async reorderLabels(ids: Id[]): Promise<void> {
    const known = ids.filter((id) => this.labels.has(id));
    const rest = [...this.labels.values()]
      .sort((a, b) => a.position - b.position)
      .map((l) => l.id)
      .filter((id) => !known.includes(id));
    [...known, ...rest].forEach((id, index) => {
      const label = this.labels.get(id);
      if (label) label.position = index;
    });
    this.changed([...this.conversations.keys()]);
    return this.respond(undefined);
  }

  // ───────────────────────────── Règles ─────────────────────────────

  async listRules(): Promise<Rule[]> {
    return this.respond(clone([...this.rules].sort((a, b) => a.position - b.position)));
  }

  async reorderRules(ids: Id[]): Promise<void> {
    const order = (r: Rule): number => (ids.includes(r.id) ? ids.indexOf(r.id) : ids.length + r.position);
    [...this.rules].sort((a, b) => order(a) - order(b)).forEach((rule, index) => (rule.position = index));
    return this.respond(undefined);
  }

  private rule(id: Id): Rule {
    const rule = this.rules.find((r) => r.id === id);
    if (!rule) throw new ApiError('not_found', 'Règle introuvable.', 404);
    return rule;
  }

  async createRule(input: RuleInput): Promise<Rule> {
    if (!input.name.trim()) throw new ApiError('invalid', 'Donnez un nom à la règle.', 400);
    this.assertRuleInput(input);
    const target = clone(input.target);
    if (target.kind === 'conversation' && !target.conversationId) {
      const conv = this.newConversation(this.nextId('c'), 'rule', target.title?.trim() || input.name.trim());
      target.conversationId = conv.id;
    }
    const rule: Rule = {
      id: this.nextId('r'),
      name: input.name.trim(),
      enabled: input.enabled ?? true,
      conditions: clone(input.conditions),
      target,
      actions: clone(input.actions ?? {}),
      position: Math.max(-1, ...this.rules.map((r) => r.position)) + 1,
      matchCount: 0,
      createdAt: iso(this.clock()),
    };
    this.rules.push(rule);
    const touched = input.applyToExisting ? this.applyRuleToAll(rule).touched : [];
    if (target.kind === 'conversation' && target.conversationId) touched.push(target.conversationId);
    this.changed(touched);
    return this.respond(clone(rule));
  }

  async updateRule(id: Id, input: Partial<RuleInput>): Promise<Rule> {
    const rule = this.rule(id);
    const next = {
      conditions: input.conditions ?? rule.conditions,
      target: input.target ?? rule.target,
    };
    this.assertRuleInput(next);
    if (input.name !== undefined) {
      if (!input.name.trim()) throw new ApiError('invalid', 'Donnez un nom à la règle.', 400);
      rule.name = input.name.trim();
    }
    if (input.enabled !== undefined) rule.enabled = input.enabled;
    if (input.conditions !== undefined) rule.conditions = clone(input.conditions);
    if (input.actions !== undefined) rule.actions = clone(input.actions);
    let touched: Id[] = [];
    if (input.target !== undefined) {
      const target = clone(input.target);
      if (target.kind === 'conversation' && !target.conversationId) {
        target.conversationId = this.newConversation(this.nextId('c'), 'rule', target.title?.trim() || rule.name).id;
      }
      const changedTarget = JSON.stringify(target) !== JSON.stringify(rule.target);
      if (changedTarget) {
        // La cible change : ce que la règle seule avait posé est retiré.
        touched = [...this.conversations.keys()];
        this.removeRuleLinks(rule.id);
      }
      rule.target = target;
    }
    if (input.applyToExisting) touched.push(...this.applyRuleToAll(rule).touched);
    this.changed(touched);
    return this.respond(clone(rule));
  }

  async deleteRule(id: Id): Promise<void> {
    const rule = this.rule(id);
    // Supprimer une règle retire ce qu'elle seule avait posé, jamais un ajout manuel.
    this.removeRuleLinks(rule.id);
    this.rules = this.rules.filter((r) => r.id !== id);
    if (rule.target.kind === 'conversation' && rule.target.conversationId) {
      this.dropEmptyConversations([rule.target.conversationId]);
    }
    this.changed([...this.conversations.keys()]);
    return this.respond(undefined);
  }

  async previewRule(input: Pick<RuleInput, 'conditions'>): Promise<RulePreview> {
    const { visible } = this.visibleMessages([...this.messages.values()]);
    const matches = visible
      .filter((m) => matchRule(input.conditions, this.facts(m)))
      .sort((a, b) => b.date - a.date);
    return this.respond({
      matchCount: matches.length,
      sample: matches.slice(0, 5).map((m) => this.toSummary(m)),
    });
  }

  async applyRule(id: Id): Promise<{ matched: number }> {
    const rule = this.rule(id);
    const { matched, touched } = this.applyRuleToAll(rule);
    this.changed(touched);
    return this.respond({ matched });
  }

  async suggestRule(messageId: Id): Promise<RuleInput> {
    const m = this.message(messageId);
    const suggestion = suggestRuleFromMessage(this.facts(m), [...this.selfAddresses()]);
    const agg = this.compute().aggregates.get(m.conversationId);
    const firstLabel = agg?.summary.labelIds[0];
    return this.respond({
      name: suggestion.name,
      enabled: true,
      conditions: suggestion.conditions,
      // Cible proposée : le libellé principal de la conversation, sinon la conversation elle-même.
      target: firstLabel
        ? { kind: 'label', labelId: firstLabel, scope: 'conversation' }
        : { kind: 'conversation', conversationId: m.conversationId },
      actions: {},
      applyToExisting: true,
    });
  }

  // ───────────────────────────── Réglages ─────────────────────────────

  async getSettings(): Promise<Settings> {
    return this.respond(clone(this.settings));
  }

  async updateSettings(patch: DeepPartial<Settings>): Promise<Settings> {
    this.settings = mergeSettings(this.settings, patch);
    // La chaleur et les couleurs dépendent des réglages : tout est recalculé.
    if (patch.heat) this.changed([...this.conversations.keys()]);
    return this.respond(clone(this.settings));
  }

  // ───────────────────────────── Notifications push ─────────────────────────────

  async getPushPublicKey(): Promise<{ publicKey: string | null }> {
    return this.respond({ publicKey: null });
  }

  async subscribePush(_subscription: PushSubscriptionInput): Promise<void> {
    return this.respond(undefined);
  }

  async unsubscribePush(_endpoint: string): Promise<void> {
    return this.respond(undefined);
  }

  async testPush(priority: Priority): Promise<void> {
    this.emit({
      type: 'notification',
      notification: {
        id: this.nextId('n'),
        conversationId: '',
        messageId: '',
        title: 'Notification de test',
        body: 'Voici à quoi ressemble une notification de cette priorité.',
        priority,
        sound: this.settings.notifications.byPriority[priority].sound,
        createdAt: iso(this.clock()),
      },
    });
    return this.respond(undefined);
  }

  // ───────────────────────────── Interopérabilité ─────────────────────────────

  async listTokens(): Promise<ApiToken[]> {
    return this.respond(clone(this.tokens));
  }

  async createToken(input: { name: string; scopes: Array<'read' | 'write'> }): Promise<ApiToken> {
    if (!input.name.trim()) throw new ApiError('invalid', 'Donnez un nom au jeton.', 400);
    const token: ApiToken = { id: this.nextId('tok'), name: input.name.trim(), scopes: [...input.scopes], createdAt: iso(this.clock()) };
    this.tokens.push(token);
    return this.respond({ ...clone(token), token: `crr_demo_${token.id}_${Math.random().toString(36).slice(2, 12)}` });
  }

  async deleteToken(id: Id): Promise<void> {
    this.tokens = this.tokens.filter((t) => t.id !== id);
    return this.respond(undefined);
  }

  async listWebhooks(): Promise<Webhook[]> {
    return this.respond(clone(this.webhooks));
  }

  async createWebhook(input: WebhookInput): Promise<Webhook> {
    if (!/^https?:\/\//.test(input.url)) throw new ApiError('invalid', "L'adresse du webhook doit commencer par http:// ou https://.", 400);
    const webhook: Webhook = {
      id: this.nextId('wh'),
      name: input.name.trim() || 'Webhook',
      url: input.url,
      events: [...input.events],
      enabled: input.enabled ?? true,
      labelIds: [...(input.labelIds ?? [])],
      minPriority: input.minPriority,
      hasSecret: !!input.secret,
      createdAt: iso(this.clock()),
    };
    this.webhooks.push(webhook);
    return this.respond(clone(webhook));
  }

  async updateWebhook(id: Id, patch: Partial<WebhookInput>): Promise<Webhook> {
    const webhook = this.webhooks.find((w) => w.id === id);
    if (!webhook) throw new ApiError('not_found', 'Webhook introuvable.', 404);
    const { secret, ...rest } = patch;
    Object.assign(webhook, clone(rest));
    if (secret !== undefined) webhook.hasSecret = secret !== '';
    return this.respond(clone(webhook));
  }

  async deleteWebhook(id: Id): Promise<void> {
    this.webhooks = this.webhooks.filter((w) => w.id !== id);
    return this.respond(undefined);
  }

  async testWebhook(id: Id): Promise<{ ok: boolean; status?: number; error?: string }> {
    const webhook = this.webhooks.find((w) => w.id === id);
    if (!webhook) throw new ApiError('not_found', 'Webhook introuvable.', 404);
    webhook.lastStatus = { at: iso(this.clock()), ok: true, status: 200 };
    return this.respond({ ok: true, status: 200 });
  }

  async listExternalActions(): Promise<ExternalAction[]> {
    return this.respond(clone(this.externalActions));
  }

  async createExternalAction(input: ExternalActionInput): Promise<ExternalAction> {
    const action: ExternalAction = { ...clone(input), id: this.nextId('xa') };
    this.externalActions.push(action);
    return this.respond(clone(action));
  }

  async updateExternalAction(id: Id, patch: Partial<ExternalActionInput>): Promise<ExternalAction> {
    const action = this.externalActions.find((a) => a.id === id);
    if (!action) throw new ApiError('not_found', 'Action introuvable.', 404);
    Object.assign(action, clone(patch));
    return this.respond(clone(action));
  }

  async deleteExternalAction(id: Id): Promise<void> {
    this.externalActions = this.externalActions.filter((a) => a.id !== id);
    return this.respond(undefined);
  }

  async runExternalAction(conversationId: Id, actionId: Id): Promise<ExternalActionResult> {
    const conv = this.conversation(conversationId);
    const action = this.externalActions.find((a) => a.id === actionId);
    if (!action) throw new ApiError('not_found', 'Action introuvable.', 404);
    if (!action.enabled) return this.respond({ ok: false, error: 'Cette action est désactivée.' });
    const summary = this.summaryOf(conversationId);
    const externalId = `${action.app.slice(0, 3).toUpperCase()}-${100 + conv.links.length + this.seq}`;
    const link: ExternalLink = {
      id: this.nextId('lk'),
      conversationId,
      app: action.app,
      kind: /tâche|tache/i.test(action.name) ? 'tache' : 'projet',
      externalId,
      title: summary.title,
      url: `https://projets.exemple.fr/o/${externalId}`,
      createdAt: iso(this.clock()),
    };
    conv.links.push(link);
    this.changed([conversationId], { labels: false });
    return this.respond({ ok: true, status: 201, link: clone(link) });
  }

  async addLink(conversationId: Id, input: ExternalLinkInput): Promise<ExternalLink> {
    const conv = this.conversation(conversationId);
    const link: ExternalLink = { ...clone(input), id: this.nextId('lk'), conversationId, createdAt: iso(this.clock()) };
    conv.links.push(link);
    this.changed([conversationId], { labels: false });
    return this.respond(clone(link));
  }

  async removeLink(conversationId: Id, linkId: Id): Promise<void> {
    const conv = this.conversation(conversationId);
    conv.links = conv.links.filter((l) => l.id !== linkId);
    this.changed([conversationId], { labels: false });
    return this.respond(undefined);
  }

  // ───────────────────────────── Temps réel ─────────────────────────────

  subscribe(handler: (event: ServerEvent) => void): () => void {
    this.handlers.add(handler);
    this.scheduleIncoming(this.incomingDelays[0]);
    return () => {
      this.handlers.delete(handler);
      if (this.handlers.size === 0) this.stopTimers();
    };
  }
}
