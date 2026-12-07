import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { JwtUser } from '../../common/guards/jwt-auth.guard';
import { AuditService } from '../audit/audit.service';
import { RetryRulesService } from './retry-rules.service';
import { CreateRetryRuleDto, TestRetryRuleDto, UpdateRetryRuleDto } from './dto';

@ApiTags('panel-retry-rules')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
@Controller('api/panel/retry-rules')
export class RetryRulesController {
  constructor(
    private readonly service: RetryRulesService,
    private readonly auditService: AuditService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Liste les règles de retry' })
  async list() {
    return { status: 'success', data: await this.service.list() };
  }

  @Post()
  @ApiOperation({ summary: 'Crée une règle de retry (catégorie OU compte)' })
  async create(@Body() dto: CreateRetryRuleDto, @CurrentUser() me: JwtUser) {
    const rule = await this.service.create(dto);
    void this.auditService
      .log({ userId: me.id, userEmail: me.email, action: 'retry-rule.create', target: rule.id, details: { scope: rule.pool ?? rule.username, statuses: rule.statuses } })
      .catch(() => undefined);
    return { status: 'success', data: rule };
  }

  @Post('test')
  @ApiOperation({ summary: 'Test à blanc : quelle règle s\'appliquerait pour ce statut ?' })
  async test(@Body() dto: TestRetryRuleDto) {
    return { status: 'success', data: await this.service.test(dto) };
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Modifie une règle de retry' })
  async update(@Param('id') id: string, @Body() dto: UpdateRetryRuleDto, @CurrentUser() me: JwtUser) {
    const rule = await this.service.update(id, dto);
    void this.auditService
      .log({ userId: me.id, userEmail: me.email, action: 'retry-rule.update', target: id, details: { changed: Object.keys(dto) } })
      .catch(() => undefined);
    return { status: 'success', data: rule };
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Supprime une règle de retry' })
  async remove(@Param('id') id: string, @CurrentUser() me: JwtUser) {
    await this.service.remove(id);
    void this.auditService
      .log({ userId: me.id, userEmail: me.email, action: 'retry-rule.delete', target: id })
      .catch(() => undefined);
    return { status: 'success' };
  }
}
