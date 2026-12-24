# Avancement web

## Fait et exécuté (fin de phase 4)
- `npm run typecheck`, `npm test`, `npm run build`, `npm run build:demo` : propres.
- Styles : `base` (jetons, briques), `layout`, `list`, `conversation`, `forms`. Mobile 360 px, deux volets dès 900 px, clair et sombre.
- `npm run screenshots` : captures dans `screenshots/`, avec contrôle de débordement, de console et de réseau. Un filtre par nom est possible.
- `npm run journeys` : parcours cliqués (lecture, priorité, couleur, libellé, réponse, scission, tri, balayages, fusion, réglages, recherche, brouillons, texte à 130 %) et affichage en cadre sandbox.
- Les deux scripts demandent un `build:demo` récent.

## Reste (phase 5)
- Comptes, Règles et éditeur de règles, Priorités et notifications, Interopérabilité : écrans provisoires (`SettingsSoon`, `RuleEditorSoon`).
- Écran de connexion (`AuthGate`) sommaire.
- PWA : ni manifeste ni service worker.
- Jamais essayé contre le vrai serveur : `api/http.ts` n'a pas de test.
