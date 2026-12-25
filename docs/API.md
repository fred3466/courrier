# Courrier — API REST v1

Base : `/api/v1`. Corps et réponses en JSON (UTF-8). Types : `shared/src/types.ts`. Chaque route correspond à une méthode de `ApiClient` (`shared/src/api.ts`).

## Généralités

- **Authentification** : cookie de session `courrier_sid` (interface web) **ou** `Authorization: Bearer <jeton>` (autres logiciels). Portée `read` : requêtes `GET` ; portée `write` : tout le reste, lecture comprise. Interdits aux jetons (403) : `/tokens`, `/auth/*`, et l'ajout, l'essai, la détection, la modification ou le retrait d'un compte.
- **Anti-CSRF** : toute requête non `GET` authentifiée par cookie doit porter `X-Requested-With: courrier`.
- **Erreurs** : statut HTTP + `{ "error": { "code": "...", "message": "…en français…" } }`. Codes usuels : `unauthorized` (401), `forbidden` (403), `not_found` (404), `invalid` (400), `conflict` (409), `upstream` (502, serveur de courrier), `rate_limited` (429).
- **Pagination** : `?cursor=&limit=` (défaut 50, max 200) → `Page<T>` `{ items, nextCursor, total? }`.
- **Réponses vides** : `204 No Content`.
- Routes publiques (sans authentification) : `GET /auth/status`, `POST /auth/setup` (seulement si `setupRequired`), `POST /auth/login`.

## Authentification

| Méthode | Route | Corps | Réponse | ApiClient |
|---|---|---|---|---|
| GET | `/auth/status` | — | `AuthStatus` | `authStatus` |
| POST | `/auth/setup` | `{ password }` | 204 + cookie | `setup` |
| POST | `/auth/login` | `{ password }` | 204 + cookie | `login` |
| POST | `/auth/logout` | — | 204 | `logout` |

## Comptes

| Méthode | Route | Corps | Réponse | ApiClient |
|---|---|---|---|---|
| POST | `/accounts/discover` | `{ email }` | `DiscoverResult` | `discoverAccount` |
| POST | `/accounts/test` | `AccountCreate` | `ConnectionTestResult` | `testAccount` |
| GET | `/accounts` | — | `Account[]` | `listAccounts` |
| POST | `/accounts` | `AccountCreate` | `Account` | `createAccount` |
| PATCH | `/accounts/:id` | `AccountUpdate` | `Account` | `updateAccount` |
| DELETE | `/accounts/:id` | — | 204 | `deleteAccount` |
| POST | `/accounts/sync` | — | 204 | `syncAccount()` |
| POST | `/accounts/:id/sync` | — | 204 | `syncAccount(id)` |
| GET | `/accounts/:id/folders` | — | `Folder[]` | `listFolders` |
| PATCH | `/folders/:id` | `{ syncEnabled?, role? }` | `Folder` | `updateFolder` |

`POST /accounts` vérifie la connexion avant d'enregistrer (échec ⇒ 400 `invalid` avec le détail), puis lance la synchro initiale en arrière-plan.

## Vue d'ensemble

| Méthode | Route | Réponse | ApiClient |
|---|---|---|---|
| GET | `/overview` | `Overview` | `getOverview` |

## Conversations

| Méthode | Route | Corps / requête | Réponse | ApiClient |
|---|---|---|---|---|
| GET | `/conversations` | `?view=&sort=&accountId=&q=&minPriority=&cursor=&limit=` | `Page<ConversationSummary>` | `listConversations` |
| GET | `/conversations/:id` | — | `ConversationDetail` | `getConversation` |
| PATCH | `/conversations/:id` | `ConversationUpdate` | `ConversationSummary` | `updateConversation` |
| POST | `/conversations/:id/actions` | `ConversationAction` | 204 | `conversationAction` |
| POST | `/conversations/:id/view` | — | 204 | `recordConversationView` |
| PUT | `/conversations/:id/labels/:labelId` | — | `ConversationSummary` | `addConversationLabel` |
| DELETE | `/conversations/:id/labels/:labelId` | — | `ConversationSummary` | `removeConversationLabel` |
| POST | `/conversations/merge` | `{ ids: Id[] }` | `ConversationSummary` | `mergeConversations` |
| POST | `/conversations/:id/split` | `{ messageIds: Id[] }` | `ConversationSummary` (la nouvelle) | `splitConversation` |
| POST | `/conversations/:id/links` | `ExternalLinkInput` | `ExternalLink` | `addLink` |
| DELETE | `/conversations/:id/links/:linkId` | — | 204 | `removeLink` |
| POST | `/conversations/:id/external-actions/:actionId` | — | `ExternalActionResult` | `runExternalAction` |

- `view` : voir `ConversationView`. `inbox` = conversations ayant au moins un message en boîte de réception ; `sent` = conversations où l'utilisateur a écrit ; `label:<id>` = conversations du libellé.
- `sort` : `heat` (défaut des réglages), `date`, `priority`. Épinglées toujours en tête.
- `q` : recherche plein texte (sujet, interlocuteurs, corps, titre choisi), combinable avec `view`. Tous les mots sont exigés, chacun vaut préfixe, sans accents ni casse ; `"expression exacte"` entre guillemets.
- `merge` : le résultat est la conversation la plus ancienne ; les autres identifiants disparaissent (`conversation.removed`).
- Les actions de conversation s'appliquent à tous ses messages concernés (ex. `archive` : ceux en boîte de réception).
- `size` (octets) et `lastFolder` (compte, rôle, nom) décrivent le dernier message ; `MessageSummary` porte de même `size` et `folderName`. Facultatifs : absents si l'information manque.

## Messages

| Méthode | Route | Corps / requête | Réponse | ApiClient |
|---|---|---|---|---|
| GET | `/messages` | `?view=&accountId=&q=&cursor=&limit=` | `Page<MessageSummary>` | `listMessages` |
| GET | `/messages/:id` | `?remoteImages=1` | `MessageDetail` | `getMessage` |
| POST | `/messages/:id/actions` | `MessageAction` | 204 | `messageAction` |
| POST | `/messages/:id/conversation` | `{ conversationId }` | `ConversationSummary` | `moveMessageToConversation` |
| PUT | `/messages/:id/labels/:labelId` | — | 204 | `addMessageLabel` |
| DELETE | `/messages/:id/labels/:labelId` | — | 204 | `removeMessageLabel` |
| GET | `/messages/:id/attachments/:attachmentId` | — | binaire | `attachmentUrl` |

- `view` : `inbox`, `sent`, `drafts`, `all` — listes à plat, **tous comptes confondus**, triées par date décroissante.
- `GET /messages/:id` récupère le corps à la demande s'il n'est pas en cache, et ne marque **pas** le message comme lu (action explicite `markRead`).

## Brouillons et envoi

| Méthode | Route | Corps | Réponse | ApiClient |
|---|---|---|---|---|
| GET | `/drafts` | — | `Draft[]` | `listDrafts` |
| GET | `/drafts/:id` | — | `Draft` | `getDraft` |
| POST | `/drafts/prepare` | `{ mode: ReplyMode, relatedMessageId? }` | `DraftInput` | `prepareDraft` |
| POST | `/drafts` | `DraftInput` | `Draft` | `createDraft` |
| PUT | `/drafts/:id` | `DraftInput` | `Draft` | `updateDraft` |
| DELETE | `/drafts/:id` | — | 204 | `deleteDraft` |
| POST | `/drafts/:id/send` | — | 204 | `sendDraft` |
| POST | `/drafts/:id/attachments` | `multipart/form-data`, champ `file` | `AttachmentMeta` | `uploadDraftAttachment` |
| DELETE | `/drafts/:id/attachments/:attachmentId` | — | 204 | `removeDraftAttachment` |
| GET | `/contacts` | `?q=` | `Address[]` (10 au plus) | `searchContacts` |

`POST /drafts/:id/send` répond quand le serveur SMTP a accepté le message ; en cas d'échec : 502 `upstream`, et le brouillon passe à `status: 'error'`.

## Libellés

| Méthode | Route | Corps | Réponse | ApiClient |
|---|---|---|---|---|
| GET | `/labels` | — | `Label[]` | `listLabels` |
| POST | `/labels` | `LabelInput` | `Label` | `createLabel` |
| PATCH | `/labels/:id` | `Partial<LabelInput>` | `Label` | `updateLabel` |
| DELETE | `/labels/:id` | — | 204 | `deleteLabel` |
| POST | `/labels/:id/view` | — | 204 | `recordLabelView` |
| POST | `/labels/reorder` | `{ ids: Id[] }` | 204 | `reorderLabels` |

`GET /labels` renvoie les libellés dans l'ordre choisi (`position`) ; le tri par chaleur se fait côté client.

## Règles

| Méthode | Route | Corps | Réponse | ApiClient |
|---|---|---|---|---|
| GET | `/rules` | — | `Rule[]` | `listRules` |
| POST | `/rules` | `RuleInput` | `Rule` | `createRule` |
| PATCH | `/rules/:id` | `Partial<RuleInput>` | `Rule` | `updateRule` |
| DELETE | `/rules/:id` | — | 204 | `deleteRule` |
| POST | `/rules/preview` | `{ conditions }` | `RulePreview` | `previewRule` |
| POST | `/rules/:id/apply` | — | `{ matched }` | `applyRule` |
| POST | `/rules/reorder` | `{ ids: Id[] }` | 204 | `reorderRules` |
| POST | `/rules/suggest` | `{ messageId }` | `RuleInput` | `suggestRule` |

## Réglages

| Méthode | Route | Corps | Réponse | ApiClient |
|---|---|---|---|---|
| GET | `/settings` | — | `Settings` | `getSettings` |
| PATCH | `/settings` | `DeepPartial<Settings>` | `Settings` | `updateSettings` |

- `display` réunit la présentation des lignes (`DisplayLook`), le préréglage d'où elle part (`presetId`) et les préréglages enregistrés (`presets`). Les tableaux (`presets`, `lineOrder`) se remplacent en bloc ; dans `rowColors`, `null` rend la valeur du thème. Une valeur inconnue est refusée (400).

## Notifications push

| Méthode | Route | Corps | Réponse | ApiClient |
|---|---|---|---|---|
| GET | `/push/public-key` | — | `{ publicKey }` | `getPushPublicKey` |
| POST | `/push/subscriptions` | `PushSubscriptionInput` | 204 | `subscribePush` |
| DELETE | `/push/subscriptions` | `{ endpoint }` | 204 | `unsubscribePush` |
| POST | `/push/test` | `{ priority }` | 204 | `testPush` |

Charge utile d'une notification push (JSON) : `{ title, body, tag, url, priority, silent, requireInteraction }`.

## Interopérabilité

| Méthode | Route | Corps | Réponse | ApiClient |
|---|---|---|---|---|
| GET | `/tokens` | — | `ApiToken[]` | `listTokens` |
| POST | `/tokens` | `{ name, scopes }` | `ApiToken` (avec `token`, une seule fois) | `createToken` |
| DELETE | `/tokens/:id` | — | 204 | `deleteToken` |
| GET | `/webhooks` | — | `Webhook[]` | `listWebhooks` |
| POST | `/webhooks` | `WebhookInput` | `Webhook` | `createWebhook` |
| PATCH | `/webhooks/:id` | `Partial<WebhookInput>` | `Webhook` | `updateWebhook` |
| DELETE | `/webhooks/:id` | — | 204 | `deleteWebhook` |
| POST | `/webhooks/:id/test` | — | `{ ok, status?, error? }` | `testWebhook` |
| GET | `/external-actions` | — | `ExternalAction[]` | `listExternalActions` |
| POST | `/external-actions` | `ExternalActionInput` | `ExternalAction` | `createExternalAction` |
| PATCH | `/external-actions/:id` | `Partial<ExternalActionInput>` | `ExternalAction` | `updateExternalAction` |
| DELETE | `/external-actions/:id` | — | 204 | `deleteExternalAction` |
| GET | `/links` | `?app=&kind=&externalId=` | `ExternalLink[]` | — (autres logiciels) |
| GET | `/openapi.json` | — | document OpenAPI 3.1 | — |

Webhooks : `POST` JSON `WebhookPayload`, en-têtes `X-Courrier-Event`, `X-Courrier-Delivery` et, si un secret est défini, `X-Courrier-Signature: sha256=<hmac hex du corps>`. Délai 10 s, 3 essais espacés (10 s, puis 60 s), redirections non suivies. Guide : `INTEROP.md`.

## Temps réel

`GET /events` — `text/event-stream`. Chaque événement : `data: <ServerEvent en JSON>\n\n`. Commentaire `: ping` toutes les 25 s. `ApiClient.subscribe` se reconnecte seul.
