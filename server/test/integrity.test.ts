/** Intégrité du vrai courrier : ce que Courrier n'a pas le droit de faire à une boîte (docs/REVIEW.md, partie 1). */
import { afterEach, describe, expect, it } from 'vitest';
import type { Account, Draft, Label, MessageDetail, MessageSummary, Page } from '@courrier/shared';
import { mime, PERSO, personalCorpus, type Corpus } from '../src/demo/corpus';
import { FULL_PLUGINS, type FakeFolder, type FakeImap, type FakeImapOptions } from '../src/demo/mail-servers';
import { assignRoles } from '../src/mail/roles';
import { accountInput, mailHost, stopHosts, TestServer, until, type MailHost } from './helpers';

let s: TestServer | undefined;
let hosts: MailHost[] = [];
afterEach(async () => {
  await s?.stop();
  await stopHosts(...hosts);
  s = undefined;
  hosts = [];
});

async function one(options: Parameters<typeof mailHost>[2] = {}, corpus: Corpus = personalCorpus(), extra = {}): Promise<{ s: TestServer; h: MailHost; id: string }> {
  const h = await mailHost(PERSO, corpus, options);
  hosts.push(h);
  s = await TestServer.start();
  const a = await s.ok<Account>('POST', '/accounts', accountInput(h, extra));
  await s.app.ctx.sync.settle();
  return { s, h, id: a.id };
}
const list = async (srv: TestServer, view: string): Promise<MessageSummary[]> => (await srv.ok<Page<MessageSummary>>('GET', `/messages?view=${view}&limit=200`)).items;
const FOLDERS: FakeFolder[] = ['inbox', 'sent', 'drafts', 'archive', 'trash', 'spam'];
const snapshot = (imap: FakeImap): string =>
  JSON.stringify(FOLDERS.map((f) => [f, imap.mailbox(f).messages.map((m) => [m.uid, m.raw, m.flags.filter((x) => x !== '\\Recent').sort()])]));
const letter = (id: string, subject: string, extra = {}) => mime({ id, from: 'Zoé <zoe@exemple.org>', to: PERSO.email, subject, ago: 1, text: `Bonjour ${subject}`, ...extra });
const find = async (srv: TestServer, view: string, subject: string): Promise<MessageSummary> => {
  const m = (await list(srv, view)).find((x) => x.subject === subject);
  if (!m) throw new Error(`absent de ${view} : ${subject}`);
  return m;
};

/** Sans MOVE ni UIDPLUS : le serveur le plus pauvre, où les replis comptent. */
const POOR = ['LITERALPLUS', 'SPECIAL-USE'];

describe('première synchro et lecture', () => {
  it('ne modifient rien sur le serveur, pas même « lu »', async () => {
    const corpus = personalCorpus();
    const h = await mailHost(PERSO, corpus);
    hosts.push(h);
    const before = snapshot(h.imap);
    s = await TestServer.start();
    await s.ok<Account>('POST', '/accounts', accountInput(h));
    await s.app.ctx.sync.settle();
    await until('extraits', () => (s?.app.ctx.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE preview_done = 0').get() as { n: number }).n === 0);
    for (const view of ['all', 'inbox', 'sent']) for (const m of await list(s, view)) await s.ok<MessageDetail>('GET', `/messages/${m.id}`);
    for (const d of await s.ok<Draft[]>('GET', '/drafts')) await s.ok('GET', `/drafts/${d.id}`);
    await s.app.ctx.sync.settle();
    expect(snapshot(h.imap)).toBe(before);
    const verbs = new Set(h.imap.commands.map((c) => c.split(' ').slice(0, c.startsWith('UID') ? 2 : 1).join(' ').toUpperCase()));
    for (const v of ['STORE', 'UID STORE', 'COPY', 'UID COPY', 'MOVE', 'UID MOVE', 'EXPUNGE', 'UID EXPUNGE', 'APPEND', 'CREATE', 'DELETE', 'RENAME', 'CLOSE', 'SELECT', 'SUBSCRIBE']) expect(verbs.has(v), v).toBe(false);
    expect(verbs.has('EXAMINE')).toBe(true);
    expect(h.imap.commands.filter((c) => /FETCH/.test(c) && /\bBODY\[|RFC822(?!\.SIZE)/.test(c))).toEqual([]);
  });
});

describe('déplacer sans perdre', () => {
  it('sans MOVE : copie refusée, l’original n’est pas effacé', async () => {
    const { s, h } = await one({ plugins: POOR });
    const m = (await list(s, 'inbox'))[0] as MessageSummary;
    const count = h.imap.mailbox('inbox').messages.length;
    const restore = h.imap.refuse('UID COPY');
    expect((await s.call('POST', `/messages/${m.id}/actions`, { action: 'archive' })).status).toBe(502);
    restore();
    expect(h.imap.mailbox('inbox').messages).toHaveLength(count);
    expect(h.imap.mailbox('inbox').messages.some((x) => x.flags.includes('\\Deleted'))).toBe(false);
    expect((await s.ok<MessageDetail>('GET', `/messages/${m.id}`)).folderRole).toBe('inbox');
  });

  it('sans UIDPLUS : n’efface pas les messages marqués supprimés par un autre logiciel', async () => {
    const corpus = personalCorpus();
    corpus.inbox = [...(corpus.inbox ?? []), { ...letter('marque@x.fr', 'Marqué ailleurs'), flags: ['\\Deleted', '\\Seen'] }, letter('mien@x.fr', 'À archiver')];
    const { s, h } = await one({ plugins: POOR }, corpus);
    // Marqué supprimé : comme dans les autres logiciels, il n'est plus montré.
    expect((await list(s, 'inbox')).some((m) => m.subject === 'Marqué ailleurs')).toBe(false);
    const m = await find(s, 'inbox', 'À archiver');
    await s.ok('POST', `/messages/${m.id}/actions`, { action: 'archive' });
    expect(h.imap.find('inbox', 'marque@x.fr')).toBeDefined();
    expect(h.imap.find('archive', 'mien@x.fr')).toBeDefined();
    expect(h.imap.find('inbox', 'mien@x.fr')?.flags).toContain('\\Deleted');
    await s.app.ctx.sync.settle();
    expect((await list(s, 'all')).filter((x) => x.subject === 'À archiver').map((x) => x.folderRole)).toEqual(['archive']);
  });

  it('déplacé ailleurs entre-temps : ni erreur fatale, ni fantôme', async () => {
    const { s, h } = await one({}, { inbox: [letter('a@x.fr', 'Un'), letter('b@x.fr', 'Deux')] });
    const m = await find(s, 'inbox', 'Un');
    const raw = h.imap.find('inbox', 'a@x.fr')?.raw ?? '';
    h.imap.removeSilently('inbox', 'a@x.fr');
    h.imap.mailbox('spam').messages.push({ raw, flags: [], uid: 900 });
    await s.ok('POST', `/messages/${m.id}/actions`, { action: 'archive' });
    await s.app.ctx.sync.settle();
    expect((await list(s, 'all')).map((x) => x.subject)).toEqual(['Deux']);
    expect(h.imap.mailbox('archive').messages).toHaveLength(0);
    expect(h.imap.find('spam', 'a@x.fr')).toBeDefined();
  });

  it('boîte recréée (UIDVALIDITY) avant que la synchro ne le sache : aucun autre message n’est touché', async () => {
    const { s, h } = await one({}, { inbox: [letter('a@x.fr', 'Un'), letter('b@x.fr', 'Deux'), letter('c@x.fr', 'Trois')] });
    const m = await find(s, 'inbox', 'Un');
    const box = h.imap.mailbox('inbox');
    // Même UID, autre message : la restauration d'une sauvegarde renumérote.
    box.uidvalidity = 4242;
    const [a, b, c] = box.messages;
    if (!a || !b || !c) throw new Error();
    [a.uid, b.uid, c.uid] = [30, 1, 2].map((n) => n) as [number, number, number];
    const uid = (s.app.ctx.db.prepare('SELECT uid FROM messages WHERE id = ?').get(m.id) as { uid: number }).uid;
    b.uid = uid;
    box.uidnext = 31;
    expect((await s.call('POST', `/messages/${m.id}/actions`, { action: 'trash' })).status).toBe(409);
    expect((await s.call('POST', `/messages/${m.id}/actions`, { action: 'markRead' })).status).not.toBe(500);
    expect(h.imap.mailbox('trash').messages).toHaveLength(0);
    expect(h.imap.find('inbox', 'b@x.fr')?.flags).not.toContain('\\Seen');
    await s.app.ctx.sync.settle();
    await s.ok('POST', `/messages/${m.id}/actions`, { action: 'trash' });
    expect(h.imap.mailbox('trash').messages.map((x) => /Message-ID: <(.*?)>/.exec(x.raw)?.[1])).toEqual(['a@x.fr']);
  });

  it('UIDVALIDITY changé : libellés posés à la main conservés', async () => {
    const { s, h } = await one({}, { inbox: [letter('a@x.fr', 'Un'), letter('b@x.fr', 'Deux')] });
    const m = await find(s, 'inbox', 'Un');
    const l = await s.ok<Label>('POST', '/labels', { name: 'Précieux' });
    await s.ok('PUT', `/conversations/${m.conversationId}/labels/${l.id}`);
    h.imap.mailbox('inbox').uidvalidity = 777;
    h.imap.removeSilently('inbox', 'b@x.fr');
    await s.app.ctx.sync.settle();
    expect((await list(s, 'inbox')).map((x) => [x.id, x.conversationId])).toEqual([[m.id, m.conversationId]]);
    expect((await s.ok('GET', `/conversations/${m.conversationId}`)).labelIds).toEqual([l.id]);
  });
});

describe('Message-ID répété par un automate', () => {
  it('les courriers restent distincts, et une action n’en touche qu’un', async () => {
    const { s, h } = await one({}, { inbox: [letter('fixe@robot.fr', 'Rapport lundi', { ago: 50 }), letter('fixe@robot.fr', 'Rapport mardi', { ago: 26 }), letter('fixe@robot.fr', 'Rapport mercredi', { ago: 2 })] });
    expect(await list(s, 'all')).toHaveLength(3);
    await s.ok('POST', `/messages/${(await find(s, 'inbox', 'Rapport mardi')).id}/actions`, { action: 'trash' });
    expect(h.imap.mailbox('inbox').messages).toHaveLength(2);
    await s.app.ctx.sync.settle();
    expect((await list(s, 'inbox')).map((m) => m.subject).sort()).toEqual(['Rapport lundi', 'Rapport mercredi']);
  });

  it('identifiant contenu dans un autre : la recherche IMAP par sous-chaîne ne trompe pas', async () => {
    const { s, h } = await one({ plugins: POOR }, { inbox: [letter('1@x.fr', 'Court')] });
    const m = await find(s, 'inbox', 'Court');
    await s.ok('POST', `/messages/${m.id}/actions`, { action: 'archive' });
    h.imap.deliver(letter('21@x.fr', 'Long').raw, [], 'archive');
    await s.app.ctx.sync.settle();
    // Sans COPYUID, l'UID d'arrivée reste provisoire un moment : Courrier le recherche alors par Message-ID.
    s.app.ctx.db.prepare('UPDATE messages SET uid = -99 WHERE id = ?').run(m.id);
    await s.ok('POST', `/messages/${m.id}/actions`, { action: 'trash' });
    expect(h.imap.find('trash', '<1@x.fr>')).toBeDefined();
    expect(h.imap.find('trash', '<21@x.fr>')).toBeUndefined();
  });
});

describe('brouillons d’un autre logiciel', () => {
  const foreign = (): Corpus => ({ drafts: [letter('b-1@ailleurs.fr', 'Écrit ailleurs', { flags: ['\\Draft'] }), letter('b-2@ailleurs.fr', 'À jeter', { flags: ['\\Draft'] })] });

  const servers: Array<[string, Partial<FakeImapOptions>, Record<string, unknown>]> = [
    ['serveur moderne', {}, {}],
    ['serveur sans MOVE ni UIDPLUS', { plugins: POOR }, {}],
    ['Gmail', { plugins: [...FULL_PLUGINS, 'X-GM-EXT-1'], gmail: true }, { providerId: 'gmail' }],
  ];
  for (const [name, options, extra] of servers) {
    it(`${name} : l’original part à la corbeille, nos propres versions ne s’y entassent pas`, async () => {
      const { s, h } = await one(options, foreign(), extra);
      const drafts = await s.ok<Draft[]>('GET', '/drafts');
      const edit = drafts.find((d) => d.subject === 'Écrit ailleurs') as Draft;
      const full = await s.ok<Draft>('GET', `/drafts/${edit.id}`);
      for (const text of ['Version 1', 'Version 2']) {
        await s.ok('PUT', `/drafts/${edit.id}`, { ...full, bodyText: text });
        await new Promise((r) => setTimeout(r, 80));
        await s.app.ctx.drafts.idle();
        await s.app.ctx.sync.settle();
        await s.app.ctx.drafts.idle();
      }
      const live = (f: FakeFolder) => h.imap.mailbox(f).messages.filter((m) => !m.flags.includes('\\Deleted'));
      expect(live('trash').map((m) => /Subject: (.*)/.exec(m.raw)?.[1])).toEqual([/Subject: (.*)/.exec(letter('x', 'Écrit ailleurs').raw)?.[1]]);
      expect(live('trash')[0]?.raw).not.toContain('X-Courrier-Draft');
      expect(live('drafts').filter((m) => m.raw.includes(`X-Courrier-Draft: ${edit.id}`))).toHaveLength(1);

      await s.ok('DELETE', `/drafts/${drafts.find((d) => d.subject === 'À jeter')?.id}`);
      await s.app.ctx.drafts.idle();
      expect(live('trash').some((m) => m.raw.includes('b-2@ailleurs.fr'))).toBe(true);
      expect(live('drafts').some((m) => m.raw.includes('b-2@ailleurs.fr'))).toBe(false);
    });
  }
});

describe('dossiers', () => {
  it('ne crée pas un second « Envoyés » quand la liste des dossiers n’a pas encore été lue', async () => {
    const { s, h, id } = await one();
    s.app.ctx.db.prepare("DELETE FROM folders WHERE role = 'sent'").run();
    const folder = await s.app.ctx.sync.ensureRoleFolder(id, 'sent');
    expect(folder.path).toBe('Envoyés');
    expect(h.imap.commands.some((c) => c.startsWith('CREATE'))).toBe(false);
  });

  it('Gmail : un libellé « Archives » ne détourne pas l’archivage', () => {
    const f = (path: string, specialUse?: string, specialUseSource?: 'extension' | 'name') => ({ path, name: path.split('/').pop() ?? path, selectable: true, ...(specialUse ? { specialUse } : {}), ...(specialUseSource ? { specialUseSource } : {}) });
    const roles = assignRoles([f('INBOX'), f('Archives', '\\Archive', 'name'), f('[Gmail]/Tous les messages', '\\All', 'extension')]);
    expect(roles.get('Archives')).toBe('other');
    expect(roles.get('[Gmail]/Tous les messages')).toBe('all');
    expect(assignRoles([f('INBOX'), f('Archives', '\\Archive', 'name')]).get('Archives')).toBe('archive');
  });

  it('copie dans « Envoyés » coupée après l’enregistrement : pas de doublon au nouvel essai', async () => {
    const { s, h, id } = await one({}, { inbox: [letter('a@x.fr', 'Un')] });
    let cut = false;
    // Le message est rangé, mais la réponse ne revient jamais.
    const restore = h.imap.intercept('APPEND', ({ connection, parsed }, next) => {
      if (!cut && JSON.stringify(parsed.attributes).includes('Une seule copie') && !JSON.stringify(parsed.attributes).includes('X-Courrier-Draft')) {
        cut = true;
        connection.send = () => {};
        next();
        h.imap.dropConnections();
      } else next();
    });
    const d = await s.ok<Draft>('POST', '/drafts', { accountId: id, to: [{ address: 'y@y.fr' }], subject: 'Une seule copie', bodyText: 'ok' });
    await s.ok('POST', `/drafts/${d.id}/send`);
    await s.app.ctx.drafts.idle();
    restore();
    expect(cut).toBe(true);
    expect(h.imap.mailbox('sent').messages.filter((m) => m.raw.includes('Une seule copie'))).toHaveLength(1);
    expect(h.smtp.received).toHaveLength(1);
  }, 15_000);
});

describe('courrier mal formé', () => {
  it('un message que le serveur ne sait pas décrire est montré quand même, et ne bloque pas les suivants', async () => {
    const h = await mailHost(PERSO, { inbox: [letter('ok-1@x.fr', 'Avant'), letter('casse@x.fr', 'Cassé à é', { ago: 2 }), letter('ok-2@x.fr', 'Après')] });
    hosts.push(h);
    // Réponse amputée du message 2 dès que l'on demande sa structure.
    h.imap.intercept('UID FETCH', ({ connection, parsed }, next) => {
      const text = JSON.stringify(parsed.attributes);
      const box = connection.selectedMailbox;
      const all = box.messages;
      if (text.includes('BODYSTRUCTURE')) box.messages = all.filter((m: { raw: string }) => !m.raw.includes('casse@x.fr'));
      next();
      box.messages = all;
    });
    s = await TestServer.start();
    await s.ok('POST', '/accounts', accountInput(h));
    await s.app.ctx.sync.settle();
    const inbox = await list(s, 'inbox');
    expect(inbox.map((m) => m.subject).sort()).toEqual(['Après', 'Avant', 'Cassé à é']);
    const broken = inbox.find((m) => m.subject.startsWith('Cassé'));
    expect(broken?.from).toEqual({ name: 'Zoé', address: 'zoe@exemple.org' });
    expect((await s.ok<MessageDetail>('GET', `/messages/${broken?.id}`)).bodyText).toContain('Bonjour Cassé');
  });
});
