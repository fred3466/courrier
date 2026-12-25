/**
 * Chaîne d'ingestion (ARCHITECTURE §7) : seul endroit qui écrit dans `messages`.
 * Chaque méthode ouvre une transaction, appelle l'organisateur, puis publie les événements après validation.
 */
import { normalizeSubject, type Address, type AttachmentMeta, type FolderRole, type Id } from '@courrier/shared';
import type { AppContext } from '../context';
import { prep } from '../db/index';
import type { BodyParts, FolderRow, MessageRow } from '../db/rows';
import { newTouched, type ChangeReason, type Touched } from '../organizer/types';
import { chunk, newId, toIso } from '../util';

/** Message lu sur le serveur IMAP, prêt à être enregistré. */
export interface NewMessage {
  uid: number;
  messageId: string | null;
  inReplyTo: string | null;
  refs: string[];
  subject: string;
  from: Address | null;
  to: Address[];
  cc: Address[];
  bcc: Address[];
  replyTo: Address[];
  date: string;
  size: number;
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  draft: boolean;
  parts: BodyParts;
  attachments: AttachmentMeta[];
  hasAttachments: boolean;
  gmMsgid: string | null;
  gmThrid: string | null;
  /** En-tête X-Courrier-Draft : brouillon local déposé par nos soins. */
  courrierDraftId: string | null;
  /** Extrait déjà récupéré (courrier arrivant en direct). */
  text?: string;
  snippet?: string;
}

export interface FlagUpdate {
  uid: number;
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  draft: boolean;
}

export interface IngestContext {
  folder: FolderRow;
  initialSync: boolean;
  /** Messages disparus de leur dossier pendant cette passe : s'ils réapparaissent ici, ils ont été déplacés. */
  vanished?: Map<Id, string>;
}

/** Au-delà, on ne détaille plus les conversations : l'interface recharge sur `overview`. */
const MAX_CONVERSATION_EVENTS = 60;
/** Deux copies d'un même courrier portent la même date, à l'arrondi (ou à la livraison, si l'en-tête manque) près. */
const SAME_MAIL_MS = 5 * 60_000;

function mergeTouched(into: Touched, from: Touched): void {
  for (const id of from.removed) {
    into.removed.add(id);
    into.updated.delete(id);
  }
  for (const id of from.updated) if (!into.removed.has(id)) into.updated.add(id);
}

export class MailPipeline {
  constructor(private readonly ctx: AppContext) {}

  /** Enregistre des messages nouveaux d'un dossier. Renvoie les identifiants réellement créés. */
  ingest(messages: NewMessage[], ic: IngestContext): Id[] {
    if (messages.length === 0) return [];
    const { db, organizer, accounts } = this.ctx;
    const { folder } = ic;
    const self = accounts.selfAddresses();
    const touched = newTouched();
    const inserted: Id[] = [];
    const moved: Id[] = [];
    const draftIds: Id[] = [];

    db.transaction(() => {
      // Du plus ancien au plus récent : les fils se construisent dans l'ordre naturel.
      const ordered = [...messages].sort((a, b) => a.date.localeCompare(b.date) || a.uid - b.uid);
      for (const received of ordered) {
        if (prep(db, 'SELECT 1 FROM messages WHERE folder_id = ? AND uid = ?').get(folder.id, received.uid)) continue;
        const m = this.reusesMessageId(received) ? { ...received, messageId: null } : received;
        const known = this.findRelocated(folder, m, ic.vanished);
        if (known) {
          prep(
            db,
            `UPDATE messages SET folder_id = ?, uid = ?, seen = ?, flagged = ?, answered = ?, draft = ?, size = ?, parts_json = ?, attachments_json = ?,
               has_attachments = ?, gm_msgid = COALESCE(?, gm_msgid), gm_thrid = COALESCE(?, gm_thrid) WHERE id = ?`,
          ).run(
            folder.id, m.uid, +m.seen, +m.flagged, +m.answered, +m.draft, m.size, JSON.stringify(m.parts), JSON.stringify(m.attachments),
            +m.hasAttachments, m.gmMsgid, m.gmThrid, known,
          );
          ic.vanished?.delete(known);
          if (folder.role !== 'drafts') moved.push(known);
          continue;
        }
        const id = this.insert(m, folder, self);
        if (folder.role === 'drafts') {
          draftIds.push(id);
          this.ctx.drafts.onRemoteDraftIngested(id, m.courrierDraftId);
        } else {
          inserted.push(id);
        }
      }
      if (inserted.length) mergeTouched(touched, organizer.onMessagesIngested(inserted, { initialSync: ic.initialSync }));
      if (moved.length) mergeTouched(touched, organizer.onMessagesChanged(moved, 'moved'));
    })();

    this.announce(touched, { silent: ic.initialSync });
    if (inserted.length) {
      if (!ic.initialSync) {
        for (const id of inserted.slice(-MAX_CONVERSATION_EVENTS)) {
          const message = this.ctx.messages.summary(id);
          const conversation = message?.conversationId ? this.ctx.conversations.summary(message.conversationId) : null;
          if (message && conversation) this.ctx.bus.publish({ type: 'message.new', message, conversation });
        }
      }
      this.ctx.bus.emitInternal({
        type: 'messages.ingested',
        accountId: folder.account_id,
        messageIds: inserted,
        conversationIds: [...touched.updated],
        initialSync: ic.initialSync,
      });
    }
    if (draftIds.length) this.ctx.drafts.announceRemote(draftIds);
    return [...inserted, ...draftIds];
  }

  /**
   * Certains automates donnent le même Message-ID à tous leurs courriers. Les prendre pour des copies en cacherait,
   * et une action sur l'un toucherait les autres : on se passe alors de cet identifiant.
   */
  private reusesMessageId(m: NewMessage): boolean {
    if (!m.messageId) return false;
    const same = prep(this.ctx.db, 'SELECT date, from_addr, norm_subject FROM messages WHERE message_id = ?').all(m.messageId) as Array<Pick<MessageRow, 'date' | 'from_addr' | 'norm_subject'>>;
    const at = Date.parse(m.date);
    const from = m.from?.address.toLowerCase() ?? '';
    const subject = normalizeSubject(m.subject);
    return same.length > 0 && !same.some((o) => Math.abs(Date.parse(o.date) - at) <= SAME_MAIL_MS && (o.from_addr.toLowerCase() === from || o.norm_subject === subject));
  }

  /**
   * Ligne déjà connue à réutiliser plutôt qu'à dupliquer : déplacement ou envoi fait ici (UID provisoire négatif),
   * ou message disparu d'un autre dossier pendant la même passe (déplacé depuis un autre logiciel).
   * On garde ainsi ses libellés, sa conversation et son corps en cache.
   */
  private findRelocated(folder: FolderRow, m: NewMessage, vanished?: Map<Id, string>): Id | null {
    if (!m.messageId) return null;
    const pending = prep(this.ctx.db, 'SELECT id FROM messages WHERE folder_id = ? AND uid < 0 AND message_id = ? LIMIT 1').get(folder.id, m.messageId) as
      | { id: Id }
      | undefined;
    if (pending) return pending.id;
    if (vanished && folder.role !== 'drafts') {
      for (const [id, messageId] of vanished) if (messageId === m.messageId) return id;
    }
    return null;
  }

  private insert(m: NewMessage, folder: FolderRow, self: ReadonlySet<string>): Id {
    const { db } = this.ctx;
    const id = newId();
    const from = m.from ?? { address: '' };
    const direction = folder.role === 'sent' || self.has(from.address.toLowerCase()) ? 'out' : 'in';
    prep(
      db,
      `INSERT INTO messages (id, account_id, folder_id, uid, message_id, in_reply_to, refs_json, subject, norm_subject, from_name, from_addr,
         to_json, cc_json, bcc_json, reply_to_json, date, size, seen, flagged, answered, draft, direction, snippet, has_attachments,
         attachments_json, body_text, parts_json, preview_done, gm_msgid, gm_thrid, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id, folder.account_id, folder.id, m.uid, m.messageId, m.inReplyTo, JSON.stringify(m.refs), m.subject, normalizeSubject(m.subject),
      from.name ?? null, from.address, JSON.stringify(m.to), JSON.stringify(m.cc), JSON.stringify(m.bcc), JSON.stringify(m.replyTo),
      m.date, m.size, +m.seen, +m.flagged, +m.answered, +m.draft, direction, m.snippet ?? '', +m.hasAttachments,
      JSON.stringify(m.attachments), m.text ?? null, JSON.stringify(m.parts), m.text !== undefined ? 1 : 0, m.gmMsgid, m.gmThrid, toIso(Date.now()),
    );
    const cited = new Set([...m.refs, ...(m.inReplyTo ? [m.inReplyTo] : [])]);
    const addRef = prep(db, 'INSERT OR IGNORE INTO message_refs (message_id, ref) VALUES (?, ?)');
    for (const ref of cited) addRef.run(id, ref);
    if (folder.role !== 'drafts' && folder.role !== 'spam' && folder.role !== 'trash') {
      if (direction === 'in') this.ctx.contacts.record([from, ...m.cc], 'in', m.date);
      else this.ctx.contacts.record([...m.to, ...m.cc, ...m.bcc], 'out', m.date);
    }
    return id;
  }

  /** Enregistre un message envoyé avant même que le serveur n'en montre la copie (UID provisoire). */
  insertSent(m: NewMessage, folder: FolderRow, bodyText: string, bodyHtml: string | null): Id {
    const { db, organizer, accounts } = this.ctx;
    let id = '';
    let touched = newTouched();
    db.transaction(() => {
      id = this.insert({ ...m, uid: this.nextPlaceholderUid(), text: bodyText }, folder, accounts.selfAddresses());
      prep(db, 'UPDATE messages SET body_html = ?, body_fetched = 1 WHERE id = ?').run(bodyHtml, id);
      touched = organizer.onMessagesIngested([id], { initialSync: false });
    })();
    this.announce(touched);
    const message = this.ctx.messages.summary(id);
    const conversation = message?.conversationId ? this.ctx.conversations.summary(message.conversationId) : null;
    if (message && conversation) this.ctx.bus.publish({ type: 'message.new', message, conversation });
    return id;
  }

  /** UID provisoire, négatif et unique, en attendant celui du serveur. */
  nextPlaceholderUid(): number {
    const row = prep(this.ctx.db, 'SELECT MIN(uid) AS m FROM messages').get() as { m: number | null };
    return Math.min(0, row.m ?? 0) - 1;
  }

  /** Reporte les drapeaux lus sur le serveur. Renvoie le nombre de messages réellement modifiés. */
  applyFlags(folder: FolderRow, updates: FlagUpdate[], skip: ReadonlySet<Id>): number {
    const { db, organizer } = this.ctx;
    const changed: Id[] = [];
    let touched = newTouched();
    db.transaction(() => {
      const get = prep(db, 'SELECT id, seen, flagged, answered, draft FROM messages WHERE folder_id = ? AND uid = ?');
      const set = prep(db, 'UPDATE messages SET seen = ?, flagged = ?, answered = ?, draft = ? WHERE id = ?');
      for (const u of updates) {
        const row = get.get(folder.id, u.uid) as Pick<MessageRow, 'id' | 'seen' | 'flagged' | 'answered' | 'draft'> | undefined;
        if (!row || skip.has(row.id)) continue;
        if (!!row.seen === u.seen && !!row.flagged === u.flagged && !!row.answered === u.answered && !!row.draft === u.draft) continue;
        set.run(+u.seen, +u.flagged, +u.answered, +u.draft, row.id);
        changed.push(row.id);
      }
      if (changed.length && folder.role !== 'drafts') touched = organizer.onMessagesChanged(changed, 'flags');
    })();
    if (changed.length && folder.role !== 'drafts') this.announceChanged(changed, touched, 'flags');
    return changed.length;
  }

  /** Enregistre des extraits de texte récupérés en arrière-plan. */
  applyPreviews(updates: Array<{ id: Id; text: string; snippet: string }>, options: { silent: boolean }): void {
    if (updates.length === 0) return;
    const { db, organizer } = this.ctx;
    let touched = newTouched();
    const ids = updates.map((u) => u.id);
    db.transaction(() => {
      const set = prep(db, 'UPDATE messages SET snippet = ?, body_text = CASE WHEN body_fetched = 1 THEN body_text ELSE ? END, preview_done = 1 WHERE id = ?');
      for (const u of updates) set.run(u.snippet, u.text, u.id);
      touched = organizer.onMessagesChanged(ids, 'text');
    })();
    this.announceChanged(ids, touched, 'text', options.silent);
  }

  /** Modification locale (action de l'utilisateur ou retour arrière) : `mutate` écrit dans `messages`. */
  change(messageIds: Id[], reason: ChangeReason, mutate: () => void): void {
    if (messageIds.length === 0) return;
    let touched = newTouched();
    this.ctx.db.transaction(() => {
      mutate();
      touched = this.ctx.organizer.onMessagesChanged(messageIds, reason);
    })();
    this.announceChanged(messageIds, touched, reason);
  }

  /** Supprime des messages de la base (disparus du serveur, dossier désactivé…). */
  remove(messageIds: Id[], options: { silent?: boolean; keepLocalDrafts?: boolean } = {}): void {
    if (messageIds.length === 0) return;
    const { db, organizer } = this.ctx;
    const touched = newTouched();
    const removedDrafts: Id[] = [];
    db.transaction(() => {
      const conversations = new Set<Id>();
      const get = prep(db, 'SELECT conversation_id AS id FROM messages WHERE id = ?');
      const del = prep(db, 'DELETE FROM messages WHERE id = ?');
      for (const group of chunk(messageIds, 500)) {
        for (const id of group) {
          const row = get.get(id) as { id: Id | null } | undefined;
          if (row?.id) conversations.add(row.id);
          const draftId = this.ctx.drafts.onRemoteDraftRemoved(id, options.keepLocalDrafts ?? false);
          if (draftId) removedDrafts.push(draftId);
          del.run(id);
        }
      }
      if (conversations.size) mergeTouched(touched, organizer.onMessagesRemoved([...conversations]));
    })();
    this.ctx.bodies.forget(messageIds);
    this.announce(touched, { silent: options.silent ?? false });
    for (const id of removedDrafts) this.ctx.bus.publish({ type: 'draft.removed', id });
    if (removedDrafts.length) this.ctx.overview.schedule();
  }

  /**
   * UIDVALIDITY changé : les UID ne valent plus rien, mais les messages sont sans doute les mêmes. On leur donne un UID provisoire ;
   * la relecture du dossier les retrouve par Message-ID, avec leurs libellés et leur conversation.
   */
  detachUids(folderId: Id): void {
    const { db } = this.ctx;
    db.transaction(() => {
      prep(db, 'UPDATE messages SET uid = ? - uid WHERE folder_id = ? AND uid > 0').run(this.nextPlaceholderUid(), folderId);
      prep(db, 'UPDATE folders SET uid_validity = NULL, uid_next = NULL, highest_modseq = NULL, last_sync_at = NULL WHERE id = ?').run(folderId);
    })();
  }

  /** Efface tous les messages d'un dossier et son état de synchro (UIDVALIDITY changé, dossier désactivé). */
  resetFolder(folderId: Id, options: { keepLocalDrafts: boolean }): void {
    const ids = (prep(this.ctx.db, 'SELECT id FROM messages WHERE folder_id = ?').all(folderId) as Array<{ id: Id }>).map((r) => r.id);
    this.remove(ids, { silent: ids.length > MAX_CONVERSATION_EVENTS, keepLocalDrafts: options.keepLocalDrafts });
    prep(this.ctx.db, 'UPDATE folders SET uid_validity = NULL, uid_next = NULL, highest_modseq = NULL, last_sync_at = NULL WHERE id = ?').run(folderId);
  }

  private announceChanged(messageIds: Id[], touched: Touched, reason: ChangeReason, silent = false): void {
    this.announce(touched, { silent });
    this.ctx.bus.emitInternal({ type: 'messages.changed', messageIds, conversationIds: [...touched.updated], reason });
  }

  /** Publie l'état des conversations touchées, puis la vue d'ensemble (regroupée). */
  announce(touched: Touched, options: { silent?: boolean } = {}): void {
    const { bus, conversations, overview } = this.ctx;
    for (const id of touched.removed) bus.publish({ type: 'conversation.removed', id });
    if (touched.removed.size) bus.emitInternal({ type: 'conversations.removed', ids: [...touched.removed] });
    if (!options.silent && touched.updated.size > 0 && touched.updated.size <= MAX_CONVERSATION_EVENTS) {
      for (const summary of conversations.summaries([...touched.updated])) bus.publish({ type: 'conversation.updated', conversation: summary });
    }
    if (touched.updated.size || touched.removed.size) overview.schedule();
  }
}

/** Dossier d'un rôle donné, s'il existe. */
export function folderByRole(ctx: AppContext, accountId: Id, role: FolderRole): FolderRow | undefined {
  return prep(ctx.db, 'SELECT * FROM folders WHERE account_id = ? AND role = ? LIMIT 1').get(accountId, role) as FolderRow | undefined;
}
