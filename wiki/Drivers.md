# Drivers : Modbus et OPC UA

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
