#!/usr/bin/env bash
# Starts a throw-away OpenLDAP (osixia/openldap) with the test directory of seed.ldif, for the
# LDAP provider tests. Usage: ldap-up.sh [ca-output-file]    Stop it with: docker rm -f openscada-ldap-test
#   LDAP:  ldap://127.0.0.1:3389   LDAPS: ldaps://localhost:3636   base: dc=plant,dc=test
# The service account is uid=reader,ou=people,dc=plant,dc=test (password reader-pw).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
ca_out="${1:-}"
name=openscada-ldap-test
image="${LDAP_TEST_IMAGE:-osixia/openldap:1.5.0}"
docker rm -f "$name" >/dev/null 2>&1 || true
# The certificates bundled in the image have expired: make a short-lived CA and server certificate.
certs="$(mktemp -d)"
openssl req -x509 -newkey rsa:2048 -nodes -days 3 -subj "/CN=OpenSCADA test CA" \
  -keyout "$certs/ca.key" -out "$certs/ca.crt" >/dev/null 2>&1
openssl req -newkey rsa:2048 -nodes -subj "/CN=localhost" -keyout "$certs/ldap.key" -out "$certs/ldap.csr" >/dev/null 2>&1
printf 'subjectAltName=DNS:localhost\nextendedKeyUsage=serverAuth\n' > "$certs/ext.cnf"
openssl x509 -req -in "$certs/ldap.csr" -CA "$certs/ca.crt" -CAkey "$certs/ca.key" -CAcreateserial \
  -days 3 -extfile "$certs/ext.cnf" -out "$certs/ldap.crt" >/dev/null 2>&1
openssl dhparam -out "$certs/dhparam.pem" 2048 >/dev/null 2>&1
chmod 644 "$certs"/*
[ -n "${ca_out:-}" ] && cp "$certs/ca.crt" "$ca_out"
docker run -d --name "$name" --hostname localhost \
  -v "$certs:/container/service/slapd/assets/certs" \
  -e LDAP_TLS_CRT_FILENAME=ldap.crt -e LDAP_TLS_KEY_FILENAME=ldap.key -e LDAP_TLS_CA_CRT_FILENAME=ca.crt \
  -e LDAP_TLS_DH_PARAM_FILENAME=dhparam.pem -e LDAP_TLS_VERIFY_CLIENT=never \
  -p 127.0.0.1:3389:389 -p 127.0.0.1:3636:636 \
  -e LDAP_ORGANISATION=Plant -e LDAP_DOMAIN=plant.test -e LDAP_ADMIN_PASSWORD=admin-secret \
  "$image" >/dev/null
admin=(-x -H ldap://localhost -D cn=admin,dc=plant,dc=test -w admin-secret)
for _ in $(seq 1 60); do
  docker exec "$name" ldapsearch "${admin[@]}" -b dc=plant,dc=test -s base >/dev/null 2>&1 && break
  sleep 1
done
# memberOf overlay, so that group membership is a plain attribute of the user
docker exec -i "$name" ldapadd -Y EXTERNAL -H ldapi:/// >/dev/null <<'LDIF'
dn: cn=module,cn=config
objectClass: olcModuleList
cn: module
olcModulePath: /usr/lib/ldap
olcModuleLoad: memberof.so

LDIF
docker exec -i "$name" ldapadd -Y EXTERNAL -H ldapi:/// >/dev/null <<'LDIF'
dn: olcOverlay={0}memberof,olcDatabase={1}mdb,cn=config
objectClass: olcConfig
objectClass: olcMemberOf
objectClass: olcOverlayConfig
olcOverlay: {0}memberof
olcMemberOfRefInt: TRUE
olcMemberOfGroupOC: groupOfNames
olcMemberOfMemberAD: member
olcMemberOfMemberOfAD: memberOf
LDIF
# only the user and the service account may read entries (the server default hides them from everyone else)
docker exec -i "$name" ldapmodify -Y EXTERNAL -H ldapi:/// >/dev/null <<'LDIF'
dn: olcDatabase={1}mdb,cn=config
changetype: modify
replace: olcAccess
olcAccess: {0}to attrs=userPassword,shadowLastChange by self write by dn="cn=admin,dc=plant,dc=test" write by anonymous auth by * none
olcAccess: {1}to * by self read by dn.exact="uid=reader,ou=people,dc=plant,dc=test" read by dn="cn=admin,dc=plant,dc=test" write by * none
LDIF
docker cp "$here/seed.ldif" "$name:/tmp/seed.ldif"
docker exec "$name" ldapadd "${admin[@]}" -f /tmp/seed.ldif >/dev/null
rm -f "$certs/ca.key" || true
echo "OpenLDAP ready: ldap://127.0.0.1:3389  ldaps://localhost:3636"
