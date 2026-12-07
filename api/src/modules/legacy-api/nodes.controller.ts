import { BadRequestException, Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { randomUUID } from 'crypto';
import * as net from 'net';
import { ApiKeyGuard } from '../../common/guards/api-key.guard';
import { MasterKeyGuard } from '../../common/guards/master-key.guard';
import { PrismaService } from '../../database/prisma.service';

/** Identifiant de node accepté (généré par l'addon Nodes). */
const NODE_ID = /^[a-z0-9]{8,40}$/i;
/** Étiquette posée sur chaque ligne d'une node : `node:<id>,egress:<ip>`. */
const tagOf = (nodeId: string, egress: string) => `node:${nodeId},egress:${egress}`;
const MAX_LINES = 60_000;

interface SyncLine {
  url: string;
  host: string;
  port: number;
  egress: string;
  country?: string | null;
}

/**
 * Addon Nodes (serveurs IPv4 / IPv6 transformés en proxies) — clé API MAÎTRE uniquement (appel serveur-à-serveur de l'addon).
 * Une node n'entre JAMAIS dans le stock partagé : ses lignes n'existent que dans SA catégorie, créée à la demande de l'admin
 * (bouton « Créer la catégorie » de l'addon). Fournisseur « Node », étiquettes `node:<id>,egress:<ip>` (IP de sortie affichée dans le Pool).
 */
@ApiExcludeController()
@Controller('api/v1/nodes')
@UseGuards(ApiKeyGuard, MasterKeyGuard)
export class NodesController {
  constructor(private readonly prisma: PrismaService) {}

  private nodeId(v: unknown): string {
    const id = String(v ?? '');
    if (!NODE_ID.test(id)) throw new BadRequestException('nodeId invalide');
    return id;
  }

  /** Catégories existantes (l'addon vérifie que la catégorie de chaque node existe encore). */
  @Get('pools')
  async pools() {
    const rows = await this.prisma.proxyPool.findMany({ select: { name: true } });
    return { status: 'success', data: rows.map((r) => r.name) };
  }

  /** Crée la catégorie DÉDIÉE d'une node (nom rendu unique). Checker désactivé : la santé est suivie par l'addon (node en ligne ou non). */
  @Post('category')
  async category(@Body() body: { nodeId?: string; name?: string; color?: string; shared?: boolean }) {
    if (body?.shared) {
      // Catégorie COMMUNE à plusieurs nodes : réutilisée telle quelle si elle existe, sinon créée (checker désactivé).
      const name = String(body?.name ?? '').replace(/[^\p{L}\p{N} ._()\-#]/gu, '').trim().slice(0, 60);
      if (!name) throw new BadRequestException('Nom de catégorie requis');
      if (!(await this.prisma.proxyPool.findUnique({ where: { name } }))) {
        await this.prisma.proxyPool.create({
          data: { name, color: '#0ea5e9', description: "Catégorie commune des nodes — gérée par l'addon Nodes.", checkerEnabled: false },
        });
      }
      return { status: 'success', name };
    }
    const nodeId = this.nodeId(body?.nodeId);
    const base = String(body?.name ?? '').replace(/[^\p{L}\p{N} ._()\-#]/gu, '').trim().slice(0, 60) || `Node ${nodeId.slice(0, 6)}`;
    let name = base;
    for (let i = 2; await this.prisma.proxyPool.findUnique({ where: { name } }); i++) name = `${base} (${i})`;
    const color = /^#[0-9a-f]{6}$/i.test(String(body?.color ?? '')) ? String(body!.color) : '#0ea5e9';
    await this.prisma.proxyPool.create({
      data: { name, color, description: `Node ${nodeId} — gérée par l'addon Nodes (ne pas y ajouter d'autres proxies).`, checkerEnabled: false },
    });
    return { status: 'success', name };
  }

  /**
   * Remplace l'ensemble des lignes d'une node par `lines` (ajout, mise à jour, suppression des IP disparues) dans sa catégorie.
   * `online` = état de la node : hors ligne, ses lignes restent visibles mais ne sont plus choisies par le moteur.
   */
  @Post('sync')
  async sync(@Body() body: { nodeId?: string; pool?: string; online?: boolean; lines?: SyncLine[] }) {
    const nodeId = this.nodeId(body?.nodeId);
    const pool = String(body?.pool ?? '');
    if (!pool || !(await this.prisma.proxyPool.findUnique({ where: { name: pool } }))) {
      // Catégorie supprimée dans le panel : on retire les lignes de la node (elles ne doivent jamais tomber dans le stock partagé).
      const removed = await this.prisma.backendProxy.deleteMany({ where: { tags: { startsWith: `node:${nodeId},` } } });
      return { status: 'success', poolMissing: true, removed: removed.count };
    }
    const lines = (Array.isArray(body?.lines) ? body!.lines : []).slice(0, MAX_LINES).filter((l) => {
      try {
        const u = new URL(String(l.url));
        return (u.protocol === 'http:' || u.protocol === 'socks5:') && net.isIP(String(l.egress)) > 0 && Number(l.port) > 0 && Number(l.port) < 65536 && !!l.host;
      } catch {
        return false;
      }
    });
    const online = body?.online !== false;
    const existing = await this.prisma.backendProxy.findMany({ where: { tags: { startsWith: `node:${nodeId},` } }, select: { id: true, url: true } });
    const known = new Map(existing.map((e) => [e.url, e.id]));
    const wanted = new Set(lines.map((l) => l.url));

    const stale = existing.filter((e) => !wanted.has(e.url)).map((e) => e.id);
    for (let i = 0; i < stale.length; i += 1000) await this.prisma.backendProxy.deleteMany({ where: { id: { in: stale.slice(i, i + 1000) } } });

    const fresh = lines.filter((l) => !known.has(l.url));
    for (let i = 0; i < fresh.length; i += 1000) {
      // Une URL déjà présente ailleurs (ancienne node supprimée…) : remplacée par celle-ci.
      const chunk = fresh.slice(i, i + 1000);
      await this.prisma.backendProxy.deleteMany({ where: { url: { in: chunk.map((l) => l.url) } } });
      await this.prisma.backendProxy.createMany({
        data: chunk.map((l) => ({
          id: randomUUID(),
          url: l.url,
          protocol: new URL(l.url).protocol.replace(':', ''),
          ip: String(l.host),
          port: Number(l.port),
          country: /^[A-Z]{2}$/.test(String(l.country ?? '')) ? String(l.country) : null,
          provider: 'Node',
          pool,
          isWorking: online,
          tags: tagOf(nodeId, String(l.egress)),
        })),
        skipDuplicates: true,
      });
    }
    // État et catégorie des lignes conservées (la node peut repasser en ligne / hors ligne, la catégorie avoir été renommée).
    await this.prisma.backendProxy.updateMany({
      // Seulement les lignes qui diffèrent : avant, les 50 000 lignes d'une node étaient réécrites à chaque synchronisation (toutes les 2 min).
      where: {
        tags: { startsWith: `node:${nodeId},` },
        OR: [{ isWorking: !online }, { pool: { not: pool } }, { pool: null }, { isBlacklisted: true }, { archived: true }, ...(online ? [{ failCount: { gt: 0 } }] : [])],
      },
      data: { isWorking: online, pool, isBlacklisted: false, archived: false, ...(online ? { failCount: 0 } : {}) },
    });
    return { status: 'success', total: lines.length, added: fresh.length, removed: stale.length };
  }

  /** Retire toutes les lignes d'une node ; supprime aussi sa catégorie si demandé (et si elle ne contient plus rien d'autre). */
  @Post('remove')
  async remove(@Body() body: { nodeId?: string; pool?: string; deletePool?: boolean }) {
    const nodeId = this.nodeId(body?.nodeId);
    const removed = await this.prisma.backendProxy.deleteMany({ where: { tags: { startsWith: `node:${nodeId},` } } });
    let poolDeleted = false;
    const pool = String(body?.pool ?? '');
    if (body?.deletePool && pool) {
      const others = await this.prisma.backendProxy.count({ where: { pool } });
      const users = await this.prisma.userProxy.count({ where: { pool } });
      if (others === 0 && users === 0) {
        await this.prisma.proxyPool.deleteMany({ where: { name: pool } });
        poolDeleted = true;
      }
    }
    return { status: 'success', removed: removed.count, poolDeleted };
  }
}
