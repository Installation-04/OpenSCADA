# Démarrage rapide

Prérequis : Node.js ≥ 22 et pnpm 10 (`corepack enable`).

```bash
git clone https://github.com/Installation-04/OpenSCADA.git
cd OpenSCADA
pnpm install
pnpm demo
```

Ouvre <http://127.0.0.1:8080>. Guide complet : [`docs/fr/demarrage-rapide.md`](../docs/fr/demarrage-rapide.md).

Sans connexion (`auth.mode: none`, le défaut), le serveur refuse toute écriture s'il n'écoute pas sur `127.0.0.1`. Pour l'exposer : [sécurité](Securite).
