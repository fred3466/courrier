/**
 * Webhooks sortants. Une file en mémoire par webhook, vidée en arrière-plan : une cible lente ne retarde qu'elle-même.
 * Les envois en attente sont perdus à l'arrêt du serveur.
 */
import { createHmac } from 'node:crypto';
import type { ConversationSummary, Id, Label, MessageSummary, Priority, Webhook, WebhookEvent, WebhookPayload } from '@courrier/shared';
import type { AppContext } from '../context';
import { prep } from '../db/index';
import { invalid, notFound } from '../errors';
import type { InternalEvent } from '../events';
import { asObject, optBool, optInt, optString, reqString, type Dict } from '../http/validate';
import { isDiscarded } from '../organizer/aggregates';
import { newId, parseJson, pauseUnless, toIso } from '../util';
import { httpUrl, postJson, type CallResult } from './http-client';

const EVENTS: readonly WebhookEvent[] = ['message.received', 'message.sent', 'conversation.updated', 'conversation.label_added', 'conversation.priority_changed', 'label.updated'];
const MAX_QUEUE = 1000;
const MAX_ATTEMPTS = 3;
const RECENT_MS = 48 * 3_600_000;

interface WebhookRow {
  id: Id;
  name: string;
  url: string;
  events_json: string;
  enabled: number;
  label_ids_json: string;
  min_priority: Priority | null;
  secret_enc: string | null;
  last_status_json: string | null;
  created_at: string;
}

interface Delivery {
  id: string;
  event: WebhookEvent;
  body: string;
  /** Une livraison en attente de même clé est remplacée par la plus récente. */
  key?: string;
}

interface Queue {
  items: Delivery[];
  running: boolean;
}

interface Facts {
  conversation?: ConversationSummary;
  message?: MessageSummary;
  label?: Label;
}

export function signature(secret: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`;
}

export class WebhookService {
  private readonly queues = new Map<Id, Queue>();
  /** Message-ID des envois déjà annoncés : la copie du dossier « Envoyés » ne les annonce pas une seconde fois. */
  private readonly announced = new Set<string>();
  private readonly abort = new AbortController();
  private cache: WebhookRow[] | null = null;

  constructor(private readonly ctx: AppContext) {
    ctx.bus.onInternal((event) => this.onEvent(event));
  }

  // ───────────── Réglages ─────────────

  private rows(): WebhookRow[] {
    this.cache ??= prep(this.ctx.db, 'SELECT * FROM webhooks ORDER BY created_at, id').all() as WebhookRow[];
    return this.cache;
  }

  private row(id: Id): WebhookRow {
    const row = this.rows().find((r) => r.id === id);
    if (!row) throw notFound('Webhook');
    return row;
  }

  private toWebhook(r: WebhookRow): Webhook {
    const lastStatus = parseJson<Webhook['lastStatus'] | null>(r.last_status_json, null);
    return {
      id: r.id, name: r.name, url: r.url, events: parseJson(r.events_json, []), enabled: !!r.enabled, labelIds: parseJson(r.label_ids_json, []),
      ...(r.min_priority !== null ? { minPriority: r.min_priority } : {}),
      hasSecret: r.secret_enc !== null,
      ...(lastStatus ? { lastStatus } : {}),
      createdAt: r.created_at,
    };
  }

  list(): Webhook[] {
    return this.rows().map((r) => this.toWebhook(r));
  }

  private parse(o: Dict, base: WebhookRow | null): Omit<WebhookRow, 'id' | 'last_status_json' | 'created_at'> {
    const list = <T extends string>(key: string, label: string, allowed?: readonly T[]): T[] => {
      const v = o[key];
      if (!Array.isArray(v) || v.length > 200 || v.some((x) => typeof x !== 'string' || (allowed && !(allowed as readonly string[]).includes(x)))) throw invalid(`Champ « ${label} » invalide.`);
      return [...new Set(v as T[])];
    };
    const events = o.events === undefined && base ? parseJson<WebhookEvent[]>(base.events_json, []) : list('events', 'événements', EVENTS);
    if (events.length === 0) throw invalid('Choisissez au moins un événement.');
    const secret = optString(o, 'secret', 'clé de signature', 500);
    return {
      name: o.name === undefined && base ? base.name : reqString(o, 'name', 'nom', 100),
      url: o.url === undefined && base ? base.url : httpUrl(o, 'url'),
      events_json: JSON.stringify(events),
      enabled: +(optBool(o, 'enabled', 'actif') ?? (base ? !!base.enabled : true)),
      label_ids_json: o.labelIds === undefined || o.labelIds === null ? (o.labelIds === undefined && base ? base.label_ids_json : '[]') : JSON.stringify(list('labelIds', 'libellés')),
      min_priority: 'minPriority' in o ? ((optInt(o, 'minPriority', 0, 4, 'priorité minimale') ?? null) as Priority | null) : (base?.min_priority ?? null),
      // Clé absente : inchangée ; vide ou null : signature retirée.
      secret_enc: 'secret' in o ? (secret ? this.ctx.secrets.encrypt(secret) : null) : (base?.secret_enc ?? null),
    };
  }

  create(body: unknown): Webhook {
    const v = this.parse(asObject(body), null);
    const id = newId();
    prep(
      this.ctx.db,
      `INSERT INTO webhooks (id, name, url, events_json, enabled, label_ids_json, min_priority, secret_enc, created_at)
       VALUES (@id, @name, @url, @events_json, @enabled, @label_ids_json, @min_priority, @secret_enc, @created_at)`,
    ).run({ ...v, id, created_at: toIso(this.ctx.now()) });
    this.cache = null;
    return this.toWebhook(this.row(id));
  }

  update(id: Id, body: unknown): Webhook {
    const v = this.parse(asObject(body), this.row(id));
    prep(
      this.ctx.db,
      `UPDATE webhooks SET name = @name, url = @url, events_json = @events_json, enabled = @enabled, label_ids_json = @label_ids_json,
         min_priority = @min_priority, secret_enc = @secret_enc WHERE id = @id`,
    ).run({ ...v, id });
    this.cache = null;
    if (!v.enabled) this.queues.delete(id);
    return this.toWebhook(this.row(id));
  }

  remove(id: Id): void {
    this.row(id);
    prep(this.ctx.db, 'DELETE FROM webhooks WHERE id = ?').run(id);
    this.queues.delete(id);
    this.cache = null;
  }

  // ───────────── Événements ─────────────

  private wants(event: WebhookEvent): boolean {
    return this.rows().some((r) => r.enabled && r.events_json.includes(`"${event}"`));
  }

  private onEvent(e: InternalEvent): void {
    if (e.type === 'message.sent') this.remember(e.internetMessageId);
    if (this.rows().length === 0) return;
    switch (e.type) {
      case 'messages.ingested':
        if (e.initialSync) return;
        for (const id of e.messageIds) this.onNewMessage(id);
        this.onConversations(e.conversationIds);
        return;
      case 'messages.changed':
        // Un aperçu qui arrive n'intéresse personne au-dehors.
        if (e.reason !== 'text') this.onConversations(e.conversationIds);
        return;
      case 'conversations.updated':
        this.onConversations(e.ids);
        return;
      case 'message.sent':
        if (e.messageId) this.onMessage('message.sent', e.messageId);
        return;
      case 'conversation.label_added': {
        if (!this.wants('conversation.label_added')) return;
        const conversation = this.ctx.conversations.summary(e.id);
        if (conversation?.labelIds.includes(e.labelId)) this.dispatch('conversation.label_added', { conversation, label: this.ctx.labels.get(e.labelId) });
        return;
      }
      case 'conversation.priority_changed': {
        if (!this.wants('conversation.priority_changed')) return;
        const conversation = this.ctx.conversations.summary(e.id);
        if (conversation) this.dispatch('conversation.priority_changed', { conversation });
        return;
      }
      case 'label.updated':
        if (this.wants('label.updated')) this.dispatch('label.updated', { label: this.ctx.labels.get(e.id) }, e.id);
        return;
      default:
    }
  }

  private remember(messageId: string): void {
    this.announced.add(messageId);
    if (this.announced.size > 500) for (const old of this.announced) {
      this.announced.delete(old);
      break;
    }
  }

  private onNewMessage(id: Id): void {
    const row = this.ctx.messages.listRow(id);
    if (!row || isDiscarded(row.folder_role)) return;
    if (row.direction === 'in') this.onMessage('message.received', id);
    // Envoyé depuis un autre logiciel, ou par un fournisseur qui range lui-même la copie.
    else if (row.folder_role === 'sent' && this.ctx.now() - Date.parse(row.date) < RECENT_MS && !(row.message_id && this.announced.has(row.message_id))) {
      if (row.message_id) this.remember(row.message_id);
      this.onMessage('message.sent', id);
    }
  }

  private onMessage(event: 'message.received' | 'message.sent', id: Id): void {
    if (!this.wants(event)) return;
    const message = this.ctx.messages.summary(id);
    const conversation = message?.conversationId ? this.ctx.conversations.summary(message.conversationId) : null;
    if (message && conversation) this.dispatch(event, { conversation, message });
  }

  private onConversations(ids: Id[]): void {
    if (ids.length === 0 || !this.wants('conversation.updated')) return;
    for (const conversation of this.ctx.conversations.summaries(ids.slice(0, MAX_QUEUE))) this.dispatch('conversation.updated', { conversation }, conversation.id);
  }

  private dispatch(event: WebhookEvent, facts: Facts, key?: string): void {
    let body: string | undefined;
    for (const hook of this.rows()) {
      if (!hook.enabled || !parseJson<string[]>(hook.events_json, []).includes(event) || !passes(hook, event, facts)) continue;
      body ??= JSON.stringify({ event, at: toIso(this.ctx.now()), ...facts } satisfies WebhookPayload);
      this.enqueue(hook.id, { id: newId(), event, body, ...(key ? { key: `${event}:${key}` } : {}) });
    }
  }

  // ───────────── Livraison ─────────────

  private enqueue(hookId: Id, d: Delivery): void {
    let q = this.queues.get(hookId);
    if (!q) this.queues.set(hookId, (q = { items: [], running: false }));
    if (d.key) q.items = q.items.filter((x) => x.key !== d.key);
    q.items.push(d);
    if (q.items.length > MAX_QUEUE) {
      q.items.shift();
      this.ctx.log.warn({ webhook: hookId }, 'file du webhook pleine : livraison la plus ancienne abandonnée');
    }
    if (!q.running) void this.drain(hookId, q);
  }

  private async drain(hookId: Id, q: Queue): Promise<void> {
    q.running = true;
    // Laisse d'abord finir le traitement du courrier en cours.
    await new Promise((resolve) => setImmediate(resolve));
    try {
      for (let d = q.items.shift(); d; d = q.items.shift()) {
        for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
          if (this.abort.signal.aborted || this.queues.get(hookId) !== q) return;
          const hook = this.rows().find((r) => r.id === hookId);
          if (!hook?.enabled) return;
          const result = await this.call(hook, d.event, d.id, d.body);
          if (result.ok) break;
          this.ctx.log.warn({ webhook: hookId, event: d.event, attempt, err: result.error }, 'webhook non remis');
          if (attempt < MAX_ATTEMPTS) await pauseUnless(this.abort.signal, this.ctx.config.tuning.webhookRetryDelaysMs[attempt - 1] ?? 60_000);
        }
      }
    } finally {
      q.running = false;
    }
  }


  private async call(hook: WebhookRow, event: WebhookPayload['event'], deliveryId: string, body: string): Promise<CallResult> {
    const headers: Record<string, string> = { 'X-Courrier-Event': event, 'X-Courrier-Delivery': deliveryId };
    let result: CallResult;
    try {
      if (hook.secret_enc) headers['X-Courrier-Signature'] = signature(this.ctx.secrets.decrypt(hook.secret_enc), body);
      result = await postJson(hook.url, body, headers, { timeoutMs: this.ctx.config.tuning.webhookTimeoutMs, signal: this.abort.signal });
    } catch {
      // Jamais d'envoi non signé quand une signature est attendue.
      result = { ok: false, error: 'Clé de signature illisible : enregistrez-la à nouveau.' };
    }
    const { ok, status, error } = result;
    if (!this.abort.signal.aborted) {
      const last = JSON.stringify({ at: toIso(this.ctx.now()), ok, ...(status !== undefined ? { status } : {}), ...(error ? { error } : {}) });
      prep(this.ctx.db, 'UPDATE webhooks SET last_status_json = ? WHERE id = ?').run(last, hook.id);
      this.cache = null;
    }
    return result;
  }

  /** Un seul essai, tout de suite, même si le webhook est désactivé. */
  async test(id: Id): Promise<{ ok: boolean; status?: number; error?: string }> {
    const body = JSON.stringify({ event: 'test', at: toIso(this.ctx.now()) } satisfies WebhookPayload);
    const { ok, status, error } = await this.call(this.row(id), 'test', newId(), body);
    return { ok, ...(status !== undefined ? { status } : {}), ...(error ? { error } : {}) };
  }

  stop(): void {
    this.abort.abort();
    this.queues.clear();
  }
}

/** Filtres : libellés (celui qui vient d'être posé, pour `label_added`) et priorité minimale. */
function passes(hook: WebhookRow, event: WebhookEvent, { conversation, label }: Facts): boolean {
  const wanted = parseJson<Id[]>(hook.label_ids_json, []);
  if (wanted.length) {
    const present = label && (event === 'conversation.label_added' || !conversation) ? [label.id] : (conversation?.labelIds ?? []);
    if (!present.some((id) => wanted.includes(id))) return false;
  }
  if (hook.min_priority === null) return true;
  return (conversation?.effectivePriority ?? label?.priority ?? 0) >= hook.min_priority;
}
