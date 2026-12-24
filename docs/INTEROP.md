# Relier un logiciel à Courrier

Cas suivi ici : relier des conversations aux projets d'un logiciel de gestion de projet. Description complète des routes : `GET /api/v1/openapi.json` (OpenAPI 3.1).

## 1. Un jeton

Il se crée dans l'interface (Réglages › Interopérabilité) et ne s'affiche qu'une fois. `read` permet les `GET`, `write` permet tout le reste (et la lecture).

```sh
export COURRIER=https://courrier.exemple.fr/api/v1
export JETON=courrier_…

curl -H "Authorization: Bearer $JETON" "$COURRIER/conversations?view=inbox&sort=priority&limit=5"
```

Un jeton n'a jamais accès aux jetons, au mot de passe, ni à l'ajout, la modification ou le retrait d'un compte (403). Aucune route ne renvoie de secret.

## 2. Chercher, classer, relier

```sh
# Recherche plein texte ; vue : inbox, all, sent, archive… ou label:<id>
curl -H "Authorization: Bearer $JETON" "$COURRIER/conversations?view=all&q=devis%20toiture"

# Priorité (0 à 4) et libellé
curl -X PATCH -H "Authorization: Bearer $JETON" -H 'Content-Type: application/json' \
  -d '{"priority":3}' "$COURRIER/conversations/ID"
curl -X PUT -H "Authorization: Bearer $JETON" "$COURRIER/conversations/ID/labels/ID_LIBELLE"

# Relier au projet 12 ; refaire l'appel met le lien à jour, sans doublon
curl -X POST -H "Authorization: Bearer $JETON" -H 'Content-Type: application/json' \
  -d '{"app":"projets","kind":"projet","externalId":"12","title":"Toiture","url":"https://projets.exemple.fr/12"}' \
  "$COURRIER/conversations/ID/links"

# À l'inverse : les conversations du projet 12
curl -H "Authorization: Bearer $JETON" "$COURRIER/links?app=projets&kind=projet&externalId=12"
```

Adresse d'une conversation dans l'interface : `/c/<id>` ; d'un libellé : `/l/<id>`. Une fusion fait disparaître l'une des conversations ; ses liens passent à l'autre : pour la retrouver, partez de `GET /links`.

## 3. Être prévenu : webhooks

```sh
curl -X POST -H "Authorization: Bearer $JETON" -H 'Content-Type: application/json' \
  -d '{"name":"Projets","url":"http://projets.local:3000/courrier","events":["conversation.label_added"],"labelIds":["ID_LIBELLE"],"secret":"une-longue-clé"}' \
  "$COURRIER/webhooks"
curl -X POST -H "Authorization: Bearer $JETON" "$COURRIER/webhooks/ID/test"
```

| Événement | Quand | Contenu |
|---|---|---|
| `message.received` | courrier entrant (pas la synchro initiale) | `conversation`, `message` |
| `message.sent` | envoi depuis Courrier ou un autre logiciel | `conversation`, `message` |
| `conversation.updated` | nouveau courrier, lu, déplacé, réglage, libellé, lien… | `conversation` |
| `conversation.label_added` | libellé posé, à la main ou par une règle | `conversation`, `label` |
| `conversation.priority_changed` | priorité effective modifiée sur cette conversation | `conversation` |
| `label.updated` | libellé créé ou réglé (pas ses compteurs) | `label` |

- **Filtres** : `labelIds` (au moins un de ces libellés ; pour `label_added`, c'est le libellé posé qui compte) et `minPriority`.
- **En-têtes** : `X-Courrier-Event`, `X-Courrier-Delivery` (identique d'un essai à l'autre : sert à ignorer les doublons) et, si une clé est définie, `X-Courrier-Signature: sha256=<HMAC-SHA256 du corps brut, en hexadécimal>`.
- **Livraison** : répondez 2xx en moins de 10 s, et faites le travail long ensuite. Sinon, nouveaux essais après 10 s puis 60 s, trois en tout. Les redirections ne sont pas suivies.
- **Ordre** : un webhook reçoit ses événements un par un. La file (1 000 au plus) est en mémoire : ce qui attend est perdu si Courrier s'arrête. Pour rattraper, relisez l'API au démarrage.
- `conversation.updated` peut être regroupé : seul le dernier état en attente d'une conversation est envoyé.

## 4. Exemple complet (Node ≥ 22, sans dépendance)

Dès qu'une conversation reçoit le libellé choisi, un projet est créé et relié. La même adresse sert à un bouton « Créer un projet » (section 5).

```js
import { createHmac, timingSafeEqual } from 'node:crypto';
import http from 'node:http';

const { COURRIER, JETON, CLE, PORT = '3000' } = process.env;
const projets = new Map(); // conversation → projet (votre base de données)
const vus = new Set(); // livraisons déjà traitées

function signatureValide(corps, entete = '') {
  const attendue = Buffer.from(`sha256=${createHmac('sha256', CLE).update(corps).digest('hex')}`);
  const recue = Buffer.from(entete);
  return attendue.length === recue.length && timingSafeEqual(attendue, recue);
}

function projetPour(conversation) {
  let projet = projets.get(conversation.id);
  if (!projet) projets.set(conversation.id, (projet = { numero: projets.size + 1, titre: conversation.title }));
  return { app: 'projets', kind: 'projet', externalId: String(projet.numero), title: projet.titre, url: `https://projets.exemple.fr/${projet.numero}` };
}

http
  .createServer(async (req, res) => {
    const morceaux = [];
    for await (const m of req) morceaux.push(m);
    const corps = Buffer.concat(morceaux); // le corps brut, avant JSON.parse

    if (req.url === '/action') {
      // Bouton « Créer un projet » : répondre { link } suffit, Courrier enregistre le lien.
      const { conversation } = JSON.parse(corps);
      res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({ link: projetPour(conversation) }));
      return;
    }

    if (!signatureValide(corps, req.headers['x-courrier-signature'])) return void res.writeHead(401).end();
    res.writeHead(204).end(); // répondre tout de suite, travailler ensuite

    const livraison = req.headers['x-courrier-delivery'];
    if (vus.has(livraison)) return;
    vus.add(livraison);
    const { event, conversation } = JSON.parse(corps);
    if (event !== 'conversation.label_added') return;
    const reponse = await fetch(`${COURRIER}/conversations/${conversation.id}/links`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${JETON}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(projetPour(conversation)),
    });
    console.log(conversation.title, reponse.ok ? 'relié' : `échec ${reponse.status}`);
  })
  .listen(Number(PORT));
```

## 5. Un bouton dans les conversations : actions externes

```sh
curl -X POST -H "Authorization: Bearer $JETON" -H 'Content-Type: application/json' \
  -d '{"name":"Créer un projet","app":"projets","url":"http://projets.local:3000/action","enabled":true}' \
  "$COURRIER/external-actions"
```

Courrier envoie `{ event: "action.run", at, conversation, message, actionId }` (`message` : le dernier de la conversation), en un seul essai de 10 s. Si la réponse 2xx contient `{ "link": { "kind", "externalId", "title"?, "url"? } }` (64 Ko au plus), le lien est enregistré ; `app` vaut par défaut celui de l'action. Ces appels ne sont pas signés : réservez l'adresse au réseau local, ou placez-y une clé (`…/action?cle=…`).

## 6. Suivre en direct

`GET /events` (SSE) accepte aussi un jeton `read` : `curl -N -H "Authorization: Bearer $JETON" "$COURRIER/events"`.
