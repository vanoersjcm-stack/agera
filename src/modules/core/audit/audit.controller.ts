import { Controller, DefaultValuePipe, Get, NotFoundException, Param, ParseIntPipe, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiParam, ApiProperty, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from '../../auth/authenticated-user.js';
import { CurrentUser } from '../../auth/current-user.decorator.js';
import type { AuditLog } from '../entities/index.js';
import { ApiErrors, ApiPagination, BEARER_AUTH, PageMetaDto } from '../http/api-docs.js';
import { assertPagination } from '../http/validation.js';
import { AuditService } from './audit.service.js';

export class AuditLogDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  userId!: string | null;

  @ApiProperty({ example: 'work_order.status_changed' })
  action!: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    example: { workOrderId: 'b1c2…', previousStatus: 'PENDING', newStatus: 'IN_PROGRESS' },
  })
  details!: Record<string, unknown> | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;
}

export class AuditChainCheckDto {
  @ApiProperty({ description: 'True when every row hash and link matches' })
  intact!: boolean;

  @ApiProperty()
  checked!: number;

  @ApiProperty({ type: Number, nullable: true })
  firstBrokenSeq!: number | null;

  @ApiProperty({ type: String, nullable: true })
  headHash!: string | null;
}

export class AuditSubjectDto {
  @ApiProperty({ example: 'invoiceId' }) key!: string;
  @ApiProperty({ example: 'Invoice' }) type!: string;
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ description: 'False when the record has since been deleted' }) exists!: boolean;
  @ApiProperty({ type: String, nullable: true }) title!: string | null;
  @ApiProperty({ type: 'array', items: { type: 'array', items: { type: 'string' } }, example: [['Status', 'issued']] }) facts!: [string, string][];
  @ApiProperty({ type: String, nullable: true, description: 'App route that opens the record' }) href!: string | null;
  @ApiProperty({ type: 'object', nullable: true, additionalProperties: true }) file!: { path: string; name: string; view: boolean } | null;
  @ApiProperty({ type: String, nullable: true, description: 'Authenticated image path' }) image!: string | null;
}

export class AuditEntryDetailDto {
  @ApiProperty({ type: AuditLogDto }) entry!: AuditLogDto;
  @ApiProperty() seq!: number;
  @ApiProperty() rowHash!: string;
  @ApiProperty({ type: String, nullable: true }) prevHash!: string | null;
  @ApiProperty({ description: 'The entry still matches its SHA-256 fingerprint' }) sealed!: boolean;
  @ApiProperty({ description: 'Its link to the previous entry matches' }) linked!: boolean;
  @ApiProperty({ type: [AuditSubjectDto] }) subjects!: AuditSubjectDto[];
}

export class AuditLogPageDto extends PageMetaDto {
  @ApiProperty({ type: [AuditLogDto] })
  items!: AuditLogDto[];
}

function toResponse(log: AuditLog): AuditLogDto {
  return {
    id: log.id,
    tenantId: log.tenantId,
    userId: log.userId,
    action: log.action,
    details: log.details,
    createdAt: log.createdAt,
  };
}

@ApiTags('audit-logs')
@ApiBearerAuth(BEARER_AUTH)
@ApiErrors(401, 403)
@Controller('audit-logs')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @ApiOperation({ summary: 'Audit log of the active tenant, newest first' })
  @ApiPagination()
  @ApiQuery({ name: 'mine', required: false, description: 'true: only entries of the signed-in user (My activity only)' })
  @ApiOkResponse({ type: AuditLogPageDto })
  @ApiErrors(400)
  async list(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
    @CurrentUser() identity: AuthenticatedUser,
    @Query('mine') mine?: string,
  ): Promise<AuditLogPageDto> {
    assertPagination(page, limit);
    const result = await this.audit.findForActiveTenant(page, limit, mine === 'true' ? identity.keycloakId : null);
    return { ...result, items: result.items.map(toResponse) };
  }

  @Get('verify')
  @ApiOperation({ summary: 'Verify the SHA-256 hash chain of the active tenant\'s audit log' })
  @ApiOkResponse({ type: AuditChainCheckDto })
  verify(): Promise<AuditChainCheckDto> {
    return this.audit.verifyChain();
  }

  @Get(':id')
  @ApiOperation({ summary: 'One audit entry with its fingerprint check and the records it is about (activity-log pop-up)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: AuditEntryDetailDto })
  @ApiErrors(400, 404)
  async one(@Param('id', ParseUUIDPipe) id: string): Promise<AuditEntryDetailDto> {
    const found = await this.audit.findOneWithProof(id);
    if (!found) throw new NotFoundException('Activity entry not found');
    return { ...found, entry: toResponse(found.entry) };
  }
}
