#!/usr/bin/env bash
# Starts a throw-away FreeRADIUS with the test users of raddb-authorize, for the RADIUS provider tests.
# Usage: radius-up.sh    Stop it with: docker rm -f openscada-radius-test
#   RADIUS: 127.0.0.1 UDP 18120, shared secret "test-shared-secret"
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
name=openscada-radius-test
image="${RADIUS_TEST_IMAGE:-freeradius/freeradius-server:latest}"
docker rm -f "$name" >/dev/null 2>&1 || true
docker run -d --name "$name" \
  -v "$here/raddb-authorize:/etc/freeradius/mods-config/files/authorize:ro" \
  -v "$here/raddb-clients.conf:/etc/freeradius/clients.conf:ro" \
  -v "$here/raddb-site:/etc/freeradius/sites-enabled/default:ro" \
  -p 127.0.0.1:18120:1812/udp "$image" radiusd -X >/dev/null
for _ in $(seq 1 40); do
  if docker logs "$name" 2>&1 | grep -q "Ready to process requests"; then exit 0; fi
  sleep 1
done
docker logs "$name" >&2
exit 1
