"""Client minimal (sans dépendance) pour l'API publique /api/v1 d'UHQ Panel OS.

    from uhq_panel import UhqPanel
    api = UhqPanel("https://panel.example.com", "VOTRE_CLE_API")
    api.create_sub_user(label="client-1", traffic_limit_gb=10)
    print(api.generate_username("ID_DU_COMPTE", country="fr", session="abc", ttl=600))
"""
import json
import urllib.error
import urllib.parse
import urllib.request


class UhqError(Exception):
    def __init__(self, status, body):
        super().__init__(f"HTTP {status}: {body}")
        self.status, self.body = status, body


class UhqPanel:
    def __init__(self, base_url, api_key, timeout=30):
        self.base = base_url.rstrip("/") + "/api/v1"
        self.key, self.timeout = api_key, timeout

    def _call(self, method, path, params=None, body=None):
        url = self.base + path
        if params:
            url += "?" + urllib.parse.urlencode({k: v for k, v in params.items() if v is not None})
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(url, data=data, method=method, headers={"X-API-Key": self.key, "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                return json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            raise UhqError(e.code, e.read().decode("utf-8", "replace")) from None

    def list_sub_users(self, **params):
        return self._call("GET", "/sub-user/list", params)

    def get_sub_user(self, id):
        return self._call("GET", "/sub-user/get", {"id": id})

    def create_sub_user(self, **fields):
        return self._call("POST", "/sub-user/create", body=fields)

    def update_sub_user(self, id, **fields):
        return self._call("POST", "/sub-user/update", body={"id": id, **fields})

    def endpoint(self):
        return self._call("GET", "/sub-user/endpoint")

    def generate_username(self, id, country=None, session=None, ttl=None):
        """Identifiant avec options (-country-, -session-, -ttl-) ; 400/403 si invalide ou pays non autorisé."""
        return self._call("GET", "/sub-user/generate-username", {"id": id, "country": country, "session": session, "ttl": ttl})["data"]

    def openapi(self):
        return self._call("GET", "/common/openapi.json")
