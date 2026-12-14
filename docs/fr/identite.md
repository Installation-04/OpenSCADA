# Identité : LDAP, Active Directory et authentification unique (OpenID Connect)

Les utilisateurs locaux (voir [sécurité](securite.md)) fonctionnent toujours. En plus, `auth.providers` permet de se connecter avec un **annuaire d'entreprise** (LDAP / Active Directory) ou un **fournisseur d'authentification unique** (Keycloak, Microsoft Entra ID, Okta, Google…). OpenSCADA ne conserve jamais leurs mots de passe et ne choisit jamais leur rôle : **tu associes des groupes de l'annuaire à des rôles**.

Un projet à adapter est dans [`examples/identity`](../../examples/identity). Tous les secrets restent dans des variables d'environnement (`bindPasswordEnv`, `clientSecretEnv`) : la configuration n'a aucun champ de mot de passe.

```yaml
auth:
  mode: local # les fournisseurs exigent mode: local (HTTPS requis, comme pour tout mot de passe)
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

## Comptes et rôles

- **Noms** : un utilisateur de l'annuaire apparaît sous la forme `<fournisseur>:<nom>` (ex. `corp:bob`) dans les sessions, le journal d'alarmes et le journal d'audit : impossible de le confondre avec un compte local.
- **Rôle** = le rôle le plus élevé dont la liste de groupes contient un des groupes de l'utilisateur (insensible à la casse, correspondance exacte; nom de groupe ou DN complet en LDAP). Aucun groupe reconnu : connexion refusée (`403`, journalisée « no role »), sauf si le fournisseur a un `defaultRole`.
- **Les comptes locaux gagnent** : un nom qui existe localement n'est vérifié que localement. Une entrée d'annuaire ne peut ni masquer ni usurper un administrateur local, et les comptes locaux restent ton accès de secours quand l'annuaire est en panne.
- **Sessions** : même durée que pour les utilisateurs locaux. Un changement de rôle dans l'annuaire s'applique à la connexion suivante. Un compte externe ne peut pas changer son mot de passe ici.
- **Limitation** : les échecs sont comptés comme pour les comptes locaux (blocage progressif). Si l'annuaire ne répond pas, la connexion renvoie `503 Identity provider unavailable` (pas « mauvais mot de passe») et c'est journalisé; les utilisateurs locaux ne sont pas touchés.

## LDAP / Active Directory (`type: ldap`)

OpenSCADA trouve l'utilisateur avec un **compte de service** en lecture seule, puis vérifie le mot de passe en se liant **comme l'utilisateur** sur une connexion distincte. La valeur injectée dans le filtre est échappée (RFC 4515), un mot de passe vide est refusé avant d'atteindre le serveur (ce serait un « bind non authentifié ») et un filtre qui retourne plusieurs entrées refuse la connexion.

| Option                                             | Défaut                                                      | Sens                                                                                                  |
| -------------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `url`                                              | –                                                           | `ldaps://hôte:636`, ou `ldap://hôte:389` avec `startTls: true`                                        |
| `startTls`, `caFile`                               | false / CA du système                                       | TLS. `caFile` = bundle PEM de l'AC (relatif au projet). `rejectUnauthorized: false` : tests seulement |
| `bindDn`                                           | – (anonyme)                                                 | Compte de service. La plupart des annuaires cachent leurs entrées aux recherches anonymes             |
| `bindPasswordEnv`                                  | –                                                           | Variable d'environnement qui contient son mot de passe                                                |
| `baseDn`                                           | –                                                           | Où chercher les utilisateurs                                                                          |
| `userFilter`                                       | `(&(objectClass=person)(uid={username}))`                   | AD : `(&(objectCategory=person)(sAMAccountName={username}))`                                          |
| `usernameAttribute`                                | `uid`                                                       | AD : `sAMAccountName`                                                                                 |
| `groupSource`                                      | `memberOf`                                                  | `memberOf` (attribut de l'utilisateur) ou `search` (chercher les groupes)                             |
| `groupBaseDn`, `groupFilter`, `groupNameAttribute` | base DN, `(&(objectClass=groupOfNames)(member={dn}))`, `cn` | Pour `groupSource: search`                                                                            |
| `timeoutMs`                                        | 5000                                                        | Par opération                                                                                         |

Les groupes sont comparés par leur DN complet **et** par leur premier RDN (`cn=scada-admins,ou=groups,…` correspond à `scada-admins` ou au DN entier). Une URL `ldap://` simple écrit un avertissement : les mots de passe circuleraient en clair. Si seul l'utilisateur peut lire son propre `memberOf`, OpenSCADA le redemande sur la connexion de l'utilisateur.

## OpenID Connect (`type: oidc`)

Flux « authorization code » avec **PKCE (S256)**, `state` et `nonce`. Le navigateur va chez le fournisseur et revient à `/api/v1/auth/oidc/<nom>/callback` : enregistre cette URL comme URI de redirection chez le fournisseur (`redirectUri` si un proxy change l'adresse publique). La page de connexion affiche un bouton « Se connecter avec … » par fournisseur.

| Option                        | Défaut                 | Sens                                                                                                              |
| ----------------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `issuer`                      | –                      | URL de l'émetteur : la découverte est lue à `<issuer>/.well-known/openid-configuration`; `https://` obligatoire   |
| `clientId`, `clientSecretEnv` | –                      | Client confidentiel (secret par variable d'environnement); sans secret = client public                            |
| `scopes`                      | `openid profile email` | Ajoute le scope dont ton fournisseur a besoin pour fournir les groupes                                            |
| `usernameClaim`               | `preferred_username`   | Retombe sur le sujet (`sub`)                                                                                      |
| `groupsClaim`                 | `groups`               | Un chemin pointé marche : `realm_access.roles`. Entra ID : `groups` (identifiants d'objet) ou rôles d'application |
| `userinfo`                    | false                  | Lit aussi les revendications du point `userinfo` (son sujet doit correspondre)                                    |
| `redirectUri`                 | l'URL de ce serveur    | Si le fournisseur en a une autre d'enregistrée                                                                    |
| `allowInsecureHttp`           | false                  | **Développement seulement** : accepte un émetteur `http://`                                                       |

Le jeton d'identité est vérifié : signature (clés du fournisseur par JWKS; algorithmes asymétriques seulement, jamais `none` ni HS*), émetteur, audience, expiration, `nonce` et sujet. La connexion ne se termine que dans le navigateur qui l'a démarrée (un cookie de courte durée porte le `state`), les codes sont à usage unique et 500 connexions au plus peuvent être en cours. La session chez le fournisseur n'est **pas** fermée quand tu te déconnectes d'OpenSCADA (pas de déconnexion RP-initiated).

Les appels sortants utilisent le magasin de certificats du système : pour une AC privée, définis `NODE_EXTRA_CA_CERTS`.

## RADIUS (`type: radius`) — expérimental

Connexion par mot de passe contre un serveur RADIUS (FreeRADIUS, Windows NPS, un équipement réseau) : **PAP sur UDP**, RFC 2865, avec un Message-Authenticator dans chaque requête (RFC 3579). Access-Accept = valide; les **groupes** viennent d'un attribut de réponse (une valeur par groupe) et sont associés aux rôles par `roleMap`, comme pour LDAP.

```yaml
- name: radius
  type: radius
  options: { host: radius.example.com, secretEnv: RADIUS_SECRET, groupAttribute: Filter-Id }
  roleMap: { admin: [scada-admins], operator: [scada-operators] }
```

| Option                 | Défaut                   | Signification                                                                                                             |
| ---------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `host`, `port`         | – / 1812                 | Le serveur (un seul; pas de bascule)                                                                                      |
| `secretEnv`            | –                        | Variable d'environnement contenant le **secret partagé** (jamais dans un fichier)                                         |
| `groupAttribute`       | `Filter-Id`              | `Filter-Id`, `Class` ou `Reply-Message`; le serveur doit envoyer une valeur par groupe                                    |
| `timeoutMs`, `retries` | 3000 / 2                 | Attente par essai et essais supplémentaires. Gardez `timeoutMs` au-dessus du délai de rejet du serveur (FreeRADIUS : 1 s) |
| `nasIdentifier`        | `openscada-<nom d'hôte>` | Envoyé comme NAS-Identifier                                                                                               |

Les réponses sont authentifiées (Response Authenticator, et Message-Authenticator quand il est présent) : un datagramme qui échoue à la vérification est **ignoré**, donc un faussaire ne peut pas terminer une connexion avec un faux Reject ou Accept. Un serveur qui ne répond pas est une panne (`503`, les comptes locaux fonctionnent toujours), pas un mauvais mot de passe. **Sécurité** : PAP ne cache le mot de passe qu'avec le secret partagé (basé sur MD5, faible aujourd'hui) : à utiliser sur un réseau de confiance ou dans un tunnel VPN/IPsec/RadSec (RadSec/TLS n'est pas supporté); un avertissement est journalisé. **Non supporté** : Access-Challenge (invites à deux facteurs, EAP, MS-CHAP), comptabilité RADIUS, attributs de groupe propres à un fabricant, plusieurs serveurs.

## Ce qui a été testé — et ce qui ne l'a pas été

Testé automatiquement : **un vrai FreeRADIUS 3.2** (connexion, groupes depuis Filter-Id et Class, mauvais mot de passe, utilisateur inconnu, mauvais secret partagé = panne, à travers tout le serveur avec les rôles et un 503 en cas de panne), plus un faux serveur scénarisé pour les Reject/Accept falsifiés, les paquets parasites, le Challenge et les reprises, et l'encodage du mot de passe PAP contre un calcul indépendant en Python; **un vrai OpenLDAP** (osixia/openldap 1.5.0, avec le overlay memberOf et des ACL restrictives) : connexion, groupes par `memberOf` et par recherche, mots de passe faux ou vides, tentatives d'injection de filtre, filtres ambigus, échec de recherche anonyme, mauvais compte de service, `ldaps://` et StartTLS avec une AC privée (de confiance, inconnue, mauvais nom d'hôte); **un vrai Keycloak 26** (connexion dans le navigateur par son formulaire HTML, mapper de groupes, userinfo, mauvais mot de passe, PKCE qui ne correspond pas, mauvais secret client, URI de redirection non enregistrée); un fournisseur OpenID simulé pour les cas d'attaque (mauvais nonce, audience, émetteur, expiration, clé étrangère, faux jetons HS256 et `alg: none`, rejeu); et l'ensemble à travers le serveur (rôles, audit, masquage, limitation, panne, CSRF de connexion, rejeu, sans accès).

**Non testé** : Active Directory lui-même (seulement OpenLDAP : `sAMAccountName`, groupes imbriqués et références non testés), Microsoft Entra ID, Okta, Google et autres fournisseurs OpenID, LDAP avec certificats clients, plusieurs serveurs LDAP ou bascule, SAML, RADIUS (comptabilité, EAP, RadSec), jetons de rafraîchissement ou fin de session côté fournisseur, un annuaire avec des milliers de groupes, le bouton de connexion dans un vrai navigateur (la logique de la page est construite et typée; la suite E2E ne passe pas par un fournisseur).
