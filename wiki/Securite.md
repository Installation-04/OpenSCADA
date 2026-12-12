# Sécurité

**OpenSCADA n'est pas un système de sécurité fonctionnelle ni un arrêt d'urgence.** Il ne doit jamais être la seule protection des personnes, des biens ou de l'environnement.

Depuis le jalon 6 :

- **Connexion locale** (`auth.mode: local`) : mots de passe hachés avec scrypt, sessions par cookie `HttpOnly; SameSite=Strict`, limitation des tentatives, déconnexion côté serveur.
- **Quatre rôles** : lecteur (`viewer`), opérateur (`operator`), ingénieur (`engineer`), administrateur (`admin`), vérifiés **côté serveur** pour le REST et le WebSocket.
- **Écritures contrôlées** : droit de l'utilisateur, `writeRole` par tag, type, bornes, et **confirmation à jeton unique** pour les commandes critiques (`confirm: true`).
- **Journal d'audit** (connexions, écritures, refus, acquittements, modifications d'écrans et d'utilisateurs), sans mots de passe ni jetons.
- **HTTPS** (`server.tls`) et refus de démarrer une connexion locale en HTTP clair hors boucle locale; protection contre les requêtes intersites.
- Secrets hors du dépôt : fichier d'utilisateurs dans `data/` (ignoré par git), clés TLS à garder hors de git.

Par défaut, la connexion est **désactivée** : le serveur n'écoute que sur `127.0.0.1` et refuse toute écriture ailleurs.

Détails, limites et ce qui n'est pas testé (pas de revue de sécurité indépendante, pas de SSO ni de double authentification) : [guide de sécurité](../docs/fr/securite.md) · [notes du jalon 6](../docs/milestones/06-security.md).

**Signalement de vulnérabilités** : voir [`SECURITY.md`](../SECURITY.md) (signalement privé via GitHub).
