/** Notifications : décision (`resolveNotification` de shared/), événement SSE et Web Push. */
import {
  resolveNotification,
  type AppNotification,
  type Id,
  type NotifyOverride,
  type NotifyPolicy,
  type Priority,
  type PushSubscriptionInput,
} from '@courrier/shared';
import type { AppContext } from '../context';
import { getMeta, prep, setMeta } from '../db/index';
import { fromOf } from '../db/rows';
import type { InternalEvent } from '../events';
import { invalid, upstream } from '../errors';
import { asObject, optInt, reqString } from '../http/validate';
import { isDiscarded } from '../organizer/aggregates';
import { errorMessage, newId, parseJson, toIso } from '../util';
import { generateVapidKeys, type PushSender } from './push';

/** Courrier plus ancien que cela à son arrivée ici (serveur resté éteint, message déplacé) : pas de notification. */
const MAX_AGE_MS = 48 * 3_600_000;
const KEEP_MS = 90 * 86_400_000;
const PUSH_TTL_S = 24 * 3600;

type Ingested = Extract<InternalEvent, { type: 'messages.ingested' }>;

const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

export class NotificationService {
  private vapid: { publicKey: string; privateKey: string } | null = null;
  private readonly running = new Set<Promise<unknown>>();

  constructor(
    private readonly ctx: AppContext,
    private readonly send: PushSender,
  ) {}

  /** Clés VAPID, créées au premier lancement ; la clé privée est chiffrée au repos. */
  keys(): { publicKey: string; privateKey: string } {
    if (this.vapid) return this.vapid;
    const { db, secrets, log } = this.ctx;
    const publicKey = getMeta(db, 'vapid_public');
    const stored = getMeta(db, 'vapid_private');
    if (publicKey && stored) {
      try {
        return (this.vapid = { publicKey, privateKey: secrets.decrypt(stored) });
      } catch {
        log.warn('clé VAPID illisible (clé maîtresse changée) : nouvelle clé, les appareils devront se réabonner');
        prep(db, 'DELETE FROM push_subscriptions').run();
      }
    }
    const keys = generateVapidKeys();
    db.transaction(() => {
      setMeta(db, 'vapid_public', keys.publicKey);
      setMeta(db, 'vapid_private', secrets.encrypt(keys.privateKey));
    })();
    return (this.vapid = keys);
  }

  // ───────────── Abonnements ─────────────

  subscribe(body: unknown, userAgent: string | undefined): void {
    const o = asObject(body);
    const keys = asObject(o.keys);
    const endpoint = reqString(o, 'endpoint', 'endpoint', 2000);
    let url: URL;
    try {
      url = new URL(endpoint);
    } catch {
      throw invalid('Abonnement invalide.');
    }
    if (url.protocol !== 'https:') throw invalid('Abonnement invalide : adresse https attendue.');
    const pair = { p256dh: reqString(keys, 'p256dh', 'p256dh', 200), auth: reqString(keys, 'auth', 'auth', 100) };
    if (Buffer.from(pair.p256dh, 'base64url').length !== 65 || Buffer.from(pair.auth, 'base64url').length < 16) throw invalid('Abonnement invalide : clés incorrectes.');
    prep(
      this.ctx.db,
      `INSERT INTO push_subscriptions (endpoint, keys_json, user_agent, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET keys_json = excluded.keys_json, user_agent = excluded.user_agent`,
    ).run(endpoint, JSON.stringify(pair), (userAgent ?? '').slice(0, 300) || null, toIso(this.ctx.now()));
  }

  unsubscribe(body: unknown): void {
    prep(this.ctx.db, 'DELETE FROM push_subscriptions WHERE endpoint = ?').run(reqString(asObject(body), 'endpoint', 'endpoint', 2000));
  }

  // ───────────── Décision ─────────────

  /** Heure locale du serveur (variable TZ), en minutes depuis minuit. */
  private localMinutes(): number {
    const d = new Date(this.ctx.now());
    return d.getHours() * 60 + d.getMinutes();
  }

  onIngested(event: Ingested): void {
    if (event.initialSync || !this.ctx.accounts.row(event.accountId).initial_sync_done) return;
    for (const id of event.messageIds) {
      try {
        this.consider(id);
      } catch (err) {
        this.ctx.log.error({ err: errorMessage(err) }, 'notification impossible');
      }
    }
  }

  private consider(messageId: Id): void {
    const { db, messages, conversations, settings, rules, labels } = this.ctx;
    const row = messages.listRow(messageId);
    if (!row?.conversation_id || row.direction !== 'in' || row.seen || isDiscarded(row.folder_role) || row.folder_role === 'drafts') return;
    const { notifications } = settings.get();
    if (notifications.onlyInbox && row.folder_role !== 'inbox') return;
    // Une seule décision par courrier, même s'il arrive en plusieurs copies ou réapparaît.
    const claimed = prep(db, 'INSERT OR IGNORE INTO notified VALUES (?, ?)').run(row.message_id ?? row.id, toIso(this.ctx.now()));
    if (claimed.changes === 0) return;
    if (this.ctx.now() - Date.parse(row.date) > MAX_AGE_MS) return;
    const handled = rules.handled(messageId);
    if (handled?.read || (handled?.archived && notifications.onlyInbox)) return;

    const conversation = conversations.summary(row.conversation_id);
    if (!conversation) return;
    const own = new Set(conversation.labelIds);
    const decision = resolveNotification({
      priority: conversation.effectivePriority,
      labelOverrides: labels.rows().filter((l) => own.has(l.id)).map((l) => ({ priority: l.priority, notify: parseJson<NotifyOverride | null>(l.notify_json, null) })),
      muted: conversation.muted,
      settings: notifications,
      localMinutes: this.localMinutes(),
    });
    if (!decision.notify) return;
    const from = fromOf(row);
    this.emit(
      {
        id: newId(),
        conversationId: conversation.id,
        messageId,
        title: clip(from.name ?? from.address, 100),
        body: clip([row.subject || '(sans objet)', row.snippet].filter(Boolean).join('\n'), 300),
        priority: conversation.effectivePriority,
        sound: decision.policy.sound,
        createdAt: toIso(this.ctx.now()),
      },
      decision.policy,
    );
  }

  private emit(n: AppNotification, policy: NotifyPolicy): void {
    prep(this.ctx.db, 'INSERT INTO notifications (id, conversation_id, message_id, title, body, priority, sound, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      n.id, n.conversationId, n.messageId, n.title, n.body, n.priority, +n.sound, n.createdAt,
    );
    this.ctx.bus.publish({ type: 'notification', notification: n });
    const task: Promise<unknown> = this.push(n, policy, `/c/${n.conversationId}`, n.conversationId).finally(() => this.running.delete(task));
    this.running.add(task);
  }

  /** Envoie à tous les appareils abonnés ; retire les abonnements morts. Ne rejette jamais. */
  private async push(n: AppNotification, policy: NotifyPolicy, url: string, tag: string): Promise<{ sent: number; failed: number; error?: string }> {
    const { db, config, log } = this.ctx;
    const targets = prep(db, 'SELECT endpoint, keys_json FROM push_subscriptions').all() as Array<{ endpoint: string; keys_json: string }>;
    if (targets.length === 0) return { sent: 0, failed: 0 };
    const payload = JSON.stringify({ title: n.title, body: n.body, tag, url, priority: n.priority, silent: !policy.sound, requireInteraction: policy.persistent });
    const subject = config.baseUrl?.startsWith('https://') ? config.baseUrl : 'mailto:courrier@example.com';
    const vapid = { subject, ...this.keys() };
    let sent = 0;
    let failed = 0;
    let error: string | undefined;
    await Promise.all(
      targets.map(async (t) => {
        const subscription: PushSubscriptionInput = { endpoint: t.endpoint, keys: parseJson(t.keys_json, { p256dh: '', auth: '' }) };
        const topic = /^[\w-]{1,32}$/.test(tag) ? tag : undefined;
        const outcome = await this.send(subscription, payload, { urgency: policy.urgency, ttl: PUSH_TTL_S, vapid, ...(topic ? { topic } : {}) }).catch(
          (err: unknown) => ({ ok: false, gone: false, error: errorMessage(err) }),
        );
        if (outcome.ok) sent++;
        else {
          failed++;
          error = outcome.error;
          if (outcome.gone && db.open) prep(db, 'DELETE FROM push_subscriptions WHERE endpoint = ?').run(t.endpoint);
          else log.warn({ err: outcome.error }, 'notification push non remise');
        }
      }),
    );
    return { sent, failed, ...(error ? { error } : {}) };
  }

  /** Notification d'essai, selon la politique de cette priorité ; les heures de silence sont ignorées. */
  async test(body: unknown): Promise<void> {
    const priority = optInt(asObject(body), 'priority', 0, 4, 'priorité') as Priority | undefined;
    if (priority === undefined) throw invalid('Champ « priorité » obligatoire.');
    const policy = this.ctx.settings.get().notifications.byPriority[priority];
    const n: AppNotification = {
      id: newId(), conversationId: '', messageId: '', title: 'Notification de test',
      body: 'Voici à quoi ressemble une notification de cette priorité.', priority, sound: policy.sound, createdAt: toIso(this.ctx.now()),
    };
    this.ctx.bus.publish({ type: 'notification', notification: n });
    const result = await this.push(n, policy, '/', 'test');
    if (result.failed > 0 && result.sent === 0) throw upstream(`Notification non remise. ${result.error ?? ''}`.trim());
  }

  purge(): void {
    const limit = toIso(this.ctx.now() - KEEP_MS);
    prep(this.ctx.db, 'DELETE FROM notifications WHERE created_at < ?').run(limit);
    // Les Message-ID déjà vus sont gardés bien plus longtemps : ils évitent les doublons.
    prep(this.ctx.db, 'DELETE FROM notified WHERE created_at < ?').run(toIso(this.ctx.now() - 4 * KEEP_MS));
  }

  async idle(): Promise<void> {
    await Promise.allSettled([...this.running]);
  }
}
