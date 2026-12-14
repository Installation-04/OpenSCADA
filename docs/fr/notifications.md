# Notifications d'alarmes et métriques

> **Ce n'est pas un système de sécurité.** Les notifications sont au mieux : un serveur de courriel peut être en panne, un téléphone éteint. Ne t'y fie jamais pour protéger des personnes ou des équipements; utilise une vraie annonciation d'alarmes et des systèmes de sécurité fonctionnelle.

OpenSCADA journalise déjà chaque événement d'alarme et, quand une alarme reste **non acquittée**, produit un événement `escalate` qui nomme une **cible** (le `escalate: [{ after: 5m, target: oncall }]` de l'alarme). Les intégrations de notification livrent ces événements : un fichier d'intégration par canal, chacun choisissant ce qu'il envoie. Un projet à adapter est dans [`examples/notifications`](../../examples/notifications).

```yaml
# integrations/mail.yaml
schema: openscada/integration/v1
name: mail
type: notify-smtp # notify-webhook | notify-smtp | notify-telegram
options:
  host: smtp.example.com
  user: scada@example.com
  passwordEnv: SMTP_PASSWORD # les secrets viennent de l'environnement, jamais du fichier
  from: OpenSCADA <scada@example.com>
  to: [oncall@example.com]
  events: [escalate]
  targets: [oncall]
```

## Ce qui est envoyé

Tous les canaux acceptent les mêmes options de filtrage :

| Option                    | Défaut               | Sens                                                                                                                        |
| ------------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `events`                  | `activate, escalate` | Parmi `activate`, `ack`, `rtn` (retour à la normale), `rtn_ack`, `escalate`                                                 |
| `minPriority`             | `medium`             | `advisory` < `low` < `medium` < `high` < `critical`                                                                         |
| `groups`                  | tous                 | Seulement les alarmes de ces groupes                                                                                        |
| `targets`                 | toutes               | Pour les événements `escalate` : seulement ces cibles. Les activations ne sont pas liées à une cible                        |
| `maxPerMinute`            | 30                   | Protection contre les rafales : l'excédent devient une ligne « N notifications supprimées » par minute                      |
| `maxQueue`, `maxAttempts` | 200, 6               | File de reprise bornée (la plus ancienne est perdue d'abord); un envoi raté est repris après 5 s, 10 s, 20 s… jusqu'à 5 min |
| `language`                | `en`                 | `en` ou `fr` pour le texte du message                                                                                       |
| `sendTestOnStart`         | false                | Envoie un message de test au démarrage de l'intégration (mise en service)                                                   |

L'ordre des messages est conservé, le texte libre du projet est ramené à une seule ligne, et les échecs qu'une reprise ne réglera pas (identifiants refusés, adresse inconnue, HTTP 4xx sauf 408/429) sont abandonnés tout de suite et comptés. L'état et les compteurs (`sent`, `failed`, `dropped`, `queued`, `lastError`) sont dans `GET /api/v1/integrations`.

## Canaux

- **`notify-webhook`** : `POST` JSON (`text`, plus `event`, `alarm`, `priority`, `group`, `description`, `value`, `target`, `time`, `source`). `format` l'adapte à **Slack/Mattermost** (`slack` : `{ "text": … }`), au connecteur Teams historique (`teams`, même forme; les webhooks « Workflows » de Teams attendent une carte adaptative : utilise `json` avec un adaptateur), **Discord** (`discord` : `{ "content": … }`) ou au texte brut. L'URL est souvent un secret : donne-la par `urlEnv`. Options : `secretEnv` (signe le corps : en-tête `X-OpenSCADA-Signature: sha256=HMAC(secret, "<horodatage>.<corps>")` avec `X-OpenSCADA-Timestamp`), `authorizationEnv`, `timeoutMs`. `https://` est exigé sauf pour localhost (`allowInsecureHttp: true` pour passer outre). Les messages d'erreur ne contiennent jamais l'URL.
- **`notify-smtp`** : courriel par **nodemailer**. `security` : `starttls` (défaut, port 587), `tls` (port 465) ou `none`; `user` + `passwordEnv`; `caFile` pour une AC privée; `subjectPrefix`; `to` est une liste. Les certificats sont vérifiés sauf `rejectUnauthorized: false`.
- **`notify-telegram`** : `sendMessage` de l'API Bot. `tokenEnv` (le jeton du bot), `chatId`. Le jeton fait partie de l'URL de Telegram et n'est jamais journalisé.

## L'escalade en pratique

```yaml
# alarmes : non acquittée après 2 min → l'astreinte, après 10 min → le gestionnaire
escalate:
  - { after: 2m, target: oncall }
  - { after: 10m, target: manager }
```

Une intégration avec `targets: [oncall]` n'envoie que la première étape, une autre avec `targets: [manager]` la seconde; sans `targets`, elle envoie les deux. Un acquittement avant une étape l'annule. Les minuteries d'escalade repartent de l'heure d'activation de l'alarme après un redémarrage du serveur.

## Métriques Prometheus

```yaml
server:
  metrics: { tokenEnv: PROMETHEUS_TOKEN } # GET /metrics avec « Authorization: Bearer <jeton> »
```

`/metrics` (format texte 0.0.4) est **désactivé par défaut**. Il exige un jeton porteur pris dans l'environnement, sauf quand l'authentification est désactivée et que le serveur écoute sur une adresse de bouclage; toute autre configuration refuse de démarrer. Séries : `openscada_info`, `openscada_uptime_seconds`, `openscada_connection_up|reads_total|errors_total|reconnects_total|latency_seconds` (par connexion), `openscada_tags{quality}`, `openscada_alarms_active|alarms_unacknowledged{priority}`, `openscada_alarm_events_total{event}`, `openscada_writes_total{result}`, `openscada_integration_up`, mémoire du processus. Exemples de règles : `openscada_connection_up == 0` pendant 1 minute, ou `openscada_alarms_unacknowledged{priority="critical"} > 0` pendant 5 minutes.

## Ce qui a été testé — et ce qui ne l'a pas été

Testé automatiquement : filtrage, limitation des rafales, reprises ordonnées avec délai croissant, file bornée et échecs permanents avec une horloge contrôlée; le webhook (JSON, signature HMAC, secrets par l'environnement, formes Slack/Discord/texte, 5xx/429 repris, 4xx permanent, aucune URL dans les erreurs) contre un serveur HTTP local; Telegram contre une fausse API Bot (jeton jamais dans les erreurs); **le courriel contre `smtp-server`, une implémentation SMTP indépendante** (destinataires, sujet encodé MIME, AUTH par l'environnement, échecs permanents ou transitoires, TLS avec une AC privée et refus d'un certificat inconnu); toute la chaîne à travers un serveur en marche (activation → deux étapes d'escalade acheminées vers des intégrations différentes → retour à la normale; compteurs; erreurs de configuration); `/metrics` (format, compteurs, jeton, refus de démarrer) et **`promtool check metrics`** de Prometheus lui-même.

**Non testé** : de vrais fournisseurs de courriel (OAuth2 Gmail/Microsoft 365, livraison DKIM/SPF, filtres antipourriel), les vrais services Telegram, Slack, Teams ou Discord (seulement leurs formes de requête documentées), SMS et appels vocaux, notifications push, garanties de livraison à travers un redémarrage (la file est en mémoire : les messages en attente sont perdus), un vrai serveur Prometheus qui interroge sur une longue période, de forts débits d'alarmes (milliers par minute).
