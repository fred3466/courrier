/** Corps complets et pièces jointes, récupérés à la demande puis mis en cache. */
import fs from 'node:fs';
import path from 'node:path';
import { pipeline as streamPipeline } from 'node:stream/promises';
import type { ImapFlow } from 'imapflow';
import type { AttachmentMeta, Id } from '@courrier/shared';
import type { AppContext } from '../context';
import { prep } from '../db/index';
import { attachmentsOf, bodyPartsOf, type FolderRow, type MessageRow } from '../db/rows';
import { ApiError, notFound } from '../errors';
import { errorMessage, newId } from '../util';
import { decodePart, htmlToText, makeSnippet } from './mime';

const MAX_BODY_BYTES = 6 * 1024 * 1024;
const LARGE_ATTACHMENT_BYTES = 1024 * 1024;
const CACHE_TTL_MS = 30 * 86_400_000;

export interface AttachmentFile {
  path: string;
  meta: AttachmentMeta;
}

export class BodyService {
  private readonly inFlight = new Map<Id, Promise<void>>();
  private readonly downloads = new Map<string, Promise<AttachmentFile>>();
  private readonly cacheDir: string;

  constructor(private readonly ctx: AppContext) {
    this.cacheDir = path.join(ctx.config.dataDir, 'cache', 'attachments');
  }

  private row(id: Id): MessageRow {
    const row = prep(this.ctx.db, 'SELECT * FROM messages WHERE id = ?').get(id) as MessageRow | undefined;
    if (!row) throw notFound('Message');
    return row;
  }

  private folder(row: MessageRow): FolderRow {
    return this.ctx.accounts.folderRow(row.folder_id);
  }

  /** UID réel d'un message dans le dossier ouvert ; retrouve par Message-ID ceux dont l'UID est encore provisoire. */
  async resolveUid(client: ImapFlow, row: Pick<MessageRow, 'id' | 'uid' | 'message_id' | 'folder_id'>): Promise<number> {
    if (row.uid > 0) return row.uid;
    if (row.message_id) {
      const found = await client.search({ header: { 'message-id': row.message_id } }, { uid: true });
      const uid = Array.isArray(found) ? found[found.length - 1] : undefined;
      if (uid) {
        if (!prep(this.ctx.db, 'SELECT 1 FROM messages WHERE folder_id = ? AND uid = ?').get(row.folder_id, uid)) {
          prep(this.ctx.db, 'UPDATE messages SET uid = ? WHERE id = ?').run(uid, row.id);
        }
        return uid;
      }
    }
    throw new ApiError(404, 'not_found', "Ce message n'est plus dans ce dossier sur le serveur.");
  }

  /** Garantit que le corps complet est en base ; renvoie la ligne à jour. */
  async ensure(id: Id): Promise<MessageRow> {
    const row = this.row(id);
    if (row.body_fetched) return row;
    let task = this.inFlight.get(id);
    if (!task) {
      task = this.fetchBody(row).finally(() => this.inFlight.delete(id));
      this.inFlight.set(id, task);
    }
    await task;
    return this.row(id);
  }

  private async fetchBody(row: MessageRow): Promise<void> {
    const parts = bodyPartsOf(row);
    const wanted = [...parts.text, ...parts.html];
    const data = new Map<string, Buffer>();
    if (wanted.length > 0) {
      const folder = this.folder(row);
      await this.ctx.sync.withMailbox(row.account_id, folder.path, { readOnly: true }, async (client) => {
        const uid = await this.resolveUid(client, row);
        const message = await client.fetchOne(
          String(uid),
          { uid: true, bodyParts: wanted.map((p) => ({ key: p.part, start: 0, maxLength: MAX_BODY_BYTES })) },
          { uid: true },
        );
        if (!message) {
          this.ctx.sync.request(row.account_id);
          throw new ApiError(404, 'not_found', "Ce message n'existe plus sur le serveur.");
        }
        for (const p of wanted) {
          const buf = message.bodyParts?.get(p.part.toLowerCase());
          if (buf) data.set(p.part, buf);
        }
      });
    }
    const join = (list: typeof wanted): string =>
      list
        .map((p) => {
          const buf = data.get(p.part);
          return buf ? decodePart(buf, p) : '';
        })
        .filter((t) => t.trim() !== '')
        .join('\n');
    const html = join(parts.html) || null;
    const text = join(parts.text) || (html ? htmlToText(html) : '');
    const firstTime = !row.preview_done || row.body_text === null;
    const snippet = row.snippet || makeSnippet(text);
    const save = (): void => {
      prep(this.ctx.db, 'UPDATE messages SET body_text = ?, body_html = ?, body_fetched = 1, preview_done = 1, snippet = ? WHERE id = ?').run(text, html, snippet, row.id);
    };
    // Texte enfin connu : l'organisateur peut réévaluer l'aperçu, les règles sur le contenu, l'index.
    if (firstTime || snippet !== row.snippet || text !== row.body_text) this.ctx.pipeline.change([row.id], 'text', save);
    else save();
  }

  private cachePath(messageId: Id, partId: string): string {
    return path.join(this.cacheDir, messageId, partId.replace(/[^0-9.]/g, '_'));
  }

  /** Fichier local d'une pièce jointe, téléchargé si besoin. */
  async attachment(messageId: Id, attachmentId: string): Promise<AttachmentFile> {
    const row = this.row(messageId);
    const meta = attachmentsOf(row).find((a) => a.id === attachmentId);
    if (!meta) throw notFound('Pièce jointe');
    const file = this.cachePath(messageId, attachmentId);
    if (fs.existsSync(file)) return { path: file, meta };
    const key = `${messageId}/${attachmentId}`;
    let task = this.downloads.get(key);
    if (!task) {
      task = this.download(row, meta, file).finally(() => this.downloads.delete(key));
      this.downloads.set(key, task);
    }
    return task;
  }

  private async download(row: MessageRow, meta: AttachmentMeta, file: string): Promise<AttachmentFile> {
    const folder = this.folder(row);
    await this.ctx.sync.withMailbox(
      row.account_id,
      folder.path,
      { readOnly: true, dedicated: meta.size > LARGE_ATTACHMENT_BYTES },
      async (client) => {
        const uid = await this.resolveUid(client, row);
        const res = await client.download(String(uid), meta.id, { uid: true });
        if (!res.content) throw new ApiError(404, 'not_found', "Cette pièce jointe n'existe plus sur le serveur.");
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.${newId()}.tmp`;
        try {
          await streamPipeline(res.content, fs.createWriteStream(tmp));
          fs.renameSync(tmp, file);
        } finally {
          fs.rmSync(tmp, { force: true });
        }
      },
    );
    return { path: file, meta };
  }

  /** Oublie le cache de messages supprimés. */
  forget(messageIds: Id[]): void {
    if (!fs.existsSync(this.cacheDir)) return;
    for (const id of messageIds) {
      try {
        fs.rmSync(path.join(this.cacheDir, id), { recursive: true, force: true });
      } catch (err) {
        this.ctx.log.warn({ err: errorMessage(err) }, 'cache de pièce jointe non supprimé');
      }
    }
  }

  /** Purge les fichiers du cache inutilisés depuis un mois. */
  purgeCache(now = Date.now()): void {
    if (!fs.existsSync(this.cacheDir)) return;
    for (const dir of fs.readdirSync(this.cacheDir)) {
      const full = path.join(this.cacheDir, dir);
      try {
        const files = fs.readdirSync(full).map((f) => fs.statSync(path.join(full, f)));
        if (files.every((s) => now - Math.max(s.mtimeMs, s.atimeMs) > CACHE_TTL_MS)) fs.rmSync(full, { recursive: true, force: true });
      } catch {
        // Entrée illisible : sans gravité.
      }
    }
  }
}
