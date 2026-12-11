# Architecture (résumé)

- **Cœur** : registre de tags (valeur, qualité, horodatage), bus d'événements, alarmes, calculs, pipeline d'écriture, audit, chargeur de configuration, hôte de plugins.
- **Plugins** : drivers, widgets, intégrations, stockage, authentification, notifications. Manifeste `openscada-plugin.json`, API versionnée (semver).
- **Configuration** : répertoire de projet en YAML/JSON validé par JSON Schema, secrets hors des fichiers (options `…Env` qui nomment une variable d'environnement).
- **Stockage** : état en SQL (SQLite par défaut), historique pluggable, écriture par lots avec file locale persistante.
- **Client/serveur** : REST `/api/v1` + WebSocket `/ws/v1`; navigateur et client bureau identiques.
- **Déploiement** : Docker, service Windows, client Windows (Tauri 2), station locale.

Référence complète : [`docs/architecture.md`](../docs/architecture.md).
