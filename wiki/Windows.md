# Windows

Trois installateurs, produits par la CI à chaque version : **serveur** (service Windows, avec son propre Node.js), **client** (fenêtre Tauri 2 vers un serveur) et **station** (serveur + client sur un seul PC, hors ligne).

- La configuration et les données vivent dans `C:\ProgramData\OpenSCADA` : une mise à jour ou une désinstallation n'y touche jamais.
- Le premier administrateur se crée depuis le menu Démarrer (mot de passe tapé dans la fenêtre, jamais stocké par l'installateur).
- Installation silencieuse : `/VERYSILENT /PORT=8080 /NETWORK=0`.
- Les fichiers sont **non signés** tant qu'aucun certificat de signature n'est configuré dans les secrets du dépôt.

Détails, options, testé / non testé : [guide Windows](../docs/fr/windows.md) · [notes du jalon 8](../docs/milestones/08-windows.md).
