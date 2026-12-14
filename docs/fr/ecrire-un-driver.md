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

## 5. Isolation, options et drivers « push »

- **Les options sont validées** : `optionsSchema` (JSON Schema, de préférence avec `additionalProperties: false`) est vérifié contre les `options` de chaque connexion; les erreurs indiquent le fichier, la ligne et l'option.
- **Isolation en worker** : déclarer `workerEntry: import.meta.url` (le module dont l'export par défaut enregistre le driver) et, pour un driver réseau, `defaultIsolation: 'worker'`. Le cœur exécute alors le driver dans son propre worker thread (un par connexion, 512 Mio de mémoire au maximum) : un plantage, un dépassement mémoire ou une boucle sans fin n'affecte que cette connexion, et une connexion en échec repart avec un worker neuf. Une connexion peut forcer `isolation: inline` ou `isolation: worker`. Tout ce qui traverse la frontière (options, items, valeurs) doit être clonable; `diagnostics()` est échantillonné une fois par seconde.
- **Drivers « push »** : si `subscribe` existe, le cœur l'utilise au lieu de scruter. Appeler `options.onError` quand la session meurt pour que le cœur se reconnecte; tant qu'un abonnement est sain, le cœur garde les valeurs inchangées en `good`.
- **`browse`** alimente `openscada browse <projet> <connexion> [nœud]`.

## Intégrations (depuis le jalon 9)

Un plugin peut aussi enregistrer une **intégration** avec `host.registerIntegration({ type, optionsSchema, create(ctx, options) })`. Elle retourne `{ start(), stop(), diagnostics() }` et ne voit les tags qu'à travers `ctx.tags` (`list`, `state`, `onChange`, `write`). `write` passe par le pipeline d'écriture du serveur et refuse les tags en lecture seule, à confirmation ou réservés à un rôle supérieur ; il est audité sous `integration:<nom>`. `start()` ne doit pas lever d'erreur si le pair est injoignable : réessayer en interne. Voir le [guide MQTT](mqtt.md) et `plugins/integration-mqtt`.
