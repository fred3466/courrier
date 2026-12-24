/**
 * Jeu de données fictif de la démonstration : 3 comptes, 8 libellés, des règles,
 * une quarantaine de conversations et des brouillons. Tout est inventé.
 * Les dates sont exprimées en heures avant « maintenant » pour rester vivantes.
 */
import type { Address, ColorMode, FolderRole, Priority, RuleInput } from '@courrier/shared';

export type AccountKey = 'perso' | 'pro' | 'asso';

export interface SeedAccount {
  key: AccountKey;
  id: string;
  email: string;
  displayName: string;
  label: string;
  color: string;
  providerId: string;
  host: string;
  signature: string;
}

export const SEED_ACCOUNTS: SeedAccount[] = [
  {
    key: 'perso',
    id: 'acc_perso',
    email: 'camille.martin@exemple.fr',
    displayName: 'Camille Martin',
    label: 'Perso',
    color: '#6366f1',
    providerId: 'exemple',
    host: 'exemple.fr',
    signature: 'Camille',
  },
  {
    key: 'pro',
    id: 'acc_pro',
    email: 'camille@atelier-martin.exemple.fr',
    displayName: 'Camille Martin – Atelier Martin',
    label: 'Pro',
    color: '#059669',
    providerId: 'perso-domaine',
    host: 'atelier-martin.exemple.fr',
    signature: 'Camille Martin\nAtelier Martin, logiciels sur mesure',
  },
  {
    key: 'asso',
    id: 'acc_asso',
    email: 'camille@velo-quartier.exemple.org',
    displayName: 'Camille Martin (Vélo Quartier)',
    label: 'Asso',
    color: '#92400e',
    providerId: 'asso',
    host: 'velo-quartier.exemple.org',
    signature: 'Camille, trésorerie de Vélo Quartier',
  },
];

const person = (name: string, address: string): Address => ({ name, address });

export const PEOPLE = {
  sophie: person('Sophie Lambert', 'sophie.lambert@helios.exemple.fr'),
  karim: person('Karim Benali', 'karim.benali@helios.exemple.fr'),
  lea: person('Léa Fontaine', 'lea.fontaine@exemple.com'),
  thomas: person('Thomas Girard', 'thomas.girard@cabinet-girard.exemple.fr'),
  claire: person('Claire Dubois', 'claire.dubois@boulangerie-dubois.exemple.fr'),
  antoine: person('Antoine Leroy', 'a.leroy@cabinet-leroy.exemple.fr'),
  nadia: person('Nadia Cherif', 'nadia@studio-cherif.exemple.com'),
  nuage: person('Nuage Hébergement', 'factures@nuage-hebergement.exemple.com'),
  lettre: person('La Lettre du Code', 'lettre@lettreducode.exemple.org'),
  jll: person('Journées du logiciel libre', 'programme@jll.exemple.org'),
  vauban: person('Imprimerie Vauban', 'devis@imprimerie-vauban.exemple.fr'),
  manon: person('Manon Perrin', 'manon.perrin@exemple.com'),
  maman: person('Françoise Martin', 'francoise.martin@exemple.fr'),
  julien: person('Julien Martin', 'julien.martin@exemple.com'),
  syndic: person('Syndic Lagrange', 'gestion@syndic-lagrange.exemple.fr'),
  helene: person('Hélène Roux', 'helene.roux@exemple.org'),
  energie: person('Énergie Soleil', 'facturation@energie-soleil.exemple.fr'),
  fibre: person('Fibre Azur', 'ne-pas-repondre@fibre-azur.exemple.fr'),
  banque: person('Banque Atlas', 'messagerie@banque-atlas.exemple.fr'),
  impots: person('Service des impôts', 'ne-pas-repondre@impots.exemple.fr'),
  rando: person('Rails & Rando', 'infos@railsetrando.exemple.com'),
  marche: person('Marché Bio du Jeudi', 'bonjour@marchebio.exemple.fr'),
  colis: person('ColisVite', 'suivi@colisvite.exemple.com'),
  garage: person('Garage du Canal', 'contact@garage-canal.exemple.fr'),
  musique: person('École de musique', 'secretariat@ecole-musique.exemple.fr'),
  gite: person('Gîte des Trois Sources', 'reservation@trois-sources.exemple.fr'),
  marc: person('Marc Petit', 'marc.petit@exemple.org'),
  ines: person('Inès Moreau', 'ines.moreau@exemple.com'),
  mairie: person('Mairie – Vie associative', 'vie-associative@mairie.exemple.fr'),
  promo: person('Méga Déstockage', 'offres@mega-destockage.exemple.com'),
} satisfies Record<string, Address>;

export type PersonKey = keyof typeof PEOPLE;

export interface SeedLabel {
  id: string;
  name: string;
  description?: string;
  colorMode: 'manual' | 'auto';
  color: string;
  priority: Priority;
  pinned?: boolean;
  /** Consultations : [score, il y a n heures]. */
  views?: [number, number];
}

export const SEED_LABELS: SeedLabel[] = [
  {
    id: 'l_helios',
    name: 'Projet Hélios',
    description: 'Tout ce qui touche au client Hélios Énergie',
    colorMode: 'manual',
    color: '#ea580c',
    priority: 3,
    pinned: true,
    views: [6, 2],
  },
  { id: 'l_clients', name: 'Clients', colorMode: 'manual', color: '#2563eb', priority: 3, views: [2, 20] },
  {
    id: 'l_copro',
    name: 'Copropriété',
    description: 'Syndic, conseil syndical, travaux',
    colorMode: 'manual',
    color: '#0891b2',
    priority: 3,
    views: [3, 6],
  },
  { id: 'l_famille', name: 'Famille', colorMode: 'manual', color: '#db2777', priority: 3, views: [4, 4] },
  { id: 'l_factures', name: 'Factures', colorMode: 'manual', color: '#ca8a04', priority: 2, views: [1, 70] },
  { id: 'l_banque', name: 'Banque et impôts', colorMode: 'manual', color: '#65a30d', priority: 2 },
  {
    id: 'l_asso',
    name: 'Vélo Quartier',
    description: 'Couleur automatique : elle suit la chaleur du libellé',
    colorMode: 'auto',
    color: '#9333ea',
    priority: 2,
    views: [2, 30],
  },
  { id: 'l_infos', name: "Lettres d'information", colorMode: 'manual', color: '#475569', priority: 1 },
];

/** Règles de départ ; les libellés de la démonstration sont posés en les rejouant. */
export const SEED_RULES: Array<RuleInput & { id: string }> = [
  {
    id: 'r_helios',
    name: 'Projet Hélios',
    conditions: {
      match: 'any',
      participants: { values: ['@helios.exemple.fr'], fields: ['from', 'to', 'cc'], mode: 'any' },
      subject: { mode: 'contains', value: 'Hélios' },
    },
    target: { kind: 'label', labelId: 'l_helios', scope: 'conversation' },
  },
  {
    id: 'r_clients',
    name: 'Clients',
    conditions: {
      match: 'all',
      participants: {
        values: ['@helios.exemple.fr', '@boulangerie-dubois.exemple.fr', '@cabinet-leroy.exemple.fr'],
        fields: ['from', 'to', 'cc'],
        mode: 'any',
      },
    },
    target: { kind: 'label', labelId: 'l_clients', scope: 'conversation' },
  },
  {
    id: 'r_copro',
    name: 'Copropriété',
    conditions: {
      match: 'all',
      participants: {
        values: ['@syndic-lagrange.exemple.fr', 'helene.roux@exemple.org'],
        fields: ['from', 'to', 'cc'],
        mode: 'any',
      },
    },
    target: { kind: 'label', labelId: 'l_copro', scope: 'conversation' },
  },
  {
    id: 'r_famille',
    name: 'Famille',
    conditions: {
      match: 'all',
      participants: {
        values: ['francoise.martin@exemple.fr', 'julien.martin@exemple.com'],
        fields: ['from', 'to', 'cc'],
        mode: 'any',
      },
    },
    target: { kind: 'label', labelId: 'l_famille', scope: 'conversation' },
  },
  {
    id: 'r_factures',
    name: 'Factures',
    conditions: { match: 'all', subject: { mode: 'contains', value: 'facture' } },
    target: { kind: 'label', labelId: 'l_factures', scope: 'message' },
  },
  {
    id: 'r_banque',
    name: 'Banque et impôts',
    conditions: {
      match: 'all',
      participants: { values: ['@banque-atlas.exemple.fr', '@impots.exemple.fr'], fields: ['from'], mode: 'any' },
    },
    target: { kind: 'label', labelId: 'l_banque', scope: 'conversation' },
  },
  {
    id: 'r_releves',
    name: 'Relevés de compte (une seule conversation)',
    conditions: {
      match: 'all',
      participants: { values: ['messagerie@banque-atlas.exemple.fr'], fields: ['from'], mode: 'any' },
      subject: { mode: 'variant', value: 'Votre relevé de compte est disponible', threshold: 0.75 },
    },
    target: { kind: 'conversation', conversationId: 'c_releves' },
    actions: { setPriority: 1 },
  },
  {
    id: 'r_asso',
    name: 'Tout le compte Asso',
    conditions: { match: 'all', accountIds: ['acc_asso'] },
    target: { kind: 'label', labelId: 'l_asso', scope: 'conversation' },
  },
  {
    id: 'r_infos',
    name: "Lettres d'information",
    conditions: {
      match: 'all',
      participants: {
        values: ['lettre@lettreducode.exemple.org', 'infos@railsetrando.exemple.com', 'bonjour@marchebio.exemple.fr'],
        fields: ['from'],
        mode: 'any',
      },
    },
    target: { kind: 'label', labelId: 'l_infos', scope: 'conversation' },
  },
];

export interface SeedAttachment {
  name: string;
  type: string;
  /** Taille en kilo-octets. */
  kb: number;
}

export interface SeedMessage {
  /** 'in' par défaut. */
  dir?: 'in' | 'out';
  /** Compte concerné ; par défaut celui de la conversation. */
  acc?: AccountKey;
  /** Expéditeur (message reçu). */
  from?: PersonKey;
  /** Destinataires (message envoyé) ou autres destinataires (message reçu). */
  to?: PersonKey[];
  cc?: PersonKey[];
  /** Destinataire = un autre compte de l'utilisateur (échange entre comptes). */
  toAccount?: AccountKey;
  subject?: string;
  /** Heures avant maintenant. */
  ago: number;
  text: string;
  html?: 'invoice' | 'newsletter';
  unread?: boolean;
  flagged?: boolean;
  att?: SeedAttachment[];
  folder?: FolderRole;
}

export interface SeedConversation {
  id: string;
  acc: AccountKey;
  subject: string;
  /** Titre personnalisé. */
  title?: string;
  /** Libellés ajoutés à la main (en plus de ceux posés par les règles). */
  labels?: string[];
  priority?: Priority;
  pinned?: boolean;
  muted?: boolean;
  colorMode?: ColorMode;
  color?: string;
  /** Consultations : [score, il y a n heures]. */
  views?: [number, number];
  archived?: boolean;
  messages: SeedMessage[];
}

const pdf = (name: string, kb: number): SeedAttachment => ({ name, type: 'application/pdf', kb });
const img = (name: string, kb: number): SeedAttachment => ({ name, type: 'image/jpeg', kb });

export const SEED_CONVERSATIONS: SeedConversation[] = [
  // ───────────── Pro : projet Hélios ─────────────
  {
    id: 'c_prod',
    acc: 'pro',
    subject: 'Mise en production vendredi : point bloquant',
    priority: 4,
    pinned: true,
    views: [7, 1],
    messages: [
      {
        from: 'sophie',
        cc: ['karim'],
        ago: 30,
        text: "Bonjour Camille,\n\nLa recette s'est bien passée dans l'ensemble, mais un point nous bloque pour vendredi : l'export comptable sort des montants hors taxes arrondis à l'euro. Notre service financier refuse de valider tant que ce n'est pas au centime.\n\nPeux-tu me dire si c'est corrigeable d'ici jeudi soir ?\n\nSophie",
      },
      {
        dir: 'out',
        to: ['sophie'],
        cc: ['karim'],
        ago: 29,
        text: "Bonjour Sophie,\n\nBien vu. L'arrondi vient du gabarit d'export, pas du calcul : les montants sont justes en base. Je corrige le gabarit ce soir et je vous livre une version de test demain matin.\n\nCamille",
      },
      {
        from: 'karim',
        to: ['sophie'],
        ago: 27,
        text: "Merci Camille. De notre côté, il faudra aussi que la sauvegarde de la base soit faite avant la bascule. Je préviens l'exploitation.\n\nKarim",
      },
      {
        dir: 'out',
        to: ['sophie', 'karim'],
        ago: 20,
        text: "Bonjour à tous les deux,\n\nLa version corrigée est en ligne sur l'environnement de test. J'ai joint trois exports d'exemple pour votre service financier.\n\nCamille",
        att: [{ name: 'exports-exemple.zip', type: 'application/zip', kb: 184 }],
      },
      {
        from: 'sophie',
        cc: ['karim'],
        ago: 9,
        text: "Les exports sont bons, merci. Il reste la validation écrite de la direction financière, que j'attends pour cet après-midi.\n\nSophie",
      },
      {
        from: 'karim',
        to: ['sophie'],
        ago: 5,
        text: "La sauvegarde est planifiée vendredi à 6 h. Fenêtre de bascule : 7 h à 9 h. Camille, tu confirmes ta disponibilité sur ce créneau ?",
      },
      {
        dir: 'out',
        to: ['karim', 'sophie'],
        ago: 4.5,
        text: "Je confirme, je serai connectée dès 6 h 45. Je vous envoie la liste de contrôle ce soir.",
      },
      {
        from: 'sophie',
        cc: ['karim'],
        ago: 1.2,
        unread: true,
        text: "Mauvaise nouvelle : la direction financière demande un dernier test sur les factures d'avoir avant de signer. Sans ça, pas de mise en production vendredi.\n\nEst-ce que tu peux nous préparer un jeu d'essai avec deux avoirs ?",
      },
      {
        from: 'karim',
        to: ['sophie'],
        ago: 0.6,
        unread: true,
        text: "Je peux fournir deux avoirs réels anonymisés d'ici une heure, si ça t'aide. Dis-moi.",
      },
    ],
  },
  {
    id: 'c_recette',
    acc: 'pro',
    subject: 'Hélios – recette du module de facturation',
    views: [3, 8],
    messages: [
      {
        from: 'sophie',
        ago: 80,
        text: "Bonjour Camille,\n\nVoici le cahier de recette complété par nos équipes. 41 cas passés, 3 anomalies mineures, 1 bloquante (voir page 4).\n\nSophie",
        att: [pdf('cahier-de-recette-v2.pdf', 412)],
      },
      {
        dir: 'out',
        to: ['sophie'],
        ago: 76,
        text: "Merci Sophie. La bloquante est reproduite, je la traite en priorité. Les trois mineures seront dans la livraison de lundi.",
      },
      {
        from: 'sophie',
        ago: 52,
        text: "Parfait. Peux-tu aussi ajouter le numéro de bon de commande sur la facture PDF ? C'est une demande de dernière minute de la comptabilité.",
      },
      {
        dir: 'out',
        to: ['sophie'],
        ago: 50,
        text: "Oui, c'est faisable sans risque. Je l'ajoute sous la référence client.",
      },
      {
        from: 'sophie',
        ago: 28,
        text: 'Livraison de lundi validée de notre côté. Merci pour la réactivité.',
      },
      {
        from: 'karim',
        to: ['sophie'],
        ago: 5.5,
        text: "Pour information, j'ai archivé le cahier de recette signé dans notre espace projet.",
      },
    ],
  },
  {
    id: 'c_avenant',
    acc: 'pro',
    subject: 'Avenant n° 2 au contrat de maintenance',
    messages: [
      {
        from: 'karim',
        ago: 54,
        flagged: true,
        text: "Bonjour Camille,\n\nVous trouverez ci-joint l'avenant n° 2, qui étend la maintenance au module de facturation à compter du 1er janvier. Merci de nous le retourner signé avant la fin du mois.\n\nCordialement,\nKarim Benali",
        att: [pdf('avenant-2-maintenance.pdf', 268)],
      },
      {
        dir: 'out',
        to: ['karim'],
        ago: 47,
        text: "Bonjour Karim,\n\nBien reçu. Une question sur l'article 3 : le délai d'intervention de 4 heures s'applique-t-il aussi le week-end ?\n\nCamille",
      },
      {
        from: 'karim',
        ago: 26,
        text: "Non, uniquement les jours ouvrés, de 8 h à 19 h. Je fais préciser la phrase et je vous renvoie le document.",
      },
    ],
  },
  {
    id: 'c_copil',
    acc: 'pro',
    subject: 'Compte rendu du comité de pilotage Hélios',
    messages: [
      {
        from: 'sophie',
        cc: ['karim'],
        ago: 75,
        text: "Bonjour,\n\nCi-joint le compte rendu du comité de pilotage de mardi. Deux décisions à retenir : mise en production vendredi si la recette est validée, et lancement de l'étude du portail fournisseurs en février.\n\nSophie",
        att: [pdf('CR-copil-decembre.pdf', 156)],
      },
      { dir: 'out', to: ['sophie'], ago: 73, text: 'Merci Sophie, rien à ajouter de mon côté.' },
    ],
  },
  // ───────────── Pro : autres clients et partenaires ─────────────
  {
    id: 'c_panier',
    acc: 'pro',
    subject: 'Commande en ligne : bug sur le panier',
    views: [2, 3],
    messages: [
      {
        from: 'claire',
        ago: 23,
        text: "Bonjour Camille,\n\nDepuis hier, deux clientes m'ont dit que leur panier se vidait au moment de payer. Je n'arrive pas à reproduire sur mon téléphone. Est-ce que vous pouvez regarder ?\n\nClaire Dubois\nBoulangerie Dubois",
      },
      {
        dir: 'out',
        to: ['claire'],
        ago: 22,
        text: "Bonjour Claire,\n\nJe regarde tout de suite. Savez-vous si elles commandaient depuis un iPhone ?",
      },
      { from: 'claire', ago: 21, text: "Oui, les deux. L'une d'elles m'a envoyé une capture, je vous la transmets." },
      {
        dir: 'out',
        to: ['claire'],
        ago: 6,
        text: "J'ai trouvé : la session expirait trop vite dans Safari. Le correctif est en ligne depuis 9 h. Pouvez-vous demander à l'une d'elles de réessayer ?",
      },
      {
        from: 'claire',
        ago: 2.1,
        unread: true,
        text: "Ça remarche, merci ! En revanche, la galette des rois n'apparaît pas dans la catégorie « Fêtes ». C'est normal ?",
        att: [img('capture-categorie.jpg', 220)],
      },
    ],
  },
  {
    id: 'c_devis_leroy',
    acc: 'pro',
    subject: 'Devis refonte du site – Cabinet Leroy',
    messages: [
      {
        from: 'antoine',
        ago: 120,
        text: "Bonjour,\n\nNotre cabinet d'avocats souhaite refondre son site et y ajouter une prise de rendez-vous en ligne. On m'a recommandé votre atelier. Pourriez-vous nous faire une proposition ?\n\nAntoine Leroy",
      },
      {
        dir: 'out',
        to: ['antoine'],
        ago: 98,
        text: "Bonjour Maître Leroy,\n\nMerci pour votre message. Voici une première proposition en deux lots : refonte du site (lot 1) et prise de rendez-vous (lot 2).\n\nCamille Martin",
        att: [pdf('proposition-cabinet-leroy.pdf', 310)],
      },
      {
        from: 'antoine',
        ago: 49,
        text: "Merci. Le lot 2 nous intéresse davantage que prévu. Est-il possible de le chiffrer seul, avec synchronisation de nos agendas ?",
      },
      {
        dir: 'out',
        to: ['antoine'],
        ago: 31,
        text: 'Tout à fait. Je vous envoie un devis séparé pour le lot 2 en début de semaine.',
      },
    ],
  },
  {
    id: 'c_maquettes',
    acc: 'pro',
    subject: "Maquettes v3 de l'appli de commande",
    messages: [
      {
        from: 'nadia',
        ago: 33,
        text: "Salut Camille,\n\nVoilà la v3 des maquettes. J'ai revu l'écran panier et simplifié le choix du créneau de retrait. Dis-moi ce que tu en penses avant que je décline en sombre.\n\nNadia",
        att: [img('panier-v3.jpg', 640), img('creneau-v3.jpg', 588)],
      },
      {
        dir: 'out',
        to: ['nadia'],
        ago: 30,
        text: "Très bien, le créneau est beaucoup plus clair. Juste une réserve : le bouton « Payer » est trop proche du bord en bas, on risque les appuis involontaires.",
      },
      { from: 'nadia', ago: 8, text: 'Bien vu, je remonte le bouton et je t’envoie la version sombre demain.' },
    ],
  },
  {
    id: 'c_bilan',
    acc: 'pro',
    subject: 'Bilan comptable 2026 : pièces manquantes',
    priority: 3,
    messages: [
      {
        from: 'thomas',
        ago: 100,
        text: "Bonjour Camille,\n\nPour clôturer l'exercice, il me manque les relevés bancaires d'octobre et de novembre ainsi que la facture d'achat de l'ordinateur portable.\n\nBien cordialement,\nThomas Girard",
      },
      { dir: 'out', to: ['thomas'], ago: 96, text: "Bonjour Thomas,\n\nJe vous envoie tout cela d'ici vendredi." },
      {
        from: 'thomas',
        ago: 26,
        unread: true,
        text: "Bonjour Camille,\n\nPetite relance : sans ces pièces avant le 31, je ne pourrai pas déposer les comptes dans les délais.\n\nThomas Girard",
      },
    ],
  },
  {
    id: 'c_facture_nuage',
    acc: 'pro',
    subject: 'Votre facture de décembre est disponible',
    messages: [
      {
        from: 'nuage',
        ago: 50,
        html: 'invoice',
        text: "Bonjour,\n\nVotre facture n° NH-2026-12-4471 d'un montant de 38,40 € TTC est disponible dans votre espace client. Elle sera prélevée le 5 janvier.\n\nNuage Hébergement",
        att: [pdf('NH-2026-12-4471.pdf', 88)],
      },
    ],
  },
  {
    id: 'c_domaine',
    acc: 'pro',
    subject: 'Renouvellement de votre nom de domaine',
    messages: [
      {
        from: 'nuage',
        ago: 150,
        text: "Bonjour,\n\nVotre nom de domaine arrive à échéance dans 30 jours. Le renouvellement automatique est activé : vous n'avez rien à faire.\n\nNuage Hébergement",
      },
    ],
  },
  {
    id: 'c_lettre_212',
    acc: 'pro',
    subject: 'La Lettre du Code n° 212 : SQLite en production',
    messages: [
      {
        from: 'lettre',
        ago: 6.5,
        unread: true,
        html: 'newsletter',
        text: "Cette semaine : pourquoi de plus en plus d'équipes font tourner SQLite en production, un retour d'expérience sur les migrations sans interruption, et notre sélection de lectures.\n\nBonne lecture !",
      },
    ],
  },
  {
    id: 'c_lettre_211',
    acc: 'pro',
    subject: 'La Lettre du Code n° 211 : le retour du serveur unique',
    archived: true,
    messages: [
      {
        from: 'lettre',
        ago: 174,
        html: 'newsletter',
        text: "Cette semaine : un seul serveur, bien dimensionné, suffit-il ? Trois témoignages, et un guide pratique pour mesurer avant de répartir.\n\nBonne lecture !",
      },
    ],
  },
  {
    id: 'c_jll',
    acc: 'pro',
    subject: "Proposition d'intervention retenue",
    messages: [
      {
        from: 'jll',
        ago: 102,
        text: "Bonjour,\n\nNous avons le plaisir de vous annoncer que votre proposition « Un client e-mail qui vous obéit » est retenue pour l'édition de mars. Merci de confirmer votre participation avant le 15 janvier.\n\nLe comité de programme",
      },
      {
        dir: 'out',
        to: ['jll'],
        ago: 95,
        text: 'Bonjour,\n\nMerci, je confirme ma participation. Quelle est la durée prévue pour le créneau ?',
      },
    ],
  },
  {
    id: 'c_pr482',
    acc: 'pro',
    subject: 'Relecture de la demande de fusion n° 482',
    views: [4, 5],
    messages: [
      {
        from: 'lea',
        ago: 46,
        text: "Salut,\n\nJ'ai ouvert la n° 482 : passage de la file d'envoi en traitement par lots. Tu peux y jeter un œil quand tu as un moment ? Rien d'urgent.\n\nLéa",
      },
      {
        dir: 'out',
        to: ['lea'],
        ago: 44,
        text: "Je regarde ce soir. Première remarque à chaud : que se passe-t-il si le serveur redémarre au milieu d'un lot ?",
      },
      { from: 'lea', ago: 43, text: 'Bonne question. Le lot est repris en entier, donc risque de doublons. Je vais ajouter une clé de déduplication.' },
      { dir: 'out', to: ['lea'], ago: 28, text: "Relu en entier. C'est propre. Deux commentaires sur les tests, le reste est bon pour moi." },
      { from: 'lea', ago: 25, text: 'Merci ! Je corrige les tests demain matin.' },
      { from: 'lea', ago: 7, text: "C'est poussé. La clé de déduplication est en place, avec un test de redémarrage." },
      {
        from: 'lea',
        ago: 3.2,
        unread: true,
        text: "Dernier point : l'intégration continue échoue sur un test sans rapport (délai dépassé). Je relance ou tu préfères regarder ?",
      },
    ],
  },
  {
    id: 'c_hebdo',
    acc: 'pro',
    subject: 'Point hebdo lundi 10 h ?',
    messages: [
      { from: 'lea', ago: 27, text: "Ça te va si on décale le point hebdo à lundi 10 h ? J'ai un rendez-vous à 9 h." },
      { dir: 'out', to: ['lea'], ago: 26.5, text: 'Oui, 10 h me va très bien.' },
    ],
  },
  {
    id: 'c_vauban',
    acc: 'pro',
    subject: 'Devis cartes de visite et dépliants',
    messages: [
      {
        from: 'vauban',
        ago: 125,
        text: "Bonjour,\n\nSuite à votre demande, veuillez trouver notre devis pour 250 cartes de visite et 500 dépliants trois volets. Validité : 30 jours.\n\nImprimerie Vauban",
        att: [pdf('devis-D-8841.pdf', 96)],
      },
      { dir: 'out', to: ['vauban'], ago: 118, text: 'Bonjour,\n\nMerci. Le délai de livraison est-il compatible avec une réception avant le 20 janvier ?' },
    ],
  },
  {
    id: 'c_candidature',
    acc: 'pro',
    subject: 'Candidature spontanée – développeuse front',
    archived: true,
    messages: [
      {
        from: 'manon',
        ago: 215,
        text: "Bonjour,\n\nDéveloppeuse front depuis quatre ans, je cherche une mission à temps partiel à partir de mars. Mon CV est joint.\n\nManon Perrin",
        att: [pdf('CV-Manon-Perrin.pdf', 142)],
      },
    ],
  },
  // ───────────── Échange entre deux comptes de l'utilisateur ─────────────
  {
    id: 'c_scan',
    acc: 'perso',
    subject: 'Scan du contrat signé',
    messages: [
      {
        dir: 'out',
        acc: 'perso',
        toAccount: 'pro',
        ago: 51,
        text: "Pour mes dossiers : le scan du contrat de maintenance signé, envoyé depuis mon adresse personnelle.",
        att: [pdf('contrat-maintenance-signe.pdf', 890)],
      },
    ],
  },
  // ───────────── Perso : famille ─────────────
  {
    id: 'c_noel',
    acc: 'perso',
    subject: 'Repas de Noël : qui apporte quoi ?',
    views: [5, 2],
    messages: [
      {
        from: 'maman',
        cc: ['julien'],
        ago: 70,
        text: "Mes chéris,\n\nOn sera neuf à table. Je m'occupe du chapon et des marrons. Qui se charge de l'entrée et du dessert ?\n\nBises,\nMaman",
      },
      { from: 'julien', cc: ['maman'], ago: 68, text: "Je prends le dessert : une bûche au praliné, comme l'an dernier." },
      { dir: 'out', to: ['maman', 'julien'], ago: 66, text: "Je m'occupe de l'entrée (saumon et blinis) et du fromage." },
      { from: 'maman', cc: ['julien'], ago: 45, text: "Parfait. Et pour le vin, votre père a déjà tout prévu, n'apportez rien." },
      { from: 'julien', cc: ['maman'], ago: 30, text: "On arrive vers 18 h avec les enfants. On peut dormir sur place ?" },
      { from: 'maman', cc: ['julien'], ago: 28, text: 'Bien sûr, la chambre du fond est prête.' },
      {
        from: 'maman',
        cc: ['julien'],
        ago: 1.6,
        unread: true,
        text: "Changement de programme : tante Odile vient finalement avec son nouveau compagnon. On sera onze ! Camille, tu peux prévoir un peu plus de saumon ?",
      },
      { from: 'julien', cc: ['maman'], ago: 0.8, unread: true, text: "Onze… Je fais deux bûches alors. Qui a un grand plat à prêter ?" },
    ],
  },
  {
    id: 'c_photos',
    acc: 'perso',
    subject: 'Photos des vacances à la montagne',
    messages: [
      {
        from: 'julien',
        ago: 78,
        text: "Salut,\n\nQuelques photos de la semaine à la montagne. Les enfants réclament déjà d'y retourner.\n\nJulien",
        att: [img('lac.jpg', 1840), img('refuge.jpg', 2210), img('sommet.jpg', 1975)],
      },
      { dir: 'out', to: ['julien'], ago: 74, text: 'Magnifiques ! Celle du lac mérite un tirage.' },
    ],
  },
  {
    id: 'c_cadeau',
    acc: 'perso',
    subject: 'Anniversaire de papa : idée cadeau',
    messages: [
      { from: 'julien', ago: 160, text: "Pour les 70 ans de papa, on fait un cadeau commun ? Je pensais à un week-end en train quelque part." },
      { dir: 'out', to: ['julien'], ago: 158, text: 'Très bonne idée. Bordeaux ou Lyon ? Il parle des deux depuis des années.' },
      { from: 'julien', ago: 150, text: 'Lyon, pour la gastronomie. Je regarde les billets.' },
      { dir: 'out', to: ['julien'], ago: 149, text: "Parfait, je m'occupe de l'hôtel." },
    ],
  },
  // ───────────── Perso : copropriété ─────────────
  {
    id: 'c_appel_fonds',
    acc: 'perso',
    subject: 'Appel de fonds – 1er trimestre 2027',
    messages: [
      {
        from: 'syndic',
        ago: 20,
        unread: true,
        text: "Madame, Monsieur,\n\nVous trouverez ci-joint l'appel de fonds du 1er trimestre 2027. Montant à régler avant le 15 janvier : 612,30 €.\n\nSyndic Lagrange",
        att: [pdf('appel-de-fonds-T1-2027.pdf', 74)],
      },
    ],
  },
  {
    id: 'c_ravalement',
    acc: 'perso',
    subject: "Ravalement de façade : choix de l'entreprise",
    views: [3, 10],
    messages: [
      {
        from: 'syndic',
        cc: ['helene'],
        ago: 140,
        text: "Mesdames, Messieurs les membres du conseil syndical,\n\nNous avons reçu trois devis pour le ravalement. Vous les trouverez en pièces jointes, avec notre tableau comparatif.\n\nSyndic Lagrange",
        att: [pdf('comparatif-ravalement.pdf', 233), pdf('devis-A.pdf', 310), pdf('devis-B.pdf', 287), pdf('devis-C.pdf', 301)],
      },
      {
        from: 'helene',
        to: ['syndic'],
        ago: 120,
        text: "Bonjour,\n\nLe devis B me paraît le plus sérieux, mais il ne mentionne pas l'échafaudage côté cour. Camille, vous avez le même sentiment ?\n\nHélène Roux",
      },
      {
        dir: 'out',
        to: ['helene', 'syndic'],
        ago: 116,
        text: "Bonjour,\n\nMême lecture. Il faudrait aussi demander à l'entreprise B de préciser la garantie sur les joints.\n\nCamille Martin",
      },
      { from: 'syndic', cc: ['helene'], ago: 92, text: "Bien noté. Nous relançons l'entreprise B sur ces deux points." },
      {
        from: 'syndic',
        cc: ['helene'],
        ago: 30,
        flagged: true,
        text: "L'entreprise B confirme : échafaudage côté cour inclus, garantie décennale sur les joints. Le devis mis à jour est joint.",
        att: [pdf('devis-B-v2.pdf', 295)],
      },
      { from: 'helene', to: ['syndic'], ago: 22, text: "Parfait. Je propose qu'on retienne B et qu'on l'inscrive à l'ordre du jour de l'assemblée." },
      {
        from: 'syndic',
        cc: ['helene'],
        ago: 4.2,
        unread: true,
        text: "Pour inscrire ce point à l'ordre du jour, il nous faut l'accord écrit de chaque membre du conseil avant vendredi. Pouvez-vous répondre à ce message ?",
      },
    ],
  },
  {
    id: 'c_fuite',
    acc: 'perso',
    subject: "Fuite dans la cage d'escalier B",
    messages: [
      { from: 'helene', to: ['syndic'], ago: 60, text: "Bonjour,\n\nIl y a de nouveau une fuite au deuxième étage de l'escalier B, au niveau de la colonne. J'ai mis un seau en attendant.\n\nHélène Roux" },
      { from: 'syndic', cc: ['helene'], ago: 57, text: 'Bonjour,\n\nNous envoyons le plombier demain entre 8 h et 10 h. Quelqu’un pourra-t-il lui ouvrir ?' },
      { dir: 'out', to: ['syndic', 'helene'], ago: 56, text: 'Je serai là, je lui ouvrirai.' },
      { from: 'syndic', cc: ['helene'], ago: 34, text: "Le plombier a remplacé un joint sur la colonne. Merci de nous signaler toute nouvelle trace d'humidité." },
    ],
  },
  {
    id: 'c_ag',
    acc: 'perso',
    subject: "Convocation à l'assemblée générale du 14 janvier",
    messages: [
      {
        from: 'syndic',
        ago: 190,
        text: "Madame, Monsieur,\n\nVous êtes convoqué(e) à l'assemblée générale ordinaire qui se tiendra le 14 janvier à 18 h 30. L'ordre du jour et le pouvoir sont joints.\n\nSyndic Lagrange",
        att: [pdf('convocation-AG.pdf', 520), pdf('pouvoir.pdf', 41)],
      },
    ],
  },
  // ───────────── Perso : factures (sujets variants) ─────────────
  {
    id: 'c_elec_dec',
    acc: 'perso',
    subject: "Votre facture d'électricité de décembre",
    messages: [
      {
        from: 'energie',
        ago: 25,
        unread: true,
        html: 'invoice',
        text: "Bonjour,\n\nVotre facture de décembre s'élève à 94,17 € TTC. Elle sera prélevée le 8 janvier. Votre consommation est en baisse de 6 % par rapport à décembre dernier.\n\nÉnergie Soleil",
        att: [pdf('facture-2026-12.pdf', 120)],
      },
    ],
  },
  {
    id: 'c_fibre',
    acc: 'perso',
    subject: 'Votre facture Fibre Azur n° FA-2026-12-0871',
    messages: [
      {
        from: 'fibre',
        ago: 77,
        html: 'invoice',
        text: 'Bonjour,\n\nVotre facture mensuelle de 32,99 € TTC est disponible dans votre espace abonné.\n\nFibre Azur',
        att: [pdf('FA-2026-12-0871.pdf', 67)],
      },
    ],
  },
  {
    id: 'c_elec_nov',
    acc: 'perso',
    subject: "Votre facture d'électricité de novembre",
    archived: true,
    messages: [
      {
        from: 'energie',
        ago: 745,
        html: 'invoice',
        text: "Bonjour,\n\nVotre facture de novembre s'élève à 81,02 € TTC. Elle sera prélevée le 8 décembre.\n\nÉnergie Soleil",
        att: [pdf('facture-2026-11.pdf', 118)],
      },
    ],
  },
  // ───────────── Perso : banque et impôts ─────────────
  {
    // Conversation unique alimentée par une règle (variantes du sujet).
    id: 'c_releves',
    acc: 'perso',
    subject: "Votre relevé de compte d'octobre est disponible",
    title: 'Relevés de compte',
    messages: [
      { from: 'banque', ago: 1480, text: "Bonjour,\n\nVotre relevé de compte d'octobre est disponible dans votre espace en ligne.\n\nBanque Atlas", subject: "Votre relevé de compte d'octobre est disponible" },
      { from: 'banque', ago: 760, text: 'Bonjour,\n\nVotre relevé de compte de novembre est disponible dans votre espace en ligne.\n\nBanque Atlas', subject: 'Votre relevé de compte de novembre est disponible' },
      { from: 'banque', ago: 40, unread: true, text: 'Bonjour,\n\nVotre relevé de compte de décembre est disponible dans votre espace en ligne.\n\nBanque Atlas', subject: 'Votre relevé de compte de décembre est disponible' },
    ],
  },
  {
    id: 'c_virement',
    acc: 'perso',
    subject: 'Virement reçu : 2 400,00 €',
    messages: [
      { from: 'banque', ago: 9.5, text: "Bonjour,\n\nUn virement de 2 400,00 € émis par ATELIER MARTIN a été crédité sur votre compte courant.\n\nBanque Atlas" },
    ],
  },
  {
    id: 'c_avis_impot',
    acc: 'perso',
    subject: "Votre avis d'impôt est disponible",
    messages: [
      { from: 'impots', ago: 290, text: "Bonjour,\n\nUn nouveau document est disponible dans votre espace particulier : avis d'impôt sur les revenus.\n\nCe message est envoyé automatiquement, merci de ne pas y répondre." },
    ],
  },
  {
    id: 'c_taux',
    acc: 'perso',
    subject: 'Prélèvement à la source : votre nouveau taux',
    archived: true,
    messages: [
      { from: 'impots', ago: 610, text: "Bonjour,\n\nVotre taux de prélèvement à la source est actualisé à compter du 1er janvier. Vous pouvez le consulter dans votre espace particulier." },
    ],
  },
  // ───────────── Perso : lettres d'information et divers ─────────────
  {
    id: 'c_rando',
    acc: 'perso',
    subject: 'Nos idées de week-ends en train pour janvier',
    messages: [
      {
        from: 'rando',
        ago: 14,
        unread: true,
        html: 'newsletter',
        text: "Trois échappées accessibles sans voiture : les crêtes du Jura en raquettes, la côte bretonne hors saison et un tour des volcans d'Auvergne.\n\nBelles balades !",
      },
    ],
  },
  {
    id: 'c_marche',
    acc: 'perso',
    subject: 'Le panier de la semaine',
    priority: 0,
    muted: true,
    messages: [
      { from: 'marche', ago: 195, html: 'newsletter', text: 'Cette semaine dans le panier : courges, poireaux, pommes et un pain au levain.' },
      { from: 'marche', ago: 27, unread: true, html: 'newsletter', subject: 'Le panier de la semaine', text: 'Cette semaine dans le panier : endives, clémentines, noix et un fromage de chèvre fermier.' },
    ],
  },
  {
    id: 'c_colis',
    acc: 'perso',
    subject: 'Votre colis est en cours de livraison',
    messages: [
      { from: 'colis', ago: 3.4, unread: true, text: "Bonjour,\n\nVotre colis n° CV-8841-2207 sera livré aujourd'hui entre 14 h et 18 h. En cas d'absence, il sera déposé au point relais le plus proche." },
    ],
  },
  {
    id: 'c_garage',
    acc: 'perso',
    subject: 'Rendez-vous contrôle technique confirmé',
    messages: [
      { from: 'garage', ago: 52, text: 'Bonjour,\n\nNous confirmons votre rendez-vous du mardi 5 janvier à 8 h 30 pour le contrôle technique. Merci de vous munir de la carte grise.\n\nGarage du Canal' },
    ],
  },
  {
    id: 'c_guitare',
    acc: 'perso',
    subject: "Inscription au stage de guitare – vacances d'hiver",
    messages: [
      { from: 'musique', ago: 130, text: "Bonjour,\n\nLes inscriptions au stage de guitare des vacances d'hiver sont ouvertes. Le bulletin est joint ; il reste six places.\n\nLe secrétariat", att: [pdf('bulletin-stage.pdf', 58)] },
      { dir: 'out', to: ['musique'], ago: 121, text: 'Bonjour,\n\nVoici le bulletin complété. Le règlement peut-il se faire par virement ?' },
    ],
  },
  {
    id: 'c_gite',
    acc: 'perso',
    subject: 'Location du gîte pour février',
    colorMode: 'manual',
    color: '#9333ea',
    messages: [
      { dir: 'out', to: ['gite'], ago: 110, text: 'Bonjour,\n\nLe gîte est-il libre du 13 au 20 février pour six personnes ?' },
      { from: 'gite', ago: 104, text: 'Bonjour,\n\nOui, il est disponible cette semaine-là : 780 € la semaine, ménage inclus. Souhaitez-vous que je vous le réserve ?' },
      { dir: 'out', to: ['gite'], ago: 100, text: 'Oui, je vous le confirme. Comment régler les arrhes ?' },
      { from: 'gite', ago: 79, text: "Parfait. Les arrhes sont de 30 %, par virement ; le RIB est joint. La réservation sera ferme à réception.", att: [pdf('RIB-trois-sources.pdf', 33)] },
      { from: 'gite', ago: 31, text: "Bonjour,\n\nNous avons bien reçu vos arrhes. Vous trouverez le contrat de location en pièce jointe. À bientôt !", att: [pdf('contrat-location.pdf', 140)] },
    ],
  },
  {
    id: 'c_promo',
    acc: 'perso',
    subject: 'Dernières heures : tout à -70 %',
    messages: [
      { from: 'promo', ago: 12, folder: 'trash', text: 'Profitez de nos offres exceptionnelles avant minuit. Livraison offerte dès 30 € d’achat.' },
    ],
  },
  // ───────────── Asso ─────────────
  {
    id: 'c_sortie',
    acc: 'asso',
    subject: 'Sortie vélo du dimanche 10 janvier',
    views: [2, 12],
    messages: [
      { from: 'marc', cc: ['ines'], ago: 55, text: "Bonjour à tous,\n\nJe propose la boucle des étangs pour la sortie du 10 : 42 km, peu de dénivelé, départ 9 h devant le local.\n\nMarc" },
      { from: 'ines', cc: ['marc'], ago: 53, text: "Partante. On prévoit un arrêt café à mi-parcours ?" },
      { dir: 'out', to: ['marc', 'ines'], ago: 50, text: "Oui pour la boucle des étangs. Je m'occupe de prévenir les nouveaux adhérents." },
      { from: 'marc', cc: ['ines'], ago: 29, text: 'Douze inscrits pour le moment. Je réserve une table au café du port pour 11 h.' },
      { from: 'ines', cc: ['marc'], ago: 9, text: "J'apporte le kit de réparation et deux chambres à air de secours." },
      { from: 'marc', cc: ['ines'], ago: 1.5, unread: true, text: "Météo incertaine pour dimanche. Si la pluie se confirme samedi soir, on reporte au 17. Je vous tiens au courant." },
    ],
  },
  {
    id: 'c_subvention',
    acc: 'asso',
    subject: 'Demande de subvention 2027 – dossier à compléter',
    priority: 3,
    colorMode: 'auto',
    messages: [
      { from: 'mairie', ago: 150, text: "Bonjour,\n\nLa campagne de subventions 2027 est ouverte. Le dossier est à déposer avant le 31 janvier.\n\nService de la vie associative", att: [pdf('dossier-subvention-2027.pdf', 380)] },
      { dir: 'out', to: ['mairie'], ago: 100, text: "Bonjour,\n\nVeuillez trouver notre dossier pour l'année 2027.\n\nCamille Martin, trésorerie de Vélo Quartier", att: [pdf('dossier-velo-quartier.pdf', 610)] },
      { from: 'mairie', ago: 28, unread: true, text: "Bonjour,\n\nVotre dossier est incomplet : il manque le compte de résultat 2026 et l'attestation d'assurance. Merci de nous les transmettre avant le 31 janvier." },
    ],
  },
  {
    id: 'c_bureau',
    acc: 'asso',
    subject: 'Compte rendu du bureau de décembre',
    messages: [
      { from: 'ines', cc: ['marc'], ago: 148, text: 'Bonjour,\n\nLe compte rendu de la réunion de bureau est joint. Merci de me signaler toute correction avant dimanche.\n\nInès', att: [pdf('CR-bureau-decembre.pdf', 92)] },
      { dir: 'out', to: ['ines'], cc: ['marc'], ago: 140, text: 'Merci Inès. Une correction : le solde du compte est de 1 842 €, pas 1 482 €.' },
    ],
  },
  {
    id: 'c_atelier',
    acc: 'asso',
    subject: 'Atelier réparation : besoin de bénévoles',
    messages: [
      { from: 'marc', ago: 220, text: "Bonjour,\n\nL'atelier réparation du samedi manque de bras. Qui peut tenir une permanence en janvier ?\n\nMarc" },
      { dir: 'out', to: ['marc'], ago: 214, text: 'Je peux prendre le samedi 16.' },
      { from: 'marc', ago: 210, text: 'Super, merci. Je mets à jour le tableau.' },
    ],
  },
];

export interface SeedDraft {
  id: string;
  acc: AccountKey;
  to: PersonKey[];
  cc?: PersonKey[];
  subject: string;
  text: string;
  /** Heures avant maintenant. */
  ago: number;
  origin: 'local' | 'remote';
  /** Conversation à laquelle le brouillon répond. */
  replyTo?: string;
  error?: string;
  att?: SeedAttachment[];
}

export const SEED_DRAFTS: SeedDraft[] = [
  {
    id: 'd_leroy',
    acc: 'pro',
    to: ['antoine'],
    subject: 'Re: Devis refonte du site – Cabinet Leroy',
    text: "Bonjour Maître Leroy,\n\nVoici le devis séparé pour la prise de rendez-vous en ligne, avec la synchronisation de vos agendas. Il comprend",
    ago: 2.5,
    origin: 'local',
    replyTo: 'c_devis_leroy',
    att: [pdf('devis-lot-2.pdf', 205)],
  },
  {
    id: 'd_cadeau',
    acc: 'perso',
    to: ['julien'],
    subject: 'Hôtel à Lyon pour papa',
    text: "Salut Julien,\n\nJ'ai trouvé deux hôtels près de la gare, entre 110 et 140 € la nuit. Lequel te",
    ago: 19,
    origin: 'local',
  },
  {
    id: 'd_mairie',
    acc: 'asso',
    to: ['mairie'],
    subject: 'Re: Demande de subvention 2027 – dossier à compléter',
    text: "Bonjour,\n\nVeuillez trouver ci-joint le compte de résultat 2026. L'attestation d'assurance suivra dès réception.",
    ago: 6,
    origin: 'remote',
    replyTo: 'c_subvention',
  },
  {
    id: 'd_jll',
    acc: 'pro',
    to: [],
    subject: 'Plan de mon intervention',
    text: "1. Pourquoi les boîtes de réception débordent\n2. Conversations, libellés, règles\n3. La chaleur : laisser l'usage décider\n4. Démonstration",
    ago: 44,
    origin: 'remote',
  },
  {
    id: 'd_syndic',
    acc: 'perso',
    to: ['syndic'],
    cc: ['helene'],
    subject: "Re: Ravalement de façade : choix de l'entreprise",
    text: "Bonjour,\n\nJe donne mon accord pour retenir l'entreprise B et inscrire ce point à l'ordre du jour.\n\nCamille Martin",
    ago: 0.4,
    origin: 'local',
    replyTo: 'c_ravalement',
    error: "Le serveur d'envoi n'a pas répondu. Le message est resté dans les brouillons.",
  },
];

/** Courrier qui « arrive » pendant la démonstration, dans l'ordre. */
export interface SeedIncoming {
  acc: AccountKey;
  from: PersonKey;
  cc?: PersonKey[];
  /** Répond au dernier message de cette conversation ; sinon nouvelle conversation. */
  replyTo?: string;
  subject: string;
  text: string;
  att?: SeedAttachment[];
}

export const SEED_INCOMING: SeedIncoming[] = [
  {
    acc: 'pro',
    from: 'sophie',
    cc: ['karim'],
    replyTo: 'c_prod',
    subject: 'Re: Mise en production vendredi : point bloquant',
    text: "Bonne nouvelle : avec les deux avoirs de Karim, la direction financière accepte de signer dès réception du test. Tu penses pouvoir l'envoyer avant 17 h ?",
  },
  {
    acc: 'perso',
    from: 'fibre',
    subject: 'Votre facture Fibre Azur n° FA-2027-01-0114',
    text: 'Bonjour,\n\nVotre facture mensuelle de 32,99 € TTC est disponible dans votre espace abonné.\n\nFibre Azur',
    att: [pdf('FA-2027-01-0114.pdf', 67)],
  },
  {
    acc: 'perso',
    from: 'maman',
    cc: ['julien'],
    replyTo: 'c_noel',
    subject: 'Re: Repas de Noël : qui apporte quoi ?',
    text: "J'ai retrouvé le grand plat ovale de mamie, il fera l'affaire pour les deux bûches. À jeudi !",
  },
  {
    acc: 'asso',
    from: 'ines',
    cc: ['marc'],
    replyTo: 'c_sortie',
    subject: 'Re: Sortie vélo du dimanche 10 janvier',
    text: "D'accord pour le report au 17 en cas de pluie. Je préviens le café du port.",
  },
  {
    acc: 'perso',
    from: 'banque',
    subject: 'Votre relevé de compte de janvier est disponible',
    text: 'Bonjour,\n\nVotre relevé de compte de janvier est disponible dans votre espace en ligne.\n\nBanque Atlas',
  },
  {
    acc: 'pro',
    from: 'antoine',
    replyTo: 'c_devis_leroy',
    subject: 'Re: Devis refonte du site – Cabinet Leroy',
    text: "Bonjour,\n\nAvez-vous pu avancer sur le devis du lot 2 ? Nous aimerions en parler en réunion d'associés jeudi.\n\nAntoine Leroy",
  },
];
