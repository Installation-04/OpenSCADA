# Identité : LDAP et SSO

Depuis le jalon 12, on peut se connecter avec un **annuaire** (LDAP / Active Directory) ou une **authentification unique OpenID Connect** (Keycloak, Entra ID, Okta, Google…) en plus des utilisateurs locaux.

```yaml
auth:
  mode: local
  providers:
    - name: corp
      type: ldap
      options:
        {
          url: 'ldaps://ldap.example.com:636',
          baseDn: 'ou=people,dc=example,dc=com',
          bindDn: 'uid=scada-reader,ou=services,dc=example,dc=com',
          bindPasswordEnv: LDAP_BIND_PASSWORD,
        }
      roleMap: { admin: [scada-admins], operator: [scada-operators], viewer: [scada-viewers] }
    - name: sso
      type: oidc
      label: SSO de l'entreprise
      options:
        {
          issuer: 'https://sso.example.com/realms/plant',
          clientId: openscada,
          clientSecretEnv: OIDC_CLIENT_SECRET,
        }
      roleMap: { admin: [scada-admins], operator: [scada-operators] }
```

- Les **groupes** de l'annuaire donnent le **rôle** (le plus élevé gagne); aucun groupe reconnu = connexion refusée.
- Les utilisateurs externes s'appellent `corp:bob`, `sso:olga` (journal d'audit et d'alarmes); un compte local n'est **jamais** masqué par l'annuaire et reste l'accès de secours.
- Les secrets viennent de **variables d'environnement**, jamais d'un fichier.
- **Testé** contre un vrai OpenLDAP et un vrai Keycloak 26; **pas** testé contre Active Directory, Entra ID, Okta ni Google.

Détails, options et limites : [guide d'identité](../docs/fr/identite.md) · [notes du jalon 12](../docs/milestones/12-identity-notifications.md). Exemple : `examples/identity`.
