#!/usr/bin/env bash
# Starts a throw-away SQL Server 2022 that forces TLS with a certificate from a private test CA.
# Usage: mssql-tls-up.sh [certs-dir]    Stop it with: docker rm -f openscada-mssql-tls
#   Connection: mssql://sa:OpenScada_Test1!@127.0.0.1:11434/master    CA certificate: <certs-dir>/ca.pem
#   (default certs-dir /tmp/openscada-mssql-tls). Test credentials only; never expose this container.
set -euo pipefail
name=openscada-mssql-tls
image="${MSSQL_TEST_IMAGE:-mcr.microsoft.com/mssql/server:2022-latest}"
dir="${1:-/tmp/openscada-mssql-tls}"
mkdir -p "$dir"
if [ ! -f "$dir/mssql.pem" ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=OpenSCADA test CA" \
    -keyout "$dir/ca.key" -out "$dir/ca.pem" >/dev/null 2>&1
  openssl req -newkey rsa:2048 -nodes -subj "/CN=localhost" -keyout "$dir/mssql.key" \
    -out "$dir/mssql.csr" >/dev/null 2>&1
  printf 'subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n' >"$dir/san.ext"
  openssl x509 -req -in "$dir/mssql.csr" -CA "$dir/ca.pem" -CAkey "$dir/ca.key" -CAcreateserial \
    -days 30 -extfile "$dir/san.ext" -out "$dir/mssql.pem" >/dev/null 2>&1
  printf '[network]\ntlscert = /certs/mssql.pem\ntlskey = /certs/mssql.key\ntlsprotocols = 1.2\nforceencryption = 1\n' >"$dir/mssql.conf"
fi
chmod a+rx "$dir"; chmod a+r "$dir"/mssql.pem "$dir"/mssql.key "$dir"/mssql.conf "$dir"/ca.pem
docker rm -f "$name" >/dev/null 2>&1 || true
docker run -d --name "$name" -p 127.0.0.1:11434:1433 -v "$dir:/certs:ro" \
  -v "$dir/mssql.conf:/var/opt/mssql/mssql.conf:ro" \
  -e ACCEPT_EULA=Y -e MSSQL_PID=Developer -e 'MSSQL_SA_PASSWORD=OpenScada_Test1!' \
  "$image" >/dev/null
deadline=$((SECONDS + 180))
while [ "$SECONDS" -lt "$deadline" ]; do
  if docker exec "$name" /opt/mssql-tools18/bin/sqlcmd -C -S localhost -U sa -P 'OpenScada_Test1!' -Q 'SELECT 1' >/dev/null 2>&1; then exit 0; fi
  sleep 2
done
docker logs "$name" >&2
exit 1
