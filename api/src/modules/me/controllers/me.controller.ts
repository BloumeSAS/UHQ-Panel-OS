import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  HttpStatus,
  Post,
  NotFoundException,
  Param,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import type { JwtUser } from '../../../common/guards/jwt-auth.guard';
import { PrismaService } from '../../../database/prisma.service';
import { SettingsService } from '../../../config/settings.service';
import { ProxyServerService } from '../../proxy-engine/proxy-server.service';
import { buildStickyList, formatSubUser } from '../../../common/utils/proxy-format';
import { buildPoolEndpointMap, resolveConnectionEndpoint, resolveHostPortSync } from '../../../common/utils/connection-endpoint';
import { t } from '../../../common/utils/i18n';
import { BYTES_PER_GB } from '../../../common/utils/units';
import { AnalyticsService, clampDays, safeTz } from '../../analytics/analytics.service';
import { SystemService } from '../../system/system.service';
import { accountStatus } from '../../../common/utils/account-status';

type Period = 'week' | 'month' | 'year' | 'all';
function periodStart(period: Period): Date {
  const now = Date.now();
  switch (period) {
    case 'week':
      return new Date(now - 7 * 86400_000);
    case 'month':
      return new Date(now - 30 * 86400_000);
    case 'year':
      return new Date(now - 365 * 86400_000);
    default:
      return new Date(2000, 0, 1);
  }
}

/** Espace utilisateur : un USER ne voit QUE les comptes proxy qui lui sont assignés. */
@ApiTags('panel-me')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('api/panel/me')
export class PanelMeController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly engine: ProxyServerService,
    private readonly analytics: AnalyticsService,
    private readonly system: SystemService,
  ) {}

  private readonly lastTest = new Map<string, number>();

  @Get('proxies')
  async proxies(@CurrentUser() me: JwtUser) {
    const list = await this.prisma.userProxy.findMany({ where: { ownerId: me.id } });
    const poolMap = await buildPoolEndpointMap(this.prisma, list.map((u) => u.pool));
    return {
      status: 'success',
      data: list.map((u) => {
        const { host, port } = resolveHostPortSync(this.settings, u, u.pool ? poolMap.get(u.pool) : null);
        return {
          ...formatSubUser(u),
          port: u.port ?? null,
          domain: u.domain ?? null,
          effective_host: host,
          effective_port: port,
        };
      }),
    };
  }

  @ApiParam({ name: 'id', description: 'ID du sous-utilisateur proxy' })
  @ApiQuery({ name: 'period', required: false, enum: ['week', 'month', 'year', 'all'], description: 'Période de statistiques' })
  @Get('proxies/:id/usage')
  async usage(
    @CurrentUser() me: JwtUser,
    @Param('id') id: string,
    @Query('period') period: Period = 'week',
  ) {
    const proxy = await this.ownedProxy(me, id);
    const start = periodStart(period);
    const where = { userProxyId: proxy.id, date: { gte: start } };
    // Sommes côté DB (`aggregate`) + seules les 100 lignes affichées sont
    // chargées — avant, TOUTES les lignes de la période étaient chargées en
    // mémoire juste pour être sommées en JS puis tronquées à 100 pour l'UI.
    // Graphique par jour + top domaines agrégés côté DB sur TOUTE la période :
    // avant, ils étaient recalculés côté client à partir des seules 100
    // dernières lignes (hôte × jour) — jours et domaines tronqués dès qu'un
    // compte visitait plus de ~100 domaines sur la période.
    const [totals, recent, daily, domains] = await Promise.all([
      this.prisma.proxyUsage.aggregate({
        where,
        _sum: { bytesSent: true, bytesReceived: true, requests: true },
      }),
      this.prisma.proxyUsage.findMany({ where, orderBy: { date: 'desc' }, take: 100 }),
      this.prisma.proxyUsage.groupBy({
        by: ['date'],
        where,
        _sum: { bytesSent: true, bytesReceived: true, requests: true },
        orderBy: { date: 'asc' },
      }),
      this.prisma.proxyUsage.groupBy({
        by: ['hostname'],
        where,
        _sum: { requests: true, bytesSent: true, bytesReceived: true },
        orderBy: { _sum: { requests: 'desc' } },
        take: 10,
      }),
    ]);
    const sent = totals._sum.bytesSent ?? 0;
    const received = totals._sum.bytesReceived ?? 0;
    const requests = totals._sum.requests ?? 0;
    const active = this.engine.getActiveThreads().get(proxy.username) ?? 0;
    return {
      status: 'success',
      period,
      total_stats: {
        bytesSent: sent,
        bytesReceived: received,
        totalGb: Math.round(((sent + received) / BYTES_PER_GB) * 10000) / 10000,
        requests,
        active_threads: active,
        threads_limit: proxy.threadsLimit,
      },
      usage: recent.map((r) => ({
        hostname: r.hostname,
        bytesSent: r.bytesSent,
        bytesReceived: r.bytesReceived,
        requests: r.requests,
        date: r.date,
      })),
      daily: daily.map((d) => ({
        date: d.date,
        bytes: (d._sum.bytesSent ?? 0) + (d._sum.bytesReceived ?? 0),
        requests: d._sum.requests ?? 0,
      })),
      top_domains: domains.map((d) => ({
        hostname: d.hostname,
        requests: d._sum.requests ?? 0,
        bytes: (d._sum.bytesSent ?? 0) + (d._sum.bytesReceived ?? 0),
      })),
    };
  }

  /**
   * Activité d'un de MES comptes : heures/jours les plus actifs, tendance
   * journalière (page « Mon activité » de l'addon Analyse). `tz` = fuseau du navigateur.
   */
  /** « Pourquoi ça ne marche pas ? » : dernières connexions refusées de MON compte, avec la cause. */
  @ApiParam({ name: 'id', description: 'ID du sous-utilisateur proxy' })
  @Get('proxies/:id/failures')
  async failures(@CurrentUser() me: JwtUser, @Param('id') id: string) {
    const proxy = await this.ownedProxy(me, id);
    const host = await resolveConnectionEndpoint(this.prisma, this.settings, proxy);
    return {
      status: 'success',
      data: { events: this.engine.getAccountFailures(proxy.username, 50), account: accountStatus(proxy as any), endpoint: host },
    };
  }

  /** Dernières requêtes servies de MON compte : hôte, durée, octets. Aucune information sur l'amont. */
  /** « Tester ma connexion » : une vraie requête via MON compte. Seuls l'IP de sortie, le pays et la latence sont renvoyés (jamais l'amont, le FAI ni le port interne). */
  @ApiParam({ name: 'id', description: 'ID du sous-utilisateur proxy' })
  @Post('proxies/:id/test')
  async testConnection(@CurrentUser() me: JwtUser, @Param('id') id: string) {
    const proxy = await this.ownedProxy(me, id);
    const last = this.lastTest.get(proxy.id) ?? 0;
    if (Date.now() - last < 10_000) throw new HttpException('Too many tests, retry in a few seconds', HttpStatus.TOO_MANY_REQUESTS);
    this.lastTest.set(proxy.id, Date.now());
    if (this.lastTest.size > 5000) this.lastTest.delete(this.lastTest.keys().next().value as string);
    const r: any = await this.system.testAccount(proxy.id);
    return {
      status: 'success',
      data: { ok: !!r.ok, latencyMs: r.ms ?? null, ip: r.ok ? r.ip : null, country: r.ok ? r.country ?? null : null, reason: r.ok ? null : r.reason ?? (r.status ? 'upstream' : 'unreachable') },
    };
  }

  @ApiParam({ name: 'id', description: 'ID du sous-utilisateur proxy' })
  @Get('proxies/:id/requests')
  async requests(@CurrentUser() me: JwtUser, @Param('id') id: string) {
    const proxy = await this.ownedProxy(me, id);
    return { status: 'success', data: { events: this.engine.getAccountRequests(proxy.username, 50) } };
  }

  @ApiParam({ name: 'id', description: 'ID du sous-utilisateur proxy' })
  @Get('proxies/:id/activity')
  async activity(
    @CurrentUser() me: JwtUser,
    @Param('id') id: string,
    @Query('days') days?: string,
    @Query('tz') tz?: string,
  ) {
    const proxy = await this.ownedProxy(me, id);
    return {
      status: 'success',
      data: await this.analytics.activity({ days: clampDays(days), tz: safeTz(tz), accountId: proxy.id }),
    };
  }

  @ApiParam({ name: 'id', description: 'ID du sous-utilisateur proxy' })
  @ApiQuery({ name: 'count', required: false, type: Number, description: 'Nombre de proxies' })
  @Get('proxies/:id/sticky-list')
  async stickyList(
    @CurrentUser() me: JwtUser,
    @Param('id') id: string,
    @Query('count') count = '100',
  ) {
    const proxy = await this.ownedProxy(me, id);
    const c = Math.max(1, Math.min(1000, parseInt(count, 10) || 100));
    const { host, port } = await resolveConnectionEndpoint(this.prisma, this.settings, proxy);
    return {
      status: 'success',
      // 4 champs (host:port:user-session-XXXX:pass) — compatible avec tout
      // logiciel n'acceptant que le format classique host:port:user:pass.
      format: 'host:port:username-session-XXXX:password',
      count: c,
      proxies: buildStickyList(proxy, host, port, c),
      // Format rotatif (pas de session : chaque nouvelle connexion sur cette
      // même ligne peut tomber sur un upstream différent) — pratique pour les
      // clients qui ne gèrent pas le host:port:username-session-XXXX:password.
      rotating_format: 'username:password@host:port',
      rotating: `${proxy.username}:${proxy.password}@${host}:${port}`,
    };
  }

  @ApiParam({ name: 'id', description: 'ID du sous-utilisateur proxy' })
  @ApiQuery({ name: 'count', required: false, type: Number, description: 'Nombre de proxies temporaires' })
  @ApiQuery({ name: 'ttl', required: false, type: Number, description: "Durée de vie en secondes (défaut = TTL sticky du compte)" })
  @Get('proxies/:id/static-session')
  async staticSession(
    @CurrentUser() me: JwtUser,
    @Param('id') id: string,
    @Query('count') count = '10',
    @Query('ttl') ttl?: string,
  ) {
    const proxy = await this.ownedProxy(me, id);
    const c = Math.max(1, Math.min(1000, parseInt(count, 10) || 10));
    const ttlSec = Math.max(30, Math.min(86_400, parseInt(ttl ?? '', 10) || proxy.stickySessionTtl || 1800));
    const { host, port } = await resolveConnectionEndpoint(this.prisma, this.settings, proxy);
    const creds = this.engine.generateStaticSessionProxies(proxy.username, c, ttlSec);
    return {
      status: 'success',
      format: 'host:port:username:password',
      count: c,
      ttl: ttlSec,
      proxies: creds.map((cr) => `${host}:${port}:${cr.username}:${cr.password}`),
      expires_at: creds[0]?.expiresAt ?? null,
    };
  }

  @ApiParam({ name: 'id', description: 'ID du sous-utilisateur proxy' })
  @Patch('proxies/:id')
  async updateProxy(
    @CurrentUser() me: JwtUser,
    @Param('id') id: string,
    @Body() dto: { password?: string; allowed_ips?: string; country_filter?: string; blocked_domains?: string },
  ) {
    const proxy = await this.ownedProxy(me, id);
    const data: any = {};
    if (dto.password !== undefined) data.password = dto.password;
    if (dto.allowed_ips !== undefined) data.ipWhitelist = dto.allowed_ips;
    if (dto.country_filter !== undefined) data.countryFilter = dto.country_filter;
    if (dto.blocked_domains !== undefined) data.blockedDomains = dto.blocked_domains || null;

    const updated = await this.prisma.userProxy.update({
      where: { id: proxy.id },
      data,
    });
    this.engine.invalidateUserCache(updated.username);
    const { host, port } = await resolveConnectionEndpoint(this.prisma, this.settings, updated);
    return {
      status: 'success',
      data: {
        ...formatSubUser(updated),
        port: updated.port ?? null,
        domain: updated.domain ?? null,
        effective_host: host,
        effective_port: port,
      },
    };
  }

  /** Charge un proxy en garantissant qu'il appartient à l'utilisateur courant. */
  private async ownedProxy(me: JwtUser, id: string) {
    const proxy = await this.prisma.userProxy.findUnique({ where: { id } });
    if (!proxy) throw new NotFoundException(t('errors.proxyNotFound'));
    if (proxy.ownerId !== me.id) throw new ForbiddenException(t('errors.proxyNotAssigned'));
    return proxy;
  }
}
