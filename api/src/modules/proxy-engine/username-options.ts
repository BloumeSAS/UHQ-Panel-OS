/**
 * Options facultatives dans l'identifiant du proxy : `compte-country-fr-session-abc123-ttl-600`.
 *
 * Fichier PUR (aucun import) : testé directement avec `node --test` (cf. api/test/).
 *
 * Règles de rétrocompatibilité :
 *  - un identifiant sans option ne passe jamais ici avec un résultat (→ `null`) ;
 *  - `compte-session-XXXX` (convention historique) donne exactement le même résultat qu'avant ;
 *  - toute option invalide ou en double → `null` : l'appelant retombe sur l'analyse historique.
 */
export interface UsernameOptions {
  /** Identifiant du compte, sans les options. */
  base: string;
  /** Valeur de `-session-` (session collante), ou null. */
  session: string | null;
  /** Code pays ISO à 2 lettres, en MAJUSCULES, ou null. */
  country: string | null;
  /** Durée de la session collante en secondes (`-ttl-`), ou null. */
  ttl: number | null;
}

/** Longueur maximale d'une valeur de session (évite les clés de session géantes en mémoire). */
export const MAX_SESSION_LENGTH = 128;
/** Durée maximale acceptée pour `-ttl-` (24 h) : le compte la plafonne de toute façon. */
export const MAX_TTL_SECONDS = 86_400;

const KEY = /-(country|session|ttl)-/g;

export function parseUsernameOptions(raw: string): UsernameOptions | null {
  if (!raw || raw.length > 512) return null;
  const hits = [...raw.matchAll(KEY)];
  if (hits.length === 0) return null;

  const base = raw.slice(0, hits[0].index);
  if (!base) return null;

  const out: UsernameOptions = { base, session: null, country: null, ttl: null };
  const seen = new Set<string>();
  for (let i = 0; i < hits.length; i++) {
    const key = hits[i][1];
    if (seen.has(key)) return null; // option en double : ambigu → analyse historique
    seen.add(key);
    const start = (hits[i].index as number) + hits[i][0].length;
    const end = i + 1 < hits.length ? (hits[i + 1].index as number) : raw.length;
    const value = raw.slice(start, end);
    if (!value) return null;
    if (key === 'country') {
      if (!/^[A-Za-z]{2}$/.test(value)) return null;
      out.country = value.toUpperCase();
    } else if (key === 'session') {
      if (value.length > MAX_SESSION_LENGTH) return null;
      out.session = value;
    } else {
      if (!/^[0-9]{1,6}$/.test(value)) return null;
      const n = Number(value);
      if (n < 1 || n > MAX_TTL_SECONDS) return null;
      out.ttl = n;
    }
  }
  return out;
}

/**
 * Le pays demandé dans l'identifiant doit rester dans le plafond du compte : `countryFilter` est une liste de codes séparés
 * par des virgules (vide = aucune restriction). Retourne true si le pays est autorisé.
 */
export function isCountryAllowed(countryFilter: string | null | undefined, country: string): boolean {
  const list = String(countryFilter ?? '')
    .split(',')
    .map((c) => c.trim().toUpperCase())
    .filter(Boolean);
  return list.length === 0 || list.includes(country.toUpperCase());
}

/** Durée effective d'une session : l'option ne peut que RACCOURCIR celle du compte, jamais l'allonger. */
export function effectiveTtl(accountTtlSec: number, requested: number | null): number {
  if (requested === null) return accountTtlSec;
  return Math.max(1, Math.min(accountTtlSec, requested));
}
