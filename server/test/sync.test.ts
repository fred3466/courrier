import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Account, ConversationDetail, ConversationSummary, Folder, MessageDetail, MessageSummary, Overview, Page } from '@courrier/shared';
import { mime, PERSO } from '../src/demo/corpus';
import { until, world, type World } from './helpers';

let w: World;
beforeAll(async () => {
  w = await world();
});
afterAll(() => w.stop());

const messages = async (view: string, extra = ''): Promise<MessageSummary[]> => (await w.s.ok<Page<MessageSummary>>('GET', `/messages?view=${view}&limit=200${extra}`)).items;
const conversations = async (view: string, extra = ''): Promise<ConversationSummary[]> =>
  (await w.s.ok<Page<ConversationSummary>>('GET', `/conversations?view=${view}&sort=date&limit=200${extra}`)).items;
const byTitle = async (text: string, view = 'all'): Promise<ConversationSummary> => {
  const found = (await conversations(view)).find((c) => c.title.includes(text));
  if (!found) throw new Error(`conversation absente : ${text}`);
  return found;
};

describe('synchro initiale', () => {
  it('attribue les rôles et synchronise les bons dossiers', async () => {
    const folders = await w.s.ok<Folder[]>('GET', `/accounts/${w.persoId}/folders`);
    const roles = Object.fromEntries(folders.map((f) => [f.role, f]));
    expect(roles.sent?.name).toBe('Envoyés');
    expect(roles.inbox?.total).toBe(8);
    expect(roles.trash?.syncEnabled).toBe(false);
    const accounts = await w.s.ok<Account[]>('GET', '/accounts');
    expect(accounts.map((a) => a.status.state)).toEqual(['idle', 'idle']);
    expect(JSON.stringify(accounts)).not.toContain(PERSO.password);
  });

  it('unifie réception, envoyés, brouillons et tout', async () => {
    const inbox = await messages('inbox');
    expect(inbox).toHaveLength(14);
    expect(new Set(inbox.map((m) => m.accountId)).size).toBe(2);
    expect([...inbox].sort((a, b) => b.date.localeCompare(a.date)).map((m) => m.id)).toEqual(inbox.map((m) => m.id));
    expect(await messages('sent')).toHaveLength(4);
    expect((await messages('drafts')).map((m) => m.subject).sort()).toEqual(['Demande de devis photo', 'Re: Réveillon : qui apporte quoi ?']);
    // Courrier d'un compte à l'autre : une seule copie. L'attestation d'il y a 900 h est dans l'archive.
    const all = await messages('all');
    expect(all).toHaveLength(18);
    expect(all.find((m) => m.subject.startsWith('Photos'))?.folderRole).toBe('inbox');
    expect(await messages('inbox', `&accountId=${w.proId}`)).toHaveLength(6);
  });

  it('pagine sans trou ni doublon', async () => {
    const seen: string[] = [];
    let cursor = '';
    for (let i = 0; i < 10; i++) {
      const page = await w.s.ok<Page<MessageSummary>>('GET', `/messages?view=all&limit=5${cursor}`);
      seen.push(...page.items.map((m) => m.id));
      if (!page.nextCursor) break;
      cursor = `&cursor=${page.nextCursor}`;
    }
    expect(seen).toHaveLength(18);
    expect(new Set(seen).size).toBe(18);
    const first = await w.s.ok<Page<ConversationSummary>>('GET', '/conversations?view=all&sort=date&limit=3');
    const second = await w.s.ok<Page<ConversationSummary>>('GET', `/conversations?view=all&sort=date&limit=3&cursor=${first.nextCursor}`);
    expect(new Set([...first.items, ...second.items].map((c) => c.id)).size).toBe(6);
  });

  it('regroupe les fils, reçus et envoyés mêlés', async () => {
    const roof = await byTitle('toiture');
    expect(roof).toMatchObject({ title: 'Réfection de la toiture – devis à valider', messageCount: 4, unreadCount: 2, flagged: true, hasAttachments: true, inInbox: true, lastDirection: 'in', effectivePriority: 2, labelIds: [] });
    expect(roof.participants.map((p) => p.name)).toEqual(['Hélène Marchand', 'Youssef Amrani']);
    expect(roof.heat).toBeGreaterThan(0);
    expect(roof.snippet).toContain('11 janvier');
    const detail = await w.s.ok<ConversationDetail>('GET', `/conversations/${roof.id}`);
    expect(detail.messages.map((m) => m.direction)).toEqual(['in', 'out', 'in', 'in']);
    // Sans en-tête de référence, mais « Re: », même sujet et même interlocuteur.
    expect((await byTitle('Sortie raquettes')).messageCount).toBe(2);
    // Deux factures aux sujets différents restent séparées.
    expect((await conversations('all')).filter((c) => c.title.startsWith('Facture'))).toHaveLength(2);
    const eve = await byTitle('Réveillon');
    expect(eve).toMatchObject({ hasDraft: true, messageCount: 2 });
    const photos = await byTitle('Photos');
    expect(photos).toMatchObject({ messageCount: 1, unreadCount: 1 });
    expect(photos.accountIds).toEqual([w.proId]);
  });

  it('filtre les vues de conversations', async () => {
    expect((await conversations('flagged')).map((c) => c.title)).toEqual(['Réfection de la toiture – devis à valider']);
    expect((await conversations('archive')).map((c) => c.title)).toEqual(["Attestation d'assurance habitation"]);
    expect(await conversations('sent')).toHaveLength(4);
    expect((await conversations('unread')).every((c) => c.unreadCount > 0)).toBe(true);
    const hot = await w.s.ok<Page<ConversationSummary>>('GET', '/conversations?view=inbox&sort=heat');
    expect(hot.items.map((c) => c.heat)).toEqual([...hot.items.map((c) => c.heat)].sort((a, b) => b - a));
    expect((await w.s.call('GET', '/conversations?view=nimporte')).status).toBe(400);
    const o = await w.s.ok<Overview>('GET', '/overview');
    expect(o).toMatchObject({ inboxUnread: 7, draftCount: 2, syncing: false });
    expect(o.byAccount[w.persoId]?.unread).toBe(4);
  });
});

describe('lecture', () => {
  it('renvoie corps, pièces jointes et ne marque pas comme lu', async () => {
    const m = (await messages('inbox')).find((x) => x.subject === 'Facture F-2026-4471');
    const d = await w.s.ok<MessageDetail>('GET', `/messages/${m?.id}`);
    expect(d.bodyText).toContain('23,88 €');
    expect(d.flags.seen).toBe(false);
    expect(d.attachments).toHaveLength(1);
    const file = await w.s.call('GET', `/messages/${m?.id}/attachments/${d.attachments[0]?.id}`);
    expect(file.raw.toString()).toMatch(/^%PDF-1\.4/);
    expect(file.headers['content-disposition']).toContain('attachment; filename="F-2026-4471.pdf"');
  });

  it('assainit le HTML et bloque les images distantes', async () => {
    const m = (await messages('inbox')).find((x) => x.subject.includes('lettre de décembre'));
    const d = await w.s.ok<MessageDetail>('GET', `/messages/${m?.id}`);
    expect(d.hasRemoteImages).toBe(true);
    expect(d.bodyHtml).not.toMatch(/<script|onclick|onload|javascript:|images\.exemple|pisteur|<title/i);
    expect(d.bodyHtml).toContain('target="_blank" rel="noopener noreferrer"');
    expect(d.bodyHtml).toContain('color:#065f46');
    const full = await w.s.ok<MessageDetail>('GET', `/messages/${m?.id}?remoteImages=1`);
    expect(full.bodyHtml).toContain('https://images.exemple.org/jardin.jpg');
    expect(full.hasRemoteImages).toBe(false);
    expect(full.bodyHtml).not.toMatch(/pisteur|<script/i);
  });

  it('intègre les images incluses', async () => {
    const m = (await messages('inbox')).find((x) => x.subject === 'Re: Réveillon : qui apporte quoi ?');
    const d = await w.s.ok<MessageDetail>('GET', `/messages/${m?.id}`);
    expect(d.bodyHtml).toContain('src="data:image/png;base64,');
    expect(d.attachments[0]).toMatchObject({ filename: 'bûche.png', inline: true });
    expect(d.hasAttachments).toBe(false);
  });
});

describe('synchro incrémentale', () => {
  it('reçoit un courrier en direct (IDLE)', async () => {
    const before = await byTitle('Refonte du site');
    w.pro.imap.deliver(mime({ id: 'neuf-1@client-exemple.com', from: 'Inès Roche <ines.roche@client-exemple.com>', to: 'c.dubois@atelier-exemple.fr', subject: 'Re: Refonte du site : maquettes', ago: 0, replyTo: ['site-3@client-exemple.com'], text: 'Mardi 10 h ?' }).raw);
    const event = await until('message.new', () => w.s.events.find((e) => e.type === 'message.new' && e.message.subject.startsWith('Re: Refonte')));
    if (event.type !== 'message.new') throw new Error();
    expect(event.message).toMatchObject({ snippet: 'Mardi 10 h ?', conversationId: before.id });
    expect(event.conversation.messageCount).toBe(before.messageCount + 1);
  });

  it('suit un drapeau, une suppression et un déplacement faits ailleurs', async () => {
    const box = w.perso.imap.mailbox('inbox');
    box.messages.find((m) => m.raw.includes('toit-3@') && m.raw.includes('Message-ID: <toit-3@'))?.flags.push('\\Seen');
    w.perso.imap.removeSilently('inbox', 'Message-ID: <banque-77@');
    const eve = await byTitle('Réveillon');
    const moved = box.messages.filter((m) => /Message-ID: <noel-/.test(m.raw)).map((m) => m.raw);
    w.perso.imap.removeSilently('inbox', 'Message-ID: <noel-');
    for (const raw of moved) w.perso.imap.deliver(raw, [], 'archive');
    await w.s.app.ctx.sync.settle(w.persoId);
    expect((await byTitle('toiture')).unreadCount).toBe(1);
    expect((await conversations('all')).some((c) => c.title.includes('relevé'))).toBe(false);
    const after = await byTitle('Réveillon', 'archive');
    expect(after).toMatchObject({ id: eve.id, inInbox: false, messageCount: 2 });
  });

  it('relit tout le dossier si UIDVALIDITY change', async () => {
    const before = (await messages('inbox', `&accountId=${w.persoId}`)).map((m) => m.subject).sort();
    w.perso.imap.mailbox('inbox').uidvalidity = 987;
    await w.s.app.ctx.sync.settle(w.persoId);
    expect((await messages('inbox', `&accountId=${w.persoId}`)).map((m) => m.subject).sort()).toEqual(before);
  });

  it('se reconnecte après une coupure', async () => {
    w.perso.imap.dropConnections();
    await new Promise((r) => setTimeout(r, 100));
    w.perso.imap.deliver(mime({ id: 'coupure@x.fr', from: 'x@x.fr', to: PERSO.email, subject: 'Après la coupure', ago: 0, text: 'ok' }).raw);
    await until('courrier après coupure', async () => (await messages('inbox')).some((m) => m.subject === 'Après la coupure'));
  });
});
