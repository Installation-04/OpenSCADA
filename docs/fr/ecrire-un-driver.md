# Écrire un driver

Un driver est un plugin qui parle un protocole. Il implémente l'interface `Driver` de `@openscada/plugin-api` et s'expose par une `DriverFactory`. Le **cœur** gère la reconnexion avec backoff, la scrutation, la qualité en cas d'échec, l'horodatage et les diagnostics : un driver reste donc petit. L'implémentation de référence est [`plugins/driver-simulator`](../../plugins/driver-simulator/src/index.ts).

## 1. Structure du paquet

```
plugins/driver-acme/
  package.json
  openscada-plugin.json
  src/index.ts
```

`openscada-plugin.json` :

```json
{
  "id": "@acme/driver-acme",
  "version": "0.1.0",
  "apiVersion": 1,
  "kind": "driver",
  "main": "dist/index.js"
}
```

Le serveur refuse un plugin dont `apiVersion` diffère de la sienne, avec un message explicite.

## 2. Le driver

Voir l'exemple de la [version anglaise](../en/writing-a-driver.md) (le code est identique) : `connect`, `disconnect`, `read` (un résultat par item; lever une erreur si toute la lecture échoue), `write`, `diagnostics`, et en option `subscribe` et `browse`.

## 3. L'utiliser

Déclare le dossier du plugin dans `openscada.yaml` :

```yaml
plugins:
  - ../plugins/driver-acme
```

puis utilise `driver: acme` dans `connections/plc1.yaml`. Vérifie avec `openscada validate`.

## 4. Tests

Teste ton driver contre un simulateur de protocole ou un échange enregistré, et **indique dans ta PR ce qui a été testé sur du vrai matériel**. Un driver non validé sur de vrais appareils doit être marqué `experimental`.

> Au jalon 1, les drivers tournent dans le processus du serveur. L'isolation en worker est prévue avec les premiers drivers réseau (jalon 4).
