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
 * Forme comparable d'un hôte : sans port ni identifiants, en minuscules, `%XX` et noms accentués résolus,
 * sans point final (`Blocked.com.`, `bl%6Fcked.com` et `blocked.com` désignent le même site).
 */
export function canonicalHost(authority: string): string {
  const raw = authority.trim();
  let host: string;
  try {
    host = new URL(`http://${raw}`).hostname;
  } catch {
    host = raw.split(':')[0];
  }
  return host.toLowerCase().replace(/\.+$/, '');
}

/**
 * TOUS les hôtes qu'un amont pourrait viser pour cette requête : l'URL de la ligne de requête ET chaque en-tête Host
 * (un proxy HTTP suit l'URL, un tunnel CONNECT/SOCKS suit Host). Un seul bloqué suffit à refuser.
 */
export function requestHosts(method: string, path: string, headers: string[]): string[] {
  const utf8 = (v: string) => Buffer.from(v, 'latin1').toString('utf8');
  if (method === 'CONNECT') return [utf8(path)];
  // Un LF isolé dans un en-tête peut être lu comme une fin de ligne par un amont tolérant.
  const hosts = headers.flatMap((h) => h.split(/[\r\n]+/)).filter((h) => /^\s*host\s*:/i.test(h)).map((h) => h.slice(h.indexOf(':') + 1).trim());
  const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(path) ? path : `http://${hosts[0] ?? ''}${path}`;
  const authority = url.slice(url.indexOf('://') + 3).split(/[/?#]/)[0];
  const out = [...hosts, authority.slice(authority.lastIndexOf('@') + 1)];
  try {
    out.push(new URL(url).host);
  } catch {
    /* URL illisible : les hôtes ci-dessus restent contrôlés */
  }
  return out.filter(Boolean).map(utf8);
}

/**
 * `targetHost` ("example.com" ou "example.com:443") est-il couvert par la
 * liste `blockedDomainsCsv` (1 domaine par virgule) ? Bloque le domaine exact
 * ET ses sous-domaines (ex. "example.com" bloque aussi "api.example.com").
 */
export function isDomainBlocked(targetHost: string, blockedDomainsCsv: string | null | undefined): boolean {
  if (!blockedDomainsCsv) return false;
  const host = canonicalHost(targetHost);
  if (!host) return false;
  const blocked = blockedDomainsCsv
    .split(',')
    .map((d) => canonicalHost(normalizeDomain(d)))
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
