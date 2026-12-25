import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@courrier/shared';
import type { Account, ConversationSummary, DiscoverResult, Label, NotificationSettings, ServerEvent } from '@courrier/shared';
import { DemoClient } from '../src/api/demo';
import { ApiError } from '../src/api/errors';
import { HttpClient } from '../src/api/http';
import { buildAccountInput, firstOtherServer, cleanPassword, explainTest, formProblem, serverFormOf, suggestDisplayName, suggestLabel, withSecurity } from '../src/lib/account-form';
import { frenchSpaces } from '../src/lib/format';
import { exampleMoments, outcome, policyText } from '../src/lib/notify';
import { domainOf, parseParticipant, ruleSentence, sentenceText, suggestRuleName } from '../src/lib/rule-sentence';
import { NavStore, pathOfRoute, routeOfPath } from '../src/state/nav';
import { AppStore } from '../src/state/store';

describe('ajout de compte', () => {
  const found = { email: 'camille.martin@exemple.fr', domain: 'exemple.fr', authKind: 'password', source: 'none', confidence: 'low' } as DiscoverResult;

  it('sans serveur détecté, le formulaire dit ce qui manque', () => {
    const form = serverFormOf(found);
    expect(formProblem(form)).toBe('Indiquez le serveur de réception.');
    form.imap.host = 'imap.exemple.fr';
    expect(formProblem(form)).toBe("Indiquez le serveur d'envoi.");
    form.smtp.host = 'smtp.exemple.fr';
    expect(formProblem(form)).toBeNull();
    expect(formProblem({ ...form, smtp: { ...form.smtp, port: 0 } })).toContain('port');
  });
  it('le port suit la sécurité, sauf s’il a été choisi', () => {
    expect(withSecurity('smtp', { host: 'x', port: 465, security: 'tls' }, 'starttls').port).toBe(587);
    expect(withSecurity('imap', { host: 'x', port: 1993, security: 'tls' }, 'none').port).toBe(1993);
  });
  it('les espaces d’un mot de passe d’application sautent, pas ceux d’un mot de passe ordinaire', () => {
    expect(cleanPassword('abcd efgh', 'app-password')).toBe('abcdefgh');
    expect(cleanPassword('abcd efgh', 'password')).toBe('abcd efgh');
  });
  it('erreurs expliquées, regroupées quand la cause est la même', () => {
    const auth = { ok: false, code: 'auth' as const };
    const same = explainTest({ imap: auth, smtp: auth }, { authKind: 'app-password', providerName: 'Gmail' });
    expect(same).toHaveLength(1);
    expect(same[0]?.title).toContain('Réception et envoi');
    expect(same[0]?.advice).toContain('Gmail attend un mot de passe');
    const mixed = explainTest({ imap: { ok: true }, smtp: { ok: false, code: 'timeout' } }, { authKind: 'password' });
    expect(mixed.map((l) => l.ok)).toEqual([true, false]);
  });
  it('noms proposés', () => {
    expect(suggestDisplayName('camille.martin@exemple.fr')).toBe('Camille Martin');
    expect(suggestDisplayName('contact@exemple.fr')).toBe('');
    expect(suggestLabel('x@atelier.fr')).toBe('Atelier');
  });
});

describe('même adresse sur un second serveur', () => {
  const at = (host: string) => ({ host, port: 993, security: 'tls' as const });
  const pair = (host: string) => ({ label: host, imap: at(host), smtp: at(host) });
  const found = { email: 'moi@mondomaine.fr', domain: 'mondomaine.fr', authKind: 'password' as const, source: 'mx' as const, confidence: 'medium' as const, imap: at('imap.mailo.com'), smtp: at('smtp.mailo.com'), alternatives: [pair('mail.mailo.com'), pair('pve.mondomaine.fr')] };

  it('propose l’autre hébergeur, jamais la même boîte sous un autre nom', () => {
    expect(firstOtherServer(found, [])).toBe(0);
    expect(firstOtherServer(found, ['imap.mailo.com'])).toBe(2);
    expect(firstOtherServer(found, ['pve.mondomaine.fr'])).toBe(0);
    expect(firstOtherServer(found, ['pve.mondomaine.fr', 'mail.mailo.com'])).toBe(-1);
  });

  it('n’attribue pas au serveur personnel les particularités du fournisseur reconnu', () => {
    const input = (host: string) => buildAccountInput({ found: { ...found, providerId: 'mailo' }, form: { imap: at(host), smtp: at(host), username: 'moi' }, password: 'x', displayName: 'Moi', label: '', color: '#112233', syncDays: 90 });
    expect(input('mail.mailo.com').providerId).toBe('mailo');
    expect(input('pve.mondomaine.fr').providerId).toBeUndefined();
  });
});

describe('phrase d’une règle', () => {
  const ctx = { labels: [{ id: 'l', name: 'Copropriété', effectiveColor: '#0891b2' }] as Label[], accounts: [{ id: 'a', label: 'Perso' }] as Account[], conversationTitles: { c: 'Toiture' } };
  it('se lit de bout en bout', () => {
    const text = sentenceText(
      ruleSentence(
        {
          conditions: { match: 'all', participants: { values: ['@syndic.fr', 'h@x.fr'], fields: ['from'], mode: 'any' }, subject: { mode: 'variant', value: 'Appel de fonds' }, hasAttachment: true },
          target: { kind: 'label', labelId: 'l', scope: 'conversation' },
          actions: { setPriority: 3, archive: true },
        },
        ctx,
      ),
    );
    expect(text).toBe("Quand un message vient de tout syndic.fr ou h@x.fr et a un sujet proche de « Appel de fonds » et a une pièce jointe : ajouter sa conversation à Copropriété, priorité haute, l'archiver");
  });
  it('conversation cible, connue ou à créer', () => {
    const rule = { conditions: { match: 'any' as const, accountIds: ['a'] }, target: { kind: 'conversation' as const, conversationId: 'c' } };
    expect(sentenceText(ruleSentence(rule, ctx))).toContain('arrive sur Perso : le ranger dans la conversation « Toiture »');
    expect(sentenceText(ruleSentence({ ...rule, target: { kind: 'conversation', conversationId: null, title: 'Relevés' } }, ctx))).toContain('« Relevés »');
  });
  it('adresses, domaines et jokers', () => {
    expect(parseParticipant('Exemple.FR')).toBe('@exemple.fr');
    expect(parseParticipant('Léa <Lea@Exemple.fr>,')).toBe('lea@exemple.fr');
    expect(parseParticipant('*@exemple.fr')).toBe('@exemple.fr');
    expect(parseParticipant('factures*@exemple.fr')).toBe('factures*@exemple.fr');
    expect(parseParticipant('lea')).toBeNull();
    expect(domainOf('lea@exemple.fr')).toBe('@exemple.fr');
    expect(domainOf('@exemple.fr')).toBeNull();
    expect(suggestRuleName({ match: 'all', participants: { values: ['@exemple.fr', 'b@c.fr'], fields: ['from'], mode: 'any' } })).toBe('exemple.fr +1');
  });
  it('espaces insécables', () => expect(frenchSpaces('À lire : « oui » ?')).toBe('À lire\u00a0: «\u00a0oui\u00a0»\u00a0?'));
});

describe('notifications', () => {
  const settings = DEFAULT_SETTINGS.notifications;
  it('exemple de nuit : seule l’urgence passe', () => {
    const { day, night } = exampleMoments(settings);
    expect([day.text, night?.text]).toEqual(['15 h', '23 h 30']);
    expect([4, 3, 2, 1, 0].map((p) => outcome(settings, p as 0, day.minutes))).toEqual(['sound', 'sound', 'silent', 'none', 'none']);
    expect([4, 3, 2].map((p) => outcome(settings, p as 0, night?.minutes ?? 0))).toEqual(['sound', 'none', 'none']);
    expect(outcome(settings, 4, day.minutes, { enabled: false })).toBe('none');
  });
  it('l’exemple de jour évite des heures de silence en pleine journée', () => {
    const odd: NotificationSettings = { ...settings, quietHours: { enabled: true, start: '09:00', end: '18:00' } };
    expect(outcome(odd, 3, exampleMoments(odd).day.minutes)).toBe('sound');
    expect(exampleMoments({ ...settings, quietHours: { ...settings.quietHours, enabled: false } }).night).toBeNull();
  });
  it('politique en mots', () => {
    expect(policyText(settings.byPriority[4])).toBe("Sonne, reste affichée jusqu'à votre geste, même pendant les heures de silence");
    expect(policyText(settings.byPriority[0])).toBe('Aucune notification');
  });
});

describe('navigation', () => {
  it('liens profonds aller-retour, et rien d’autre', () => {
    expect(routeOfPath('/c/a%20b')).toEqual({ name: 'conversation', id: 'a b' });
    expect(pathOfRoute({ name: 'label', id: 'x/y' })).toBe('/l/x%2Fy');
    expect(routeOfPath('/')).toBeNull();
    expect(routeOfPath('/c/%E0%A4%A')).toBeNull();
    const nav = new NavStore({ history: false });
    expect(nav.openPath('/c/42')).toBe(true);
    expect(nav.getStack().at(-1)).toEqual({ name: 'conversation', id: '42' });
    expect(nav.openPath('//ailleurs.fr/')).toBe(false);
  });
});

describe('session et événements', () => {
  const ready = async () => {
    const client = new DemoClient();
    const store = new AppStore(client, true);
    await store.start();
    return { client, store };
  };
  it('session expirée : l’écran reste monté, la reconnexion le déverrouille', async () => {
    const { store } = await ready();
    store.sessionExpired();
    expect(store.getState()).toMatchObject({ phase: 'ready', locked: true });
    expect(await store.authenticate('faux')).toBe('Mot de passe incorrect.');
    expect(store.getState().locked).toBe(true);
    expect(await store.authenticate('bon')).toBeNull();
    expect(store.getState()).toMatchObject({ phase: 'ready', locked: false, onboarding: false });
    store.dispose();
  });
  it('déconnexion, puis premier lancement jusqu’à une réception remplie', async () => {
    const { client, store } = await ready();
    client.simulateFirstRun();
    await store.logout();
    expect(store.getState()).toMatchObject({ phase: 'auth', auth: { setupRequired: true } });
    vi.useFakeTimers();
    await store.authenticate('motdepasse');
    expect(store.getState()).toMatchObject({ phase: 'ready', onboarding: true, accounts: [] });
    const found = await client.discoverAccount('moi@gmail.com');
    expect(found.help?.url).toMatch(/^https:/);
    const server = serverFormOf(found);
    const account = await client.createAccount({ ...server, email: found.email, displayName: 'Moi', label: 'Moi', password: 'x', authKind: found.authKind });
    expect(account.status.state).toBe('syncing');
    await vi.advanceTimersByTimeAsync(5000);
    vi.useRealTimers();
    const inbox = await client.listConversations({ view: 'inbox', sort: 'heat', limit: 50 });
    expect(inbox.items.length).toBeGreaterThan(3);
    expect(new Set(inbox.items.flatMap((c) => c.accountIds))).toEqual(new Set([account.id]));
    expect((await client.listAccounts()).map((a) => a.status.state)).toEqual(['idle']);
    store.dispose();
  });
  it('une conversation vide annoncée par une règle ne fait rien relire', async () => {
    const { client, store } = await ready();
    const before = store.getState().conversationsVersion;
    const [conversation] = (await client.listConversations({ view: 'inbox', sort: 'heat', limit: 1 })).items as [ConversationSummary];
    const send = (event: ServerEvent) => (store as unknown as { handleEvent(e: ServerEvent): void }).handleEvent(event);
    send({ type: 'conversation.updated', conversation: { ...conversation, messageCount: 0 } });
    expect(store.getState().conversationsVersion).toBe(before);
    send({ type: 'conversation.updated', conversation });
    expect(store.getState().conversationsVersion).toBe(before + 1);
    store.dispose();
  });
});

describe('HttpClient', () => {
  const answer = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
  it('401 signalé, 404 de route traduit, erreurs du serveur gardées', async () => {
    const onUnauthorized = vi.fn();
    const failing = (status: number, message: string) => new HttpClient({ onUnauthorized, fetch: answer(status, { error: { code: 'x', message } }) }).listRules();
    await expect(failing(401, 'Session expirée.')).rejects.toThrow('Session expirée.');
    expect(onUnauthorized).toHaveBeenCalledOnce();
    await expect(failing(404, 'Page introuvable.')).rejects.toMatchObject({ code: 'not_available' });
    await expect(failing(404, 'Règle introuvable.')).rejects.toThrow('Règle introuvable.');
  });
  it('requête de modification : en-tête anti-CSRF et corps JSON', async () => {
    const calls: RequestInit[] = [];
    const client = new HttpClient({
      fetch: async (_url, init) => {
        calls.push(init ?? {});
        return new Response(null, { status: 204 });
      },
    });
    await client.recordLabelView('l1');
    await client.login('secret-de-test');
    expect(calls.every((c) => (c.headers as Record<string, string>)['X-Requested-With'] === 'courrier')).toBe(true);
    expect(calls[1]?.body).toBe('{"password":"secret-de-test"}');
  });
  it('serveur injoignable', async () => {
    const client = new HttpClient({ fetch: () => Promise.reject(new TypeError('réseau')) });
    await expect(client.authStatus()).rejects.toBeInstanceOf(ApiError);
  });
});
