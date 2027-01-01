# ip-intel : type d'une IP (résidentiel / datacenter / mobile)

Module autonome, sans nouvelle dépendance. Il n'est branché nulle part : rien ne change tant qu'un autre module ne l'importe pas.

```ts
@Module({ imports: [IpIntelModule] })
// ...
await ipIntel.refresh(); // télécharge les bases absentes ou périmées (à planifier)
const info = await ipIntel.lookup('1.2.3.4');
// { type: 'datacenter', confidence: 'high', reason: 'provider_range', provider: 'AWS', asn, country, org, lists: [] }
```

## Décision (première règle qui répond)

| Règle | Type | Confiance |
|---|---|---|
| `overrides.csv` (`AS123,mobile` ou `1.2.3.0/24,datacenter`) | au choix | high |
| Plage publiée par un fournisseur (AWS, Azure…, Starlink = résidentiel) | datacenter | high |
| ASN mobile ou hébergeur connu | mobile / datacenter | high |
| Listes X4BNet VPN puis datacenter | datacenter | medium |
| Catégorie ipverse, puis mots-clés du nom d'organisation | datacenter / mobile | medium |
| ASN connu sans autre signal | residential | low |

`lists` signale en plus `proxy` (FireHOL) et `drop` (Spamhaus), sans changer le type.

## Coût et limites

- Données dans `DATA_DIR/ip-intel` : ~130 Mo téléchargés au premier passage, plusieurs centaines de Mo de RAM une fois chargées.
- « residential » avec confiance `low` = aucune preuve du contraire. Aucune base gratuite fiable ne sépare fixe et mobile.
- IPv6 : précision /64. Listes X4BNet, FireHOL et DROP : IPv4 seulement.

## Licences des bases

Elles sont téléchargées chez leurs auteurs, jamais redistribuées. iptoasn : PDDL. ipverse : CC0. X4BNet : aucune licence déclarée (déjà utilisée par
l'anti-VPN du panel). FireHOL agrège des listes aux conditions variées. Spamhaus DROP : voir leurs conditions d'usage. Listes fournisseurs : publiées par eux.
