/** Listes à plat unifiées et lecture d'un message. */
import fs from 'node:fs';
import { type Address, type Id, type MessageDetail, type MessageSummary, type Page } from '@courrier/shared';
import type { AppContext } from '../context';
import { prep } from '../db/index';
import { attachmentsOf, MESSAGE_LIST_COLUMNS, toMessageSummary, type MessageListRow, type MessageRow } from '../db/rows';
import { ApiError, invalid, notFound } from '../errors';
import { loadMessageLabels } from '../organizer/labels';
import { clampLimit, decodeCursor, encodeCursor, errorMessage, parseJson } from '../util';
import { htmlToText } from './mime';
import { sanitizeMailHtml } from './sanitize';

export interface MessageListQuery {
  view: string;
  accountId?: string;
  q?: string;
  cursor?: string;
  limit?: unknown;
}

const RANK = (alias: string): string =>
  `CASE ${alias}.role WHEN 'inbox' THEN 0 WHEN 'archive' THEN 1 WHEN 'other' THEN 2 WHEN 'all' THEN 3 WHEN 'sent' THEN 4 ELSE 5 END`;

const VIEWS: Record<string, string> = {
  inbox: "f.role = 'inbox'",
  sent: "f.role = 'sent'",
  // Une seule copie par Message-ID : celle que montrerait la conversation.
  all: `f.role NOT IN ('trash', 'spam', 'drafts') AND (m.message_id IS NULL OR NOT EXISTS (
          SELECT 1 FROM messages o JOIN folders fo ON fo.id = o.folder_id
          WHERE o.message_id = m.message_id AND o.id <> m.id AND fo.role NOT IN ('trash', 'spam', 'drafts')
            AND (${RANK('fo')} < ${RANK('f')} OR (${RANK('fo')} = ${RANK('f')} AND o.id < m.id))))`,
};

/** Images incluses intégrées au HTML : l'iframe isolé n'a pas le cookie de session pour les demander. */
const MAX_INLINE_IMAGE = 1024 * 1024;
const MAX_INLINE_TOTAL = 5 * 1024 * 1024;

export class MessageService {
  /** Recherche à plat : identifiants de messages. Même remarque que `ConversationService.search`. */
  search: (q: string) => Id[] = (q) => {
    const like = `%${q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    return (
      prep(
        this.ctx.db,
        `SELECT id FROM messages WHERE subject LIKE @like ESCAPE '\\' OR from_name LIKE @like ESCAPE '\\' OR from_addr LIKE @like ESCAPE '\\'
           OR to_json LIKE @like ESCAPE '\\' OR body_text LIKE @like ESCAPE '\\' ORDER BY date DESC LIMIT 5000`,
      ).all({ like }) as Array<{ id: Id }>
    ).map((r) => r.id);
  };

  constructor(private readonly ctx: AppContext) {}

  listRow(id: Id): MessageListRow | undefined {
    return prep(this.ctx.db, `SELECT ${MESSAGE_LIST_COLUMNS} FROM messages m JOIN folders f ON f.id = m.folder_id WHERE m.id = ?`).get(id) as MessageListRow | undefined;
  }

  summary(id: Id): MessageSummary | null {
    const row = this.listRow(id);
    return row ? toMessageSummary(row, loadMessageLabels(this.ctx.db, [id]).get(id) ?? []) : null;
  }

  summaries(rows: MessageListRow[]): MessageSummary[] {
    const labels = loadMessageLabels(this.ctx.db, rows.map((r) => r.id));
    return rows.map((r) => toMessageSummary(r, labels.get(r.id) ?? []));
  }

  list(query: MessageListQuery): Page<MessageSummary> {
    const limit = clampLimit(query.limit);
    if (query.view === 'drafts') return this.listDrafts(query, limit);
    const view = VIEWS[query.view];
    if (!view) throw invalid(`Vue inconnue : « ${query.view.slice(0, 40)} ».`);
    const { db } = this.ctx;
    const where = [view];
    const params: unknown[] = [];
    if (query.accountId) {
      where.push('m.account_id = ?');
      params.push(query.accountId);
    }
    if (query.q?.trim()) {
      where.push('m.id IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify(this.search(query.q)));
    }
    const cur = decodeCursor<{ d: string; i: string }>(query.cursor);
    // Le total n'est compté qu'à la première page.
    const total = cur
      ? undefined
      : (db.prepare(`SELECT COUNT(*) AS n FROM messages m JOIN folders f ON f.id = m.folder_id WHERE ${where.join(' AND ')}`).get(...params) as { n: number }).n;
    if (cur) {
      where.push('(m.date < ? OR (m.date = ? AND m.id > ?))');
      params.push(cur.d, cur.d, cur.i);
    }
    const rows = db
      .prepare(`SELECT ${MESSAGE_LIST_COLUMNS} FROM messages m JOIN folders f ON f.id = m.folder_id WHERE ${where.join(' AND ')} ORDER BY m.date DESC, m.id LIMIT ?`)
      .all(...params, limit + 1) as MessageListRow[];
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: this.summaries(page),
      nextCursor: rows.length > limit && last ? encodeCursor({ d: last.date, i: last.id }) : null,
      ...(total !== undefined ? { total } : {}),
    };
  }

  /** Brouillons locaux et distants, vus comme des messages ; `id` est celui du brouillon (à ouvrir par /drafts/:id). */
  private listDrafts(query: MessageListQuery, limit: number): Page<MessageSummary> {
    const q = query.q?.trim().toLowerCase();
    const all = this.ctx.drafts
      .list()
      .filter((d) => !query.accountId || d.accountId === query.accountId)
      .filter((d) => !q || `${d.subject} ${d.bodyText} ${d.to.map((a) => `${a.name ?? ''} ${a.address}`).join(' ')}`.toLowerCase().includes(q));
    const start = Math.max(0, decodeCursor<{ n: number }>(query.cursor)?.n ?? 0);
    const items = all.slice(start, start + limit).map((d) => this.ctx.drafts.asMessage(d));
    return { items, nextCursor: start + limit < all.length ? encodeCursor({ n: start + limit }) : null, total: all.length };
  }

  async detail(id: Id, options: { remoteImages: boolean }): Promise<MessageDetail> {
    if (!this.listRow(id)) throw notFound('Message');
    let row: MessageRow;
    let partial: string | null = null;
    try {
      row = await this.ctx.bodies.ensure(id);
    } catch (err) {
      const saved = prep(this.ctx.db, 'SELECT * FROM messages WHERE id = ?').get(id) as MessageRow | undefined;
      // Serveur injoignable : on montre l'extrait déjà connu plutôt que rien, en le disant.
      if (!saved?.body_text || (err instanceof ApiError && err.status === 404)) throw err;
      row = saved;
      partial = `[Contenu partiel : ${errorMessage(err)}]`;
    }
    const listRow = this.listRow(id);
    const summary = this.summary(id);
    if (!listRow || !summary) throw notFound('Message');

    const attachments = attachmentsOf(row);
    const policy = this.ctx.settings.get().sync.remoteImages;
    let bodyHtml: string | undefined;
    let hasRemoteImages = false;
    if (row.body_html) {
      const inline = await this.inlineImages(id, row.body_html, row);
      const clean = sanitizeMailHtml(row.body_html, {
        allowRemoteImages: options.remoteImages || policy === 'always',
        resolveCid: (cid) => inline.get(cid.trim().toLowerCase()),
      });
      bodyHtml = clean.html;
      hasRemoteImages = clean.blockedRemoteImages;
    }
    const text = row.body_text ?? '';
    return {
      ...summary,
      bcc: parseJson<Address[]>(row.bcc_json, []),
      replyTo: parseJson<Address[]>(row.reply_to_json, []),
      ...(row.message_id ? { messageId: row.message_id } : {}),
      ...(row.in_reply_to ? { inReplyTo: row.in_reply_to } : {}),
      references: parseJson<string[]>(row.refs_json, []),
      ...(bodyHtml ? { bodyHtml } : {}),
      bodyText: partial ? `${text}\n\n${partial}` : text || (row.body_html ? htmlToText(row.body_html) : ''),
      attachments,
      hasRemoteImages,
      size: row.size,
    };
  }

  /** Images « cid: » réellement citées par le HTML, en data: (petites) ou en lien vers la pièce jointe (grandes). */
  private async inlineImages(id: Id, html: string, row: MessageRow): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const cited = attachmentsOf(row).filter((a) => a.contentId && a.contentType.startsWith('image/') && a.contentType !== 'image/svg+xml' && html.toLowerCase().includes(`cid:${a.contentId.toLowerCase()}`));
    let total = 0;
    for (const a of cited) {
      const key = (a.contentId ?? '').toLowerCase();
      const url = `/api/v1/messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(a.id)}?inline=1`;
      if (a.size > MAX_INLINE_IMAGE || total + a.size > MAX_INLINE_TOTAL) {
        out.set(key, url);
        continue;
      }
      try {
        const file = await this.ctx.bodies.attachment(id, a.id);
        const data = await fs.promises.readFile(file.path);
        total += data.length;
        const type = /^image\/(png|jpe?g|gif|webp|bmp|avif)$/.test(a.contentType) ? a.contentType : 'image/png';
        out.set(key, `data:${type};base64,${data.toString('base64')}`);
      } catch (err) {
        this.ctx.log.warn({ err: errorMessage(err) }, 'image incluse illisible');
        out.set(key, url);
      }
    }
    return out;
  }
}
