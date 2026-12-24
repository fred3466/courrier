/** Liens vers les objets d'autres logiciels, et actions externes (boutons d'une conversation). */
import type { ExternalAction, ExternalActionResult, ExternalLink, ExternalLinkInput, Id, WebhookPayload } from '@courrier/shared';
import type { AppContext } from '../context';
import { prep } from '../db/index';
import { notFound } from '../errors';
import { asObject, optBool, optString, reqString } from '../http/validate';
import { newId, parseJson, toIso } from '../util';
import { httpUrl, postJson } from './http-client';
import { toLink, type LinkRow } from './link-rows';

const MAX_RESPONSE = 64 * 1024;

interface ActionRow {
  id: Id;
  name: string;
  app: string;
  url: string;
  icon: string | null;
  enabled: number;
}

const toAction = (r: ActionRow): ExternalAction => ({ id: r.id, name: r.name, app: r.app, url: r.url, ...(r.icon ? { icon: r.icon } : {}), enabled: !!r.enabled });

export class LinkService {
  private readonly abort = new AbortController();

  constructor(private readonly ctx: AppContext) {}

  private parse(body: unknown, defaultApp?: string): ExternalLinkInput {
    const o = asObject(body);
    if (defaultApp && (o.app === undefined || o.app === null)) o.app = defaultApp;
    // Un numéro est un identifiant courant : accepté tel quel.
    if (typeof o.externalId === 'number') o.externalId = String(o.externalId);
    const title = optString(o, 'title', 'titre', 300)?.trim();
    return {
      app: reqString(o, 'app', 'logiciel', 60),
      kind: reqString(o, 'kind', 'type', 60),
      externalId: reqString(o, 'externalId', 'identifiant externe', 200),
      ...(title ? { title } : {}),
      ...(o.url ? { url: httpUrl(o, 'url') } : {}),
    };
  }

  /** Relier deux fois le même objet met le lien à jour au lieu de le doubler. */
  add(conversationId: Id, body: unknown, defaultApp?: string): ExternalLink {
    const { db, conversations, journal } = this.ctx;
    conversations.row(conversationId);
    const input = this.parse(body, defaultApp);
    const find = prep(db, 'SELECT * FROM external_links WHERE conversation_id = ? AND app = ? AND kind = ? AND external_id = ?');
    const known = find.get(conversationId, input.app, input.kind, input.externalId) as LinkRow | undefined;
    const title = input.title ?? known?.title ?? null;
    const url = input.url ?? known?.url ?? null;
    if (known && known.title === title && known.url === url) return toLink(known);
    journal.mutate([conversationId], (touched) => {
      if (known) prep(db, 'UPDATE external_links SET title = ?, url = ? WHERE id = ?').run(title, url, known.id);
      else {
        prep(db, 'INSERT INTO external_links (id, conversation_id, app, kind, external_id, title, url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
          newId(), conversationId, input.app, input.kind, input.externalId, title, url, toIso(this.ctx.now()),
        );
      }
      touched.updated.add(conversationId);
    });
    return toLink(find.get(conversationId, input.app, input.kind, input.externalId) as LinkRow);
  }

  remove(conversationId: Id, linkId: Id): void {
    const { db, journal } = this.ctx;
    if (!prep(db, 'SELECT 1 FROM external_links WHERE id = ? AND conversation_id = ?').get(linkId, conversationId)) throw notFound('Lien');
    journal.mutate([conversationId], (touched) => {
      prep(db, 'DELETE FROM external_links WHERE id = ?').run(linkId);
      touched.updated.add(conversationId);
    });
  }

  /** Recherche inverse : quelles conversations sont reliées à cet objet ? */
  find(filter: { app?: string; kind?: string; externalId?: string }): ExternalLink[] {
    return (
      prep(
        this.ctx.db,
        `SELECT * FROM external_links WHERE (@app IS NULL OR app = @app) AND (@kind IS NULL OR kind = @kind) AND (@externalId IS NULL OR external_id = @externalId)
         ORDER BY created_at DESC, id LIMIT 1000`,
      ).all({ app: filter.app ?? null, kind: filter.kind ?? null, externalId: filter.externalId ?? null }) as LinkRow[]
    ).map(toLink);
  }

  // ───────────── Actions externes ─────────────

  private action(id: Id): ActionRow {
    const row = prep(this.ctx.db, 'SELECT * FROM external_actions WHERE id = ?').get(id) as ActionRow | undefined;
    if (!row) throw notFound('Action');
    return row;
  }

  actions(): ExternalAction[] {
    return (prep(this.ctx.db, 'SELECT * FROM external_actions ORDER BY position, created_at').all() as ActionRow[]).map(toAction);
  }

  createAction(body: unknown): ExternalAction {
    const o = asObject(body);
    const id = newId();
    prep(
      this.ctx.db,
      `INSERT INTO external_actions (id, name, app, url, icon, enabled, position, created_at)
       VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM external_actions), ?)`,
    ).run(id, reqString(o, 'name', 'nom', 100), reqString(o, 'app', 'logiciel', 60), httpUrl(o, 'url'), optString(o, 'icon', 'icône', 60)?.trim() || null, +(optBool(o, 'enabled', 'active') ?? true), toIso(this.ctx.now()));
    return toAction(this.action(id));
  }

  updateAction(id: Id, body: unknown): ExternalAction {
    const row = this.action(id);
    const o = asObject(body);
    prep(this.ctx.db, 'UPDATE external_actions SET name = ?, app = ?, url = ?, icon = ?, enabled = ? WHERE id = ?').run(
      o.name === undefined ? row.name : reqString(o, 'name', 'nom', 100),
      o.app === undefined ? row.app : reqString(o, 'app', 'logiciel', 60),
      o.url === undefined ? row.url : httpUrl(o, 'url'),
      'icon' in o ? optString(o, 'icon', 'icône', 60)?.trim() || null : row.icon,
      +(optBool(o, 'enabled', 'active') ?? !!row.enabled),
      id,
    );
    return toAction(this.action(id));
  }

  removeAction(id: Id): void {
    this.action(id);
    prep(this.ctx.db, 'DELETE FROM external_actions WHERE id = ?').run(id);
  }

  /** Envoie la conversation au logiciel ; s'il répond `{ link }`, le lien est enregistré. */
  async run(conversationId: Id, actionId: Id): Promise<ExternalActionResult> {
    const action = this.action(actionId);
    this.ctx.conversations.row(conversationId);
    if (!action.enabled) return { ok: false, error: 'Cette action est désactivée.' };
    const { messages, ...conversation } = this.ctx.conversations.detail(conversationId);
    const { links: _links, ruleIds: _ruleIds, ...summary } = conversation;
    const last = messages[messages.length - 1];
    const payload: WebhookPayload = { event: 'action.run', at: toIso(this.ctx.now()), conversation: summary, ...(last ? { message: last } : {}), actionId };
    const { ok, status, error, text } = await postJson(action.url, JSON.stringify(payload), { 'X-Courrier-Event': 'action.run' }, {
      timeoutMs: this.ctx.config.tuning.webhookTimeoutMs, readMax: MAX_RESPONSE, signal: this.abort.signal,
    });
    const result: ExternalActionResult = { ok, ...(status !== undefined ? { status } : {}), ...(error ? { error } : {}) };
    if (!ok) return result;
    if (text === undefined) return { ...result, error: 'Réponse trop volumineuse : aucun lien enregistré.' };
    const answer = parseJson<unknown>(text, null);
    const link = answer && typeof answer === 'object' && !Array.isArray(answer) ? (answer as { link?: unknown }).link : undefined;
    if (link === undefined || link === null) return result;
    try {
      return { ...result, link: this.add(conversationId, link, action.app) };
    } catch (err) {
      return { ...result, error: `Lien renvoyé refusé : ${(err as Error).message}` };
    }
  }

  stop(): void {
    this.abort.abort();
  }
}
