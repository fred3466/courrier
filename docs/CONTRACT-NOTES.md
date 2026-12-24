# Notes sur le contrat (serveur, phase 2)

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
