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

## Suite et limites

- Brancher de vrais appareils : [drivers](drivers.md). Tous les drivers sont `experimental` : aucun n'a été validé sur du vrai matériel ([validation](validation.md)).
- Garder l'historique et le journal d'alarmes : ajoute une section `storage` ([stockage](stockage.md); la démo en a une).
- Modifier les écrans dans le navigateur (**✎ Modifier**, rôle ingénieur, ou boucle locale sans connexion) : [éditeur d'écrans](editeur-decrans.md).
- Exposer le serveur de façon sûre (connexion, rôles, HTTPS) : [sécurité](securite.md); l'exploiter longtemps : [exploitation](exploitation.md).
- Toutes les clés des fichiers du projet : [référence de configuration](reference-de-configuration.md). Écrire ton propre plugiciel : [API des plugiciels](api-des-plugiciels.md).
