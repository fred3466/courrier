/** Serveurs aux capacités réduites, particularités de Gmail, erreurs de connexion. */
import { afterEach, describe, expect, it } from 'vitest';
import type { Account, ConversationSummary, Folder, MessageSummary, Page } from '@courrier/shared';
import { mime, PERSO, personalCorpus } from '../src/demo/corpus';
import { FULL_PLUGINS } from '../src/demo/mail-servers';
import { accountInput, mailHost, stopHosts, TestServer, until, type MailHost } from './helpers';

let s: TestServer | undefined;
let hosts: MailHost[] = [];
afterEach(async () => {
  await s?.stop();
  await stopHosts(...hosts);
  s = undefined;
  hosts = [];
});

async function one(options: Parameters<typeof mailHost>[2], corpus = personalCorpus(), extra = {}): Promise<{ s: TestServer; h: MailHost; id: string }> {
  const h = await mailHost(PERSO, corpus, options);
  hosts.push(h);
  s = await TestServer.start();
  const a = await s.ok<Account>('POST', '/accounts', accountInput(h, extra));
  await s.app.ctx.sync.settle();
  return { s, h, id: a.id };
}
const list = async (srv: TestServer, view: string): Promise<MessageSummary[]> => (await srv.ok<Page<MessageSummary>>('GET', `/messages?view=${view}`)).items;

describe('serveur minimal (ni CONDSTORE, MOVE, UIDPLUS, IDLE, SPECIAL-USE)', () => {
  it('synchronise, agit et envoie quand même', async () => {
    const { s, h, id } = await one({ plugins: ['LITERALPLUS'], specialUse: false });
    expect(await list(s, 'inbox')).toHaveLength(8);
    expect(await list(s, 'sent')).toHaveLength(3);
    const roles = (await s.ok<Folder[]>('GET', `/accounts/${id}/folders`)).map((f) => f.role).sort();
    expect(roles).toEqual(['archive', 'drafts', 'inbox', 'sent', 'spam', 'trash']);

    h.imap.find('inbox', 'Message-ID: <toit-3@')?.flags.push('\\Seen');
    h.imap.deliver(mime({ id: 'min-1@x.fr', from: 'x@x.fr', to: PERSO.email, subject: 'Relève', ago: 0, text: 'bonjour' }).raw);
    await s.app.ctx.sync.settle();
    const inbox = await list(s, 'inbox');
    expect(inbox).toHaveLength(9);
    expect(inbox.find((m) => m.from.name === 'Youssef Amrani')?.flags.seen).toBe(true);

    const m = inbox.find((x) => x.subject === 'Relève');
    await s.ok('POST', `/messages/${m?.id}/actions`, { action: 'archive' });
    expect(h.imap.find('archive', 'min-1@')).toBeDefined();
    expect(h.imap.find('inbox', 'min-1@')).toBeUndefined();
    await s.app.ctx.sync.settle();
    // Même ligne, retrouvée par Message-ID faute d'UID annoncé.
    const all = (await list(s, 'all')).filter((x) => x.subject === 'Relève');
    expect(all.map((x) => [x.id, x.folderRole])).toEqual([[m?.id, 'archive']]);
    await s.ok('POST', `/messages/${m?.id}/actions`, { action: 'markUnread' });
    expect(h.imap.find('archive', 'min-1@')?.flags ?? []).not.toContain('\\Seen');

    const d = await s.ok('POST', '/drafts', { accountId: id, to: [{ address: 'y@y.fr' }], subject: 'Envoi minimal', bodyText: 'ok' });
    await s.ok('POST', `/drafts/${d.id}/send`);
    await s.app.ctx.drafts.idle();
    await s.app.ctx.sync.settle();
    expect((await list(s, 'sent')).filter((x) => x.subject === 'Envoi minimal')).toHaveLength(1);
    expect(h.imap.mailbox('sent').messages.filter((x) => x.raw.includes('Envoi minimal'))).toHaveLength(1);
  });
});

describe('Gmail', () => {
  it('ignore « Tous les messages », y archive, et ne duplique pas les envois', async () => {
    const corpus = personalCorpus();
    corpus.archive = [...(corpus.archive ?? []), ...(corpus.inbox ?? [])];
    const { s, h, id } = await one({ plugins: [...FULL_PLUGINS, 'X-GM-EXT-1'], gmail: true }, corpus, { providerId: 'gmail' });
    const folders = await s.ok<Folder[]>('GET', `/accounts/${id}/folders`);
    expect(folders.find((f) => f.role === 'all')).toMatchObject({ syncEnabled: false, name: 'Tous les messages' });
    expect(await list(s, 'all')).toHaveLength(11);

    const m = (await list(s, 'inbox')).find((x) => x.subject.includes('relevé'));
    await s.ok('POST', `/messages/${m?.id}/actions`, { action: 'archive' });
    await s.app.ctx.sync.settle();
    const archived = (await s.ok<Page<ConversationSummary>>('GET', '/conversations?view=archive&sort=date')).items;
    expect(archived.map((c) => c.id)).toEqual([m?.conversationId]);

    const d = await s.ok('POST', '/drafts', { accountId: id, to: [{ address: 'y@y.fr' }], subject: 'Par Gmail', bodyText: 'ok' });
    await s.ok('POST', `/drafts/${d.id}/send`);
    await s.app.ctx.drafts.idle();
    // Gmail range lui-même la copie : la synchro la relie au message déjà affiché.
    expect(h.imap.find('sent', 'Par Gmail')).toBeUndefined();
    h.imap.deliver(h.smtp.received[0]?.raw ?? '', ['\\Seen'], 'sent');
    await s.app.ctx.sync.settle();
    expect((await list(s, 'sent')).filter((x) => x.subject === 'Par Gmail')).toHaveLength(1);
  });
});

describe('erreurs', () => {
  it('classe les échecs du test de connexion', async () => {
    const h = await mailHost(PERSO, {});
    hosts.push(h);
    s = await TestServer.start();
    const bad = await s.ok('POST', '/accounts/test', accountInput(h, { password: 'faux' }));
    expect([bad.imap.code, bad.smtp.code]).toEqual(['auth', 'auth']);
    const closed = await s.ok('POST', '/accounts/test', accountInput(h, { smtp: { host: '127.0.0.1', port: 1, security: 'none' }, imap: { host: '127.0.0.1', port: h.imap.port, security: 'tls' } }));
    expect(closed.smtp.code).toBe('network');
    expect(closed.imap.code).toBe('tls');
    const refused = await s.call('POST', '/accounts', accountInput(h, { password: 'faux' }));
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatchObject({ code: 'invalid', details: { imap: { ok: false, code: 'auth' } } });
    expect(await s.ok('GET', '/accounts')).toEqual([]);
    expect((await s.ok('POST', '/accounts/test', accountInput(h))).imap.ok).toBe(true);
  });

  it('passe hors ligne puis revient, sans rien perdre', async () => {
    const { s, h, id } = await one({});
    await h.imap.stop();
    await until('hors ligne', async () => (await s.ok<Account[]>('GET', '/accounts'))[0]?.status.state === 'offline');
    expect(await list(s, 'inbox')).toHaveLength(8);
    const m = (await list(s, 'inbox'))[0];
    const r = await s.call('POST', `/messages/${m?.id}/actions`, { action: 'archive' });
    expect(r.status).toBe(502);
    expect((await list(s, 'inbox')).map((x) => x.id)).toContain(m?.id);
    const again = await mailHost(PERSO, personalCorpus());
    hosts.push(again);
    await s.ok('PATCH', `/accounts/${id}`, { imap: { host: '127.0.0.1', port: again.imap.port, security: 'none' } });
    await until('de retour', async () => (await s.ok<Account[]>('GET', '/accounts'))[0]?.status.state === 'idle');
  });
});
