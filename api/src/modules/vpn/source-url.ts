/**
 * Adresses de sources VPN (liste publique de configurations). Fonctions pures, sans réseau, testées seules.
 * Accepte : un lien https classique, un lien GitHub « blob » (page HTML du fichier, illisible telle quelle),
 * un gist, ou plusieurs adresses (une par ligne, séparées par un espace, une virgule ou un point-virgule).
 */
export const MAX_SOURCE_URLS = 10;

/** Lien GitHub d'affichage → lien du fichier brut. Toute autre adresse est rendue telle quelle. */
export function normalizeSourceUrl(input: string): string {
  const raw = String(input ?? '').trim();
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return raw;
  }
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split('/').filter(Boolean);
  // https://github.com/<user>/<repo>/blob/<ref>/<chemin> → https://raw.githubusercontent.com/<user>/<repo>/<ref>/<chemin>
  if (host === 'github.com' && parts.length >= 5 && parts[2] === 'blob') {
    const [user, repo, , ref, ...path] = parts;
    return `https://raw.githubusercontent.com/${user}/${repo}/${ref}/${path.join('/')}`;
  }
  // https://gist.github.com/<user>/<id> → https://gist.githubusercontent.com/<user>/<id>/raw
  if (host === 'gist.github.com' && parts.length >= 2 && !parts.includes('raw')) {
    return `https://gist.githubusercontent.com/${parts[0]}/${parts[1]}/raw`;
  }
  return raw;
}

/** Une ou plusieurs adresses → liste dédoublonnée, normalisée, bornée. */
export function splitSourceUrls(input: string): string[] {
  const out: string[] = [];
  for (const part of String(input ?? '').split(/[\s,;]+/)) {
    if (!part) continue;
    const n = normalizeSourceUrl(part);
    if (!out.includes(n)) out.push(n);
    if (out.length >= MAX_SOURCE_URLS) break;
  }
  return out;
}

/** Sources automatiques enregistrées au plus. */
export const MAX_SOURCES = 100;

interface SourceKey {
  id: string;
  provider: string;
  url?: string;
  countries?: string[];
  pool?: string;
}

/** Deux sources identiques (même adresse, écrite autrement ou non, et même catégorie) ont la même clé. */
export function sourceKey(s: Omit<SourceKey, 'id'>): string {
  const pool = s.pool ?? '';
  return s.provider === 'url' ? `url|${splitSourceUrls(s.url ?? '').sort().join(' ')}|${pool}` : `gate|${[...(s.countries ?? [])].sort().join(',')}|${pool}`;
}

/**
 * Ajoute une source, ou met à jour celle qui existe déjà EN GARDANT son identifiant : ajoutée une 2e fois (ex. pour passer de 20 à « tous »),
 * la nouvelle était ignorée et ses VPN rattachés à une source inexistante. `null` = trop de sources.
 */
export function upsertSource<T extends SourceKey>(list: T[], next: T): { list: T[]; id: string } | null {
  const key = sourceKey(next);
  const i = list.findIndex((s) => sourceKey(s) === key);
  if (i >= 0) return { list: list.map((s, k) => (k === i ? { ...next, id: s.id } : s)), id: list[i].id };
  return list.length >= MAX_SOURCES ? null : { list: [...list, next], id: next.id };
}
