# FAQ

**Est-ce utilisable aujourd'hui ?** C'est une version candidate (1.0.0-rc.1). Pour essayer, évaluer et préparer un projet, oui. Pour un vrai procédé, seulement après tes propres essais de réception : **aucun driver n'a été validé sur du vrai matériel**. Voir [Validation](Validation).

**Quels automates sont supportés ?** Modbus TCP/RTU, OPC UA, Siemens S7, EtherNet/IP (Logix), IEC 104, Mitsubishi MC/SLMP, Omron FINS, MQTT et Sparkplug B, tous `experimental`. Omron BACnet/IP et DNP3 ne sont pas construits. Voir [Drivers](Drivers).

**Est-ce un système de sécurité ?** Non. OpenSCADA n'est ni un système de sécurité fonctionnelle ni un arrêt d'urgence. Voir [Sécurité](Securite).

**Comment protéger l'accès ?** Active `auth.mode: local` (rôles viewer, operator, engineer, admin) et HTTPS; LDAP et OpenID Connect sont disponibles. Sans connexion, le serveur refuse toute écriture hors de `127.0.0.1`.

**Où sont les secrets ?** Dans l'environnement (options `…Env`), jamais dans les fichiers du projet.

**Les installateurs Windows sont-ils signés ?** Non, tant qu'aucun certificat n'est configuré; voir [Windows](Windows) et [`RELEASING.md`](../RELEASING.md).

**Pourquoi Apache-2.0 ?** Concession de brevets explicite, adaptée à un usage industriel et à des contributeurs variés.

**Y a-t-il un conflit de nom ?** Un projet plus ancien porte un nom très proche; voir la section 0 de l'architecture.
