# API des plugiciels (version 1)

OpenSCADA garde un cœur minuscule : tout ce qui dépend d'un protocole, d'un fabricant ou d'un site est un **plugiciel**. Cette page est le contrat. La source de vérité est [`packages/plugin-api/src/index.ts`](../../packages/plugin-api/src/index.ts), qui contient les types et les commentaires; le pas à pas pour les drivers est dans [Écrire un driver](ecrire-un-driver.md).

## Ce qu'un plugiciel peut apporter

| Type (`kind` du manifeste) | Enregistré avec                      | Choisi dans le projet par                            | Exemple                                  |
| -------------------------- | ------------------------------------ | ---------------------------------------------------- | ---------------------------------------- |
| `driver`                   | `host.registerDriver(factory)`       | `driver:` d'un fichier de `connections/`             | `plugins/driver-modbus`                  |
| `integration`              | `host.registerIntegration(factory)`  | `type:` d'un fichier de `integrations/`              | `plugins/integration-notify`             |
| `auth`                     | `host.registerAuthProvider(factory)` | `type:` d'une entrée de `auth.providers`             | `plugins/auth-ldap`, `plugins/auth-oidc` |
| `calc-function`            | `host.registerFunction(name, fn)`    | le nom, dans une expression (tags calculés, alarmes) | –                                        |

Les types `widget`, `store` et `notifier` sont des noms **réservés** dans le manifeste, mais la version 1 n'a pas d'appel d'enregistrement pour eux : les widgets font partie de la WebUI (`packages/web/src/widgets`), les stockages (SQLite, PostgreSQL/TimescaleDB) font partie de `@openscada/storage`, et les notifications sont des intégrations (`integration-notify`). Si tu as besoin de l'un d'eux aujourd'hui, c'est une contribution au cœur : ouvre d'abord une discussion.

## Manifeste : `openscada-plugin.json`

```json
{
  "id": "@acme/driver-widget",
  "version": "1.0.0",
  "apiVersion": 1,
  "kind": "driver",
  "main": "dist/index.js"
}
```

`main` est un module ES dont l'**export par défaut** est `definePlugin({ register(host) { … } })`. Le serveur refuse un plugiciel dont l'`apiVersion` diffère de celle qu'il fournit, en nommant les deux numéros. Un projet charge des plugiciels externes avec `plugins: [./chemin/du/plugiciel]` dans `openscada.yaml`; les plugiciels intégrés (tout ce qui est sous `plugins/` dans ce dépôt) n'ont pas besoin d'entrée.

## Les contrats en un tableau

| Fabrique              | Tu fournis                                                                                         | Le cœur fournit                                                                                                              |
| --------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `DriverFactory`       | `protocol`, `optionsSchema`, `create(ctx, options)` → `Driver`                                     | reconnexion avec attente croissante, cycle de lecture, qualité en cas de panne, horodatage, diagnostics, isolation en worker |
| `IntegrationFactory`  | `type`, `optionsSchema`, `create(ctx, options)` → `Integration`                                    | `ctx.tags` (liste, état, onChange, `write` audité), `ctx.alarms.onEvent`, `ctx.projectDir`, journal                          |
| `AuthProviderFactory` | `type`, `optionsSchema`, `create(ctx, options)` → `PasswordAuthProvider` ou `RedirectAuthProvider` | les routes de connexion, les sessions, la limitation des essais, l'audit, et la conversion des groupes de l'identité en rôle |

Règles que tout plugiciel respecte :

- **Les options sont validées avant `create`**, contre ton `optionsSchema` (JSON Schema draft-07; utilise `dependencies`, pas `dependentSchemas`). Les erreurs nomment le fichier, la ligne et l'option.
- **Aucun secret dans un fichier.** Une option qui demande un mot de passe ou un jeton prend le _nom d'une variable d'environnement_ (`passwordEnv`, `tokenEnv`, `bindPasswordEnv`, …); lis-la dans `ctx.env` (auth) ou `process.env`. Ne l'écris jamais dans un journal ni dans un message d'erreur.
- **Ne lance pas d'erreur pour un pair injoignable au démarrage** : réessaie en interne et indique `connecting` / `error` dans `diagnostics()`.
- **Un plugiciel ne choisit jamais un rôle.** Un fournisseur d'identité dit qui est l'utilisateur et dans quels groupes il est; le serveur convertit les groupes en rôles avec le `roleMap` du projet.
- **Les écritures passent par le serveur.** `ctx.tags.write` d'une intégration subit les mêmes validations que celle d'un utilisateur (type, plage, lecture seule, `confirm`, `writeRole`) et est auditée comme `integration:<nom>`.

## Politique de versions

- `PLUGIN_API_VERSION` est la version **majeure** du contrat (actuellement `1`) et la version majeure du paquet `@openscada/plugin-api`.
- **Les ajouts gardent la version 1** : nouveaux champs ou méthodes optionnels, nouveaux membres de contexte (par exemple `ctx.alarms` et `ctx.projectDir` des intégrations, et le type `auth`, ajoutés pendant la série 0.x sans casser les plugiciels existants). Un plugiciel doit ignorer les membres qu'il ne connaît pas.
- **Un changement incompatible augmente la version** (un plugiciel fait pour la v1 est refusé par un serveur v2, avec un message clair). Il est annoncé dans le [journal des changements](../../CHANGELOG.md), et l'ancienne version reste prise en charge en parallèle pendant au moins une version mineure quand c'est techniquement possible.
- Un plugiciel déclare l'`apiVersion` visée; compile-le contre le `@openscada/plugin-api` correspondant.

## Un premier plugiciel en cinq étapes

1. Copie [`plugins/driver-simulator`](../../plugins/driver-simulator) (un driver) ou [`plugins/integration-notify`](../../plugins/integration-notify) (une intégration) dans un nouveau dossier et renomme-le dans `package.json` et `openscada-plugin.json`.
2. Décris tes options en JSON Schema dans `optionsSchema`.
3. Implémente le contrat; garde la connaissance du protocole hors du cœur.
4. Teste contre un simulateur de protocole ou un échange enregistré, et **dis dans ta demande de fusion ce qui a été testé sur du vrai matériel ou de vrais services**. Un driver non validé sur de vrais appareils est marqué `experimental`.
5. Pointe un projet dessus avec `plugins: [../acme-driver]` et lance `openscada validate <projet>`.

Voir aussi : [CONTRIBUTING](../../CONTRIBUTING.md), [référence de configuration](reference-de-configuration.md).
