/** Lecture et réglage des conversations : listes, détail, titre, priorité, couleur, épinglage. */
import {
  compareConversations,
  computeHeat,
  effectivePriority,
  resolveConversationColor,
  type Address,
  type ConversationDetail,
  type ConversationSummary,
  type Id,
  type Page,
  type Priority,
  type SortMode,
} from '@courrier/shared';
import type { AppContext } from '../context';
import { prep } from '../db/index';
import { MESSAGE_LIST_COLUMNS, toMessageSummary, type ConversationRow, type MessageListRow } from '../db/rows';
import { invalid, notFound } from '../errors';
import { asObject, optBool, optColor, optEnum, optInt, optString } from '../http/validate';
import { clampLimit, decodeCursor, encodeCursor, parseJson } from '../util';
import { visibleMessages } from './aggregates';
import { loadLinks } from '../interop/link-rows';
import { notePriorityChoice } from './origins';
import { searchConversations } from './search';
import { loadConversationLabels, loadLabelInfos, loadMessageLabels, type LabelInfo } from './labels';

export interface ConversationListQuery {
  view: string;
  sort?: string;
  accountId?: string;
  q?: string;
  minPriority?: string;
  cursor?: string;
  limit?: unknown;
}

const LIVE = 'c.message_count > 0 AND c.live = 1';
const VIEWS: Record<string, string> = {
  inbox: `${LIVE} AND c.in_inbox = 1`,
  all: LIVE,
  unread: `${LIVE} AND c.unread_count > 0`,
  flagged: `${LIVE} AND c.flagged = 1`,
  sent: `${LIVE} AND c.has_sent = 1`,
  archive: `${LIVE} AND c.in_inbox = 0 AND c.in_archive = 1`,
  trash: 'c.message_count > 0 AND c.in_trash = 1',
  spam: 'c.message_count > 0 AND c.in_spam = 1',
};

/** Au-delà, seules les conversations les plus récentes concourent au tri par chaleur ou priorité (ARCHITECTURE §4.6). */
const CANDIDATE_CAP = 2000;

const SORTS: readonly SortMode[] = ['heat', 'date', 'priority'];

export class ConversationService {
  /** Couleur et priorité des libellés ; `LabelService` y substitue le calcul complet, chaleur comprise. */
  labelInfos: (now: number) => Map<Id, LabelInfo> = (now) => loadLabelInfos(this.ctx.db, this.ctx.settings.get().heat, now);

  constructor(private readonly ctx: AppContext) {}

  row(id: Id): ConversationRow {
    const row = prep(this.ctx.db, 'SELECT * FROM conversations WHERE id = ?').get(id) as ConversationRow | undefined;
    if (!row) throw notFound('Conversation');
    return row;
  }

  summary(id: Id): ConversationSummary | null {
    return this.summaries([id])[0] ?? null;
  }

  /** Résumés dans l'ordre demandé ; les identifiants inconnus ou vides sont ignorés. */
  summaries(ids: Id[]): ConversationSummary[] {
    if (ids.length === 0) return [];
    const rows = prep(this.ctx.db, 'SELECT * FROM conversations WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(ids)) as ConversationRow[];
    const byId = new Map(this.withLastMessage(this.toSummaries(rows)).map((s) => [s.id, s]));
    return ids.map((id) => byId.get(id)).filter((s): s is ConversationSummary => s !== undefined);
  }

  /** Taille et dossier du dernier message. À part, car `list()` calcule jusqu'à 2 000 résumés pour n'en renvoyer qu'une page. */
  private withLastMessage(items: ConversationSummary[]): ConversationSummary[] {
    if (items.length === 0) return items;
    const rows = prep(
      this.ctx.db,
      `SELECT ${MESSAGE_LIST_COLUMNS} FROM conversations c JOIN messages m ON m.conversation_id = c.id AND m.date = c.last_message_at
       JOIN folders f ON f.id = m.folder_id WHERE c.id IN (SELECT value FROM json_each(?))`,
    ).all(JSON.stringify(items.map((s) => s.id))) as MessageListRow[];
    const byConversation = new Map<Id | null, MessageListRow[]>();
    for (const r of rows) byConversation.set(r.conversation_id, [...(byConversation.get(r.conversation_id) ?? []), r]);
    return items.map((s) => {
      const last = visibleMessages(byConversation.get(s.id) ?? []).visible.at(-1);
      if (!last) return s;
      return { ...s, ...(last.size > 0 ? { size: last.size } : {}), lastFolder: { accountId: last.account_id, role: last.folder_role, name: last.folder_name } };
    });
  }

  toSummaries(rows: ConversationRow[]): ConversationSummary[] {
    if (rows.length === 0) return [];
    const { db, settings, accounts } = this.ctx;
    const now = this.ctx.now();
    const heatSettings = settings.get().heat;
    const ids = rows.map((r) => r.id);
    const infos = this.labelInfos(now);
    const labelsOf = loadConversationLabels(db, ids);
    const withDraft = new Set(
      (prep(db, 'SELECT DISTINCT conversation_id AS id FROM drafts WHERE conversation_id IN (SELECT value FROM json_each(?))').all(JSON.stringify(ids)) as Array<{ id: Id }>).map((r) => r.id),
    );
    const colors = new Map(accounts.rows().map((a) => [a.id, a.color]));

    return rows.map((r) => {
      const labels = [...(labelsOf.get(r.id) ?? [])]
        .map((id) => infos.get(id))
        .filter((l): l is LabelInfo => l !== undefined)
        .sort((a, b) => a.position - b.position);
      const priority = effectivePriority(r.priority, labels.map((l) => l.priority));
      const heat = computeHeat(
        {
          lastIncomingAt: r.last_incoming_at ? Date.parse(r.last_incoming_at) : null,
          lastMessageAt: r.last_message_at ? Date.parse(r.last_message_at) : null,
          unreadCount: r.unread_count,
          viewScore: r.view_score,
          viewScoreAt: r.view_score_at ? Date.parse(r.view_score_at) : null,
          priority,
        },
        heatSettings,
        now,
      );
      const accountIds = parseJson<Id[]>(r.account_ids_json, []);
      return {
        id: r.id,
        title: r.custom_title ?? r.title,
        participants: parseJson<Address[]>(r.participants_json, []).slice(0, 6),
        accountIds,
        messageCount: r.message_count,
        unreadCount: r.unread_count,
        hasAttachments: !!r.has_attachments,
        hasDraft: withDraft.has(r.id),
        flagged: !!r.flagged,
        lastMessageAt: r.last_message_at ?? r.created_at,
        ...(r.last_incoming_at ? { lastIncomingAt: r.last_incoming_at } : {}),
        snippet: r.snippet,
        lastFrom: parseJson<Address>(r.last_from_json, { address: '' }),
        lastDirection: r.last_direction ?? 'in',
        labelIds: labels.map((l) => l.id),
        priority: r.priority,
        effectivePriority: priority,
        colorMode: r.color_mode,
        color: r.color,
        effectiveColor: resolveConversationColor({
          colorMode: r.color_mode,
          color: r.color,
          heat,
          labels,
          accountColor: colors.get(accountIds[0] ?? '') ?? '#64748b',
          heatSettings,
        }),
        heat,
        pinned: !!r.pinned,
        muted: !!r.muted,
        inInbox: !!r.in_inbox,
        identity: r.identity,
      };
    });
  }

  list(query: ConversationListQuery): Page<ConversationSummary> {
    const { db } = this.ctx;
    const where: string[] = [];
    const params: unknown[] = [];
    if (query.view.startsWith('label:')) {
      const labelId = query.view.slice('label:'.length);
      where.push(LIVE);
      where.push(
        `(EXISTS (SELECT 1 FROM conversation_labels cl WHERE cl.conversation_id = c.id AND cl.label_id = ?)
          OR EXISTS (SELECT 1 FROM messages m JOIN message_labels ml ON ml.message_id = m.id JOIN folders f ON f.id = m.folder_id
                     WHERE m.conversation_id = c.id AND ml.label_id = ? AND f.role NOT IN ('trash', 'spam')))`,
      );
      params.push(labelId, labelId);
    } else {
      const clause = VIEWS[query.view];
      if (!clause) throw invalid(`Vue inconnue : « ${query.view.slice(0, 40)} ».`);
      where.push(clause);
    }
    if (query.accountId) {
      where.push('EXISTS (SELECT 1 FROM json_each(c.account_ids_json) j WHERE j.value = ?)');
      params.push(query.accountId);
    }
    if (query.q?.trim()) {
      where.push('c.id IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify(searchConversations(db, query.q, query.view)));
    }
    const sort = (query.sort ?? this.ctx.settings.get().display.defaultSort) as SortMode;
    if (!SORTS.includes(sort)) throw invalid('Tri inconnu.');
    const minPriority = query.minPriority === undefined ? undefined : parseInt(query.minPriority, 10);
    if (minPriority !== undefined && !(minPriority >= 0 && minPriority <= 4)) throw invalid('Priorité minimale invalide.');
    const limit = clampLimit(query.limit);
    const clause = where.join(' AND ');

    // Tri par date sans filtre calculé : pagination directe en SQL, sans plafond.
    if (sort === 'date' && minPriority === undefined) {
      const total = (db.prepare(`SELECT COUNT(*) AS n FROM conversations c WHERE ${clause}`).get(...params) as { n: number }).n;
      const cur = decodeCursor<{ p: number; d: string; i: string }>(query.cursor);
      const after = cur ? ' AND (c.pinned < ? OR (c.pinned = ? AND (c.last_message_at < ? OR (c.last_message_at = ? AND c.id > ?))))' : '';
      const rows = db
        .prepare(`SELECT c.* FROM conversations c WHERE ${clause}${after} ORDER BY c.pinned DESC, c.last_message_at DESC, c.id LIMIT ?`)
        .all(...params, ...(cur ? [cur.p, cur.p, cur.d, cur.d, cur.i] : []), limit + 1) as ConversationRow[];
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      return {
        items: this.withLastMessage(this.toSummaries(page)),
        nextCursor: rows.length > limit && last ? encodeCursor({ p: last.pinned, d: last.last_message_at, i: last.id }) : null,
        total,
      };
    }

    const rows = db
      .prepare(`SELECT c.* FROM conversations c WHERE ${clause} ORDER BY c.pinned DESC, c.last_message_at DESC LIMIT ${CANDIDATE_CAP}`)
      .all(...params) as ConversationRow[];
    const all = this.toSummaries(rows)
      .filter((s) => minPriority === undefined || s.effectivePriority >= (minPriority as Priority))
      .sort((a, b) => compareConversations(a, b, sort));
    // La chaleur bouge entre deux pages : on repart du dernier élément vu, à défaut de sa position.
    const cur = decodeCursor<{ i: string; n: number }>(query.cursor);
    let start = 0;
    if (cur) {
      const at = all.findIndex((s) => s.id === cur.i);
      start = at >= 0 ? at + 1 : Math.max(0, cur.n);
    }
    const items = this.withLastMessage(all.slice(start, start + limit));
    const last = items[items.length - 1];
    return {
      items,
      nextCursor: start + limit < all.length && last ? encodeCursor({ i: last.id, n: start + items.length }) : null,
      total: all.length,
    };
  }

  /** Toutes les lignes de messages d'une conversation, copies et corbeille comprises. */
  messageRows(id: Id): MessageListRow[] {
    return prep(
      this.ctx.db,
      `SELECT ${MESSAGE_LIST_COLUMNS} FROM messages m JOIN folders f ON f.id = m.folder_id WHERE m.conversation_id = ? ORDER BY m.date, m.id`,
    ).all(id) as MessageListRow[];
  }

  detail(id: Id): ConversationDetail {
    this.row(id);
    const summary = this.summary(id);
    if (!summary) throw notFound('Conversation');
    const { db } = this.ctx;
    const { visible } = visibleMessages(this.messageRows(id));
    const labels = loadMessageLabels(db, visible.map((m) => m.id));
    const links = loadLinks(db, id);
    // Règles qui alimentent cette conversation, ou y ont posé un libellé encore présent.
    const rules = prep(
      db,
      `SELECT DISTINCT r.id FROM rules r LEFT JOIN rule_matches rm ON rm.rule_id = r.id LEFT JOIN messages m ON m.id = rm.message_id
       WHERE json_extract(r.target_json, '$.conversationId') = @id
          OR (m.conversation_id = @id AND json_extract(r.target_json, '$.labelId') IN (SELECT value FROM json_each(@labels)))
       ORDER BY r.position`,
    ).all({ id, labels: JSON.stringify(summary.labelIds) }) as Array<{ id: Id }>;
    return {
      ...summary,
      messages: visible.map((m) => toMessageSummary(m, labels.get(m.id) ?? [])),
      links,
      ruleIds: rules.map((r) => r.id),
    };
  }

  update(id: Id, body: unknown): ConversationSummary {
    const row = this.row(id);
    const o = asObject(body);
    const title = optString(o, 'title', 'titre', 500)?.trim();
    const priority = optInt(o, 'priority', 0, 4, 'priorité');
    const color = optColor(o, 'color');
    let colorMode = optEnum(o, 'colorMode', ['manual', 'auto', 'inherit'] as const, 'mode de couleur') ?? row.color_mode;
    const nextColor = 'color' in o ? (color ?? null) : row.color;
    // Choisir une couleur sans préciser le mode, c'est vouloir la voir ; la retirer, revenir à l'héritage.
    if (color && o.colorMode === undefined) colorMode = 'manual';
    if (colorMode === 'manual' && !nextColor) {
      if (o.colorMode !== undefined) throw invalid('Choisissez une couleur.');
      colorMode = 'inherit';
    }
    this.ctx.journal.mutate([id], (touched) => {
      prep(
        this.ctx.db,
        'UPDATE conversations SET custom_title = ?, priority = ?, color_mode = ?, color = ?, pinned = ?, muted = ? WHERE id = ?',
      ).run(
        'title' in o ? title || null : row.custom_title,
        'priority' in o ? (priority ?? null) : row.priority,
        colorMode,
        nextColor,
        +(optBool(o, 'pinned', 'épinglée') ?? !!row.pinned),
        +(optBool(o, 'muted', 'sourdine') ?? !!row.muted),
        id,
      );
      if ('priority' in o) notePriorityChoice(this.ctx.db, id, (priority ?? null) as Priority | null);
      touched.updated.add(id);
    });
    const summary = this.summary(id);
    if (!summary) throw notFound('Conversation');
    return summary;
  }
}
