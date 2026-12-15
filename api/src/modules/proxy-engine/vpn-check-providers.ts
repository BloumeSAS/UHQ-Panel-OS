/**
 * Services de détection VPN interrogeables par l'anti-VPN des pools
 * (réglage `vpnCheckProvider`, `proxycheck` par défaut). Fonctions pures,
 * sans Nest ni réseau, pour être testées seules : `VpnDetectionService`
 * construit la requête avec `vpnCheckRequest`, puis lit la réponse JSON
 * avec `parseVpnCheck`. Chaque service a sa clé : `vpnCheckApiKey` pour
 * proxycheck.io, `vpnDetectionApiKey` pour VPNDetection (`vpnCheckKeySetting`).
 * `ip2locationApiKey` pour IP2Location.io.
 */
export const VPN_CHECK_PROVIDERS = ['proxycheck', 'vpndetection', 'ip2location', 'local'] as const;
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
  return 'vpnCheckApiKey'; // `local` n'interroge aucun service : la clé n'est jamais lue
}

export interface VpnCheckRequest {
  url: string;
  headers: Record<string, string>;
}

export function vpnCheckRequest(provider: VpnCheckProvider, ip: string, apiKey: string): VpnCheckRequest {
  if (provider === 'local') throw new Error('le service local ne fait aucune requête réseau');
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

/** Catégories de blocage de l'anti-VPN. */
export type VpnType = 'vpn' | 'proxy' | 'tor' | 'datacenter';
export const VPN_TYPES: readonly VpnType[] = ['vpn', 'proxy', 'tor', 'datacenter'];

/** Réglage `vpnBlockTypes` (liste séparée par des virgules) → catégories ; vide / illisible = tout bloquer (comportement historique). */
export function parseBlockTypes(value: string | null | undefined): Set<VpnType> {
  const list = String(value ?? '')
    .split(/[\s,;|]+/)
    .map((x) => x.trim().toLowerCase())
    .filter((x): x is VpnType => (VPN_TYPES as readonly string[]).includes(x));
  return new Set(list.length ? list : VPN_TYPES);
}

/**
 * Ce qu'un service peut distinguer. `plans` : selon l'abonnement — la réponse ne contient les détails que si l'offre les fournit ; sans eux,
 * un positif sans catégorie est traité comme « vpn + proxy » (cf. `classifyVpnCheck`).
 */
export const PROVIDER_CAPS: Record<VpnCheckProvider, { types: VpnType[]; planNote: 'none' | 'ip2location' | 'vpndetection' | 'proxycheck' | 'local' }> = {
  proxycheck: { types: ['vpn', 'proxy', 'tor', 'datacenter'], planNote: 'proxycheck' },
  vpndetection: { types: ['vpn', 'tor', 'proxy', 'datacenter'], planNote: 'vpndetection' },
  ip2location: { types: ['proxy', 'vpn', 'tor', 'datacenter'], planNote: 'ip2location' },
  local: { types: ['vpn', 'datacenter', 'tor'], planNote: 'local' },
};

/**
 * Catégories annoncées par la réponse d'un service (liste vide = rien de détecté OU positif sans détail). `parseVpnCheck` dit si l'adresse est
 * positive ; ceci dit de QUEL type : un positif sans détail (offre gratuite) est classé `vpn` + `proxy` par l'appelant.
 */
export function classifyVpnCheck(provider: VpnCheckProvider, ip: string, json: unknown): VpnType[] {
  if (!json || typeof json !== 'object') return [];
  const o = json as Record<string, unknown>;
  const out = new Set<VpnType>();
  const fromLabel = (label: unknown) => {
    const t = String(label ?? '').toLowerCase();
    if (!t) return;
    if (/\btor\b/.test(t)) out.add('tor');
    else if (/vpn|cpn|consumer privacy/.test(t)) out.add('vpn');
    else if (/hosting|data ?cent|dch|\bdc\b/.test(t)) out.add('datacenter');
    else if (/socks|http|proxy|pub|web|res|residential|compromised|inference|business|wireless/.test(t)) out.add('proxy');
  };
  if (provider === 'proxycheck') {
    const entry = o[ip] as { proxy?: unknown; type?: unknown } | undefined;
    if (entry?.proxy === 'yes') fromLabel(entry.type);
  } else if (provider === 'vpndetection') {
    if (o.is_tor === true) out.add('tor');
    if (o.is_vpn === true) out.add('vpn');
    if (o.is_proxy === true) out.add('proxy');
    if (o.is_datacenter === true || o.is_hosting === true || o.is_data_center === true) out.add('datacenter');
  } else if (provider === 'ip2location') {
    const p = (o.proxy && typeof o.proxy === 'object' ? o.proxy : null) as Record<string, unknown> | null;
    if (p) {
      fromLabel(p.proxy_type);
      if (p.is_vpn === true) out.add('vpn');
      if (p.is_tor === true) out.add('tor');
      if (p.is_data_center === true) out.add('datacenter');
      if (p.is_public_proxy === true || p.is_web_proxy === true || p.is_residential_proxy === true) out.add('proxy');
    }
    // Offres Free / Starter : `is_proxy` seul = proxys ouverts.
    if (o.is_proxy === true && out.size === 0) out.add('proxy');
  }
  return [...out];
}

/** Positif sans détail (offre qui ne distingue pas) → on ne sait pas si c'est un VPN ou un proxy : les deux catégories s'appliquent. */
export function withDefaultTypes(types: VpnType[], positive: boolean): VpnType[] {
  if (!positive) return types;
  return types.length ? types : ['vpn', 'proxy'];
}

/** L'IP doit-elle être bloquée ? (au moins une catégorie détectée est cochée) */
export function shouldBlock(detected: Iterable<VpnType>, block: Set<VpnType>): boolean {
  for (const t of detected) if (block.has(t)) return true;
  return false;
}
