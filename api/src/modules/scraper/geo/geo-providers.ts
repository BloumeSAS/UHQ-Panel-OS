/**
 * Services de géolocalisation du scraper (réglage `geoProvider`, `ip-api` par défaut) : pays de chaque proxy, par lots
 * de 100. Fonctions pures, sans Nest ni réseau, pour être testées seules : `GeoResolver` envoie `geoBatchRequest`, puis
 * lit la réponse JSON avec `parseGeoBatch`.
 */
export const GEO_PROVIDERS = ['ip-api', 'internetdata'] as const;
export type GeoProvider = (typeof GEO_PROVIDERS)[number];

/** Réglage → service. InternetData ne répond aux lots qu'avec une clé : sans elle, ip-api.com reste utilisé. */
export function geoProviderOf(value: string | null | undefined, apiKey: string): GeoProvider {
  return (value ?? '').trim().toLowerCase() === 'internetdata' && apiKey ? 'internetdata' : 'ip-api';
}

export function geoBatchRequest(
  provider: GeoProvider,
  ips: string[],
  apiKey: string,
): { url: string; headers: Record<string, string>; body: string } {
  if (provider === 'internetdata') {
    return {
      url: 'https://api.internetdata.io/batch',
      headers: { 'Content-Type': 'application/json', 'X-Api-Key': apiKey },
      body: JSON.stringify({ ips }),
    };
  }
  return {
    url: 'http://ip-api.com/batch',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(ips.map((ip) => ({ query: ip, fields: 'query,countryCode,status' }))),
  };
}

export interface GeoBatch {
  /** `{ ip: code pays }` des IP résolues. */
  countries: Record<string, string>;
  /** IP auxquelles InternetData a répondu sans pays : les redemander coûterait une requête de plus à chaque passage. */
  unknown: string[];
  /** IP qu'InternetData n'a pas cherchées, quota épuisé : le lot répond 200, et chacune porte un 429 dans `errors`. */
  refused: string[];
}

/** Lit la réponse JSON d'un lot. */
export function parseGeoBatch(provider: GeoProvider, data: unknown): GeoBatch {
  const out: GeoBatch = { countries: {}, unknown: [], refused: [] };
  if (provider === 'internetdata') {
    const { results, errors } = (data ?? {}) as {
      results?: Record<string, { location?: { country?: string } }>;
      errors?: Record<string, { status?: number }>;
    };
    for (const [ip, r] of Object.entries(results ?? {})) {
      if (r?.location?.country) out.countries[ip] = r.location.country;
      else out.unknown.push(ip);
    }
    for (const [ip, e] of Object.entries(errors ?? {})) {
      if (e?.status === 429) out.refused.push(ip);
      else if (e?.status === 400) out.unknown.push(ip);
    }
    return out;
  }
  for (const item of Array.isArray(data) ? data : []) {
    if (item?.status === 'success' && item.query && item.countryCode) out.countries[item.query] = item.countryCode;
  }
  return out;
}

/**
 * Vrai si InternetData refuse le lot entier et le refusera encore : clé refusée (401, 403), forfait sans les lots (402),
 * ou quota épuisé (429 sans `Retry-After`, une simple rafale en portant un).
 */
export function geoRefused(provider: GeoProvider, status: number, retryAfter: unknown): boolean {
  if (provider !== 'internetdata') return false;
  return status === 401 || status === 402 || status === 403 || (status === 429 && !retryAfter);
}

/** IP restées sans pays, à ne pas redemander avant `ttlMs`. */
export class UnknownIps {
  private readonly since = new Map<string, number>();
  private readonly ttlMs: number;

  constructor(ttlMs: number) {
    this.ttlMs = ttlMs;
  }

  add(ip: string, now = Date.now()): void {
    this.since.set(ip, now);
  }

  has(ip: string, now = Date.now()): boolean {
    const at = this.since.get(ip);
    if (at === undefined) return false;
    if (now - at < this.ttlMs) return true;
    this.since.delete(ip);
    return false;
  }
}
