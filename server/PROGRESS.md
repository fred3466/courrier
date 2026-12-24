# Avancement du serveur (phases 2, 3 et 6)

État au 24 décembre, 23 h 55 : phases 2, 3 et 6 écrites et testées contre des serveurs locaux.

- Phase 2 : socle, accès, comptes, détection, synchro, listes unifiées, fils, lecture, actions, brouillons, envoi, contacts, réglages, vue d'ensemble, SSE, démo, build.
- Phase 3 : libellés, règles, fusion, scission, déplacement, consultations, chaleur, recherche plein texte, notifications.
- Phase 6 : jetons, webhooks, liens, actions externes, OpenAPI, `docs/INTEROP.md`.
- Jamais essayé contre un vrai fournisseur de courrier, ni avec un vrai service push.

## Limites connues
- Webhooks : file en mémoire, perdue à l'arrêt. Une cible en panne occupe sa file environ 100 s par événement au pire.
- Actions de règle (lu, archivé) : un seul nouvel essai après 30 s, puis abandon (journalisé) ; perdues à l'arrêt.
- Condition sur le corps : évaluée sur l'extrait, puis sur le corps complet quand le message est ouvert. Un mot placé loin dans un long message n'est donc vu qu'à l'ouverture ; même limite pour la recherche.
- UIDVALIDITY changé, ou dossier désactivé puis réactivé : les messages sont recréés, et une conversation entièrement vidée perd libellés manuels, priorité et liens.
- Changer la priorité d'un libellé n'émet pas `conversation.priority_changed` pour chacune de ses conversations.
- Après une fusion, l'ancien identifiant de conversation répond 404.
- Ne pas exécuter `VACUUM` sur la base ; en cas de décalage, l'index de recherche est reconstruit au démarrage.
- Mesure (20 000 messages, 30 règles, 2 cœurs) : 1,5 ms par message à l'ingestion, 2,5 s pour appliquer une règle à tout, recherche jusqu'à 0,15 s.
- Copie dans « Envoyés » : trois essais (0, 5 s, 60 s), puis elle ne reste que dans Courrier ; un redémarrage pendant ces essais les abandonne.
- Un compte sans CONDSTORE relit les drapeaux de toute la fenêtre à chaque passe.
- Gmail : l'historique archivé avant l'ajout du compte n'apparaît que si l'on active la synchro de « Tous les messages ».
- Dossiers personnels non synchronisés par défaut : un message qu'un filtre y range n'apparaît pas.
- Paramètres Mailo : deux jeux de noms d'hôtes proposés, non vérifiés en réel.
