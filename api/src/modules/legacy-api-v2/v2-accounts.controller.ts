import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { isIP } from 'net';
import { ApiKeyGuard } from '../../common/guards/api-key.guard';
import { Scopes } from '../../common/decorators/scopes.decorator';
import { PrismaService } from '../../database/prisma.service';
import { SettingsService } from '../../config/settings.service';
import { ProxyServerService } from '../proxy-engine/proxy-server.service';
import { TrafficService } from '../traffic/traffic.service';
import { buildStickyList, formatSubUser, normalizeDomain, randomString } from '../../common/utils/proxy-format';
import { buildPoolEndpointMap, resolveConnectionEndpoint, resolveHostPortSync } from '../../common/utils/connection-endpoint';
import { BYTES_PER_GB } from '../../common/utils/units';
import { isCountryAllowed, parseUsernameOptions } from '../proxy-engine/username-options';
import { NoBasicAuthGuard, V2ExceptionFilter, ownerOf, pageMeta, paging, requireMaster } from './v2.common';
import { AddTrafficDto, BulkDto, CreateAccountDto, ListValuesDto, UpdateAccountDto } from './v2.dto';

const gb = (bytes: number) => Math.round((bytes / BYTES_PER_GB) * 10000) / 10000;
const period = (p?: string) => new Date(Date.now() - ({ day: 1, week: 7, month: 30, year: 365 }[p ?? 'week'] ?? 7) * 86400_000);

/**
 * Comptes proxy. La clé maître voit et gère tout ; une clé à portée réduite ne voit que les comptes de son propriétaire
 * et ne peut y modifier que les IP autorisées et les domaines bloqués.
 */
@ApiTags('v2-accounts')
@ApiSecurity('x-api-key')
@ApiBearerAuth()
@Controller('api/v2/accounts')
@UseGuards(NoBasicAuthGuard, ApiKeyGuard)
@UseFilters(V2ExceptionFilter)
export class V2AccountsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: ProxyServerService,
    private readonly settings: SettingsService,
    private readonly traffic: TrafficService,
  ) {}

  private async find(req: any, id: string) {
    const owner = ownerOf(req);
    const user = await this.prisma.userProxy.findFirst({ where: owner ? { id, ownerId: owner } : { id } });
    if (!user) throw new NotFoundException('Account not found');
    return user;
  }

  private view(u: any, endpoint: { host: string; port: unknown }) {
    const used = Number(u.totalBytesSent) + Number(u.totalBytesReceived);
    const limit = u.totalGb > 0 ? Math.round(u.totalGb * BYTES_PER_GB) : null;
    const expired = !!u.expiresAt && u.expiresAt < new Date();
    const exhausted = !!u.totalGb && u.usedGb >= u.totalGb;
    return {
      ...formatSubUser(u),
      ...endpoint,
      state: u.isBlocked ? 'blocked' : expired ? 'expired' : exhausted ? 'quota_reached' : 'active',
      usage: { used_bytes: used, used_gb: gb(used), limit_bytes: limit, remaining_bytes: limit === null ? null : Math.max(0, limit - used) },
      active_threads: this.engine.getActiveThreads().get(u.username) ?? 0,
    };
  }

  private async one(u: any) {
    return { status: 'success', data: this.view(u, await resolveConnectionEndpoint(this.prisma, this.settings, u)) };
  }

  /** Valide les références et convertit les champs fournis vers le modèle. */
  private async toData(dto: CreateAccountDto | UpdateAccountDto) {
    const data: Record<string, unknown> = {};
    if (dto.label !== undefined) data.name = dto.label;
    if (dto.password !== undefined) data.password = dto.password;
    if (dto.allowed_ips !== undefined) data.ipWhitelist = dto.allowed_ips.trim() === '*' || !dto.allowed_ips.trim() ? '*' : this.ips(dto.allowed_ips.split(',')).join(',');
    if (dto.threads_limit !== undefined) data.threadsLimit = dto.threads_limit;
    if (dto.traffic_limit_bytes !== undefined) {
      data.trafficLimit = dto.traffic_limit_bytes ? BigInt(dto.traffic_limit_bytes) : null;
      data.totalGb = dto.traffic_limit_bytes / BYTES_PER_GB;
    }
    if (dto.country_filter !== undefined) data.countryFilter = dto.country_filter || null;
    if (dto.sticky_session_ttl !== undefined) data.stickySessionTtl = dto.sticky_session_ttl;
    if (dto.custom_proxies !== undefined) data.customProxies = dto.custom_proxies.trim() || null;
    if (dto.bandwidth_limit !== undefined) data.bandwidthLimit = dto.bandwidth_limit || null;
    if (dto.expires_at !== undefined) data.expiresAt = dto.expires_at ? new Date(dto.expires_at) : null;
    if (dto.tags !== undefined) data.tags = dto.tags || null;
    if (dto.blocked_domains !== undefined) data.blockedDomains = this.domains(dto.blocked_domains.split(',')).join(',') || null;
    if (dto.pool !== undefined) {
      if (dto.pool && !(await this.prisma.proxyPool.findFirst({ where: { name: dto.pool }, select: { id: true } }))) throw new BadRequestException('Unknown category (pool)');
      data.pool = dto.pool || null;
    }
    if (dto.owner_id !== undefined) {
      if (dto.owner_id && !(await this.prisma.panelUser.findUnique({ where: { id: dto.owner_id }, select: { id: true } }))) throw new BadRequestException('Unknown owner_id');
      data.ownerId = dto.owner_id || null;
    }
    return data;
  }

  private ips(values: string[]) {
    const out = [...new Set(values.map((v) => v.trim()).filter(Boolean))];
    const bad = out.find((v) => !isIP(v));
    if (bad !== undefined) throw new BadRequestException(`Invalid IP address: ${bad.slice(0, 60)}`);
    return out;
  }

  private domains(values: string[]) {
    return [...new Set(values.map((d) => normalizeDomain(d).toLowerCase()).filter(Boolean))];
  }

  private async save(id: string, data: Record<string, unknown>) {
    const user = await this.prisma.userProxy.update({ where: { id }, data });
    this.engine.invalidateUserCache(user.username);
    return user;
  }

  @ApiOperation({ summary: 'List accounts (paginated, searchable, filterable).' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false, description: '1-500, default 100' })
  @ApiQuery({ name: 'search', required: false, description: 'username, label or tag' })
  @ApiQuery({ name: 'pool', required: false })
  @ApiQuery({ name: 'owner_id', required: false, description: 'Master key only' })
  @ApiQuery({ name: 'blocked', required: false, enum: ['true', 'false'] })
  @Get()
  @Scopes('read:proxies')
  async list(@Req() req: any, @Query() q: Record<string, string>) {
    const where: any = {};
    const owner = ownerOf(req);
    if (owner) where.ownerId = owner;
    else if (q.owner_id) where.ownerId = String(q.owner_id);
    if (q.pool !== undefined) where.pool = q.pool ? String(q.pool) : null;
    if (q.blocked === 'true' || q.blocked === 'false') where.isBlocked = q.blocked === 'true';
    if (q.search) where.OR = ['username', 'name', 'tags'].map((k) => ({ [k]: { contains: String(q.search), mode: 'insensitive' } }));
    const p = paging(q.page, q.limit);
    const [total, users] = await Promise.all([
      this.prisma.userProxy.count({ where }),
      this.prisma.userProxy.findMany({ where, take: p.take, skip: p.skip, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }] }),
    ]);
    const map = await buildPoolEndpointMap(this.prisma, users.map((u) => u.pool));
    return { status: 'success', ...pageMeta(p, total), data: users.map((u) => this.view(u, resolveHostPortSync(this.settings, u, u.pool ? map.get(u.pool) : null))) };
  }

  @ApiOperation({ summary: 'Create an account (master key).' })
  @Post()
  @Scopes('write:proxies')
  async create(@Req() req: any, @Body() dto: CreateAccountDto) {
    requireMaster(req);
    const username = dto.username || `u_${randomString(8)}`;
    if (await this.prisma.userProxy.findUnique({ where: { username }, select: { id: true } })) throw new ConflictException('Username already taken');
    const data = await this.toData(dto);
    try {
      return await this.one(await this.prisma.userProxy.create({ data: { threadsLimit: 100, stickySessionTtl: 1800, ...data, username, password: dto.password || randomString(16) } as any }));
    } catch (e) {
      if ((e as any)?.code === 'P2002') throw new ConflictException('Username already taken');
      throw e;
    }
  }

  @ApiOperation({ summary: 'Block, unblock, reset usage or delete up to 1000 accounts (master key).' })
  @Post('bulk')
  @HttpCode(200)
  @Scopes('write:proxies')
  async bulk(@Req() req: any, @Body() dto: BulkDto) {
    requireMaster(req);
    const where = { id: { in: dto.ids } };
    const targets = await this.prisma.userProxy.findMany({ where, select: { username: true } });
    if (dto.action === 'delete') await this.prisma.userProxy.deleteMany({ where });
    else {
      if (dto.action === 'reset_usage') await this.traffic.flushAll();
      await this.prisma.userProxy.updateMany({ where, data: dto.action === 'reset_usage' ? { totalBytesSent: 0n, totalBytesReceived: 0n, usedGb: 0 } : { isBlocked: dto.action === 'block' } });
    }
    for (const u of targets) this.engine.invalidateUserCache(u.username);
    return { status: 'success', affected: targets.length };
  }

  @ApiOperation({ summary: 'Read one account (with endpoint, state and usage).' })
  @Get(':id')
  @Scopes('read:proxies')
  async get(@Req() req: any, @Param('id') id: string) {
    return this.one(await this.find(req, id));
  }

  @ApiOperation({ summary: 'Update an account (master key). Only the fields sent are changed.' })
  @Patch(':id')
  @Scopes('write:proxies')
  async update(@Req() req: any, @Param('id') id: string, @Body() dto: UpdateAccountDto) {
    requireMaster(req);
    await this.find(req, id);
    const data = await this.toData(dto);
    if (dto.is_blocked !== undefined) data.isBlocked = dto.is_blocked;
    return this.one(await this.save(id, data));
  }

  @ApiOperation({ summary: 'Delete an account (master key).' })
  @Delete(':id')
  @Scopes('write:proxies')
  async remove(@Req() req: any, @Param('id') id: string) {
    requireMaster(req);
    const user = await this.find(req, id);
    await this.prisma.userProxy.delete({ where: { id } });
    this.engine.invalidateUserCache(user.username);
    return { status: 'success' };
  }

  @ApiOperation({ summary: 'Reset the consumed traffic (master key).' })
  @Post(':id/reset-usage')
  @HttpCode(200)
  @Scopes('write:proxies')
  async resetUsage(@Req() req: any, @Param('id') id: string) {
    requireMaster(req);
    await this.find(req, id);
    await this.traffic.flushAll();
    return this.one(await this.save(id, { totalBytesSent: 0n, totalBytesReceived: 0n, usedGb: 0 }));
  }

  @ApiOperation({ summary: 'Add gigabytes to the traffic limit, atomically (master key).' })
  @Post(':id/add-traffic')
  @HttpCode(200)
  @Scopes('write:proxies')
  async addTraffic(@Req() req: any, @Param('id') id: string, @Body() dto: AddTrafficDto) {
    requireMaster(req);
    const user = await this.find(req, id);
    if (!user.totalGb) throw new ConflictException('This account is unlimited: set traffic_limit_bytes first');
    return this.one(await this.save(id, { totalGb: { increment: dto.gb }, trafficLimit: { increment: BigInt(Math.round(dto.gb * BYTES_PER_GB)) } }));
  }

  @ApiOperation({ summary: 'Generate a new password (master key).' })
  @Post(':id/rotate-password')
  @HttpCode(200)
  @Scopes('write:proxies')
  async rotatePassword(@Req() req: any, @Param('id') id: string) {
    requireMaster(req);
    await this.find(req, id);
    return this.one(await this.save(id, { password: randomString(16) }));
  }

  private async editList(req: any, id: string, field: 'ipWhitelist' | 'blockedDomains', values: string[], mode: 'add' | 'remove' | 'set') {
    const user = await this.find(req, id);
    const incoming = field === 'ipWhitelist' ? this.ips(values) : this.domains(values);
    const stored = user[field];
    const current = stored && stored !== '*' ? stored.split(',') : [];
    const next = mode === 'set' ? incoming : mode === 'add' ? [...new Set([...current, ...incoming])] : current.filter((v) => !incoming.includes(v));
    // Retirer la dernière IP d'une liste blanche ne doit pas ouvrir le compte à tous sans le demander.
    if (field === 'ipWhitelist' && mode === 'remove' && current.length && !next.length) throw new ConflictException('This would remove the last allowed IP: use PUT with an empty list to allow every address');
    return this.one(await this.save(id, { [field]: field === 'ipWhitelist' ? next.join(',') || '*' : next.join(',') || null }));
  }

  @ApiOperation({ summary: 'Add allowed IPs.' })
  @Post(':id/allowed-ips') @HttpCode(200) @Scopes('write:proxies')
  addIps(@Req() req: any, @Param('id') id: string, @Body() dto: ListValuesDto) { return this.editList(req, id, 'ipWhitelist', dto.values, 'add'); }

  @ApiOperation({ summary: 'Replace the allowed IPs (empty list = every address).' })
  @Put(':id/allowed-ips') @Scopes('write:proxies')
  setIps(@Req() req: any, @Param('id') id: string, @Body() dto: ListValuesDto) { return this.editList(req, id, 'ipWhitelist', dto.values, 'set'); }

  @ApiOperation({ summary: 'Remove allowed IPs.' })
  @Post(':id/allowed-ips/remove') @HttpCode(200) @Scopes('write:proxies')
  removeIps(@Req() req: any, @Param('id') id: string, @Body() dto: ListValuesDto) { return this.editList(req, id, 'ipWhitelist', dto.values, 'remove'); }

  @ApiOperation({ summary: 'Add blocked domains.' })
  @Post(':id/blocked-domains') @HttpCode(200) @Scopes('write:proxies')
  addDomains(@Req() req: any, @Param('id') id: string, @Body() dto: ListValuesDto) { return this.editList(req, id, 'blockedDomains', dto.values, 'add'); }

  @ApiOperation({ summary: 'Replace the blocked domains.' })
  @Put(':id/blocked-domains') @Scopes('write:proxies')
  setDomains(@Req() req: any, @Param('id') id: string, @Body() dto: ListValuesDto) { return this.editList(req, id, 'blockedDomains', dto.values, 'set'); }

  @ApiOperation({ summary: 'Remove blocked domains.' })
  @Post(':id/blocked-domains/remove') @HttpCode(200) @Scopes('write:proxies')
  removeDomains(@Req() req: any, @Param('id') id: string, @Body() dto: ListValuesDto) { return this.editList(req, id, 'blockedDomains', dto.values, 'remove'); }

  @ApiOperation({ summary: 'Connection details, optionally with username options (country, session, ttl).' })
  @ApiQuery({ name: 'country', required: false })
  @ApiQuery({ name: 'session', required: false })
  @ApiQuery({ name: 'ttl', required: false })
  @Get(':id/connection')
  @Scopes('read:proxies')
  async connection(@Req() req: any, @Param('id') id: string, @Query() q: Record<string, string>) {
    const user = await this.find(req, id);
    let username = user.username;
    if (q.country) username += `-country-${q.country}`;
    if (q.session) username += `-session-${q.session}`;
    if (q.ttl) {
      if (!q.session) throw new BadRequestException('ttl requires session');
      username += `-ttl-${q.ttl}`;
    }
    if (username !== user.username) {
      const o = parseUsernameOptions(username);
      if (!o) throw new BadRequestException('Invalid username options');
      if (o.country && !isCountryAllowed(user.countryFilter, o.country)) throw new BadRequestException('Country not allowed for this account');
    }
    const { host, port } = await resolveConnectionEndpoint(this.prisma, this.settings, user);
    const auth = `${encodeURIComponent(username)}:${encodeURIComponent(user.password)}`;
    return { status: 'success', data: { host, port, username, password: user.password, url: `http://${auth}@${host}:${port}` } };
  }

  @ApiOperation({ summary: 'Generate a sticky proxy list.' })
  @ApiQuery({ name: 'count', required: false, description: '1-1000, default 100' })
  @Get(':id/proxy-list')
  @Scopes('read:proxies')
  async proxyList(@Req() req: any, @Param('id') id: string, @Query('count') count?: string) {
    const user = await this.find(req, id);
    const { host, port } = await resolveConnectionEndpoint(this.prisma, this.settings, user);
    const lines = buildStickyList(user, host, port, Math.max(1, Math.min(1000, parseInt(count ?? '', 10) || 100)));
    return { status: 'success', format: 'host:port:username:session:password', count: lines.length, data: lines };
  }

  @ApiOperation({ summary: 'Traffic over a period: totals, top hosts and detected errors.' })
  @ApiQuery({ name: 'period', required: false, enum: ['day', 'week', 'month', 'year'] })
  @Get(':id/usage')
  @Scopes('read:stats')
  async usage(@Req() req: any, @Param('id') id: string, @Query('period') p?: string) {
    await this.find(req, id);
    const where = { userProxyId: id, date: { gte: period(p) } };
    const [total, hosts, errors] = await Promise.all([
      this.prisma.proxyUsage.aggregate({ where, _sum: { bytesSent: true, bytesReceived: true, requests: true } }),
      this.prisma.proxyUsage.groupBy({ by: ['hostname'], where, _sum: { bytesSent: true, bytesReceived: true, requests: true } }),
      this.prisma.proxyUsageError.groupBy({ by: ['reason'], where, _sum: { count: true } }),
    ]);
    const sent = total._sum.bytesSent ?? 0;
    const received = total._sum.bytesReceived ?? 0;
    return {
      status: 'success',
      data: {
        period: p ?? 'week',
        bytes_sent: sent,
        bytes_received: received,
        total_gb: gb(sent + received),
        requests: total._sum.requests ?? 0,
        top_hosts: hosts
          .map((h) => ({ hostname: h.hostname, bytes: (h._sum.bytesSent ?? 0) + (h._sum.bytesReceived ?? 0), requests: h._sum.requests ?? 0 }))
          .sort((a, b) => b.bytes - a.bytes)
          .slice(0, 25),
        errors: errors.map((e) => ({ reason: e.reason, count: e._sum.count ?? 0 })),
      },
    };
  }

  @ApiOperation({ summary: 'Recent served requests and refused connections (kept in memory, lost on restart).' })
  @Get(':id/activity')
  @Scopes('read:stats')
  async activity(@Req() req: any, @Param('id') id: string) {
    const user = await this.find(req, id);
    return { status: 'success', data: { requests: this.engine.getAccountRequests(user.username, 100), failures: this.engine.getAccountFailures(user.username, 50) } };
  }

  @ApiOperation({ summary: 'Close all sticky sessions of an account (next request gets a new exit IP).' })
  @Delete(':id/sessions')
  @Scopes('write:proxies')
  async clearSessions(@Req() req: any, @Param('id') id: string) {
    const user = await this.find(req, id);
    const sessions = this.engine.getSessions();
    let cleared = 0;
    for (const key of [...sessions.keys()]) if (key === user.username || key.startsWith(`${user.username}:`)) cleared += sessions.delete(key) ? 1 : 0;
    return { status: 'success', cleared };
  }
}
