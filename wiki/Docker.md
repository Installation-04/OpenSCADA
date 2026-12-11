# Docker

L'image OpenSCADA (amd64 et arm64) contient le serveur et la WebUI, tourne sans privilèges et s'utilise avec `docker compose`.

```bash
docker run --rm -p 127.0.0.1:8080:8080 ghcr.io/installation-04/openscada:1.0.0-rc.1   # démo simulée, lecture seule
```

Pour un vrai projet : montez votre configuration sur `/project` et un volume pour `/data` (base et utilisateurs), créez le premier administrateur avec `OPENSCADA_ADMIN_PASSWORD`, et placez un proxy inverse HTTPS devant (exemple Nginx fourni).

Détails, variables, HTTPS, sauvegardes, testé / non testé : [guide Docker](../docs/fr/docker.md) · [notes du jalon 7](../docs/milestones/07-docker.md).

Non testé : exécution arm64, publication sur GHCR, Traefik, ports série en conteneur.
