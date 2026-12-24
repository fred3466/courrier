/** Regroupement automatique en conversations (ARCHITECTURE §6, étapes 2 à 6) et fusion. */
import { stripSubjectPrefixes, type Address, type Id } from '@courrier/shared';
import { prep, type Db } from '../db/index';
import type { MessageRow } from '../db/rows';
import { newId, parseJson, toIso } from '../util';
import { NO_SUBJECT } from './aggregates';
import type { ConversationResolver, Touched } from './types';

const SUBJECT_WINDOW_MS = 30 * 24 * 3600 * 1000;

type ThreadRow = Pick<
  MessageRow,
  | 'id' | 'account_id' | 'conversation_id' | 'conversation_locked' | 'message_id' | 'in_reply_to' | 'refs_json' | 'subject' | 'norm_subject'
  | 'from_addr' | 'to_json' | 'cc_json' | 'date' | 'gm_thrid'
>;

const THREAD_COLUMNS =
  'id, account_id, conversation_id, conversation_locked, message_id, in_reply_to, refs_json, subject, norm_subject, from_addr, to_json, cc_json, date, gm_thrid';

/** Vrai si le sujet porte un préfixe de réponse ou de transfert (« Re: », « TR: »…), balises [..] ignorées. */
export function hasReplyPrefix(subject: string): boolean {
  const s = subject.trim().replace(/^(?:\[[^\]]{1,40}\]\s*)+/, '');
  return s !== '' && stripSubjectPrefixes(s) !== s;
}

function interlocutors(row: Pick<ThreadRow, 'from_addr' | 'to_json' | 'cc_json'>, self: ReadonlySet<string>): Set<string> {
  const all = [row.from_addr, ...parseJson<Address[]>(row.to_json, []).map((a) => a.address), ...parseJson<Address[]>(row.cc_json, []).map((a) => a.address)]
    .map((a) => a.toLowerCase())
    .filter(Boolean);
  const others = all.filter((a) => !self.has(a));
  return new Set(others.length > 0 ? others : all);
}

export function createConversation(db: Db, subject: string, normSubject: string, identity: 'thread' | 'rule' | 'manual' = 'thread', customTitle: string | null = null): Id {
  const id = newId();
  prep(db, 'INSERT INTO conversations (id, title, custom_title, norm_subject, identity, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    id,
    stripSubjectPrefixes(subject) || NO_SUBJECT,
    customTitle,
    normSubject,
    identity,
    toIso(Date.now()),
  );
  return id;
}

/**
 * Verse les conversations `sources` dans `target` : messages, libellés, liens, brouillons.
 * Priorité, titre, épinglage… de la cible l'emportent ; ceux des sources comblent les vides.
 */
export function mergeInto(db: Db, target: Id, sources: Id[], touched: Touched): void {
  for (const source of sources) {
    if (source === target) continue;
    prep(db, 'UPDATE messages SET conversation_id = ? WHERE conversation_id = ?').run(target, source);
    prep(
      db,
      `INSERT OR IGNORE INTO conversation_labels (conversation_id, label_id, source, rule_id, created_at)
       SELECT ?, label_id, source, rule_id, created_at FROM conversation_labels WHERE conversation_id = ?`,
    ).run(target, source);
    prep(db, 'UPDATE external_links SET conversation_id = ? WHERE conversation_id = ?').run(target, source);
    prep(db, 'UPDATE drafts SET conversation_id = ? WHERE conversation_id = ?').run(target, source);
    prep(
      db,
      `UPDATE conversations SET
         custom_title = COALESCE(custom_title, (SELECT custom_title FROM conversations WHERE id = @source)),
         priority = COALESCE(priority, (SELECT priority FROM conversations WHERE id = @source)),
         pinned = MAX(pinned, (SELECT pinned FROM conversations WHERE id = @source)),
         view_count = view_count + (SELECT view_count FROM conversations WHERE id = @source),
         view_score = MAX(view_score, (SELECT view_score FROM conversations WHERE id = @source)),
         view_score_at = NULLIF(MAX(COALESCE(view_score_at, ''), COALESCE((SELECT view_score_at FROM conversations WHERE id = @source), '')), '')
       WHERE id = @target`,
    ).run({ source, target });
    prep(db, 'DELETE FROM conversations WHERE id = ?').run(source);
    touched.updated.delete(source);
    touched.removed.add(source);
  }
  touched.updated.add(target);
}

interface CandidateInfo {
  id: Id;
  identity: string;
  locked: number;
  firstAt: string;
}

function candidateInfo(db: Db, id: Id): CandidateInfo | undefined {
  return prep(
    db,
    `SELECT c.id, c.identity, COALESCE(MAX(m.conversation_locked), 0) AS locked, COALESCE(MIN(m.date), c.created_at) AS firstAt
     FROM conversations c LEFT JOIN messages m ON m.conversation_id = c.id WHERE c.id = ? GROUP BY c.id`,
  ).get(id) as CandidateInfo | undefined;
}

/**
 * Plusieurs conversations candidates (de la plus proche à la plus lointaine) : on fusionne vers la plus ancienne,
 * sans jamais dissoudre une conversation façonnée à la main ou alimentée par une règle.
 */
function settle(db: Db, candidates: Id[], touched: Touched): Id | null {
  const infos = [...new Set(candidates)].map((id) => candidateInfo(db, id)).filter((x): x is CandidateInfo => x !== undefined);
  const closest = infos[0];
  if (!closest) return null;
  if (infos.length === 1) return closest.id;
  const isFixed = (c: CandidateInfo): boolean => c.identity !== 'thread' || !!c.locked;
  if (isFixed(closest)) return closest.id;
  const mergeable = infos.filter((c) => !isFixed(c)).sort((a, b) => a.firstAt.localeCompare(b.firstAt) || a.id.localeCompare(b.id));
  const target = mergeable[0] ?? closest;
  mergeInto(db, target.id, mergeable.slice(1).map((c) => c.id), touched);
  return target.id;
}

function findBySameMessageId(db: Db, row: ThreadRow): Id | null {
  if (!row.message_id) return null;
  const found = prep(
    db,
    'SELECT conversation_id AS id FROM messages WHERE message_id = ? AND id <> ? AND conversation_id IS NOT NULL ORDER BY conversation_locked DESC LIMIT 1',
  ).get(row.message_id, row.id) as { id: Id } | undefined;
  return found?.id ?? null;
}

function findByReferences(db: Db, row: ThreadRow): Id[] {
  const out: Id[] = [];
  const refs = parseJson<string[]>(row.refs_json, []);
  // Du plus proche au plus lointain : In-Reply-To, puis References en remontant.
  const ordered = [...new Set([...(row.in_reply_to ? [row.in_reply_to] : []), ...[...refs].reverse()])].slice(0, 60);
  const byId = prep(db, 'SELECT conversation_id AS id FROM messages WHERE message_id = ? AND conversation_id IS NOT NULL LIMIT 1');
  for (const ref of ordered) {
    if (ref === row.message_id) continue;
    const found = byId.get(ref) as { id: Id } | undefined;
    if (found && !out.includes(found.id)) out.push(found.id);
  }
  if (row.message_id) {
    const citing = prep(
      db,
      `SELECT DISTINCT m.conversation_id AS id FROM message_refs r JOIN messages m ON m.id = r.message_id
       WHERE r.ref = ? AND m.id <> ? AND m.conversation_id IS NOT NULL LIMIT 50`,
    ).all(row.message_id, row.id) as Array<{ id: Id }>;
    for (const c of citing) if (!out.includes(c.id)) out.push(c.id);
  }
  return out;
}

function findByGmailThread(db: Db, row: ThreadRow): Id | null {
  if (!row.gm_thrid) return null;
  const found = prep(
    db,
    `SELECT conversation_id AS id FROM messages WHERE account_id = ? AND gm_thrid = ? AND id <> ? AND conversation_id IS NOT NULL
     ORDER BY conversation_locked, date DESC LIMIT 1`,
  ).get(row.account_id, row.gm_thrid, row.id) as { id: Id } | undefined;
  return found?.id ?? null;
}

/** Repli prudent (§6.5). Symétrique : fonctionne aussi quand l'original arrive après la réponse (synchro du plus récent au plus ancien). */
function findBySubject(db: Db, row: ThreadRow, self: ReadonlySet<string>): Id | null {
  if (row.norm_subject.length < 3) return null;
  const at = Date.parse(row.date);
  const near = prep(
    db,
    `SELECT ${THREAD_COLUMNS} FROM messages WHERE norm_subject = ? AND id <> ? AND conversation_id IS NOT NULL AND date BETWEEN ? AND ?
     ORDER BY ABS(julianday(date) - julianday(?)) LIMIT 50`,
  ).all(row.norm_subject, row.id, toIso(at - SUBJECT_WINDOW_MS), toIso(at + SUBJECT_WINDOW_MS), row.date) as ThreadRow[];
  const mine = interlocutors(row, self);
  for (const other of near) {
    // C'est le plus récent des deux qui doit porter le préfixe de réponse ou de transfert.
    const later = other.date > row.date ? other : row;
    if (!hasReplyPrefix(later.subject)) continue;
    for (const a of interlocutors(other, self)) if (mine.has(a)) return other.conversation_id;
  }
  return null;
}

/** Attribue une conversation à un message non verrouillé. Renvoie son identifiant. */
export function assignConversation(
  db: Db,
  messageId: Id,
  self: ReadonlySet<string>,
  resolvers: readonly ConversationResolver[],
  touched: Touched,
): Id | null {
  const row = prep(db, `SELECT ${THREAD_COLUMNS} FROM messages WHERE id = ?`).get(messageId) as ThreadRow | undefined;
  if (!row) return null;
  if (row.conversation_locked && row.conversation_id) return row.conversation_id;

  let target: Id | null = null;
  for (const resolve of resolvers) {
    target = resolve(messageId);
    if (target) break;
  }
  target ??= findBySameMessageId(db, row);
  target ??= settle(db, findByReferences(db, row), touched);
  target ??= findByGmailThread(db, row);
  target ??= findBySubject(db, row, self);
  target ??= createConversation(db, row.subject, row.norm_subject);

  prep(db, 'UPDATE messages SET conversation_id = ? WHERE id = ?').run(target, messageId);
  touched.updated.add(target);
  return target;
}
