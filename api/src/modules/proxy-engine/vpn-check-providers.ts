/**
 * Services de détection VPN interrogeables par l'anti-VPN des pools
 * (réglage `vpnCheckProvider`, `proxycheck` par défaut). Fonctions pures,
 * sans Nest ni réseau, pour être testées seules : `VpnDetectionService`
 * construit la requête avec `vpnCheckRequest`, puis lit la réponse JSON
 * avec `parseVpnCheck`. Chaque service a sa clé : `vpnCheckApiKey` pour
 * proxycheck.io, `vpnDetectionApiKey` pour VPNDetection (`vpnCheckKeySetting`).
 * `ip2locationApiKey` pour IP2Location.io.
 */
export const VPN_CHECK_PROVIDERS = ['proxycheck', 'vpndetection', 'ip2location'] as const;
export type VpnCheckProvider = (typeof VPN_CHECK_PROVIDERS)[number];

/** Valeur du réglage → service connu ; une valeur vide ou inconnue retombe sur proxycheck.io. */
export function normalizeVpnCheckProvider(value: string | null | undefined): VpnCheckProvider {
  const v = (value ?? '').trim().toLowerCase();
  return (VPN_CHECK_PROVIDERS as readonly string[]).includes(v) ? (v as VpnCheckProvider) : 'proxycheck';
}

/** Réglage qui porte la clé du service : une clé n'est jamais envoyée à l'autre service. */
export function vpnCheckKeySetting(
  provider: VpnCheckProvider,
): 'vpnCheckApiKey' | 'vpnDetectionApiKey' | 'ip2locationApiKey' {
  if (provider === 'vpndetection') return 'vpnDetectionApiKey';
  if (provider === 'ip2location') return 'ip2locationApiKey';
  return 'vpnCheckApiKey';
}

export interface VpnCheckRequest {
  url: string;
  headers: Record<string, string>;
}

export function vpnCheckRequest(provider: VpnCheckProvider, ip: string, apiKey: string): VpnCheckRequest {
  if (provider === 'vpndetection') {
    // VPNDetection (https://vpndetection.io) : répond sans clé ; une clé
    // gratuite fournit le flag `is_vpn`.
    return {
      url: `https://api.vpndetection.io/${encodeURIComponent(ip)}`,
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
    };
  }
  if (provider === 'ip2location') {
    // IP2Location.io (https://www.ip2location.io) : répond sans clé (1 000
    // requêtes par jour) ; une clé gratuite donne 50 000 requêtes par mois.
    return {
      url: `https://api.ip2location.io/?ip=${encodeURIComponent(ip)}${apiKey ? `&key=${encodeURIComponent(apiKey)}` : ''}`,
      headers: {},
    };
  }
  return {
    url: `https://proxycheck.io/v2/${encodeURIComponent(ip)}?vpn=1&asn=0${apiKey ? `&key=${encodeURIComponent(apiKey)}` : ''}`,
    headers: {},
  };
}

export interface VpnCheckResult {
  /** true = VPN/proxy, false = IP propre, null = le service n'a pas tranché : jamais bloquant. */
  vpn: boolean | null;
  /**
   * false pour une réponse en erreur (proxycheck.io `status` autre que `ok`,
   * corps illisible), jamais mise en cache, comme avant. Une réponse
   * VPNDetection sans `is_vpn` ne tranche pas mais se met en cache.
   */
  cache: boolean;
}

export function parseVpnCheck(provider: VpnCheckProvider, ip: string, json: unknown): VpnCheckResult {
  if (!json || typeof json !== 'object') return { vpn: null, cache: false };
  const o = json as Record<string, unknown>;
  if (provider === 'vpndetection') {
    if (o.is_tor === true || o.is_vpn === true) return { vpn: true, cache: true };
    return { vpn: typeof o.is_vpn === 'boolean' ? false : null, cache: true };
  }
  if (provider === 'ip2location') {
    // Une erreur (clé invalide, quota) arrive sous `error` : rien ne tranche, rien en cache.
    if (typeof o.is_proxy === 'boolean') return { vpn: o.is_proxy, cache: true };
    return { vpn: null, cache: !('error' in o) };
  }
  if (o.status !== 'ok') return { vpn: null, cache: false };
  const entry = o[ip] as { proxy?: unknown } | undefined;
  return { vpn: entry?.proxy === 'yes', cache: true };
}
