import { BadRequestException, Body, Controller, Get, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { Audited } from '../audit/audited.decorator';
import { VpnService, VpnSource, importLimit } from './vpn.service';
import { fetchVpnGate, pickVpnGate, vpnGateCountries } from './vpngate';

/** VPN dans les catégories de proxies (ADMIN) : état, import manuel (OpenVPN / WireGuard / liens V2Ray), source automatique VPNGate. */
@ApiTags('panel-vpn')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
@Controller('api/panel/vpn')
export class VpnController {
  constructor(private readonly vpn: VpnService) {}

  @Get('status')
  async status(@Query('refresh') refresh?: string) {
    return { status: 'success', capabilities: await this.vpn.capabilities(refresh === '1'), ...this.vpn.summary(), sources: this.vpn.sourcesWithRuns() };
  }

  @Get('vpngate/countries')
  async countries(@Query('refresh') refresh?: string) {
    try {
      const list = await fetchVpnGate(refresh === '1');
      return { status: 'success', total: list.length, countries: vpnGateCountries(list) };
    } catch (e) {
      throw new BadRequestException(`VPNGate injoignable : ${(e as Error).message}`);
    }
  }

  @Post('vpngate/preview')
  async preview(@Body() body: { countries?: string[]; perCountry?: number }) {
    const list = await fetchVpnGate().catch((e) => {
      throw new BadRequestException(`VPNGate injoignable : ${(e as Error).message}`);
    });
    const best = pickVpnGate(list, body?.countries ?? [], importLimit(body?.perCountry, 3));
    return {
      status: 'success',
      servers: best.map((s) => ({
        ip: s.ip, host: s.host, country: s.country, countryCode: s.countryCode, score: s.score, pingMs: s.ping,
        speedMbps: Math.round(s.speed / 1e5) / 10, sessions: s.sessions, port: s.port,
      })),
    };
  }

  @Audited('vpn.import')
  @Post('vpngate/import')
  async importVpnGate(@Body() body: { countries?: string[]; perCountry?: number; pool?: string; keepUpdated?: boolean; expiresDays?: number }) {
    const list = await fetchVpnGate().catch((e) => {
      throw new BadRequestException(`VPNGate injoignable : ${(e as Error).message}`);
    });
    const countries = (body?.countries ?? []).map((c) => String(c).toUpperCase()).filter(Boolean);
    const perCountry = importLimit(body?.perCountry, 3);
    const best = pickVpnGate(list, countries, perCountry);
    if (best.length === 0) throw new BadRequestException('Aucun serveur VPNGate pour ce(s) pays');
    let sourceId: string | undefined;
    if (body?.keepUpdated) {
      sourceId = await this.vpn
        .saveSource({ id: `vpngate-${Date.now().toString(36)}`, provider: 'vpngate', countries, perCountry, pool: body.pool ?? '', enabled: true, expiresDays: body.expiresDays })
        .catch((e) => {
          throw new BadRequestException((e as Error).message);
        });
    }
    const r = await this.vpn.importConfigs(
      best.map((s) => ({ kind: 'openvpn' as const, config: s.config, host: s.ip, port: s.port, country: s.countryCode })),
      { pool: body?.pool || null, provider: 'VPNGate', sourceId, expiresDays: body?.expiresDays, urgent: true },
    );
    return { status: 'success', found: best.length, ...r };
  }

  @Audited('vpn.import')
  @Post('import')
  async importManual(@Body() body: { text?: string; files?: unknown; pool?: string; country?: string; expiresDays?: number }) {
    const text = String(body?.text ?? '');
    // Fichiers choisis dans le panel : un élément par fichier (les concaténer n'en importait qu'un).
    const files = Array.isArray(body?.files) ? body.files.map((f) => (typeof f === 'string' ? f : '')) : [];
    if (files.length > 5000) throw new BadRequestException('Trop de fichiers (5000 maximum par import)');
    if (files.reduce((n, f) => n + f.length, text.length) > 20_000_000) throw new BadRequestException('Texte trop volumineux');
    const r = await this.vpn.importText(text, { pool: body?.pool || null, country: body?.country, expiresDays: body?.expiresDays, files });
    if (r.parsed === 0) {
      throw new BadRequestException('Aucune configuration reconnue (OpenVPN .ovpn, WireGuard .conf ou liens vless:// vmess:// trojan:// ss:// hy2://)');
    }
    return { status: 'success', ...r };
  }

  @Post('url/preview')
  async urlPreview(@Body() body: { url?: string }) {
    try {
      return { status: 'success', ...(await this.vpn.previewUrl(String(body?.url ?? ''))) };
    } catch (e) {
      throw new BadRequestException(`Lecture impossible : ${(e as Error).message}`);
    }
  }

  @Audited('vpn.import')
  @Post('url/import')
  async urlImport(@Body() body: { url?: string; pool?: string; max?: number; keepUpdated?: boolean; expiresDays?: number }) {
    const url = String(body?.url ?? '').trim();
    try {
      // Sans limite précisée : toute la liste (dans une liste publique la plupart des serveurs sont éteints, en tirer 20 ne donnait souvent rien).
      const r = await this.vpn.importUrl(url, { max: importLimit(body?.max, 0), pool: body?.pool || null, keepUpdated: !!body?.keepUpdated, expiresDays: body?.expiresDays });
      return { status: 'success', ...r };
    } catch (e) {
      throw new BadRequestException(`Import impossible : ${(e as Error).message}`);
    }
  }

  @Audited('vpn.sources')
  @Put('settings')
  async setSettings(@Body() body: { maxTunnels?: number }) {
    return { status: 'success', maxTunnels: await this.vpn.setMaxTunnels(Number(body?.maxTunnels)) };
  }

  @Get('sources')
  sources() {
    return { status: 'success', sources: this.vpn.getSources() };
  }

  @Audited('vpn.sources')
  @Put('sources')
  async setSources(@Body() body: { sources?: VpnSource[] }) {
    return { status: 'success', sources: await this.vpn.setSources(body?.sources ?? []) };
  }

  @Audited('vpn.sync')
  @Post('sources/sync')
  async sync() {
    // Beaucoup de sources = parfois plus de 100 s (limite de Cloudflare) : au-delà de 60 s, la synchronisation continue en tâche de fond.
    const job = this.vpn.syncSources();
    let timer: NodeJS.Timeout | undefined;
    const r = await Promise.race([job, new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), 60_000)))]).finally(() => clearTimeout(timer));
    if (!r) job.catch(() => undefined);
    return { status: 'success', ...(r ?? { added: 0, removed: 0, running: true }) };
  }
}
