#!/usr/bin/env bash
# Starts a throw-away Keycloak with the realm "plant" (realm.json) for the OIDC provider tests.
#   Issuer: http://127.0.0.1:8180/realms/plant   client: openscada / kc-client-secret
# Stop it with: docker rm -f openscada-keycloak-test
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
name=openscada-keycloak-test
docker rm -f "$name" >/dev/null 2>&1 || true
docker run -d --name "$name" -p 127.0.0.1:8180:8080 \
  -e KC_BOOTSTRAP_ADMIN_USERNAME=admin -e KC_BOOTSTRAP_ADMIN_PASSWORD=admin \
  -v "$here/realm.json:/opt/keycloak/data/import/realm.json:ro" \
  "${KEYCLOAK_TEST_IMAGE:-quay.io/keycloak/keycloak:26.0}" start-dev --import-realm >/dev/null
for _ in $(seq 1 120); do
  curl -sf http://127.0.0.1:8180/realms/plant/.well-known/openid-configuration >/dev/null && { echo "Keycloak ready: http://127.0.0.1:8180/realms/plant"; exit 0; }
  sleep 2
done
docker logs "$name" | tail -20
exit 1
