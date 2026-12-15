import { BadRequestException, Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { Audited } from '../audit/audited.decorator';
import { parseIp } from './cidr-trie';
import { LocalIntelService } from './local-intel.service';
import { VpnDetectionService } from './vpn-detection.service';

/** Anti-VPN (ADMIN) : état des services (catégories, quotas) et de la couche locale gratuite, rafraîchissement, test d'une adresse. */
@ApiTags('panel-anti-vpn')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
@Controller('api/panel/anti-vpn')
export class AntiVpnController {
  constructor(
    private readonly detection: VpnDetectionService,
    private readonly local: LocalIntelService,
  ) {}

  @Get('status')
  async status() {
    return { status: 'success', ...(await this.detection.status()) };
  }

  /** Télécharge tout de suite les listes et la base GeoLite2 (sinon : automatique toutes les 24 h). */
  @Audited('antivpn.refresh')
  @Post('refresh')
  async refresh() {
    await this.local.refreshIfDue(true);
    return { status: 'success', local: this.local.status() };
  }

  /** Verdict couche par couche pour une adresse (n'envoie rien à un tiers sauf le service choisi, comme en fonctionnement normal). */
  @Post('test')
  async test(@Body() body: { ip?: string }) {
    const ip = String(body?.ip ?? '').trim();
    if (!parseIp(ip)) throw new BadRequestException('Adresse IP invalide');
    return { status: 'success', ip, ...(await this.detection.detect(ip, true)) };
  }
}
