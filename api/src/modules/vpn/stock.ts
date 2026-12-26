/**
 * Entretien du STOCK de VPN. Les listes publiques en publient des centaines de milliers, presque tous morts ou en double : sans limite,
 * la table des proxies dépassait le million de lignes et ralentissait tout le panel. Ici : suppression des morts, des copies et du surplus.
 */
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { vpnUrlOf } from './identity';

const DELETE_BATCH = 50_000;
const IDENTITY_MARKER = '__vpn.identity';

/** PostgreSQL annule une des deux écritures qui se bloquent (40P01) : la nôtre se rejoue. */
async function retry<T>(job: () => PromiseLike<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await job();
    } catch (e) {
      if (attempt >= 5 || !/40P01|deadlock/i.test((e as Error).message)) throw e;
      await new Promise((r) => setTimeout(r, attempt * 500));
    }
  }
}

export function countVpn(prisma: PrismaService): Promise<number> {
  return prisma.backendProxy.count({ where: { vpnKind: { not: null } } });
}

/** `b.id` absent de cette liste (anti-jointure : tient avec des dizaines de milliers d'identifiants). */
const notIn = (ids: string[]) => Prisma.sql`NOT EXISTS (SELECT 1 FROM unnest(${ids}::text[]) AS k(id) WHERE k.id = b.id)`;

/**
 * Supprime les VPN morts (`minFails` échecs) et renvoie leurs URL : liens de listes publiques et configurations venant d'une source. Un fichier
 * OpenVPN / WireGuard importé à la
 * main (abonnement personnel) n'est jamais supprimé tout seul.
 */
export async function purgeDeadVpn(prisma: PrismaService, keepIds: string[], minFails = 3): Promise<string[]> {
  const rows = await retry(
    () => prisma.$queryRaw<{ url: string }[]>`
      DELETE FROM "BackendProxy" AS b
      WHERE b."vpnKind" IS NOT NULL AND NOT b."isBlacklisted" AND NOT b."isWorking" AND b."failCount" >= ${minFails}
        AND (b."vpnKind" = 'link' OR b.tags LIKE 'vpnsrc:%')
        AND ${notIn(keepIds)}
      RETURNING b.url`,
  );
  return rows.map((r) => r.url);
}

/** Supprime ces doublons d'IP de sortie, avec la même exception que ci-dessus (fichier personnel importé à la main : gardé). */
export function deleteDuplicateVpn(prisma: PrismaService, ids: string[]): Promise<{ id: string; url: string }[]> {
  return retry(
    () => prisma.$queryRaw<{ id: string; url: string }[]>`
      DELETE FROM "BackendProxy" AS b
      WHERE b.id = ANY(${ids}::text[]) AND b."vpnKind" IS NOT NULL AND NOT b."isBlacklisted"
        AND (b."vpnKind" = 'link' OR b.tags LIKE 'vpnsrc:%')
      RETURNING b.id, b.url`,
  );
}

/**
 * Ramène le stock à `cap` configurations (0 = sans limite). Gardés dans l'ordre : fichiers importés à la main, lignes blacklistées et
 * imports pas encore essayés (`pending`), puis ceux qui marchent, puis les jamais essayés, puis ceux en échec ; à état égal, UN par
 * serveur (adresse + port + protocole) d'abord.
 */
export async function capVpn(prisma: PrismaService, cap: number, pending: string[] = []): Promise<number> {
  if (cap <= 0 || (await countVpn(prisma)) <= cap) return 0;
  const keep = await prisma.$queryRaw<{ id: string }[]>`
    SELECT id FROM (
      SELECT id, "lastChecked",
        CASE WHEN "isBlacklisted" OR p.pid IS NOT NULL OR ("vpnKind" <> 'link' AND COALESCE(tags, '') NOT LIKE 'vpnsrc:%') THEN 0 ELSE 1 END AS protege,
        CASE WHEN "isWorking" THEN 0 WHEN "failCount" = 0 THEN 1 WHEN "failCount" < 3 THEN 2 ELSE 3 END AS etat,
        row_number() OVER (PARTITION BY ip, port, protocol ORDER BY "isWorking" DESC, "failCount", "lastChecked" DESC, id) AS rang_serveur
      FROM "BackendProxy" LEFT JOIN unnest(${pending}::text[]) AS p(pid) ON p.pid = id
      WHERE "vpnKind" IS NOT NULL
    ) AS x
    ORDER BY protege, etat, rang_serveur, "lastChecked" DESC, id
    LIMIT ${cap}`;
  const ids = keep.map((k) => k.id);
  let removed = 0;
  for (;;) {
    const n = await retry(
      () => prisma.$executeRaw`
        DELETE FROM "BackendProxy" WHERE id IN (
          SELECT b.id FROM "BackendProxy" AS b WHERE b."vpnKind" IS NOT NULL AND ${notIn(ids)} LIMIT ${DELETE_BATCH}
        )`,
    );
    removed += n;
    if (n < DELETE_BATCH) return removed;
  }
}

/**
 * Une seule fois : les lignes créées avant la 2.32 avaient une URL qui dépendait du nom affiché. Copies d'un même serveur supprimées
 * (la meilleure est gardée) et URL réécrites, sinon la prochaine synchronisation des sources recréerait tout le stock en double.
 */
export async function normalizeVpnUrls(prisma: PrismaService): Promise<number> {
  if (await prisma.setting.findUnique({ where: { key: IDENTITY_MARKER } })) return 0;
  const best = new Map<string, { id: string; score: number; old: string }>();
  const losers: string[] = [];
  let cursor = '';
  for (;;) {
    const rows = await prisma.backendProxy.findMany({
      where: { vpnKind: { not: null }, id: { gt: cursor } },
      orderBy: { id: 'asc' },
      take: 5000,
      select: { id: true, url: true, vpnKind: true, vpnConfig: true, ip: true, port: true, isWorking: true, failCount: true, tags: true },
    });
    if (rows.length === 0) break;
    cursor = rows[rows.length - 1].id;
    for (const r of rows) {
      if (!r.vpnConfig) continue;
      const url = vpnUrlOf({ kind: r.vpnKind!, host: r.ip, port: r.port, config: r.vpnConfig });
      const score = (r.isWorking ? 1000 : 0) + (r.tags ? 100 : 0) - Math.min(99, r.failCount);
      const seen = best.get(url);
      if (!seen) best.set(url, { id: r.id, score, old: r.url });
      else if (score > seen.score) {
        losers.push(seen.id);
        best.set(url, { id: r.id, score, old: r.url });
      } else losers.push(r.id);
    }
  }
  for (let i = 0; i < losers.length; i += 5000) await retry(() => prisma.backendProxy.deleteMany({ where: { id: { in: losers.slice(i, i + 5000) } } }));
  const renames = [...best.entries()].filter(([url, v]) => url !== v.old);
  for (let i = 0; i < renames.length; i += 1000) {
    const values = Prisma.join(renames.slice(i, i + 1000).map(([url, v]) => Prisma.sql`(${v.id}::text, ${url}::text)`));
    await retry(() => prisma.$executeRaw`UPDATE "BackendProxy" AS b SET url = v.url FROM (VALUES ${values}) AS v(id, url) WHERE b.id = v.id`);
  }
  await prisma.setting.upsert({ where: { key: IDENTITY_MARKER }, create: { key: IDENTITY_MARKER, value: new Date().toISOString() }, update: {} });
  return losers.length;
}

/** Après une grosse suppression : rend la place au disque (sinon PostgreSQL continue de parcourir les pages vides). Verrouille la table quelques secondes. */
export async function compactProxyTable(prisma: PrismaService): Promise<void> {
  await prisma.$executeRawUnsafe('VACUUM (FULL, ANALYZE) "BackendProxy"');
}
