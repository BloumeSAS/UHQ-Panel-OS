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

/** Réponse d'un lot → `{ ip: code pays }`. Une IP sans pays, ou refusée par le service, est absente. */
export function parseGeoBatch(provider: GeoProvider, data: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (provider === 'internetdata') {
    const results = (data as { results?: Record<string, { location?: { country?: string } }> } | null)?.results ?? {};
    for (const [ip, r] of Object.entries(results)) {
      if (r?.location?.country) out[ip] = r.location.country;
    }
    return out;
  }
  for (const item of Array.isArray(data) ? data : []) {
    if (item?.status === 'success' && item.query && item.countryCode) out[item.query] = item.countryCode;
  }
  return out;
}
