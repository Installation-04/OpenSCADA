# Éditeur d'écrans

OpenSCADA inclut un éditeur d'écrans dans le navigateur. Les écrans restent de simples fichiers JSON (`screens/<nom>.json`, schéma `openscada/screen/v1`) : l'éditeur lit et écrit exactement ces fichiers, qui peuvent donc toujours être relus, comparés et versionnés dans git.

## L'ouvrir

- Cliquer **✎ Éditer** dans l'en-tête, ou ouvrir `/?edit=1`.
- L'édition demande que le serveur accepte les écritures. Tant que l'authentification n'existe pas (jalon 6), le serveur n'accepte les écritures que s'il écoute sur une adresse de boucle locale (`127.0.0.1`) ; sur toute autre adresse, l'éditeur s'ouvre mais **Enregistrer est désactivé** et un avis explique pourquoi. Avec les rôles, l'enregistrement exigera le rôle `engineer`.

## Travailler dans l'éditeur

| Action                     | Comment                                                                                               |
| -------------------------- | ----------------------------------------------------------------------------------------------------- |
| Ajouter un widget          | Cliquer dessus dans la palette, ou le glisser sur le canevas                                          |
| Sélectionner               | Clic ; **Maj+clic** ajoute ou retire ; **Ctrl+A** tout ; **Échap** désélectionne                      |
| Déplacer                   | Glisser (toute la sélection bouge), ou flèches (**Maj** = 10 px)                                      |
| Redimensionner             | Glisser une poignée (sélection simple), ou saisir x / y / w / h dans les propriétés                   |
| Lier un tag, un libellé    | Panneau de propriétés ; les champs de tag se complètent avec le projet et signalent les tags inconnus |
| Aligner                    | Sélectionner deux widgets ou plus, puis les boutons d'alignement                                      |
| Dupliquer / supprimer      | **Ctrl+D** / **Suppr**                                                                                |
| Annuler / rétablir         | **Ctrl+Z** / **Ctrl+Y** (100 étapes) ; un glissement compte pour une étape                            |
| Grille                     | Aucune, 5, 10 ou 20 px d'aimantation                                                                  |
| Taille et titre de l'écran | Panneau de propriétés quand rien n'est sélectionné                                                    |
| Nouvel écran / suppression | Barre d'outils. Un nouvel écran n'existe que dans l'éditeur jusqu'à l'enregistrement                  |
| JSON brut                  | Onglet **JSON** : modifier tout le document, **Appliquer le JSON** pour revenir à la conception       |
| Enregistrer                | **Ctrl+S** ou **Enregistrer**                                                                         |

Les widgets du canevas sont les vrais widgets d'exécution avec des données en direct (l'éditeur capte les clics : on ne peut pas écrire de valeur depuis le canevas). Les changements non enregistrés sont signalés, et quitter l'éditeur, changer d'écran ou fermer l'onglet demande une confirmation.

## Ce que le serveur vérifie à l'enregistrement

`PUT /api/v1/screens/<nom>` valide le document avec le même schéma JSON et les mêmes règles que `openscada validate` et **n'écrit rien si une vérification échoue** ; l'éditeur liste tous les problèmes :

- le schéma (`openscada/screen/v1`, dimensions, géométrie des widgets, aucune propriété inconnue ; 1000 widgets au maximum) ;
- le nom dans l'URL égale `name` dans le document, et c'est un nom sûr (lettres, chiffres, `_ . -` ; jamais un chemin) ;
- les identifiants de widgets sont uniques ;
- chaque `props.tag` / `props.tags[]` existe dans le projet.

Le fichier est écrit de façon atomique (fichier temporaire puis renommage) en JSON indenté : un plantage ne peut pas laisser un écran à moitié écrit. Le serveur en marche prend le changement tout de suite : le prochain chargement de l'écran montre la nouvelle version. `DELETE /api/v1/screens/<nom>` supprime l'écran et son fichier.

## Limites (jalon 5)

- **Pas d'authentification ni d'audit par utilisateur** : les enregistrements sont journalisés comme `anonymous@<ip>`. Les rôles arrivent au jalon 6.
- **Le dernier qui écrit gagne.** Deux personnes qui modifient le même écran ne sont pas détectées ; le second enregistrement écrase le premier. Les pages d'exécution déjà ouvertes ne se rafraîchissent pas toutes seules ; elles montrent le nouvel écran au rechargement ou à la re-sélection.
- **Les écrans YAML sont en lecture seule dans l'éditeur.** Un écran défini dans un fichier `.yaml` s'affiche mais ne peut pas être enregistré depuis l'éditeur (le serveur le dit) ; il faut d'abord le convertir en JSON. Enregistrer un écran JSON réécrit le fichier avec le formatage de l'éditeur : la mise en forme faite à la main n'est pas conservée.
- Mise en page par rectangles seulement : pas de dessin libre, de bibliothèque de symboles / P&ID, de groupes, de calques, d'animations ni de scripts par widget pour l'instant. Les types de widgets sont les quatre intégrés (valeur, voyant, tendance, tableau d'alarmes) ; les widgets de plugins arrivent avec l'API de plugin de widgets.
- Non testé sur écran tactile, avec d'autres navigateurs que Chromium, ni avec des centaines de widgets en direct.
