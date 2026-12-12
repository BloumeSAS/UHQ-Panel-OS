/**
 * Services de détection VPN interrogeables par l'anti-VPN des pools
 * (réglage `vpnCheckProvider`, `proxycheck` par défaut). Fonctions pures,
 * sans Nest ni réseau, pour être testées seules : `VpnDetectionService`
 * construit la requête avec `vpnCheckRequest`, puis lit la réponse JSON
 * avec `parseVpnCheck`. La clé `vpnCheckApiKey` sert au service choisi.
 */
export const VPN_CHECK_PROVIDERS = ['proxycheck', 'vpndetection'] as const;
export type VpnCheckProvider = (typeof VPN_CHECK_PROVIDERS)[number];

/** Valeur du réglage → service connu ; une valeur vide ou inconnue retombe sur proxycheck.io. */
export function normalizeVpnCheckProvider(value: string | null | undefined): VpnCheckProvider {
  const v = (value ?? '').trim().toLowerCase();
  return (VPN_CHECK_PROVIDERS as readonly string[]).includes(v) ? (v as VpnCheckProvider) : 'proxycheck';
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

/**
 * true = VPN/proxy, false = IP propre, null = le service n'a pas tranché
 * (réponse en erreur, ou VPNDetection sans `is_vpn`) : jamais bloquant.
 */
export function parseVpnCheck(provider: VpnCheckProvider, ip: string, json: unknown): boolean | null {
  if (!json || typeof json !== 'object') return null;
  const o = json as Record<string, unknown>;
  if (provider === 'vpndetection') {
    if (o.is_tor === true || o.is_vpn === true) return true;
    return typeof o.is_vpn === 'boolean' ? false : null;
  }
  if (o.status !== 'ok') return null;
  const entry = o[ip] as { proxy?: unknown } | undefined;
  return entry?.proxy === 'yes';
}
