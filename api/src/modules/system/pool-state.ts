/** État public d'une catégorie de proxies (pur, testé). Les listes scrapées ont naturellement beaucoup de morts : pas de seuil en %. */
export type PoolState = 'operational' | 'degraded' | 'outage' | 'empty';

export function poolState(total: number, working: number, baseline: number | undefined, alwaysOnline = false): PoolState {
  if (total === 0) return 'empty';
  if (alwaysOnline) return 'operational';
  if (working === 0) return 'outage';
  if (working < 3 && total >= 10) return 'degraded'; // presque vide
  if (baseline !== undefined && baseline >= 10 && working < baseline / 2) return 'degraded'; // chute brutale
  return 'operational';
}

/** Moyenne glissante lente : une chute reste signalée le temps que le nouveau niveau devienne « normal ». */
export function nextBaseline(baseline: number | undefined, working: number): number {
  return baseline === undefined ? working : baseline * 0.99 + working * 0.01;
}
