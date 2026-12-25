# Revue indépendante avant branchement de vrais comptes

Méthode : lecture du code, puis un test par défaut corrigé, vérifié **en échec** sur le code d'origine et réussi après correction.
Gravité : **critique** (perte ou exposition de vrai courrier, double envoi), **haute**, **moyenne**, **basse**.

## 1. Intégrité du courrier réel

| # | Gravité | Défaut | État | Test (`server/test/`) |
|---|---|---|---|---|
| 1 | critique | Serveur sans extension MOVE : si la copie est refusée (quota, dossier absent), ImapFlow efface quand même l'original. Message perdu. | corrigé (`mail/safe-imap.ts`) | `integrity` : copie refusée |
| 2 | critique | Serveur sans UIDPLUS : EXPUNGE efface aussi les messages marqués supprimés par un autre logiciel. | corrigé : on n'efface que si seuls nos messages sont marqués | `integrity` : sans UIDPLUS |
| 3 | critique | Dossier recréé ou restauré (UIDVALIDITY) entre deux synchros : une action vise l'UID d'un **autre** message. | corrigé : UIDVALIDITY vérifié avant toute commande, sinon 409 et relecture | `integrity` : boîte recréée |
| 4 | haute | Modifier ou jeter un brouillon écrit dans un autre logiciel l'effaçait définitivement du serveur. | corrigé : il part à la corbeille ; seules nos propres versions (en-tête relu sur le serveur) sont effacées | `integrity` : brouillons (3 serveurs) |
| 5 | haute | Gmail : effacer une version de brouillon peut la laisser dans « Tous les messages ». | corrigé : passage par la corbeille Gmail, puis effacement ciblé. Comportement de Gmail non vérifié sur un vrai compte | `integrity` : Gmail |
| 6 | haute | Automates au Message-ID constant : courriers cachés, et une corbeille en emportait plusieurs. | corrigé | `integrity` : Message-ID répété |
| 7 | haute | Recherche par Message-ID (sous-chaîne en IMAP) : `1@x` pouvait désigner `21@x`. | corrigé : correspondance exacte | `integrity` : sous-chaîne |
| 8 | haute | Courrier que le serveur décrit mal : jamais affiché, sans avertissement ; une erreur d'enregistrement bloquait la synchro sans fin. | corrigé : lecture de secours, et message isolé | `integrity` : courrier mal formé |
| 9 | moyenne | Message déjà déplacé ailleurs : ligne fantôme dans le dossier d'arrivée. | corrigé | `integrity` : déplacé ailleurs |
| 10 | moyenne | UIDVALIDITY changé : libellés et regroupements manuels du dossier perdus. | corrigé : messages retrouvés par Message-ID | `integrity` : libellés conservés |
| 11 | moyenne | Compte tout neuf : un second dossier « Envoyés » ou « Brouillons » pouvait être créé. | corrigé : la liste des dossiers est relue d'abord | `integrity` : second « Envoyés » |
| 12 | moyenne | Gmail : un libellé nommé « Archives » détournait l'archivage. | corrigé (`roles.ts`) | `integrity` : libellé « Archives » |
| 13 | moyenne | Copie dans « Envoyés » dupliquée si la connexion tombe après l'enregistrement. | corrigé | `integrity` : copie coupée |
| 14 | moyenne | Gmail : extraits téléchargés sans plafond (suspension possible du compte au-delà de 2,5 Go par jour). | corrigé : 500 Mo par compte et par jour | `sync` (réglage `excerptBytesPerDay`) |

Vérifié sans défaut : la première synchro et la lecture n'envoient aucune commande de modification (dossiers ouverts par EXAMINE, corps lus par BODY.PEEK), test `integrity` : première synchro.

## 2. Envoi

| # | Gravité | Défaut | État | Test (`server/test/`) |
|---|---|---|---|---|
| 15 | critique | SMTP : abandon après 60 s de silence. Un serveur qui analyse les pièces jointes répond parfois plus tard : échec affiché, message parti, renvoi en double. | corrigé : 10 min (RFC 5321) | — (délai) |
| 16 | haute | Coupure juste après la transmission : « échec » annoncé alors que le message est peut-être parti. | corrigé : le doute est dit clairement | `sending` : coupure |
| 17 | haute | Destinataire refusé parmi plusieurs : aucun signalement. | corrigé : le brouillon reste, adressé aux seuls refusés | `sending` : refus partiel |
| 18 | haute | Interface : on pouvait envoyer pendant l'ajout d'une pièce jointe, qui manquait alors. | corrigé (bouton bloqué) | parcours Chrome |
| 19 | moyenne | Interface : pièce jointe retirée de l'écran même si le serveur a refusé son retrait. | corrigé | — |

Vérifié sans défaut : double appui (un seul envoi), Cci absents du message reçu, reprise après arrêt (jamais de renvoi automatique).

## 3. Sécurité

| # | Gravité | Défaut | État | Test (`server/test/`) |
|---|---|---|---|---|
| 20 | haute | Un seul courrier hostile figeait tout le serveur : expressions régulières quadratiques ou pires sur le HTML et le CSS (100 Ko suffisaient pour plusieurs minutes). | corrigé : lecture en un passage | `security` : courrier fait pour bloquer |
| 21 | haute | Limite des tentatives contournée par des essais simultanés. | corrigé : essai compté avant vérification | `security` : essais simultanés |
| 22 | haute | `nodemailer` 6 et `@fastify/static` 8 : alertes de gravité haute, dont un cache DNS partagé entre deux comptes SMTP. | mis à jour (11 et 11) ; `npm audit --omit=dev --omit=optional` : 0 | suite entière |
| 23 | moyenne | Deux définitions simultanées du premier mot de passe : la dernière l'emportait. | corrigé | `security` : premiers mots de passe |
| 24 | moyenne | Base de données lisible par les autres comptes de la machine. | corrigé : `umask 077` | vérifié à l'installation |
| 25 | basse | Journal : une ligne par requête, avec les mots cherchés dans le courrier. | corrigé (sauf niveau `debug`) | — |

Vérifié sans défaut : toutes les routes exigent une identité, chemins déguisés compris ; anti-CSRF ; adresse du visiteur derrière un tunnel non falsifiable ; CSP, `nosniff`, `frame-ancestors`, `Referrer-Policy` ; pas de sortie du dossier de l'interface ; 29 attaques HTML et CSS neutralisées ; iframe sans scripts ; pièces jointes HTML et SVG toujours téléchargées ; secrets chiffrés et absents des réponses.

Alertes restantes, sans effet en production : `hoodiecrow-imap` (serveur de la démonstration, facultatif) et outils de développement.

Choix assumés : les adresses de webhooks et d'actions peuvent viser le réseau local (c'est leur usage), sans redirection suivie. Accepter un certificat non reconnu supprime la vérification de l'identité du serveur : à réserver au réseau local.

## 4. Fidélité à la demande

| # | Gravité | Défaut | État | Test |
|---|---|---|---|---|
| 26 | haute | Deux MX de même priorité (cas du domaine personnel) : chaque courrier arrive sur l'un **ou** l'autre, mais Courrier refusait deux comptes de même adresse. Une partie du courrier serait restée invisible. | corrigé : une adresse par serveur, l'assistant propose l'autre au second passage, l'avertissement l'explique | `servers` : une adresse, deux serveurs ; `discover` ; `web/test/setup` |
| 27 | basse | Ordre des règles impossible à changer. | ajouté : `POST /rules/reorder`, boutons de 44 px | `organizer`, `web/test/demo`, parcours Chrome |
| 28 | basse | Fusion : à dates égales (à la seconde), la conversation gardée dépendait du hasard ; un test échouait de temps en temps. | corrigé | `organizer` |

Présentation réglable des listes (ajoutée pendant la revue par un autre agent : `shared/src/display.ts`, `DisplayView.tsx`, `look-editor.ts`, `contrast.ts`) : relue, sans défaut trouvé. Le serveur valide chaque champ (couleurs `#rrggbb` seulement, 30 préréglages au plus) ; taille et dossier du dernier message sont lus pour la page affichée seulement (200 lignes en moins de 25 ms sur 50 000 messages).

Contrôlés par parcours : conversations et libellés par règles et à la main, variantes de sujet, priorités, couleurs, brouillons et envoyés unifiés, surcharge de notification par libellé, heures de silence.

## 5. Robustesse et installation

| # | Gravité | Défaut | État | Test |
|---|---|---|---|---|
| 29 | haute | `npm run setup` tentait de compiler `better-sqlite3` (npm ignore qu'il livre ses binaires quand il installe d'après le verrou) : échec sans Python ni Visual Studio, donc sur la machine cible. | corrigé : `server/.npmrc`, binaires embarqués pour Windows, Linux et macOS | installation neuve |
| 30 | haute | Installation de production sans les dépendances facultatives : le serveur ne démarrait pas. | corrigé : la démonstration est un fichier à part | `process` : paquet construit |
| 31 | moyenne | Windows : effacer un fichier retenu par un antivirus pouvait faire échouer une action déjà faite, dont la fin d'un envoi. | corrigé : ménage tolérant, renommage insistant | — (non essayé sous Windows) |
| 32 | moyenne | Écoute sur tout le réseau par défaut, alors que le premier visiteur définit le mot de passe. | corrigé : `127.0.0.1` par défaut | `process` : configuration |
| 33 | basse | `npm run demo` ne marchait pas sous Windows ; aucun journal possible pour une tâche planifiée. | corrigé : `--demo`, `COURRIER_LOG_FILE` | `process` |
| 34 | basse | Lancer la démonstration sur de vraies données y ajoutait des comptes fictifs. | corrigé : refus au démarrage | à la main |

Mesures, compte de 50 000 messages et 20 règles : enregistrement en 14 s (lot le plus long 72 ms), listes en moins de 70 ms, recherche en moins de 170 ms, aperçu d'une règle 350 ms, mémoire 226 Mo.

Arrêt brutal pendant la première synchro (1 200 messages), puis relance : tout est là, une seule fois, serveur de courrier intact (`process`). Copie des données après arrêt brutal, restaurée : base intègre, comptes et messages présents.

## Limites connues, non corrigées

- **Mise en forme d'un brouillon étranger** : l'éditeur est en texte simple. Modifier un brouillon écrit dans Gmail perd sa mise en forme ; l'original reste à la corbeille.
- **Message « dé-supprimé »** dans un autre logiciel après avoir été marqué supprimé : il ne réapparaît qu'à la relecture du dossier (changer la profondeur d'historique).
- **Courrier venant de soi** : jamais notifié, même arrivé dans un autre de ses comptes (ARCHITECTURE §4.1).
- **Dossier renommé sur le serveur** : relu comme un nouveau dossier, ses libellés Courrier sont perdus.
- **Retrait d'un compte de 50 000 messages** : le serveur ne répond plus pendant environ 4 s.
- **Blocage de la connexion** : 40 échecs en 10 minutes, toutes adresses confondues, bloquent toute nouvelle connexion pendant 10 minutes ; les sessions ouvertes continuent.

## Parcours exécutés dans Chrome (360 × 780), contre le vrai serveur construit

| Script | Résultat | Contenu |
|---|---|---|
| `web/scripts/server-proof.mjs` | 25 / 25 | connexion, courrier en direct, réponse, libellé, règle, priorité, couleur, fusion, recherche, jeton, session expirée, hors ligne |
| `web/scripts/actions-proof.mjs` (nouveau) | 15 / 15 | balayages, annulation, scission, envoi avec pièce jointe et double appui, notification par libellé, webhook signé, action externe, ordre des règles |
| `web/scripts/display-proof.mjs` | 33 / 33 | préréglages, aperçu à toucher, ordre, couleurs, conservation après rechargement |
| `web/scripts/journeys.mjs` | 32 / 32 | démonstration autonome `web/dist-demo`, sans serveur |
| `web/scripts/first-run-proof.mjs` | 11 / 11 | installation neuve : mot de passe, assistant, première synchro |
| `web/scripts/push-proof.mjs` | notification affichée, appui suivi | service worker, charge simulée |

## Jamais vérifié

- Tout ce qui est propre à **Windows** : tâche planifiée, droits, PowerShell, Tailscale.
- De vrais fournisseurs : Gmail, Mailo et le serveur personnel n'ont jamais été contactés. Le comportement de Gmail est simulé.
- Une vraie notification push jusqu'à un téléphone, et l'installation de l'application sur Android.
- L'image Docker avec sa vraie base `node:22-bookworm-slim`.
