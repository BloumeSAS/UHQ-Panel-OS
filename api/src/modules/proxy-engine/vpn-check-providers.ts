/**
 * Services de détection VPN interrogeables par l'anti-VPN des pools
 * (réglage `vpnCheckProvider`, `proxycheck` par défaut). Fonctions pures,
 * sans Nest ni réseau, pour être testées seules : `VpnDetectionService`
 * construit la requête avec `vpnCheckRequest`, puis lit la réponse JSON
 * avec `parseVpnCheck`. Chaque service a sa clé : `vpnCheckApiKey` pour
 * proxycheck.io, `vpnDetectionApiKey` pour VPNDetection (`vpnCheckKeySetting`).
 */
export const VPN_CHECK_PROVIDERS = ['proxycheck', 'vpndetection'] as const;
export type VpnCheckProvider = (typeof VPN_CHECK_PROVIDERS)[number];

/** Valeur du réglage → service connu ; une valeur vide ou inconnue retombe sur proxycheck.io. */
export function normalizeVpnCheckProvider(value: string | null | undefined): VpnCheckProvider {
  const v = (value ?? '').trim().toLowerCase();
  return (VPN_CHECK_PROVIDERS as readonly string[]).includes(v) ? (v as VpnCheckProvider) : 'proxycheck';
}

/** Réglage qui porte la clé du service : une clé n'est jamais envoyée à l'autre service. */
export function vpnCheckKeySetting(provider: VpnCheckProvider): 'vpnCheckApiKey' | 'vpnDetectionApiKey' {
  return provider === 'vpndetection' ? 'vpnDetectionApiKey' : 'vpnCheckApiKey';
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
  if (o.status !== 'ok') return { vpn: null, cache: false };
  const entry = o[ip] as { proxy?: unknown } | undefined;
  return { vpn: entry?.proxy === 'yes', cache: true };
}
