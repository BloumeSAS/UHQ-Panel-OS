/**
 * Consommation des services anti-VPN (appels réels, comptés localement) et quota associé. Fonctions PURES (aucun import) : testées seules.
 * Les services ne publient pas tous leur solde : on compte nous-mêmes les requêtes émises (jour et mois UTC) et on les compare à la limite de
 * l'offre (valeur par défaut du service, modifiable dans les réglages si l'abonnement diffère).
 */
export interface UsageState {
  day: string; // AAAA-MM-JJ (UTC)
  dayCount: number;
  month: string; // AAAA-MM (UTC)
  monthCount: number;
  total: number;
  lastError?: string;
  lastErrorAt?: number;
}
export type UsageMap = Record<string, UsageState>;

export interface Quota {
  limit: number;
  period: 'day' | 'month';
}

const dayKey = (t: number) => new Date(t).toISOString().slice(0, 10);
const monthKey = (t: number) => new Date(t).toISOString().slice(0, 7);

/** Compteurs remis à zéro si le jour / le mois a changé. */
export function rolled(u: UsageState | undefined, now: number): UsageState {
  const base: UsageState = u ?? { day: dayKey(now), dayCount: 0, month: monthKey(now), monthCount: 0, total: 0 };
  return {
    ...base,
    ...(base.day !== dayKey(now) ? { day: dayKey(now), dayCount: 0 } : {}),
    ...(base.month !== monthKey(now) ? { month: monthKey(now), monthCount: 0 } : {}),
  };
}

/** Une requête de plus (et la dernière erreur si elle a échoué). */
export function bump(map: UsageMap, provider: string, now: number, error?: string): UsageMap {
  const u = rolled(map[provider], now);
  return {
    ...map,
    [provider]: {
      ...u,
      dayCount: u.dayCount + 1,
      monthCount: u.monthCount + 1,
      total: u.total + 1,
      ...(error ? { lastError: error.slice(0, 200), lastErrorAt: now } : {}),
    },
  };
}

/** Limites publiques des offres gratuites (indicatives) ; null = inconnue (aucun plafond appliqué sans réglage). */
export function defaultQuota(provider: string, hasKey: boolean): Quota | null {
  if (provider === 'proxycheck') return { limit: hasKey ? 1000 : 100, period: 'day' };
  if (provider === 'ip2location') return hasKey ? { limit: 50_000, period: 'month' } : { limit: 1000, period: 'day' };
  return null;
}

/** Réglage `vpnCheckQuota` : {"proxycheck":{"limit":5000,"period":"month"}} ; entrée absente ou invalide = défaut du service. */
export function effectiveQuota(raw: string | null | undefined, provider: string, hasKey: boolean): Quota | null {
  try {
    const o = JSON.parse(raw || '{}')?.[provider];
    if (o && Number.isFinite(Number(o.limit)) && Number(o.limit) >= 0) {
      const limit = Math.floor(Number(o.limit));
      if (limit === 0) return null; // 0 = illimité
      return { limit, period: o.period === 'month' ? 'month' : 'day' };
    }
  } catch {
    /* JSON illisible : défaut */
  }
  return defaultQuota(provider, hasKey);
}

export interface QuotaStatus {
  usedDay: number;
  usedMonth: number;
  total: number;
  limit: number | null;
  period: 'day' | 'month' | null;
  used: number | null;
  remaining: number | null;
  exhausted: boolean;
  lastError?: string;
  lastErrorAt?: number;
}

export function quotaStatus(u: UsageState | undefined, quota: Quota | null, now: number): QuotaStatus {
  const r = rolled(u, now);
  const used = quota ? (quota.period === 'month' ? r.monthCount : r.dayCount) : null;
  return {
    usedDay: r.dayCount,
    usedMonth: r.monthCount,
    total: r.total,
    limit: quota?.limit ?? null,
    period: quota?.period ?? null,
    used,
    remaining: quota && used != null ? Math.max(0, quota.limit - used) : null,
    exhausted: !!quota && used != null && used >= quota.limit,
    lastError: r.lastError,
    lastErrorAt: r.lastErrorAt,
  };
}
