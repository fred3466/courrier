# Notes sur le contrat (serveur)

## Phase 2

Aucun changement dans `shared/`. Précisions utiles à l'interface :

1. **Vue `drafts` de `/messages`** : `id` est celui du brouillon (à ouvrir par `/drafts/:id`), et `conversationId` vaut `''` s'il n'est lié à aucune conversation. Même convention que `DemoClient`.
2. **Synchro initiale** : pas de `message.new` ni de `conversation.updated` pour chaque message. L'interface recharge ses listes sur `account.status` (progression, puis `idle`) ou `overview`. Les aperçus arrivent ensuite par `conversation.updated`.
3. **Actions** : la base change et l'événement SSE part aussitôt ; la réponse HTTP attend le serveur de courrier (12 s au plus). Refus : 502 `upstream`, état d'origine rétabli et rediffusé. Refus après 12 s : message dans `Account.status.error`.
4. **Transfert** : `POST /drafts` avec `replyMode: 'forward'` recopie les pièces jointes de l'original ; elles sont dans la réponse. `prepare` ne les montre pas (`DraftInput` n'a pas ce champ).
5. **Brouillon distant** : il devient `origin: 'local'` à la première modification, avec le même identifiant.
6. **Images incluses** (`cid:`) : intégrées en `data:` jusqu'à 1 Mo, car l'iframe isolé n'envoie pas le cookie de session.
7. **Pièces jointes** : `?inline=1` (ajout facultatif) affiche images, PDF et texte au lieu de les télécharger.
8. **Serveur injoignable** : `GET /messages/:id` renvoie l'extrait connu, suivi de « [Contenu partiel : …] ». Il n'y a pas de champ dédié ; un `partial?: boolean` dans `MessageDetail` serait plus propre.
9. **Couleur** : `PATCH /conversations/:id` avec `color` seul passe en `manual` ; `color: null` revient à `inherit`.
10. **Mode démo du serveur** : contrairement à ARCHITECTURE §12, il fait tourner la vraie synchro contre des serveurs IMAP/SMTP locaux, et livre deux courriers en direct (45 s et 150 s).
11. **OAuth2** : refusé à la création (400). Outlook/Hotmail est détecté avec `authKind: 'oauth2'` et un avertissement.
12. **`remoteImages: 'always'`** dans les réglages : appliqué par le serveur, même sans `remoteImages=1`.

# Notes sur le contrat (interface, phase 5)

1. **Ordre des règles** : `Rule.position` existe, mais ni `RuleInput` ni l'API ne permettent de le changer. L'interface affiche l'ordre sans pouvoir le modifier. Une route `POST /rules/reorder` `{ ids }`, comme pour les libellés, suffirait.
2. **Liens profonds** : `/c/<conversation>` et `/l/<libellé>` sont gérés par l'interface. Le champ `url` d'une notification push doit suivre cette forme (`/c/<conversationId>`) ; toute autre origine est ignorée.
3. **Route absente** : un 404 dont le message commence par « Page » est présenté comme « pas encore disponible sur ce serveur ».

## Phases 3 et 6

Un ajout facultatif dans `shared/` : **`Rule.error?: string`**, raison pour laquelle le serveur a désactivé la règle (expression régulière trop lente). À afficher près de l'interrupteur ; réactiver la règle l'efface.

13. **Libellé retiré à la main** : s'il venait d'une règle, aucune règle ne le repose sur cette conversation (ou ce message), même avec « Appliquer ». Le rajouter à la main lève ce refus. Retirer un libellé d'une conversation le retire aussi de ses messages.
14. **Priorité** : choisie à la main, elle n'est plus touchée par les règles. `priority: null` sur une priorité posée par une règle vaut refus de cette règle ; sur une priorité manuelle, retour à l'automatique.
15. **`PATCH /rules/:id`** : changer les conditions retire ce que la règle seule avait posé sur des messages qui ne correspondent plus ; changer de libellé cible transfère ce qu'elle avait posé. Pour chercher de nouvelles correspondances dans le courrier existant : `applyToExisting: true`.
16. **« Marquer lu » et « archiver » par règle** : à l'arrivée en direct et sur « Appliquer » seulement, en arrière-plan. `POST /rules/:id/apply` répond donc avant la fin de l'archivage ; les conversations se mettent à jour par SSE.
17. **Suppression d'un libellé** : supprime les règles qui l'alimentaient. À dire dans la confirmation (`Label.ruleCount`).
18. **`label.updated` (SSE)** : aussi émis, de façon regroupée, quand compteurs ou chaleur changent. `DELETE /labels/:id` émet `label.removed`.
19. **Conversation créée par une règle** : `messageCount: 0` tant que rien n'y est versé ; absente des listes, mais `conversation.updated` peut l'annoncer. À ignorer si `messageCount` vaut 0.
20. **Fusion** : la conversation renvoyée est la plus ancienne, pas forcément la première de `ids`. Suivre `id` de la réponse.
21. **Scission** : la nouvelle conversation reçoit les libellés posés à la main et ceux que justifient ses messages. `messageIds` : identifiants affichés dans la conversation ; les autres copies suivent.
22. **Notification SSE d'essai** (`/push/test`) : `conversationId` et `messageId` valent `''`. 204 même sans appareil abonné ; 502 si aucun envoi push n'a abouti.
23. **`url` des notifications push** : relative (`/c/<id>`), à résoudre depuis le service worker. `tag` : identifiant de la conversation.
24. **`ExternalActionResult`** : `ok: true` avec `error` signifie « action faite, mais le lien renvoyé n'a pas pu être enregistré ».
25. **Webhooks** : `secret` absent = inchangé, `''` ou `null` = signature retirée. `minPriority: null` retire le filtre.
26. **Jetons** : demander `write` accorde aussi `read` ; la réponse le reflète.
