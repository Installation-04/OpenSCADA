# Tags, expressions et alarmes

Version française résumée; la version anglaise ([tags-and-alarms.md](../en/tags-and-alarms.md)) contient tous les tableaux de référence.

## Tags (`tags/*.yaml`)

Champs principaux : `name` (hiérarchique avec `/`), `connection`, `address`, `type`, `unit`, `scan` (défaut 1 s, minimum 50 ms), `range`, `access`, `writeRole` (rôle minimal pour écrire, défaut `operator`), `confirm` (commande critique : confirmation en deux temps imposée par le serveur, voir [sécurité](securite.md)), `deadband`, `groups`.

- **Qualité** : `good`, `uncertain`, `bad`, `stale` avec une raison. Hors `range` → `uncertain`; sans mise à jour pendant 3 périodes de scrutation → `stale`.
- **Mise à l'échelle** : `scaling: { rawMin, rawMax, engMin, engMax, clamp }` convertit linéairement la valeur brute en unités d'ingénierie. Avec une échelle, `type` est le type **brut**; la valeur publiée est un nombre à virgule. Les écritures sont reconverties (arrondies pour les types entiers) et refusées si le résultat ne rentre pas dans le type brut.
- **Bande morte** : `deadband: { abs: 0.2 }` ou `{ pct: 1 }` (pourcentage de l'étendue; exige `range`). Un changement de qualité passe toujours.
- **Tags internes** : sans `connection`, avec `initial`.

## Tags calculés

```yaml
- name: Tank1/Volume
  type: float64
  expression: '{Tank1/Level} * 0.5'
```

Les tags se citent entre accolades. Le tag est en lecture seule et se recalcule quand une entrée change; les références circulaires sont refusées au chargement. Opérateurs, fonctions (`min`, `max`, `avg`, `round`, `clamp`, `prev({Tag})`, `isbad({Tag})`…) : voir la version anglaise. **La qualité se propage** : le résultat prend la pire qualité des tags réellement utilisés; une entrée mauvaise, une division par zéro ou une erreur de type donnent une valeur `bad`, jamais un nombre faux en silence. Pas de `eval` : un interpréteur dédié, sans accès à la machine.

## Import CSV

```bash
openscada import-tags tags.csv --connection plc1 --out projet/tags/plc1.yaml
openscada import-tags export.csv --profile studio5000 --connection plc1 --out projet/tags/logix.yaml
```

Profils : `generic` et `studio5000` (**expérimental** : écrit d'après le format documenté et testé seulement sur des fichiers synthétiques, pas sur de vrais exports). Seuls les tags atomiques sont importés; structures, tableaux, alias et tags `ExternalAccess := None` sont ignorés avec un avertissement. Relis toujours le YAML produit, puis lance `openscada validate`.

## Alarmes (`alarms/*.yaml`)

Types : `limit`, `state`, `deviation`, `rate`, `quality`, `expression`; paramètres communs : `priority` (`critical`, `high`, `medium`, `low`, `advisory`), `group`, `onDelay`, `offDelay`, `hysteresis`, `ackRequired`, `escalate`.

États (inspirés de l'ISA-18.2) : `normal` → `active_unack` → `active_ack` → `normal`; si la condition disparaît avant l'acquittement, l'alarme passe à `rtn_unack` et reste affichée jusqu'à l'acquittement.

- Une donnée mauvaise ou périmée ne déclenche ni ne rétablit jamais une alarme de limite (l'état est conservé) : utilise une alarme `quality`.
- **Première alarme (first-out)** : la première alarme d'un `group` qui s'active alors que le groupe n'avait aucune alarme active est marquée.
- **Escalade** : sans acquittement après `after`, un événement `escalate` est journalisé et publié; les [intégrations de notification](notifications.md) le livrent par webhook, courriel ou Telegram.
- **Journal** : activation, acquittement (utilisateur, commentaire), retour, escalade. Avec une section `storage`, le journal et l'état des alarmes sont **persistés** (voir [stockage](stockage.md)); sans elle, ils restent en mémoire (10 000 derniers événements, perdus au redémarrage). Export CSV protégé contre l'injection de formules.

L'acquittement exige le rôle `operator` (403 sinon) et est inscrit avec le nom de l'utilisateur; sans connexion, il est refusé sur une adresse non locale, comme les écritures. Voir [sécurité](securite.md).
