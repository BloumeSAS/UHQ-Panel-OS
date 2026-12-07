/**
 * Règles de retry — logique PURE (aucun import), testée avec `node --test` (api/test/).
 *
 * Une règle dit : « si un proxy amont répond avec l'un de ces statuts HTTP, réessayer avec un autre proxy ».
 * Elle ne s'applique qu'aux requêtes HTTP en clair SANS corps : en HTTPS (CONNECT) le moteur ne voit pas le statut,
 * et une requête avec corps ne peut pas être rejouée.
 */
export const MAX_RETRIES = 5;
export const MAX_BAN_MINUTES = 1440;
const MAX_STATUS_ENTRIES = 50;

export interface RetryRuleCfg {
  id: string;
  pool: string | null;
  username: string | null;
  /** Statuts normalisés (« 403,429,5xx »). */
  statuses: string;
  retries: number;
  banMinutes: number;
  switchCountry: string | null;
  enabled: boolean;
}

/**
 * Normalise une liste de statuts saisie à la main : « 403, 429 ,5xx » → « 403,429,5xx ». Accepte un code 100-599 ou une classe `4xx`/`5xx`.
 * Retourne null si la saisie est vide ou invalide (pas de correction silencieuse).
 */
export function normalizeStatuses(input: string): string | null {
  const parts = String(input ?? '')
    .split(/[\s,;]+/)
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0 || parts.length > MAX_STATUS_ENTRIES) return null;
  const out: string[] = [];
  for (const p of parts) {
    if (/^[1-5]xx$/.test(p)) {
      if (!out.includes(p)) out.push(p);
    } else if (/^[1-5][0-9]{2}$/.test(p)) {
      if (!out.includes(p)) out.push(p);
    } else {
      return null;
    }
  }
  return out.join(',');
}

/** Teste un statut contre une liste normalisée. */
export function statusMatches(statuses: string, status: number): boolean {
  if (!Number.isInteger(status) || status < 100 || status > 599) return false;
  for (const p of statuses.split(',')) {
    if (p.endsWith('xx')) {
      if (Math.floor(status / 100) === Number(p[0])) return true;
    } else if (Number(p) === status) {
      return true;
    }
  }
  return false;
}

/**
 * Règle à appliquer pour un statut : celles du COMPTE passent avant celles de la CATÉGORIE ; à portée égale, la première de la liste.
 * Les règles désactivées sont ignorées.
 */
export function pickRule(rules: RetryRuleCfg[], username: string, pool: string | null, status: number): RetryRuleCfg | null {
  const live = rules.filter((r) => r.enabled && statusMatches(r.statuses, status));
  return live.find((r) => r.username === username) ?? (pool ? live.find((r) => !r.username && r.pool === pool) : undefined) ?? null;
}

/** Règles concernant un compte et sa catégorie (le moteur les garde en mémoire pour la durée de la connexion). */
export function rulesFor(rules: RetryRuleCfg[], username: string, pool: string | null): RetryRuleCfg[] {
  return rules.filter((r) => r.enabled && (r.username === username || (!r.username && !!pool && r.pool === pool)));
}

export function clampRetries(n: number): number {
  return Math.max(1, Math.min(MAX_RETRIES, Math.trunc(Number.isFinite(n) ? n : 1)));
}

export function clampBan(n: number): number {
  return Math.max(0, Math.min(MAX_BAN_MINUTES, Math.trunc(Number.isFinite(n) ? n : 0)));
}

/**
 * Plafond de trafic d'une série de tentatives : chaque tentative lit au plus l'en-tête de réponse (32 Ko), donc le surcoût
 * amont d'une requête est borné par `retries × 32 Ko` — jamais le corps d'une page entière.
 */
export const MAX_HEAD_BYTES = 32 * 1024;
export function maxExtraBytes(retries: number): number {
  return clampRetries(retries) * MAX_HEAD_BYTES;
}
