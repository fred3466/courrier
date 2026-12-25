import { promises as dns } from 'node:dns';
import type { DiscoverResult, Security, ServerEndpoint } from '@courrier/shared';
import { invalid } from '../errors';
import { withTimeout } from '../util';
import { presetForDomain, presetForMx, type ProviderPreset } from './providers';

/** Accès réseau de la détection, injectable (les tests n'ont pas de réseau). */
export interface NetDeps {
  resolveMx(domain: string): Promise<Array<{ exchange: string; priority: number }>>;
  resolveSrv(name: string): Promise<Array<{ name: string; port: number; priority: number }>>;
  /** Vrai si le nom d'hôte a une adresse. */
  hostExists(host: string): Promise<boolean>;
  /** Corps de la réponse si 200, sinon null. */
  fetchText(url: string): Promise<string | null>;
}

const DNS_TIMEOUT_MS = 2500;
const HTTP_TIMEOUT_MS = 3500;

/** Implémentation de production : délais courts, tout échec est silencieux. */
export function defaultNetDeps(): NetDeps {
  return {
    async resolveMx(domain) {
      try {
        return await withTimeout(dns.resolveMx(domain), DNS_TIMEOUT_MS);
      } catch {
        return [];
      }
    },
    async resolveSrv(name) {
      try {
        return await withTimeout(dns.resolveSrv(name), DNS_TIMEOUT_MS);
      } catch {
        return [];
      }
    },
    async hostExists(host) {
      try {
        const res = await withTimeout(dns.lookup(host), DNS_TIMEOUT_MS);
        return !!res.address;
      } catch {
        return false;
      }
    },
    async fetchText(url) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(HTTP_TIMEOUT_MS), redirect: 'follow' });
        if (!res.ok) return null;
        const text = await res.text();
        return text.length > 200_000 ? null : text;
      } catch {
        return null;
      }
    },
  };
}

function fromPreset(email: string, domain: string, preset: ProviderPreset, source: DiscoverResult['source']): DiscoverResult {
  const local = email.slice(0, email.lastIndexOf('@'));
  return {
    email,
    domain,
    providerId: preset.id,
    providerName: preset.name,
    imap: { ...preset.imap },
    smtp: { ...preset.smtp },
    username: preset.username === 'local' ? local : email,
    authKind: preset.authKind,
    source,
    confidence: preset.confidence,
    ...(preset.help ? { help: preset.help } : {}),
    ...(preset.alternatives?.length ? { alternatives: preset.alternatives.map((a) => ({ label: a.label, imap: { ...a.imap }, smtp: { ...a.smtp } })) } : {}),
    ...(preset.warnings?.length ? { warnings: [...preset.warnings] } : {}),
  };
}

function socketTypeToSecurity(value: string): Security {
  const v = value.trim().toUpperCase();
  if (v === 'SSL' || v === 'TLS') return 'tls';
  if (v === 'STARTTLS') return 'starttls';
  return 'none';
}

interface IspdbConfig {
  imap: ServerEndpoint;
  smtp: ServerEndpoint;
  username: string;
  name?: string;
}

function tagValue(block: string, tag: string): string | null {
  const m = new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`, 'i').exec(block);
  return m?.[1]?.trim() ?? null;
}

function substitute(template: string, email: string): string {
  const at = email.lastIndexOf('@');
  return template
    .replace(/%EMAILADDRESS%/g, email)
    .replace(/%EMAILLOCALPART%/g, email.slice(0, at))
    .replace(/%EMAILDOMAIN%/g, email.slice(at + 1));
}

/** Lit un fichier de configuration automatique au format Thunderbird (clientConfig v1.1). */
export function parseIspdb(xml: string, email: string): IspdbConfig | null {
  const incoming = [...xml.matchAll(/<incomingServer\b[^>]*type="imap"[^>]*>([\s\S]*?)<\/incomingServer>/gi)];
  const outgoing = [...xml.matchAll(/<outgoingServer\b[^>]*type="smtp"[^>]*>([\s\S]*?)<\/outgoingServer>/gi)];
  const parse = (block: string): (ServerEndpoint & { username: string }) | null => {
    const host = tagValue(block, 'hostname');
    const port = parseInt(tagValue(block, 'port') ?? '', 10);
    if (!host || !Number.isFinite(port)) return null;
    return {
      host: substitute(host, email),
      port,
      security: socketTypeToSecurity(tagValue(block, 'socketType') ?? ''),
      username: substitute(tagValue(block, 'username') ?? '%EMAILADDRESS%', email),
    };
  };
  // On préfère une liaison chiffrée dès l'ouverture, puis STARTTLS.
  const rank = (s: Security) => (s === 'tls' ? 0 : s === 'starttls' ? 1 : 2);
  const pick = (blocks: RegExpMatchArray[]) =>
    blocks
      .map((b) => parse(b[1] ?? ''))
      .filter((x): x is ServerEndpoint & { username: string } => x !== null)
      .sort((a, b) => rank(a.security) - rank(b.security))[0];
  const imap = pick(incoming);
  const smtp = pick(outgoing);
  if (!imap || !smtp) return null;
  const name = tagValue(xml, 'displayName') ?? undefined;
  return {
    imap: { host: imap.host, port: imap.port, security: imap.security },
    smtp: { host: smtp.host, port: smtp.port, security: smtp.security },
    username: imap.username,
    ...(name ? { name } : {}),
  };
}

/** Domaine « de base » approximatif d'un nom d'hôte (deux derniers libellés, trois pour co.uk et consorts). */
function baseDomain(host: string): string {
  const labels = host.toLowerCase().replace(/\.$/, '').split('.');
  if (labels.length <= 2) return labels.join('.');
  const second = labels[labels.length - 2] ?? '';
  const n = ['co', 'com', 'org', 'net', 'gouv', 'ac', 'asso'].includes(second) && (labels[labels.length - 1] ?? '').length === 2 ? 3 : 2;
  return labels.slice(-n).join('.');
}

function personalServer(host: string): { label: string; imap: ServerEndpoint; smtp: ServerEndpoint } {
  return {
    label: `Serveur personnel (${host})`,
    imap: { host, port: 993, security: 'tls' },
    smtp: { host, port: 465, security: 'tls' },
  };
}

/**
 * Détection automatique à partir d'une adresse :
 * préréglage du domaine → base Thunderbird → MX (fournisseur connu ou serveur personnel)
 * → enregistrements SRV → hypothèses (imap.<domaine>, mail.<domaine>).
 */
export async function discoverAccount(rawEmail: unknown, net: NetDeps): Promise<DiscoverResult> {
  const email = typeof rawEmail === 'string' ? rawEmail.trim() : '';
  const at = email.lastIndexOf('@');
  if (at <= 0 || at === email.length - 1 || /\s/.test(email) || !email.slice(at + 1).includes('.')) {
    throw invalid('Adresse e-mail invalide.');
  }
  const domain = email.slice(at + 1).toLowerCase();

  // 1. Fournisseur connu par le domaine de l'adresse.
  const direct = presetForDomain(domain);
  if (direct) return fromPreset(email, domain, direct, 'preset');

  // 2. Base de configurations de Thunderbird + 3. MX, en parallèle.
  const [ispdbXml, mxRaw] = await Promise.all([
    net.fetchText(`https://autoconfig.thunderbird.net/v1.1/${encodeURIComponent(domain)}`),
    net.resolveMx(domain),
  ]);
  if (ispdbXml) {
    const cfg = parseIspdb(ispdbXml, email);
    if (cfg) {
      return {
        email,
        domain,
        ...(cfg.name ? { providerName: cfg.name } : {}),
        imap: cfg.imap,
        smtp: cfg.smtp,
        username: cfg.username,
        authKind: 'password',
        source: 'ispdb',
        confidence: 'high',
      };
    }
  }

  const mx = [...mxRaw]
    .map((r) => ({ host: r.exchange.toLowerCase().replace(/\.$/, ''), priority: r.priority }))
    .filter((r) => r.host && r.host !== '.')
    .sort((a, b) => a.priority - b.priority);

  if (mx.length > 0) {
    // Regroupe les MX par « nature » : fournisseur connu, ou serveur tiers / personnel.
    interface Candidate {
      key: string;
      priority: number;
      known: boolean;
      result: () => Promise<DiscoverResult | null>;
      alternative: { label: string; imap: ServerEndpoint; smtp: ServerEndpoint };
      description: string;
    }
    const candidates: Candidate[] = [];
    for (const record of mx) {
      const preset = presetForMx(record.host);
      if (preset) {
        if (candidates.some((c) => c.key === `preset:${preset.id}`)) continue;
        candidates.push({
          key: `preset:${preset.id}`,
          priority: record.priority,
          known: true,
          description: `${preset.name} (${record.host})`,
          alternative: { label: preset.name, imap: { ...preset.imap }, smtp: { ...preset.smtp } },
          result: async () => {
            const r = fromPreset(email, domain, preset, 'mx');
            // Hébergement déduit du MX : on reste prudent d'un cran.
            if (r.confidence === 'high') r.confidence = 'medium';
            return r;
          },
        });
        continue;
      }
      const base = baseDomain(record.host);
      const own = base === baseDomain(domain);
      const key = own ? `host:${record.host}` : `base:${base}`;
      if (candidates.some((c) => c.key === key)) continue;
      const server = personalServer(record.host);
      candidates.push({
        key,
        priority: record.priority,
        known: false,
        description: own ? `serveur personnel ${record.host}` : record.host,
        alternative: own ? server : { ...server, label: `Serveur ${record.host}` },
        result: async () => {
          // Hébergeur tiers inconnu de nos préréglages : la base Thunderbird le connaît peut-être.
          if (!own) {
            const xml = await net.fetchText(`https://autoconfig.thunderbird.net/v1.1/${encodeURIComponent(base)}`);
            const cfg = xml ? parseIspdb(xml, email) : null;
            if (cfg) {
              return {
                email,
                domain,
                ...(cfg.name ? { providerName: cfg.name } : {}),
                imap: cfg.imap,
                smtp: cfg.smtp,
                username: email,
                authKind: 'password',
                source: 'mx',
                confidence: 'medium',
              };
            }
          }
          return {
            email,
            domain,
            providerName: own ? 'Serveur personnel' : record.host,
            imap: server.imap,
            smtp: server.smtp,
            username: email,
            authKind: 'password',
            source: 'mx',
            confidence: 'low',
            warnings: [
              `Paramètres supposés d'après le serveur de réception ${record.host} : vérifiez les ports. Si son certificat est auto-signé, cochez « accepter un certificat non reconnu ».`,
            ],
          };
        },
      });
    }

    // Le MX le plus prioritaire d'abord ; à priorité égale, un fournisseur connu passe devant.
    candidates.sort((a, b) => a.priority - b.priority || Number(b.known) - Number(a.known));
    const [primary, ...others] = candidates;
    if (primary) {
      const result = await primary.result();
      if (result) {
        if (others.length > 0) {
          result.alternatives = [...(result.alternatives ?? []), ...others.map((o) => o.alternative)];
          result.warnings = [
            ...(result.warnings ?? []),
            `Ce domaine reçoit son courrier par plusieurs serveurs de natures différentes (${candidates.map((c) => c.description).join(' ; ')}). ${
              others.some((o) => o.priority === primary.priority)
                ? "À priorité égale, chaque courrier arrive sur l'un ou sur l'autre : sauf si l'un transmet tout à l'autre, ajoutez cette adresse une fois par serveur."
                : "Si la connexion échoue, essayez l'une des autres configurations proposées."
            }`,
          ];
          if (result.confidence === 'high') result.confidence = 'medium';
        }
        return result;
      }
    }
  }

  // 4. Enregistrements SRV (RFC 6186).
  const [imaps, submissions, submission] = await Promise.all([
    net.resolveSrv(`_imaps._tcp.${domain}`),
    net.resolveSrv(`_submissions._tcp.${domain}`),
    net.resolveSrv(`_submission._tcp.${domain}`),
  ]);
  const best = <T extends { name: string; port: number; priority: number }>(list: T[]) =>
    [...list].filter((r) => r.name && r.name !== '.').sort((a, b) => a.priority - b.priority)[0];
  const srvImap = best(imaps);
  const srvSmtp = best(submissions) ?? best(submission);
  if (srvImap && srvSmtp) {
    return {
      email,
      domain,
      imap: { host: srvImap.name.replace(/\.$/, ''), port: srvImap.port, security: 'tls' },
      smtp: {
        host: srvSmtp.name.replace(/\.$/, ''),
        port: srvSmtp.port,
        security: best(submissions) ? 'tls' : 'starttls',
      },
      username: email,
      authKind: 'password',
      source: 'srv',
      confidence: 'medium',
    };
  }

  // 5. Hypothèses sur les noms usuels.
  const guesses = [
    { label: `imap.${domain} / smtp.${domain}`, imapHost: `imap.${domain}`, smtpHost: `smtp.${domain}` },
    { label: `mail.${domain}`, imapHost: `mail.${domain}`, smtpHost: `mail.${domain}` },
  ];
  const exists = await Promise.all(guesses.map((g) => net.hostExists(g.imapHost)));
  const ordered = guesses
    .map((g, i) => ({ ...g, found: exists[i] === true }))
    .sort((a, b) => Number(b.found) - Number(a.found));
  const toAlt = (g: (typeof ordered)[number]) => ({
    label: g.label,
    imap: { host: g.imapHost, port: 993, security: 'tls' as const },
    smtp: { host: g.smtpHost, port: 465, security: 'tls' as const },
  });
  const first = ordered[0];
  if (!first) return { email, domain, authKind: 'password', source: 'none', confidence: 'low' };
  const anyFound = ordered.some((g) => g.found);
  return {
    email,
    domain,
    imap: toAlt(first).imap,
    smtp: toAlt(first).smtp,
    username: email,
    authKind: 'password',
    source: 'guess',
    confidence: 'low',
    alternatives: ordered.slice(1).map(toAlt),
    warnings: [
      anyFound
        ? 'Paramètres supposés à partir du nom de domaine : vérifiez-les auprès de votre hébergeur.'
        : "Aucun serveur de courrier n'a pu être trouvé automatiquement pour ce domaine : saisissez les paramètres fournis par votre hébergeur.",
    ],
  };
}
