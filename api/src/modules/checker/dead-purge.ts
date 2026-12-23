/**
 * Critère de purge des proxies morts (pur, testé). Jamais purgés : blacklistés (leur ligne empêche un re-scrape de les réactiver),
 * tunnels VPN et lignes d'une node (gérés par leur service), catégories « toujours en ligne » ou sans checker (état figé).
 */
export type PurgeMode = 'off' | 'archived' | 'ko';

export function parsePurgeMode(v: string | null | undefined): PurgeMode {
  return v === 'archived' || v === 'ko' ? v : 'off';
}

export function purgeWhere(mode: PurgeMode, opts: { includeManual: boolean; keepPools: string[] }): Record<string, unknown> | null {
  if (mode === 'off') return null;
  const keptProviders = opts.includeManual ? ['Node'] : ['Node', 'Manual'];
  const and: Record<string, unknown>[] = [
    { isBlacklisted: false },
    { vpnKind: null },
    // `provider` et `pool` sont nullables : un `notIn` seul exclurait les NULL.
    { OR: [{ provider: null }, { provider: { notIn: keptProviders } }] },
  ];
  if (opts.keepPools.length) and.push({ OR: [{ pool: null }, { pool: { notIn: opts.keepPools } }] });
  // `ko` exige un échec CONFIRMÉ par le checker (failCount) : une simple mise à l'écart par le moteur est revérifiée d'abord.
  and.push(mode === 'archived' ? { archived: true } : { isWorking: false, failCount: { gte: 1 } });
  return { AND: and };
}
