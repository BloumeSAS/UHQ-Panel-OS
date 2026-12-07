# SDK UHQ Panel OS

Clients minimaux, **sans dépendance**, pour l'API publique `/api/v1` (clé API en `X-API-Key`).

- Python : [`python/uhq_panel.py`](python/uhq_panel.py) — `UhqPanel(base_url, api_key)`
- Node ≥ 18 : [`node/index.mjs`](node/index.mjs) — `new UhqPanel(baseUrl, apiKey)`

Méthodes : `list_sub_users`, `get_sub_user`, `create_sub_user`, `update_sub_user`, `endpoint`, `generate_username`, `openapi`.
Pour un client complet dans un autre langage, générez-le depuis `GET /api/v1/common/openapi.json` (OpenAPI 3).
