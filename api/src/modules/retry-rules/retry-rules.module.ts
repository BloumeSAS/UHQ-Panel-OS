import { Module } from '@nestjs/common';
import { PrismaModule } from '../../database/prisma.module';
import { RetryRulesController } from './retry-rules.controller';
import { RetryRulesService } from './retry-rules.service';

@Module({
  imports: [PrismaModule],
  controllers: [RetryRulesController],
  providers: [RetryRulesService],
})
export class RetryRulesModule {}
