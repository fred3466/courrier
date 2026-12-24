import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Account, Address, AttachmentMeta, ConversationDetail, ConversationSummary, Draft, DraftInput, MessageSummary, Page } from '@courrier/shared';
import { PERSO } from '../src/demo/corpus';
import { until, world, type World } from './helpers';

let w: World;
beforeAll(async () => {
  w = await world();
});
afterAll(() => w.stop());

const messages = async (view: string): Promise<MessageSummary[]> => (await w.s.ok<Page<MessageSummary>>('GET', `/messages?view=${view}&limit=200`)).items;
const convs = async (view: string): Promise<ConversationSummary[]> => (await w.s.ok<Page<ConversationSummary>>('GET', `/conversations?view=${view}&sort=date`)).items;
const find = async (view: string, text: string): Promise<MessageSummary> => {
  const m = (await messages(view)).find((x) => x.subject.includes(text));
  if (!m) throw new Error(`message absent : ${text}`);
  return m;
};
const idle = (): Promise<void> => w.s.app.ctx.drafts.idle();

describe('actions', () => {
  it('lu, suivi : base et serveur', async () => {
    const m = await find('inbox', 'F-2026-4471');
    expect((await w.s.call('POST', `/messages/${m.id}/actions`, { action: 'markRead' })).status).toBe(204);
    await w.s.ok('POST', `/messages/${m.id}/actions`, { action: 'flag' });
    expect(w.pro.imap.find('inbox', 'Message-ID: <facture-1@')?.flags.sort()).toEqual(['\\Flagged', '\\Seen']);
    expect((await find('inbox', 'F-2026-4471')).flags).toMatchObject({ seen: true, flagged: true });
  });

  it('archive puis remet en réception, sans perdre la conversation', async () => {
    const m = await find('inbox', 'F-2026-4120');
    await w.s.ok('POST', `/messages/${m.id}/actions`, { action: 'archive' });
    expect(w.pro.imap.find('inbox', 'Message-ID: <facture-0@')).toBeUndefined();
    expect(w.pro.imap.find('archive', 'Message-ID: <facture-0@')).toBeDefined();
    await w.s.app.ctx.sync.settle(w.proId);
    expect((await convs('archive')).map((c) => c.id)).toContain(m.conversationId);
    expect((await messages('all')).filter((x) => x.subject.includes('F-2026-4120'))).toHaveLength(1);
    await w.s.ok('POST', `/conversations/${m.conversationId}/actions`, { action: 'moveToInbox' });
    expect((await find('inbox', 'F-2026-4120')).id).toBe(m.id);
  });

  it('corbeille : la conversation quitte les listes et reste dans la vue Corbeille', async () => {
    const m = await find('inbox', 'lettre de décembre');
    await w.s.ok('POST', `/conversations/${m.conversationId}/actions`, { action: 'trash' });
    expect((await convs('all')).some((c) => c.id === m.conversationId)).toBe(false);
    await w.s.app.ctx.sync.settle(w.persoId);
    expect((await convs('trash')).map((c) => c.id)).toEqual([m.conversationId]);
    // Corbeille vidée depuis un autre logiciel.
    w.perso.imap.removeSilently('trash', 'Message-ID: <lettre-12@');
    await w.s.app.ctx.sync.settle(w.persoId);
    expect(await convs('trash')).toEqual([]);
  });

  it('revient en arrière si le serveur refuse', async () => {
    const m = await find('inbox', 'Attestation').catch(() => find('inbox', 'raquettes'));
    const restoreStore = w.perso.imap.refuse('UID STORE');
    const flagged = await w.s.call('POST', `/messages/${m.id}/actions`, { action: 'flag' });
    restoreStore();
    expect(flagged.status).toBe(502);
    expect(flagged.body.error.code).toBe('upstream');
    const restoreMove = w.perso.imap.refuse('UID MOVE');
    const moved = await w.s.call('POST', `/messages/${m.id}/actions`, { action: 'archive' });
    restoreMove();
    expect(moved.status).toBe(502);
    expect(await find('inbox', 'raquettes')).toMatchObject({ id: m.id, flags: { flagged: false }, folderRole: 'inbox' });
    expect(w.s.events.filter((e) => e.type === 'conversation.updated' && e.conversation.id === m.conversationId).length).toBeGreaterThanOrEqual(4);
  });

  it('règle titre, priorité, couleur et épinglage', async () => {
    const m = await find('inbox', 'raquettes');
    const u = await w.s.ok<ConversationSummary>('PATCH', `/conversations/${m.conversationId}`, { title: 'Raquettes 2027', priority: 4, color: '#123456', pinned: true });
    expect(u).toMatchObject({ title: 'Raquettes 2027', effectivePriority: 4, effectiveColor: '#123456', colorMode: 'manual', pinned: true });
    expect((await convs('inbox'))[0]?.id).toBe(m.conversationId);
    const back = await w.s.ok<ConversationSummary>('PATCH', `/conversations/${m.conversationId}`, { title: null, priority: null, color: null, pinned: false });
    expect(back).toMatchObject({ title: 'Sortie raquettes de janvier', priority: null, colorMode: 'inherit', effectiveColor: '#2563eb' });
    expect((await w.s.call('PATCH', `/conversations/${m.conversationId}`, { priority: 9 })).status).toBe(400);
  });
});

describe('brouillons', () => {
  it('ouvre, modifie et remplace un brouillon distant avec sa pièce jointe', async () => {
    const d = (await w.s.ok<Draft[]>('GET', '/drafts')).find((x) => x.subject === 'Demande de devis photo');
    expect(d).toMatchObject({ origin: 'remote', attachments: [{ filename: 'cahier des charges.txt' }] });
    const full = await w.s.ok<Draft>('GET', `/drafts/${d?.id}`);
    expect(full.bodyText).toContain('trois demi-journées');
    const updated = await w.s.ok<Draft>('PUT', `/drafts/${d?.id}`, { ...full, bodyText: 'Quatre demi-journées finalement.' });
    expect(updated).toMatchObject({ origin: 'local', attachments: [{ filename: 'cahier des charges.txt' }] });
    await until('brouillon remplacé sur le serveur', () => {
      const all = w.pro.imap.mailbox('drafts').messages;
      return all.length === 1 && all[0]?.raw.includes(`X-Courrier-Draft: ${d?.id}`);
    });
    await idle();
    await w.s.app.ctx.sync.settle(w.proId);
    expect((await w.s.ok<Draft[]>('GET', '/drafts')).filter((x) => x.subject === 'Demande de devis photo')).toHaveLength(1);
    // Supprimé depuis un autre logiciel : disparaît ici aussi.
    w.pro.imap.removeSilently('drafts', 'X-Courrier-Draft');
    await w.s.app.ctx.sync.settle(w.proId);
    expect((await w.s.ok<Draft[]>('GET', '/drafts')).some((x) => x.id === d?.id)).toBe(false);
  });

  it('plusieurs enregistrements rapprochés ne laissent qu’une copie distante', async () => {
    const input: DraftInput = { accountId: w.persoId, to: [], cc: [], bcc: [], subject: 'Liste', bodyText: 'a' };
    const d = await w.s.ok<Draft>('POST', '/drafts', input);
    for (const t of ['ab', 'abc']) {
      await new Promise((r) => setTimeout(r, 60));
      await w.s.ok('PUT', `/drafts/${d.id}`, { ...input, bodyText: t });
    }
    await new Promise((r) => setTimeout(r, 100));
    await idle();
    await w.s.app.ctx.sync.settle(w.persoId);
    await idle();
    expect(w.perso.imap.mailbox('drafts').messages.filter((m) => m.raw.includes('Subject: Liste'))).toHaveLength(1);
    await w.s.ok('DELETE', `/drafts/${d.id}`);
    await idle();
    expect(w.perso.imap.find('drafts', 'Subject: Liste')).toBeUndefined();
  });

  it('prépare réponse, réponse à tous et transfert', async () => {
    const detail = (await convs('all')).find((c) => c.title.includes('toiture'));
    const conv = await w.s.ok<ConversationDetail>('GET', `/conversations/${detail?.id}`);
    const third = conv.messages[2];
    const reply = await w.s.ok<DraftInput>('POST', '/drafts/prepare', { mode: 'reply', relatedMessageId: third?.id });
    expect(reply.to.map((a: Address) => a.address)).toEqual(['youssef@couverture-exemple.fr']);
    expect(reply.subject).toBe('Re: Réfection de la toiture – devis à valider');
    expect(reply.bodyText).toMatch(/-- \nCamille[\s\S]*Youssef Amrani a écrit :\n> Bonjour,/);
    const all = await w.s.ok<DraftInput>('POST', '/drafts/prepare', { mode: 'replyAll', relatedMessageId: third?.id });
    expect([all.to, all.cc].map((l) => l.map((a) => a.address))).toEqual([['youssef@couverture-exemple.fr'], ['helene.marchand@syndic-exemple.fr']]);
    expect(JSON.stringify(all)).not.toContain(`"address":"${PERSO.email}"`);
    const fwd = await w.s.ok<DraftInput>('POST', '/drafts/prepare', { mode: 'forward', relatedMessageId: conv.messages[0]?.id });
    expect(fwd.subject).toMatch(/^TR: Réfection/);
    const draft = await w.s.ok<Draft>('POST', '/drafts', fwd);
    expect(draft.attachments.map((a) => a.filename)).toEqual(['Devis toiture n°2026-118.pdf']);
    await w.s.ok('DELETE', `/drafts/${draft.id}`);
  });
});

describe('envoi', () => {
  it('répond : SMTP, conversation, Envoyés, drapeau, ménage', async () => {
    const m = (await messages('inbox')).filter((x) => x.subject.includes('toiture')).sort((a, b) => b.date.localeCompare(a.date))[0];
    const input = await w.s.ok<DraftInput>('POST', '/drafts/prepare', { mode: 'reply', relatedMessageId: m?.id });
    const draft = await w.s.ok<Draft>('POST', '/drafts', { ...input, bcc: [{ address: 'secret@exemple.fr' }], bodyText: `Voici le devis signé, à bientôt.${input.bodyText}` });
    expect(draft.conversationId).toBe(m?.conversationId);
    const boundary = 'xxBORNExx';
    const up = await w.s.call<AttachmentMeta>('POST', `/drafts/${draft.id}/attachments`, undefined, {
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="devis signé.txt"\r\nContent-Type: text/plain\r\n\r\nBon pour accord\r\n--${boundary}--\r\n`,
    });
    expect(up.body).toMatchObject({ filename: 'devis signé.txt', size: 15 });
    await until('brouillon déposé', () => w.perso.imap.find('drafts', draft.id));

    expect((await w.s.call('POST', `/drafts/${draft.id}/send`)).status).toBe(204);
    const sent = w.perso.smtp.received[0];
    expect(sent?.to.sort()).toEqual(['helene.marchand@syndic-exemple.fr', 'secret@exemple.fr']);
    expect(sent?.raw).not.toContain('secret@exemple.fr');
    expect(sent?.raw).toContain('In-Reply-To: <toit-4@syndic-exemple.fr>');
    expect(sent?.raw).toContain('toit-1@syndic-exemple.fr');

    // Visible aussitôt, avant toute synchro.
    const now = await w.s.ok<ConversationDetail>('GET', `/conversations/${m?.conversationId}`);
    expect(now.messages).toHaveLength(5);
    expect(now).toMatchObject({ lastDirection: 'out', hasDraft: false });
    expect(now.snippet).toContain('Voici le devis signé');
    await idle();
    await w.s.app.ctx.sync.settle(w.persoId);
    await idle();
    expect(w.perso.imap.find('sent', 'secret@exemple.fr')?.flags).toContain('\\Seen');
    expect(w.perso.imap.find('drafts', draft.id)).toBeUndefined();
    expect(w.perso.imap.find('inbox', 'Message-ID: <toit-4@')?.flags).toContain('\\Answered');
    const after = await w.s.ok<ConversationDetail>('GET', `/conversations/${m?.conversationId}`);
    expect(after.messages.map((x) => x.id)).toEqual(now.messages.map((x) => x.id));
    const last = after.messages[4];
    const d = await w.s.ok('GET', `/messages/${last?.id}`);
    expect(d.bodyText).toContain('Voici le devis signé');
    const file = await w.s.call('GET', `/messages/${last?.id}/attachments/${d.attachments[0].id}`);
    expect(file.raw.toString()).toBe('Bon pour accord');
    expect((await w.s.ok<Draft[]>('GET', '/drafts')).some((x) => x.id === draft.id)).toBe(false);
  });

  it('signale un refus et garde le brouillon', async () => {
    w.perso.smtp.rejectWith = 'Quota depasse';
    const d = await w.s.ok<Draft>('POST', '/drafts', { accountId: w.persoId, to: [{ address: 'x@exemple.fr' }], subject: 'Test', bodyText: 'x' });
    const r = await w.s.call('POST', `/drafts/${d.id}/send`);
    w.perso.smtp.rejectWith = null;
    expect(r.status).toBe(502);
    expect(r.body.error.message).toContain('Quota depasse');
    expect(await w.s.ok<Draft>('GET', `/drafts/${d.id}`)).toMatchObject({ status: 'error' });
    expect((await w.s.call('POST', `/drafts/${d.id}/send`)).status).toBe(204);
    const none = await w.s.ok<Draft>('POST', '/drafts', { accountId: w.persoId, to: [], subject: 'Vide', bodyText: '' });
    expect((await w.s.call('POST', `/drafts/${none.id}/send`)).status).toBe(400);
  });

  it('propose les contacts, sans accents ni robots', async () => {
    expect((await w.s.ok<Address[]>('GET', '/contacts?q=helene'))[0]).toEqual({ name: 'Hélène Marchand', address: 'helene.marchand@syndic-exemple.fr' });
    expect(await w.s.ok<Address[]>('GET', '/contacts?q=no-reply')).toEqual([]);
    expect(await w.s.ok<Address[]>('GET', '/contacts?q=camille')).toEqual([]);
  });
});

describe('comptes', () => {
  it('modifie, désactive puis supprime un compte', async () => {
    const off = await w.s.ok<Account>('PATCH', `/accounts/${w.proId}`, { label: 'Bureau', enabled: false });
    expect(off).toMatchObject({ label: 'Bureau', status: { state: 'disabled' } });
    await w.s.ok('PATCH', `/accounts/${w.proId}`, { enabled: true });
    await w.s.app.ctx.sync.settle(w.proId);
    expect((await w.s.call('PATCH', `/accounts/${w.proId}`, { password: 'faux' })).status).toBe(400);
    await w.s.ok('DELETE', `/accounts/${w.proId}`);
    expect((await messages('all')).every((m) => m.accountId === w.persoId)).toBe(true);
    expect((await convs('all')).some((c) => c.title.includes('Refonte'))).toBe(false);
  });
});
