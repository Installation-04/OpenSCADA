# OpenSCADA — Architecture, plan d'ensemble (brouillon pour validation)

> Statut : plan validé par délégation du mainteneur (« fais ce que tu penses qui est le mieux »). Jalons livrés : voir [01](milestones/01-skeleton.md) et [02](milestones/02-tags-and-alarms.md). Les questions de la section 16 ont reçu les réponses par défaut suivantes : Tauri 2, GHCR seul, versions non signées au départ, un commit par jalon sur la branche autorisée.
> Les points marqués **[H]** sont des hypothèses ; les questions bloquantes sont regroupées en section 14.

## 0. Nom, licence

- **Nom : `OpenSCADA`** (décision du mainteneur), dépôt `openscada`, paquets `@openscada/*`, CLI `openscada`.
- **Attention, collision possible** : à ma connaissance, un projet libre plus ancien porte déjà le nom « OpenSCADA » (openscada.org, aussi lié à Eclipse SCADA). **Je ne l'ai pas vérifié dans cette session** : à confirmer (site du projet, npm, Docker Hub, marques) avant la première release publique, car cela affecte noms de paquets, d'images et le référencement. Alternative de repli si nécessaire : un suffixe (`OpenSCADA-Web`).
- **Licence : Apache-2.0** — contrairement à MIT, elle contient une concession de brevets explicite et une clause de non-représailles, ce qui rassure les contributeurs et utilisateurs industriels.
- Les dépendances doivent être compatibles Apache-2.0 (MIT, BSD, ISC, Apache). Pas de GPL/AGPL dans le cœur ; un contrôle de licences tourne en CI.

## 1. Vue d'ensemble

```
 Navigateur ─┐                      ┌────────────── Serveur (Node.js, 1 processus + workers) ──────────────┐
 Client .exe ┼─ HTTPS/WSS ─────────►│ API REST /api/v1   WebSocket /ws/v1   WebUI statique                  │
 (Tauri)     │                      │   │                                                                   │
 Grafana,    │                      │   ▼                                                                   │
 Prometheus ─┘                      │ ┌───────────── CŒUR ─────────────┐                                    │
                                    │ │ Bus d'événements · Registre de │                                    │
                                    │ │ tags (valeur courante+qualité) │                                    │
                                    │ │ Moteur d'alarmes · Calculs     │                                    │
                                    │ │ Pipeline d'écriture · Audit    │                                    │
                                    │ │ Config (chargement/validation) │                                    │
                                    │ │ Hôte de plugins                │                                    │
                                    │ └──┬──────────┬──────────┬───────┘                                    │
                                    │    │          │          │                                            │
                                    │ Drivers   Intégrations  Stockage / Auth / Notifications (plugins)     │
                                    └────┼──────────┼──────────┼────────────────────────────────────────────┘
                              Automates, OPC UA, Modbus…   MQTT, HA, BD externes, cloud, SMTP, LDAP/OIDC…
```

Principes structurants :

1. **Le cœur ne connaît ni protocole, ni base, ni procédé.** Il manipule des tags, des événements et des interfaces.
2. **Tout ce qui est extensible est un plugin** ayant un manifeste, une version d'API et un schéma de configuration.
3. **La configuration est du texte versionnable** (YAML/JSON + JSON Schema) ; l'état d'exécution (utilisateurs, alarmes, audit, historique) vit en base.
4. **Un serveur, une WebUI, une API.** Navigateur et client .exe sont strictement équivalents.

## 2. Pile technologique (justification)

| Sujet         | Choix                                                                                 | Pourquoi / alternative                                                                                                                              |
| ------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Langage       | TypeScript strict partout                                                             | Un seul langage, types partagés client/serveur/plugins.                                                                                             |
| Serveur       | Node.js LTS (≥ 22) + **Fastify** + `ws`                                               | Fastify : validation par schéma intégrée (JSON Schema), plugins, bonnes performances.                                                               |
| Client        | React + Vite                                                                          | Écosystème d'éditeurs/graphes ; le rendu SCADA est du SVG/Canvas, pas dépendant du framework.                                                       |
| Monorepo      | pnpm workspaces                                                                       | Simple, rapide, bonne gestion des paquets internes.                                                                                                 |
| Validation    | JSON Schema (Ajv) généré depuis les types (ou l'inverse)                              | Une source de vérité par format ; messages d'erreur localisés avec chemin.                                                                          |
| SQL           | ~~Kysely~~ → **couche SQL maison mince** (`SqlDatabase`) + migrations versionnées     | Révisé au jalon 3 : une douzaine d'instructions portables ; un builder ajouterait une grosse dépendance sans gain (voir jalon 3).                   |
| SQLite        | ~~`better-sqlite3`~~ → **`node:sqlite`** (intégré à Node ≥ 22.13), mode WAL           | Révisé au jalon 3 : aucun module natif à compiler/signer (Windows, arm64, Docker). Encore « expérimental » côté Node, isolé derrière `SqlDatabase`. |
| Tests         | Vitest (unitaires/intégration), Playwright (E2E), conteneurs de test (Testcontainers) |                                                                                                                                                     |
| Qualité       | ESLint, Prettier, `tsc --noEmit`, contrôle des licences                               |                                                                                                                                                     |
| CI/CD         | GitHub Actions (Linux, Windows, macOS ; Docker buildx amd64+arm64)                    |                                                                                                                                                     |
| Client bureau | **Tauri 2** (recommandé) ; repli Electron                                             | Voir §11.3.                                                                                                                                         |

Je ne propose pas de changer la pile suggérée ; les seuls ajouts sont Kysely, Ajv et Tauri.

## 3. Structure du dépôt

```
packages/
  core/            noyau : tags, bus, alarmes, écritures, config, hôte de plugins
  plugin-api/      types + contrats publics des plugins (versionné séparément, semver)
  server/          Fastify, REST, WebSocket, assemblage
  protocol/        types partagés client/serveur (messages WS, DTO REST)
  web/             WebUI React (runtime + éditeur)
  widgets-base/    widgets et symboles de base (eux-mêmes un plugin)
  cli/             `openscada` : init, validate, import-tags, migrate, user
plugins/
  driver-simulator/ driver-modbus/ driver-opcua/ driver-eip/ driver-s7/ …
  store-sqlite/ store-postgres/ store-timescale/ store-influx/ …
  integ-mqtt/ integ-homeassistant/ integ-webhook/ …
  notify-smtp/ notify-telegram/ …   auth-local/ auth-ldap/ auth-oidc/
apps/
  desktop/         client Tauri
  installer/       scripts Inno Setup / WinSW, paquets Linux
examples/demo/     projet de démonstration (réservoir, pompe, convoyeur)
schemas/           JSON Schemas publiés (config, écrans, manifeste de plugin)
docs/{fr,en}/      documentation bilingue
docker/            Dockerfile, compose, exemples Nginx/Traefik
```

Chaque plugin est un paquet autonome (`package.json` + `openscada-plugin.json`), publiable séparément sur npm ; les plugins officiels sont dans le monorepo.

## 4. Cœur

### 4.1 Composants

- **Registre de tags** : valeur courante `{ value, quality, timestamp, sourceTimestamp }` par tag, en mémoire, source de vérité du temps réel.
- **Bus d'événements** typé (publication/abonnement en processus) : `tag.changed`, `alarm.*`, `connection.state`, `write.requested|applied|rejected`, `config.reloaded`.
- **Moteur de scrutation/abonnement** : planifie les lectures des drivers (groupes de scrutation par période) ou consomme leurs abonnements.
- **Moteur de calculs** : tags calculés (§6.4), recalculés sur dépendances.
- **Moteur d'alarmes** (§7), **pipeline d'écriture** (§9.3), **journal d'audit**.
- **Chargeur de configuration** (§5) : lecture, validation, résolution des secrets, application différentielle.
- **Hôte de plugins** (§4.3).

### 4.2 Qualité des données

`quality ∈ { good, uncertain, bad, stale }` + sous-code (`comm_failure`, `out_of_range`, `config_error`, `not_connected`, `sensor_fail`…). Un tag devient `stale` si aucune mise à jour dans `staleAfterMs` (défaut : 3 × période de scrutation). La qualité se propage aux tags calculés (pire des entrées). Les widgets affichent la qualité (ISA-101 : valeur grisée/hachurée plutôt qu'une couleur criarde).

### 4.3 Hôte de plugins et API de plugin

**Types de plugins** : `driver`, `widget`, `integration`, `store` (historique ou SQL), `auth`, `notifier`, `calc-function`.

**Manifeste** `openscada-plugin.json` (validé par JSON Schema) :

```json
{
  "id": "@openscada/driver-modbus",
  "version": "1.0.0",
  "apiVersion": "1",
  "kind": "driver",
  "main": "dist/index.js",
  "configSchema": "schema/connection.schema.json",
  "capabilities": ["read", "write", "subscribe:poll"],
  "ui": { "configForm": "dist/form.js" }
}
```

**Versionnage** : `apiVersion` suit semver sur `@openscada/plugin-api` ; le cœur refuse un plugin dont la version majeure est incompatible et explique pourquoi. Une version majeure de l'API est maintenue au moins 12 mois après la suivante **[H]**.

**Cycle de vie** : `register(ctx)` → `start(config)` → `stop()`. `ctx` donne un logger, l'accès au bus (restreint), les métriques, un stockage clé/valeur propre au plugin et le résolveur de secrets. Un plugin ne reçoit jamais le registre de tags en écriture directe.

**Chargement à chaud** :

- drivers, intégrations, notificateurs : démarrage/arrêt/rechargement **par instance** sans redémarrer le serveur (chaque instance dans un `worker_thread`, pour isoler plantages et blocages de la boucle d'événements) ;
- widgets : modules ES chargés dynamiquement par la WebUI, rechargeables à chaud ;
- stockage, authentification : changement = redémarrage contrôlé (état partagé).

> `worker_threads` isole la stabilité, **pas la sécurité** : un plugin est du code de confiance, installé par l'administrateur. La doc le dira. Pas de marketplace ouverte au jalon 1.

### 4.4 Interface `Driver` (contrat commun)

```ts
interface Driver {
  readonly info: { id: string; protocol: string };
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  read(items: ItemRef[]): Promise<ItemResult[]>;
  write(item: ItemRef, value: unknown, opts: WriteOpts): Promise<WriteResult>;
  subscribe?(items: ItemRef[], cb: (u: ItemUpdate[]) => void, opts: SubOpts): Promise<Subscription>;
  browse?(path?: string): Promise<BrowseNode[]>; // découverte si le protocole le permet
  diagnostics(): DriverDiagnostics; // état, latence, erreurs, compteurs
}
```

Le **cœur** (pas le driver) assure : reconnexion avec backoff exponentiel plafonné et gigue, bascule `bad/not_connected` à la perte, regroupement des lectures, repli scrutation si `subscribe` absent, compteurs d'erreurs, horodatage. Un driver se limite au protocole.

Un **simulateur** (signaux sinus, rampe, bruit, aléatoire, scripts d'état) sert de driver de référence, de banc d'essai des tests et du projet de démo.

## 5. Format de configuration

> Jalon 1 : les JSON Schemas sont dans `packages/core/schemas/`. Voir aussi [docs/milestones/01-skeleton.md](milestones/01-skeleton.md) pour les écarts assumés par rapport à ce plan (drivers dans le processus au jalon 1, pas d'authentification, flux Git).

Répertoire de projet (versionnable avec Git) :

```
project/
  openscada.yaml            serveur, stockage, auth, plugins activés, HTTPS, rétention
  connections/*.yaml    une connexion = un driver + paramètres
  tags/*.yaml|*.csv     tags (YAML canonique ; CSV importé puis converti)
  alarms/*.yaml         définitions d'alarmes, regroupements, escalades
  screens/*.json        écrans (éditeur ou à la main)
  integrations/*.yaml   MQTT, HA, BD externes, notifications…
  themes/ symbols/      thèmes, symboles SVG personnalisés
```

- Chaque fichier déclare `schema: openscada/<type>/v1` ; **JSON Schema publié** dans `schemas/` (autocomplétion VS Code). `openscada validate` produit des erreurs avec fichier, ligne et chemin.
- **Secrets** hors dépôt : `${secret:NOM}` résolu depuis variables d'environnement, fichier `secrets` du répertoire de données ou Docker secrets. Le serveur refuse de démarrer si un secret référencé manque ; les secrets sont masqués dans journaux, API et exports.
- **Rechargement** : `POST /api/v1/config/reload` (ingénieur+) ou surveillance de fichiers ; validation complète d'abord, application différentielle atomique (connexions modifiées redémarrées seulement), sinon rejet avec rapport sans toucher à l'état courant.
- L'éditeur d'écrans et l'API de config écrivent les fichiers avec un ordre de clés stable pour que les diffs Git restent lisibles.
- **Séparation config / données** : le projet (config) est distinct du répertoire de données (`data/` : SQLite, files d'attente, journaux). Les utilisateurs et rôles vivent en base, pas dans le projet.

## 6. Modèle de tags

### 6.1 Définition

```yaml
schema: openscada/tags/v1
tags:
  - name: Reservoir1/Niveau
    connection: plc1 # absent pour tag interne/calculé
    address: 'Reservoir1.Niveau' # sémantique propre au driver
    type: float32 # bool|int16|uint16|int32|uint32|int64|float32|float64|string|enum
    unit: '%'
    scaling: { rawMin: 0, rawMax: 32767, engMin: 0, engMax: 100, clamp: true }
    range: { min: 0, max: 100 }
    access: read # read | readwrite
    scan: 500ms # ou subscribe: true
    deadband: { abs: 0.2 }
    groups: [Reservoir1, Procede]
    description: Niveau du réservoir 1
```

Espace de noms hiérarchique par `/`. Les **groupes** servent aux écrans, alarmes, permissions et publication.

### 6.2 Types, unités, mise à l'échelle

Types explicites ; unités dans un registre (conversion d'affichage SI/impérial ultérieure) ; mise à l'échelle linéaire brut→ingénierie et inverse à l'écriture ; plages vérifiées (qualité `out_of_range`, refus d'écriture hors bornes).

### 6.3 Tags internes

Tags sans connexion (consignes d'opérateur, mémoires logicielles), persistés si `persist: true`.

### 6.4 Tags calculés

Expressions évaluées dans un **bac à sable sans accès au système** (parseur d'expressions dédié, pas `eval`) : arithmétique, logique, comparaisons, `if`, `min/max/avg/abs/round/clamp`, `prev()`, fonctions de plugin (`calc-function`). Dépendances détectées statiquement (graphe, cycles refusés).

### 6.5 Import et découverte

- **Import CSV** par profils : `generic`, **export de tags Studio 5000** (format à confirmer sur de vrais exports, voir questions), `modbus-map`.
- **Découverte** via `Driver.browse()` (OPC UA, EtherNet/IP symbolique, MQTT/Sparkplug, BACnet) : l'interface propose les nœuds, l'utilisateur coche, le résultat est écrit en YAML.

## 7. Alarmes et événements

- États (inspirés d'ISA-18.2) : `normal` → `active_non_acquittée` → `active_acquittée` → `retour_non_acquitté` → `normal`. Extensions prévues : mise en garde (shelving), suppression.
- Types : seuils (HH/H/L/LL), écart, taux de variation, état discret, qualité mauvaise, expression. Hystérésis, délai d'activation et de retour.
- Priorités : critique, haute, moyenne, basse (+ avis). Couleur ISA-101 : gris/neutre sauf anomalie.
- **First-out** : dans un groupe, la première alarme dans une fenêtre configurable est marquée ; ordre garanti par un séquenceur interne (horodatage source + numéro de séquence).
- **Journal** SQL : activation, acquittement (utilisateur, commentaire), retour, mise en garde ; export CSV filtré.
- **Escalade et notifications** : règles « si non acquittée après N min → notifier X » ; passerelle vers plugins `notifier`.
- Les alarmes ne sont **pas** de la sécurité fonctionnelle (voir §9.5).

## 8. Stockage

### 8.1 Trois rôles, trois interfaces

| Interface            | Contenu                                                                                        | Défaut                                    | Autres                                                  |
| -------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------- |
| **ConfigStore**      | projet en fichiers                                                                             | système de fichiers                       | — (pas pluggable)                                       |
| **StateStore** (SQL) | utilisateurs, rôles, alarmes, événements, audit, tags internes persistés, journal de migration | SQLite WAL                                | PostgreSQL, MySQL/MariaDB, MSSQL, Oracle                |
| **HistorianStore**   | séries temporelles                                                                             | SQLite (tables partitionnées par période) | TimescaleDB, InfluxDB, QuestDB, ClickHouse, PostgreSQL… |

SQLite est la valeur par défaut des deux rôles dans tous les modes ; chacun change par configuration indépendamment.

### 8.2 HistorianStore

`write(batch)`, `query({tags, from, to, aggregate?, maxPoints})`, `retention(policy)`. L'agrégation (min/max/avg/first/last par intervalle) est déléguée au moteur quand il sait le faire, sinon calculée par l'adaptateur. Le serveur **décime** (min/max par pixel) pour limiter les points envoyés à la WebUI.

### 8.3 Écriture fiable

Écriture **par lots** (taille/temps configurables) passant par une **file locale persistante** (fichier SQLite dédié) : si la base distante est indisponible, les échantillons s'accumulent (plafond configurable, politique de purge documentée) puis sont rejoués dans l'ordre à la reconnexion. Comportement visible dans la page de santé et les métriques.

### 8.4 Migrations, rétention, compression

Migrations versionnées (Kysely) appliquées au démarrage avec sauvegarde préalable pour SQLite ; **rétention** par table/politique (suppression ou agrégation) ; compression déléguée au moteur (Timescale, ClickHouse…) ; pour SQLite : rétention + `VACUUM` planifié.

### 8.5 Outil de migration de données

`openscada migrate-data --from sqlite:… --to postgres:…` : copie par lots, reprise sur interruption, vérification des comptes, mode simulation. Le passage mode local → mode serveur se fait par la même commande ou par simple déplacement du répertoire de données.

### 8.6 Tags ↔ tables (intégrations SQL bidirectionnelles)

Plugin d'intégration distinct (mapping déclaratif : tag → table/colonne et table → tag, par déclencheur ou période, lecture seule par défaut).

## 9. Sécurité

### 9.1 Authentification

Comptes locaux (mots de passe **scrypt** (Node intégré, sans module natif; Argon2id initialement prévu), politique de complexité, verrouillage progressif) ; plugins `auth` : LDAP/AD, OIDC (Keycloak, Azure AD, Google). Sessions : cookie `HttpOnly; Secure; SameSite=Strict` + jeton d'accès court ; protection CSRF ; WebSocket authentifié à l'ouverture et réévalué à l'expiration. Le client .exe utilise le même flux.

### 9.2 Rôles et droits

Rôles de base : **opérateur** (voir, acquitter, écrire les tags autorisés), **ingénieur** (+ configuration, éditeur, forçages), **administrateur** (+ utilisateurs, plugins, système). Permissions fines par **groupe de tags** et par **zone d'écran**, définies en configuration ; les rôles sont personnalisables.

### 9.3 Pipeline d'écriture (toujours côté serveur)

`requête → authentification → droit (rôle × groupe) → tag inscriptible ? → type/bornes/plage → verrouillages logiciels (conditions) → confirmation si critique (jeton à usage unique à courte durée, 2e utilisateur optionnel) → limitation de débit → audit (avant) → driver.write → audit (résultat)`.
Le client n'est jamais cru : une écriture refusée est auditée aussi.

### 9.4 Audit

Journal append-only : qui, quand, d'où (IP/client), quoi, ancienne valeur, nouvelle valeur, résultat, motif. Chaînage de hachages optionnel pour détecter la falsification. Export CSV.

### 9.5 Avertissement obligatoire

README, doc de sécurité et écran « À propos » diront clairement : **ce logiciel n'est pas un système de sécurité fonctionnelle, ni un arrêt d'urgence ; il ne doit jamais être la seule protection des personnes, des biens ou de l'environnement** (norme applicable : CEI 61508 / ISO 13849, hors périmètre).

### 9.6 Transport et secrets

HTTPS (certificat fourni, ou auto-signé généré au premier lancement avec avertissement, ou ACME via reverse proxy) ; `Strict-Transport-Security`, CSP stricte, en-têtes de sécurité ; journaux sans secrets ; `SECURITY.md` avec procédure de divulgation ; `npm audit`/Dependabot et analyse CodeQL en CI.

## 10. Communication client/serveur

- **REST** `/api/v1/*` (JSON, OpenAPI généré depuis les schémas Fastify) : configuration, historique, alarmes, utilisateurs, diagnostics, audit, exports.
- **WebSocket** `/ws/v1` : abonnement par tag ou groupe avec bande morte et période minimale ; instantané initial puis deltas ; messages d'alarmes ; écriture via message avec accusé corrélé. Format JSON compact au départ **[H]** ; encodage binaire si les mesures le justifient.
- Poignée de main de **compatibilité** : le client annonce sa version, le serveur répond avec sa version d'API et ses capacités ; incompatibilité → message clair.
- Reconnexion automatique avec resynchronisation complète.
- Aucune route ni fonction réservée au client .exe.

## 11. Modèles de déploiement (un seul code)

### 11.1 Docker + WebUI

Image multi-étapes (build → runtime Node slim, utilisateur non-root), **amd64 + arm64** via buildx, publiée sur **GHCR** (et Docker Hub si un compte est fourni). `docker compose` : service `openscada`, volumes `/project` (config) et `/data` (données), healthcheck (`openscada healthcheck`), exemple Nginx testé et étiquettes Traefik (non testées). `OPENSCADA_DATA_DIR` sépare configuration et données. Variables d'environnement pour les secrets (les références `${secret:NOM}` restent à faire). Voir [guide Docker](fr/docker.md).

### 11.2 Windows : serveur .exe

Installateur (**Inno Setup** recommandé : composants, pages personnalisées port/HTTPS/pare-feu, signature simple ; WiX/MSI possible plus tard si exigé par des déploiements en entreprise). Le serveur est livré avec son Node.js embarqué et installé comme **service Windows** via un enveloppeur (WinSW, MIT **[H]**) : démarrage auto, redémarrage sur échec, journaux dans `%ProgramData%\OpenSCADA\logs`, règle de pare-feu optionnelle, icône d'état dans la zone de notification (petit exécutable séparé interrogeant `/healthz`). Configuration et données dans `%ProgramData%\OpenSCADA`, **jamais écrasées** par une mise à jour. _Livré au jalon 8 (voir [guide Windows](fr/windows.md)) sauf l'icône d'état de la zone de notification, non construite._

### 11.3 Windows : client .exe

**Tauri 2 (recommandé)** : installateur de quelques Mo contre ~100 Mo pour Electron, empreinte mémoire plus faible, WebView2 (Chromium) fourni par Windows 10/11 ; plugins officiels pour démarrage automatique, mise à jour signée et plein écran. Contrepartie : chaîne Rust en CI et dépendance à la version de WebView2 installée (à documenter). **Repli : Electron** si WebView2 pose problème sur des postes industriels figés. Le client = une coquille qui charge l'URL d'un serveur : liste de serveurs enregistrés, mode kiosque, démarrage auto, reconnexion, page d'erreur locale quand le serveur est injoignable. **Aucune logique d'automate dedans.**

### 11.4 Station locale

Un installateur qui pose serveur + client sur le même PC (serveur sur `127.0.0.1`, SQLite, hors ligne, pas de Docker). Linux : archive `.tar.gz` + paquets `.deb` (et `systemd` unit) ; macOS : archive/`.dmg` du client et serveur en archive — **raisonnable mais secondaire** : priorité Windows et Docker.

### 11.5 Mises à jour, signature, versions

- Mise à jour automatique **optionnelle** (désactivée par défaut côté serveur) : vérification d'un manifeste signé dans GitHub Releases, sauvegarde de la config et des données avant migration, retour arrière possible.
- **Signature de code** documentée (certificat OV/EV ou service de signature) : la CI signe seulement si les secrets de signature sont fournis par le dépôt GitHub (Actions secrets) ; aucun secret ni certificat dans le dépôt ; les versions non signées sont clairement étiquetées.
- Publication par la CI sur tag `vX.Y.Z` : `.exe`/`.msi`, image Docker, archives, sommes SHA-256, SBOM.

## 12. Écrans et éditeur

- Écran = fichier JSON : taille, grille, calques, liste de **widgets** `{ id, type, x, y, w, h, props, bindings }` ; liaisons `prop ← expression de tags` (même moteur d'expressions que §6.4), actions (écriture, navigation, popup) avec confirmation configurable.
- Widgets de base (un plugin) : valeur, voyant, bouton/commutateur, consigne, jauge, réservoir, pompe, vanne, moteur/variateur, convoyeur, tendance, tableau d'alarmes, navigation, image, iframe. Symboles en **SVG** dont les états sont pilotés par des attributs/classes CSS (animation sans canvas).
- Un widget tiers = module ES + schéma de propriétés (génère automatiquement le panneau de propriétés de l'éditeur).
- **Style ISA-101** : fond gris, couleurs réservées aux anomalies/états anormaux, thèmes clair/sombre (variables CSS), responsive (mise à l'échelle + gabarits), **kiosque** plein écran (`?kiosk=1`, chrome masqué).
- **Éditeur** dans le navigateur (rôle ingénieur) : palette, glisser-déposer, alignement/grille, propriétés, liaisons avec complétion des tags, aperçu en direct, annuler/rétablir, enregistrement vers le fichier JSON du projet.
- i18n : français et anglais dès le départ (fichiers de messages, pas de texte en dur).

## 13. Diagnostics et observabilité

- Page de santé : connexions (état, latence, taux d'erreur, dernière erreur), plugins, file de stockage, mémoire/CPU, version.
- `/healthz` (vivant) et `/readyz` (prêt) ; métriques **Prometheus** sur `/metrics` (authentifiables) ; OpenTelemetry (traces/métriques) en plugin ; journaux structurés (pino) avec rotation.
- Audit des écritures consultable et exportable.

### Stratégie de tests

| Niveau        | Outil                   | Portée                                                                                                         |
| ------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------- |
| Unitaires     | Vitest                  | cœur, expressions, alarmes, pipeline d'écriture, schémas                                                       |
| Intégration   | Vitest + Testcontainers | BD (PostgreSQL, Timescale, MySQL, MSSQL, Influx…), brokers MQTT, Keycloak, OpenLDAP, simulateurs Modbus/OPC UA |
| E2E           | Playwright              | éditeur, écrans, alarmes, auth                                                                                 |
| Installateurs | CI Windows              | installation silencieuse, service démarré, désinstallation, mise à jour sans perte                             |
| Charge        | scripts dédiés          | 10 000 tags / 100 ms / 50 clients **[H]** — cibles à valider, pas des promesses                                |

**Honnêteté des tests** : chaque jalon livre un tableau « testé sur… » séparant _simulateur/conteneur_ et _matériel ou service réel_. Au départ, **aucun driver d'automate propriétaire (EtherNet/IP, S7, MC/SLMP, FINS, BACnet, DNP3, IEC-104) n'est validé sur du vrai matériel** ; ils sont testés contre des simulateurs ou des traces de paquets, et marqués `experimental` dans le manifeste jusqu'à une validation terrain signalée par la communauté. Même règle pour Oracle, MSSQL, AWS/Azure/Google, Twilio, etc. : testés par conteneur ou mock quand c'est possible, sinon non testés et déclarés tels.

## 14. Jalons (un PR par jalon)

| #   | Contenu                                                                                                                             | Critère de sortie                                          |
| --- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| 1   | Squelette monorepo, CI, cœur minimal, API de plugin v1, simulateur, REST+WS, WebUI avec 3 widgets (valeur, voyant, tendance simple) | `pnpm dev` affiche des valeurs simulées ; tests cœur verts |
| 2   | Modèle de tags complet, CSV, calculs, alarmes ISA-18.2 de base                                                                      | scénarios d'alarmes testés                                 |
| 3   | Stockage : StateStore SQL (SQLite) + HistorianStore SQLite + file locale                                                            | reprise après arrêt brutal testée                          |
| 4   | Drivers OPC UA et Modbus TCP/RTU                                                                                                    | contre simulateurs ; reconnexion testée                    |
| 5   | Éditeur d'écrans + widgets complets + thèmes + kiosque                                                                              | E2E Playwright                                             |
| 6   | Authentification, rôles, pipeline d'écriture, audit                                                                                 | tests de sécurité des écritures                            |
| 7   | Docker + WebUI, compose, HTTPS, reverse proxy                                                                                       | image amd64/arm64 publiée                                  |
| 8   | Serveur Windows (.exe/service) + client Tauri + station locale                                                                      | installation silencieuse testée en CI                      |
| 9   | MQTT/Sparkplug B, Home Assistant (**livré** : [guide](fr/mqtt.md), type de plugin « intégration »)                                  | broker en conteneur                                        |
| 10  | PostgreSQL/Timescale/Influx, outil de migration (**livré** ; MySQL/MSSQL/Oracle non livrés)                                         | migration SQLite → PG vérifiée                             |
| 11  | EtherNet/IP et S7 (**livré**, expérimentaux)                                                                                        | simulateurs ; étiquetés `experimental`                     |
| 12  | Notifications, identité (LDAP/OIDC), métriques Prometheus (**livré** ; AD/Entra ID/Okta, SAML, SMS, MySQL/MSSQL/Oracle non livrés)  | OpenLDAP et Keycloak réels, SMTP indépendant, promtool     |
| 13  | Documentation complète FR/EN, release, signature (**livré** : version 1.0.0-rc.1, signature documentée mais jamais exécutée)        | version 1.0-rc                                             |

L'ordre est ajustable ; le jalon 8 peut passer avant 6 si tu veux un livrable installable plus tôt (mais pas de WebUI exposée sur réseau sans auth, voir §15).

## 15. Hypothèses [H] et risques

- **[H]** Un serveur = un projet ; pas de multi-site/haute disponibilité au départ (redondance : hors périmètre v1).
- **[H]** Taille visée : ≤ 10 000 tags, ≤ 50 clients simultanés ; au-delà, mesures et optimisation après coup.
- **[H]** Windows 10/11 et Windows Server 2019+ (64 bits) ; Linux x64/arm64 ; macOS en support secondaire.
- **[H]** Les utilisateurs et l'historique ne sont pas stockés dans le dépôt de config.
- **Risque** : la couverture de 11+ protocoles et ~40 intégrations est très large. Bibliothèques tierces à évaluer (licence, maintenance, performance) pour chaque protocole avant de s'engager : p. ex. OPC UA (`node-opcua`), Modbus (`modbus-serial`), EtherNet/IP, S7 — **je n'ai pas encore vérifié licences, versions ni états de maintenance** ; ce sera fait et documenté dans une fiche « choix de bibliothèque » au début de chaque jalon de driver, avec liens vers les sources officielles.
- **Risque** : binaires natifs (Tauri; SQLite n'en demande plus depuis le jalon 3) = matrices de CI plus lourdes.
- **Risque** : exposition réseau sans authentification : la connexion est désactivée par défaut, donc le serveur n'écoute que sur `127.0.0.1` par défaut.
- **Risque** : EtherNet/IP/ControlLogix sans matériel de test ; format exact d'export de tags Studio 5000 à valider sur de vrais fichiers.

## 16. Questions bloquantes (une seule liste)

1. ~~Nom~~ : tranché, `OpenSCADA`. Reste à vérifier la collision avec le projet existant du même nom (§0).
2. **Licence** : Apache-2.0 confirmée ?
3. **Client bureau** : Tauri 2 (léger, Rust en CI) ou Electron (tout-TypeScript, plus lourd) ?
4. **Workflow Git** : je suis limité à la branche `installation-04/quirky-dirac-yz67q2`. Pour « un PR par jalon », m'autorises-tu à créer une branche par jalon (`milestone/01-…`) ou préfères-tu un PR unique qui grossit, ou des PR empilés ?
5. **Hébergement des artefacts** : GHCR seulement, ou aussi Docker Hub (compte/organisation à fournir) ? Dépôt public sous quelle organisation GitHub ?
6. **Signature de code** : as-tu un certificat (OV/EV) ou un service de signature, ou on livre non signé au début ?
7. **Exemples réels** : peux-tu fournir un export CSV de tags Studio 5000 (anonymisé) pour construire le profil d'import ?
8. **Matériel/services de test** : as-tu accès à un vrai automate (CompactLogix, S7, Mitsubishi…) ou à un serveur Home Assistant pour des tests terrain ? Sinon tout reste « non testé sur matériel ».
9. **Priorité de livraison** : garder l'ordre des jalons ou avancer le jalon 8 (installables Windows) ?
10. **Langue des identifiants et du code** : code/commentaires/API en anglais, doc et UI en FR+EN — OK ?

## 17. Prochaine étape

Après ton accord (ou tes corrections) sur ce document et les réponses de la section 16, je démarre le jalon 1.
