/** Courriers fictifs en français : deux comptes, plusieurs fils, pièces jointes, HTML, accents, variantes de sujet. */
import type { FakeFolder, FakeMessage } from './mail-servers';

export const PERSO = { email: 'camille.dubois@exemple-perso.fr', name: 'Camille Dubois', password: 'demo-perso' };
export const PRO = { email: 'c.dubois@atelier-exemple.fr', name: 'Camille Dubois', password: 'demo-pro' };

export type Corpus = Partial<Record<FakeFolder, FakeMessage[]>>;

interface MailSpec {
  id: string;
  from: string;
  to: string;
  cc?: string;
  subject: string;
  /** Heures écoulées depuis maintenant. */
  ago: number;
  text?: string;
  html?: string;
  replyTo?: string[];
  attachments?: Array<{ filename: string; type: string; content: string | Buffer; cid?: string }>;
  flags?: string[];
  headers?: string[];
}

const encodeWord = (s: string): string => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);
const encodeMailbox = (list: string): string =>
  list
    .split(/,\s*/)
    .map((a) => a.replace(/^(.*?)\s*<(.+)>$/, (_all, n: string, addr: string) => `${encodeWord(n)} <${addr}>`))
    .join(', ');
const base64 = (data: string | Buffer): string => (Buffer.from(data as string).toString('base64').match(/.{1,76}/g) ?? []).join('\r\n');

/** Message MIME brut, entièrement en ASCII. */
export function mime(spec: MailSpec, now = Date.now()): FakeMessage {
  const date = new Date(now - spec.ago * 3_600_000);
  const b = spec.id.replace(/[^a-z0-9]/gi, '');
  const refs = spec.replyTo ?? [];
  const head = [
    `From: ${encodeMailbox(spec.from)}`,
    `To: ${encodeMailbox(spec.to)}`,
    ...(spec.cc ? [`Cc: ${encodeMailbox(spec.cc)}`] : []),
    `Subject: ${encodeWord(spec.subject)}`,
    `Date: ${date.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${spec.id}>`,
    ...(refs.length ? [`In-Reply-To: <${refs[refs.length - 1]}>`, `References: ${refs.map((r) => `<${r}>`).join(' ')}`] : []),
    ...(spec.headers ?? []),
    'MIME-Version: 1.0',
  ];
  const part = (type: string, content: string): string => `Content-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${base64(content)}`;
  const textPart = spec.text !== undefined ? part('text/plain', spec.text) : null;
  const htmlPart = spec.html !== undefined ? part('text/html', spec.html) : null;
  const wrap = (kind: string, tag: string, parts: string[]): string =>
    `Content-Type: multipart/${kind}; boundary="${tag}${b}"\r\n\r\n${parts.map((p) => `--${tag}${b}\r\n${p}\r\n`).join('')}--${tag}${b}--`;
  let body = textPart && htmlPart ? wrap('alternative', 'alt', [textPart, htmlPart]) : (textPart ?? htmlPart ?? part('text/plain', ''));
  const files = (spec.attachments ?? []).map((a) => ({
    inline: !!a.cid,
    raw: [
      `Content-Type: ${a.type}; name="${encodeWord(a.filename)}"`,
      'Content-Transfer-Encoding: base64',
      ...(a.cid ? [`Content-ID: <${a.cid}>`] : []),
      `Content-Disposition: ${a.cid ? 'inline' : 'attachment'}; filename="${encodeWord(a.filename)}"`,
      '',
      base64(a.content),
    ].join('\r\n'),
  }));
  const inline = files.filter((f) => f.inline);
  const attached = files.filter((f) => !f.inline);
  if (inline.length) body = wrap('related', 'rel', [body, ...inline.map((f) => f.raw)]);
  if (attached.length) body = wrap('mixed', 'mix', [body, ...attached.map((f) => f.raw)]);
  return { raw: `${head.join('\r\n')}\r\n${body}\r\n`, date, ...(spec.flags ? { flags: spec.flags } : {}) };
}

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const PDF = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n';
const SEEN = ['\\Seen'];

const PERSO_BOX = `${PERSO.name} <${PERSO.email}>`;
const PRO_BOX = `${PRO.name} <${PRO.email}>`;
const HELENE = 'Hélène Marchand <helene.marchand@syndic-exemple.fr>';
const YOUSSEF = 'Youssef Amrani <youssef@couverture-exemple.fr>';
const LEA = 'Léa Dubois <lea.dubois@famille-exemple.fr>';
const PAUL = 'Paul Girard <paul.girard@famille-exemple.fr>';
const INES = 'Inès Roche <ines.roche@client-exemple.com>';
const TOM = 'Tom Leroy <tom@atelier-exemple.fr>';

export function personalCorpus(now = Date.now()): Corpus {
  const m = (spec: MailSpec): FakeMessage => mime(spec, now);
  return {
    inbox: [
      m({
        id: 'toit-1@syndic-exemple.fr', from: HELENE, to: PERSO_BOX, cc: YOUSSEF, subject: 'Réfection de la toiture – devis à valider', ago: 200, flags: SEEN,
        text: 'Bonjour,\n\nVous trouverez ci-joint le devis de la réfection de la toiture.\nMerci de me donner votre avis avant la fin du mois.\n\nCordialement,\nHélène Marchand',
        attachments: [{ filename: 'Devis toiture n°2026-118.pdf', type: 'application/pdf', content: PDF }],
      }),
      m({
        id: 'toit-3@couverture-exemple.fr', from: YOUSSEF, to: PERSO_BOX, cc: HELENE, subject: 'RE: Réfection de la toiture – devis à valider', ago: 26,
        replyTo: ['toit-1@syndic-exemple.fr', 'toit-2@exemple-perso.fr'],
        text: "Bonjour,\n\nOui, l'échafaudage est compris dans le prix. Nous pouvons commencer le 11 janvier si le temps le permet.\n\nYoussef Amrani\n\nLe 20 décembre, Camille Dubois a écrit :\n> L'échafaudage est-il compris ?",
      }),
      m({
        id: 'toit-4@syndic-exemple.fr', from: HELENE, to: PERSO_BOX, subject: 'Re: Réfection de la toiture – devis à valider', ago: 3, flags: ['\\Flagged'],
        replyTo: ['toit-1@syndic-exemple.fr', 'toit-2@exemple-perso.fr', 'toit-3@couverture-exemple.fr'],
        text: 'Parfait pour le 11 janvier.\nPouvez-vous me renvoyer le devis signé avant vendredi ?\n\nHélène',
      }),
      m({
        id: 'noel-1@famille-exemple.fr', from: LEA, to: `${PERSO_BOX}, ${PAUL}`, subject: 'Réveillon : qui apporte quoi ?', ago: 50, flags: SEEN,
        text: "Coucou à tous,\n\nJe m'occupe des huîtres et du fromage. Il reste l'entrée et le dessert !\n\nBises,\nLéa",
        html: "<p>Coucou à tous,</p><p>Je m'occupe des <b>huîtres</b> et du fromage. Il reste l'entrée et le dessert !</p><p>Bises,<br>Léa</p>",
      }),
      m({
        id: 'noel-2@famille-exemple.fr', from: PAUL, to: `${LEA}, ${PERSO_BOX}`, subject: 'Re: Réveillon : qui apporte quoi ?', ago: 5, replyTo: ['noel-1@famille-exemple.fr'],
        text: 'Je prends la bûche. Voici la photo de celle de l\'an dernier.',
        html: '<p>Je prends la bûche. Voici la photo de celle de l\'an dernier.</p><img src="cid:buche@famille" alt="Bûche">',
        attachments: [{ filename: 'bûche.png', type: 'image/png', content: PIXEL, cid: 'buche@famille' }],
      }),
      m({
        id: 'lettre-12@jardin-exemple.org', from: 'Le Jardin partagé <lettre@jardin-exemple.org>', to: PERSO_BOX, subject: '[Jardin] La lettre de décembre', ago: 70,
        headers: ['List-Unsubscribe: <https://jardin-exemple.org/desabonnement>'],
        html: '<html><head><title>Lettre</title><style>.titre{color:#065f46;background:url(https://images.exemple.org/fond.png)} @import url(https://pisteur.exemple/x.css);</style></head><body onload="alert(1)"><h1 class="titre">Les travaux d\'hiver</h1><img src="https://images.exemple.org/jardin.jpg" alt="Le jardin"><p onclick="vol()">Taille, paillage et <a href="https://jardin-exemple.org/agenda">agenda</a>.</p><script>document.location="https://mechant.exemple"</script><a href="javascript:alert(1)">piège</a></body></html>',
      }),
      m({
        id: 'banque-77@banque-exemple.fr', from: 'Banque Exemple <no-reply@banque-exemple.fr>', to: PERSO_BOX, subject: 'Votre relevé de décembre est disponible', ago: 30, flags: SEEN,
        text: 'Bonjour,\nVotre relevé de compte est disponible dans votre espace client.',
      }),
      m({
        id: 'club-2@randonnee-exemple.fr', from: 'Marc Vidal <marc@randonnee-exemple.fr>', to: PERSO_BOX, subject: 'Re: Sortie raquettes de janvier', ago: 100, flags: SEEN,
        text: 'Je te confirme les dates : 16 et 17 janvier. Il reste quatre places.',
      }),
    ],
    sent: [
      m({
        id: 'toit-2@exemple-perso.fr', from: PERSO_BOX, to: HELENE, cc: YOUSSEF, subject: 'Re: Réfection de la toiture – devis à valider', ago: 96, flags: SEEN,
        replyTo: ['toit-1@syndic-exemple.fr'], text: "Bonjour Hélène,\n\nLe montant me convient. L'échafaudage est-il compris ?\n\nCamille",
      }),
      m({
        id: 'club-1@exemple-perso.fr', from: PERSO_BOX, to: 'Marc Vidal <marc@randonnee-exemple.fr>', subject: 'Sortie raquettes de janvier', ago: 120, flags: SEEN,
        text: 'Salut Marc, tu as les dates de la sortie de janvier ?',
      }),
      m({
        id: 'croise-1@exemple-perso.fr', from: PERSO_BOX, to: PRO_BOX, subject: 'Photos à imprimer lundi', ago: 20, flags: SEEN, text: 'Penser à imprimer les photos au bureau.',
      }),
    ],
    drafts: [
      m({
        id: 'brouillon-1@exemple-perso.fr', from: PERSO_BOX, to: LEA, subject: 'Re: Réveillon : qui apporte quoi ?', ago: 4, flags: ['\\Draft', '\\Seen'],
        replyTo: ['noel-1@famille-exemple.fr'], text: "Je m'occupe de l'entrée : velouté de potimarron.",
      }),
    ],
    archive: [
      m({
        id: 'assur-1@assurance-exemple.fr', from: 'Assurance Exemple <contact@assurance-exemple.fr>', to: PERSO_BOX, subject: "Attestation d'assurance habitation", ago: 900, flags: SEEN,
        text: 'Veuillez trouver votre attestation en pièce jointe.', attachments: [{ filename: 'attestation.pdf', type: 'application/pdf', content: PDF }],
      }),
    ],
  };
}

export function professionalCorpus(now = Date.now()): Corpus {
  const m = (spec: MailSpec): FakeMessage => mime(spec, now);
  return {
    inbox: [
      m({
        id: 'site-1@client-exemple.com', from: INES, to: PRO_BOX, cc: TOM, subject: 'Refonte du site : maquettes', ago: 75, flags: SEEN,
        text: "Bonjour Camille,\n\nLes maquettes nous plaisent beaucoup. Deux remarques sur la page d'accueil :\n- le titre est trop discret ;\n- il manque un accès direct à la prise de rendez-vous.\n\nInès",
      }),
      m({
        id: 'site-3@client-exemple.com', from: INES, to: PRO_BOX, subject: 'RE: Refonte du site : maquettes', ago: 1.5, replyTo: ['site-1@client-exemple.com', 'site-2@atelier-exemple.fr'],
        text: "C'est exactement ce qu'il fallait, merci ! On peut mettre en ligne mardi ?",
      }),
      m({
        id: 'site-4@atelier-exemple.fr', from: TOM, to: PRO_BOX, subject: 'TR: Refonte du site : maquettes', ago: 60, flags: SEEN,
        text: 'Je te transfère les retours, avec le tableau de suivi.\n\n---------- Message transféré ----------\nDe : Inès Roche',
        attachments: [
          { filename: 'suivi.csv', type: 'text/csv', content: 'tâche;état\nMaquettes;validées\n' },
          { filename: 'notes de réunion.txt', type: 'text/plain', content: 'Réunion du 18 décembre : accueil validé.\n' },
        ],
      }),
      m({
        id: 'facture-1@hebergeur-exemple.net', from: 'Hébergeur Exemple <facturation@hebergeur-exemple.net>', to: PRO_BOX, subject: 'Facture F-2026-4471', ago: 40,
        text: 'Votre facture est jointe à ce message. Montant : 23,88 €.', attachments: [{ filename: 'F-2026-4471.pdf', type: 'application/pdf', content: PDF }],
      }),
      m({
        id: 'croise-1@exemple-perso.fr', from: PERSO_BOX, to: PRO_BOX, subject: 'Photos à imprimer lundi', ago: 20, text: 'Penser à imprimer les photos au bureau.',
      }),
      m({
        id: 'facture-0@hebergeur-exemple.net', from: 'Hébergeur Exemple <facturation@hebergeur-exemple.net>', to: PRO_BOX, subject: 'Facture F-2026-4120', ago: 760, flags: SEEN,
        text: 'Votre facture est jointe à ce message. Montant : 23,88 €.',
      }),
    ],
    sent: [
      m({
        id: 'site-2@atelier-exemple.fr', from: PRO_BOX, to: INES, cc: TOM, subject: 'Re: Refonte du site : maquettes', ago: 52, flags: SEEN, replyTo: ['site-1@client-exemple.com'],
        text: "Bonjour Inès,\n\nMerci pour ces retours. Voici la page d'accueil corrigée.\n\nCamille",
      }),
    ],
    drafts: [
      m({
        id: 'brouillon-2@atelier-exemple.fr', from: PRO_BOX, to: 'Studio Lumière <contact@studio-exemple.fr>', subject: 'Demande de devis photo', ago: 28, flags: ['\\Draft', '\\Seen'],
        text: 'Bonjour, je cherche un photographe pour trois demi-journées en février.',
        attachments: [{ filename: 'cahier des charges.txt', type: 'text/plain', content: 'Trois demi-journées, six portraits.\n' }],
      }),
    ],
    archive: [],
  };
}

/** Courriers livrés en direct pendant la démonstration. */
export function liveMails(now = Date.now()): Array<{ account: 'perso' | 'pro'; mail: FakeMessage }> {
  const stamp = now.toString(36);
  return [
    {
      account: 'pro',
      mail: mime({ id: `direct-1.${stamp}@client-exemple.com`, from: INES, to: PRO_BOX, subject: 'RE: Refonte du site : maquettes', ago: 0, replyTo: ['site-3@client-exemple.com'], text: 'Petite précision : mardi à 10 h, si possible.' }, now),
    },
    {
      account: 'perso',
      mail: mime({ id: `direct-2.${stamp}@famille-exemple.fr`, from: LEA, to: PERSO_BOX, subject: 'Tu arrives à quelle heure ?', ago: 0, text: 'On passe à table vers 20 h.' }, now),
    },
  ];
}
