import { createHmac } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import Ajv from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiToken, ConversationDetail, ConversationSummary, ExternalAction, ExternalActionResult, ExternalLink, Label, Page, Webhook, WebhookPayload } from '@courrier/shared';
import { mime, PERSO } from '../src/demo/corpus';
import { until, world, type World } from './helpers';

interface Received {
  headers: http.IncomingHttpHeaders;
  body: string;
  payload: WebhookPayload;
  at: number;
}

let w: World;
let seq = 0;
let target: http.Server;
let base = '';
let received: Received[] = [];
/** Réponse du logiciel fictif. */
let answer: (r: Received, res: http.ServerResponse) => void;

beforeAll(async () => {
  target = http.createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c)).on('end', () => {
      const body = Buffer.concat(parts).toString('utf8');
      const r = { headers: req.headers, body, payload: JSON.parse(body || '{}') as WebhookPayload, at: Date.now() };
      received.push(r);
      answer(r, res);
    });
  });
  await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(target.address() as AddressInfo).port}`;
  w = await world();
  Object.assign(w.s.config.tuning, { webhookTimeoutMs: 300, webhookRetryDelaysMs: [60, 120] });
});
afterAll(async () => {
  await w.stop();
  target.closeAllConnections();
  target.close();
});
beforeEach(() => {
  received = [];
  answer = (_r, res) => void res.writeHead(204).end();
});

const api = <T>(method: string, url: string, body?: unknown): Promise<T> => w.s.ok<T>(method, url, body);
const titled = async (text: string): Promise<ConversationSummary> => (await api<Page<ConversationSummary>>('GET', '/conversations?view=all&limit=200')).items.find((c) => c.title.includes(text))!;
const hook = (extra: Record<string, unknown>): Promise<Webhook> => api('POST', '/webhooks', { name: 'Essai', url: `${base}/hook`, events: ['conversation.updated'], ...extra });
const deliver = (subject: string): void => w.perso.imap.deliver(mime({ id: `i-${++seq}@exemple.org`, from: 'Zoé <zoe@exemple.org>', to: PERSO.email, subject, ago: 0, text: 'Bonjour' }).raw);
const quiet = (ms = 250): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('jetons', () => {
  const as = (token: string, method: string, url: string, body?: unknown) => w.s.call(method, url, body, { headers: { cookie: '', 'x-requested-with': '', authorization: `Bearer ${token}` } });

  it('portées réellement appliquées, sans accès aux jetons ni aux comptes', async () => {
    const read = await api<ApiToken>('POST', '/tokens', { name: 'Lecture', scopes: ['read'] });
    const write = await api<ApiToken>('POST', '/tokens', { name: 'Écriture', scopes: ['write'] });
    const listed = await api<ApiToken[]>('GET', '/tokens');
    expect(listed.map((t) => t.token)).toEqual([undefined, undefined]);
    expect(JSON.stringify(w.s.app.ctx.db.prepare('SELECT * FROM api_tokens').all())).not.toContain(read.token);

    expect((await as(read.token!, 'GET', '/labels')).status).toBe(200);
    expect((await as(read.token!, 'POST', '/labels', { name: 'Interdit' })).status).toBe(403);
    expect((await as(write.token!, 'POST', '/labels', { name: 'Par jeton' })).status).toBe(200);
    expect((await as(write.token!, 'GET', '/overview')).status).toBe(200);
    for (const [method, url] of [['GET', '/tokens'], ['POST', '/tokens'], ['DELETE', `/tokens/${read.id}`], ['POST', '/auth/logout'], ['PATCH', `/accounts/${w.persoId}`], ['DELETE', `/accounts/${w.persoId}`], ['POST', '/accounts'], ['POST', '/accounts/test']] as const) {
      expect([method, url, (await as(write.token!, method, url, {})).status]).toEqual([method, url, 403]);
    }
    // Un jeton présenté avec un cookie valide garde ses limites.
    expect((await w.s.call('POST', '/labels', { name: 'Non' }, { headers: { authorization: `Bearer ${read.token}` } })).status).toBe(403);
    expect((await as('courrier_faux', 'GET', '/labels')).status).toBe(401);
    expect((await api<ApiToken[]>('GET', '/tokens'))[0]?.lastUsedAt).toBeDefined();
    await api('DELETE', `/tokens/${read.id}`);
    expect((await as(read.token!, 'GET', '/labels')).status).toBe(401);
    expect((await w.s.call('POST', '/tokens', { name: 'x', scopes: ['admin'] })).status).toBe(400);
  });

  it('aucun secret dans les réponses accessibles par jeton', async () => {
    const { token } = await api<ApiToken>('POST', '/tokens', { name: 'Curieux', scopes: ['write'] });
    const h = await hook({ enabled: false, secret: 'clé-très-secrète' });
    for (const url of ['/accounts', '/webhooks', '/settings', '/overview', '/openapi.json', '/push/public-key']) {
      const text = JSON.stringify((await as(token!, 'GET', url)).body);
      expect(text).not.toMatch(/clé-très-secrète|demo-perso|demo-pro|secret_enc|password_hash/);
      expect(text).not.toContain(w.s.app.ctx.notifications.keys().privateKey);
    }
    expect(h.hasSecret).toBe(true);
    await api('DELETE', `/webhooks/${h.id}`);
  });

  it('une URL encodée ne contourne pas la garde', async () => {
    for (const url of ['/%61pi/v1/settings', '/ap%69/v1/accounts', '/%61%70%69/v1/labels']) expect((await w.s.app.inject(url)).statusCode).toBe(401);
  });
});

describe('webhooks', () => {
  it('courrier reçu : signé, vérifiable, sans doublon', async () => {
    const h = await hook({ events: ['message.received'], secret: 'partagé' });
    deliver('Signé');
    const r = await until('webhook', () => received[0]);
    expect(r.headers['x-courrier-event']).toBe('message.received');
    expect(r.headers['x-courrier-signature']).toBe(`sha256=${createHmac('sha256', 'partagé').update(r.body).digest('hex')}`);
    expect(r.payload).toMatchObject({ event: 'message.received', message: { subject: 'Signé' }, conversation: { title: 'Signé' } });
    await quiet();
    expect(received).toHaveLength(1);
    const saved = (await api<Webhook[]>('GET', '/webhooks')).find((x) => x.id === h.id);
    expect(saved?.lastStatus).toMatchObject({ ok: true, status: 204 });
    await api('DELETE', `/webhooks/${h.id}`);
  });

  it('filtre par libellé et priorité ; libellé posé, priorité changée', async () => {
    const wanted = await api<Label>('POST', '/labels', { name: 'Projet X', priority: 3 });
    const other = await api<Label>('POST', '/labels', { name: 'Autre', priority: 1 });
    const h = await hook({ events: ['conversation.label_added', 'conversation.priority_changed', 'label.updated'], labelIds: [wanted.id], minPriority: 3 });
    const c = await titled('Refonte du site');
    await api('PUT', `/conversations/${c.id}/labels/${other.id}`);
    await api('PUT', `/conversations/${c.id}/labels/${wanted.id}`);
    await until('deux événements', () => received.length >= 2);
    await quiet();
    expect(received.map((r) => [r.payload.event, r.payload.label?.name, r.payload.conversation?.effectivePriority])).toEqual([
      ['conversation.label_added', 'Projet X', 3],
      ['conversation.priority_changed', undefined, 3],
    ]);
    // Déjà posé : rien de neuf.
    await api('PUT', `/conversations/${c.id}/labels/${wanted.id}`);
    await api('PATCH', `/labels/${other.id}`, { priority: 4 });
    await quiet();
    expect(received).toHaveLength(2);
    await api('DELETE', `/webhooks/${h.id}`);
    for (const l of [wanted, other]) await api('DELETE', `/labels/${l.id}`);
  });

  it('courrier envoyé : annoncé une seule fois, même quand la copie du serveur arrive', async () => {
    const h = await hook({ events: ['message.sent', 'message.received'] });
    const draft = await api<{ id: string }>('POST', '/drafts', { accountId: w.persoId, to: [{ address: 'zoe@exemple.org' }], cc: [], bcc: [], subject: 'Envoi annoncé', bodyText: 'Bonjour' });
    await api('POST', `/drafts/${draft.id}/send`);
    await w.s.app.ctx.drafts.idle();
    await w.s.app.ctx.sync.settle(w.persoId);
    // Envoyé depuis un autre logiciel : la copie apparaît dans « Envoyés ».
    w.perso.imap.deliver(mime({ id: 'ailleurs@exemple.org', from: PERSO.email, to: 'zoe@exemple.org', subject: 'Envoyé ailleurs', ago: 0, text: 'x' }).raw, ['\\Seen'], 'sent');
    await w.s.app.ctx.sync.settle(w.persoId);
    await until('deux envois', () => received.length >= 2);
    await quiet();
    expect(received.map((r) => [r.payload.event, r.payload.message?.subject])).toEqual([['message.sent', 'Envoi annoncé'], ['message.sent', 'Envoyé ailleurs']]);
    await api('DELETE', `/webhooks/${h.id}`);
  });

  it('trois essais espacés, puis le dernier état', async () => {
    let failures = 2;
    answer = (_r, res) => void res.writeHead(failures-- > 0 ? 500 : 200).end();
    const h = await hook({});
    const c = await titled('Attestation');
    await api('PATCH', `/conversations/${c.id}`, { pinned: true });
    await until('troisième essai', () => received.length === 3);
    expect(new Set(received.map((r) => r.headers['x-courrier-delivery'])).size).toBe(1);
    expect(received[1]!.at - received[0]!.at).toBeGreaterThanOrEqual(50);
    expect(received[2]!.at - received[1]!.at).toBeGreaterThanOrEqual(110);
    await until('succès noté', async () => (await api<Webhook[]>('GET', '/webhooks'))[0]?.lastStatus?.ok);
    failures = 99;
    await api('PATCH', `/conversations/${c.id}`, { pinned: false });
    await quiet(600);
    expect(received).toHaveLength(6);
    expect((await api<Webhook[]>('GET', '/webhooks'))[0]?.lastStatus).toMatchObject({ ok: false, status: 500 });
    await api('DELETE', `/webhooks/${h.id}`);
  });

  it('une cible muette ne ralentit ni la synchro ni les autres webhooks', async () => {
    answer = (r, res) => {
      if (r.payload.event !== 'message.received' || r.headers['x-courrier-signature']) res.writeHead(204).end();
    };
    const slow = await hook({ name: 'Muet', events: ['message.received'] });
    const fast = await hook({ name: 'Vif', events: ['message.received'], secret: 'x' });
    const started = Date.now();
    for (let i = 0; i < 4; i++) deliver(`Rafale ${i}`);
    await until('rafale en base', () => w.s.events.filter((e) => e.type === 'message.new' && e.message.subject.startsWith('Rafale')).length === 4);
    await until('le vif a tout reçu', () => received.filter((r) => r.headers['x-courrier-signature']).length === 4);
    expect(Date.now() - started).toBeLessThan(2500);
    const status = await until('délai dépassé', async () => (await api<Webhook[]>('GET', '/webhooks')).find((x) => x.id === slow.id)?.lastStatus);
    expect(status).toMatchObject({ ok: false, error: expect.stringContaining('Pas de réponse') });
    for (const h of [slow, fast]) await api('DELETE', `/webhooks/${h.id}`);
  });

  it('test immédiat ; redirection non suivie ; saisies refusées', async () => {
    const h = await hook({ enabled: false });
    expect(await api('POST', `/webhooks/${h.id}/test`)).toEqual({ ok: true, status: 204 });
    expect(received[0]?.payload.event).toBe('test');
    answer = (_r, res) => void res.writeHead(302, { Location: `${base}/ailleurs` }).end();
    expect(await api('POST', `/webhooks/${h.id}/test`)).toMatchObject({ ok: false, status: 302 });
    expect(received).toHaveLength(2);
    await api('PATCH', `/webhooks/${h.id}`, { url: 'http://127.0.0.1:1/' });
    expect(await api('POST', `/webhooks/${h.id}/test`)).toMatchObject({ ok: false, error: expect.any(String) });
    for (const bad of [{ url: 'ftp://x' }, { url: 'http://a:b@c.fr' }, { events: [] }, { events: ['inconnu'] }, { minPriority: 7 }]) {
      expect((await w.s.call('PATCH', `/webhooks/${h.id}`, bad)).status).toBe(400);
    }
    await api('DELETE', `/webhooks/${h.id}`);
  });
});

describe('liens et actions externes', () => {
  it('relie, met à jour sans doubler, retrouve, retire', async () => {
    const c = await titled('Refonte du site');
    const link = await api<ExternalLink>('POST', `/conversations/${c.id}/links`, { app: 'projets', kind: 'projet', externalId: 12, title: 'Refonte' });
    const again = await api<ExternalLink>('POST', `/conversations/${c.id}/links`, { app: 'projets', kind: 'projet', externalId: '12', url: 'https://projets.exemple/12' });
    expect(again).toMatchObject({ id: link.id, title: 'Refonte', url: 'https://projets.exemple/12', externalId: '12' });
    expect(await api('GET', '/links?app=projets&kind=projet&externalId=12')).toEqual([again]);
    expect(await api('GET', '/links?app=autre')).toEqual([]);
    expect((await api<ConversationDetail>('GET', `/conversations/${c.id}`)).links).toEqual([again]);
    expect((await w.s.call('POST', `/conversations/${c.id}/links`, { app: 'a', kind: 'b', externalId: 'c', url: 'javascript:alert(1)' })).status).toBe(400);
    await api('DELETE', `/conversations/${c.id}/links/${link.id}`);
    expect((await w.s.call('DELETE', `/conversations/${c.id}/links/${link.id}`)).status).toBe(404);
  });

  it('action : envoie la conversation, enregistre le lien renvoyé, borne la réponse', async () => {
    const a = await api<ExternalAction>('POST', '/external-actions', { name: 'Créer un projet', app: 'projets', url: `${base}/action`, enabled: true });
    const c = await titled('Refonte du site');
    const run = (): Promise<ExternalActionResult> => api('POST', `/conversations/${c.id}/external-actions/${a.id}`);
    const reply = (body: string, status = 201) => {
      answer = (_r, res) => void res.writeHead(status, { 'content-type': 'application/json' }).end(body);
    };
    reply(JSON.stringify({ link: { kind: 'projet', externalId: 77, title: 'Refonte' } }));
    expect(await run()).toMatchObject({ ok: true, status: 201, link: { app: 'projets', externalId: '77', conversationId: c.id } });
    expect(received[0]?.payload).toMatchObject({ event: 'action.run', actionId: a.id, conversation: { id: c.id }, message: { conversationId: c.id } });
    expect(received[0]?.payload.conversation).not.toHaveProperty('messages');
    reply('pas du JSON', 200);
    expect(await run()).toEqual({ ok: true, status: 200 });
    reply(JSON.stringify({ link: { kind: 'projet', externalId: 'x', url: 'javascript:alert(1)' } }));
    expect(await run()).toMatchObject({ ok: true, error: expect.stringContaining('refusé') });
    reply(JSON.stringify({ link: { kind: 'projet', externalId: 'y', title: 'z'.repeat(100_000) } }));
    expect(await run()).toMatchObject({ ok: true, error: expect.stringContaining('volumineuse') });
    reply('{}', 500);
    expect(await run()).toMatchObject({ ok: false, status: 500 });
    expect(await api('GET', `/links?app=projets`)).toHaveLength(1);
    await api('PATCH', `/external-actions/${a.id}`, { enabled: false });
    expect(await run()).toMatchObject({ ok: false });
    await api('DELETE', `/external-actions/${a.id}`);
    expect(await api('GET', '/external-actions')).toEqual([]);
  });
});

describe('OpenAPI', () => {
  it('décrit exactement les routes du serveur', async () => {
    const doc = await api<{ openapi: string; paths: Record<string, Record<string, unknown>> }>('GET', '/openapi.json');
    expect(doc.openapi).toBe('3.1.0');
    const described = Object.entries(doc.paths).flatMap(([p, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${p}`)).sort();
    const real = w.s.app.ctx.routes.map((r) => `${r.method} ${r.url.replace('/api/v1', '').replace(/:(\w+)/g, '{$1}')}`).sort();
    expect(real.length).toBeGreaterThan(70);
    expect(described).toEqual(real);
  });

  it('les vraies réponses respectent les schémas', async () => {
    const label = await api<Label>('POST', '/labels', { name: 'Schéma', description: 'd', notify: { sound: true } });
    const c = await titled('toiture');
    await api('PUT', `/conversations/${c.id}/labels/${label.id}`);
    await api('POST', `/conversations/${c.id}/links`, { app: 'a', kind: 'b', externalId: 'c' });
    await api('POST', '/rules', { name: 'r', conditions: { match: 'all', subject: { mode: 'variant', value: 'toiture' } }, target: { kind: 'label', labelId: label.id, scope: 'conversation' } });
    const m = (await api<ConversationDetail>('GET', `/conversations/${c.id}`)).messages[0]!;
    type Operation = { responses: Record<string, { content?: Record<string, { schema: object }> }> };
    const doc = await api<{ paths: Record<string, Record<string, Operation>>; components: object }>('GET', '/openapi.json');
    const ajv = new Ajv({ strict: false, allErrors: true });
    addFormats(ajv);
    const calls: Array<[string, string, string, unknown?]> = [
      ['GET', '/overview', '/overview'], ['GET', '/accounts', '/accounts'], ['GET', '/accounts/{id}/folders', `/accounts/${w.persoId}/folders`],
      ['GET', '/conversations', '/conversations?view=all'], ['GET', '/conversations/{id}', `/conversations/${c.id}`], ['GET', '/messages', '/messages?view=all'],
      ['GET', '/messages/{id}', `/messages/${m.id}`], ['GET', '/drafts', '/drafts'], ['GET', '/labels', '/labels'], ['GET', '/rules', '/rules'], ['GET', '/settings', '/settings'],
      ['GET', '/tokens', '/tokens'], ['GET', '/webhooks', '/webhooks'], ['GET', '/links', '/links'], ['GET', '/contacts', '/contacts?q=he'], ['GET', '/push/public-key', '/push/public-key'],
      ['POST', '/rules/suggest', '/rules/suggest', { messageId: m.id }], ['POST', '/rules/preview', '/rules/preview', { conditions: { match: 'all', hasAttachment: true } }],
      ['POST', '/drafts/prepare', '/drafts/prepare', { mode: 'reply', relatedMessageId: m.id }], ['GET', '/auth/status', '/auth/status'],
    ];
    for (const [method, path, url, body] of calls) {
      const schema = doc.paths[path]?.[method.toLowerCase()]?.responses['200']?.content?.['application/json']?.schema;
      const validate = ajv.compile({ ...schema, components: doc.components });
      const ok = validate(await api(method, url, body));
      expect({ url, errors: ok ? [] : validate.errors }).toEqual({ url, errors: [] });
    }
  });
});
