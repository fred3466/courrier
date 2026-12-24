/** Fonctions pures et fils de conversation, sans serveur de courrier. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Id } from '@courrier/shared';
import { decodePart, htmlToText, makeSnippet } from '../src/mail/mime';
import type { NewMessage } from '../src/mail/pipeline';
import { assignRoles } from '../src/mail/roles';
import { sanitizeMailHtml } from '../src/mail/sanitize';
import { hasReplyPrefix } from '../src/organizer/threads';
import { TestServer } from './helpers';

describe('contenu', () => {
  it('décode les encodages courants, même tronqués', () => {
    expect(decodePart(Buffer.from('=E9t=E9 =\r\nfini =E', 'latin1'), { encoding: 'quoted-printable', charset: 'iso-8859-1' })).toBe('été fini ');
    expect(decodePart(Buffer.from('w6l0w6kgb2s='.slice(0, 11)), { encoding: 'base64', charset: 'utf-8' })).toContain('été');
    expect(decodePart(Buffer.from([0x80, 0x20, 0xe9]), { encoding: '8bit', charset: 'windows-1252' })).toBe('€ é');
  });
  it('extrait un texte lisible', () => {
    expect(htmlToText('<style>a{}</style><p>Un&nbsp;&eacute;t&eacute;</p><ul><li>a<li>b</ul><script>x</script>')).toBe('Un été\n\n• a\n• b');
    expect(makeSnippet('Oui.\n\nLe 3 mars, Jean a écrit :\n> Non')).toBe('Oui.');
  });
  it('résiste aux contournements d’assainissement', () => {
    const clean = (h: string) => sanitizeMailHtml(h, { allowRemoteImages: false });
    for (const h of [
      '<img src=x onerror=alert(1)>', '<svg onload=alert(1)>', '<a href="jAvAsCrIpT:alert(1)">x</a>', '<a href="&#106;avascript:alert(1)">x</a>',
      '<iframe src="https://m.exemple"></iframe>', '<form action="https://m.exemple"><input name=a></form>', '<object data="x"></object>', '<base href="https://m.exemple">',
      '<meta http-equiv=refresh content="0;url=https://m.exemple">', '<div style="background:u\\72l(https://m.exemple/p)">x</div>', '<style>a{background:url( "https://m.exemple/p" )}</style>',
      '<style>@import "https://m.exemple/c.css";</style>', '<style></style><style>x</sty</style><script>alert(1)</script>', '<img srcset="https://m.exemple/p 1x">', '<td background="https://m.exemple/p">x</td>',
      '<div style="background-image:image-set(url(https://m.exemple/p) 1x)">x</div>',
    ]) expect(clean(h).html, h).not.toMatch(/m\.exemple|alert\(1\)|<(?:iframe|form|object|svg|script|base|meta)/i);
    expect(clean('<img src="http://m.exemple/p.gif">').blockedRemoteImages).toBe(true);
    expect(clean('<div style="color:red;background:url(https://m.exemple/p)">x</div>')).toMatchObject({ blockedRemoteImages: true });
    expect(clean('<p style="color:red">x</p>')).toEqual({ html: '<p style="color:red">x</p>', blockedRemoteImages: false });
  });
  it('devine les rôles par les noms, une seule fois chacun', () => {
    const f = (path: string, specialUse?: string) => ({ path, name: path.split('/').pop() ?? path, selectable: true, ...(specialUse ? { specialUse } : {}) });
    const r = assignRoles([f('INBOX'), f('Projets/Archives'), f('Archives'), f('Éléments envoyés'), f('Courrier indésirable'), f('Poubelle', '\\Trash'), f('Brouillons')]);
    expect(Object.fromEntries(r)).toEqual({ INBOX: 'inbox', 'Projets/Archives': 'other', Archives: 'archive', 'Éléments envoyés': 'sent', 'Courrier indésirable': 'spam', Poubelle: 'trash', Brouillons: 'drafts' });
  });
  it('reconnaît un préfixe de réponse', () => {
    expect(['Re: a', '[Liste] TR : a', 'RE[2]: a'].map(hasReplyPrefix)).toEqual([true, true, true]);
    expect(['[Liste] a', 'Retour', ''].map(hasReplyPrefix)).toEqual([false, false, false]);
  });
});

describe('fils', () => {
  let s: TestServer;
  let uid = 0;
  beforeAll(async () => {
    s = await TestServer.start();
    s.app.ctx.db.exec(`INSERT INTO accounts (id, email, display_name, label, color, imap_host, imap_port, imap_security, smtp_host, smtp_port, smtp_security, username, auth_kind, secret_enc, enabled, created_at)
      VALUES ('a', 'moi@x.fr', 'Moi', 'Moi', '#111111', 'h', 1, 'none', 'h', 1, 'none', 'moi@x.fr', 'password', '', 0, '2026-01-01');
      INSERT INTO folders (id, account_id, path, name, role, sync_enabled) VALUES ('f', 'a', 'INBOX', 'INBOX', 'inbox', 1);`);
  });
  afterAll(() => s.stop());

  const add = (id: string, subject: string, day: number, o: Partial<NewMessage> & { by?: string } = {}): Id => {
    const { ctx } = s.app;
    const [row] = ctx.pipeline.ingest(
      [{
        uid: ++uid, messageId: id, inReplyTo: null, refs: [], subject, from: { address: o.by ?? 'lui@y.fr' }, to: [{ address: 'moi@x.fr' }], cc: [], bcc: [], replyTo: [],
        date: new Date(Date.UTC(2026, 5, day)).toISOString(), size: 1, seen: false, flagged: false, answered: false, draft: false, parts: { text: [], html: [] },
        attachments: [], hasAttachments: false, gmMsgid: null, gmThrid: null, courrierDraftId: null, ...o,
      }],
      { folder: ctx.accounts.folderRow('f'), initialSync: false },
    );
    return ctx.messages.summary(row ?? '')?.conversationId ?? '';
  };
  const convOf = (messageId: string): Id => (s.app.ctx.db.prepare('SELECT conversation_id AS c FROM messages WHERE message_id = ?').get(messageId) as { c: Id }).c;

  it('relie dans les deux sens et fusionne quand le chaînon manquant arrive', () => {
    const last = add('c1', 'Re: Pont', 3, { refs: ['a1', 'b1'], inReplyTo: 'b1', by: 'z@z.fr' });
    const first = add('a1', 'Pont', 1);
    expect(first).toBe(last);
    const u1 = add('u1', 'Alpha', 1, { by: 'q@q.fr' });
    const u3 = add('u3', 'Autre titre', 3, { refs: ['u2'], by: 'r@r.fr' });
    expect(u3).not.toBe(u1);
    const mid = add('u2', 'Bêta', 2, { inReplyTo: 'u1', refs: ['u1'], by: 's@s.fr' });
    expect(new Set([mid, convOf('u1'), convOf('u3')])).toEqual(new Set([u1]));
    expect(s.events.some((e) => e.type === 'conversation.removed' && e.id === u3)).toBe(true);
  });

  it('replie sur le sujet avec prudence', () => {
    const base = add('s1', 'Commande de bois', 1);
    expect(add('s2', 'RE: Commande de bois', 5)).toBe(base);
    expect(add('s3', 'Commande de bois', 6)).not.toBe(base); // sans préfixe
    expect(add('s4', 'Re: Commande de bois', 7, { by: 'inconnu@z.fr' })).not.toBe(base); // autre interlocuteur
    expect(add('s5', 'Re: Commande de bois', 60)).not.toBe(base); // trop tard
  });

  it('suit le fil Gmail, et ne dissout jamais une conversation manuelle', () => {
    const g = add('g1', 'Un', 1, { gmThrid: '77' });
    expect(add('g2', 'Deux', 2, { gmThrid: '77', by: 'k@k.fr' })).toBe(g);
    const manual = add('m1', 'Manuelle', 1, { by: 'm@m.fr' });
    s.app.ctx.db.prepare("UPDATE conversations SET identity = 'manual' WHERE id = ?").run(manual);
    const other = add('m2', 'Automatique', 1, { by: 'n@n.fr' });
    expect(add('m3', 'Re: Automatique', 2, { inReplyTo: 'm2', refs: ['m1', 'm2'] })).toBe(other);
    expect(convOf('m1')).toBe(manual);
  });
});
