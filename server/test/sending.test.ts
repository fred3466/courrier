/** Envoi : jamais deux fois, jamais en silence, jamais de Cci dévoilé (docs/REVIEW.md, partie 2). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Account, Draft, DraftInput, MessageDetail, MessageSummary, Page } from '@courrier/shared';
import { PERSO, personalCorpus } from '../src/demo/corpus';
import { accountInput, mailHost, stopHosts, TestServer, type MailHost } from './helpers';

let s: TestServer;
let h: MailHost;
let accountId = '';
beforeAll(async () => {
  h = await mailHost(PERSO, personalCorpus());
  s = await TestServer.start();
  accountId = (await s.ok<Account>('POST', '/accounts', accountInput(h))).id;
  await s.app.ctx.sync.settle();
});
afterAll(async () => {
  await s.stop();
  await stopHosts(h);
});

const draft = (input: Partial<DraftInput>): Promise<Draft> => s.ok<Draft>('POST', '/drafts', { accountId, to: [{ address: 'a@exemple.fr' }], subject: 'Essai', bodyText: 'Bonjour', ...input });
const sent = async (subject: string): Promise<MessageSummary[]> => (await s.ok<Page<MessageSummary>>('GET', '/messages?view=sent')).items.filter((m) => m.subject === subject);
const received = (subject: string) => h.smtp.received.filter((m) => m.raw.includes(`Subject: ${subject}`));

describe('envoi', () => {
  it('double appui : un seul message part', async () => {
    const d = await draft({ subject: 'Double appui' });
    const replies = await Promise.all([1, 2, 3].map(() => s.call('POST', `/drafts/${d.id}/send`)));
    expect(replies.map((r) => r.status).sort()).toEqual([204, 409, 409]);
    expect((await s.call('POST', `/drafts/${d.id}/send`)).status).toBe(404);
    expect(received('Double appui')).toHaveLength(1);
  });

  it('Cci : servis, jamais écrits dans le message reçu, gardés dans notre copie', async () => {
    const d = await draft({ subject: 'Discret', cc: [{ address: 'b@exemple.fr' }], bcc: [{ name: 'Secret', address: 'cache@exemple.fr' }] });
    await s.ok('POST', `/drafts/${d.id}/send`);
    await s.app.ctx.drafts.idle();
    const [mail] = received('Discret');
    expect(mail?.to.sort()).toEqual(['a@exemple.fr', 'b@exemple.fr', 'cache@exemple.fr']);
    expect(mail?.raw).not.toMatch(/bcc|cache@|Secret/i);
    expect(h.imap.find('sent', 'Subject: Discret')?.raw).toMatch(/^Bcc: Secret <cache@exemple.fr>/m);
    const [m] = await sent('Discret');
    expect((await s.ok<MessageDetail>('GET', `/messages/${m?.id}`)).bcc).toEqual([{ name: 'Secret', address: 'cache@exemple.fr' }]);
  });

  it('un destinataire refusé sur trois : les autres reçoivent, et le brouillon restant ne vise que le refusé', async () => {
    h.smtp.refusedRecipients.add('faux@exemple.fr');
    const d = await draft({ subject: 'Refus partiel', to: [{ address: 'a@exemple.fr' }, { address: 'faux@exemple.fr' }], cc: [{ address: 'b@exemple.fr' }] });
    await s.ok('POST', `/drafts/${d.id}/send`);
    await s.app.ctx.drafts.idle();
    expect(received('Refus partiel').map((m) => m.to)).toEqual([['a@exemple.fr', 'b@exemple.fr']]);
    expect(await sent('Refus partiel')).toHaveLength(1);
    const left = await s.ok<Draft>('GET', `/drafts/${d.id}`);
    expect(left).toMatchObject({ status: 'error', to: [{ address: 'faux@exemple.fr' }], cc: [], bcc: [] });
    expect(left.error).toContain('faux@exemple.fr');
    await s.ok('DELETE', `/drafts/${d.id}`);
  });

  it('coupure après transmission : dit que le message est peut-être parti', async () => {
    h.smtp.hangUpAfterData = true;
    const d = await draft({ subject: 'Incertain' });
    const r = await s.call<{ error: { message: string } }>('POST', `/drafts/${d.id}/send`);
    h.smtp.hangUpAfterData = false;
    expect(r.status).toBe(502);
    expect(r.body.error.message).toContain('peut-être déjà parti');
    expect(await s.ok('GET', `/drafts/${d.id}`)).toMatchObject({ status: 'error' });
    await s.ok('DELETE', `/drafts/${d.id}`);
  });

  it('refus net : message du serveur, sans évoquer un envoi incertain', async () => {
    h.smtp.rejectWith = 'Message refusé par la politique';
    const d = await draft({ subject: 'Refusé' });
    const r = await s.call<{ error: { message: string } }>('POST', `/drafts/${d.id}/send`);
    h.smtp.rejectWith = null;
    expect(r.body.error.message).toContain('politique');
    expect(r.body.error.message).not.toContain('peut-être');
    await s.ok('DELETE', `/drafts/${d.id}`);
  });

  it('arrêt pendant un envoi : jamais renvoyé tout seul au redémarrage', async () => {
    const d = await draft({ subject: 'Interrompu' });
    s.app.ctx.db.prepare("UPDATE drafts SET status = 'sending' WHERE id = ?").run(d.id);
    s.app.ctx.drafts.recover();
    s.app.ctx.drafts.flushDirty(accountId);
    await s.app.ctx.drafts.idle();
    expect(received('Interrompu')).toHaveLength(0);
    expect((await s.ok<Draft>('GET', `/drafts/${d.id}`)).error).toContain('vérifiez');
  });
});
