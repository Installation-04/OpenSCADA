# Contribuer

Voir [`CONTRIBUTING.md`](../CONTRIBUTING.md) pour l'installation, les commandes et les règles. En résumé :

- TypeScript strict; code et API en anglais, documentation et interface en français **et** anglais.
- Des tests avec chaque changement, et une mention claire de ce qui a été testé sur du vrai matériel ou service, ou seulement en simulation.
- Le cœur reste neutre : tout ce qui est propre à un protocole, un fabricant ou un projet va dans un plugin.
- Guides : [API des plugiciels](../docs/fr/api-des-plugiciels.md) et [écrire un driver](../docs/fr/ecrire-un-driver.md).

Le plus utile : **valider un driver sur du vrai matériel** et dire ce qui a été testé; ensuite, les nouveaux drivers et intégrations listés comme « pas construits » dans la [validation](Validation). Avant une demande de fusion : `pnpm lint && pnpm build && pnpm test && pnpm docs:check`.
