/**
 * Brouillons unifiés et envoi (ARCHITECTURE §8).
 * Un brouillon local est déposé dans le dossier Brouillons du compte (en-tête X-Courrier-Draft = son identifiant) ;
 * un brouillon trouvé là-bas devient local dès qu'on le modifie, et son ancienne version est remplacée.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pipeline as streamPipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import type { ImapFlow } from 'imapflow';
import type { Address, AttachmentMeta, Draft, DraftInput, Id, MessageSummary, ReplyMode } from '@courrier/shared';
import type { AppContext } from '../context';
import { prep } from '../db/index';
import { attachmentsOf, fromOf, type AccountRow, type DraftAttachmentRow, type DraftRow, type FolderRow, type MessageRow } from '../db/rows';
import { ApiError, conflict, invalid, notFound, upstream } from '../errors';
import { addressList, asObject, isEmail, optEnum, optString, reqString } from '../http/validate';
import { errorMessage, newId, parseJson, removeQuietly, sleep, toIso } from '../util';
import { buildMime, newMessageId, quote, replyReferences, replySubject, signatureBlock, uniqueAddresses, type Outgoing } from './compose';
import { classifyError, createSmtpTransport } from './connect';
import { makeSnippet } from './mime';
import { folderByRole, type NewMessage } from './pipeline';
import { expungeOnly, findByMessageId, moveMessages } from './safe-imap';
import { sanitizeMailHtml } from './sanitize';

const MODES: readonly ReplyMode[] = ['new', 'reply', 'replyAll', 'forward'];
const MAX_BODY = 5_000_000;
/** Marque les brouillons déposés par Courrier : seuls ceux-là peuvent être effacés définitivement du serveur. */
const DRAFT_HEADER = 'x-courrier-draft';

interface Refused {
  addresses: string[];
  /** Première réponse du serveur. */
  reason: string;
}

export class DraftService {
  private readonly timers = new Map<Id, NodeJS.Timeout>();
  private readonly uploads = new Map<Id, Promise<void>>();
  private readonly background = new Set<Promise<unknown>>();
  private stopped = false;

  constructor(private readonly ctx: AppContext) {}

  // ───────────── Lecture ─────────────

  private find(id: Id): DraftRow | undefined {
    return prep(this.ctx.db, 'SELECT * FROM drafts WHERE id = ?').get(id) as DraftRow | undefined;
  }

  private row(id: Id): DraftRow {
    const row = this.find(id);
    if (!row) throw notFound('Brouillon');
    return row;
  }

  private remoteRow(row: DraftRow): MessageRow | undefined {
    return row.remote_message_id ? (prep(this.ctx.db, 'SELECT * FROM messages WHERE id = ?').get(row.remote_message_id) as MessageRow | undefined) : undefined;
  }

  private attachmentRows(draftId: Id): DraftAttachmentRow[] {
    return prep(this.ctx.db, 'SELECT * FROM draft_attachments WHERE draft_id = ? ORDER BY rowid').all(draftId) as DraftAttachmentRow[];
  }

  private toDraft(row: DraftRow): Draft {
    const remote = row.origin === 'remote' ? this.remoteRow(row) : undefined;
    const attachments: AttachmentMeta[] =
      row.origin === 'remote' && remote
        ? attachmentsOf(remote).map((a) => ({ ...a, id: `${row.id}.${a.id}` }))
        : this.attachmentRows(row.id).map((a) => ({ id: a.id, filename: a.filename, contentType: a.content_type, size: a.size, inline: false }));
    return {
      id: row.id,
      accountId: row.account_id,
      to: parseJson<Address[]>(row.to_json, []),
      cc: parseJson<Address[]>(row.cc_json, []),
      bcc: parseJson<Address[]>(row.bcc_json, []),
      subject: row.subject,
      bodyText: row.body_loaded ? row.body_text : (remote?.body_text ?? ''),
      ...(row.body_html ? { bodyHtml: row.body_html } : {}),
      ...(row.reply_mode ? { replyMode: row.reply_mode as ReplyMode } : {}),
      ...(row.related_message_id ? { relatedMessageId: row.related_message_id } : {}),
      ...(row.conversation_id ? { conversationId: row.conversation_id } : {}),
      attachments,
      updatedAt: row.updated_at,
      status: row.status,
      ...(row.error ? { error: row.error } : {}),
      origin: row.origin,
    };
  }

  list(): Draft[] {
    return (prep(this.ctx.db, 'SELECT * FROM drafts ORDER BY updated_at DESC, id').all() as DraftRow[]).map((r) => this.toDraft(r));
  }

  count(): number {
    return (prep(this.ctx.db, 'SELECT COUNT(*) AS n FROM drafts').get() as { n: number }).n;
  }

  /** Brouillon complet ; récupère le corps d'un brouillon distant au premier accès. */
  async get(id: Id): Promise<Draft> {
    return this.toDraft(await this.loaded(id));
  }

  private async loaded(id: Id): Promise<DraftRow> {
    const row = this.row(id);
    if (row.body_loaded || !row.remote_message_id) return row;
    const message = await this.ctx.bodies.ensure(row.remote_message_id);
    const html = message.body_html ? sanitizeMailHtml(message.body_html, { allowRemoteImages: true }).html : null;
    prep(this.ctx.db, 'UPDATE drafts SET body_text = ?, body_html = ?, body_loaded = 1 WHERE id = ?').run(message.body_text ?? '', html, id);
    return this.row(id);
  }

  /** Vue « messages » d'un brouillon, pour les listes à plat. */
  asMessage(d: Draft): MessageSummary {
    const account = this.ctx.accounts.find(d.accountId);
    const folder = folderByRole(this.ctx, d.accountId, 'drafts');
    return {
      id: d.id,
      accountId: d.accountId,
      folderId: folder?.id ?? '',
      folderRole: 'drafts',
      conversationId: d.conversationId ?? '',
      subject: d.subject,
      from: account ? { name: account.display_name, address: account.email } : { address: '' },
      to: d.to,
      cc: d.cc,
      date: d.updatedAt,
      snippet: makeSnippet(d.bodyText),
      flags: { seen: true, flagged: false, answered: false, draft: true },
      hasAttachments: d.attachments.some((a) => !a.inline),
      direction: 'out',
      labelIds: [],
    };
  }

  // ───────────── Préparation ─────────────

  async prepare(body: unknown): Promise<DraftInput> {
    const o = asObject(body);
    const mode = optEnum(o, 'mode', MODES, 'mode') ?? 'new';
    const relatedId = optString(o, 'relatedMessageId', 'message');
    if (mode === 'new' || !relatedId) {
      if (mode !== 'new') throw invalid('Message d\'origine manquant.');
      const account = this.ctx.accounts.rows().find((a) => a.enabled) ?? this.ctx.accounts.rows()[0];
      if (!account) throw invalid("Ajoutez d'abord un compte.");
      return { accountId: account.id, to: [], cc: [], bcc: [], subject: '', bodyText: signatureBlock(account.signature), replyMode: 'new' };
    }
    const m = await this.ctx.bodies.ensure(relatedId);
    const account = this.ctx.accounts.row(m.account_id);
    const self = this.ctx.accounts.selfAddresses();
    const notSelf = (a: Address): boolean => !self.has(a.address.toLowerCase());
    const from = fromOf(m);
    const originalTo = parseJson<Address[]>(m.to_json, []);
    const originalCc = parseJson<Address[]>(m.cc_json, []);
    const replyTo = parseJson<Address[]>(m.reply_to_json, []);
    // Reply-To identique à l'expéditeur : on préfère l'expéditeur, dont le nom est plus souvent renseigné.
    const sender = replyTo.length > 0 && !replyTo.some((a) => a.address.toLowerCase() === from.address.toLowerCase()) ? replyTo : [from];
    let to: Address[] = [];
    let cc: Address[] = [];
    if (mode === 'reply') {
      to = m.direction === 'out' ? originalTo.filter(notSelf) : sender;
      if (to.length === 0) to = originalTo.length ? originalTo : sender;
    } else if (mode === 'replyAll') {
      to = (m.direction === 'out' ? originalTo : [...sender, ...originalTo]).filter(notSelf);
      if (to.length === 0) to = sender;
      const inTo = new Set(to.map((a) => a.address.toLowerCase()));
      cc = originalCc.filter((a) => notSelf(a) && !inTo.has(a.address.toLowerCase()));
    }
    const quoted = quote(mode, { from, to: originalTo, cc: originalCc, subject: m.subject, date: m.date, text: m.body_text ?? '' });
    return {
      accountId: account.id,
      to: uniqueAddresses(to),
      cc: uniqueAddresses(cc),
      bcc: [],
      subject: replySubject(mode, m.subject),
      bodyText: `${signatureBlock(account.signature)}\n\n${quoted}`,
      replyMode: mode,
      relatedMessageId: relatedId,
    };
  }

  // ───────────── Écriture ─────────────

  private parseInput(body: unknown): DraftInput {
    const o = asObject(body);
    const accountId = reqString(o, 'accountId', 'compte');
    this.ctx.accounts.row(accountId);
    return {
      accountId,
      to: addressList(o, 'to', 'À'),
      cc: addressList(o, 'cc', 'Cc'),
      bcc: addressList(o, 'bcc', 'Cci'),
      subject: (optString(o, 'subject', 'objet', 2000) ?? '').replace(/[\r\n]+/g, ' '),
      bodyText: optString(o, 'bodyText', 'texte', MAX_BODY) ?? '',
      bodyHtml: optString(o, 'bodyHtml', 'texte mis en forme', MAX_BODY) || undefined,
      replyMode: optEnum(o, 'replyMode', MODES, 'mode'),
      relatedMessageId: optString(o, 'relatedMessageId', "message d'origine"),
    };
  }

  async create(body: unknown): Promise<Draft> {
    const input = this.parseInput(body);
    const { db } = this.ctx;
    const related = input.relatedMessageId
      ? (prep(db, 'SELECT * FROM messages WHERE id = ?').get(input.relatedMessageId) as MessageRow | undefined)
      : undefined;
    const isReply = !!related && input.replyMode !== 'forward' && input.replyMode !== 'new';
    const id = newId();
    const now = toIso(this.ctx.now());
    prep(
      db,
      `INSERT INTO drafts (id, account_id, to_json, cc_json, bcc_json, subject, body_text, body_html, reply_mode, related_message_id,
         conversation_id, origin, in_reply_to, refs_json, remote_dirty, updated_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'local', ?, ?, 1, ?, ?)`,
    ).run(
      id, input.accountId, JSON.stringify(input.to), JSON.stringify(input.cc), JSON.stringify(input.bcc), input.subject, input.bodyText,
      input.bodyHtml ?? null, input.replyMode ?? 'new', related?.id ?? null, isReply ? related.conversation_id : null,
      isReply ? related.message_id : null,
      JSON.stringify(isReply ? replyReferences({ message_id: related.message_id, in_reply_to: related.in_reply_to, refs: parseJson<string[]>(related.refs_json, []) }) : []),
      now, now,
    );
    // Transférer un message, c'est aussi transférer ses pièces jointes.
    if (related && input.replyMode === 'forward') {
      try {
        for (const a of attachmentsOf(related).filter((x) => !x.inline)) {
          const file = await this.ctx.bodies.attachment(related.id, a.id);
          this.copyAttachment(id, newId(), a, file.path);
        }
      } catch (err) {
        this.deleteLocal(id);
        throw err;
      }
    }
    return this.changed(id);
  }

  async update(id: Id, body: unknown): Promise<Draft> {
    const input = this.parseInput(body);
    await this.adopt(id);
    const row = this.row(id);
    if (row.status === 'sending') throw conflict("Ce brouillon est en cours d'envoi.");
    prep(
      this.ctx.db,
      `UPDATE drafts SET account_id = ?, to_json = ?, cc_json = ?, bcc_json = ?, subject = ?, body_text = ?, body_html = ?,
         reply_mode = COALESCE(?, reply_mode), status = 'draft', error = NULL, remote_dirty = 1, updated_at = ? WHERE id = ?`,
    ).run(
      input.accountId, JSON.stringify(input.to), JSON.stringify(input.cc), JSON.stringify(input.bcc), input.subject, input.bodyText,
      input.bodyHtml ?? null, input.replyMode ?? null, toIso(this.ctx.now()), id,
    );
    return this.changed(id);
  }

  async remove(id: Id): Promise<void> {
    const row = this.row(id);
    if (row.status === 'sending') throw conflict("Ce brouillon est en cours d'envoi.");
    const remote = this.remoteRow(row);
    if (row.origin === 'remote' && remote) {
      // Il n'existe que là-bas : s'il ne peut pas y être supprimé, on le dit.
      await this.deleteRemote(remote, id);
      this.deleteLocal(id);
      return;
    }
    await this.uploads.get(id)?.catch(() => {});
    const latest = this.find(id);
    const copy = latest ? this.remoteRow(latest) : undefined;
    this.deleteLocal(id);
    if (copy) this.inBackground(this.deleteRemote(copy, id), 'copie distante du brouillon non supprimée');
  }

  /** Supprime un brouillon de la base (et ses fichiers), sans toucher au serveur. */
  deleteLocal(id: Id): void {
    const row = this.find(id);
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    if (!row) return;
    prep(this.ctx.db, 'INSERT OR IGNORE INTO draft_tombstones (draft_id, created_at) VALUES (?, ?)').run(id, toIso(this.ctx.now()));
    prep(this.ctx.db, 'DELETE FROM drafts WHERE id = ?').run(id);
    removeQuietly(this.dir(id));
    this.ctx.bus.publish({ type: 'draft.removed', id });
    this.announceConversation(row.conversation_id);
  }

  private announceConversation(conversationId: Id | null): void {
    const summary = conversationId ? this.ctx.conversations.summary(conversationId) : null;
    if (summary) this.ctx.bus.publish({ type: 'conversation.updated', conversation: summary });
    this.ctx.overview.schedule();
  }

  private publish(id: Id): Draft {
    const draft = this.toDraft(this.row(id));
    this.ctx.bus.publish({ type: 'draft.updated', draft });
    return draft;
  }

  private changed(id: Id): Draft {
    const draft = this.publish(id);
    this.announceConversation(draft.conversationId ?? null);
    this.scheduleUpload(id);
    return draft;
  }

  // ───────────── Pièces jointes ─────────────

  private dir(draftId: Id): string {
    return path.join(this.ctx.config.dataDir, 'attachments', draftId);
  }

  private copyAttachment(draftId: Id, id: Id, meta: Pick<AttachmentMeta, 'filename' | 'contentType'>, source: string): void {
    fs.mkdirSync(this.dir(draftId), { recursive: true });
    const file = path.join(this.dir(draftId), id.replace(/[^\w.-]/g, '_'));
    fs.copyFileSync(source, file);
    prep(this.ctx.db, 'INSERT OR REPLACE INTO draft_attachments (id, draft_id, filename, content_type, size, path) VALUES (?, ?, ?, ?, ?, ?)').run(
      id, draftId, meta.filename, meta.contentType, fs.statSync(file).size, file,
    );
  }

  /** Rend modifiable un brouillon distant : corps et pièces jointes rapatriés, origine locale. */
  private async adopt(id: Id): Promise<void> {
    const row = await this.loaded(id);
    if (row.origin !== 'remote') return;
    const remote = this.remoteRow(row);
    if (remote) {
      for (const a of attachmentsOf(remote)) {
        const file = await this.ctx.bodies.attachment(remote.id, a.id);
        this.copyAttachment(id, `${id}.${a.id}`, a, file.path);
      }
    }
    prep(this.ctx.db, "UPDATE drafts SET origin = 'local', remote_dirty = 1 WHERE id = ?").run(id);
  }

  async addAttachment(id: Id, upload: { filename: string; contentType: string; stream: Readable & { truncated?: boolean } }): Promise<AttachmentMeta> {
    await this.adopt(id);
    if (this.row(id).status === 'sending') throw conflict("Ce brouillon est en cours d'envoi.");
    const attachmentId = newId();
    fs.mkdirSync(this.dir(id), { recursive: true });
    const file = path.join(this.dir(id), attachmentId);
    try {
      await streamPipeline(upload.stream, fs.createWriteStream(file));
      if (upload.stream.truncated) throw invalid('Pièce jointe trop volumineuse.');
      const size = fs.statSync(file).size;
      const filename = path.basename(upload.filename.replace(/[\r\n\u0000]+/g, ' ')).slice(0, 200) || 'piece-jointe';
      prep(this.ctx.db, 'INSERT INTO draft_attachments (id, draft_id, filename, content_type, size, path) VALUES (?, ?, ?, ?, ?, ?)').run(
        attachmentId, id, filename, upload.contentType, size, file,
      );
      prep(this.ctx.db, 'UPDATE drafts SET remote_dirty = 1, updated_at = ? WHERE id = ?').run(toIso(this.ctx.now()), id);
      this.changed(id);
      return { id: attachmentId, filename, contentType: upload.contentType, size, inline: false };
    } catch (err) {
      removeQuietly(file);
      throw err;
    }
  }

  async removeAttachment(id: Id, attachmentId: string): Promise<void> {
    await this.adopt(id);
    if (this.row(id).status === 'sending') throw conflict("Ce brouillon est en cours d'envoi.");
    const row = this.attachmentRows(id).find((a) => a.id === attachmentId);
    if (!row) throw notFound('Pièce jointe');
    prep(this.ctx.db, 'DELETE FROM draft_attachments WHERE id = ?').run(attachmentId);
    prep(this.ctx.db, 'UPDATE drafts SET remote_dirty = 1, updated_at = ? WHERE id = ?').run(toIso(this.ctx.now()), id);
    removeQuietly(row.path);
    this.changed(id);
  }

  // ───────────── Copie distante ─────────────

  private scheduleUpload(id: Id): void {
    clearTimeout(this.timers.get(id));
    if (this.stopped) return;
    this.timers.set(
      id,
      setTimeout(() => {
        this.timers.delete(id);
        this.inBackground(this.upload(id), 'brouillon non déposé sur le serveur (nouvel essai à la prochaine synchro)');
      }, this.ctx.config.tuning.draftUploadDelayMs),
    );
  }

  /** Reprend les dépôts en échec ; appelé après chaque synchro complète du compte. */
  flushDirty(accountId: Id): void {
    const rows = prep(this.ctx.db, "SELECT id FROM drafts WHERE account_id = ? AND remote_dirty = 1 AND origin = 'local' AND status = 'draft'").all(accountId) as Array<{ id: Id }>;
    for (const r of rows) if (!this.timers.has(r.id) && !this.uploads.has(r.id)) this.scheduleUpload(r.id);
  }

  private upload(id: Id): Promise<void> {
    const running = this.uploads.get(id);
    const task = (running ?? Promise.resolve())
      .catch(() => {})
      .then(() => this.uploadNow(id))
      .finally(() => {
        if (this.uploads.get(id) === task) this.uploads.delete(id);
      });
    this.uploads.set(id, task);
    return task;
  }

  private async uploadNow(id: Id): Promise<void> {
    const row = this.find(id);
    if (!row || row.origin !== 'local' || row.status !== 'draft' || !row.remote_dirty) return;
    const account = this.ctx.accounts.find(row.account_id);
    if (!account?.enabled) return;
    const previous = this.remoteRow(row);
    const raw = await buildMime({ ...this.outgoing(row, account, newMessageId(account.email)), headers: { 'X-Courrier-Draft': id } }, { keepBcc: true });
    const folder = folderByRole(this.ctx, account.id, 'drafts') ?? (await this.ctx.sync.ensureRoleFolder(account.id, 'drafts'));
    const done = await this.ctx.sync.run(account.id, (client) => client.append(folder.path, raw, ['\\Draft', '\\Seen'], new Date(row.updated_at)));
    if (!done) throw upstream('Le serveur a refusé le brouillon.');
    const { db } = this.ctx;
    // Modifié pendant le dépôt : la version suivante est déjà programmée, le drapeau reste levé.
    prep(db, 'UPDATE drafts SET remote_dirty = 0 WHERE id = ? AND updated_at = ?').run(id, row.updated_at);
    if (previous) {
      prep(db, 'UPDATE drafts SET remote_message_id = NULL WHERE id = ? AND remote_message_id = ?').run(id, previous.id);
      await this.deleteRemote(previous, id).catch((err: unknown) => this.ctx.log.warn({ err: errorMessage(err) }, 'ancienne version du brouillon non supprimée'));
    }
    if (!this.find(id)) {
      // Supprimé ou envoyé entre-temps : la copie que l'on vient de déposer est de trop.
      // Sans UID annoncé, la synchro la retrouvera et l'écartera (draft_tombstones).
      if (done.uid) await this.discardRemote({ accountId: account.id, folder, draftId: id, resolve: async () => done.uid as number });
      else this.ctx.sync.request(account.id);
      return;
    }
    // La synchro du dossier Brouillons reliera la nouvelle copie (en-tête X-Courrier-Draft).
    this.ctx.sync.request(account.id);
  }

  /** Retire un brouillon du serveur (version remplacée, envoyée ou jetée) puis de la base. */
  private async deleteRemote({ id }: Pick<MessageRow, 'id'>, draftId: Id): Promise<void> {
    const message = prep(this.ctx.db, 'SELECT * FROM messages WHERE id = ?').get(id) as MessageRow | undefined;
    if (!message) return;
    await this.discardRemote({
      accountId: message.account_id,
      folder: this.ctx.accounts.folderRow(message.folder_id),
      draftId,
      resolve: (client) => this.ctx.bodies.resolveUid(client, message).catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 404) return null; // Déjà absent.
        throw err;
      }),
    });
    this.ctx.pipeline.remove([message.id], { keepLocalDrafts: true });
  }

  /**
   * Seule une copie déposée par Courrier (en-tête X-Courrier-Draft de ce brouillon, relu sur le serveur) est effacée pour de bon.
   * Un brouillon écrit dans un autre logiciel part à la corbeille : son texte d'origine reste récupérable.
   */
  private async discardRemote(target: { accountId: Id; folder: FolderRow; draftId: Id; resolve: (client: ImapFlow) => Promise<number | null> }): Promise<void> {
    const { sync } = this.ctx;
    const { accountId, folder, draftId } = target;
    type Outcome = { done: true } | { done: false; ours: boolean };
    const attempt = (trash: FolderRow | undefined): Promise<Outcome & { trashUid?: number }> =>
      sync.withMailbox(accountId, folder.path, {}, async (client) => {
        const uid = await target.resolve(client);
        const head = uid ? await client.fetchOne(String(uid), { uid: true, headers: [DRAFT_HEADER] }, { uid: true }) : false;
        if (!uid || !head) return { done: true };
        const ours = new RegExp(`^${DRAFT_HEADER}:\\s*(\\S+)`, 'im').exec(head.headers?.toString('latin1') ?? '')?.[1] === draftId;
        // Gmail garde dans « Tous les messages » ce qu'on efface d'un dossier : tout passe par sa corbeille.
        const gmail = client.capabilities.has('X-GM-EXT-1');
        if (ours && !gmail) {
          await expungeOnly(client, [uid]);
          return { done: true };
        }
        if (!trash) return { done: false, ours };
        const moved = await moveMessages(client, [uid], trash.path);
        if (moved.error) throw moved.error;
        const trashUid = ours ? moved.uidMap.get(uid) : undefined;
        return { done: true, ...(trashUid ? { trashUid } : {}) };
      });
    let trash = folderByRole(this.ctx, accountId, 'trash');
    let outcome = await attempt(trash);
    if (!outcome.done) {
      trash = await sync.ensureRoleFolder(accountId, 'trash');
      outcome = await attempt(trash);
    }
    if (outcome.trashUid && trash) {
      const uid = outcome.trashUid;
      await sync.withMailbox(accountId, trash.path, { uidValidity: null }, async (client) => {
        const head = await client.fetchOne(String(uid), { uid: true, headers: [DRAFT_HEADER] }, { uid: true });
        if (head && (head.headers?.toString('latin1') ?? '').includes(draftId)) await expungeOnly(client, [uid]);
      });
    }
  }

  /** Appelé dans la transaction d'ingestion pour chaque message du dossier Brouillons. */
  onRemoteDraftIngested(messageId: Id, courrierDraftId: string | null): void {
    const { db } = this.ctx;
    const own = courrierDraftId ? this.find(courrierDraftId) : undefined;
    if (own && own.origin === 'local') {
      const previous = this.remoteRow(own);
      prep(db, 'UPDATE drafts SET remote_message_id = ? WHERE id = ?').run(messageId, own.id);
      if (previous && previous.id !== messageId) {
        setImmediate(() => this.inBackground(this.deleteRemote(previous, own.id), 'ancienne version du brouillon non supprimée'));
      }
      return;
    }
    const m = prep(db, 'SELECT * FROM messages WHERE id = ?').get(messageId) as MessageRow | undefined;
    if (!m) return;
    if (courrierDraftId && prep(db, 'SELECT 1 FROM draft_tombstones WHERE draft_id = ?').get(courrierDraftId)) {
      // Envoyé ou jeté avant que la synchro n'ait relié sa copie distante : celle-ci n'a plus lieu d'être.
      setImmediate(() => this.inBackground(this.deleteRemote(m, courrierDraftId), 'copie distante du brouillon non supprimée'));
      return;
    }
    const refs = parseJson<string[]>(m.refs_json, []);
    const parent = m.in_reply_to ?? refs[refs.length - 1] ?? null;
    const related = parent
      ? (prep(db, 'SELECT id, conversation_id FROM messages WHERE message_id = ? AND conversation_id IS NOT NULL LIMIT 1').get(parent) as { id: Id; conversation_id: Id } | undefined)
      : undefined;
    prep(
      db,
      `INSERT INTO drafts (id, account_id, to_json, cc_json, bcc_json, subject, reply_mode, related_message_id, conversation_id, origin,
         remote_message_id, in_reply_to, refs_json, body_loaded, updated_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'remote', ?, ?, ?, 0, ?, ?)`,
    ).run(
      newId(), m.account_id, m.to_json, m.cc_json, m.bcc_json, m.subject, related ? 'reply' : 'new', related?.id ?? null, related?.conversation_id ?? null,
      m.id, m.in_reply_to, m.refs_json, m.date, m.date,
    );
  }

  /** Après validation : diffuse les brouillons rattachés à ces messages. */
  announceRemote(messageIds: Id[]): void {
    for (const id of messageIds) {
      const row = prep(this.ctx.db, 'SELECT * FROM drafts WHERE remote_message_id = ?').get(id) as DraftRow | undefined;
      if (!row) continue;
      this.publish(row.id);
      this.announceConversation(row.conversation_id);
    }
  }

  /** Dans la transaction de suppression d'un message. Renvoie le brouillon supprimé avec lui, s'il y a lieu. */
  onRemoteDraftRemoved(messageId: Id, keepLocal: boolean): Id | null {
    const { db } = this.ctx;
    const row = prep(db, 'SELECT * FROM drafts WHERE remote_message_id = ?').get(messageId) as DraftRow | undefined;
    if (!row) return null;
    const untouched = !row.remote_dirty && row.status === 'draft' && !this.timers.has(row.id);
    if (row.origin === 'remote' || (!keepLocal && untouched)) {
      // Disparu du serveur : supprimé, repris ou envoyé depuis un autre logiciel.
      prep(db, 'DELETE FROM drafts WHERE id = ?').run(row.id);
      removeQuietly(this.dir(row.id));
      return row.id;
    }
    prep(db, 'UPDATE drafts SET remote_message_id = NULL WHERE id = ?').run(row.id);
    return null;
  }

  // ───────────── Envoi ─────────────

  private outgoing(row: DraftRow, account: AccountRow, messageId: string): Outgoing {
    return {
      from: { name: account.display_name, address: account.email },
      to: parseJson<Address[]>(row.to_json, []),
      cc: parseJson<Address[]>(row.cc_json, []),
      bcc: parseJson<Address[]>(row.bcc_json, []),
      subject: row.subject,
      text: row.body_text,
      html: row.body_html,
      messageId,
      inReplyTo: row.in_reply_to,
      references: parseJson<string[]>(row.refs_json, []),
      date: new Date(this.ctx.now()),
      attachments: this.attachmentRows(row.id).map((a) => ({ filename: a.filename, contentType: a.content_type, path: a.path })),
    };
  }

  /** Répond quand le serveur SMTP a accepté le message ; copie, drapeau et ménage suivent en arrière-plan. */
  async send(id: Id): Promise<void> {
    await this.adopt(id);
    const { db } = this.ctx;
    const row = this.row(id);
    if (row.status === 'sending') throw conflict("Ce message est déjà en cours d'envoi.");
    const account = this.ctx.accounts.row(row.account_id);
    if (!account.enabled) throw invalid('Ce compte est désactivé.');
    const mail = this.outgoing(row, account, newMessageId(account.email));
    const recipients = uniqueAddresses([...mail.to, ...mail.cc, ...mail.bcc]);
    if (recipients.length === 0) throw invalid('Ajoutez au moins un destinataire.');
    const wrong = recipients.filter((a) => !isEmail(a.address));
    if (wrong.length) throw invalid(`Adresse invalide : ${wrong.map((a) => a.address).join(', ')}`);

    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    const claimed = prep(db, "UPDATE drafts SET status = 'sending', error = NULL WHERE id = ? AND status <> 'sending'").run(id);
    if (claimed.changes === 0) throw conflict("Ce message est déjà en cours d'envoi.");
    this.publish(id);

    let copy: Buffer;
    let refused: Refused = { addresses: [], reason: '' };
    // Vrai dès que le message entier est parti : sans réponse ensuite, impossible de savoir s'il a été accepté.
    let handedOver = false;
    const transport = createSmtpTransport(this.ctx.accounts.smtpEndpoint(account), this.ctx.accounts.credentials(account), this.ctx.config.tuning.connectTimeoutMs);
    try {
      const raw = await buildMime(mail, { keepBcc: false });
      copy = await buildMime(this.outgoing(row, account, mail.messageId), { keepBcc: true });
      const stream = Readable.from([raw]);
      stream.on('end', () => {
        handedOver = true;
      });
      const info = (await transport.sendMail({ envelope: { from: account.email, to: recipients.map((a) => a.address) }, raw: stream })) as {
        rejected?: unknown[];
        rejectedErrors?: Array<{ response?: string }>;
      };
      refused = { addresses: (info.rejected ?? []).map(String), reason: String(info.rejectedErrors?.[0]?.response ?? '').slice(0, 300) };
    } catch (err) {
      const known = classifyError(err, this.ctx.accounts.smtpEndpoint(account));
      const e = err as { responseCode?: number; response?: string };
      const message = handedOver && typeof e.responseCode !== 'number'
        ? "Le serveur n'a pas confirmé l'envoi : le message est peut-être déjà parti. Vérifiez auprès du destinataire (ou dans « Envoyés ») avant de renvoyer."
        : known.code !== 'auth' && typeof e.responseCode === 'number'
          ? `Le serveur a refusé le message : ${String(e.response ?? '').slice(0, 300)}`
          : known.message;
      prep(db, "UPDATE drafts SET status = 'error', error = ? WHERE id = ?").run(message, id);
      this.publish(id);
      throw upstream(message);
    } finally {
      transport.close();
    }
    // Accepté : à partir d'ici, plus rien ne doit faire croire à un échec.
    try {
      this.finishSend(row, account, mail, copy, refused);
    } catch (err) {
      this.ctx.log.error({ err: errorMessage(err) }, "message envoyé, mais suites de l'envoi incomplètes");
      this.deleteLocal(id);
    }
  }

  private finishSend(row: DraftRow, account: AccountRow, mail: Outgoing, copy: Buffer, refused: Refused): void {
    const { db, pipeline, accounts, bus } = this.ctx;
    const remote = this.remoteRow(this.row(row.id));
    const attachments = this.attachmentRows(row.id);

    // 1. Le message apparaît aussitôt dans sa conversation, avec un UID provisoire.
    const folder = folderByRole(this.ctx, account.id, 'sent');
    let sentId: Id | null = null;
    if (folder) {
      const text = mail.text;
      const message: NewMessage = {
        uid: 0,
        messageId: mail.messageId,
        inReplyTo: mail.inReplyTo,
        refs: mail.references,
        subject: mail.subject,
        from: mail.from,
        to: mail.to,
        cc: mail.cc,
        bcc: mail.bcc,
        replyTo: [],
        date: toIso(mail.date),
        size: copy.length,
        seen: true,
        flagged: false,
        answered: false,
        draft: false,
        parts: { text: [], html: [] },
        // Numéros des parties tels que Nodemailer les produit : 1 = corps, puis les pièces jointes.
        attachments: attachments.map((a, i) => ({ id: String(i + 2), filename: a.filename, contentType: a.content_type, size: a.size, inline: false })),
        hasAttachments: attachments.length > 0,
        gmMsgid: null,
        gmThrid: null,
        courrierDraftId: null,
        snippet: makeSnippet(text),
      };
      sentId = pipeline.insertSent(message, folder, text, mail.html);
    }

    // 2. Drapeau « répondu » sur l'original.
    const related = row.related_message_id && row.reply_mode !== 'forward' ? this.ctx.messages.listRow(row.related_message_id) : undefined;
    if (related && !related.answered) {
      pipeline.change([related.id], 'flags', () => {
        prep(db, 'UPDATE messages SET answered = 1 WHERE id = ?').run(related.id);
      });
      const source = accounts.folderRow(related.folder_id);
      this.inBackground(
        this.ctx.sync.withMailbox(related.account_id, source.path, {}, async (client) => {
          await client.messageFlagsAdd([await this.ctx.bodies.resolveUid(client, related)], ['\\Answered'], { uid: true });
        }),
        'drapeau « répondu » non posé sur le serveur',
      );
    }

    // 3. Copie dans Envoyés, sauf si le fournisseur s'en charge.
    this.inBackground(this.storeSentCopy(account, sentId, copy, mail.messageId), "copie dans « Envoyés » impossible : le message n'y figure que dans Courrier");

    // 4. Le brouillon a vécu, ici et sur le serveur.
    if (refused.addresses.length) this.keepForRefused(row.id, mail, refused);
    else this.deleteLocal(row.id);
    if (remote) this.inBackground(this.deleteRemote(remote, row.id), 'copie distante du brouillon non supprimée');

    bus.emitInternal({
      type: 'message.sent',
      accountId: account.id,
      draftId: row.id,
      internetMessageId: mail.messageId,
      ...(sentId ? { messageId: sentId } : {}),
    });
  }

  /** Parti pour les uns, refusé pour les autres : le brouillon reste, adressé aux seuls refusés, pour ne rien renvoyer deux fois. */
  private keepForRefused(id: Id, mail: Outgoing, refused: Refused): void {
    const lost = new Set(refused.addresses.map((a) => a.toLowerCase()));
    const only = (list: Address[]): string => JSON.stringify(list.filter((a) => lost.has(a.address.toLowerCase())));
    const error = `Message envoyé, sauf à ${refused.addresses.join(', ')} : adresse refusée par le serveur${refused.reason ? ` (${refused.reason})` : ''}. Ce brouillon ne vise plus que les adresses refusées.`;
    prep(this.ctx.db, "UPDATE drafts SET to_json = ?, cc_json = ?, bcc_json = ?, status = 'error', error = ?, updated_at = ? WHERE id = ?").run(
      only(mail.to), only(mail.cc), only(mail.bcc), error, toIso(this.ctx.now()), id,
    );
    this.publish(id);
    this.ctx.overview.schedule();
  }

  private async storeSentCopy(account: AccountRow, sentId: Id | null, raw: Buffer, messageId: string): Promise<void> {
    if (!this.ctx.accounts.needsSentCopy(account)) {
      this.ctx.sync.request(account.id);
      return;
    }
    let lastError: unknown;
    for (const delay of [0, 5_000, 60_000]) {
      if (delay) await sleep(delay);
      if (this.stopped) return;
      try {
        const folder = folderByRole(this.ctx, account.id, 'sent') ?? (await this.ctx.sync.ensureRoleFolder(account.id, 'sent'));
        // Essai précédent coupé en route : la copie est peut-être déjà rangée.
        if (delay && (await this.ctx.sync.withMailbox(account.id, folder.path, { readOnly: true }, (client) => findByMessageId(client, messageId))).length) {
          this.ctx.sync.request(account.id);
          return;
        }
        const done = await this.ctx.sync.run(account.id, (client) => client.append(folder.path, raw, ['\\Seen']));
        if (!done) throw upstream('Le serveur a refusé la copie.');
        const { db } = this.ctx;
        if (sentId && done.uid && !prep(db, 'SELECT 1 FROM messages WHERE folder_id = ? AND uid = ?').get(folder.id, done.uid)) {
          prep(db, 'UPDATE messages SET uid = ? WHERE id = ? AND uid < 0').run(done.uid, sentId);
        }
        this.ctx.sync.request(account.id);
        return;
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError;
  }

  // ───────────── Vie du service ─────────────

  private inBackground(task: Promise<unknown>, warning: string): void {
    const tracked = task
      .catch((err: unknown) => {
        if (!this.stopped) this.ctx.log.warn({ err: errorMessage(err), ...(err instanceof ApiError ? { code: err.code } : {}) }, warning);
      })
      .finally(() => this.background.delete(tracked));
    this.background.add(tracked);
  }

  /** Attend la fin des travaux en arrière-plan (tests, arrêt propre). */
  async idle(): Promise<void> {
    while (this.background.size) await Promise.all([...this.background]);
  }

  /** Au démarrage : un envoi interrompu par l'arrêt du serveur ne doit pas rester « en cours ». */
  recover(): void {
    prep(this.ctx.db, "UPDATE drafts SET status = 'error', error = ? WHERE status = 'sending'").run(
      "Envoi interrompu par l'arrêt du serveur : vérifiez dans « Envoyés » avant de renvoyer.",
    );
    // Pièces jointes de brouillons disparus, que l'on n'avait pas pu effacer sur le moment.
    const root = path.join(this.ctx.config.dataDir, 'attachments');
    if (fs.existsSync(root)) for (const id of fs.readdirSync(root)) if (!this.find(id)) removeQuietly(path.join(root, id));
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }
}
