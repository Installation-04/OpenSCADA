#!/usr/bin/env bash
# Starts a throw-away SQL Server 2022 (Developer edition, Linux) for the storage tests.
# Usage: mssql-up.sh    Stop it with: docker rm -f openscada-mssql-test
#   Connection: mssql://sa:OpenScada_Test1!@127.0.0.1:11433/master (test credentials only; never expose this container)
#   Needs about 2 GB of memory. Accepting the Microsoft licence terms (ACCEPT_EULA) is the caller's responsibility.
set -euo pipefail
name=openscada-mssql-test
image="${MSSQL_TEST_IMAGE:-mcr.microsoft.com/mssql/server:2022-latest}"
docker rm -f "$name" >/dev/null 2>&1 || true
docker run -d --name "$name" -p 127.0.0.1:11433:1433 \
  -e ACCEPT_EULA=Y -e MSSQL_PID=Developer -e 'MSSQL_SA_PASSWORD=OpenScada_Test1!' \
  "$image" >/dev/null
deadline=$((SECONDS + 180))
while [ "$SECONDS" -lt "$deadline" ]; do
  if docker exec "$name" /opt/mssql-tools18/bin/sqlcmd -C -S localhost -U sa -P 'OpenScada_Test1!' -Q 'SELECT 1' >/dev/null 2>&1; then exit 0; fi
  sleep 2
done
docker logs "$name" >&2
exit 1
