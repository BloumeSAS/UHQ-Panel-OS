// Fonction pure (sans import) : testée seule.
/** Indices (dans la liste du processus) des sorties que sing-box a refusées, lus dans sa sortie d'erreur (`outbound[3]`, `out3`, `endpoint[1]`…). */
export function shardFaultyIndexes(log: string, count: number): number[] {
  const found = new Set<number>();
  for (const m of log.matchAll(/(?:outbound|endpoint)\[(\d+)\]|\[out(\d+)\]|\bout(\d+)\b/g)) {
    const n = Number(m[1] ?? m[2] ?? m[3]);
    if (Number.isInteger(n) && n >= 0 && n < count) found.add(n);
  }
  return [...found];
}
