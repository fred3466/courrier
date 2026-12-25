# Installer Courrier

Machine visée : **Windows Server 2016 ou plus récent**, sans Docker. Linux et Docker : en annexe.

Chaque bloc porte l'une de ces mentions :

- **[essayé]** : exécuté pendant la revue, sous Linux avec Node 22.24, depuis une copie neuve dans un dossier au nom contenant des espaces ;
- **[non essayé]** : écrit d'après la documentation, faute de machine Windows. À lire avant d'exécuter.

## 1. Avant de commencer

À réunir : un accès **administrateur** au serveur, le téléphone, un compte Tailscale, l'accès au compte Gmail (validation en deux étapes comprise), les identifiants Mailo et ceux du serveur de courrier personnel.

À installer sur le serveur :

- **Node.js** LTS, 22 ou plus récent, x64 : installeur `.msi` de <https://nodejs.org/>, et non `nvm` (qui range Node dans un dossier personnel, invisible du service). Ne cochez pas les « outils de compilation » : rien n'est à compiler.
- **Git** pour Windows : <https://git-scm.com/download/win>.
- **Tailscale** pour Windows, et l'application Android sur le téléphone, avec le même compte : <https://tailscale.com/download>.

Ensuite, ouvrez une console **PowerShell en administrateur** : toutes les commandes s'y tapent. Vérifiez d'abord **[non essayé]** :

```powershell
(Get-CimInstance Win32_OperatingSystem).Caption   # Windows Server 2016 au moins
node -v                                           # v22 au moins
(Get-Command node).Source                         # C:\Program Files\nodejs\node.exe
Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue   # rien : le port est libre
```

Port 8080 déjà pris : choisissez-en un autre, par exemple 8090, et remplacez-le partout ci-dessous.

## 2. Construire

**[essayé]** sauf les chemins Windows. Les binaires Windows des dépendances ont été vérifiés présents, non exécutés.

```powershell
git clone https://github.com/fred3466/courrier.git C:\Courrier
cd C:\Courrier
npm run setup
npm run build
```

Dépôt privé : Git ouvre une fenêtre de connexion à GitHub. Comptez quelques minutes et 300 Mo.

Essai immédiat avec des comptes fictifs, sans toucher à un vrai serveur de courrier (Ctrl+C pour arrêter) :

```powershell
$env:COURRIER_DATA_DIR = "$env:TEMP\courrier-demo"
node server\dist\index.js --demo
```

Ouvrez <http://127.0.0.1:8080>, mot de passe `courrier-demo`. Fermez ensuite cette console, pour oublier la variable.

## 3. Données, droits et réglages

**[non essayé]** Sous Windows, les droits posés par Courrier sur `secret.key` sont sans effet : c'est `icacls` qui protège. Les `S-1-5-…` désignent Système, Administrateurs et Service local, quelle que soit la langue de Windows.

```powershell
$data = 'C:\ProgramData\Courrier'
New-Item -ItemType Directory -Force $data | Out-Null
icacls $data /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-19:(OI)(CI)M'
icacls C:\Courrier /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-19:(OI)(CI)RX'

@'
# Courrier
COURRIER_HOST=127.0.0.1
COURRIER_PORT=8080
COURRIER_DATA_DIR=C:\ProgramData\Courrier
COURRIER_LOG_FILE=C:\ProgramData\Courrier\courrier.log
'@ | Set-Content -Encoding ascii "$data\courrier.env"
```

Dans ce fichier : pas de guillemets autour des chemins, et encodage `ascii` (l'UTF-8 de PowerShell 5 fait perdre la première ligne ; vérifié avec Node).

Fuseau horaire : les heures de silence suivent celui de Windows. `node -p "new Date().toString()"` doit donner l'heure juste ; sinon `Set-TimeZone 'Romance Standard Time'`.

## 4. Démarrage automatique

**[non essayé]** Une tâche planifiée, sans outil tiers : au démarrage de Windows, sous le compte limité « Service local », et relancée dans les cinq minutes si elle s'arrête.

```powershell
$data = 'C:\ProgramData\Courrier'
$action = New-ScheduledTaskAction -Execute (Get-Command node).Source -WorkingDirectory 'C:\Courrier\server' `
  -Argument "--env-file=$data\courrier.env C:\Courrier\server\dist\index.js"
$triggers = @(
  (New-ScheduledTaskTrigger -AtStartup),
  (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5))
)
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$account = New-ScheduledTaskPrincipal -UserId 'LOCALSERVICE' -LogonType ServiceAccount
Register-ScheduledTask -TaskName Courrier -Action $action -Trigger $triggers -Settings $settings -Principal $account
Start-ScheduledTask Courrier
```

`-ExecutionTimeLimit` est indispensable : par défaut, Windows arrête une tâche au bout de trois jours.

Vérifier :

```powershell
Get-Content C:\ProgramData\Courrier\courrier.log -Tail 5
Get-NetTCPConnection -LocalPort 8080 -State Listen | Select-Object LocalAddress
```

L'adresse doit être `127.0.0.1` : Courrier n'écoute que la machine elle-même. **N'ouvrez aucun port** dans le pare-feu Windows ni sur la box.

`Stop-ScheduledTask` coupe net, sans prévenir Courrier. C'est prévu : base transactionnelle, synchro reprise, envoi interrompu signalé et jamais relancé seul (arrêt brutal **[essayé]** pendant une première synchro).

**Tout de suite après**, définissez le mot de passe d'accès (8 caractères au moins) : le premier visiteur s'en charge, autant que ce soit vous. Dans un navigateur récent, sur le serveur : <http://127.0.0.1:8080>. Sans navigateur récent (Internet Explorer ne convient pas), en PowerShell **[non essayé ; même requête essayée avec curl]** :

```powershell
$mdp = Read-Host "Mot de passe d'accès"
$corps = [Text.Encoding]::UTF8.GetBytes((@{ password = $mdp } | ConvertTo-Json))
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8080/api/v1/auth/setup -ContentType 'application/json' -Body $corps
```

## 5. Accès depuis le téléphone (VPN privé, HTTPS)

Tailscale relie vos seuls appareils par un réseau privé chiffré. Rien n'est exposé sur Internet, et vous obtenez une adresse `https://` valable, exigée par Android pour l'installation de l'application et les notifications.

1. Console d'administration Tailscale, page DNS : activez **MagicDNS** et **HTTPS Certificates**. Le nom de la machine devient visible dans les registres publics de certificats : choisissez-le neutre.
2. Sur le serveur **[non essayé]** :

   ```powershell
   tailscale set --unattended=true
   tailscale serve --bg 8080
   tailscale serve status
   ```

   `--unattended` garde le réseau actif sans session ouverte ; `--bg` survit au redémarrage. Dans la console, page Machines, désactivez l'expiration de la clé du serveur : sinon l'accès se coupe au bout de 180 jours.
3. Ajoutez à `courrier.env` l'adresse affichée, puis relancez la tâche :

   ```
   COURRIER_BASE_URL=https://<machine>.<réseau>.ts.net
   ```

4. Sur le téléphone, Tailscale activé, ouvrez cette adresse dans Chrome, puis menu « Installer l'application ». Dans Courrier : Réglages, « Priorités et notifications », activer ce téléphone puis « Envoyer un essai ».

N'utilisez jamais `tailscale funnel` : il publierait Courrier sur Internet. Android n'accepte qu'un VPN à la fois.

## 6. Brancher les comptes, prudemment

Un compte à la fois. La première synchro ne modifie rien sur le serveur de courrier, pas même « lu » **[essayé]** sur des serveurs de test.

**Gmail**
1. Activez la validation en deux étapes, puis créez un mot de passe d'application : <https://myaccount.google.com/apppasswords>.
2. Dans Gmail sur ordinateur, Paramètres, Libellés : « Tous les messages », « Corbeille », « Messages envoyés » et « Brouillons » doivent être cochés « Afficher dans IMAP ».
3. Dans Courrier : adresse, mot de passe d'application, 90 jours d'historique.

**Domaine personnel (MX Mailo et `pve.<domaine>` de même priorité)**
- À priorité égale, chaque courrier arrive sur l'un **ou** l'autre serveur. Sauf si l'un transmet tout à l'autre, ajoutez l'adresse **deux fois** : une fois avec Mailo, une fois avec le serveur personnel. L'assistant propose l'autre configuration au second passage ; un courrier présent des deux côtés n'est montré qu'une fois.
- Serveur personnel : ports supposés 993 (IMAP) et 465 (envoi). Certificat auto-signé : cochez « accepter un certificat non reconnu », seulement si la liaison passe par votre réseau local ou Tailscale, car l'identité du serveur n'est alors plus vérifiée.

**Premier essai, dans cet ordre**
1. Lire quelques messages, puis vérifier dans Gmail ou Mailo que les non-lus le sont restés.
2. S'envoyer un message : il doit arriver une fois, et figurer une seule fois dans « Envoyés » des deux côtés. Il ne déclenche pas de notification (il vient de vous) : pour cela, écrivez-vous depuis une autre adresse.
3. Archiver **un** message sans importance, le retrouver dans « Archives » (« Tous les messages » pour Gmail), puis le remettre en réception.
4. Mettre ce même message à la corbeille, et le retrouver dans celle du fournisseur.
5. Modifier un brouillon commencé ailleurs : l'original part à la corbeille du compte, la nouvelle version (texte simple) le remplace.
6. Ensuite seulement, créer des règles qui archivent.

Courrier ne vide jamais une corbeille. Il n'efface définitivement que les brouillons qu'il a lui-même déposés.

## 7. Sauvegarder

Tout tient dans `C:\ProgramData\Courrier`. **La base et `secret.key` vont ensemble** : sans cette clé, les mots de passe des comptes sont illisibles. Avec les deux, ils sont lisibles : gardez la copie en lieu sûr.

**[non essayé]**

```powershell
Disable-ScheduledTask Courrier; Stop-ScheduledTask Courrier
robocopy C:\ProgramData\Courrier D:\Sauvegardes\Courrier /MIR /XD cache
Enable-ScheduledTask Courrier; Start-ScheduledTask Courrier
```

`Disable` évite la relance automatique pendant la copie. `/MIR` rend le dossier d'arrivée identique, donc **y efface tout le reste** : réservez-lui un dossier. Restaurer : tâche arrêtée, recopier **au même emplacement**. Le courrier lui-même reste chez les fournisseurs ; la base contient vos libellés, règles, priorités et réglages.

## 8. Mettre à jour

**[non essayé]** Tâche arrêtée, car Windows verrouille les fichiers en cours d'usage :

```powershell
Disable-ScheduledTask Courrier; Stop-ScheduledTask Courrier
cd C:\Courrier
git pull
npm run setup
npm run build
Enable-ScheduledTask Courrier; Start-ScheduledTask Courrier
```

Sauvegardez d'abord : la base est convertie au démarrage, sans retour possible.

## 9. En cas d'échec

| Symptôme | Où regarder |
|---|---|
| Rien sur le port 8080 | `courrier.log`, puis `Get-ScheduledTaskInfo Courrier`. Lancer à la main : `node --env-file=C:\ProgramData\Courrier\courrier.env C:\Courrier\server\dist\index.js` |
| « Démarrage impossible : … EADDRINUSE » | Port déjà pris : changer `COURRIER_PORT`, et `tailscale serve --bg <port>` |
| `npm` refusé par PowerShell | Taper `npm.cmd` à la place |
| Git : « dubious ownership » | `git config --global --add safe.directory C:/Courrier` |
| La tâche s'arrête aussitôt | Lancer la commande ci-dessus à la main. Si elle marche, ce sont les droits du Service local : reprendre `icacls` (§3), et vérifier que `node.exe` est bien dans `C:\Program Files` |
| Page blanche après une mise à jour | Courrier tournait pendant `npm run build` : relancer la tâche |
| Compte « identifiant refusé » | Gmail : mot de passe d'application, pas celui du compte. Courrier attend 10 minutes avant de réessayer, pour ne pas faire bloquer le compte |
| Compte « hors ligne » | Pare-feu sortant (993, 465, 587), nom du serveur, certificat |
| Courriers absents | Réglages, Comptes : dossiers synchronisés et profondeur d'historique. Spam et corbeille ne sont pas relevés |
| Envoi « peut-être déjà parti » | Vérifier « Envoyés » ou auprès du destinataire **avant** de renvoyer |
| Page injoignable du téléphone | Tailscale actif des deux côtés ; `tailscale serve status` |
| Pas de notification | Adresse en `https://`, autorisation d'Android, heures de silence, bouton d'essai dans Réglages |
| Mot de passe d'accès perdu | Ajouter `COURRIER_PASSWORD=<nouveau>` à `courrier.env`, relancer, se connecter, retirer la ligne |

Plus de détails dans le journal : `COURRIER_LOG_LEVEL=debug`.

## Annexe A. Linux avec systemd

Construction, démarrage, page et écoute sur la seule machine : **[essayé]**. L'unité systemd : **[non essayé]** (pas de systemd ici).

```sh
sudo git clone https://github.com/fred3466/courrier.git /opt/courrier
cd /opt/courrier && sudo npm run setup && sudo npm run build
```

`/etc/systemd/system/courrier.service` :

```ini
[Unit]
Description=Courrier
Wants=network-online.target
After=network-online.target

[Service]
DynamicUser=yes
StateDirectory=courrier
StateDirectoryMode=0700
WorkingDirectory=/opt/courrier/server
Environment=COURRIER_DATA_DIR=/var/lib/courrier COURRIER_HOST=127.0.0.1 TZ=Europe/Paris
ExecStart=/usr/bin/node dist/index.js
Restart=always
RestartSec=5
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes

[Install]
WantedBy=multi-user.target
```

`sudo systemctl enable --now courrier`, journal par `journalctl -u courrier`. Ajuster le chemin de `node` (`command -v node`). Sauvegarder `/var/lib/courrier`, service arrêté.

## Annexe B. Docker

```sh
docker compose up -d --build
```

Port publié sur `127.0.0.1` ; réglages dans un fichier `.env` (`COURRIER_BIND`, `COURRIER_PORT`, `COURRIER_BASE_URL`, `TZ`). Données dans le volume `courrier-data`.

**[essayé en partie]** Construction, démarrage, sonde, arrêt et utilisateur non root ont été vérifiés, mais avec une image de base de substitution fabriquée sur place : le registre Docker était inaccessible, la vraie `node:22-bookworm-slim` n'a donc pas servi. Sous Windows Server, préférez l'installation native : cette image est faite pour des conteneurs Linux.
