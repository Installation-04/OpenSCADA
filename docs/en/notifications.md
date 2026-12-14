# Alarm notifications and metrics

> **Not a safety system.** Notifications are best effort: a mail server can be down, a phone can be off. Never rely on them for the protection of people or equipment; use proper alarm annunciation and functional safety systems.

OpenSCADA already journals every alarm event and, when an alarm stays **unacknowledged**, raises an `escalate` event naming a **target** (the `escalate: [{ after: 5m, target: oncall }]` of the alarm). Notification integrations deliver those events: one integration file per channel, each choosing what it sends. A ready-to-adapt project is in [`examples/notifications`](../../examples/notifications).

```yaml
# integrations/mail.yaml
schema: openscada/integration/v1
name: mail
type: notify-smtp # notify-webhook | notify-smtp | notify-telegram
options:
  host: smtp.example.com
  user: scada@example.com
  passwordEnv: SMTP_PASSWORD # secrets come from the environment, never from the file
  from: OpenSCADA <scada@example.com>
  to: [oncall@example.com]
  events: [escalate]
  targets: [oncall]
```

## What is sent

Every channel accepts the same routing options:

| Option                    | Default              | Meaning                                                                                                    |
| ------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------- |
| `events`                  | `activate, escalate` | Any of `activate`, `ack`, `rtn` (returned to normal), `rtn_ack`, `escalate`                                |
| `minPriority`             | `medium`             | `advisory` < `low` < `medium` < `high` < `critical`                                                        |
| `groups`                  | all                  | Only alarms of these groups                                                                                |
| `targets`                 | all                  | For `escalate` events: only these targets. Activations are not tied to a target                            |
| `maxPerMinute`            | 30                   | Flood protection: the excess is replaced by one "N notifications suppressed" line per minute               |
| `maxQueue`, `maxAttempts` | 200, 6               | Bounded retry queue (oldest dropped first); a failed message is retried after 5 s, 10 s, 20 s… up to 5 min |
| `language`                | `en`                 | `en` or `fr` for the text of the message                                                                   |
| `sendTestOnStart`         | false                | Sends one test message when the integration starts (commissioning)                                         |

Messages keep their order, free text from the project is flattened to one line, and failures that cannot be fixed by retrying (rejected credentials, unknown address, HTTP 4xx other than 408/429) are dropped at once and counted. State and counters (`sent`, `failed`, `dropped`, `queued`, `lastError`) are in `GET /api/v1/integrations`.

## Channels

- **`notify-webhook`**: `POST` of JSON (`text`, plus `event`, `alarm`, `priority`, `group`, `description`, `value`, `target`, `time`, `source`). `format` adapts it to **Slack/Mattermost** (`slack`: `{ "text": … }`), the legacy Teams connector (`teams`, same shape; Teams "Workflows" webhooks expect an Adaptive Card, so use `json` with an adapter there), **Discord** (`discord`: `{ "content": … }`) or plain text. The URL is often a secret: give it as `urlEnv`. Options: `secretEnv` (signs the body: header `X-OpenSCADA-Signature: sha256=HMAC(secret, "<timestamp>.<body>")` with `X-OpenSCADA-Timestamp`), `authorizationEnv`, `timeoutMs`. `https://` is required except for localhost (`allowInsecureHttp: true` to override). Error messages never contain the URL.
- **`notify-smtp`**: e-mail through **nodemailer**. `security`: `starttls` (default, port 587), `tls` (port 465) or `none`; `user` + `passwordEnv`; `caFile` for a private CA; `subjectPrefix`; `to` is a list. Certificates are verified unless `rejectUnauthorized: false`.
- **`notify-telegram`**: Bot API `sendMessage`. `tokenEnv` (the bot token), `chatId`. The token is part of Telegram's URL and is never logged.

## Escalation in practice

```yaml
# alarms: unacknowledged for 2 min → on-call, for 10 min → manager
escalate:
  - { after: 2m, target: oncall }
  - { after: 10m, target: manager }
```

An integration with `targets: [oncall]` only sends the first step, another with `targets: [manager]` the second; one without `targets` sends both. An acknowledgement before a step cancels it. Escalation timers restart from the alarm's activation time after a server restart.

## Prometheus metrics

```yaml
server:
  metrics: { tokenEnv: PROMETHEUS_TOKEN } # GET /metrics with "Authorization: Bearer <token>"
```

`/metrics` (text exposition 0.0.4) is **off by default**. It needs a bearer token from the environment, except when authentication is off and the server listens on a loopback address; any other setup refuses to start. Series: `openscada_info`, `openscada_uptime_seconds`, `openscada_connection_up|reads_total|errors_total|reconnects_total|latency_seconds` (per connection), `openscada_tags{quality}`, `openscada_alarms_active|alarms_unacknowledged{priority}`, `openscada_alarm_events_total{event}`, `openscada_writes_total{result}`, `openscada_integration_up`, process memory. An example Prometheus rule: `openscada_connection_up == 0` for 1 minute, or `openscada_alarms_unacknowledged{priority="critical"} > 0` for 5 minutes.

## Tested, and not tested

Tested automatically: routing, flood limiting, ordered retries with backoff, bounded queue and permanent failures with a controlled clock; the webhook (JSON, HMAC signature, environment secrets, Slack/Discord/text shapes, 5xx/429 retried, 4xx permanent, no URL in errors) against a local HTTP server; Telegram against a mock Bot API (token never in errors); **e-mail against `smtp-server`, an independent SMTP implementation** (recipients, MIME-encoded subject, AUTH from the environment, permanent vs. transient failures, TLS with a private CA and refusal of an untrusted certificate); the whole chain through a running server (activation → two escalation steps routed to different integrations → return to normal; counters; configuration errors); `/metrics` (format, counters, token, refusals to start) and **`promtool check metrics`** from Prometheus itself.

**Not tested**: real mail providers (Gmail/Microsoft 365 OAuth2, DKIM/SPF delivery, spam filters), the real Telegram, Slack, Teams or Discord services (only their documented request shapes), SMS and voice calls, push to phones, delivery guarantees across a server restart (the queue is in memory: pending messages are lost), an actual Prometheus server scraping over a long time, high alarm rates (thousands per minute).
