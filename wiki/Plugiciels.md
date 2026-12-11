# Plugiciels (API v1)

Le cœur reste neutre : drivers, intégrations et fournisseurs d'identité sont des plugiciels, déclarés par un manifeste `openscada-plugin.json` (`apiVersion: 1`). Les ajouts compatibles gardent la version 1; un changement incompatible augmente la version.

- Contrats, règles et politique de versions : [`docs/fr/api-des-plugiciels.md`](../docs/fr/api-des-plugiciels.md)
- Pas à pas pour un driver : [`docs/fr/ecrire-un-driver.md`](../docs/fr/ecrire-un-driver.md)
- Un driver non validé sur du vrai matériel est marqué `experimental`; dis dans ta demande de fusion ce qui a été testé sur quoi.
