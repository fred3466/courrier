# Avancement du serveur (phase 2)

État au 24 décembre, 23 h 25 : périmètre de la phase 2 écrit et testé contre des serveurs locaux.

- Fait et testé : socle, accès, comptes, détection, synchro, listes unifiées, fils, lecture, actions, brouillons, envoi, contacts, réglages, vue d'ensemble, SSE, démo, build.
- Jamais essayé contre un vrai fournisseur.
- Reste (phases 3 et 6) : règles, libellés, fusion/scission, consultations, plein texte, notifications, jetons, webhooks, liens, OpenAPI. Points d'accroche : README.md.

## Limites connues
- Recherche par sous-chaîne, sensible aux accents, en attendant l'index plein texte.
- Copie dans « Envoyés » : trois essais (0, 5 s, 60 s), puis elle ne reste que dans Courrier ; un redémarrage pendant ces essais les abandonne.
- Un compte sans CONDSTORE relit les drapeaux de toute la fenêtre à chaque passe.
- Gmail : l'historique archivé avant l'ajout du compte n'apparaît que si l'on active la synchro de « Tous les messages ».
- Dossiers personnels non synchronisés par défaut : un message qu'un filtre y range n'apparaît pas.
- Paramètres Mailo : deux jeux de noms d'hôtes proposés, non vérifiés en réel.
