# OpenSCADA sous Windows

Trois téléchargements (GitHub Releases, produits par `.github/workflows/windows.yml`) :

| Fichier                                           | Contenu                                                                                                             |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `OpenSCADA-Server-Setup-<version>.exe`            | Le serveur en **service Windows** (avec son propre Node.js). Windows 10+, x64.                                      |
| `OpenSCADA-Client-Setup-<version>.exe`            | Le **client** : une fenêtre de bureau sur un serveur (Tauri 2).                                                     |
| `OpenSCADA-Station-Setup-<version>.exe`           | **Serveur + client sur un seul PC** (hors ligne, sans Docker) : l'installateur serveur avec le client en composant. |
| `OpenSCADA-Server-Portable-win-x64-<version>.zip` | Le dossier du serveur sans installateur (`openscada.cmd start …`).                                                  |

`SHA256SUMS.txt` donne les sommes de contrôle. **Non signés** sauf mention contraire dans les notes de version (voir _Signature de code_).

> Ce n'est pas un système de sécurité : n'utilisez pas OpenSCADA pour des arrêts d'urgence ni de la sécurité fonctionnelle (voir [sécurité](securite.md)).

## Installateur serveur

- Installe dans `C:\Program Files\OpenSCADA` et enregistre le service **OpenSCADA** (démarrage automatique, redémarrage après échec à 10 s / 30 s / 60 s, compte `NT AUTHORITY\LocalService`).
- Tout ce qui vous appartient est dans `C:\ProgramData\OpenSCADA` : `project\` (configuration, écrans), `data\` (base, fichier des utilisateurs), `logs\` (journaux du service, avec rotation). **Une mise à jour ou une désinstallation ne l'écrase ni ne le supprime jamais.** Un projet de départ (la démo simulée, connexion activée) n'est copié que si `project\` n'existe pas encore.
- L'assistant demande le **port** (défaut 8080) et si le serveur doit **écouter sur le réseau** (défaut : ce PC seulement), avec une **règle de pare-feu** optionnelle. L'accès réseau avec `auth.mode: local` exige HTTPS : tant que `server.tls` (ou un proxy TLS avec `auth.secureCookies: true`) n'est pas configuré dans le projet, le service refuse de démarrer et en donne la raison dans son journal. Mêmes options que dans [Docker → HTTPS](docker.md).
- Après l'installation, créez le premier administrateur : **menu Démarrer → OpenSCADA → Create administrator** (le mot de passe se tape dans la fenêtre; l'installateur ne le stocke jamais), puis ouvrez <http://127.0.0.1:8080>.
- Ligne de commande : `"C:\Program Files\OpenSCADA\openscada.cmd" validate "%ProgramData%\OpenSCADA\project"`, `… user add …`, `… db backup …`.
- Installation silencieuse : `OpenSCADA-Server-Setup-x.y.z.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /PORT=8080 /NETWORK=0 /FIREWALL=0 /DIR="D:\OpenSCADA"`. Mise à jour = lancer l'installateur plus récent par-dessus l'ancien (il arrête le service, remplace les fichiers, le redémarre et garde vos choix de port).
- Contrôle du service : `services.msc`, ou `"C:\Program Files\OpenSCADA\openscada-service.exe" stop|start|restart` (WinSW, licence MIT, inclus).
- Sauvegardez `%ProgramData%\OpenSCADA\project` et `data` (`openscada db backup` donne une copie cohérente de la base en marche).

## Client

`OpenSCADA Client.exe` affiche la liste des serveurs enregistrés (vérifie qu'ils répondent, puis les ouvre). Aucune logique de procédé à l'intérieur.

```
"OpenSCADA Client.exe" --server https://scada.example.com           # directement sur un serveur
"OpenSCADA Client.exe" --server https://scada.example.com --kiosk   # plein écran, sans menu
```

Ctrl+L = changer de serveur, F5 = recharger, F11 = plein écran. Pour un poste kiosque, placez un raccourci avec `--kiosk` dans le dossier Démarrage (`shell:startup`). Les pages venant d'un serveur n'ont **aucun accès** à l'application. Une adresse `http://` envoie les mots de passe en clair : utilisez HTTPS hors d'un réseau de confiance.

Il faut **WebView2** (inclus dans Windows 11 et les Windows 10 récents). L'installateur télécharge le programme d'amorçage de WebView2 s'il manque, ce qui demande un accès Internet : sur un poste qui n'en a jamais, installez d'abord le Runtime WebView2 (installateur hors ligne de Microsoft). Le repli Electron du plan n'a pas été construit.

## Station (serveur + client sur un PC)

Lancez l'installateur « station » : le serveur (à l'écoute de ce PC seulement, SQLite, sans Docker, sans Internet hormis WebView2) et le client. Créez l'administrateur, démarrez **OpenSCADA Client** et ajoutez `http://127.0.0.1:8080`.

## Signature de code

SmartScreen avertit pour les installateurs non signés. La CI signe les installateurs (serveur, station, client) avec `signtool` **seulement si** les secrets du dépôt `WINDOWS_SIGN_PFX_BASE64` (certificat de signature en base64) et `WINDOWS_SIGN_PFX_PASSWORD` existent; aucun certificat ni mot de passe n'est stocké dans le dépôt. Les fichiers à l'intérieur des installateurs (exe du service, `node.exe`) ne sont pas signés séparément. Tant qu'aucun certificat n'est configuré, les versions sont non signées et étiquetées comme telles. Un service de signature infonuagique peut remplacer `packaging/windows/sign.ps1`.

## Testé / non testé

La CI (`windows-latest`, image Windows Server) tourne à chaque PR pertinente : construction du serveur (sommes de Node.js et de WinSW épinglées), compilation des deux installateurs, puis **installation silencieuse → service en cours sous LocalService → WebUI servie → connexion imposée → administrateur créé en ligne de commande et capable de se connecter (le compte du service lit les fichiers) → mise à jour par-dessus l'installation existante qui garde le projet, le fichier témoin et les utilisateurs → journaux écrits → désinstallation qui retire le service et les fichiers du programme mais garde ProgramData**. L'installateur du client est installé en silence, refuse un `--server` invalide (code de sortie 2), et sa fenêtre reste ouverte 15 s. L'arborescence du serveur (dépendances aplaties, projet de départ, dossier de données) a aussi été exécutée sous Linux.

**Non testé** : l'étape de signature (pas de certificat), un vrai automate ou port série depuis le service (dont les ports `COM` Modbus RTU sous `LocalService`), l'accès réseau en HTTPS depuis un autre PC, le client contre un serveur réel (on vérifie seulement que la fenêtre reste ouverte; aucun contrôle automatique de son contenu), le mode kiosque, le téléchargement de WebView2, Windows 10 (image de CI seulement), Windows ARM64, un déploiement par domaine ou stratégie de groupe, l'empaquetage MSI, l'icône d'état de la zone de notification du plan (non construite), les mises à jour automatiques (non construites) et la Release GitHub publiée (créée en brouillon, sur étiquette de version seulement).
