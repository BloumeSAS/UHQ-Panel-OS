import { Module } from '@nestjs/common';
import { V2AccountsController } from './v2-accounts.controller';
import { V2CoreController } from './v2-core.controller';
import { V2NodesController, V2OpenApiController, V2VitrineController } from './v2-extra.controller';

@Module({
  controllers: [V2OpenApiController, V2CoreController, V2AccountsController, V2NodesController, V2VitrineController],
})
export class V2ApiModule {}
