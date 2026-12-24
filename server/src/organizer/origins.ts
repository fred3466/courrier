/**
 * Provenance des libellés et des priorités : posés à la main ou par une règle, refusés à la main.
 *
 * - Un ajout manuel l'emporte toujours ; il lève un refus.
 * - Retirer à la main un libellé posé par une règle le refuse pour cette conversation (ou ce message) :
 *   aucune règle ne le repose, ni au courrier suivant, ni en rejouant la règle.
 * - Une priorité choisie à la main n'est jamais remplacée par une règle.
 */
import type { Id, Priority } from '@courrier/shared';
import { prep, type Db } from '../db/index';
import { toIso } from '../util';

type Holder = 'conversation' | 'message';

const TABLES = {
  conversation: { labels: 'conversation_labels', exclusions: 'conversation_label_exclusions', key: 'conversation_id' },
  message: { labels: 'message_labels', exclusions: 'message_label_exclusions', key: 'message_id' },
} as const;

/** Pose manuelle. */
export function putManualLabel(db: Db, holder: Holder, id: Id, labelId: Id, now: number): void {
  const t = TABLES[holder];
  prep(
    db,
    `INSERT INTO ${t.labels} (${t.key}, label_id, source, rule_id, created_at) VALUES (?, ?, 'manual', NULL, ?)
     ON CONFLICT DO UPDATE SET source = 'manual', rule_id = NULL`,
  ).run(id, labelId, toIso(now));
  prep(db, `DELETE FROM ${t.exclusions} WHERE ${t.key} = ? AND label_id = ?`).run(id, labelId);
}

/** Pose par une règle ; sans effet si le libellé est déjà là ou s'il a été refusé à la main. */
export function putRuleLabel(db: Db, holder: Holder, id: Id, labelId: Id, ruleId: Id, now: number): void {
  const t = TABLES[holder];
  prep(
    db,
    `INSERT OR IGNORE INTO ${t.labels} (${t.key}, label_id, source, rule_id, created_at)
     SELECT @id, @labelId, 'rule', @ruleId, @at WHERE NOT EXISTS (SELECT 1 FROM ${t.exclusions} WHERE ${t.key} = @id AND label_id = @labelId)`,
  ).run({ id, labelId, ruleId, at: toIso(now) });
}

/** Une règle a-t-elle retenu un message de cette conversation pour ce libellé ? */
function fedByRule(db: Db, conversationId: Id, labelId: Id): boolean {
  return !!prep(
    db,
    `SELECT 1 FROM rule_matches rm JOIN messages m ON m.id = rm.message_id JOIN rules r ON r.id = rm.rule_id
     WHERE m.conversation_id = ? AND json_extract(r.target_json, '$.labelId') = ? LIMIT 1`,
  ).get(conversationId, labelId);
}

/** Retrait manuel d'une conversation : le libellé part d'elle et de tous ses messages, et y est refusé s'il venait d'une règle. */
export function dropConversationLabel(db: Db, conversationId: Id, labelId: Id, now: number): void {
  const byRule = fedByRule(db, conversationId, labelId);
  prep(db, 'DELETE FROM conversation_labels WHERE conversation_id = ? AND label_id = ?').run(conversationId, labelId);
  prep(db, 'DELETE FROM message_labels WHERE label_id = ? AND message_id IN (SELECT id FROM messages WHERE conversation_id = ?)').run(labelId, conversationId);
  if (byRule) prep(db, 'INSERT OR IGNORE INTO conversation_label_exclusions VALUES (?, ?, ?)').run(conversationId, labelId, toIso(now));
}

/** Retrait manuel d'un message seul : les messages suivants restent libres. */
export function dropMessageLabel(db: Db, messageId: Id, labelId: Id, now: number): void {
  const row = prep(db, 'SELECT source FROM message_labels WHERE message_id = ? AND label_id = ?').get(messageId, labelId) as { source: string } | undefined;
  if (!row) return;
  const byRule =
    row.source === 'rule' ||
    !!prep(
      db,
      `SELECT 1 FROM rule_matches rm JOIN rules r ON r.id = rm.rule_id
       WHERE rm.message_id = ? AND json_extract(r.target_json, '$.labelId') = ? AND json_extract(r.target_json, '$.scope') = 'message' LIMIT 1`,
    ).get(messageId, labelId);
  prep(db, 'DELETE FROM message_labels WHERE message_id = ? AND label_id = ?').run(messageId, labelId);
  if (byRule) prep(db, 'INSERT OR IGNORE INTO message_label_exclusions VALUES (?, ?, ?)').run(messageId, labelId, toIso(now));
}

export function isConversationLabelRefused(db: Db, conversationId: Id, labelId: Id): boolean {
  return !!prep(db, 'SELECT 1 FROM conversation_label_exclusions WHERE conversation_id = ? AND label_id = ?').get(conversationId, labelId);
}

/** Choix de l'utilisateur. Revenir à « automatique » après une priorité posée par règle vaut refus de cette règle. */
export function notePriorityChoice(db: Db, conversationId: Id, next: Priority | null): void {
  const prev = prep(db, 'SELECT source FROM priority_origins WHERE conversation_id = ?').get(conversationId) as { source: string } | undefined;
  if (next === null && prev?.source !== 'rule') {
    prep(db, 'DELETE FROM priority_origins WHERE conversation_id = ?').run(conversationId);
    return;
  }
  prep(
    db,
    `INSERT INTO priority_origins (conversation_id, source, rule_id) VALUES (?, 'manual', NULL)
     ON CONFLICT(conversation_id) DO UPDATE SET source = 'manual', rule_id = NULL`,
  ).run(conversationId);
}

/** Priorité posée par une règle, sauf choix manuel. */
export function putRulePriority(db: Db, conversationId: Id, priority: Priority, ruleId: Id): void {
  const prev = prep(db, 'SELECT source FROM priority_origins WHERE conversation_id = ?').get(conversationId) as { source: string } | undefined;
  if (prev?.source === 'manual') return;
  prep(db, 'UPDATE conversations SET priority = ? WHERE id = ?').run(priority, conversationId);
  prep(
    db,
    `INSERT INTO priority_origins (conversation_id, source, rule_id) VALUES (?, 'rule', ?)
     ON CONFLICT(conversation_id) DO UPDATE SET rule_id = excluded.rule_id`,
  ).run(conversationId, ruleId);
}

/** Fusion : libellés, refus et origine de la priorité de `source` rejoignent `target`. À appeler avant de reprendre la priorité. */
export function mergeOrigins(db: Db, target: Id, source: Id): void {
  const args = { target, source };
  // Un libellé manuel de l'une ou l'autre reste, et lève le refus de l'autre.
  prep(
    db,
    `INSERT INTO conversation_labels (conversation_id, label_id, source, rule_id, created_at)
     SELECT @target, label_id, source, rule_id, created_at FROM conversation_labels WHERE conversation_id = @source AND source = 'manual'
     ON CONFLICT DO UPDATE SET source = 'manual', rule_id = NULL`,
  ).run(args);
  prep(
    db,
    `INSERT OR IGNORE INTO conversation_labels (conversation_id, label_id, source, rule_id, created_at)
     SELECT @target, cl.label_id, cl.source, cl.rule_id, cl.created_at FROM conversation_labels cl WHERE cl.conversation_id = @source
       AND NOT EXISTS (SELECT 1 FROM conversation_label_exclusions e WHERE e.conversation_id = @target AND e.label_id = cl.label_id)`,
  ).run(args);
  prep(
    db,
    `INSERT OR IGNORE INTO conversation_label_exclusions SELECT @target, label_id, created_at FROM conversation_label_exclusions WHERE conversation_id = @source`,
  ).run(args);
  prep(
    db,
    `DELETE FROM conversation_label_exclusions WHERE conversation_id = @target
       AND label_id IN (SELECT label_id FROM conversation_labels WHERE conversation_id = @target)`,
  ).run({ target });
  prep(
    db,
    `INSERT OR IGNORE INTO priority_origins (conversation_id, source, rule_id) SELECT @target, source, rule_id FROM priority_origins
     WHERE conversation_id = @source AND (SELECT priority FROM conversations WHERE id = @target) IS NULL`,
  ).run(args);
}

/**
 * Des messages ont changé de conversation : les libellés que des règles avaient posés grâce à eux les suivent,
 * et quittent la conversation d'origine s'il n'y reste aucun message qui les justifie.
 */
export function carryRuleLabels(db: Db, messageIds: Id[], sources: Iterable<Id>, target: Id, now: number): void {
  const ids = JSON.stringify(messageIds);
  const carried = prep(
    db,
    `SELECT r.id AS ruleId, json_extract(r.target_json, '$.labelId') AS labelId FROM rules r
     WHERE json_extract(r.target_json, '$.kind') = 'label' AND json_extract(r.target_json, '$.scope') = 'conversation'
       AND EXISTS (SELECT 1 FROM rule_matches rm WHERE rm.rule_id = r.id AND rm.message_id IN (SELECT value FROM json_each(?)))
     ORDER BY r.position`,
  ).all(ids) as Array<{ ruleId: Id; labelId: Id }>;
  for (const c of carried) {
    putRuleLabel(db, 'conversation', target, c.labelId, c.ruleId, now);
    for (const source of sources) {
      if (source !== target && !fedByRule(db, source, c.labelId)) {
        prep(db, "DELETE FROM conversation_labels WHERE conversation_id = ? AND label_id = ? AND source = 'rule'").run(source, c.labelId);
      }
    }
  }
}

/**
 * Après suppression ou modification d'une règle (ses `rule_matches` étant à jour) : retire les libellés et priorités
 * qu'elle seule justifiait ; ceux qu'une autre règle justifie passent à son nom. Renvoie les conversations modifiées.
 */
export function withdrawRule(db: Db, ruleId: Id): Set<Id> {
  const touched = new Set<Id>();
  for (const holder of ['conversation', 'message'] as const) {
    const t = TABLES[holder];
    const rows = prep(
      db,
      holder === 'conversation'
        ? "SELECT conversation_id AS id, label_id AS labelId, conversation_id AS c FROM conversation_labels WHERE source = 'rule' AND rule_id = ?"
        : "SELECT ml.message_id AS id, ml.label_id AS labelId, m.conversation_id AS c FROM message_labels ml JOIN messages m ON m.id = ml.message_id WHERE ml.source = 'rule' AND ml.rule_id = ?",
    ).all(ruleId) as Array<{ id: Id; labelId: Id; c: Id | null }>;
    const heir = prep(
      db,
      `SELECT r.id FROM rules r JOIN rule_matches rm ON rm.rule_id = r.id JOIN messages m ON m.id = rm.message_id
       WHERE ${holder === 'conversation' ? 'm.conversation_id' : 'm.id'} = ? AND json_extract(r.target_json, '$.labelId') = ?
         AND json_extract(r.target_json, '$.scope') = '${holder}' ORDER BY r.id = ? DESC, r.position LIMIT 1`,
    );
    for (const row of rows) {
      const next = heir.get(row.id, row.labelId, ruleId) as { id: Id } | undefined;
      if (next?.id === ruleId) continue;
      if (next) prep(db, `UPDATE ${t.labels} SET rule_id = ? WHERE ${t.key} = ? AND label_id = ?`).run(next.id, row.id, row.labelId);
      else prep(db, `DELETE FROM ${t.labels} WHERE ${t.key} = ? AND label_id = ?`).run(row.id, row.labelId);
      if (row.c) touched.add(row.c);
    }
  }
  const priorities = prep(db, "SELECT conversation_id AS id FROM priority_origins WHERE source = 'rule' AND rule_id = ?").all(ruleId) as Array<{ id: Id }>;
  const heir = prep(
    db,
    `SELECT r.id, json_extract(r.actions_json, '$.setPriority') AS priority FROM rules r JOIN rule_matches rm ON rm.rule_id = r.id
       JOIN messages m ON m.id = rm.message_id
     WHERE m.conversation_id = ? AND json_extract(r.actions_json, '$.setPriority') IS NOT NULL ORDER BY r.id = ? DESC, r.position DESC LIMIT 1`,
  );
  for (const { id } of priorities) {
    const next = heir.get(id, ruleId) as { id: Id; priority: Priority } | undefined;
    if (next) putRulePriority(db, id, next.priority, next.id);
    else {
      prep(db, 'UPDATE conversations SET priority = NULL WHERE id = ?').run(id);
      prep(db, 'DELETE FROM priority_origins WHERE conversation_id = ?').run(id);
    }
    touched.add(id);
  }
  return touched;
}
