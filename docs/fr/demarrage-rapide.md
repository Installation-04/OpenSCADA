# Démarrage rapide

Prérequis : Node.js ≥ 22 et pnpm 10 (`corepack enable`).

```bash
git clone https://github.com/Installation-04/OpenSCADA.git
cd OpenSCADA
pnpm install
pnpm demo
```

Ouvre <http://127.0.0.1:8080> : un réservoir, une pompe et un convoyeur simulés, avec valeurs et tendances en direct. `Ctrl+C` arrête le serveur.

URL utiles : `?kiosk=1` (plein écran, sans en-tête), `?theme=dark`, `/api/v1/tags`, `/api/v1/values`, `/api/v1/connections`, `/healthz`.

## Ton propre projet

Un projet est un dossier de fichiers texte (voir `examples/demo`) :

```
mon-projet/
  openscada.yaml          nom, hôte, port
  connections/*.yaml      une connexion = une instance de driver
  tags/*.yaml             tags (nom, connexion, adresse, type, unité, scrutation, plage…)
  screens/*.json          écrans (widgets positionnés sur un canevas)
```

```bash
node packages/cli/dist/bin.js validate mon-projet   # les erreurs indiquent fichier, ligne et chemin
node packages/cli/dist/bin.js start mon-projet --port 8080
```

Les JSON Schemas (autocomplétion dans l'éditeur) sont dans `packages/core/schemas/`.

## Accès réseau et écritures

Par défaut, le serveur n'écoute que sur `127.0.0.1`, sans connexion. Si tu le lies à une autre adresse (`--host 0.0.0.0`) sans activer la connexion, **toutes les écritures sont refusées**. Pour exposer le serveur, active `auth.mode: local` et HTTPS (voir [sécurité](securite.md)). Ne l'expose pas à un réseau non fiable.

## Limites actuelles

Le simulateur et les drivers Modbus (TCP/RTU) et OPC UA existent (ces deux derniers ne sont testés que contre des serveurs simulés; voir [drivers](drivers.md)); la connexion (rôles viewer/operator/engineer/admin), le journal d'audit et HTTPS existent mais sont désactivés par défaut; voir [sécurité](securite.md). L'historique et le journal d'alarmes ne persistent que si le projet a une section `storage` (c'est le cas de la démo; voir [stockage](stockage.md)). Les écrans s'éditent dans le navigateur (**✎ Éditer**, rôle engineer, ou boucle locale sans connexion ; voir l'[éditeur d'écrans](editeur-decrans.md)). Voir la [feuille de route](../../wiki/Feuille-de-route.md).
