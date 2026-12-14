#!/usr/bin/env bash
# Starts a throw-away single-node Apache Kafka (KRaft) with TLS + SASL for the secured-cluster tests.
# Usage: kafka-secure-up.sh [certs-dir]     Stop it with: docker rm -f openscada-kafka-secure
#   Broker (TLS + SASL): 127.0.0.1:19095     CA certificate: <certs-dir>/ca.pem (default /tmp/openscada-kafka-tls)
#   Users: openscada / plain-test-pw (PLAIN) and scramuser / scram-test-pw (SCRAM-SHA-256 and -512)
# Test credentials only: this broker is for tests and must never be exposed beyond the machine.
set -euo pipefail
name=openscada-kafka-secure
image="${KAFKA_TEST_IMAGE:-apache/kafka:3.9.0}"
dir="${1:-/tmp/openscada-kafka-tls}"
pw=changeit-test
mkdir -p "$dir"
if [ ! -f "$dir/broker.p12" ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=OpenSCADA test CA" \
    -keyout "$dir/ca.key" -out "$dir/ca.pem" >/dev/null 2>&1
  openssl req -newkey rsa:2048 -nodes -subj "/CN=localhost" -keyout "$dir/broker.key" \
    -out "$dir/broker.csr" >/dev/null 2>&1
  printf 'subjectAltName=DNS:localhost,IP:127.0.0.1\n' >"$dir/san.ext"
  openssl x509 -req -in "$dir/broker.csr" -CA "$dir/ca.pem" -CAkey "$dir/ca.key" -CAcreateserial \
    -days 30 -extfile "$dir/san.ext" -out "$dir/broker.pem" >/dev/null 2>&1
  openssl pkcs12 -export -in "$dir/broker.pem" -inkey "$dir/broker.key" -certfile "$dir/ca.pem" \
    -name broker -passout "pass:$pw" -out "$dir/broker.p12" >/dev/null 2>&1
fi
cat >"$dir/jaas.conf" <<'JAAS'
KafkaServer {
  org.apache.kafka.common.security.plain.PlainLoginModule required user_openscada="plain-test-pw";
  org.apache.kafka.common.security.scram.ScramLoginModule required;
};
JAAS
chmod a+rx "$dir"; chmod a+r "$dir"/*.p12 "$dir"/ca.pem "$dir/jaas.conf"
docker rm -f "$name" >/dev/null 2>&1 || true
docker run -d --name "$name" -p 127.0.0.1:19095:9095 -v "$dir:/certs:ro" \
  -e KAFKA_NODE_ID=1 -e KAFKA_PROCESS_ROLES=broker,controller \
  -e KAFKA_LISTENERS=INTERNAL://:9094,SECURE://:9095,CONTROLLER://:9093 \
  -e KAFKA_ADVERTISED_LISTENERS=INTERNAL://localhost:9094,SECURE://127.0.0.1:19095 \
  -e KAFKA_INTER_BROKER_LISTENER_NAME=INTERNAL \
  -e KAFKA_CONTROLLER_LISTENER_NAMES=CONTROLLER \
  -e KAFKA_LISTENER_SECURITY_PROTOCOL_MAP=CONTROLLER:PLAINTEXT,INTERNAL:PLAINTEXT,SECURE:SASL_SSL \
  -e KAFKA_CONTROLLER_QUORUM_VOTERS=1@localhost:9093 \
  -e KAFKA_SASL_ENABLED_MECHANISMS=PLAIN,SCRAM-SHA-256,SCRAM-SHA-512 \
  -e KAFKA_SSL_KEYSTORE_TYPE=PKCS12 -e KAFKA_SSL_KEYSTORE_LOCATION=/certs/broker.p12 \
  -e "KAFKA_SSL_KEYSTORE_PASSWORD=$pw" -e "KAFKA_SSL_KEY_PASSWORD=$pw" \
  -e KAFKA_OPTS=-Djava.security.auth.login.config=/certs/jaas.conf \
  -e KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR=1 -e KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR=1 \
  -e KAFKA_TRANSACTION_STATE_LOG_MIN_ISR=1 -e KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS=0 \
  "$image" >/dev/null
scram() { # a SCRAM credential is altered one mechanism at a time
  timeout 60 docker exec "$name" /opt/kafka/bin/kafka-configs.sh --bootstrap-server localhost:9094 \
    --alter --add-config "$1=[password=scram-test-pw]" --entity-type users --entity-name scramuser >/dev/null 2>&1
}
deadline=$((SECONDS + 240))
while [ "$SECONDS" -lt "$deadline" ]; do
  if scram SCRAM-SHA-256 && scram SCRAM-SHA-512; then exit 0; fi
  sleep 2
done
docker logs "$name" >&2
exit 1
