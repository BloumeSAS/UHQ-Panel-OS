import { randomInt } from 'crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Chaîne aléatoire URL-safe (réutilisée pour usernames, mots de passe, sessions). */
export function randomString(len = 12): string {
  let out = '';
  // randomInt : tirage uniforme (le modulo d'un octet favorisait les premiers caractères de l'alphabet).
  for (let i = 0; i < len; i++) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}

/** Sérialisation publique d'un UserProxy (snake_case, façon API legacy). */
export function formatSubUser(u: any) {
  return {
    id: u.id,
    username: u.username,
    password: u.password,
    label: u.name,
    allowed_ips: u.ipWhitelist,
    threads_limit: u.threadsLimit,
    traffic_limit: u.trafficLimit ? Number(u.trafficLimit) : null,
    country_filter: u.countryFilter,
    bytes_sent: Number(u.totalBytesSent),
    bytes_received: Number(u.totalBytesReceived),
    is_blocked: u.isBlocked,
    sticky_session_ttl: u.stickySessionTtl,
    custom_proxies: u.customProxies ?? null,
    blocked_domains: u.blockedDomains ?? null,
    owner_id: u.ownerId ?? null,
    bandwidth_limit: u.bandwidthLimit ?? null,
    expires_at: u.expiresAt ?? null,
    tags: u.tags ?? null,
    pool: u.pool ?? null,
    created_at: u.createdAt,
  };
}

/**
 * Normalise un domaine saisi en panel : tolère un collage de type
 * `http://example.com:9114/` et n'en garde que le hostname brut
 * (`example.com`), cohérent avec le format déjà utilisé par `publicProxyHost`.
 */
export function normalizeDomain(raw: string): string {
  // Sans expressions régulières (entrée saisie par un admin, mais aucun retour arrière possible) : schéma, chemin, puis port.
  let s = raw.trim();
  const scheme = s.indexOf('://');
  if (scheme > 0 && /^[a-z][a-z0-9+.-]*$/i.test(s.slice(0, scheme))) s = s.slice(scheme + 3);
  const slash = s.indexOf('/');
  if (slash !== -1) s = s.slice(0, slash);
  const colon = s.lastIndexOf(':');
  if (colon !== -1 && colon < s.length - 1 && [...s.slice(colon + 1)].every((c) => c >= '0' && c <= '9')) s = s.slice(0, colon);
  return s;
}

/**
 * `targetHost` ("example.com" ou "example.com:443") est-il couvert par la
 * liste `blockedDomainsCsv` (1 domaine par virgule) ? Bloque le domaine exact
 * ET ses sous-domaines (ex. "example.com" bloque aussi "api.example.com").
 */
export function isDomainBlocked(targetHost: string, blockedDomainsCsv: string | null | undefined): boolean {
  if (!blockedDomainsCsv) return false;
  const host = targetHost.split(':')[0].trim().toLowerCase();
  if (!host) return false;
  const blocked = blockedDomainsCsv
    .split(',')
    .map((d) => normalizeDomain(d).toLowerCase())
    .filter(Boolean);
  return blocked.some((d) => host === d || host.endsWith(`.${d}`));
}

/**
 * Génère `count` lignes sticky au format `host:port:user-session-XXXX:pass`
 * (4 champs) — la session est intégrée au nom d'utilisateur via le suffixe
 * `-session-`, convention standard reconnue par la plupart des logiciels
 * proxy (Bright Data/Oxylabs et consorts) et par le moteur (voir
 * `ProxyServerService.authenticate`). Chaque ligne a une session unique,
 * donc un upstream potentiellement différent.
 *
 * Avant v2.4.5 : `host:port:user:session:pass` (5 champs) — rejeté par
 * beaucoup de logiciels qui n'acceptent que le format classique à 4 champs.
 * Le moteur accepte toujours l'ancien format (rétrocompatibilité des listes
 * déjà générées/partagées).
 */
export function buildStickyList(
  user: { username: string; password: string },
  host: string,
  port: string,
  count: number,
): string[] {
  const lines: string[] = [];
  for (let i = 0; i < count; i++) {
    lines.push(`${host}:${port}:${user.username}-session-${randomString(8)}:${user.password}`);
  }
  return lines;
}
