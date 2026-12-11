# Notifications et métriques

> Pas un système de sécurité : les notifications sont au mieux.

Les alarmes non acquittées déclenchent une **escalade** (`escalate: [{ after: 2m, target: oncall }]`). Les intégrations `notify-webhook` (Slack, Mattermost, Discord, JSON signé), `notify-smtp` (courriel) et `notify-telegram` livrent ces événements, filtrés par événement, priorité, groupe et **cible d'escalade**.

```yaml
# integrations/mail.yaml
type: notify-smtp
options:
  {
    host: smtp.example.com,
    user: scada@example.com,
    passwordEnv: SMTP_PASSWORD,
    from: 'OpenSCADA <scada@example.com>',
    to: [oncall@example.com],
    events: [escalate],
    targets: [oncall],
  }
```

- Limitation des rafales, reprises avec délai croissant, file bornée, secrets par variables d'environnement.
- **Métriques Prometheus** : `server: { metrics: { tokenEnv: PROMETHEUS_TOKEN } }` expose `/metrics` (connexions, qualité des tags, alarmes actives, écritures…); validé par `promtool`.
- **Testé** : serveur HTTP local, SMTP indépendant (`smtp-server`), fausse API Telegram, chaîne complète à travers le serveur; **pas** de vrais services de courriel, Telegram, Slack ni Teams.

Détails : [guide des notifications](../docs/fr/notifications.md) · [jalon 12](../docs/milestones/12-identity-notifications.md). Exemple : `examples/notifications`.
