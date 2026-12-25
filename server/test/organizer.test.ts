import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ConversationDetail, ConversationSummary, Label, MessageSummary, Overview, Page, Rule, RuleInput, RulePreview } from '@courrier/shared';
import Database from 'better-sqlite3';
import { migrate } from '../src/db/index';
import { SCHEMA_V1 } from '../src/db/schema';
import { searchMessages } from '../src/organizer/search';
import { mime, PERSO, PRO } from '../src/demo/corpus';
import { until, world, type World } from './helpers';

let w: World;
let seq = 0;
beforeAll(async () => {
  w = await world();
});
afterAll(() => w.stop());

const api = <T>(method: string, url: string, body?: unknown): Promise<T> => w.s.ok<T>(method, url, body);
const conversations = async (view: string, extra = ''): Promise<ConversationSummary[]> => (await api<Page<ConversationSummary>>('GET', `/conversations?view=${view}&sort=date&limit=200${extra}`)).items;
const titled = async (text: string): Promise<ConversationSummary> => {
  const c = (await conversations('all')).find((x) => x.title.includes(text));
  if (!c) throw new Error(`conversation absente : ${text}`);
  return c;
};
const detail = (id: string): Promise<ConversationDetail> => api('GET', `/conversations/${id}`);
const label = (name: string, extra = {}): Promise<Label> => api('POST', '/labels', { name, ...extra });
const readLabel = async (id: string): Promise<Label> => {
  const l = (await api<Label[]>('GET', '/labels')).find((x) => x.id === id);
  if (!l) throw new Error('libellé absent');
  return l;
};
const rule = (input: Partial<RuleInput> & Pick<RuleInput, 'conditions' | 'target'>): Promise<Rule> => api('POST', '/rules', { name: 'Règle', ...input });
const db = () => w.s.app.ctx.db;

/** Fait vraiment arriver un courrier sur le serveur IMAP de test, et attend qu'il soit classé. */
async function receive(mail: { from?: string; subject: string; text?: string; replyTo?: string[]; id?: string }): Promise<MessageSummary> {
  const id = mail.id ?? `essai-${++seq}@exemple.org`;
  w.perso.imap.deliver(mime({ id, from: mail.from ?? 'Zoé <zoe@exemple.org>', to: PERSO.email, subject: mail.subject, ago: 0, text: mail.text ?? 'Bonjour', ...(mail.replyTo ? { replyTo: mail.replyTo } : {}) }).raw);
  const row = await until(`arrivée de ${mail.subject}`, () => db().prepare('SELECT id FROM messages WHERE message_id = ?').get(id) as { id: string } | undefined);
  await w.s.app.ctx.rules.idle();
  const m = w.s.app.ctx.messages.summary(row.id);
  if (!m) throw new Error();
  return m;
}
const onLabel = (l: Label, scope: 'conversation' | 'message' = 'conversation') => ({ kind: 'label' as const, labelId: l.id, scope });

describe('taille et dossier du dernier message', () => {
  it('dans chaque liste, quel que soit le tri, et dans le détail', async () => {
    for (const sort of ['date', 'heat']) {
      const { items } = await api<Page<ConversationSummary>>('GET', `/conversations?view=all&sort=${sort}&limit=20`);
      expect(items.length).toBeGreaterThan(3);
      for (const c of items) {
        const last = (await detail(c.id)).messages.at(-1)!;
        expect(last.size).toBeGreaterThan(0);
        expect(last.folderName).toBeTruthy();
        expect(c).toMatchObject({ size: last.size, lastFolder: { accountId: last.accountId, role: last.folderRole, name: last.folderName } });
      }
    }
    const flat = (await api<Page<MessageSummary>>('GET', '/messages?view=inbox')).items;
    expect(flat.every((m) => (m.size ?? 0) > 0 && m.folderName === 'Boîte de réception')).toBe(true);
  });
});

describe('libellés à la main', () => {
  it('crée, valide, ordonne, supprime', async () => {
    const a = await label('Ordre A', { priority: 3, color: '#112233', notify: { sound: true } });
    const b = await label('Ordre B', { colorMode: 'auto' });
    expect(a).toMatchObject({ priority: 3, effectiveColor: '#112233', notify: { sound: true }, conversationCount: 0, ruleCount: 0 });
    expect((await w.s.call('POST', '/labels', { name: 'ordre a' })).status).toBe(409);
    expect((await w.s.call('POST', '/labels', { name: ' ' })).status).toBe(400);
    expect((await w.s.call('PATCH', `/labels/${a.id}`, { priority: 9 })).status).toBe(400);
    await api('POST', '/labels/reorder', { ids: [b.id, a.id] });
    expect((await api<Label[]>('GET', '/labels')).map((l) => l.id)).toEqual([b.id, a.id]);
    expect(await api('PATCH', `/labels/${a.id}`, { name: 'Ordre A2', notify: null })).toMatchObject({ name: 'Ordre A2', notify: null, priority: 3 });
    await api('DELETE', `/labels/${a.id}`);
    await api('DELETE', `/labels/${b.id}`);
    expect(await api('GET', '/labels')).toEqual([]);
  });

  it('sur une conversation : vue, compteurs, priorité, couleur, vue d’ensemble', async () => {
    const l = await label('Toit', { priority: 4, color: '#aa0000' });
    const roof = await titled('toiture');
    const after = await api<ConversationSummary>('PUT', `/conversations/${roof.id}/labels/${l.id}`);
    expect(after).toMatchObject({ labelIds: [l.id], effectivePriority: 4, priority: null, effectiveColor: '#aa0000' });
    expect((await conversations(`label:${l.id}`)).map((c) => c.id)).toEqual([roof.id]);
    const full = await readLabel(l.id);
    expect(full).toMatchObject({ conversationCount: 1, unreadCount: roof.unreadCount });
    expect(full.heat).toBeGreaterThan(0);
    expect((await api<Overview>('GET', '/overview')).byLabel[l.id]).toEqual({ unread: full.unreadCount, heat: full.heat });
    expect((await api<ConversationSummary>('DELETE', `/conversations/${roof.id}/labels/${l.id}`)).labelIds).toEqual([]);
    await api('DELETE', `/labels/${l.id}`);
  });

  it('sur un seul message', async () => {
    const l = await label('Message seul');
    const roof = await titled('toiture');
    const m = (await detail(roof.id)).messages[0]!;
    await api('PUT', `/messages/${m.id}/labels/${l.id}`);
    const d = await detail(roof.id);
    expect(d.labelIds).toEqual([l.id]);
    expect(d.messages.map((x) => x.labelIds.length)).toEqual([1, 0, 0, 0]);
    // Retirer de la conversation retire aussi de ses messages.
    await api('DELETE', `/conversations/${roof.id}/labels/${l.id}`);
    expect((await detail(roof.id)).messages[0]?.labelIds).toEqual([]);
    expect((await w.s.call('PUT', `/messages/absent/labels/${l.id}`)).status).toBe(404);
    await api('DELETE', `/labels/${l.id}`);
  });
});

describe('règles', () => {
  it('un libellé s’alimente seul à l’arrivée du courrier, variantes du sujet comprises', async () => {
    const l = await label('Kermesse', { priority: 3 });
    const r = await rule({ conditions: { match: 'all', subject: { mode: 'variant', value: 'Kermesse de l’école' } }, target: onLabel(l) });
    const a = await receive({ subject: 'Kermesse de l’école : stands' });
    const b = await receive({ subject: 'TR: [Parents] Kermesse de l’ecole', from: 'direction@ecole.exemple' });
    const c = await receive({ subject: 'Cantine de l’école' });
    expect(a.conversationId).not.toBe(b.conversationId);
    expect((await conversations(`label:${l.id}`)).map((x) => x.id).sort()).toEqual([a.conversationId, b.conversationId].sort());
    expect((await detail(a.conversationId))).toMatchObject({ labelIds: [l.id], effectivePriority: 3, ruleIds: [r.id] });
    expect((await detail(c.conversationId)).labelIds).toEqual([]);
    const event = w.s.events.find((e) => e.type === 'message.new' && e.message.id === a.id);
    expect(event?.type === 'message.new' && event.conversation.labelIds).toEqual([l.id]);
    expect((await api<Rule[]>('GET', '/rules')).find((x) => x.id === r.id)).toMatchObject({ matchCount: 2, lastMatchedAt: expect.any(String) });
    await until('libellé rediffusé', () => w.s.events.some((e) => e.type === 'label.updated' && e.label.id === l.id && e.label.conversationCount === 2));
    await api('DELETE', `/labels/${l.id}`);
    // Sans cible, la règle disparaît avec le libellé.
    expect((await api<Rule[]>('GET', '/rules')).some((x) => x.id === r.id)).toBe(false);
  });

  it('aperçu, courrier existant, suppression qui respecte les ajouts manuels', async () => {
    const l = await label('Hébergeur');
    const conditions = { match: 'all' as const, participants: { values: ['@hebergeur-exemple.net'], fields: ['from' as const], mode: 'any' as const } };
    const preview = await api<RulePreview>('POST', '/rules/preview', { conditions });
    expect(preview.matchCount).toBe(2);
    expect(preview.sample.map((m) => m.subject)).toEqual(['Facture F-2026-4471', 'Facture F-2026-4120']);
    const r = await rule({ conditions, target: onLabel(l), actions: { setPriority: 1 }, applyToExisting: true });
    expect(r.matchCount).toBe(2);
    const [recent, old] = await conversations(`label:${l.id}`);
    expect([recent?.effectivePriority, old?.effectivePriority]).toEqual([1, 1]);
    await api('PUT', `/conversations/${recent?.id}/labels/${l.id}`);
    expect(await api('POST', `/rules/${r.id}/apply`)).toEqual({ matched: 2 });
    await api('DELETE', `/rules/${r.id}`);
    expect((await conversations(`label:${l.id}`)).map((c) => c.id)).toEqual([recent?.id]);
    expect((await titled('F-2026-4120')).priority).toBeNull();
    await api('DELETE', `/labels/${l.id}`);
  });

  it('un libellé justifié par deux règles survit à la suppression de l’une', async () => {
    const l = await label('Deux règles');
    const first = await rule({ conditions: { match: 'all', subject: { mode: 'contains', value: 'partage' } }, target: onLabel(l) });
    const second = await rule({ conditions: { match: 'all', body: { contains: 'potager' } }, target: onLabel(l) });
    const m = await receive({ subject: 'Partage de graines', text: 'Pour le potager' });
    await api('DELETE', `/rules/${first.id}`);
    expect((await detail(m.conversationId))).toMatchObject({ labelIds: [l.id], ruleIds: [second.id] });
    // Modifier les conditions retire ce qui ne correspond plus.
    await api('PATCH', `/rules/${second.id}`, { conditions: { match: 'all', body: { contains: 'verger' } } });
    expect((await detail(m.conversationId)).labelIds).toEqual([]);
    await api('DELETE', `/labels/${l.id}`);
  });

  it('un libellé retiré à la main n’est plus reposé dans cette conversation, sauf ajout manuel', async () => {
    const l = await label('Refus');
    const r = await rule({ conditions: { match: 'all', subject: { mode: 'contains', value: 'chorale' } }, target: onLabel(l) });
    const a = await receive({ subject: 'Chorale du jeudi', id: 'chorale-1@exemple.org' });
    await api('DELETE', `/conversations/${a.conversationId}/labels/${l.id}`);
    const b = await receive({ subject: 'Re: Chorale du jeudi', replyTo: ['chorale-1@exemple.org'] });
    expect(b.conversationId).toBe(a.conversationId);
    await api('POST', `/rules/${r.id}/apply`);
    expect((await detail(a.conversationId)).labelIds).toEqual([]);
    const other = await receive({ subject: 'Chorale : concert de printemps' });
    expect((await detail(other.conversationId)).labelIds).toEqual([l.id]);
    expect((await api<ConversationSummary>('PUT', `/conversations/${a.conversationId}/labels/${l.id}`)).labelIds).toEqual([l.id]);
    await api('DELETE', `/labels/${l.id}`);
  });

  it('portée message, actions (lu, archivé, priorité) jusque sur le serveur', async () => {
    const l = await label('Infolettres');
    await rule({ conditions: { match: 'all', participants: { values: ['*@lettres.exemple'], fields: ['from'], mode: 'any' } }, target: onLabel(l, 'message'), actions: { markRead: true, archive: true, setPriority: 0 } });
    const m = await receive({ subject: 'Lettre du lundi', from: 'a@lettres.exemple', id: 'lundi@lettres.exemple' });
    const after = await until('archivé', () => {
      const s = w.s.app.ctx.messages.summary(m.id);
      return s?.folderRole === 'archive' && s;
    });
    expect(after).toMatchObject({ labelIds: [l.id], flags: { seen: true } });
    expect(w.perso.imap.find('archive', 'Message-ID: <lundi@')?.flags).toContain('\\Seen');
    expect((await detail(m.conversationId))).toMatchObject({ priority: 0, effectivePriority: 0 });
    // Une priorité choisie à la main n'est plus touchée par la règle.
    await api('PATCH', `/conversations/${m.conversationId}`, { priority: 4 });
    await receive({ subject: 'Re: Lettre du lundi', from: 'a@lettres.exemple', replyTo: ['lundi@lettres.exemple'] });
    expect((await detail(m.conversationId)).priority).toBe(4);
    await api('DELETE', `/labels/${l.id}`);
  });

  it('cible conversation : tout y est versé, les messages verrouillés n’en bougent plus', async () => {
    const r = await rule({ name: 'Alertes', conditions: { match: 'all', participants: { values: ['alertes@exemple.org'], fields: ['from'], mode: 'any' } }, target: { kind: 'conversation', conversationId: null, title: 'Toutes les alertes' } });
    if (r.target.kind !== 'conversation' || !r.target.conversationId) throw new Error();
    const all = r.target.conversationId;
    const a = await receive({ subject: 'Disque plein', from: 'alertes@exemple.org', id: 'alerte-1@exemple.org' });
    const b = await receive({ subject: 'Sauvegarde réussie', from: 'alertes@exemple.org' });
    expect([a.conversationId, b.conversationId]).toEqual([all, all]);
    expect(await detail(all)).toMatchObject({ title: 'Toutes les alertes', identity: 'rule', messageCount: 2, ruleIds: [r.id] });
    const out = await api<ConversationSummary>('POST', `/conversations/${all}/split`, { messageIds: [a.id] });
    await api('POST', `/rules/${r.id}/apply`);
    expect((await detail(out.id)).messages.map((m) => m.id)).toEqual([a.id]);
    // La réponse à un message sorti à la main le suit, bien que la règle lui corresponde.
    const c = await receive({ subject: 'Re: Disque plein', from: 'alertes@exemple.org', replyTo: ['alerte-1@exemple.org'] });
    expect(c.conversationId).toBe(out.id);
    expect((await receive({ subject: 'Mise à jour', from: 'alertes@exemple.org' })).conversationId).toBe(all);
    await api('DELETE', `/rules/${r.id}`);
    expect(await detail(all)).toMatchObject({ messageCount: 2, identity: 'manual' });
  });

  it('condition sur le corps connu après coup', async () => {
    const l = await label('Corps tardif');
    await rule({ conditions: { match: 'all', body: { contains: 'mot magique' } }, target: onLabel(l) });
    const { pipeline, accounts } = w.s.app.ctx;
    const folder = accounts.folderRow((db().prepare("SELECT id FROM folders WHERE role = 'inbox' AND account_id = ?").get(w.persoId) as { id: string }).id);
    const [id] = pipeline.ingest([{
      uid: 90_001, messageId: 'tardif@exemple.org', inReplyTo: null, refs: [], subject: 'Sans corps', from: { address: 'z@exemple.org' }, to: [], cc: [], bcc: [], replyTo: [],
      date: new Date().toISOString(), size: 1, seen: false, flagged: false, answered: false, draft: false, parts: { text: [], html: [] }, attachments: [], hasAttachments: false,
      gmMsgid: null, gmThrid: null, courrierDraftId: null,
    }], { folder, initialSync: true });
    const conversationId = w.s.app.ctx.messages.summary(id!)!.conversationId;
    expect((await detail(conversationId)).labelIds).toEqual([]);
    pipeline.applyPreviews([{ id: id!, text: 'Voici le MOT magique', snippet: 'Voici' }], { silent: true });
    expect((await detail(conversationId)).labelIds).toEqual([l.id]);
    expect((await conversations('all', '&q=magique')).map((c) => c.id)).toContain(conversationId);
    pipeline.remove([id!]);
    await api('DELETE', `/labels/${l.id}`);
  });

  it('suggère une règle, refuse les saisies invalides et les expressions explosives', async () => {
    const m = (await detail((await titled('Refonte du site')).id)).messages[0]!;
    const s = await api<RuleInput>('POST', '/rules/suggest', { messageId: m.id });
    expect(s.conditions.subject).toMatchObject({ mode: 'variant', value: 'Refonte du site : maquettes' });
    expect(s.conditions.participants?.values).not.toContain(PRO.email);
    expect(s.target).toEqual({ kind: 'conversation', conversationId: m.conversationId });
    const l = await label('Regex');
    const attempt = (conditions: unknown, target: unknown = onLabel(l)): Promise<number> => w.s.call('POST', '/rules', { name: 'x', conditions, target }).then((r) => r.status);
    expect(await attempt({ match: 'all' })).toBe(400);
    expect(await attempt({ match: 'all', hasAttachment: true }, { kind: 'label', labelId: 'absent', scope: 'conversation' })).toBe(400);
    const started = Date.now();
    for (const value of ['(a+)+$', '(\\w+\\s?)+$', '(', '(x|x)*$']) expect(await attempt({ match: 'all', subject: { mode: 'regex', value } })).toBe(400);
    expect(Date.now() - started).toBeLessThan(3000);
    const ok = await rule({ conditions: { match: 'all', subject: { mode: 'regex', value: '^ticket #\\d+' } }, target: onLabel(l) });
    const t = await receive({ subject: 'Ticket #42 ouvert' });
    expect((await detail(t.conversationId)).labelIds).toEqual([l.id]);
    // Garde-fou à l'exécution, si une expression fragile a échappé à l'essai.
    db().prepare('UPDATE rules SET conditions_json = ? WHERE id = ?').run(JSON.stringify({ match: 'all', subject: { mode: 'regex', value: '^(q+)+$' } }), ok.id);
    w.s.app.ctx.rules.invalidate();
    for (let i = 0; i < 3; i++) await receive({ subject: `${'q'.repeat(60)}! ${i}` });
    expect((await api<Rule[]>('GET', '/rules')).find((x) => x.id === ok.id)).toMatchObject({ enabled: false, error: expect.stringContaining('désactivée') });
    await api('DELETE', `/labels/${l.id}`);
  });
});

describe('ordre des règles', () => {
  it('se change, et vaut pour le courrier à venir', async () => {
    const conditions = { match: 'all' as const, participants: { values: ['ordre@exemple.org'], fields: ['from' as const], mode: 'any' as const } };
    const l = await label('Ordre');
    const [low, high] = [await rule({ name: 'Basse', conditions, target: onLabel(l), actions: { setPriority: 1 } }), await rule({ name: 'Haute', conditions, target: onLabel(l), actions: { setPriority: 3 } })];
    const priority = async (subject: string) => (await detail((await receive({ subject, from: 'ordre@exemple.org' })).conversationId)).priority;
    expect(await priority('Ordre un')).toBe(3);
    const others = (await api<Rule[]>('GET', '/rules')).map((r) => r.id).filter((id) => id !== low.id && id !== high.id);
    await api('POST', '/rules/reorder', { ids: [high.id, 'inconnue', low.id] });
    expect((await api<Rule[]>('GET', '/rules')).map((r) => r.id)).toEqual([high.id, low.id, ...others]);
    expect(await priority('Ordre deux')).toBe(1);
    expect((await w.s.call('POST', '/rules/reorder', { ids: 'x' })).status).toBe(400);
    await api('DELETE', `/labels/${l.id}`);
  });
});

describe('regroupement à la main', () => {
  it('fusionne, garde libellés, liens et priorité, puis reçoit la suite', async () => {
    const l = await label('Fusion');
    const a = await receive({ subject: 'Devis cuisine', id: 'cuisine-1@exemple.org' });
    const b = await receive({ subject: 'Plan de la pièce', id: 'plan-1@exemple.org', from: 'archi@exemple.org' });
    await api('PUT', `/conversations/${b.conversationId}/labels/${l.id}`);
    await api('PATCH', `/conversations/${b.conversationId}`, { priority: 3 });
    await api('POST', `/conversations/${b.conversationId}/links`, { app: 'projets', kind: 'projet', externalId: 'P-1' });
    expect((await w.s.call('POST', '/conversations/merge', { ids: [a.conversationId] })).status).toBe(400);
    const merged = await api<ConversationSummary>('POST', '/conversations/merge', { ids: [b.conversationId, a.conversationId] });
    expect(merged).toMatchObject({ messageCount: 2, identity: 'manual', labelIds: [l.id], priority: 3 });
    expect((await detail(merged.id)).links).toHaveLength(1);
    const gone = [a, b].map((m) => m.conversationId).find((id) => id !== merged.id)!;
    expect((await w.s.call('GET', `/conversations/${gone}`)).status).toBe(404);
    expect((await receive({ subject: 'Re: Plan de la pièce', from: 'archi@exemple.org', replyTo: ['plan-1@exemple.org'] })).conversationId).toBe(merged.id);
    // Réécrire l'histoire des en-têtes ne défait pas le choix : un message qui cite aussi un autre fil n'absorbe rien.
    const other = await receive({ subject: 'Autre fil', id: 'autre@exemple.org' });
    const bridge = await receive({ subject: 'Pont', replyTo: ['autre@exemple.org', 'cuisine-1@exemple.org'] });
    expect(bridge.conversationId).toBe(merged.id);
    expect((await detail(other.conversationId)).messageCount).toBe(1);
    await api('DELETE', `/labels/${l.id}`);
  });

  it('fusionner la conversation d’une règle : la règle alimente le résultat', async () => {
    const old = await receive({ subject: 'Suivi chantier' });
    const r = await rule({ conditions: { match: 'all', participants: { values: ['chantier@exemple.org'], fields: ['from'], mode: 'any' } }, target: { kind: 'conversation', conversationId: null } });
    const m = await receive({ subject: 'Dalle coulée', from: 'chantier@exemple.org' });
    const merged = await api<ConversationSummary>('POST', '/conversations/merge', { ids: [m.conversationId, old.conversationId] });
    expect(merged).toMatchObject({ id: old.conversationId, identity: 'rule' });
    expect((await receive({ subject: 'Murs montés', from: 'chantier@exemple.org' })).conversationId).toBe(old.conversationId);
    await api('DELETE', `/rules/${r.id}`);
  });

  it('scinde : les réponses suivent leur moitié, les libellés de règle aussi', async () => {
    const l = await label('Barbecue');
    await rule({ conditions: { match: 'all', body: { contains: 'saucisses' } }, target: onLabel(l) });
    const a = await receive({ subject: 'Week-end', id: 'we-1@exemple.org' });
    const b = await receive({ subject: 'Re: Week-end', id: 'we-2@exemple.org', replyTo: ['we-1@exemple.org'], text: 'Et les saucisses ?' });
    expect(b.conversationId).toBe(a.conversationId);
    expect((await w.s.call('POST', `/conversations/${a.conversationId}/split`, { messageIds: [a.id, b.id] })).status).toBe(400);
    const half = await api<ConversationSummary>('POST', `/conversations/${a.conversationId}/split`, { messageIds: [b.id] });
    expect(half).toMatchObject({ messageCount: 1, identity: 'manual', labelIds: [l.id] });
    expect((await detail(a.conversationId)).labelIds).toEqual([]);
    expect((await receive({ subject: 'Re: Week-end', replyTo: ['we-1@exemple.org', 'we-2@exemple.org'] })).conversationId).toBe(half.id);
    expect((await receive({ subject: 'Re: Week-end', replyTo: ['we-1@exemple.org'] })).conversationId).toBe(a.conversationId);
    await api('DELETE', `/labels/${l.id}`);
  });

  it('déplace un message ; une conversation vidée se fond dans l’autre', async () => {
    const a = await receive({ subject: 'Clé perdue' });
    const b = await receive({ subject: 'Objets trouvés' });
    const l = await label('Suivi clé');
    await api('PUT', `/conversations/${a.conversationId}/labels/${l.id}`);
    const c = await api<ConversationSummary>('POST', `/messages/${a.id}/conversation`, { conversationId: b.conversationId });
    expect(c).toMatchObject({ id: b.conversationId, messageCount: 2, labelIds: [l.id] });
    expect(w.s.events.some((e) => e.type === 'conversation.removed' && e.id === a.conversationId)).toBe(true);
    await api('DELETE', `/labels/${l.id}`);
  });
});

it('migration : une base de la phase 2 est mise à niveau et indexée', () => {
  const old = new Database(':memory:');
  old.exec(SCHEMA_V1);
  old.exec(`INSERT INTO meta VALUES ('schema_version', '1');
    INSERT INTO accounts (id, email, display_name, label, color, imap_host, imap_port, imap_security, smtp_host, smtp_port, smtp_security, username, auth_kind, secret_enc, created_at)
      VALUES ('a', 'a@b.fr', 'A', 'A', '#000000', 'x', 1, 'tls', 'x', 1, 'tls', 'a', 'password', 'x', '2026');
    INSERT INTO folders (id, account_id, path, name, role) VALUES ('f', 'a', 'INBOX', 'INBOX', 'inbox');
    INSERT INTO messages (id, account_id, folder_id, uid, subject, to_json, date, body_text, created_at) VALUES ('m', 'a', 'f', 1, 'Été', '[{"name":"Zoé","address":"z@b.fr"}]', '2026', 'sœur', '2026');`);
  migrate(old);
  expect(['ete', 'zoe', 'soeur', 'absent'].map((q) => searchMessages(old, q).length)).toEqual([1, 1, 1, 0]);
  old.close();
});

describe('chaleur et recherche', () => {
  it('les consultations réchauffent la conversation et son libellé', async () => {
    const l = await label('Tiède', { colorMode: 'auto' });
    const c = await titled('Attestation');
    await api('PUT', `/conversations/${c.id}/labels/${l.id}`);
    const cold = await readLabel(l.id);
    const heats = [c.heat];
    for (let i = 0; i < 3; i++) {
      await api('POST', `/conversations/${c.id}/view`);
      heats.push((await detail(c.id)).heat);
    }
    expect([...heats].sort((x, y) => x - y)).toEqual(heats);
    expect(new Set(heats).size).toBe(4);
    const warm = await readLabel(l.id);
    expect(warm.heat).toBeGreaterThan(cold.heat);
    expect(warm.effectiveColor).not.toBe(cold.effectiveColor);
    expect((await detail(c.id)).effectiveColor).toBe(warm.effectiveColor);
    await api('POST', `/labels/${l.id}/view`);
    expect((await readLabel(l.id)).heat).toBeGreaterThan(warm.heat);
    expect(db().prepare('SELECT target_kind AS k, COUNT(*) AS n FROM view_events GROUP BY 1 ORDER BY 1').all()).toEqual([{ k: 'conversation', n: 3 }, { k: 'label', n: 1 }]);
    await api('DELETE', `/labels/${l.id}`);
  });

  it('plein texte : accents, préfixes, corps, interlocuteurs, vues, saisies tordues', async () => {
    const search = async (q: string, view = 'all'): Promise<string[]> => (await conversations(view, `&q=${encodeURIComponent(q)}`)).map((c) => c.title);
    const roof = 'Réfection de la toiture – devis à valider';
    expect(await search('REFECTION toit')).toEqual([roof]);
    expect(await search('echafaud')).toEqual([roof]);
    expect(await search('youssef@couverture-exemple.fr')).toEqual([roof]);
    expect(await search('"devis de la réfection"')).toEqual([roof]);
    expect(await search('"réfection devis"')).toEqual([]);
    expect(await search('attestation', 'inbox')).toEqual([]);
    expect(await search('attestation', 'archive')).toHaveLength(1);
    await receive({ subject: 'Un cœur en carton' });
    expect(await search('coeur')).toEqual(await search('cœur'));
    expect(await search('coeur')).toHaveLength(1);
    for (const q of ['"', '"toit', 'AND OR NOT', 'toit*)(', '^:-{}', 'subject:x', '***', "l'écha NEAR(", '\u0000']) {
      expect((await w.s.call('GET', `/conversations?view=all&q=${encodeURIComponent(q)}`)).status).toBe(200);
      expect((await w.s.call('GET', `/messages?view=all&q=${encodeURIComponent(q)}`)).status).toBe(200);
    }
    const c = await titled('Attestation');
    await api('PATCH', `/conversations/${c.id}`, { title: 'Papiers maison' });
    expect(await search('papiers')).toEqual(['Papiers maison']);
    const flat = await api<Page<MessageSummary>>('GET', '/messages?view=inbox&q=huitres');
    expect(flat.items.map((m) => m.subject)).toEqual(['Réveillon : qui apporte quoi ?']);
    expect((await api<Page<MessageSummary>>('GET', '/messages?view=drafts&q=VELOUTE')).items).toHaveLength(1);
    // Message supprimé : plus dans l'index.
    const counts = db().prepare('SELECT (SELECT COUNT(*) FROM messages) AS a, (SELECT COUNT(*) FROM messages_fts) AS b').get() as { a: number; b: number };
    expect(counts.a).toBe(counts.b);
  });
});
