# Avancement web

## Fait et exécuté (fin de phase 5)
- Phase 4 : liste, conversation, libellés, écriture, brouillons, affichage, chaleur.
- Phase 5 : accès (premier lancement, connexion, déconnexion, session expirée en surcouche), assistant d'ajout de compte, comptes et dossiers, règles et aperçu en direct, notifications, interopérabilité, liens et actions dans une conversation, PWA.
- « Écrire » est au centre de la barre basse : plus rien ne flotte sur les listes.

## Commandes
- `npm run typecheck`, `npm test`, `npm run build`, `npm run build:demo`
- `npm run journeys`, `npm run screenshots [-- motif]` : sur `dist-demo/`, à construire avant.
- `node scripts/server-proof.mjs <url>` : démo du serveur fraîchement lancée (`COURRIER_WEB_DIR` vers `web/dist`).
- `node scripts/first-run-proof.mjs <url> <adresse> <port IMAP> <port SMTP>` : instance vide, reliée aux serveurs IMAP/SMTP locaux de la démo.
- `node scripts/push-proof.mjs <url>` : service worker, notification et appui.
- `sh scripts/icons/build.sh` : régénère `public/icons/`.

## Reste
- Réordonner les règles : pas de route côté serveur (voir docs/CONTRACT-NOTES.md).
- Abonnement push réel de bout en bout (service push du navigateur, HTTPS) : jamais essayé.
- Vrai téléphone, Firefox, Safari : jamais essayés.
