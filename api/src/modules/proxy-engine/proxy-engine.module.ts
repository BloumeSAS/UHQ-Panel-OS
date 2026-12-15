import { Global, Module } from '@nestjs/common';
import { AntiVpnController } from './anti-vpn.controller';
import { LocalIntelService } from './local-intel.service';
import { ProxyServerService } from './proxy-server.service';
import { VpnDetectionService } from './vpn-detection.service';

@Global()
@Module({
  controllers: [AntiVpnController],
  providers: [ProxyServerService, VpnDetectionService, LocalIntelService],
  exports: [ProxyServerService, VpnDetectionService, LocalIntelService],
})
export class ProxyEngineModule {}
