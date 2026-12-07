/**
 * Journal des requêtes SERVIES (en mémoire, borné, perdu au redémarrage). Deux vues STRICTEMENT séparées :
 * - `customerView` : ce que voit le client (hôte, durée, octets côté client, méthode, port) — jamais d'amont, de
 *   catégorie interne, d'identifiant de proxy, d'URL complète ni de contenu ;
 * - `adminView` : ajoute l'identifiant de l'amont et la catégorie effective.
 * Logique pure (aucun import), testée avec `node --test`.
 */
export interface RequestEvent {
  ts: number;
  username: string;
  host: string;
  method: string;
  port: number;
  durationMs: number;
  bytesIn: number;
  bytesOut: number;
  /** Interne : jamais exposé aux clients. */
  upstreamId: string | null;
  pool: string | null;
  clientIp: string;
}

const PER_ACCOUNT = 100;
const MAX_ACCOUNTS = 5000;
const GLOBAL_MAX = 500;

export interface CustomerRequest {
  ts: number;
  host: string;
  method: string;
  durationMs: number;
  bytesIn: number;
  bytesOut: number;
}

export function customerView(e: RequestEvent): CustomerRequest {
  return { ts: e.ts, host: e.host, method: e.method, durationMs: e.durationMs, bytesIn: e.bytesIn, bytesOut: e.bytesOut };
}

export function adminView(e: RequestEvent) {
  return { ...customerView(e), username: e.username, port: e.port, upstreamId: e.upstreamId, pool: e.pool, clientIp: e.clientIp };
}

/** Réduit une cible à un nom d'hôte : sans schéma, chemin, requête ni identifiants. */
export function safeHost(target: string): string {
  let h = String(target ?? '').trim();
  h = h.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^[^@/]*@/, '').split(/[/?#]/)[0];
  h = h.replace(/:\d+$/, '').toLowerCase();
  return h.slice(0, 120);
}

export class RequestLog {
  private byUser = new Map<string, RequestEvent[]>();
  private global: RequestEvent[] = [];

  record(ev: Omit<RequestEvent, 'ts'>): void {
    const e: RequestEvent = { ...ev, ts: Date.now(), host: safeHost(ev.host) };
    let list = this.byUser.get(e.username);
    if (!list) {
      if (this.byUser.size >= MAX_ACCOUNTS) {
        const oldest = this.byUser.keys().next().value;
        if (oldest !== undefined) this.byUser.delete(oldest);
      }
      list = [];
      this.byUser.set(e.username, list);
    }
    list.push(e);
    if (list.length > PER_ACCOUNT) list.splice(0, list.length - PER_ACCOUNT);
    this.global.push(e);
    if (this.global.length > GLOBAL_MAX) this.global.splice(0, this.global.length - GLOBAL_MAX);
  }

  forUser(username: string, limit = 50): CustomerRequest[] {
    return (this.byUser.get(username) ?? []).slice(-limit).reverse().map(customerView);
  }

  recent(limit = 100) {
    return this.global.slice(-limit).reverse().map(adminView);
  }
}
