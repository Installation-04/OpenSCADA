# Drivers : Modbus, OPC UA, Siemens S7 et EtherNet/IP

Depuis le jalon 4, OpenSCADA parle **Modbus TCP**, **Modbus RTU** (série ou via passerelle) et **OPC UA**. Chaque connexion tourne par défaut dans **son propre worker thread** : un driver qui plante ou se bloque ne fait pas tomber le serveur.

```yaml
# connections/plc.yaml
schema: openscada/connection/v1
name: plc
driver: opcua
options:
  endpoint: opc.tcp://192.168.1.10:4840
  securityMode: SignAndEncrypt
  securityPolicy: Basic256Sha256
  auth: { type: username, username: scada, passwordEnv: OPCUA_PLC_PASSWORD }
```

- Le mot de passe OPC UA vient d'une **variable d'environnement**, jamais d'un fichier.
- `openscada browse <projet> <connexion>` liste les nœuds OPC UA pour copier les adresses.
- Les options sont validées au démarrage, avec la ligne fautive.
- Un modèle de projet est dans `examples/field-devices`.

**Honnêteté** : les drivers sont testés contre des serveurs Modbus et OPC UA de test (dont des implémentations indépendantes), **pas contre de vrais automates** — ils restent _expérimentaux_. Détails et limites : [guide des drivers](../docs/fr/drivers.md) · [notes du jalon 4](../docs/milestones/04-drivers.md).

## Siemens S7 et EtherNet/IP (jalon 11)

```yaml
driver: s7 # options: { host: 192.168.0.10, rack: 0, slot: 1 }   adresses: DB1.DBD0, DB1.DBX4.0, MW2
driver: ethernet-ip # options: { host: 192.168.0.20, slot: 0 }            adresses: Line_Speed, Counts[3]
```

- **S7** : S7-1200/1500 → PUT/GET autorisé et bloc de données non optimisé; pas de S7CommPlus ni de TLS.
- **EtherNet/IP** : tags symboliques Logix, messagerie non connectée; pas d'UDT, pas de navigation; `route: false` pour un Micro800.
- Testés **uniquement contre des serveurs logiciels** (python-snap7, cpppo), aucun vrai automate — _expérimentaux_. Détails : [guide des drivers](../docs/fr/drivers.md) · [jalon 11](../docs/milestones/11-industrial.md).
