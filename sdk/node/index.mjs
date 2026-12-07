// Client minimal (Node >= 18, sans dépendance) pour l'API publique /api/v1 d'UHQ Panel OS.
//   import { UhqPanel } from './index.mjs';
//   const api = new UhqPanel('https://panel.example.com', 'VOTRE_CLE_API');
//   console.log(await api.generateUsername('ID_DU_COMPTE', { country: 'fr', session: 'abc', ttl: 600 }));
export class UhqError extends Error {
  constructor(status, body) { super(`HTTP ${status}: ${body}`); this.status = status; this.body = body; }
}

export class UhqPanel {
  constructor(baseUrl, apiKey) { this.base = baseUrl.replace(/\/+$/, '') + '/api/v1'; this.key = apiKey; }

  async #call(method, path, { params, body } = {}) {
    const q = params ? '?' + new URLSearchParams(Object.entries(params).filter(([, v]) => v != null)) : '';
    const res = await fetch(this.base + path + q, {
      method,
      headers: { 'X-API-Key': this.key, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new UhqError(res.status, text);
    return text ? JSON.parse(text) : {};
  }

  listSubUsers(params) { return this.#call('GET', '/sub-user/list', { params }); }
  getSubUser(id) { return this.#call('GET', '/sub-user/get', { params: { id } }); }
  createSubUser(fields) { return this.#call('POST', '/sub-user/create', { body: fields }); }
  updateSubUser(id, fields) { return this.#call('POST', '/sub-user/update', { body: { id, ...fields } }); }
  endpoint() { return this.#call('GET', '/sub-user/endpoint'); }
  /** Identifiant avec options (-country-, -session-, -ttl-) ; 400/403 si invalide ou pays non autorisé. */
  async generateUsername(id, { country, session, ttl } = {}) {
    return (await this.#call('GET', '/sub-user/generate-username', { params: { id, country, session, ttl } })).data;
  }
  openapi() { return this.#call('GET', '/common/openapi.json'); }
}
