# Serveur de Courrier

API REST, synchro IMAP, envoi SMTP. Node ≥ 22, Fastify, SQLite. Contrat : `docs/API.md` ; conception : `docs/ARCHITECTURE.md`.

## Commandes

```sh
npm install
npm run dev         # développement, redémarrage automatique
npm run demo        # deux comptes fictifs, serveurs de courrier locaux ; mot de passe : courrier-demo
npm test            # hors ligne, ports éphémères
npm run typecheck
npm run build       # dist/index.js
npm start
```

Installation sans la démonstration ni ses serveurs locaux : `npm install --omit=dev --omit=optional` (après le build).

Variables : voir ARCHITECTURE §13, plus :

| Variable | Défaut | Rôle |
|---|---|---|
| `COURRIER_WEB_DIR` | `../web/dist` (relatif à `server/`) | Interface construite |
| `COURRIER_PASSWORD` | — | Impose le mot de passe d'accès au démarrage (8 caractères au moins) ; le changer ferme les sessions |
| `COURRIER_LOG_LEVEL` | `info` | Journal (`silent` pour le couper) |

Sauvegarde : tout `COURRIER_DATA_DIR`. Sans `secret.key` (ou `COURRIER_SECRET`), les mots de passe des comptes sont illisibles.

## Modules

| Fichier | Rôle |
|---|---|
| `app.ts`, `index.ts` | Fabrique `buildApp(config, deps)` ; démarrage et arrêt |
| `context.ts` | `AppContext` : base, bus, réglages et services |
| `events.ts` | Bus : `publish` (SSE, `ServerEvent`), `emitInternal` / `onInternal` (modules du serveur) |
| `db/` | Ouverture, migrations, types des lignes. `prep(db, sql)` met les requêtes en cache |
| `auth/`, `settings/`, `overview/`, `http/` | Accès et chiffrement, réglages, compteurs, SSE, interface, validation |
| `mail/pipeline.ts` | **Seul point d'entrée des messages en base** : transaction, organisateur, puis événements |
| `mail/sync/` | `session.ts` (un compte : boucle, IDLE, connexion d'actions), `manager.ts`, `fetch.ts` |
| `mail/actions.ts`, `bodies.ts`, `messages.ts`, `drafts.ts` | Actions avec retour arrière, corps à la demande, lecture, brouillons et envoi |
| `mail/discover.ts`, `providers.ts` | Détection des paramètres |
| `organizer/` | Fils, agrégats, conversations |
| `demo/` | Serveurs IMAP/SMTP locaux et courriers fictifs (aussi utilisés par les tests) |

## Ajouter un module

1. Écrire `src/<domaine>/routes.ts` avec `registerXxxRoutes(app, ctx)`, et l'ajouter à `MODULES` dans `app.ts`. Authentification, anti-CSRF et format d'erreur s'appliquent d'office ; signaler une erreur par `throw invalid('…')`, `notFound('Règle')`…
2. S'il faut un service, l'ajouter à `AppContext` et à `createContext`.
3. Changement de schéma : une migration dans `db/migrations.ts` **et** `docs/schema.sql` (un test vérifie qu'ils concordent). Tables des libellés, règles, jetons, webhooks, liens et notifications déjà créées.

Points d'accroche prévus :

| Besoin | Accroche |
|---|---|
| Règle de cible « conversation » (§6, étape 1) | `ctx.organizer.addResolver((messageId) => conversationId \| null)` |
| Règles, libellés, index plein texte, dans la transaction | `ctx.organizer.addStep((event, touched) => …)` ; ajouter à `touched.updated` les conversations modifiées |
| Contenu connu après coup (synchro initiale) | étape `changed`, `reason: 'text'` |
| Notifications, webhooks, après validation | `ctx.bus.onInternal(…)` : `messages.ingested` (avec `initialSync`), `messages.changed`, `message.sent`… |
| Recherche plein texte | remplacer `ctx.conversations.search` et `ctx.messages.search` |
| Chaleur et couleur complètes des libellés | remplacer `ctx.conversations.labelInfos` et `ctx.overview.byLabel` |
| Jetons d'API | `ctx.auth.addAuthenticator(…)` |
| Fusion, scission, déplacement manuel | `mergeInto`, `createConversation` (`organizer/threads.ts`), puis `ctx.organizer.recompute` et `ctx.pipeline.announce` |
| Archiver, marquer lu | `ctx.actions.onMessage(id, action)`, hors transaction |

Les résumés de conversation lisent déjà `conversation_labels`, `message_labels` et `labels` : libellés, priorité et couleur suivront dès que ces tables seront remplies.
