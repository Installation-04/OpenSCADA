# Éditeur d'écrans

Depuis le jalon 5, on construit ses écrans **directement dans le navigateur** : bouton **✎ Éditer** dans l'en-tête (ou `/?edit=1`).

- Palette de widgets (clic ou glisser-déposer), déplacement et redimensionnement à la souris, aimantation à la grille, flèches, alignement, duplication, **annuler / rétablir**.
- Panneau de propriétés : géométrie, tag (avec complétion et avertissement si le tag n'existe pas), libellé, unité, etc.
- Onglet **JSON** pour modifier le document brut.
- À l'enregistrement, le serveur **valide tout** (schéma, identifiants uniques, tags connus) et n'écrit rien en cas d'erreur ; le fichier `screens/<nom>.json` est écrit de façon atomique. Les écrans restent des fichiers texte versionnables dans git.

**Sécurité et limites** : tant que l'authentification n'existe pas (jalon 6), l'enregistrement n'est permis que si le serveur écoute sur `127.0.0.1` ; ailleurs, l'éditeur est en lecture seule. Pas de détection de conflits (le dernier qui écrit gagne), écrans YAML en lecture seule, quatre widgets intégrés seulement.

Détails : [guide de l'éditeur](../docs/fr/editeur-decrans.md) · [notes du jalon 5](../docs/milestones/05-screen-editor.md).
