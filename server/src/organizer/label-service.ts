/** Libellés : réglages, ordre, compteurs, chaleur, consultations, pose et retrait à la main. */
import {
  bumpViewScore,
  computeHeat,
  computeLabelHeat,
  DAY_MS,
  effectivePriority,
  PALETTE,
  resolveLabelColor,
  type ConversationSummary,
  type HeatSettings,
  type Id,
  type Label,
  type NotifyOverride,
  type Overview,
  type Priority,
} from '@courrier/shared';
import type { AppContext } from '../context';
import { prep } from '../db/index';
import { conflict, invalid, notFound } from '../errors';
import { asObject, optBool, optColor, optEnum, optInt, optString, type Dict } from '../http/validate';
import { newId, parseJson, toIso } from '../util';
import { loadConversationLabels, type LabelInfo } from './labels';
import { dropConversationLabel, dropMessageLabel, putManualLabel } from './origins';

export interface LabelRow {
  id: Id;
  name: string;
  description: string | null;
  color_mode: 'manual' | 'auto';
  color: string;
  priority: Priority;
  pinned: number;
  position: number;
  notify_json: string | null;
  view_score: number;
  view_score_at: string | null;
  created_at: string;
}

interface LabelStats {
  conversations: number;
  unread: number;
  heat: number;
  lastActivityAt: string | null;
}

const EMPTY: LabelStats = { conversations: 0, unread: 0, heat: 0, lastActivityAt: null };
/** La chaleur dépend de l'heure : durée de validité du calcul quand rien ne change en base. */
const STATS_TTL_MS = 5000;

export class LabelService {
  private cache: { changes: number; slot: number; heat: HeatSettings; stats: Map<Id, LabelStats> } | null = null;
  private readonly toRefresh = new Set<Id>();
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(private readonly ctx: AppContext) {
    ctx.conversations.labelInfos = () => this.infos();
    ctx.overview.byLabel = () => this.overview();
  }

  rows(): LabelRow[] {
    return prep(this.ctx.db, 'SELECT * FROM labels ORDER BY position, created_at').all() as LabelRow[];
  }

  row(id: Id): LabelRow {
    const row = prep(this.ctx.db, 'SELECT * FROM labels WHERE id = ?').get(id) as LabelRow | undefined;
    if (!row) throw notFound('Libellé');
    return row;
  }

  // ───────────── Chaleur et compteurs ─────────────

  /** Compteurs et chaleur de tous les libellés en une passe ; gardés tant que la base ne change pas. */
  private stats(): Map<Id, LabelStats> {
    const { db } = this.ctx;
    const now = this.ctx.now();
    const heatSettings = this.ctx.settings.get().heat;
    const { n: changes } = prep(db, 'SELECT total_changes() AS n').get() as { n: number };
    const slot = Math.floor(now / STATS_TTL_MS);
    const c = this.cache;
    if (c && c.changes === changes && c.slot === slot && c.heat === heatSettings) return c.stats;

    const labels = this.rows();
    const priorities = new Map(labels.map((l) => [l.id, l.priority]));
    const members = prep(
      db,
      `WITH pairs(c, l) AS (
         SELECT conversation_id, label_id FROM conversation_labels
         UNION SELECT m.conversation_id, ml.label_id FROM message_labels ml JOIN messages m ON m.id = ml.message_id JOIN folders f ON f.id = m.folder_id
           WHERE f.role NOT IN ('trash', 'spam') AND m.conversation_id IS NOT NULL)
       SELECT c.priority, c.unread_count, c.last_message_at, c.last_incoming_at, c.view_score, c.view_score_at, json_group_array(p.l) AS labels
       FROM pairs p JOIN conversations c ON c.id = p.c WHERE c.live = 1 AND c.message_count > 0 GROUP BY c.id`,
    ).all() as Array<{
      priority: Priority | null; unread_count: number; last_message_at: string | null; last_incoming_at: string | null;
      view_score: number; view_score_at: string | null; labels: string;
    }>;
    const heats = new Map<Id, number[]>();
    const stats = new Map<Id, LabelStats>(labels.map((l) => [l.id, { ...EMPTY }]));
    for (const m of members) {
      const own = JSON.parse(m.labels) as Id[];
      const heat = computeHeat(
        {
          lastIncomingAt: m.last_incoming_at ? Date.parse(m.last_incoming_at) : null,
          lastMessageAt: m.last_message_at ? Date.parse(m.last_message_at) : null,
          unreadCount: m.unread_count,
          viewScore: m.view_score,
          viewScoreAt: m.view_score_at ? Date.parse(m.view_score_at) : null,
          priority: effectivePriority(m.priority, own.map((l) => priorities.get(l) ?? 2)),
        },
        heatSettings,
        now,
      );
      for (const l of own) {
        const s = stats.get(l);
        if (!s) continue;
        s.conversations++;
        s.unread += m.unread_count;
        if (m.last_message_at && (!s.lastActivityAt || m.last_message_at > s.lastActivityAt)) s.lastActivityAt = m.last_message_at;
        const list = heats.get(l);
        if (list) list.push(heat);
        else heats.set(l, [heat]);
      }
    }
    for (const l of labels) {
      const s = stats.get(l.id);
      if (s) s.heat = computeLabelHeat(heats.get(l.id) ?? [], { score: l.view_score, at: l.view_score_at ? Date.parse(l.view_score_at) : null }, heatSettings, now);
    }
    this.cache = { changes, slot, heat: heatSettings, stats };
    return stats;
  }

  /** Couleur et priorité, pour les conversations. La chaleur n'est calculée que si un libellé en dépend. */
  private infos(): Map<Id, LabelInfo> {
    const rows = this.rows();
    const heatSettings = this.ctx.settings.get().heat;
    const stats = rows.some((r) => r.color_mode === 'auto') ? this.stats() : null;
    return new Map(
      rows.map((r) => [
        r.id,
        {
          id: r.id,
          priority: r.priority,
          position: r.position,
          effectiveColor: resolveLabelColor({ colorMode: r.color_mode, color: r.color, heat: stats?.get(r.id)?.heat ?? 0, heatSettings }),
        },
      ]),
    );
  }

  private overview(): Overview['byLabel'] {
    const out: Overview['byLabel'] = {};
    for (const [id, s] of this.stats()) out[id] = { unread: s.unread, heat: s.heat };
    return out;
  }

  private toLabels(rows: LabelRow[]): Label[] {
    if (rows.length === 0) return [];
    const stats = this.stats();
    const heatSettings = this.ctx.settings.get().heat;
    const rules = new Map(
      (prep(this.ctx.db, "SELECT json_extract(target_json, '$.labelId') AS id, COUNT(*) AS n FROM rules GROUP BY 1").all() as Array<{ id: Id | null; n: number }>).map((r) => [r.id, r.n]),
    );
    return rows.map((r) => {
      const s = stats.get(r.id) ?? EMPTY;
      return {
        id: r.id,
        name: r.name,
        ...(r.description ? { description: r.description } : {}),
        colorMode: r.color_mode,
        color: r.color,
        effectiveColor: resolveLabelColor({ colorMode: r.color_mode, color: r.color, heat: s.heat, heatSettings }),
        priority: r.priority,
        pinned: !!r.pinned,
        position: r.position,
        notify: parseJson<NotifyOverride | null>(r.notify_json, null),
        conversationCount: s.conversations,
        unreadCount: s.unread,
        heat: s.heat,
        ...(s.lastActivityAt ? { lastActivityAt: s.lastActivityAt } : {}),
        ruleCount: rules.get(r.id) ?? 0,
        createdAt: r.created_at,
      };
    });
  }

  list(): Label[] {
    return this.toLabels(this.rows());
  }

  get(id: Id): Label {
    const [label] = this.toLabels([this.row(id)]);
    if (!label) throw notFound('Libellé');
    return label;
  }

  // ───────────── Édition ─────────────

  private checkName(o: Dict, except?: Id): string {
    const name = (optString(o, 'name', 'nom', 80) ?? '').replace(/\s+/g, ' ').trim();
    if (!name) throw invalid('Donnez un nom au libellé.');
    const key = name.toLocaleLowerCase('fr');
    if (this.rows().some((l) => l.id !== except && l.name.toLocaleLowerCase('fr') === key)) throw conflict(`Le libellé « ${name} » existe déjà.`);
    return name;
  }

  create(body: unknown): Label {
    const o = asObject(body);
    const name = this.checkName(o);
    const id = newId();
    const { n } = prep(this.ctx.db, 'SELECT COALESCE(MAX(position), -1) + 1 AS n FROM labels').get() as { n: number };
    const color = optColor(o, 'color') ?? PALETTE[n % PALETTE.length] ?? '#2563eb';
    prep(
      this.ctx.db,
      'INSERT INTO labels (id, name, description, color_mode, color, priority, pinned, position, notify_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      id,
      name,
      optString(o, 'description', 'description', 1000)?.trim() || null,
      optEnum(o, 'colorMode', ['manual', 'auto'] as const, 'mode de couleur') ?? 'manual',
      color,
      optInt(o, 'priority', 0, 4, 'priorité') ?? 2,
      +(optBool(o, 'pinned', 'épinglé') ?? false),
      n,
      notifyJson(o.notify),
      toIso(this.ctx.now()),
    );
    return this.announce(id);
  }

  update(id: Id, body: unknown): Label {
    const row = this.row(id);
    const o = asObject(body);
    prep(this.ctx.db, 'UPDATE labels SET name = ?, description = ?, color_mode = ?, color = ?, priority = ?, pinned = ?, notify_json = ? WHERE id = ?').run(
      o.name === undefined ? row.name : this.checkName(o, id),
      'description' in o ? optString(o, 'description', 'description', 1000)?.trim() || null : row.description,
      optEnum(o, 'colorMode', ['manual', 'auto'] as const, 'mode de couleur') ?? row.color_mode,
      optColor(o, 'color') ?? row.color,
      optInt(o, 'priority', 0, 4, 'priorité') ?? row.priority,
      +(optBool(o, 'pinned', 'épinglé') ?? !!row.pinned),
      'notify' in o ? notifyJson(o.notify) : row.notify_json,
      id,
    );
    const label = this.announce(id);
    // Couleur, priorité et ordre des conversations concernées en dépendent.
    this.rediffuse(this.conversationsOf(id));
    return label;
  }

  private announce(id: Id): Label {
    const label = this.get(id);
    this.ctx.bus.publish({ type: 'label.updated', label });
    this.ctx.bus.emitInternal({ type: 'label.updated', id });
    this.ctx.overview.schedule();
    return label;
  }

  /** Renvoie l'état affiché de ces conversations, sans qu'elles aient été modifiées elles-mêmes. */
  private rediffuse(ids: Id[]): void {
    this.ctx.pipeline.announce({ updated: new Set(ids), removed: new Set() });
  }

  conversationsOf(labelId: Id): Id[] {
    return (
      prep(
        this.ctx.db,
        `SELECT conversation_id AS id FROM conversation_labels WHERE label_id = @l
         UNION SELECT m.conversation_id FROM message_labels ml JOIN messages m ON m.id = ml.message_id WHERE ml.label_id = @l AND m.conversation_id IS NOT NULL`,
      ).all({ l: labelId }) as Array<{ id: Id }>
    ).map((r) => r.id);
  }

  /** Les règles qui alimentaient ce libellé n'ont plus de cible : elles disparaissent avec lui. */
  remove(id: Id): void {
    this.row(id);
    const { db, journal, rules, bus } = this.ctx;
    const members = this.conversationsOf(id);
    const feeding = rules.targeting(id);
    journal.mutate(members, (touched, watch) => {
      for (const ruleId of feeding) rules.detach(ruleId, touched, watch);
      prep(db, 'DELETE FROM labels WHERE id = ?').run(id);
      for (const c of members) touched.updated.add(c);
    });
    rules.invalidate();
    bus.publish({ type: 'label.removed', id });
    this.ctx.overview.schedule();
  }

  reorder(body: unknown): void {
    const ids = asObject(body).ids;
    if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string')) throw invalid('Champ « ids » invalide.');
    const current = this.rows();
    const known = new Map(current.map((l) => [l.id, l]));
    const wanted = [...new Set(ids as Id[])].filter((id) => known.has(id));
    const order = [...wanted, ...current.map((l) => l.id).filter((id) => !wanted.includes(id))];
    const moved = order.filter((id, i) => known.get(id)?.position !== i);
    const set = prep(this.ctx.db, 'UPDATE labels SET position = ? WHERE id = ?');
    this.ctx.db.transaction(() => order.forEach((id, i) => set.run(i, id)))();
    this.scheduleRefresh(moved);
  }

  recordView(id: Id): void {
    const row = this.row(id);
    const now = this.ctx.now();
    const next = bumpViewScore(
      { score: row.view_score, at: row.view_score_at ? Date.parse(row.view_score_at) : null },
      now,
      this.ctx.settings.get().heat.viewsHalfLifeDays * DAY_MS,
    );
    const at = toIso(now);
    prep(this.ctx.db, 'UPDATE labels SET view_score = ?, view_score_at = ?, view_count = view_count + 1, last_viewed_at = ? WHERE id = ?').run(next.score, at, at, id);
    prep(this.ctx.db, "INSERT INTO view_events (target_kind, target_id, at) VALUES ('label', ?, ?)").run(id, at);
    this.scheduleRefresh([id]);
    this.ctx.overview.schedule();
  }

  // ───────────── Pose et retrait à la main ─────────────

  addToConversation(id: Id, labelId: Id): ConversationSummary {
    return this.onConversation(id, labelId, () => putManualLabel(this.ctx.db, 'conversation', id, labelId, this.ctx.now()));
  }

  removeFromConversation(id: Id, labelId: Id): ConversationSummary {
    return this.onConversation(id, labelId, () => dropConversationLabel(this.ctx.db, id, labelId, this.ctx.now()));
  }

  private onConversation(id: Id, labelId: Id, change: () => void): ConversationSummary {
    this.ctx.conversations.row(id);
    this.row(labelId);
    this.ctx.journal.mutate([id], (touched) => {
      change();
      touched.updated.add(id);
    });
    const summary = this.ctx.conversations.summary(id);
    if (!summary) throw notFound('Conversation');
    return summary;
  }

  addToMessage(id: Id, labelId: Id): void {
    this.onMessage(id, labelId, (copy) => putManualLabel(this.ctx.db, 'message', copy, labelId, this.ctx.now()));
  }

  removeFromMessage(id: Id, labelId: Id): void {
    this.onMessage(id, labelId, (copy) => dropMessageLabel(this.ctx.db, copy, labelId, this.ctx.now()));
  }

  /** Toutes les copies du message dans sa conversation suivent : celle qu'on affiche peut changer. */
  private onMessage(id: Id, labelId: Id, change: (copyId: Id) => void): void {
    this.row(labelId);
    const conversationId = this.ctx.messages.listRow(id)?.conversation_id;
    if (!conversationId) throw notFound('Message');
    this.ctx.journal.mutate([conversationId], (touched) => {
      for (const copy of this.ctx.grouping.copiesOf([id])) change(copy);
      touched.updated.add(conversationId);
    });
  }

  // ───────────── Diffusion regroupée ─────────────

  /** Rediffuse les libellés de ces conversations (non-lus, chaleur, activité). */
  refreshFor(conversationIds: Id[]): void {
    if (conversationIds.length === 0) return;
    const labels = new Set<Id>();
    for (const set of loadConversationLabels(this.ctx.db, conversationIds).values()) for (const id of set) labels.add(id);
    this.scheduleRefresh(labels);
  }

  /** Libellés dont les compteurs ou la chaleur ont pu bouger ; rediffusés ensemble peu après. */
  scheduleRefresh(ids: Iterable<Id>): void {
    for (const id of ids) this.toRefresh.add(id);
    if (this.timer || this.stopped || this.toRefresh.size === 0) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const wanted = new Set(this.toRefresh);
      this.toRefresh.clear();
      if (!this.stopped) for (const label of this.list()) if (wanted.has(label.id)) this.ctx.bus.publish({ type: 'label.updated', label });
    }, this.ctx.config.tuning.overviewThrottleMs);
    this.timer.unref();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }
}

/** Surcharge de notification : champs connus seulement ; `null` = suit la priorité. */
function notifyJson(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const o = asObject(value);
  const out: NotifyOverride = {};
  for (const key of ['enabled', 'sound', 'persistent', 'bypassQuietHours'] as const) {
    const v = optBool(o, key, `notification : ${key}`);
    if (v !== undefined) out[key] = v;
  }
  const urgency = optEnum(o, 'urgency', ['low', 'normal', 'high'] as const, 'notification : urgence');
  if (urgency) out.urgency = urgency;
  return Object.keys(out).length ? JSON.stringify(out) : null;
}
