# MQTT et Home Assistant

Quatre briques expérimentales sur une même couche MQTT :

- **Driver `mqtt`** : un topic = un tag (`topic` ou `topic#chemin.json`), publication à l'écriture.
- **Driver `sparkplug-b`** : OpenSCADA comme application hôte Sparkplug B (naissances, alias, renaissance automatique, écritures NCMD/DCMD). Adresse : `edge::métrique` ou `edge/appareil::métrique`.
- **Intégration `mqtt-publish`** : publie les tags (JSON `{v,q,t,u}`) avec disponibilité et testament ; commandes `…/set` **désactivées par défaut**.
- **Intégration `homeassistant`** : découverte MQTT (`sensor`, `binary_sensor`, et `switch`/`number`/`text` si les commandes sont activées), disponibilité liée à la qualité du tag.

Les intégrations sont de nouveaux fichiers `integrations/*.yaml`. Une écriture venue d'une intégration passe par le même pipeline que les autres, est journalisée (`integration:<nom>`) et ne peut jamais viser un tag en lecture seule, à confirmation ou réservé à un rôle supérieur à `operator`.

Mots de passe : toujours par variable d'environnement (`passwordEnv`). Exemple prêt à lancer : `examples/mqtt` (+ Mosquitto via `docker compose up`).

Détails, options, testé / non testé : [guide MQTT](../docs/fr/mqtt.md) · [notes du jalon 9](../docs/milestones/09-mqtt.md).
