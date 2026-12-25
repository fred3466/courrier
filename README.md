# Courrier

Client e-mail unifié et auto-hébergé, pensé pour le téléphone : plusieurs comptes IMAP réunis, conversations et libellés alimentés par des règles ou à la main, priorités, code couleur et « chaleur », notifications réglables, API pour d'autres logiciels.

## Essayer

Node.js 22 ou plus récent, sous Windows, Linux ou macOS :

```sh
npm run setup
npm run build
node server/dist/index.js --demo
```

Puis <http://127.0.0.1:8080>, mot de passe `courrier-demo` : deux comptes fictifs, aucun vrai serveur de courrier.

## Installer

**[docs/INSTALL.md](docs/INSTALL.md)** : Windows Server sans Docker, accès privé en HTTPS depuis le téléphone, branchement prudent des comptes, sauvegarde, mise à jour. Linux et Docker en annexe.

Sans réglage, Courrier n'écoute que la machine elle-même (`127.0.0.1:8080`).

## Développer

| Commande | Effet |
|---|---|
| `npm test` | Tests des trois paquets, hors ligne |
| `npm run typecheck` | Vérification des types |
| `npm --prefix server run dev` et `npm --prefix web run dev` | Serveur et interface, rechargés à chaque modification |
| `node web/scripts/server-proof.mjs <adresse>`, `node web/scripts/actions-proof.mjs <adresse>` | Parcours dans Chrome contre le serveur en démonstration (`CHROME_PATH` au besoin) |

`shared/` : types et logique communs · `server/` : API, IMAP, SMTP, SQLite · `web/` : interface React.

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) : principes et fonctionnement
- [docs/API.md](docs/API.md) et [docs/INTEROP.md](docs/INTEROP.md) : API REST, webhooks, liens
- [docs/REVIEW.md](docs/REVIEW.md) : revue avant mise en service, limites connues
