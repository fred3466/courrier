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
| `mail/safe-imap.ts` | **Seul endroit qui déplace ou efface** sur le serveur de courrier (MOVE, COPY, EXPUNGE) |
| `mail/actions.ts`, `bodies.ts`, `messages.ts`, `drafts.ts` | Actions avec retour arrière, corps à la demande, lecture, brouillons et envoi |
| `mail/discover.ts`, `providers.ts` | Détection des paramètres |
| `organizer/index.ts`, `threads.ts`, `aggregates.ts`, `conversations.ts` | Fils, agrégats, lecture des conversations |
| `organizer/rules.ts`, `safe-match.ts` | Règles : évaluation à l'ingestion, édition, aperçu, application ; expressions bornées dans le temps |
| `organizer/label-service.ts`, `origins.ts` | Libellés, compteurs, chaleur ; provenance (main ou règle) et refus |
| `organizer/grouping.ts` | Fusion, scission, déplacement, consultations |
| `organizer/journal.ts` | `ctx.journal.mutate()` : toute modification d'organisation hors courrier ; en déduit « libellé posé » et « priorité changée » |
| `organizer/search.ts` | Plein texte ; l'index suit `messages` par déclencheurs SQL |
| `notify/` | Décision, SSE, Web Push (`ContextDeps.push` injectable) |
| `interop/` | Jetons, webhooks, liens, actions externes, OpenAPI. Guide : `docs/INTEROP.md` |
| `demo/` | Serveurs IMAP/SMTP locaux et courriers fictifs (aussi utilisés par les tests) |

## Ajouter un module

1. Écrire `src/<domaine>/routes.ts` avec `registerXxxRoutes(app, ctx)`, et l'ajouter à `MODULES` dans `app.ts`. Authentification, anti-CSRF et format d'erreur s'appliquent d'office ; signaler une erreur par `throw invalid('…')`, `notFound('Règle')`…
2. S'il faut un service, l'ajouter à `AppContext` et à `createContext`.
3. Décrire ses routes dans `interop/openapi.ts` : un test compare ce document aux routes réelles.
4. Changement de schéma : une migration dans `db/migrations.ts` **et** `docs/schema.sql` (un test vérifie qu'ils concordent).

Points d'accroche :

| Besoin | Accroche |
|---|---|
| Choisir la conversation d'un message | `ctx.organizer.addResolver((messageId) => conversationId \| null)` |
| Agir dans la transaction d'ingestion | `ctx.organizer.addStep((event, touched) => …)` ; ajouter à `touched.updated` les conversations modifiées |
| Contenu connu après coup | étape `changed`, `reason: 'text'` |
| Réagir après validation | `ctx.bus.onInternal(…)` : `messages.ingested` (avec `initialSync`), `message.sent`, `conversation.label_added`… |
| Modifier des conversations | `ctx.journal.mutate(ids, (touched) => …)` |
| Autre moyen d'authentification | `ctx.auth.addAuthenticator(…)` |
| Archiver, marquer lu | `ctx.actions.onMessage(id, action)` ou `onMessages(ids, action)`, hors transaction |

## Comportements choisis

- **Règles** : toutes s'appliquent, dans l'ordre. Elles ignorent brouillons, corbeille et indésirables. Pour la priorité, la dernière règle l'emporte ; pour une conversation cible, la première.
- **Refus** : un libellé de règle retiré à la main n'est plus reposé sur cette conversation, même par « Appliquer », jusqu'à un ajout manuel. Même principe pour la priorité.
- **À la main d'abord** : une conversation fusionnée, scindée ou complétée à la main garde ses messages, et les réponses la rejoignent même si une règle voudrait les verser ailleurs.
- **Lu et archivé par règle** : seulement à l'arrivée en direct ou sur demande, jamais pendant une synchro initiale ni quand le corps n'est connu qu'après coup.
- **Notifications** : une décision par `Message-ID`. Rien pour un courrier déjà lu, vieux de plus de 48 h à son arrivée, marqué lu ou archivé par une règle.
