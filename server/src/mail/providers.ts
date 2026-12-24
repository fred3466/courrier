import type { AuthKind, ServerEndpoint, SetupHelp } from '@courrier/shared';

export interface ProviderPreset {
  id: string;
  name: string;
  /** Domaines d'adresses servis directement par ce fournisseur. */
  domains: string[];
  /** Motifs de noms d'hôtes MX : un domaine personnel hébergé chez lui hérite du préréglage. */
  mx?: RegExp[];
  imap: ServerEndpoint;
  smtp: ServerEndpoint;
  /** Identifiant de connexion : adresse complète ou partie avant « @ ». */
  username: 'email' | 'local';
  authKind: AuthKind;
  /** 'medium' quand les paramètres n'ont pas pu être recoupés avec certitude. */
  confidence: 'high' | 'medium';
  help?: SetupHelp;
  warnings?: string[];
  /** Autres réglages plausibles chez ce même fournisseur. */
  alternatives?: Array<{ label: string; imap: ServerEndpoint; smtp: ServerEndpoint }>;
  /** Le fournisseur range lui-même une copie dans « Envoyés » après un envoi SMTP. */
  savesSentCopy?: boolean;
}

const tls = (host: string, port: number): ServerEndpoint => ({ host, port, security: 'tls' });
const starttls = (host: string, port: number): ServerEndpoint => ({ host, port, security: 'starttls' });

const GMAIL_HELP: SetupHelp = {
  title: "Gmail : créez un mot de passe d'application",
  steps: [
    'Google refuse le mot de passe habituel du compte pour IMAP et SMTP : il faut un mot de passe d\'application.',
    'Activez d\'abord la validation en deux étapes sur votre compte Google (Sécurité → Validation en deux étapes) : elle est obligatoire.',
    'Ouvrez https://myaccount.google.com/apppasswords et connectez-vous.',
    'Donnez un nom à l\'application (par exemple « Courrier »), puis validez avec « Créer ».',
    'Copiez le mot de passe de 16 caractères affiché et collez-le ici, à la place du mot de passe du compte (les espaces sont sans importance).',
    'Si la page indique que le réglage n\'est pas disponible : la validation en deux étapes n\'est pas active, ou le compte est géré par une organisation qui l\'interdit.',
  ],
  url: 'https://myaccount.google.com/apppasswords',
};

const APP_PASSWORD_GENERIC = (name: string, url?: string): SetupHelp => ({
  title: `${name} : mot de passe d'application requis`,
  steps: [
    `${name} n'accepte pas le mot de passe habituel du compte pour IMAP et SMTP.`,
    'Activez la validation en deux étapes dans les réglages de sécurité du compte.',
    "Créez un mot de passe d'application (ou « mot de passe pour application tierce ») et saisissez-le ici.",
  ],
  ...(url ? { url } : {}),
});

/** Préréglages des fournisseurs courants. */
export const PROVIDERS: ProviderPreset[] = [
  {
    id: 'gmail',
    name: 'Gmail',
    domains: ['gmail.com', 'googlemail.com'],
    mx: [/(^|\.)google\.com$/i, /(^|\.)googlemail\.com$/i],
    imap: tls('imap.gmail.com', 993),
    smtp: tls('smtp.gmail.com', 465),
    username: 'email',
    authKind: 'app-password',
    confidence: 'high',
    help: GMAIL_HELP,
    alternatives: [{ label: 'Gmail (SMTP 587, STARTTLS)', imap: tls('imap.gmail.com', 993), smtp: starttls('smtp.gmail.com', 587) }],
    savesSentCopy: true,
  },
  {
    id: 'outlook',
    name: 'Outlook / Hotmail',
    domains: ['outlook.com', 'outlook.fr', 'hotmail.com', 'hotmail.fr', 'live.com', 'live.fr', 'msn.com'],
    mx: [/\.olc\.protection\.outlook\.com$/i, /\.mail\.protection\.outlook\.com$/i],
    imap: tls('outlook.office365.com', 993),
    smtp: starttls('smtp-mail.outlook.com', 587),
    username: 'email',
    authKind: 'oauth2',
    confidence: 'medium',
    warnings: [
      "Microsoft impose l'authentification moderne (OAuth2) pour IMAP et SMTP et retire la connexion par mot de passe. OAuth2 n'est pas encore géré par Courrier : la connexion sera probablement refusée.",
    ],
    savesSentCopy: true,
  },
  {
    id: 'yahoo',
    name: 'Yahoo Mail',
    domains: ['yahoo.com', 'yahoo.fr', 'ymail.com', 'rocketmail.com'],
    mx: [/\.yahoodns\.net$/i],
    imap: tls('imap.mail.yahoo.com', 993),
    smtp: tls('smtp.mail.yahoo.com', 465),
    username: 'email',
    authKind: 'app-password',
    confidence: 'high',
    help: APP_PASSWORD_GENERIC('Yahoo Mail', 'https://login.yahoo.com/account/security'),
  },
  {
    id: 'icloud',
    name: 'iCloud Mail',
    domains: ['icloud.com', 'me.com', 'mac.com'],
    mx: [/\.mail\.icloud\.com$/i],
    imap: tls('imap.mail.me.com', 993),
    smtp: starttls('smtp.mail.me.com', 587),
    username: 'email',
    authKind: 'app-password',
    confidence: 'medium',
    help: APP_PASSWORD_GENERIC('iCloud', 'https://account.apple.com/account/manage'),
    warnings: ["Si la connexion IMAP est refusée, essayez comme identifiant la partie de l'adresse située avant « @ »."],
  },
  {
    id: 'orange',
    name: 'Orange',
    domains: ['orange.fr', 'wanadoo.fr'],
    imap: tls('imap.orange.fr', 993),
    smtp: tls('smtp.orange.fr', 465),
    username: 'email',
    authKind: 'password',
    confidence: 'high',
  },
  {
    id: 'free',
    name: 'Free',
    domains: ['free.fr'],
    imap: tls('imap.free.fr', 993),
    smtp: tls('smtp.free.fr', 465),
    username: 'email',
    authKind: 'password',
    confidence: 'medium',
    warnings: [
      "L'envoi authentifié (SMTP) doit être activé dans l'espace abonné Free. Si la connexion est refusée, essayez comme identifiant la partie de l'adresse située avant « @ ».",
    ],
  },
  {
    id: 'sfr',
    name: 'SFR',
    domains: ['sfr.fr', 'neuf.fr'],
    imap: tls('imap.sfr.fr', 993),
    smtp: tls('smtp.sfr.fr', 465),
    username: 'email',
    authKind: 'password',
    confidence: 'medium',
  },
  {
    id: 'laposte',
    name: 'La Poste',
    domains: ['laposte.net'],
    imap: tls('imap.laposte.net', 993),
    smtp: tls('smtp.laposte.net', 465),
    username: 'email',
    authKind: 'password',
    confidence: 'high',
  },
  {
    id: 'bouygues',
    name: 'Bouygues Telecom',
    domains: ['bbox.fr'],
    imap: tls('imap4.bbox.fr', 993),
    smtp: starttls('smtp.bbox.fr', 587),
    username: 'email',
    authKind: 'password',
    confidence: 'medium',
  },
  {
    id: 'mailo',
    name: 'Mailo',
    domains: ['mailo.com', 'net-c.com', 'netcourrier.com', 'netc.fr', 'mailo.fr'],
    mx: [/(^|\.)mailo\.com$/i, /(^|\.)net-c\.com$/i],
    imap: tls('imap.mailo.com', 993),
    smtp: tls('smtp.mailo.com', 465),
    username: 'email',
    authKind: 'password',
    // Deux jeux de noms d'hôtes circulent dans les documentations : on propose les deux.
    confidence: 'medium',
    alternatives: [{ label: 'Mailo (mail.mailo.com)', imap: tls('mail.mailo.com', 993), smtp: tls('mail.mailo.com', 465) }],
  },
  {
    id: 'ovh',
    name: 'OVHcloud',
    domains: [],
    mx: [/(^|\.)mail\.ovh\.net$/i, /^mx\d*\.ovh\.net$/i, /^mxb\.ovh\.net$/i],
    imap: tls('ssl0.ovh.net', 993),
    smtp: tls('ssl0.ovh.net', 465),
    username: 'email',
    authKind: 'password',
    confidence: 'medium',
    alternatives: [
      { label: 'OVH E-mail Pro', imap: tls('pro1.mail.ovh.net', 993), smtp: starttls('pro1.mail.ovh.net', 587) },
      { label: 'OVH Exchange', imap: tls('ex.mail.ovh.net', 993), smtp: starttls('ex.mail.ovh.net', 587) },
    ],
  },
  {
    id: 'gandi',
    name: 'Gandi',
    domains: [],
    mx: [/(^|\.)mail\.gandi\.net$/i],
    imap: tls('mail.gandi.net', 993),
    smtp: tls('mail.gandi.net', 465),
    username: 'email',
    authKind: 'password',
    confidence: 'high',
  },
  {
    id: 'infomaniak',
    name: 'Infomaniak',
    domains: ['ik.me', 'etik.com', 'ikmail.com'],
    mx: [/(^|\.)infomaniak\.(ch|com)$/i],
    imap: tls('mail.infomaniak.com', 993),
    smtp: tls('mail.infomaniak.com', 465),
    username: 'email',
    authKind: 'password',
    confidence: 'high',
  },
  {
    id: 'gmx',
    name: 'GMX',
    domains: ['gmx.fr', 'gmx.com', 'caramail.fr', 'caramail.com'],
    imap: tls('imap.gmx.com', 993),
    smtp: starttls('mail.gmx.com', 587),
    username: 'email',
    authKind: 'password',
    confidence: 'medium',
    warnings: ["L'accès IMAP doit être activé dans les réglages du compte GMX (POP3 et IMAP)."],
  },
  {
    id: 'gmx-de',
    name: 'GMX (Allemagne)',
    domains: ['gmx.de', 'gmx.net', 'gmx.at', 'gmx.ch'],
    mx: [/(^|\.)gmx\.net$/i],
    imap: tls('imap.gmx.net', 993),
    smtp: starttls('mail.gmx.net', 587),
    username: 'email',
    authKind: 'password',
    confidence: 'medium',
  },
  {
    id: 'aol',
    name: 'AOL',
    domains: ['aol.com', 'aol.fr'],
    imap: tls('imap.aol.com', 993),
    smtp: tls('smtp.aol.com', 465),
    username: 'email',
    authKind: 'app-password',
    confidence: 'medium',
    help: APP_PASSWORD_GENERIC('AOL'),
  },
  {
    id: 'fastmail',
    name: 'Fastmail',
    domains: ['fastmail.com', 'fastmail.fm'],
    mx: [/(^|\.)messagingengine\.com$/i],
    imap: tls('imap.fastmail.com', 993),
    smtp: tls('smtp.fastmail.com', 465),
    username: 'email',
    authKind: 'app-password',
    confidence: 'high',
    help: APP_PASSWORD_GENERIC('Fastmail', 'https://app.fastmail.com/settings/security/apps'),
  },
  {
    id: 'zoho',
    name: 'Zoho Mail',
    domains: ['zoho.com', 'zohomail.com', 'zohomail.eu', 'zoho.eu'],
    mx: [/(^|\.)zoho\.(com|eu)$/i],
    imap: tls('imap.zoho.eu', 993),
    smtp: tls('smtp.zoho.eu', 465),
    username: 'email',
    authKind: 'password',
    confidence: 'medium',
    alternatives: [{ label: 'Zoho (centre de données .com)', imap: tls('imap.zoho.com', 993), smtp: tls('smtp.zoho.com', 465) }],
  },
  {
    id: 'proton-bridge',
    name: 'Proton Mail (via Proton Bridge)',
    domains: ['proton.me', 'protonmail.com', 'protonmail.ch', 'pm.me'],
    mx: [/(^|\.)protonmail\.ch$/i],
    imap: { host: '127.0.0.1', port: 1143, security: 'starttls', allowInvalidCert: true },
    smtp: { host: '127.0.0.1', port: 1025, security: 'starttls', allowInvalidCert: true },
    username: 'email',
    authKind: 'password',
    confidence: 'medium',
    help: {
      title: 'Proton Mail : passez par Proton Bridge',
      steps: [
        "Proton Mail n'offre IMAP et SMTP qu'à travers l'application Proton Bridge (abonnement payant).",
        'Installez Proton Bridge sur la même machine que le serveur Courrier et connectez-y votre compte.',
        'Dans Bridge, ouvrez les « Détails de la boîte » : recopiez ici le mot de passe propre à Bridge (ce n\'est pas celui du compte Proton) et vérifiez les ports.',
      ],
      url: 'https://proton.me/mail/bridge',
    },
    warnings: ['Bridge écoute sur 127.0.0.1 avec un certificat auto-signé : il doit tourner sur la machine qui héberge Courrier.'],
  },
];

export function presetForDomain(domain: string): ProviderPreset | undefined {
  const d = domain.toLowerCase();
  return PROVIDERS.find((p) => p.domains.includes(d));
}

export function presetForMx(host: string): ProviderPreset | undefined {
  const h = host.toLowerCase().replace(/\.$/, '');
  return PROVIDERS.find((p) => p.mx?.some((re) => re.test(h)));
}

export function presetById(id: string | null | undefined): ProviderPreset | undefined {
  return id ? PROVIDERS.find((p) => p.id === id) : undefined;
}
