/**
 * Regroupement à la main : fusion, scission, déplacement ; consultations.
 *
 * Tout message regroupé à la main est verrouillé. Une conversation façonnée à la main (`identity = 'manual'`)
 * garde ses messages, et les réponses qui y arrivent la rejoignent même si une règle voudrait les verser ailleurs.
 */
import { bumpViewScore, DAY_MS, type ConversationSummary, type Id, type Priority } from '@courrier/shared';
import type { AppContext } from '../context';
import { prep } from '../db/index';
import { invalid, notFound } from '../errors';
import { asObject, type Dict } from '../http/validate';
import { toIso } from '../util';
import { targetedByRule } from './aggregates';
import { carryRuleLabels } from './origins';
import { createConversation, mergeInto } from './threads';
import type { Touched } from './types';

function idList(o: Dict, key: string): Id[] {
  const v = o[key];
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string') || v.length > 5000) throw invalid(`Champ « ${key} » invalide.`);
  return [...new Set(v as Id[])];
}

export class GroupingService {
  constructor(private readonly ctx: AppContext) {}

  /** Ces messages et leurs autres copies (même Message-ID) dans la même conversation. */
  copiesOf(ids: Id[]): Id[] {
    return (
      prep(
        this.ctx.db,
        `SELECT value AS id FROM json_each(@ids)
         UNION SELECT o.id FROM messages m JOIN messages o ON o.message_id = m.message_id AND o.conversation_id = m.conversation_id
         WHERE m.id IN (SELECT value FROM json_each(@ids))`,
      ).all({ ids: JSON.stringify(ids) }) as Array<{ id: Id }>
    ).map((r) => r.id);
  }

  /**
   * Change des messages de conversation, dans la transaction en cours. Une conversation vidée se fond dans la cible
   * (libellés, liens, priorité…), sauf si une règle y verse du courrier.
   */
  move(ids: Id[], target: Id, touched: Touched, watch: (ids: Iterable<Id>) => void): void {
    const { db } = this.ctx;
    const list = JSON.stringify(ids);
    const sources = (
      prep(db, 'SELECT DISTINCT conversation_id AS id FROM messages WHERE conversation_id IS NOT NULL AND conversation_id <> ? AND id IN (SELECT value FROM json_each(?))').all(target, list) as Array<{ id: Id }>
    ).map((r) => r.id);
    watch([target, ...sources]);
    prep(db, 'UPDATE messages SET conversation_id = ? WHERE id IN (SELECT value FROM json_each(?))').run(target, list);
    prep(db, 'UPDATE drafts SET conversation_id = ? WHERE related_message_id IN (SELECT value FROM json_each(?))').run(target, list);
    carryRuleLabels(db, ids, sources, target, this.ctx.now());
    for (const source of sources) {
      const left = prep(db, 'SELECT 1 FROM messages WHERE conversation_id = ? LIMIT 1').get(source);
      if (left || targetedByRule(db, source)) touched.updated.add(source);
      else mergeInto(db, target, [source], touched);
    }
    touched.updated.add(target);
  }

  private lock(ids: Id[]): void {
    prep(this.ctx.db, 'UPDATE messages SET conversation_locked = 1 WHERE id IN (SELECT value FROM json_each(?))').run(JSON.stringify(ids));
  }

  private markManual(id: Id): void {
    prep(this.ctx.db, 'UPDATE conversations SET identity = ? WHERE id = ?').run(targetedByRule(this.ctx.db, id) ? 'rule' : 'manual', id);
  }

  private summary(id: Id): ConversationSummary {
    const s = this.ctx.conversations.summary(id);
    if (!s) throw notFound('Conversation');
    return s;
  }

  /** Fusionne vers la conversation la plus ancienne ; la plus haute des priorités choisies l'emporte. */
  merge(body: unknown): ConversationSummary {
    const { db, conversations, journal, rules } = this.ctx;
    const ids = idList(asObject(body), 'ids');
    if (ids.length < 2) throw invalid('Sélectionnez au moins deux conversations à fusionner.');
    if (ids.length > 200) throw invalid('Trop de conversations à fusionner en une fois (200 au plus).');
    const rows = ids.map((id) => conversations.row(id));
    const firstAt = (id: Id): string => (prep(db, 'SELECT MIN(date) AS d FROM messages WHERE conversation_id = ?').get(id) as { d: string | null }).d ?? '9999';
    const [target, ...sources] = rows.map((r) => ({ id: r.id, at: firstAt(r.id), created: r.created_at })).sort((a, b) => a.at.localeCompare(b.at) || a.created.localeCompare(b.created) || a.id.localeCompare(b.id)).map((r) => r.id);
    if (!target) throw invalid('Fusion impossible.');
    const top = rows.filter((r) => r.priority !== null).sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))[0];
    journal.mutate(ids, (touched) => {
      const origin = top ? prep(db, 'SELECT source, rule_id FROM priority_origins WHERE conversation_id = ?').get(top.id) as { source: string; rule_id: Id | null } | undefined : undefined;
      mergeInto(db, target, sources, touched);
      if (top) {
        prep(db, 'UPDATE conversations SET priority = ? WHERE id = ?').run(top.priority as Priority, target);
        prep(
          db,
          `INSERT INTO priority_origins (conversation_id, source, rule_id) VALUES (?, ?, ?)
           ON CONFLICT(conversation_id) DO UPDATE SET source = excluded.source, rule_id = excluded.rule_id`,
        ).run(target, origin?.source ?? 'manual', origin?.rule_id ?? null);
      }
      // Les règles qui alimentaient une conversation absorbée alimentent désormais le résultat.
      rules.retarget(sources, target);
      this.lock((prep(db, 'SELECT id FROM messages WHERE conversation_id = ?').all(target) as Array<{ id: Id }>).map((r) => r.id));
      this.markManual(target);
    });
    return this.summary(target);
  }

  /** Sort des messages dans une nouvelle conversation, qui reçoit les libellés posés à la main et les refus de l'ancienne. */
  split(id: Id, body: unknown): ConversationSummary {
    const { db, conversations, journal } = this.ctx;
    conversations.row(id);
    const wanted = new Set(idList(asObject(body), 'messageIds'));
    const rows = conversations.messageRows(id);
    const picked = rows.filter((r) => wanted.has(r.id));
    if (picked.length === 0) throw invalid('Choisissez au moins un message à sortir de la conversation.');
    if (picked.length < wanted.size) throw invalid("Certains messages n'appartiennent pas à cette conversation.");
    const moving = new Set(this.copiesOf(picked.map((r) => r.id)));
    if (rows.every((r) => moving.has(r.id) || r.folder_role === 'drafts')) throw invalid('Impossible de sortir tous les messages : la conversation resterait vide.');
    const first = picked[0];
    if (!first) throw invalid('Scission impossible.');
    const created = journal.mutate([id], (touched, watch) => {
      const next = createConversation(db, first.subject, first.norm_subject, 'manual');
      prep(db, "INSERT INTO conversation_labels SELECT ?, label_id, source, rule_id, created_at FROM conversation_labels WHERE conversation_id = ? AND source = 'manual'").run(next, id);
      prep(db, 'INSERT INTO conversation_label_exclusions SELECT ?, label_id, created_at FROM conversation_label_exclusions WHERE conversation_id = ?').run(next, id);
      this.move([...moving], next, touched, (ids) => watch([...ids].filter((x) => x !== next)));
      this.lock([...moving]);
      this.markManual(id);
      return next;
    });
    return this.summary(created);
  }

  /** Rattache un message (et ses copies) à une autre conversation. */
  moveMessage(messageId: Id, body: unknown): ConversationSummary {
    const { conversations, journal, messages } = this.ctx;
    const target = asObject(body).conversationId;
    if (typeof target !== 'string' || !target) throw invalid('Champ « conversationId » obligatoire.');
    const row = messages.listRow(messageId);
    if (!row || row.folder_role === 'drafts') throw notFound('Message');
    conversations.row(target);
    journal.mutate([target], (touched, watch) => {
      const ids = this.copiesOf([messageId]);
      const sources = new Set(row.conversation_id && row.conversation_id !== target ? [row.conversation_id] : []);
      this.move(ids, target, touched, watch);
      this.lock(ids);
      if (sources.size) this.markManual(target);
    });
    return this.summary(target);
  }

  /** Consultation : fait monter la chaleur, et tient le journal. */
  recordView(id: Id): void {
    const row = this.ctx.conversations.row(id);
    const { db, settings, pipeline } = this.ctx;
    const now = this.ctx.now();
    const at = toIso(now);
    const next = bumpViewScore({ score: row.view_score, at: row.view_score_at ? Date.parse(row.view_score_at) : null }, now, settings.get().heat.viewsHalfLifeDays * DAY_MS);
    db.transaction(() => {
      prep(db, 'UPDATE conversations SET view_score = ?, view_score_at = ?, view_count = view_count + 1, last_viewed_at = ? WHERE id = ?').run(next.score, at, at, id);
      prep(db, "INSERT INTO view_events (target_kind, target_id, at) VALUES ('conversation', ?, ?)").run(id, at);
    })();
    // Pas d'événement interne : une simple lecture ne concerne pas les webhooks.
    pipeline.announce({ updated: new Set([id]), removed: new Set() });
  }
}
