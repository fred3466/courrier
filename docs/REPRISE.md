# Courrier — document de reprise

Résumé de la conversation de conception du 24 décembre 2026, pour qu'une nouvelle conversation (ou un nouveau développeur) puisse continuer sans rien redemander. État arrêté à 17 h 56.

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
| Hébergement | Serveur HP du réseau familial ; accès extérieur par tunnel privé, pas de port ouvert (à régler à la livraison) |
| Gmail | Mot de passe d'application pour l'usage personnel. OAuth « Se connecter avec Google » reporté à une version distribuée (validation Google longue, audit annuel) |
| Hors périmètre du prototype | Connexion Google en un clic, mode hors ligne |
| Modèle | Fable 5.2 ; repli prévu sur Opus 5.6 pour les phases 4 à 6 si le quota s'épuise |
| Organisation | Phase 1 dans la conversation, puis 4 sous-agents : phase 2 (xhigh), phases 3 + 6 (high), phases 4 + 5 (high), phase 7 (xhigh) |
| Bilan tokens | En fin de phase seulement |
| Code | Dépôt privé https://github.com/fred3466/courrier, chaque phase poussée une fois terminée et testée |

## 3. Comptes à brancher pour l'essai

- Un compte Gmail personnel : mot de passe d'application, validation en deux étapes requise.
- Une adresse sur `bourguere.com` : les MX du domaine sont `mx.mailo.com` et `pve.bourguere.com` (serveur personnel). Connexion IMAP/SMTP par mot de passe ; l'assistant d'ajout doit proposer les deux serveurs.

Les mots de passe se saisissent uniquement dans l'application, jamais dans une conversation.

## 4. Avancement

| Phase | Contenu | État |
|---|---|---|
| 1 | Architecture, données, contrat d'API, logique partagée (13 tests au vert) | Terminée, sur `main` |
| 2 | Socle du serveur, synchro IMAP/SMTP, vues unifiées, brouillons, envoi | Commencée puis interrompue par la limite d'usage. Socle, authentification, base et détection des fournisseurs écrits, **ni testés ni relus** |
| 3 + 6 | Conversations, règles, libellés, chaleur, notifications, interopérabilité | À faire, après la phase 2 |
| 4 | Cœur de l'interface mobile, aperçu autonome avec données fictives | Commencée : données fictives et client de démonstration écrits, écrans à faire |
| 5 | Ajout de compte assisté, éditeur de règles, réglages de notifications | À faire, après la phase 4 |
| 7 | Intégration, tests de bout en bout, revue indépendante | À faire |
| — | Installation sur le serveur HP, essai sur les vrais comptes | À faire avec Fred |

Le code inachevé des phases 2 et 4 est sauvegardé sur la branche `wip/phases-2-4` : **ni testé ni relu**, à ne pas fusionner dans `main` en l'état. Pour reprendre ailleurs, partir de cette branche, puis `npm install` dans `server/` et `web/`.

## 5. Où lire la suite

- `docs/ARCHITECTURE.md` : principes, modèle, synchro, fils, sécurité, conventions.
- `docs/API.md` : routes REST, contrat entre serveur et interface.
- `docs/schema.sql` : schéma SQLite de référence.
- `shared/src/` : types et logique partagée. À réutiliser, jamais à réécrire.

## 6. Règles de travail

- Répondre en français, court et synthétique ; tableaux lisibles sur un Samsung S25 ; URL complètes et cliquables.
- Annoncer le modèle et l'effort recommandés pour chaque phase, et demander validation.
- Récapituler en fin de réponse les questions restées ouvertes.
- Développement testé contre des serveurs de courrier locaux, jamais contre un vrai fournisseur ni avec de vrais identifiants.
- Un dépôt GitHub privé par projet logiciel.
