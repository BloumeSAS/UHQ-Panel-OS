/** Les trois origines d'un proxy du pool, telles qu'affichées dans la page Pool et l'API v2. */
export type ProxySource = 'manual' | 'scraped' | 'vpn';
export const PROXY_SOURCES: ProxySource[] = ['manual', 'scraped', 'vpn'];
/** Fournisseurs qui désignent un ajout volontaire (import à la main, addon Nodes) et non le scraper. */
const OWN_PROVIDERS = ['Manual', 'Node'];

/** Condition Prisma pour une origine donnée ({} = toutes). */
export function proxySourceWhere(source?: string): Record<string, unknown> {
  if (source === 'vpn') return { vpnKind: { not: null } };
  if (source === 'manual') return { vpnKind: null, provider: { in: OWN_PROVIDERS } };
  // `notIn` écarte les lignes sans fournisseur en SQL : elles viennent pourtant du scraper.
  if (source === 'scraped') return { vpnKind: null, OR: [{ provider: null }, { provider: { notIn: OWN_PROVIDERS } }] };
  return {};
}

export function proxySourceOf(row: { vpnKind?: string | null; provider?: string | null }): ProxySource {
  if (row.vpnKind) return 'vpn';
  return OWN_PROVIDERS.includes(row.provider ?? '') ? 'manual' : 'scraped';
}
