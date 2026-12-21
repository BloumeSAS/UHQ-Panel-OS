import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, Post, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { ApiKeyGuard } from '../../common/guards/api-key.guard';
import { Scopes } from '../../common/decorators/scopes.decorator';
import { PrismaService } from '../../database/prisma.service';
import { SettingsService } from '../../config/settings.service';
import { ProxyServerService } from '../proxy-engine/proxy-server.service';
import { parseProxyLine } from '../../common/utils/proxy-parse';
import { PROXY_SOURCES, proxySourceOf, proxySourceWhere } from '../../common/utils/proxy-source';
import { BYTES_PER_GB } from '../../common/utils/units';
import { normalizePoolName, resolveFakeByCountry } from '../legacy-api/common.controller';
import { NoBasicAuthGuard, V2ExceptionFilter, ownerOf, pageMeta, paging, requireMaster } from './v2.common';
import { ImportProxiesDto } from './v2.dto';

const gb = (bytes: number) => Math.round((bytes / BYTES_PER_GB) * 10000) / 10000;

@ApiTags('v2')
@ApiSecurity('x-api-key')
@ApiBearerAuth()
@Controller('api/v2')
@UseGuards(NoBasicAuthGuard, ApiKeyGuard)
@UseFilters(V2ExceptionFilter)
export class V2CoreController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: ProxyServerService,
    private readonly settings: SettingsService,
  ) {}

  @ApiOperation({ summary: 'Who am I: key type and scopes.' })
  @Get('me')
  me(@Req() req: any) {
    const key = req.apiKey;
    return { status: 'success', data: key ? { type: 'scoped', name: key.name, scopes: JSON.parse(key.scopes), expires_at: key.expiresAt ?? null } : { type: 'master', scopes: ['*'] } };
  }

  @ApiOperation({ summary: 'Public proxy endpoint (host and port).' })
  @Get('endpoint')
  @Scopes('read:proxies')
  endpoint() {
    return { status: 'success', data: { host: this.settings.get('publicProxyHost'), port: Number(this.settings.get('publicProxyPort')) } };
  }

  @ApiOperation({ summary: 'Traffic balance of your accounts (all accounts with the master key).' })
  @Get('balance')
  @Scopes('read:stats')
  async balance(@Req() req: any) {
    const owner = ownerOf(req);
    const where = owner ? { ownerId: owner } : {};
    const [sum, unlimited, count] = await Promise.all([
      this.prisma.userProxy.aggregate({ where, _sum: { totalBytesSent: true, totalBytesReceived: true, totalGb: true } }),
      this.prisma.userProxy.count({ where: { ...where, totalGb: { lte: 0 } } }),
      this.prisma.userProxy.count({ where }),
    ]);
    const used = gb(Number(sum._sum.totalBytesSent ?? 0n) + Number(sum._sum.totalBytesReceived ?? 0n));
    const limit = sum._sum.totalGb ?? 0;
    // Un seul compte illimité rend le total sans limite : pas de « reste » trompeur.
    return { status: 'success', data: { accounts: count, unlimited_accounts: unlimited, used_gb: used, limit_gb: unlimited ? null : limit, remaining_gb: unlimited ? null : Math.max(0, Math.round((limit - used) * 10000) / 10000) } };
  }

  @ApiOperation({ summary: 'Active sticky sessions (your accounts only with a scoped key).' })
  @Get('sessions')
  @Scopes('read:proxies')
  async sessions(@Req() req: any) {
    const owner = ownerOf(req);
    const mine = owner ? new Set((await this.prisma.userProxy.findMany({ where: { ownerId: owner }, select: { username: true } })).map((u) => u.username)) : null;
    const now = Date.now();
    const data: { username: string; session_id: string; proxy_id: string; remaining_seconds: number }[] = [];
    for (const [key, v] of this.engine.getSessions()) {
      const i = key.indexOf(':');
      const username = i >= 0 ? key.slice(0, i) : key;
      if (mine && !mine.has(username)) continue;
      data.push({ username, session_id: i >= 0 ? key.slice(i + 1) : '', proxy_id: v.proxyId, remaining_seconds: Math.max(0, Math.round((v.expiresAt - now) / 1000)) });
    }
    return { status: 'success', count: data.length, data };
  }

  @ApiOperation({ summary: 'Pool statistics by origin, protocol and provider.' })
  @Get('pool/stats')
  @Scopes('read:pool')
  async poolStats() {
    const rows = await this.prisma.backendProxy.groupBy({ by: ['provider', 'protocol', 'vpnKind', 'isWorking', 'isBlacklisted'], _count: { _all: true } });
    const out = { total: 0, working: 0, dead: 0, blacklisted: 0, by_source: { manual: 0, scraped: 0, vpn: 0 } as Record<string, number>, by_protocol: {} as Record<string, number>, by_provider: {} as Record<string, number> };
    for (const r of rows) {
      const n = r._count._all;
      out.total += n;
      out[r.isWorking ? 'working' : 'dead'] += n;
      if (r.isBlacklisted) out.blacklisted += n;
      out.by_source[proxySourceOf(r)] += n;
      out.by_protocol[r.protocol] = (out.by_protocol[r.protocol] ?? 0) + n;
      const provider = r.provider || 'Unknown';
      out.by_provider[provider] = (out.by_provider[provider] ?? 0) + n;
    }
    return { status: 'success', data: out };
  }

  @ApiOperation({ summary: 'Working proxies of the pool (no upstream credentials).' })
  @ApiQuery({ name: 'country', required: false })
  @ApiQuery({ name: 'protocol', required: false })
  @ApiQuery({ name: 'category', required: false })
  @ApiQuery({ name: 'source', required: false, enum: PROXY_SOURCES })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false, description: '1-1000, default 100' })
  @Get('pool/proxies')
  @Scopes('read:pool')
  async poolProxies(@Query() q: Record<string, string>) {
    const where: any = { ...proxySourceWhere(q.source), isWorking: true, isBlacklisted: false };
    if (q.country) where.country = String(q.country).toUpperCase();
    if (q.protocol) where.protocol = String(q.protocol).toLowerCase();
    if (q.category) where.pool = String(q.category);
    const p = paging(q.page, q.limit, 1000);
    const [total, rows] = await Promise.all([
      this.prisma.backendProxy.count({ where }),
      this.prisma.backendProxy.findMany({ where, take: p.take, skip: p.skip, orderBy: [{ lastChecked: 'desc' }, { id: 'asc' }] }),
    ]);
    const usage = this.engine.getSessionUsageMap();
    return {
      status: 'success',
      ...pageMeta(p, total),
      // Une ligne VPN désigne un tunnel interne : son adresse n'a aucun sens pour un client.
      data: rows.map((r) => ({
        id: r.id,
        source: proxySourceOf(r),
        ip: r.vpnKind ? null : r.ip,
        port: r.vpnKind ? null : r.port,
        protocol: r.vpnKind ? r.vpnKind : r.protocol,
        country: r.country,
        category: r.pool,
        latency_ms: r.averageLatency ? Math.round(r.averageLatency) : null,
        sticky_sessions: usage[r.id] ?? 0,
      })),
    };
  }

  @ApiOperation({ summary: 'Import proxies into the pool (master key).' })
  @Post('pool/proxies')
  @Scopes('write:proxies')
  async importProxies(@Req() req: any, @Body() dto: ImportProxiesDto) {
    requireMaster(req);
    const category = dto.category || null;
    if (category && !(await this.prisma.proxyPool.findFirst({ where: { name: category }, select: { id: true } }))) throw new BadRequestException('Unknown category');
    let invalid = 0;
    const rows = new Map<string, any>();
    for (const line of dto.proxies) {
      const parsed = parseProxyLine(line);
      if (!parsed) { invalid++; continue; }
      const url = `${parsed.protocol}://${parsed.auth ? `${parsed.auth}@` : ''}${parsed.ip}:${parsed.port}`;
      rows.set(url, { url, ip: parsed.ip, port: parsed.port, protocol: parsed.protocol });
    }
    // Même règle que l'import du panel : un proxy déjà connu est réactivé et rangé dans la catégorie demandée.
    for (const row of rows.values()) {
      await this.prisma.backendProxy.upsert({
        where: { url: row.url },
        create: { ...row, provider: 'Manual', isWorking: true, pool: category },
        update: { isWorking: true, isBlacklisted: false, archived: false, failCount: 0, pool: category },
      });
    }
    return { status: 'success', data: { imported: rows.size, invalid } };
  }

  @ApiOperation({ summary: 'Delete one proxy of the pool (master key).' })
  @Delete('pool/proxies/:id')
  @Scopes('write:proxies')
  async deleteProxy(@Req() req: any, @Param('id') id: string) {
    requireMaster(req);
    const { count } = await this.prisma.backendProxy.deleteMany({ where: { id } });
    if (!count) throw new NotFoundException('Proxy not found');
    return { status: 'success' };
  }

  @ApiOperation({ summary: 'Categories with their working / total counts (simulated countries included).' })
  @Get('categories')
  @Scopes('read:pool')
  async categories() {
    const [pools, rows] = await Promise.all([
      this.prisma.proxyPool.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.backendProxy.groupBy({ by: ['pool', 'country', 'isWorking'], _count: { _all: true } }),
    ]);
    return {
      status: 'success',
      data: pools.map((pool) => {
        const byCountry: Record<string, number> = {};
        let total = 0;
        let working = 0;
        for (const r of rows) {
          if (r.pool !== pool.name) continue;
          total += r._count._all;
          if (!r.isWorking) continue;
          working += r._count._all;
          if (r.country && r.country !== 'Unknown') byCountry[r.country.toUpperCase()] = (byCountry[r.country.toUpperCase()] ?? 0) + r._count._all;
        }
        for (const [code, n] of Object.entries(resolveFakeByCountry(pool))) {
          if (!n) continue;
          byCountry[code] = (byCountry[code] ?? 0) + n;
          total += n;
          working += n;
        }
        return { name: normalizePoolName(pool.name), anti_vpn: pool.antiVpnEnabled, total, working, countries: byCountry };
      }),
    };
  }

  @ApiOperation({ summary: 'Working proxies per country.' })
  @ApiQuery({ name: 'category', required: false })
  @Get('pool/countries')
  @Scopes('read:pool')
  async countries(@Query('category') category?: string) {
    const rows = await this.prisma.backendProxy.groupBy({ by: ['country'], where: { isWorking: true, ...(category ? { pool: String(category) } : {}) }, _count: { _all: true } });
    return { status: 'success', data: Object.fromEntries(rows.filter((r) => r.country).map((r) => [r.country as string, r._count._all] as const).sort((a, b) => b[1] - a[1])) };
  }

  @ApiOperation({ summary: 'Live engine figures and today traffic (master key).' })
  @Get('stats/live')
  @Scopes('read:stats')
  async live(@Req() req: any) {
    requireMaster(req);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const [total, working, banned, sum] = await Promise.all([
      this.prisma.backendProxy.count(),
      this.prisma.backendProxy.count({ where: { isWorking: true, isBlacklisted: false } }),
      this.prisma.backendProxy.count({ where: { isBlacklisted: true } }),
      this.prisma.proxyUsage.aggregate({ where: { date: { gte: today } }, _sum: { bytesSent: true, bytesReceived: true, requests: true } }),
    ]);
    return {
      status: 'success',
      data: {
        active_threads: [...this.engine.getActiveThreads().values()].reduce((a, b) => a + b, 0),
        active_sessions: this.engine.getSessions().size,
        pool: { total, working, blacklisted: banned },
        today: { total_gb: gb((sum._sum.bytesSent ?? 0) + (sum._sum.bytesReceived ?? 0)), requests: sum._sum.requests ?? 0 },
      },
    };
  }

  @ApiOperation({ summary: 'Top hosts over a period, all accounts (master key).' })
  @ApiQuery({ name: 'period', required: false, enum: ['day', 'week', 'month', 'year'] })
  @Get('stats/top-hosts')
  @Scopes('read:stats')
  async topHosts(@Req() req: any, @Query('period') p?: string) {
    requireMaster(req);
    const days = { day: 1, week: 7, month: 30, year: 365 }[p ?? 'week'] ?? 7;
    const rows = await this.prisma.proxyUsage.groupBy({ by: ['hostname'], where: { date: { gte: new Date(Date.now() - days * 86400_000) } }, _sum: { bytesSent: true, bytesReceived: true, requests: true } });
    return {
      status: 'success',
      data: rows
        .map((r) => ({ hostname: r.hostname, gb: gb((r._sum.bytesSent ?? 0) + (r._sum.bytesReceived ?? 0)), requests: r._sum.requests ?? 0 }))
        .sort((a, b) => b.gb - a.gb)
        .slice(0, 50),
    };
  }
}
