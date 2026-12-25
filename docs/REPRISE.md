# Courrier — document de reprise

Résumé de la conversation de conception du 24 décembre 2026, pour qu'une nouvelle conversation (ou un nouveau développeur) puisse continuer sans rien redemander. État arrêté au 25 décembre 2026, 1 h 15.

## 1. Le besoin

Client e-mail personnel « très intégré, très synthétique, très efficace », premier logiciel d'une suite d'outils de productivité interopérables (gestion de projet, etc.).

- Plusieurs comptes réunis dans une boîte unifiée. Modèle de départ : AquaMail, pour la personnalisation de l'affichage des listes. Reproche fait à AquaMail : brouillons et envoyés pas vraiment unifiés entre les comptes.
- Conversations regroupées de deux façons : **arbitrairement** à la main, et **par règles** (expéditeurs, destinataires, sujet, variantes du sujet).
- Libellés à la Gmail, en plus intelligents : un libellé couvre plusieurs conversations et s'alimente seul à chaque courrier reçu.
- Priorité sur les conversations et les libellés.
- Code couleur reliant libellés et conversations, choisi par l'utilisateur ou automatique selon l'actualité.
- « Chaleur » : les contenus les plus actifs montent en haut de la pile, et la fréquence de consultation augmente leur importance.
- Vue « Envoyés » secondaire : les envois se lisent dans les conversations et les libellés.
- Notifications réglables en priorité et en urgence selon ces mêmes critères.
- Contrôle total de l'utilisateur sur la présentation et la priorisation, avec une configuration ergonomique.
- Ajout de compte très facile, surtout Gmail et fournisseurs courants.

Échéance : prototype abouti avant le 25 décembre 2026, 8 h 59.

## 2. Décisions validées

| Sujet | Décision |
|---|---|
| Forme | Application web installable (PWA) + serveur de synchro, pas d'Android natif |
| Technique | Node/TypeScript, Fastify, SQLite ; interface React + Vite |
| Hébergement | Serveur HP sous **Windows Server** (version à confirmer), sans Docker, tâche planifiée au démarrage. Machine partagée avec le fils de Fred |
| Accès extérieur | Tailscale, HTTPS par `tailscale serve`, aucun port ouvert |
| Gmail | Mot de passe d'application. OAuth « Se connecter avec Google » reporté à une version distribuée (validation Google longue, audit annuel) |
| Affichage | Entièrement paramétrable, façon AquaMail ; préréglages Courrier, Classique, Compact. Pas de triangle de coin |
| Hors périmètre du prototype | Connexion Google en un clic, mode hors ligne |
| Modèle | Opus 5.6 a remplacé Fable 5.2, trop gourmand pour le quota (validé par Fred) |
| Bilan tokens | En fin de phase seulement |
| Code | Dépôt privé https://github.com/fred3466/courrier, branche `main` |

## 3. Comptes à brancher pour l'essai

- Un compte Gmail personnel : mot de passe d'application, validation en deux étapes requise.
- Une adresse sur `bourguere.com` : deux MX de même priorité, `mx.mailo.com` et `pve.bourguere.com` (serveur personnel). **Question ouverte** : l'un transmet-il tout à l'autre ? Sinon, ajouter l'adresse deux fois, une par serveur (prévu par l'assistant).

Les mots de passe se saisissent uniquement dans l'application, jamais dans une conversation.

## 4. Avancement

Les sept phases sont terminées et sur `main` : serveur, organisation du courrier, interface, configuration, interopérabilité, affichage paramétrable, revue indépendante. Tests : shared 13, server 142, web 65. La revue (`docs/REVIEW.md`) a trouvé 33 défauts, dont 4 critiques, tous corrigés.

**Jamais essayé** : Windows, un vrai fournisseur (Gmail, Mailo, serveur personnel), un vrai S25, les notifications push réelles.

**Prochaine étape** : installation avec Fred et son fils, le 25 décembre vers 10 h, en suivant `docs/INSTALL.md` (environ 45 min), puis branchement prudent des comptes (§6 du guide). Garder AquaMail en parallèle.

Les branches `wip/*` sont d'anciennes sauvegardes, sans utilité.

## 5. Où lire la suite

- `docs/ARCHITECTURE.md` : principes, modèle, synchro, fils, sécurité, conventions.
- `docs/INSTALL.md` : installation, sauvegarde, mise à jour, dépannage.
- `docs/REVIEW.md` : défauts trouvés et limites connues.
- `docs/INTEROP.md` : relier d'autres logiciels.
- `docs/API.md` : routes REST, contrat entre serveur et interface.
- `docs/schema.sql` : schéma SQLite de référence.
- `shared/src/` : types et logique partagée. À réutiliser, jamais à réécrire.

## 6. Règles de travail

- Répondre en français, court et synthétique ; tableaux lisibles sur un Samsung S25 ; URL complètes et cliquables.
- Annoncer le modèle et l'effort recommandés pour chaque phase, et demander validation.
- Récapituler en fin de réponse les questions restées ouvertes.
- Développement testé contre des serveurs de courrier locaux, jamais contre un vrai fournisseur ni avec de vrais identifiants.
- Un dépôt GitHub privé par projet logiciel.
