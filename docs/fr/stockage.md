# Stockage, historique et journal d'alarmes

OpenSCADA persiste ses données dans une **base SQLite en mode WAL** (un seul fichier, aucun serveur à installer). Sans section `storage`, tout reste en mémoire et se perd au redémarrage, comme aux premiers jalons.

## Activer

```yaml
# openscada.yaml
storage:
  driver: sqlite
  path: data/openscada.db # relatif au dossier du projet (ou absolu)
  retention: { history: 365d, journal: 730d } # 0 = conserver sans limite
```

Indiquer les tags à enregistrer :

```yaml
tags:
  - { name: Tank1/Level, ..., history: true } # chaque changement publié (après bande morte)
  - { name: Tank1/Flow, ..., history: { mode: interval, every: 5s } } # un échantillon par 5 s
```

`mode: change` enregistre chaque changement (utiliser une bande morte pour limiter le volume); `mode: interval` enregistre un échantillon à cadence fixe. Les deux enregistrent immédiatement les changements de qualité. Tags numériques et booléens seulement. Les durées acceptent `ms`, `s`, `m`, `h`, `d`.

## Ce qui est conservé

| Donnée                    | Écriture                                | Après un redémarrage                                                                |
| ------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------- |
| Journal d'alarmes         | chaque événement, immédiatement         | complet; les identifiants d'événements continuent                                   |
| État des alarmes          | chaque changement d'état, immédiatement | les alarmes actives/non acquittées le restent; les minuteries d'escalade reprennent |
| Échantillons d'historique | par lots, écriture chaque seconde       | complet, sauf, après un arrêt brutal, la dernière seconde environ                   |

Si la condition d'une alarme a disparu pendant l'arrêt, l'alarme retourne à la première évaluation et le retour est journalisé à la nouvelle heure. Si la base devient indisponible, les échantillons attendent dans une file bornée (100 000) et sont écrits dans l'ordre au retour; au-delà, les plus anciens sont abandonnés et comptés (`dropped` dans `/api/v1/storage`).

## REST

- `GET /api/v1/history?tag=<nom>&from=<ISO|epoch ms>&to=…&maxPoints=1000[&format=csv]` — échantillons bruts (plus le niveau en vigueur avant `from`), ou moyennes par intervalle avec `min`/`max` quand la plage contient plus de `maxPoints` échantillons. Fenêtre par défaut : la dernière heure.
- `GET /api/v1/storage` — pilote, taille du fichier, nombre de lignes, échantillons en file/abandonnés, dernière erreur.
- `GET /api/v1/alarms/journal` lit désormais le journal persistant.

## Maintenance

```
openscada db info   <dossierProjet>              # taille et nombre de lignes
openscada db backup <dossierProjet> <dest.db>    # copie cohérente, sans arrêter le serveur
```

Sauvegarder le fichier `.db` (pas les fichiers `-wal` / `-shm` pendant que le serveur tourne : utiliser `db backup`). La rétention supprime les anciennes lignes chaque heure; SQLite réutilise l'espace libéré sans réduire le fichier.

## Limites à connaître

- `synchronous=NORMAL` : un plantage du système ou une coupure de courant peut perdre les derniers commits (la base reste cohérente). Un plantage de l'application ne perd rien de ce qui a été validé.
- Un seul processus serveur par fichier de base.
- Pas encore testé en charge sur de très grosses bases; à prévoir avant d'historiser des dizaines de milliers de tags à haute cadence.
- Les consignes écrites et les tags internes ne sont pas encore restaurés au démarrage.
