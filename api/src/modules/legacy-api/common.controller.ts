import {
  Body,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBasicAuth, ApiOkResponse, ApiOperation, ApiQuery, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { ApiKeyGuard } from '../../common/guards/api-key.guard';
import { Scopes } from '../../common/decorators/scopes.decorator';
import { PrismaService } from '../../database/prisma.service';
import { ProxyServerService } from '../proxy-engine/proxy-server.service';
import { hashToRange, parseCountryCodes, splitRangeForPriority } from '../../common/utils/fake-stats';
import { StickySettingsDto } from './dto';

@ApiTags('legacy-common')
@ApiSecurity('x-api-key')
@ApiBasicAuth()
@Controller('api/v1/common')
@UseGuards(ApiKeyGuard)
export class CommonController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: ProxyServerService,
  ) {}

  @ApiOperation({ summary: 'Spécification OpenAPI 3 de l’API publique /api/v1 (uniquement ces routes), pour générer un SDK.' })
  @Get('openapi.json')
  @Scopes('read:proxies')
  openapi() {
    const spec = JSON.parse(JSON.stringify((global as any).swaggerDocument ?? {}));
    const paths: Record<string, unknown> = {};
    for (const [path, val] of Object.entries(spec.paths ?? {})) if (path.startsWith('/api/v1/')) paths[path] = val;
    spec.paths = paths;
    spec.info = { ...(spec.info ?? {}), title: 'UHQ Panel OS — API publique v1', description: 'Authentification : en-tête X-API-Key (ou Basic/Bearer).' };
    return spec;
  }

  @ApiOperation({ summary: 'Statistiques globales du pool partagé (par provider et protocole).' })
  @ApiOkResponse({
    schema: {
      example: {
        status: 'success',
        data: {
          total_proxies: 154302,
          working_proxies: 121844,
          dead_proxies: 32458,
          by_provider: { Scraper: 140120, Manual: 14182 },
          by_protocol: { http: 98213, socks5: 56089 },
        },
      },
    },
  })
  @Get('pool_stats')
  @Scopes('read:pool')
  async poolStats() {
    // Agrégé par la base : avec des dizaines de milliers de proxies, tout charger en mémoire bloquait le panel.
    const rows = await this.prisma.backendProxy.groupBy({ by: ['provider', 'protocol', 'isWorking'], _count: { _all: true } });
    let total = 0;
    let working = 0;
    const byProvider: Record<string, number> = {};
    const byProto: Record<string, number> = {};
    for (const r of rows) {
      const n = r._count._all;
      total += n;
      if (r.isWorking) working += n;
      const name = r.provider || 'Unknown';
      byProvider[name] = (byProvider[name] ?? 0) + n;
      byProto[r.protocol] = (byProto[r.protocol] ?? 0) + n;
    }
    return {
      status: 'success',
      data: {
        total_proxies: total,
        working_proxies: working,
        dead_proxies: total - working,
        by_provider: byProvider,
        by_protocol: byProto,
      },
    };
  }

  /** Liste les catégories (ProxyPool) — utilisé par ex. pour peupler un sélecteur de catégorie. */
  @ApiOperation({ summary: 'Liste les catégories (ProxyPool) déclarées sur le panel.' })
  @ApiOkResponse({
    schema: { example: { status: 'success', data: [{ name: 'Résidentiel FR', antiVpnEnabled: true }, { name: 'Datacenter', antiVpnEnabled: false }] } },
  })
  @Get('pools')
  @Scopes('read:pool')
  async pools() {
    const pools = await this.prisma.proxyPool.findMany({
      orderBy: { name: 'asc' },
      select: { name: true, antiVpnEnabled: true },
    });
    return { status: 'success', data: pools };
  }

  @ApiOperation({ summary: 'Nombre de proxies fonctionnels dans le pool partagé.' })
  @ApiOkResponse({ schema: { example: { status: 'success', count: 121844 } } })
  @Get('available_count')
  @Scopes('read:pool')
  async availableCount() {
    const count = await this.prisma.backendProxy.count({ where: { isWorking: true } });
    return { status: 'success', count };
  }

  @ApiOperation({ summary: 'Liste les proxies fonctionnels du pool partagé (URLs upstream).' })
  @ApiQuery({ name: 'country', required: false, description: 'Code pays à 2 lettres (ex. FR)' })
  @ApiQuery({ name: 'protocol', required: false, enum: ['http', 'socks4', 'socks5'], description: 'Protocole' })
  @ApiQuery({ name: 'limit', required: false, type: Number, description: 'Nombre maximum de proxies à retourner' })
  @ApiOkResponse({
    schema: {
      example: {
        status: 'success',
        count: 1,
        data: [{ ip: '203.0.113.42', port: 8080, protocol: 'http', country: 'FR', provider: 'Scraper', url: 'http://203.0.113.42:8080', sticky_sessions: 3, latency_ms: 182 }],
      },
    },
  })
  @Get('proxies')
  @Scopes('read:pool')
  async proxies(
    @Query('country') country?: string,
    @Query('protocol') protocol?: string,
    @Query('limit') limit: string = '100',
  ) {
    const lim = Math.max(1, Math.min(500, parseInt(limit, 10) || 100));
    const where: any = { isWorking: true };
    if (country) where.country = country.toUpperCase();
    if (protocol) where.protocol = protocol.toLowerCase();
    const proxies = await this.prisma.backendProxy.findMany({
      where,
      take: lim,
      orderBy: { lastChecked: 'desc' },
    });
    const usageMap = this.engine.getSessionUsageMap();
    return {
      status: 'success',
      count: proxies.length,
      data: proxies.map((p) => ({
        ip: p.ip,
        port: p.port,
        protocol: p.protocol,
        country: p.country,
        provider: p.provider,
        url: `${p.protocol}://${p.ip}:${p.port}`,
        sticky_sessions: usageMap[p.id] ?? 0,
        latency_ms: p.averageLatency ? Math.round(p.averageLatency) : null,
      })),
    };
  }

  @ApiOperation({ summary: 'Liste les sessions "sticky" actives (attribution proxy figée par session).' })
  @ApiOkResponse({
    schema: {
      example: {
        status: 'success',
        count: 1,
        data: [{ username: 'u_ab12cd34', session_id: 'sess_1a2b3c', proxy_id: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890', remaining_seconds: 1420.5 }],
      },
    },
  })
  @Get('sticky-sessions')
  @Scopes('read:proxies')
  async stickySessions(@Req() req: any) {
    // Une clé à portée réduite ne voit que les sessions de SES comptes (avant : identifiants de tout le monde).
    const owner: string | undefined = req.user?.id;
    const mine = owner ? new Set((await this.prisma.userProxy.findMany({ where: { ownerId: owner }, select: { username: true } })).map((u) => u.username)) : null;
    const now = Date.now();
    const out: any[] = [];
    for (const [key, val] of this.engine.getSessions()) {
      const idx = key.indexOf(':');
      const username = idx >= 0 ? key.substring(0, idx) : key;
      const sessionId = idx >= 0 ? key.substring(idx + 1) : '';
      if (mine && !mine.has(username)) continue;
      out.push({
        username,
        session_id: sessionId,
        proxy_id: val.proxyId,
        remaining_seconds: Math.max(0, Math.round((val.expiresAt - now) / 100) / 10),
      });
    }
    return { status: 'success', count: out.length, data: out };
  }

  @ApiOperation({ summary: 'Déprécié — le TTL sticky est désormais géré par compte, pas globalement.' })
  @ApiOkResponse({ schema: { example: { status: 'success', message: 'Global TTL set, but sub-user settings take precedence.' } } })
  @Post('sticky-settings')
  @Scopes('write:proxies')
  stickySettings(@Body() _dto: StickySettingsDto) {
    // Deprecated path kept for compatibility — user-level TTL takes precedence.
    return {
      status: 'success',
      message: 'Global TTL set, but sub-user settings take precedence.',
    };
  }

  @ApiOperation({ summary: 'Nombre de proxies fonctionnels par pays, dans tout le pool partagé.' })
  @ApiOkResponse({ schema: { example: { status: 'success', data: { US: 42130, FR: 18422, DE: 12093 } } } })
  @Get('countries')
  @Scopes('read:pool')
  async countries() {
    const proxies = await this.prisma.backendProxy.findMany({
      where: { isWorking: true },
      select: { country: true },
    });
    const count: Record<string, number> = {};
    for (const p of proxies) {
      if (p.country) count[p.country] = (count[p.country] ?? 0) + 1;
    }
    const sorted = Object.fromEntries(
      Object.entries(count).sort(([, a], [, b]) => b - a),
    );
    return { status: 'success', data: sorted };
  }

  /**
   * Nombre de pays et d'IPs disponibles dans une catégorie (pool). Sans
   * `pool`, porte sur l'ensemble du pool partagé (toutes catégories).
   *
   * Une pool peut déclarer des pays simulés (`fakeCountries`) ; CHAQUE pays
   * de la liste a son propre nombre d'IP simulé (`fakeIpCountByCountry`,
   * tiré indépendamment dans `fakeIpCountMin..Max`), INDÉPENDAMMENT de
   * `alwaysOnline`. Ces chiffres s'AJOUTENT aux vraies stats (jamais un
   * remplacement) : une pool avec 0 vrai proxy affiche donc uniquement les
   * chiffres simulés, une pool avec du vrai stock affiche du réel + simulé
   * combiné.
   */
  @ApiOperation({ summary: 'Nombre de pays et d\'IPs disponibles dans une catégorie (ou tout le pool si omis).' })
  @ApiQuery({ name: 'pool', required: false, description: 'Nom de la catégorie/pool (vide = tout le pool)' })
  @ApiOkResponse({
    schema: {
      example: {
        status: 'success',
        pool: 'Résidentiel FR',
        data: { countries_count: 3, ip_count: 4821, proxy_count: 4821, by_country: { FR: 4200, BE: 400, CH: 221 } },
      },
    },
  })
  @Get('category-stats')
  @Scopes('read:pool')
  async categoryStats(@Query('pool') poolRaw?: string) {
    const pool = poolRaw?.trim() || undefined;
    const where: any = { isWorking: true };
    if (pool) where.pool = pool;
    const proxies = await this.prisma.backendProxy.findMany({
      where,
      select: { country: true, ip: true },
    });
    const byCountry: Record<string, number> = {};
    const ips = new Set<string>();
    for (const p of proxies) {
      ips.add(p.ip);
      if (p.country && p.country !== 'Unknown') {
        const code = p.country.trim().toUpperCase();
        byCountry[code] = (byCountry[code] ?? 0) + 1;
      }
    }
    let ipCount = ips.size;
    let proxyCount = proxies.length;

    if (pool) {
      // findUnique exigerait une égalité octet pour octet : un espace
      // insécable ou une double-espace collés par erreur dans le nom suffit
      // à rater silencieusement la pool (vu en prod). On matche donc sur le
      // nom normalisé (Unicode NFC + espaces internes réduits) plutôt que
      // sur la chaîne brute.
      const pools = await this.prisma.proxyPool.findMany();
      const target = normalizePoolName(pool);
      const poolRow = pools.find((p) => normalizePoolName(p.name) === target);
      const fakeByCountry = resolveFakeByCountry(poolRow);
      for (const [code, n] of Object.entries(fakeByCountry)) {
        if (!n) continue;
        byCountry[code] = (byCountry[code] ?? 0) + n;
        ipCount += n;
        proxyCount += n;
      }
    }

    const sortedByCountry = Object.fromEntries(
      Object.entries(byCountry).sort(([, a], [, b]) => b - a),
    );
    return {
      status: 'success',
      pool: pool || null,
      data: {
        countries_count: Object.keys(sortedByCountry).length,
        ip_count: ipCount,
        proxy_count: proxyCount,
        by_country: sortedByCountry,
      },
    };
  }
}

/** Unicode NFC + espaces (y compris insécables) réduits — tolère les artefacts de copier-coller dans le nom d'une pool. */
export function normalizePoolName(name: string): string {
  return name.normalize('NFC').replace(/\s+/g, ' ').trim();
}

type FakeStatsPool = {
  id: string;
  fakeCountries: string | null;
  fakePriorityCountries: string | null;
  fakeIpCountMin: number | null;
  fakeIpCountMax: number | null;
  fakeIpCountByCountry: unknown;
  fakeIpRotateSeconds: number | null;
};

/**
 * IP simulée par pays pour une pool. Si `fakeIpRotateSeconds` est actif, la
 * valeur de chaque pays est recalculée à la volée depuis l'heure courante
 * (fenêtre de N secondes) — elle change donc automatiquement toutes les N
 * secondes sans cron ni écriture en base. Sinon, lit la valeur stable
 * stockée (`fakeIpCountByCountry`, gérée par ProxyPoolsService). Dans les
 * deux cas, un pays listé dans `fakePriorityCountries` tire toujours plus
 * haut qu'un pays non-prioritaire (cf. splitRangeForPriority).
 */
export function resolveFakeByCountry(poolRow: FakeStatsPool | undefined): Record<string, number> {
  if (!poolRow) return {};
  const countries = parseCountryCodes(poolRow.fakeCountries);
  if (!countries.length) return {};

  const { fakeIpCountMin: min, fakeIpCountMax: max, fakeIpRotateSeconds: rotate, id } = poolRow;
  if (rotate && rotate > 0 && min != null && max != null) {
    const priority = parseCountryCodes(poolRow.fakePriorityCountries);
    const bucket = Math.floor(Date.now() / (rotate * 1000));
    const out: Record<string, number> = {};
    for (const c of countries) {
      const [subMin, subMax] = splitRangeForPriority(min, max, priority.includes(c));
      out[c] = hashToRange(`${id}:${c}:${bucket}`, subMin, subMax);
    }
    return out;
  }
  return (poolRow.fakeIpCountByCountry as Record<string, number> | null) ?? {};
}

