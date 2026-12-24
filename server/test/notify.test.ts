import { execFileSync } from 'node:child_process';
import { createECDH, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Account, ConversationSummary, Label, Rule } from '@courrier/shared';
import { DEFAULT_SETTINGS } from '@courrier/shared';
import { mime, PERSO, personalCorpus } from '../src/demo/corpus';
import { sendWebPush, type PushOptions, type PushOutcome } from '../src/notify/push';
import { accountInput, mailHost, stopHosts, testConfig, TestServer, until, type MailHost } from './helpers';

const TZ = 'Pacific/Kiritimati';
let s: TestServer;
let host: MailHost;
let seq = 0;
let outcome: PushOutcome = { ok: true };
const pushed: Array<{ endpoint: string; payload: Record<string, unknown>; options: PushOptions }> = [];

const subscription = (endpoint = 'https://push.exemple/abc') => {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { endpoint, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } };
};

beforeAll(async () => {
  process.env.TZ = TZ;
  host = await mailHost(PERSO, personalCorpus());
  s = await TestServer.start(testConfig(), {
    push: async (sub, payload, options) => {
      pushed.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) as Record<string, unknown>, options });
      return outcome;
    },
  });
  await s.ok('POST', '/push/subscriptions', subscription());
  await s.ok<Account>('POST', '/accounts', accountInput(host));
  await s.app.ctx.sync.settle();
});
afterAll(async () => {
  await s.stop();
  await stopHosts(host);
});
beforeEach(async () => {
  outcome = { ok: true };
  await s.ok('PATCH', '/settings', { notifications: { ...DEFAULT_SETTINGS.notifications, quietHours: { enabled: false, start: '22:00', end: '07:00' } } });
});

/** Livre un courrier, attend son traitement, et renvoie les notifications (SSE) et envois push qu'il a produits. */
async function receive(subject: string, extra: { from?: string; ago?: number; id?: string; replyTo?: string[]; folder?: 'inbox' | 'archive'; flags?: string[] } = {}) {
  const id = extra.id ?? `n-${++seq}@exemple.org`;
  const [events, pushes] = [s.events.length, pushed.length];
  host.imap.deliver(mime({ id, from: extra.from ?? 'Zoé Blin <zoe@exemple.org>', to: PERSO.email, subject, ago: extra.ago ?? 0, text: 'Corps du message', ...(extra.replyTo ? { replyTo: extra.replyTo } : {}) }).raw, extra.flags ?? [], extra.folder);
  if (extra.folder) await s.app.ctx.sync.settle();
  const event = await until(subject, () => s.events.slice(events).find((e) => e.type === 'message.new' && e.message.subject === subject));
  if (event.type !== 'message.new') throw new Error();
  await s.app.ctx.notifications.idle();
  await s.app.ctx.rules.idle();
  return {
    conversationId: event.conversation.id,
    events: s.events.slice(events).flatMap((e) => (e.type === 'notification' ? [e.notification] : [])),
    pushes: pushed.slice(pushes),
  };
}

describe('décision', () => {
  it('rien pendant la synchro initiale', () => {
    expect(s.events.some((e) => e.type === 'notification')).toBe(false);
    expect(pushed).toEqual([]);
  });

  it('courrier normal : silencieux, par SSE et par push', async () => {
    const r = await receive('Bonjour');
    expect(r.events).toEqual([expect.objectContaining({ title: 'Zoé Blin', body: 'Bonjour\nCorps du message', priority: 2, sound: false, conversationId: r.conversationId })]);
    expect(r.pushes).toHaveLength(1);
    expect(r.pushes[0]?.payload).toEqual({ title: 'Zoé Blin', body: 'Bonjour\nCorps du message', tag: r.conversationId, url: `/c/${r.conversationId}`, priority: 2, silent: true, requireInteraction: false });
    expect(r.pushes[0]?.options).toMatchObject({ urgency: 'normal', topic: r.conversationId });
  });

  it('suit la priorité, la surcharge du libellé et la sourdine', async () => {
    const urgent = await s.ok<Label>('POST', '/labels', { name: 'Urgent', priority: 4 });
    const low = await s.ok<Label>('POST', '/labels', { name: 'Bas mais utile', priority: 1, notify: { enabled: true, sound: true } });
    const by = (word: string, labelId: string) => s.ok<Rule>('POST', '/rules', { name: word, conditions: { match: 'all', subject: { mode: 'contains', value: word } }, target: { kind: 'label', labelId, scope: 'conversation' } });
    await by('incendie', urgent.id);
    await by('compost', low.id);
    const hot = await receive('Incendie au local', { id: 'feu@exemple.org' });
    expect(hot.pushes[0]).toMatchObject({ payload: { priority: 4, silent: false, requireInteraction: true }, options: { urgency: 'high' } });
    // Priorité basse : muette par défaut, mais ce libellé la rend sonore.
    expect((await receive('Compost collectif')).events[0]).toMatchObject({ priority: 1, sound: true });
    await s.ok('PATCH', `/conversations/${hot.conversationId}`, { muted: true });
    expect((await receive('Re: Incendie au local', { replyTo: ['feu@exemple.org'] })).events).toEqual([]);
  });

  it('heures de silence au fuseau du serveur, traversées par l’urgent seulement', async () => {
    const at = (shift: number): string => new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(Date.now() + shift * 60_000);
    await s.ok('PATCH', '/settings', { notifications: { quietHours: { enabled: true, start: at(-5), end: at(10) } } });
    expect((await receive('Discret')).pushes).toEqual([]);
    expect((await receive('Incendie encore')).pushes).toHaveLength(1);
    await s.ok('PATCH', '/settings', { notifications: { quietHours: { enabled: true, start: at(10), end: at(20) } } });
    expect((await receive('De jour')).pushes).toHaveLength(1);
    expect((await s.call('PATCH', '/settings', { notifications: { quietHours: { start: '25:99' } } })).status).toBe(400);
  });

  it('ni courrier déjà lu, ni ancien, ni hors réception (sauf réglage), ni archivé par règle', async () => {
    expect((await receive('Déjà lu', { flags: ['\\Seen'] })).events).toEqual([]);
    expect((await receive('Vieux', { ago: 72 })).events).toEqual([]);
    expect((await receive('Rangé', { folder: 'archive' })).events).toEqual([]);
    await s.ok('PATCH', '/settings', { notifications: { onlyInbox: false } });
    expect((await receive('Rangé mais suivi', { folder: 'archive' })).events).toHaveLength(1);
    await s.ok('PATCH', '/settings', { notifications: { onlyInbox: true } });
    const label = await s.ok<Label>('POST', '/labels', { name: 'Pub' });
    await s.ok('POST', '/rules', { name: 'pub', conditions: { match: 'all', participants: { values: ['@pub.exemple'], fields: ['from'], mode: 'any' } }, target: { kind: 'label', labelId: label.id, scope: 'conversation' }, actions: { archive: true } });
    expect((await receive('Soldes', { from: 'x@pub.exemple' })).events).toEqual([]);
  });

  it('jamais deux fois pour le même courrier', async () => {
    expect((await receive('Unique', { id: 'unique@exemple.org' })).events).toHaveLength(1);
    host.imap.removeSilently('inbox', 'Message-ID: <unique@');
    await s.app.ctx.sync.settle();
    expect((await receive('Unique', { id: 'unique@exemple.org' })).events).toEqual([]);
  });
});

describe('Web Push', () => {
  it('clé publique stable, clé privée chiffrée, abonnements validés', async () => {
    const { publicKey } = await s.ok<{ publicKey: string }>('GET', '/push/public-key');
    expect(Buffer.from(publicKey, 'base64url')).toHaveLength(65);
    const secret = s.app.ctx.notifications.keys().privateKey;
    expect(JSON.stringify(s.app.ctx.db.prepare('SELECT * FROM meta').all())).not.toContain(secret);
    expect((await s.call('POST', '/push/subscriptions', { ...subscription(), endpoint: 'http://push.exemple/x' })).status).toBe(400);
    expect((await s.call('POST', '/push/subscriptions', { endpoint: 'https://push.exemple/x', keys: { p256dh: 'AA', auth: 'AA' } })).status).toBe(400);
  });

  it('essai, échec signalé, abonnement mort retiré', async () => {
    const before = pushed.length;
    expect((await s.call('POST', '/push/test', { priority: 3 })).status).toBe(204);
    expect(pushed[before]?.payload).toMatchObject({ priority: 3, silent: false });
    outcome = { ok: false, error: 'panne' };
    expect((await s.call('POST', '/push/test', { priority: 3 })).status).toBe(502);
    outcome = { ok: false, gone: true };
    await receive('Vers un appareil perdu');
    expect(s.app.ctx.db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get()).toEqual({ n: 0 });
    // Sans appareil abonné, l'essai passe quand même par l'application ouverte.
    expect((await s.call('POST', '/push/test', { priority: 3 })).status).toBe(204);
  });

  it('l’envoi réel est chiffré, signé, et reconnaît un abonnement expiré', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-push-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=127.0.0.1', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem')], { stdio: 'ignore' });
    let status = 201;
    let seen: { headers: Record<string, unknown>; body: Buffer } | undefined;
    const server = https.createServer({ key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')) }, (req, res) => {
      const parts: Buffer[] = [];
      req.on('data', (c: Buffer) => parts.push(c)).on('end', () => {
        seen = { headers: req.headers, body: Buffer.concat(parts) };
        res.writeHead(status).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const previous = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // Certificat de test, serveur local.
    try {
      const target = subscription(`https://127.0.0.1:${(server.address() as AddressInfo).port}/p`);
      const options: PushOptions = { urgency: 'high', topic: 'abc', ttl: 60, vapid: { subject: 'mailto:courrier@example.com', ...s.app.ctx.notifications.keys() } };
      expect(await sendWebPush(target, '{"title":"secret en clair"}', options)).toEqual({ ok: true });
      expect(seen?.headers).toMatchObject({ urgency: 'high', topic: 'abc', ttl: '60', 'content-encoding': 'aes128gcm', authorization: expect.stringMatching(/^vapid t=/) });
      expect(seen?.body.toString('latin1')).not.toContain('secret');
      status = 410;
      expect(await sendWebPush(target, '{}', options)).toMatchObject({ ok: false, gone: true });
    } finally {
      if (previous === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previous;
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

it('la conversation garde sa priorité affichée', async () => {
  const items = (await s.ok<{ items: ConversationSummary[] }>('GET', '/conversations?view=all&minPriority=4')).items;
  expect(items.map((c) => c.title).sort()).toEqual(['Incendie au local', 'Incendie encore']);
});
