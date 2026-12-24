/** Agrégats des conversations (ARCHITECTURE §7) et dédoublonnage par Message-ID. */
import { stripSubjectPrefixes, type Address, type FolderRole, type Id } from '@courrier/shared';
import { prep, type Db } from '../db/index';
import { fromOf, MESSAGE_LIST_COLUMNS, type MessageListRow } from '../db/rows';
import { parseJson } from '../util';
import type { Touched } from './types';

export const NO_SUBJECT = '(sans objet)';

/** Préférence entre plusieurs copies d'un même courrier : reçue, archivée, puis envoyée. */
const ROLE_RANK: Record<FolderRole, number> = { inbox: 0, archive: 1, other: 2, all: 3, sent: 4, drafts: 5, trash: 6, spam: 7 };
const DISCARDED: ReadonlySet<FolderRole> = new Set<FolderRole>(['trash', 'spam']);

export function isDiscarded(role: FolderRole): boolean {
  return DISCARDED.has(role);
}

/** Une seule copie par Message-ID ; l'ordre d'entrée est conservé. */
export function dedupeCopies<T extends { id: Id; message_id: string | null; folder_role: FolderRole }>(rows: T[]): T[] {
  const best = new Map<string, T>();
  for (const row of rows) {
    if (!row.message_id) continue;
    const cur = best.get(row.message_id);
    if (!cur || ROLE_RANK[row.folder_role] < ROLE_RANK[cur.folder_role]) best.set(row.message_id, row);
  }
  return rows.filter((row) => !row.message_id || best.get(row.message_id) === row);
}

/**
 * Messages à montrer dans une conversation, du plus ancien au plus récent.
 * Corbeille et indésirables sont masqués, sauf s'il ne reste qu'eux (`live` = faux).
 */
export function visibleMessages(rows: MessageListRow[]): { visible: MessageListRow[]; live: boolean } {
  const candidates = rows.filter((r) => r.folder_role !== 'drafts');
  const kept = candidates.filter((r) => !isDiscarded(r.folder_role));
  const live = kept.length > 0;
  const visible = dedupeCopies(live ? kept : candidates).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  return { visible, live };
}

export function loadConversationMessages(db: Db, conversationId: Id): MessageListRow[] {
  return prep(
    db,
    `SELECT ${MESSAGE_LIST_COLUMNS} FROM messages m JOIN folders f ON f.id = m.folder_id WHERE m.conversation_id = ? ORDER BY m.date, m.id`,
  ).all(conversationId) as MessageListRow[];
}

const MAX_PARTICIPANTS = 50;

/** Interlocuteurs hors utilisateur, du plus récent au plus ancien : ceux qui écrivent d'abord, puis les autres. */
function participantsOf(visible: MessageListRow[], self: ReadonlySet<string>): Address[] {
  const found = new Map<string, Address>();
  const add = (a: Address): void => {
    const key = a.address.toLowerCase();
    if (!key || self.has(key)) return;
    const cur = found.get(key);
    if (!cur) {
      if (found.size < MAX_PARTICIPANTS) found.set(key, a);
    } else if (!cur.name && a.name) cur.name = a.name;
  };
  const recentFirst = [...visible].reverse();
  for (const m of recentFirst) {
    if (m.direction === 'in') add(fromOf(m));
    else for (const a of parseJson<Address[]>(m.to_json, [])) add(a);
  }
  for (const m of recentFirst) {
    for (const a of parseJson<Address[]>(m.to_json, [])) add(a);
    for (const a of parseJson<Address[]>(m.cc_json, [])) add(a);
  }
  return [...found.values()];
}

/** Une conversation vide est gardée si une règle y verse du courrier. */
export function targetedByRule(db: Db, conversationId: Id): boolean {
  const rules = prep(db, 'SELECT target_json FROM rules').all() as Array<{ target_json: string }>;
  return rules.some((r) => parseJson<{ kind?: string; conversationId?: string }>(r.target_json, {}).conversationId === conversationId);
}

/** Recalcule les agrégats ; supprime les conversations devenues vides. */
export function recomputeConversations(db: Db, ids: Iterable<Id>, self: ReadonlySet<string>, touched: Touched): void {
  const update = prep(
    db,
    `UPDATE conversations SET title = ?, norm_subject = ?, message_count = ?, unread_count = ?, last_message_at = ?, last_incoming_at = ?,
       in_inbox = ?, in_archive = ?, in_trash = ?, in_spam = ?, live = ?, has_sent = ?, has_attachments = ?, flagged = ?, snippet = ?,
       last_from_json = ?, last_direction = ?, participants_json = ?, account_ids_json = ? WHERE id = ?`,
  );
  for (const id of ids) {
    if (touched.removed.has(id)) continue;
    const rows = loadConversationMessages(db, id);
    const { visible, live } = visibleMessages(rows);
    const last = visible[visible.length - 1];
    const first = visible[0];
    if (!last || !first) {
      if (targetedByRule(db, id)) {
        prep(
          db,
          `UPDATE conversations SET message_count = 0, unread_count = 0, last_message_at = NULL, last_incoming_at = NULL, in_inbox = 0,
             in_archive = 0, in_trash = 0, in_spam = 0, live = 1, has_sent = 0, has_attachments = 0, flagged = 0, snippet = '',
             last_from_json = NULL, last_direction = NULL, participants_json = '[]', account_ids_json = '[]' WHERE id = ?`,
        ).run(id);
        touched.updated.add(id);
      } else {
        prep(db, 'UPDATE messages SET conversation_id = NULL WHERE conversation_id = ?').run(id);
        prep(db, 'UPDATE drafts SET conversation_id = NULL WHERE conversation_id = ?').run(id);
        const gone = prep(db, 'DELETE FROM conversations WHERE id = ?').run(id);
        touched.updated.delete(id);
        if (gone.changes > 0) touched.removed.add(id);
      }
      continue;
    }
    const incoming = visible.filter((m) => m.direction === 'in');
    const has = (...roles: FolderRole[]): number => (rows.some((r) => roles.includes(r.folder_role)) ? 1 : 0);
    // Le compte du message le plus récent vient en premier : il donne sa couleur par défaut.
    const accountIds = [...new Set([...visible].reverse().map((m) => m.account_id))];
    const title = stripSubjectPrefixes(first.subject) || NO_SUBJECT;
    update.run(
      title,
      first.norm_subject,
      visible.length,
      visible.filter((m) => !m.seen).length,
      last.date,
      incoming[incoming.length - 1]?.date ?? null,
      has('inbox'),
      has('archive', 'all'),
      has('trash'),
      has('spam'),
      live ? 1 : 0,
      visible.some((m) => m.direction === 'out') ? 1 : 0,
      visible.some((m) => m.has_attachments) ? 1 : 0,
      visible.some((m) => m.flagged) ? 1 : 0,
      last.snippet,
      JSON.stringify(fromOf(last)),
      last.direction,
      JSON.stringify(participantsOf(visible, self)),
      JSON.stringify(accountIds),
      id,
    );
    touched.updated.add(id);
  }
}
