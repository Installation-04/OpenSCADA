# Exécuter OpenSCADA avec Docker

L'image contient le serveur et la WebUI (un seul processus, port 8080) et tourne sans privilèges (utilisateur `node`, uid 1000). Elle est construite pour `linux/amd64` et `linux/arm64`, et publiée sur GHCR à la création d'une étiquette de version : `ghcr.io/installation-04/openscada`.

> Ce n'est pas un système de sécurité. N'utilisez pas OpenSCADA pour des arrêts d'urgence ni de la sécurité fonctionnelle (voir [sécurité](securite.md)).

## Essai en une commande

```bash
docker run --rm -p 127.0.0.1:8080:8080 ghcr.io/installation-04/openscada:1.0.0-rc.1
```

L'image est fixée à une version. Les versions candidates portent aussi l'étiquette `next`; l'étiquette `latest` suivra la première version stable.

Sans rien monter sur `/project`, l'image démarre la **démo simulée** incluse (lecture seule : sans connexion et avec une écoute non locale dans le conteneur, les écritures sont refusées). Ouvrez <http://127.0.0.1:8080>.

## Volumes

| Montage    | Contenu                                                                                                     |
| ---------- | ----------------------------------------------------------------------------------------------------------- |
| `/project` | Votre configuration : `openscada.yaml`, `connections/`, `tags/`, `alarms/`, `screens/` (l'éditeur y écrit). |
| `/data`    | Base SQLite et fichier des utilisateurs (`OPENSCADA_DATA_DIR`). À sauvegarder.                              |

Les chemins relatifs commençant par `data/` dans le projet (`storage.path: data/openscada.db`, `auth.usersFile`) sont résolus dans `/data` : le même projet fonctionne sans changement hors Docker.

L'utilisateur du conteneur doit pouvoir écrire dans les deux : volume nommé pour `/data` (Docker lui donne le bon propriétaire) et, pour un `/project` monté depuis l'hôte, `chown -R 1000:1000` si vous voulez enregistrer des écrans depuis l'éditeur. Un `/project` en lecture seule fonctionne aussi; l'enregistrement d'écrans est alors refusé.

## docker compose

```bash
cp docker/.env.example docker/.env     # définir OPENSCADA_ADMIN_PASSWORD (10 caractères minimum)
docker compose -f docker/compose.yaml up -d
```

`docker/compose.yaml` lance l'image avec un système de fichiers racine en lecture seule, sans capacités et avec `no-new-privileges`, publie le port sur `127.0.0.1` seulement, et monte `examples/docker` (connexion activée, procédé simulé) comme projet. Faites pointer `OPENSCADA_PROJECT_DIR` vers votre projet.

Le premier administrateur est créé à partir de `OPENSCADA_ADMIN_USER` (défaut `admin`) et `OPENSCADA_ADMIN_PASSWORD` si cet utilisateur n'existe pas encore; retirez ensuite la variable. Autres utilisateurs : `docker compose exec openscada openscada user add /project <nom> --role operator` (mot de passe demandé au terminal, ou `--password-stdin`).

## Variables d'environnement

| Variable                                           | Défaut (image)     | Rôle                                                        |
| -------------------------------------------------- | ------------------ | ----------------------------------------------------------- |
| `OPENSCADA_HOST` / `OPENSCADA_PORT`                | `0.0.0.0` / `8080` | Adresse et port d'écoute (la ligne de commande a priorité). |
| `OPENSCADA_DATA_DIR`                               | `/data`            | Emplacement des chemins `data/…` du projet.                 |
| `OPENSCADA_WEB_ROOT`                               | `/app/web`         | WebUI compilée.                                             |
| `OPENSCADA_ADMIN_USER`, `OPENSCADA_ADMIN_PASSWORD` | —                  | Premier administrateur (seulement s'il n'existe pas).       |

Les secrets (mot de passe administrateur, plus tard identifiants de base de données ou de courtier) passent par l'environnement ou les secrets de votre orchestrateur, jamais par les fichiers du projet. Les références `${secret:NOM}` du plan d'architecture ne sont pas encore implémentées.

Le contrôle de santé du conteneur exécute `openscada healthcheck` (interroge `/healthz` sur `127.0.0.1:$OPENSCADA_PORT`). Si le projet définit un autre `server.port`, réglez `OPENSCADA_PORT` à la même valeur.

## HTTPS

Une page de connexion ne doit jamais être servie en clair : avec `auth.mode: local`, le serveur refuse de démarrer sur une adresse non locale sans TLS (`server.tls`), sans indication qu'un proxy termine le TLS (`auth.secureCookies: true`), ou sans acceptation explicite du risque. Deux options :

1. **Proxy inverse (recommandé).** Le proxy termine le TLS; dans le projet, `auth.secureCookies: true` et `server.trustProxy` (adresse ou réseau du proxy). Le proxy doit transmettre `Host` tel quel (avec son port), fixer `X-Forwarded-For` (en écrasant, pas en ajoutant une valeur du client) et laisser passer les WebSockets.
2. **TLS dans OpenSCADA.** Montez le certificat et la clé (p. ex. `/secrets/tls.crt`, `/secrets/tls.key`) et renseignez `server.tls.certFile` / `keyFile` dans le projet.

### Nginx

`docker/nginx.conf` est un exemple fonctionnel (TLS 1.2+, WebSocket, en-têtes transmis). Placez `tls.crt` et `tls.key` dans `docker/tls/` (ignoré par git) et démarrez le profil `nginx` :

```bash
docker compose -f docker/compose.yaml --profile nginx up -d    # https://localhost:8443
```

### Traefik

Ébauche **non testée** (étiquettes sur le service `openscada`); Traefik transmet les WebSockets et `Host` par défaut :

```yaml
labels:
  - traefik.enable=true
  - traefik.http.routers.scada.rule=Host(`scada.example.com`)
  - traefik.http.routers.scada.entrypoints=websecure
  - traefik.http.routers.scada.tls=true
  - traefik.http.services.scada.loadbalancer.server.port=8080
```

Réglez `server.trustProxy` sur le réseau de Traefik et gardez `auth.secureCookies: true`.

## Mises à jour et sauvegardes

- Mise à jour : `docker compose pull && docker compose up -d`. La configuration et les données sont dans les volumes, intactes; les migrations de base s'exécutent au démarrage.
- Sauvegardez `/project` (copie) et la base avec la sauvegarde en ligne : `docker compose exec openscada openscada db backup /project /data/backup.db`, puis copiez le fichier à l'extérieur. Gardez aussi `/data/users.json`.
- Les sessions sont en mémoire : redémarrer le conteneur déconnecte tout le monde.

## Accès aux appareils de terrain

Joindre des automates depuis un conteneur demande un chemin réseau : Modbus et OPC UA sur TCP passent par le réseau bridge par défaut. Modbus RTU série exige de transmettre le périphérique (`devices: ['/dev/ttyUSB0']` et le bon groupe) et n'a pas été testé en conteneur. Les protocoles à découverte par multidiffusion/diffusion ne fonctionnent pas sur un réseau bridge (`network_mode: host` sous Linux).

## Testé / non testé

Testé (Linux, amd64, Docker 29, compose v5) : construction de l'image, démarrage sans privilèges avec système racine en lecture seule, contrôle de santé, WebUI et API, création du premier administrateur, connexion/témoins/WebSocket/audit à travers l'exemple Nginx avec certificat auto-signé, données conservées après redémarrage du conteneur. Le même test de fumée tourne dans la CI à chaque PR pertinente.

**Non testé** : l'image arm64 à l'exécution (elle est seulement construite, sous QEMU, dans la CI), la publication sur GHCR (elle se déclenche sur une étiquette de version), Traefik, Docker Hub, Podman, Kubernetes, les ports série, un `/project` monté avec un autre propriétaire que l'uid 1000, les certificats d'une vraie autorité, les conteneurs Windows.
