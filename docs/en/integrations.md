# Node-RED, webhooks, Grafana and cloud

> **Not a safety system.** Exports are best effort and delayed: a network, a broker or a cloud service can be down. Never rely on them for the protection of people or equipment.

Three ready-to-adapt projects: [`examples/nodered`](../../examples/nodered) (webhook to Node-RED) and [`examples/grafana`](../../examples/grafana) (Prometheus + Grafana). Kafka and the cloud IoT services are covered at the end.

## HTTP webhook export (`type: webhook`) — experimental

An **integration** that POSTs batches of tag changes and/or alarm events as JSON to any HTTP(S) endpoint: a Node-RED `http in` node, an AWS Lambda function URL or API Gateway, an Azure Function, a Google Cloud Function, your own service.

```yaml
# integrations/nodered.yaml
schema: openscada/integration/v1
name: nodered
type: webhook
options:
  url: http://127.0.0.1:1880/openscada
  alarms: true
  include: ['Tank1/*', 'group:Pumps']
  tokenEnv: NODERED_TOKEN # Authorization: Bearer <token>
  hmacEnv: NODERED_HMAC_KEY # X-OpenSCADA-Signature: sha256=<hmac of the body>
```

| Option                             | Default               | Meaning                                                                                                      |
| ---------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------ |
| `url`                              | –                     | Endpoint (`http://` or `https://`)                                                                           |
| `tags`, `alarms`                   | true / false          | What to send                                                                                                 |
| `include`, `exclude`               | all tags              | Tag names with `*`/`?`, or `group:<name>`                                                                    |
| `tokenEnv`, `tokenHeader`          | – / Authorization     | Environment variable holding a token; sent as `Bearer <token>` in `Authorization`, as is in any other header |
| `hmacEnv`                          | –                     | Environment variable holding an HMAC-SHA256 key; the body's signature is sent                                |
| `flushIntervalMs`, `batchSize`     | 1000 / 500            | Batching                                                                                                     |
| `maxQueue`, `timeoutMs`, `retryMs` | 100000 / 10000 / 5000 | Queue bound (oldest dropped), request timeout, retry delay                                                   |

Body: `{ "source": "<integration name>", "sent": <ms>, "items": [ … ] }` with tag items `{ "type": "tag", "name", "value", "quality", "timestamp", "unit"? }` and alarm items `{ "type": "alarm", "alarm", "event", "priority", "time", … }`. Delivery is **in order and at least once**: a 5xx, 408, 429 or network error keeps the batch and retries; another 4xx drops it (retrying cannot help) and shows the error in Diagnostics. The queue is in memory (lost at restart). Secrets are read from environment variables, never from files, and never appear in errors. For alarm-only notifications with Slack/Teams shapes use `notify-webhook` ([notifications](notifications.md)).

**Node-RED**: import [`examples/nodered/nodered/flow.json`](../../examples/nodered/nodered/flow.json) (an `http in` on `/openscada`, a debug node and a 200 response) and extend it. Node-RED's `http in` node parses the JSON body as `msg.payload`.

## Grafana and Prometheus

Enable `server.metrics` ([notifications](notifications.md#prometheus-metrics)); [`examples/grafana`](../../examples/grafana) holds a Prometheus scrape configuration (token from a file), alert rules (connection down, critical alarm unacknowledged, integration down), a provisioned Grafana datasource and a dashboard (connections, latency, errors, tag quality, alarms, writes, integrations, uptime, memory). For **process data** (tag values over time) use the InfluxDB export or the PostgreSQL/TimescaleDB storage as Grafana datasources ([storage](storage.md)).

## Kafka

**Not built.** To feed Kafka today, point the webhook at a Kafka REST proxy, or the MQTT publisher ([mqtt](mqtt.md)) at a broker with a Kafka bridge (EMQX, HiveMQ, Confluent MQTT proxy).

## Cloud IoT services

There is no cloud-specific plugin. Two generic paths exist: the **MQTT publisher** with TLS (`caFile`, `certFile`, `keyFile`) towards AWS IoT Core, Azure IoT Hub or HiveMQ Cloud, and the **webhook** towards HTTP functions. Both are generic and unverified against a real cloud account.

## Tested, and not tested

Tested automatically: the webhook against a local HTTP server (batching, selection, token and custom header, HMAC signature, alarms, retry in order, permanent refusal, bounded queue, missing secrets, no secret in diagnostics) and **against a real Node-RED** (HTTP in → JSON parse → file, and the example flow loading and answering 200; CI installs `node-red` with npm); the Grafana dashboard and the alert rules only query series that `/metrics` really exposes, and `promtool check rules` accepts the rules.

**Not tested**: a real Grafana loading the dashboard and provisioning (the JSON and YAML follow the documented schemas but were not opened in Grafana), a Prometheus scraping the example configuration, real cloud endpoints and their authentication, delivery guarantees across a server restart, TLS to an endpoint with a private CA, high rates.
