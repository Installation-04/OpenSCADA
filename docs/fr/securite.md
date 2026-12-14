# Sécurité : connexion, rôles, contrôle des écritures, audit, HTTPS

> **OpenSCADA n'est pas un système de sécurité fonctionnelle ni un arrêt d'urgence.** Les connexions, les rôles et les confirmations protègent contre les erreurs et les usages non autorisés du HMI; ils ne remplacent jamais les dispositifs de sécurité câblés, les automates de sécurité ou un arrêt d'urgence.

## Deux modes

| `auth.mode`         | Comportement                                                                                                                                                                                                                            |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `none` (par défaut) | Pas de connexion. Sur une adresse locale (`127.0.0.1`, le défaut), l'utilisateur local peut tout faire. Sur toute autre adresse, le serveur est en **lecture seule** : écritures, acquittements et modifications d'écrans sont refusés. |
| `local`             | Connexion avec des utilisateurs locaux (voir plus bas). Chaque appel d'API et le WebSocket exigent une session. Les droits dépendent du rôle.                                                                                           |

```yaml
# openscada.yaml
server:
  host: 0.0.0.0
  port: 8443
  tls: { certFile: certs/server.crt, keyFile: certs/server.key } # voir « HTTPS »
auth:
  mode: local
  usersFile: data/users.json # hachages de mots de passe; à garder HORS de git (data/ est ignoré par défaut)
  sessionIdleTimeout: 8h # glissant
  sessionMaxLifetime: 24h # absolu
  allowAnonymousRead: false # true : les visiteurs peuvent regarder (viewer) sans se connecter
  secureCookies: false # true quand un proxy inverse termine le TLS
  allowInsecureHttp: false # DÉCONSEILLÉ, voir plus bas
```

**Le serveur refuse de démarrer** avec `auth.mode: local` sur une adresse non locale sans HTTPS (`server.tls`), sans `secureCookies: true` (TLS terminé par un proxy inverse) ni `allowInsecureHttp: true` : les mots de passe et les cookies de session circuleraient en clair sur le réseau.

## Utilisateurs

> En plus des utilisateurs locaux, on peut se connecter avec LDAP / Active Directory ou l'authentification unique OpenID Connect : voir [identité](identite.md).

Les utilisateurs sont dans `auth.usersFile` (par défaut `data/users.json`, créé en mode `0600`). Seuls des **hachages scrypt** (N=32768, r=8, p=1, sel aléatoire) sont stockés, jamais les mots de passe.

```bash
openscada user add    ./mon-projet alice --role admin        # demande le mot de passe (masqué)
openscada user list   ./mon-projet
openscada user role   ./mon-projet alice --role engineer
openscada user passwd ./mon-projet alice
openscada user disable|enable|remove ./mon-projet alice
echo 'longue phrase de passe' | openscada user add ./mon-projet bob --role operator --password-stdin
```

- **Les mots de passe ne sont jamais acceptés en argument** (ils apparaîtraient dans la liste des processus et l'historique du shell). On les tape à l'invite ou on les envoie par `--password-stdin`.
- Politique : 10 à 256 caractères, ne doit pas contenir le nom d'utilisateur, pas un seul caractère répété. Noms : lettres, chiffres, `_ . @ -`, 64 au plus, insensibles à la casse.
- Le CLI et un serveur en marche peuvent modifier le fichier; le serveur voit le changement à la requête suivante. Le dernier administrateur actif ne peut être ni supprimé, ni rétrogradé, ni désactivé.
- **Premier administrateur dans un conteneur** : avec `auth.mode: local` et aucun utilisateur, définir une fois `OPENSCADA_ADMIN_PASSWORD` (et au besoin `OPENSCADA_ADMIN_USER`, `admin` par défaut); le compte est créé au démarrage. Sans cela, le serveur démarre mais personne ne peut se connecter, et le journal le dit. Un mot de passe non conforme à la politique est refusé. Retirer ensuite la variable.
- Les administrateurs gèrent aussi les utilisateurs dans la WebUI (**Utilisateurs**) ou avec `GET/POST /api/v1/users`, `PATCH/DELETE /api/v1/users/<nom>`. Chacun peut changer son propre mot de passe (**Changer le mot de passe**, `POST /api/v1/auth/password`); ses autres sessions se terminent alors.

## Rôles

| Rôle       | Peut                                                                                                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------- |
| `viewer`   | Lire valeurs, alarmes, journal, historique, écrans                                                                    |
| `operator` | + acquitter les alarmes, écrire les tags (un tag peut exiger un rôle plus élevé, voir `writeRole`)                    |
| `engineer` | + modifier et supprimer des écrans (éditeur), lire les diagnostics de stockage, écrire les tags `writeRole: engineer` |
| `admin`    | + gérer les utilisateurs, lire le journal d'audit                                                                     |

Les rôles sont vérifiés **côté serveur** à chaque requête, REST comme WebSocket; l'interface ne fait que masquer ce qu'un utilisateur ne peut pas faire. Changer le rôle d'un utilisateur, le désactiver, le supprimer ou réinitialiser son mot de passe met fin à toutes ses sessions immédiatement.

## Contrôle des écritures

Toute écriture suit un seul chemin côté serveur : authentifié → rôle ≥ operator → le tag existe et est `readwrite` → rôle ≥ `writeRole` du tag → confirmation si le tag est critique → vérification stricte du type → bornes → connexion active → driver. Quel que soit le résultat, il est **audité**.

Dans les fichiers de tags :

```yaml
- name: Four/Demarrage
  type: bool
  connection: plc1
  address: DB1.DBX0.0
  access: readwrite
  writeRole: engineer # rôle minimal pour l'écrire (défaut : operator)
  confirm: true # commande critique : confirmation en deux temps
```

**La confirmation des commandes critiques** est imposée par le serveur, pas par le navigateur. La première requête sur un tag `confirm: true` reçoit `409` avec `confirmRequired` et un jeton à usage unique (valable 30 s) lié à cet utilisateur, ce tag et cette valeur. Seul le même utilisateur qui répète la même commande avec `confirmToken` l'exécute; une autre valeur, un autre utilisateur, un rejeu ou un jeton expiré sont refusés. La WebUI demande confirmation à l'opérateur et répète la requête; les widgets **Bouton de commande** et **Consigne** le font pour toi.

## Sessions et protection du navigateur

- Connexion : `POST /api/v1/auth/login` → un jeton aléatoire de 256 bits dans un cookie `openscada_session` (`__Host-openscada_session` et `Secure` en HTTPS), attributs `HttpOnly; SameSite=Strict; Path=/`. Le serveur ne garde qu'un hachage du jeton. Les sessions sont en mémoire : un redémarrage déconnecte tout le monde.
- Délai d'inactivité glissant et durée de vie absolue (voir plus haut); la déconnexion détruit la session côté serveur.
- **Limitation des tentatives** : les échecs sont comptés par (adresse du client, nom d'utilisateur) : après 5 échecs, la paire est bloquée 30 s, puis le délai double jusqu'à 15 min (`429` avec `Retry-After`); une adresse qui échoue 30 fois en 10 min est bloquée pour le reste de la fenêtre. Un mauvais nom et un mauvais mot de passe reçoivent la même réponse, avec le même temps de traitement.
- **Requêtes intersites** : les requêtes qui modifient l'état et les ouvertures de WebSocket portant un en-tête `Origin` d'un autre hôte sont refusées (`403`), en plus de `SameSite=Strict`.
- Les WebSocket sont authentifiés à l'ouverture, revérifiés quand la session se termine, et suivent les mêmes droits pour les acquittements et les écritures. Les réponses d'API portent `Cache-Control: no-store`.
- En mode `local`, un appelant non authentifié n'atteint que `/healthz`, un `/readyz` minimal, les points de connexion et les fichiers statiques de la WebUI.

## Journal d'audit

Enregistré dans la base (table `audit`, stockage SQLite) ou, sans section `storage`, dans une liste bornée en mémoire : connexions, échecs, déconnexions, changements de mot de passe, écritures (valeur et résultat), écritures refusées, demandes de confirmation, acquittements, enregistrements et suppressions d'écrans, changements d'utilisateurs, refus de droits. Chaque entrée a l'heure, l'utilisateur, l'adresse du client, l'action, la cible, le résultat et un court détail. **Les mots de passe, jetons et hachages ne sont jamais enregistrés.**

- Consultation (administrateurs) dans la WebUI (**Audit**), avec `GET /api/v1/audit?from=&to=&user=&action=&limit=` ou en CSV avec `format=csv` (les cellules pouvant s'exécuter comme formules de tableur sont neutralisées).
- Rétention : `storage.retention.audit` (défaut `730d`, `0` = illimitée).
- Si l'écriture de l'audit échoue (base indisponible), l'action a quand même lieu et l'erreur est journalisée : ce n'est pas silencieux, mais ce n'est pas « fail-closed ».
- Il n'est pas inviolable : qui contrôle le fichier de base peut le modifier. Envoie-le vers un système à écriture unique si tu en as besoin.

## HTTPS

```yaml
server:
  tls: { certFile: certs/server.crt, keyFile: certs/server.key } # PEM, relatifs au projet ou absolus
```

TLS 1.2 ou plus récent, `Strict-Transport-Security` est envoyé. Pour un certificat d'essai :

```bash
openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj "/CN=scada.local" \
  -addext "subjectAltName=DNS:scada.local,IP:192.168.1.10" \
  -keyout certs/server.key -out certs/server.crt
```

Garde la clé hors de git (ajoute `certs/` au `.gitignore`). En production, utilise un certificat de ton autorité interne ou d'une autorité publique. Le serveur ne renouvelle pas les certificats : redémarre-le après avoir remplacé les fichiers.

**Derrière un proxy inverse** (nginx, Traefik, Caddy…) : laisse le proxy terminer le TLS, mets `auth.secureCookies: true` et `server.trustProxy` (`true`, ou l'adresse/CIDR du proxy) pour que l'audit et la limitation des tentatives utilisent la vraie adresse du client et que la vérification d'`Origin` utilise `X-Forwarded-Host`. Le proxy doit écraser (et non ajouter à) `X-Forwarded-For` et relayer les ouvertures de WebSocket. Sans `trustProxy`, ces en-têtes sont ignorés : un client ne peut pas falsifier son adresse. Laisse `trustProxy` désactivé quand les clients se connectent directement.

## Testé, et non testé

Testé automatiquement : hachage et politique des mots de passe; fichier d'utilisateurs (corruption, modifications concurrentes, dernier administrateur); sessions (inactivité, durée absolue, révocation); limitation des tentatives; jetons de confirmation (usage unique, liaison, expiration, autre utilisateur); chaque rôle contre chaque point d'accès, REST et WebSocket; accès non authentifié à chaque route; refus intersites; attributs des cookies (HTTP simple et sur un vrai serveur HTTPS avec certificat auto-signé); refus au démarrage; création du premier administrateur; contenu de l'audit (aucun secret) et persistance; en-têtes de proxy inverse; les parcours dans Chromium (connexion, déconnexion, écrans viewer/operator/engineer/admin, boîte de confirmation, gestion des utilisateurs, audit, déconnexion forcée).

**Non testé / non fourni** : test d'intrusion ou revue de sécurité indépendante; Active Directory et les fournisseurs d'authentification unique commerciaux (voir [identité](identite.md) pour ce qui a été testé); authentification à deux facteurs; confirmation par deux personnes; droits par groupe de tags ou par écran (les rôles sont globaux; seuls les tags ont un `writeRole`); expiration et historique des mots de passe; verrouillage partagé entre plusieurs instances; navigateurs autres que Chromium; HTTPS avec une chaîne de certificats d'une vraie autorité; déploiements en grappe. Argon2id (le plan initial) a été remplacé par scrypt, fourni avec Node.js et sans module natif.

## Signaler une vulnérabilité

Voir [SECURITY.md](../../SECURITY.md).
