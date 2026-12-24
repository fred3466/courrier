/**
 * Recherche plein texte (FTS5) : sujet, interlocuteurs, corps ; sans accents ni casse, chaque mot vaut préfixe.
 * L'index suit la table `messages` par déclencheurs (docs/schema.sql) : aucun chemin d'écriture ne peut l'oublier.
 */
import { foldText, type Id } from '@courrier/shared';
import { prep, type Db } from '../db/index';

const MAX_HITS = 20_000;
const MAX_TERMS = 12;

/**
 * Requête FTS5 à partir d'une saisie libre ; null si elle ne contient aucun mot.
 * Tous les mots sont exigés ; « "deux mots" » entre guillemets cherche l'expression exacte.
 * Tout est mis entre guillemets : aucun opérateur FTS5 ne passe, donc aucune erreur de syntaxe.
 */
export function ftsQuery(input: string): string | null {
  const terms: string[] = [];
  const text = input.slice(0, 500).replace(/œ/g, 'oe').replace(/Œ/g, 'OE').replace(/[\u0000-\u001f]/g, ' ');
  for (const m of text.matchAll(/"([^"]*)"|[^\s"]+/g)) {
    const exact = m[1] !== undefined;
    const term = (m[1] ?? m[0]).trim();
    if (!/[\p{L}\p{N}]/u.test(term)) continue;
    terms.push(exact ? `"${term}"` : `"${term}"*`);
    if (terms.length === MAX_TERMS) break;
  }
  return terms.length ? terms.join(' AND ') : null;
}

export function searchMessages(db: Db, input: string): Id[] {
  const query = ftsQuery(input);
  if (!query) return [];
  return (
    prep(
      db,
      `SELECT m.id FROM messages_fts x JOIN messages m ON m.rowid = x.rowid JOIN folders f ON f.id = m.folder_id
       WHERE messages_fts MATCH ? AND f.role <> 'drafts' ORDER BY m.date DESC LIMIT ${MAX_HITS}`,
    ).all(query) as Array<{ id: Id }>
  ).map((r) => r.id);
}

/**
 * Conversations dont un message, ou le titre choisi, contient tous les mots.
 * Un message en corbeille ne compte que si la conversation y est tout entière, ou dans la vue Corbeille / Indésirables.
 */
export function searchConversations(db: Db, input: string, view?: string): Id[] {
  const query = ftsQuery(input);
  if (!query) return [];
  const discarded = view === 'trash' || view === 'spam' ? 1 : 0;
  const hits = prep(
    db,
    `SELECT m.conversation_id AS id FROM messages_fts x JOIN messages m ON m.rowid = x.rowid JOIN folders f ON f.id = m.folder_id
       JOIN conversations c ON c.id = m.conversation_id
     WHERE messages_fts MATCH ? AND (? OR c.live = 0 OR f.role NOT IN ('trash', 'spam')) GROUP BY m.conversation_id ORDER BY MAX(m.date) DESC LIMIT ${MAX_HITS}`,
  ).all(query, discarded) as Array<{ id: Id }>;
  const out = new Set(hits.map((h) => h.id));
  const words = foldText(input.replace(/œ/gi, 'oe')).split(' ').filter(Boolean);
  for (const c of prep(db, 'SELECT id, custom_title AS title FROM conversations WHERE custom_title IS NOT NULL').all() as Array<{ id: Id; title: string }>) {
    const title = foldText(c.title.replace(/œ/gi, 'oe'));
    if (words.every((w) => title.includes(w))) out.add(c.id);
  }
  return [...out];
}

/** Reconstruit l'index s'il ne correspond plus aux messages (base restaurée ou compactée par un autre outil). */
export function repairIndex(db: Db): boolean {
  const { a, b } = db.prepare('SELECT (SELECT COUNT(*) FROM messages) AS a, (SELECT COUNT(*) FROM messages_fts) AS b').get() as { a: number; b: number };
  const { drift } = db
    .prepare(
      `SELECT COUNT(*) AS drift FROM (SELECT doc, subject FROM messages_search ORDER BY doc DESC LIMIT 50) s
       LEFT JOIN messages_fts x ON x.rowid = s.doc WHERE x.subject IS NOT s.subject`,
    )
    .get() as { drift: number };
  if (a === b && drift === 0) return false;
  db.transaction(() => {
    db.exec('DELETE FROM messages_fts; INSERT INTO messages_fts (rowid, subject, people, body) SELECT doc, subject, people, body FROM messages_search;');
  })();
  return true;
}
