# Courrier — architecture

Client e-mail unifié et auto-hébergé. Premier logiciel d'une suite d'outils de productivité personnelle interopérables.

## 1. Principes

1. **L'utilisateur garde la main** sur la présentation et la priorisation : tout ce qui est automatique (chaleur, couleurs, règles) est réglable et peut être surchargé à la main.
2. **Tout est unifié** : réception, brouillons et envoyés de tous les comptes. Les messages envoyés se lisent d'abord dans leurs conversations ; la vue « Envoyés » est secondaire.
3. **Conversations et libellés s'alimentent seuls** grâce à des règles (interlocuteurs, sujet, variantes du sujet), et acceptent aussi des ajouts arbitraires à la main.
4. **Interopérable** : API REST documentée, jetons, webhooks, liens vers les objets des autres logiciels.
5. **Mobile d'abord** : l'interface est conçue pour un téléphone (Samsung S25, 360–412 px de large), installable (PWA), utilisable au pouce.
6. **Mono-utilisateur, auto-hébergé** : une instance = une personne. Les identifiants des comptes ne quittent jamais le serveur et sont chiffrés au repos.

## 2. Vue d'ensemble

```
 Téléphone / navigateur (PWA React)
        │  HTTPS : REST /api/v1 + SSE /api/v1/events + Web Push
        ▼
 ┌─────────────────────── Serveur Node (Fastify) ───────────────────────┐
 │ auth · comptes · détection auto                                        │
 │ mail/      moteur de synchro IMAP (ImapFlow), envoi SMTP (Nodemailer)  │
 │ organizer/ fils, règles, libellés, priorités, chaleur, listes          │
 │ notify/    politique de notification, Web Push, journal                │
 │ interop/   jetons d'API, webhooks, liens externes, actions externes    │
 │ SQLite (better-sqlite3, WAL, FTS5)  ← unique source de vérité locale   │
 └────────────────────────────────────────────────────────────────────────┘
        │ IMAP (IDLE + relève périodique) / SMTP
        ▼
 Gmail, Mailo, serveur personnel, etc.
```

Un seul processus, un seul conteneur Docker, une base SQLite dans `data/`. Le serveur sert aussi l'interface construite (`web/dist`).

## 3. Arborescence

```
shared/   Types (types.ts), interface ApiClient (api.ts), logique pure partagée :
          subject.ts (normalisation, variantes), rules.ts (évaluation des règles),
          heat.ts (chaleur, couleurs, tri, décision de notification), defaults.ts.
server/   Serveur. src/app.ts (Fastify), src/db/ (schéma, migrations), src/auth/,
          src/mail/ (comptes, détection, synchro, envoi, brouillons, messages),
          src/organizer/ (conversations, libellés, règles, chaleur, recherche),
          src/notify/, src/interop/, src/demo/ (jeu de données fictif).
web/      Interface React + Vite + TypeScript. src/api/ (HttpClient, DemoClient),
          src/views/, src/components/, service worker (push, hors ligne minimal).
docs/     ARCHITECTURE.md (ce fichier), API.md (routes), schema.sql (schéma de référence).
```

**Règle d'or** : toute logique déjà présente dans `shared/` est réutilisée, jamais réécrite. Le serveur et la démo doivent donner les mêmes résultats.

## 4. Modèle fonctionnel

### 4.1 Message
Une copie d'un courrier dans un dossier d'un compte. Clé de synchro : `(dossier, UID)`. `direction = 'out'` si l'expéditeur est l'une des adresses de l'utilisateur.

Doublons : un même courrier peut exister en plusieurs copies (Gmail « Tous les messages » + Boîte de réception ; copie envoyée et copie reçue entre deux comptes de l'utilisateur). On ne synchronise que les dossiers utiles (réception, envoyés, brouillons, archive ; pas « Tous les messages » de Gmail) et, dans une conversation, on n'affiche qu'une copie par `Message-ID` (préférence : copie reçue, puis copie envoyée).

### 4.2 Conversation
Ensemble de messages, tous comptes confondus, reçus **et** envoyés. Trois origines (`identity`) :

- `thread` : regroupement automatique par en-têtes (voir §6) ;
- `rule` : une règle de cible `conversation` y verse tout message correspondant ;
- `manual` : l'utilisateur a fusionné, scindé ou déplacé des messages à la main.

Un message déplacé à la main est **verrouillé** (`conversation_locked`) : ni les fils ni les règles ne le redéplacent.

Attributs propres : titre (automatique = sujet nettoyé du premier message, ou personnalisé), priorité explicite (ou `null`), mode de couleur, épinglage, sourdine, score de consultation.

### 4.3 Libellé
Regroupe **plusieurs conversations** (et, au besoin, des messages isolés). Reprend l'idée des libellés Gmail, en plus intelligent :

- ajout **arbitraire** à la main (conversation entière ou message seul) ;
- ajout **automatique** par règles ; le libellé s'alimente seul à chaque courrier reçu ;
- chaque libellé porte une **priorité**, une **couleur** (choisie ou automatique) et, en option, une politique de notification propre.

Les libellés effectifs d'une conversation = ceux posés sur elle + ceux posés sur ses messages. On garde la trace de l'origine (`manual` ou `rule` + identifiant de règle) : supprimer une règle retire ce qu'elle seule avait posé, jamais un ajout manuel. À l'inverse, un libellé de règle retiré à la main est **refusé** : aucune règle ne le repose sur cette conversation, jusqu'à un ajout manuel.

### 4.4 Règle
Conditions (`RuleConditions`) : interlocuteurs (adresses, domaines, jokers ; champs de/à/cc ; l'un ou tous), sujet (contient, égal, **variante**, expression régulière), corps, comptes, pièce jointe ; combinaison `all` / `any`.

Cible : un libellé (portée conversation ou message) **ou** une conversation unique. Actions facultatives : fixer la priorité, marquer lu, archiver.

Évaluation : `matchRule()` de `shared/rules.ts`. Les règles s'appliquent à chaque message ingéré, dans l'ordre `position`, toutes (pas d'arrêt à la première). `applyToExisting` rejoue la règle sur tout le courrier déjà présent. `previewRule` montre en direct ce qu'elle attraperait. `suggestRule(messageId)` préremplit une règle depuis un message.

« Variante du sujet » : `subjectSimilarity()` ≥ seuil (défaut 0,75) après retrait des préfixes (Re:, TR:, Fwd:…), des balises `[...]`, des accents, de la casse et de la ponctuation.

### 4.5 Priorité
Cinq niveaux : 0 muette, 1 basse, 2 normale, 3 haute, 4 urgente. Priorité effective d'une conversation = sa priorité explicite, sinon la plus haute de ses libellés, sinon 2 (`effectivePriority()`).

### 4.6 Chaleur
Score de 0 à 100 par conversation (`computeHeat()`), combinaison pondérée de :

- **fraîcheur** du dernier message reçu (demi-vie réglable, 48 h par défaut) ;
- **non-lus** (pesés par la fraîcheur) ;
- **consultations** : chaque ouverture ajoute 1 à un score qui décroît (demi-vie 7 jours) — plus on consulte, plus ça chauffe ;
- **priorité** effective.

Les quatre poids et les deux demi-vies sont des réglages utilisateur. Chaleur d'un libellé : `computeLabelHeat()` (ses 3 conversations les plus chaudes + ses propres consultations).

La chaleur dépend de l'heure : elle est **calculée à la lecture**, à partir de colonnes stockées (`last_incoming_at`, `unread_count`, `view_score`, `view_score_at`, priorité). Pour trier une liste par chaleur, le serveur charge les candidates de la vue (plafond raisonnable, ex. 2 000 plus récentes), calcule, trie avec `compareConversations()`, puis pagine.

### 4.7 Couleurs
- Libellé : couleur choisie (`manual`) ou tirée de la chaleur (`auto`, dégradé froid → tiède → chaud réglable).
- Conversation : `manual`, `auto`, ou `inherit` (défaut) = couleur du libellé principal (le plus prioritaire, puis le premier), sinon couleur du compte.
- Le serveur renvoie toujours `effectiveColor` déjà résolue (`resolveConversationColor()`, `resolveLabelColor()`).

### 4.8 Tri des listes
Épinglées d'abord, puis au choix : chaleur (défaut), priorité, date. `compareConversations()`.

## 5. Synchronisation IMAP

- Bibliothèque : **ImapFlow**. Une connexion longue par compte pour l'IDLE sur la boîte de réception, plus des connexions courtes pour les autres opérations (ne jamais lancer de commande pendant un IDLE sans le suspendre ; utiliser les verrous de boîte d'ImapFlow).
- Rôles de dossiers : drapeaux SPECIAL-USE, sinon noms usuels (fr/en), sinon réglage manuel. Dossiers synchronisés par défaut : réception, envoyés, brouillons, archive. Jamais « Tous les messages » (Gmail), ni spam, ni corbeille (réglable par dossier).
- Synchro initiale : enveloppes, drapeaux, structure, en-têtes `References`/`In-Reply-To`, taille, sur `syncDays` jours (défaut 90), par lots, du plus récent au plus ancien, avec progression (événements `account.status`).
- Synchro incrémentale : nouveaux UID (`UIDNEXT`), drapeaux (CONDSTORE/`CHANGEDSINCE` si disponible, sinon relecture des drapeaux de la fenêtre), suppressions (comparaison des UID). `UIDVALIDITY` changé ⇒ resynchronisation complète du dossier.
- Corps : extrait texte (aperçu) récupéré en arrière-plan ; corps complet et pièces jointes **à la demande**, puis mis en cache.
- Déplacer et effacer passent par `mail/safe-imap.ts`, jamais par les raccourcis d'ImapFlow. Aucune commande si `UIDVALIDITY` a changé. Seuls nos propres brouillons sont effacés pour de bon.
- Une adresse peut être ajoutée une fois par serveur (courrier réparti entre deux MX).
- Actions (lu, suivi, archiver, corbeille, déplacer) : appliquées d'abord en base (interface instantanée), puis sur le serveur IMAP ; en cas d'échec, retour à l'état réel et message d'erreur.
- Robustesse : reconnexion avec attente progressive, états `offline` / `auth-error` exposés, aucune exception non rattrapée ne doit arrêter le processus.
- Gmail : extensions `X-GM-THRID` / `X-GM-MSGID` utilisées si présentes (aide au regroupement), jamais requises.

## 6. Fils de conversation (automatiques)

À l'ingestion d'un message non verrouillé :

1. règle de cible `conversation` correspondante ⇒ cette conversation (sauf réponse à un message regroupé à la main : elle le suit) ;
2. sinon, un message déjà connu partage son `Message-ID` (autre copie) ⇒ même conversation ;
3. sinon, un message connu est cité dans `In-Reply-To` / `References`, ou le cite ⇒ sa conversation (si plusieurs, fusion vers la plus ancienne) ;
4. sinon (Gmail) même `X-GM-THRID` dans le même compte ⇒ même conversation ;
5. sinon, repli prudent : même sujet normalisé **et** au moins un interlocuteur commun **et** moins de 30 jours d'écart, uniquement si le sujet porte un préfixe de réponse/transfert ⇒ même conversation ;
6. sinon, nouvelle conversation.

## 7. Chaîne d'ingestion

Dans une transaction SQLite :

1. `mail/` insère ou met à jour les lignes `messages` (conversation encore vide) ;
2. `organizer.onMessagesIngested(ids)` : attribue les conversations (§6), applique les règles (libellés, actions), met à jour les agrégats des conversations touchées, indexe en plein texte ;
3. après validation : événements SSE (`message.new`, `conversation.updated`, `overview`), décision de notification (`resolveNotification()`), webhooks.

`organizer.onMessagesChanged(ids)` (drapeaux, dossier) et `organizer.onMessagesRemoved(conversationIds)` recalculent les agrégats. Une conversation sans message est supprimée, sauf si une règle la cible.

Agrégats stockés par conversation : nombre de messages, non-lus, dernier message, dernier reçu, présence en boîte de réception, pièces jointes, suivi, comptes, interlocuteurs, aperçu.

## 8. Brouillons et envoi

- Brouillons **unifiés** : ceux créés ici (`origin: 'local'`) et ceux trouvés dans les dossiers Brouillons de tous les comptes (`origin: 'remote'`), dans une seule liste. Un brouillon local est aussi déposé dans le dossier Brouillons du compte (APPEND) pour rester visible ailleurs ; modifier un brouillon distant le remplace.
- Envoi : Nodemailer (SMTP), en-têtes `In-Reply-To` / `References` corrects, puis copie dans « Envoyés » (sauf si le fournisseur le fait seul, ex. Gmail), drapeau `\Answered` sur le message d'origine, suppression du brouillon. Le message envoyé apparaît aussitôt dans sa conversation.
- `prepareDraft(mode, relatedMessageId)` : destinataires (répondre / répondre à tous sans les adresses de l'utilisateur), sujet préfixé une seule fois, citation, compte d'envoi = celui qui a reçu le message.

## 9. Notifications

- Décision : `resolveNotification()` — politique de la priorité effective, surcharges des libellés, sourdine, heures de silence (traversées seulement par ce qui y est autorisé).
- Canaux : Web Push (clés VAPID générées au premier lancement) et événement SSE `notification` pour l'application ouverte.
- Contenu : expéditeur, sujet, aperçu ; `tag` = identifiant de conversation (regroupement) ; `silent` selon la politique ; `requireInteraction` si persistante ; en-tête `Urgency` selon la politique.
- Uniquement le courrier entrant ; par défaut seulement celui qui arrive en boîte de réception ; jamais pendant la synchro initiale d'un compte.

## 10. Sécurité

- Accès : mot de passe défini au premier lancement (scrypt), session par cookie `HttpOnly`, `SameSite=Strict`, `Secure` derrière HTTPS. Limitation des tentatives de connexion.
- Requêtes de modification par cookie : en-tête `X-Requested-With: courrier` exigé (anti-CSRF).
- Identifiants des comptes : AES-256-GCM, clé maîtresse `COURRIER_SECRET` ou fichier `data/secret.key` (créé au premier lancement, droits 600). Jamais renvoyés par l'API, jamais journalisés.
- HTML des courriers : assaini côté serveur (scripts, gestionnaires, formulaires, objets, `javascript:` retirés), images distantes bloquées par défaut, liens `target=_blank rel=noopener noreferrer` ; affiché côté client dans un `iframe` `sandbox` sans scripts.
- Jetons d'API : stockés hachés (SHA-256), portées `read` / `write` ; ils n'ouvrent ni les jetons, ni l'accès, ni la modification des comptes.
- Expressions régulières de l'utilisateur : essayées à la saisie, exécutées avec un délai maximal (`vm`), règle désactivée après trois dépassements. Webhooks signés (HMAC-SHA256, en-tête `X-Courrier-Signature`). Les URL de webhooks et d'actions sont saisies par l'utilisateur ; délai d'attente court, pas de suivi de redirections.

## 11. Interopérabilité

- Toute l'API `/api/v1` est accessible par jeton (`Authorization: Bearer …`), en plus du cookie.
- **Webhooks** sortants sur événements (`WebhookEvent`), filtrables par libellé et priorité minimale.
- **Liens externes** : rattacher une conversation à un objet d'un autre logiciel (`app`, `kind`, `externalId`, titre, URL) ; recherche inverse par objet externe.
- **Actions externes** : boutons configurables dans une conversation (« Créer un projet », « Créer une tâche ») qui envoient la conversation à une URL ; si la réponse contient `{ link }`, le lien est enregistré.
- Liens profonds stables : `/c/<conversationId>`, `/l/<labelId>`.
- `GET /api/v1/openapi.json` décrit l'API.

## 12. Mode démonstration

- Interface : `DemoClient` (données fictives en mémoire, mêmes fonctions `shared/` que le serveur) ; activé par `VITE_DEMO=1` à la construction ou `?demo=1`. Sert d'aperçu sans serveur et de banc d'essai de l'interface.
- Serveur : `--demo` (ou `COURRIER_DEMO=1`) charge un jeu de données fictif en base, sans aucune connexion IMAP/SMTP.

## 13. Configuration

| Variable | Défaut | Rôle |
|---|---|---|
| `COURRIER_PORT` | `8080` | Port HTTP |
| `COURRIER_HOST` | `127.0.0.1` | Interface d'écoute (`0.0.0.0` dans l'image Docker) |
| `COURRIER_LOG_FILE` | — | Journal dans ce fichier plutôt que sur la sortie standard |
| `COURRIER_DATA_DIR` | `./data` | Base SQLite, clé, pièces jointes en cache |
| `COURRIER_SECRET` | — | Clé maîtresse (sinon `data/secret.key`) |
| `COURRIER_DEMO` | — | `1` = données fictives |
| `COURRIER_BASE_URL` | — | URL publique (liens des notifications) |
| `TZ` | système | Fuseau des heures de silence |

## 14. Conventions

- TypeScript strict, ESM, Node ≥ 22. Imports relatifs sans extension. Le paquet partagé s'importe par `@courrier/shared`.
- Tests : Vitest. Le serveur se teste contre des serveurs IMAP/SMTP **locaux de test** — jamais contre un vrai fournisseur, jamais avec de vrais identifiants.
- Interface et messages d'erreur destinés à l'utilisateur : en **français**. Identifiants de code en anglais, commentaires en français.
- Erreurs d'API : statut HTTP + `{ error: { code, message } }` (`ApiErrorBody`).
- Dates : ISO 8601 UTC dans l'API et en base.
- Aucune dépendance superflue ; pas de service externe requis pour fonctionner.
