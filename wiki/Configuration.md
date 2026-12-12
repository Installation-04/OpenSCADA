# Configuration

Un projet est un dossier de fichiers YAML/JSON validés par JSON Schema : `openscada.yaml`, `connections/`, `tags/`, `alarms/`, `screens/`, `integrations/`. `openscada validate <projet>` nomme le fichier, la ligne et l'option de chaque erreur.

La [référence de configuration](../docs/fr/reference-de-configuration.md) est générée à partir des schémas : elle est toujours à jour. Les secrets (mots de passe, jetons) ne s'écrivent **jamais** dans les fichiers : une option `…Env` donne le nom d'une variable d'environnement.
