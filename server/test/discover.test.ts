import { describe, expect, it } from 'vitest';
import { discoverAccount, parseIspdb, type NetDeps } from '../src/mail/discover';
import { PROVIDERS } from '../src/mail/providers';
import { noNet } from './helpers';

const net = (over: Partial<NetDeps>): NetDeps => ({ ...noNet, ...over });
const XML = `<?xml version="1.0"?><clientConfig version="1.1"><emailProvider id="x"><displayName>Hébergeur X</displayName>
<incomingServer type="pop3"><hostname>pop.x.net</hostname><port>995</port><socketType>SSL</socketType></incomingServer>
<incomingServer type="imap"><hostname>imap.x.net</hostname><port>143</port><socketType>STARTTLS</socketType><username>%EMAILADDRESS%</username></incomingServer>
<incomingServer type="imap"><hostname>imap.x.net</hostname><port>993</port><socketType>SSL</socketType><username>%EMAILLOCALPART%</username></incomingServer>
<outgoingServer type="smtp"><hostname>smtp.x.net</hostname><port>465</port><socketType>SSL</socketType></outgoingServer></emailProvider></clientConfig>`;

describe('détection des paramètres', () => {
  it('Gmail : préréglage et aide au mot de passe d’application', async () => {
    const r = await discoverAccount(' Fred@Gmail.com ', noNet);
    expect(r).toMatchObject({ providerId: 'gmail', authKind: 'app-password', source: 'preset', confidence: 'high', imap: { host: 'imap.gmail.com', port: 993, security: 'tls' }, smtp: { host: 'smtp.gmail.com' } });
    expect(r.help?.url).toBe('https://myaccount.google.com/apppasswords');
    expect(r.help?.steps.join(' ')).toMatch(/deux étapes/);
  });

  it.each([true, false])('domaine aux MX Mailo et serveur personnel de même priorité (ordre %s)', async (first) => {
    const mx = [{ exchange: 'mx.mailo.com', priority: 10 }, { exchange: 'pve.mondomaine.fr.', priority: 10 }];
    const r = await discoverAccount('moi@mondomaine.fr', net({ resolveMx: async () => (first ? mx : [...mx].reverse()) }));
    expect(r).toMatchObject({ providerId: 'mailo', source: 'mx', username: 'moi@mondomaine.fr' });
    expect(r.alternatives?.some((a) => a.imap.host === 'pve.mondomaine.fr' && a.imap.port === 993)).toBe(true);
    expect(r.warnings?.join(' ')).toMatch(/plusieurs serveurs.*une fois par serveur/);
  });

  it('domaine personnel chez Google : hérite du préréglage', async () => {
    const r = await discoverAccount('a@societe.fr', net({ resolveMx: async () => [{ exchange: 'aspmx.l.google.com', priority: 1 }, { exchange: 'alt1.aspmx.l.google.com', priority: 5 }] }));
    expect(r).toMatchObject({ providerId: 'gmail', source: 'mx', authKind: 'app-password' });
    expect(r.warnings ?? []).toEqual([]);
  });

  it('base Thunderbird, en préférant TLS', async () => {
    const urls: string[] = [];
    const r = await discoverAccount('jean@x.net', net({ fetchText: async (u) => (urls.push(u), XML) }));
    expect(urls[0]).toBe('https://autoconfig.thunderbird.net/v1.1/x.net');
    expect(r).toMatchObject({ source: 'ispdb', providerName: 'Hébergeur X', username: 'jean', imap: { port: 993, security: 'tls' } });
    expect(parseIspdb('<html>', 'a@b.fr')).toBeNull();
  });

  it('hypothèses quand rien ne répond, et adresse invalide refusée', async () => {
    const r = await discoverAccount('a@inconnu.fr', net({ hostExists: async (h) => h === 'mail.inconnu.fr' }));
    expect(r).toMatchObject({ source: 'guess', confidence: 'low', imap: { host: 'mail.inconnu.fr' } });
    expect(r.alternatives?.[0]?.imap.host).toBe('imap.inconnu.fr');
    await expect(discoverAccount('pas une adresse', noNet)).rejects.toMatchObject({ status: 400 });
  });

  it('couvre les fournisseurs demandés', () => {
    const domains = PROVIDERS.flatMap((p) => p.domains);
    for (const d of ['gmail.com', 'outlook.com', 'hotmail.fr', 'yahoo.fr', 'icloud.com', 'orange.fr', 'free.fr', 'sfr.fr', 'laposte.net', 'mailo.com', 'gmx.fr', 'proton.me']) expect(domains).toContain(d);
    for (const id of ['ovh', 'gandi', 'infomaniak']) expect(PROVIDERS.some((p) => p.id === id && p.mx?.length)).toBe(true);
  });
});
