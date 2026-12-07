import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { ProxyServerService } from '../proxy-engine/proxy-server.service';
import { clampBan, clampRetries, normalizeStatuses, pickRule, type RetryRuleCfg } from '../proxy-engine/retry-rules';
import { CreateRetryRuleDto, TestRetryRuleDto, UpdateRetryRuleDto } from './dto';

const MAX_RULES = 200;

function cleanCountry(raw: string | undefined): string | null | undefined {
  if (raw === undefined) return undefined;
  const c = raw.trim();
  if (!c) return null;
  if (!/^[A-Za-z]{2}$/.test(c)) throw new BadRequestException('Le pays doit être un code à 2 lettres (ex. US).');
  return c.toUpperCase();
}

function cleanStatuses(raw: string): string {
  const s = normalizeStatuses(raw);
  if (!s) throw new BadRequestException('Statuts invalides : utilisez des codes 100-599 ou des classes 4xx / 5xx, séparés par des virgules (ex. 403,429,5xx).');
  return s;
}

@Injectable()
export class RetryRulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: ProxyServerService,
  ) {}

  list() {
    return this.prisma.retryRule.findMany({ orderBy: { createdAt: 'asc' } });
  }

  async create(dto: CreateRetryRuleDto) {
    const pool = dto.pool?.trim() || null;
    const username = dto.username?.trim() || null;
    if ((pool && username) || (!pool && !username)) {
      throw new BadRequestException('Choisissez une catégorie OU un compte (pas les deux, pas aucun).');
    }
    if (pool && !(await this.prisma.proxyPool.findUnique({ where: { name: pool }, select: { id: true } }))) {
      throw new BadRequestException('Catégorie introuvable.');
    }
    if (username && !(await this.prisma.userProxy.findUnique({ where: { username }, select: { id: true } }))) {
      throw new BadRequestException('Compte introuvable.');
    }
    if ((await this.prisma.retryRule.count()) >= MAX_RULES) throw new BadRequestException(`Limite de ${MAX_RULES} règles atteinte.`);
    const rule = await this.prisma.retryRule.create({
      data: {
        name: dto.name?.trim() ?? '',
        pool,
        username,
        statuses: cleanStatuses(dto.statuses),
        retries: clampRetries(dto.retries ?? 2),
        banMinutes: clampBan(dto.banMinutes ?? 0),
        switchCountry: cleanCountry(dto.switchCountry) ?? null,
        enabled: dto.enabled ?? true,
      },
    });
    this.engine.invalidatePortCache();
    return rule;
  }

  async update(id: string, dto: UpdateRetryRuleDto) {
    const cur = await this.prisma.retryRule.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Règle introuvable.');
    const data: Record<string, unknown> = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.statuses !== undefined) data.statuses = cleanStatuses(dto.statuses);
    if (dto.retries !== undefined) data.retries = clampRetries(dto.retries);
    if (dto.banMinutes !== undefined) data.banMinutes = clampBan(dto.banMinutes);
    if (dto.switchCountry !== undefined) data.switchCountry = cleanCountry(dto.switchCountry);
    if (dto.enabled !== undefined) data.enabled = dto.enabled;
    const rule = await this.prisma.retryRule.update({ where: { id }, data });
    this.engine.invalidatePortCache();
    return rule;
  }

  async remove(id: string) {
    const cur = await this.prisma.retryRule.findUnique({ where: { id }, select: { id: true } });
    if (!cur) throw new NotFoundException('Règle introuvable.');
    await this.prisma.retryRule.delete({ where: { id } });
    this.engine.invalidatePortCache();
  }

  /** Test à blanc : quelle règle s'appliquerait pour ce statut, ce compte et cette catégorie ? Aucune requête n'est envoyée. */
  async test(dto: TestRetryRuleDto) {
    const rows = await this.prisma.retryRule.findMany({ orderBy: { createdAt: 'asc' } });
    const rules: RetryRuleCfg[] = rows.map((r) => ({
      id: r.id, pool: r.pool, username: r.username, statuses: r.statuses, retries: r.retries,
      banMinutes: r.banMinutes, switchCountry: r.switchCountry, enabled: r.enabled,
    }));
    const hit = pickRule(rules, dto.username?.trim() ?? '', dto.pool?.trim() || null, dto.status);
    const row = hit ? rows.find((r) => r.id === hit.id) : null;
    return { matched: !!row, rule: row ?? null };
  }
}
