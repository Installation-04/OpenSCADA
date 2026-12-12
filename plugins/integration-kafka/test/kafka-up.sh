#!/usr/bin/env bash
# Starts a throw-away single-node Apache Kafka (KRaft) for the Kafka integration tests.
# Usage: kafka-up.sh    Stop it with: docker rm -f openscada-kafka-test
#   Broker: 127.0.0.1:19092 (PLAINTEXT); the INTERNAL listener (9094) is only for the readiness probe
#   (the advertised address is not reachable from inside the container)
set -euo pipefail
name=openscada-kafka-test
image="${KAFKA_TEST_IMAGE:-apache/kafka:3.9.0}"
docker rm -f "$name" >/dev/null 2>&1 || true
docker run -d --name "$name" -p 127.0.0.1:19092:9092 \
  -e KAFKA_NODE_ID=1 -e KAFKA_PROCESS_ROLES=broker,controller \
  -e KAFKA_LISTENERS=PLAINTEXT://:9092,CONTROLLER://:9093,INTERNAL://:9094 \
  -e KAFKA_ADVERTISED_LISTENERS=PLAINTEXT://127.0.0.1:19092,INTERNAL://localhost:9094 \
  -e KAFKA_CONTROLLER_LISTENER_NAMES=CONTROLLER \
  -e KAFKA_LISTENER_SECURITY_PROTOCOL_MAP=CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT,INTERNAL:PLAINTEXT \
  -e KAFKA_CONTROLLER_QUORUM_VOTERS=1@localhost:9093 \
  -e KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR=1 -e KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR=1 \
  -e KAFKA_TRANSACTION_STATE_LOG_MIN_ISR=1 -e KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS=0 \
  "$image" >/dev/null
deadline=$((SECONDS + 120))
while [ "$SECONDS" -lt "$deadline" ]; do
  if timeout 20 docker exec "$name" /opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:9094 --list >/dev/null 2>&1; then exit 0; fi
  sleep 2
done
docker logs "$name" >&2
exit 1
