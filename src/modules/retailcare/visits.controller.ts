import {
  BadRequestException,
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { AllowApiKey } from '../auth/allow-api-key.decorator.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { ApiErrors, ApiPagination, ApiUpdatedSince, BEARER_AUTH } from '../core/http/api-docs.js';
import {
  asObject,
  assertPagination,
  isUuid,
  optionalString,
  optionalUuid,
  parseTimestamp,
} from '../core/http/validation.js';
import { CreateVisitDto, MAX_NOTES_LENGTH, UpdateVisitDto, UpdateVisitStatusDto, VisitDto, VisitPageDto } from './dto/visit.dto.js';
import type { MerchandisingVisit } from './entities/merchandising-visit.entity.js';
import { VISIT_STATUSES, isVisitStatus } from './entities/visit-status.js';
import { VISIT_MODELS, type VisitModel } from './entities/merchandising-visit.entity.js';
import { type CreateVisitInput, type UpdateVisitInput, VisitsService } from './visits.service.js';

export function toVisitResponse(visit: MerchandisingVisit): VisitDto {
  return {
    id: visit.id,
    tenantId: visit.tenantId,
    storeId: visit.storeId,
    fieldRepId: visit.fieldRepId,
    workOrderId: visit.workOrderId ?? null,
    visitDate: visit.visitDate,
    notes: visit.notes ?? null,
    visitModel: visit.visitModel,
    windowStart: visit.windowStart?.slice(0, 5) ?? null,
    windowEnd: visit.windowEnd?.slice(0, 5) ?? null,
    plannedMinutes: visit.plannedMinutes ?? null,
    status: visit.status,
    createdAt: visit.createdAt,
    updatedAt: visit.updatedAt,
  };
}

function parseUpdateVisit(body: unknown): UpdateVisitInput {
  const raw = asObject(body);
  const out: UpdateVisitInput = {};
  if (raw.visitDate !== undefined) {
    const date = parseTimestamp('visitDate', raw.visitDate);
    if (date === null) throw new BadRequestException('visitDate must be a timestamp');
    out.visitDate = date;
  }
  if (raw.notes !== undefined) out.notes = optionalString('notes', raw.notes, MAX_NOTES_LENGTH);
  Object.assign(out, scheduling(raw, true));
  if (raw.fieldRepId !== undefined) {
    if (!isUuid(raw.fieldRepId)) throw new BadRequestException('fieldRepId must be a UUID');
    out.fieldRepId = raw.fieldRepId;
  }
  if (Object.keys(out).length === 0) throw new BadRequestException('Provide at least one field to change');
  return out;
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Scheduling model, time window (HH:MM) and planned duration of a visit. */
function scheduling(raw: Record<string, unknown>, partial: boolean): Partial<Pick<CreateVisitInput, 'visitModel' | 'windowStart' | 'windowEnd' | 'plannedMinutes'>> {
  const out: Partial<Pick<CreateVisitInput, 'visitModel' | 'windowStart' | 'windowEnd' | 'plannedMinutes'>> = {};
  if (!partial || raw.visitModel !== undefined) {
    const model = raw.visitModel ?? 'round';
    if (!VISIT_MODELS.includes(model as VisitModel)) throw new BadRequestException(`visitModel must be one of ${VISIT_MODELS.join(', ')}`);
    out.visitModel = model as VisitModel;
  }
  for (const key of ['windowStart', 'windowEnd'] as const) {
    if (partial && raw[key] === undefined) continue;
    const v = raw[key];
    if (v === undefined || v === null || v === '') out[key] = null;
    else if (typeof v === 'string' && TIME.test(v)) out[key] = v;
    else throw new BadRequestException(`${key} must be a time like 09:30`);
  }
  if (!partial || raw.plannedMinutes !== undefined) {
    const v = raw.plannedMinutes;
    if (v === undefined || v === null) out.plannedMinutes = null;
    else if (typeof v === 'number' && Number.isInteger(v) && v >= 5 && v <= 720) out.plannedMinutes = v;
    else throw new BadRequestException('plannedMinutes must be a whole number between 5 and 720');
  }
  if (!partial && (out.windowStart === null) !== (out.windowEnd === null)) throw new BadRequestException('Give both windowStart and windowEnd, or neither');
  if (out.windowStart && out.windowEnd && out.windowStart >= out.windowEnd) throw new BadRequestException('windowStart must be before windowEnd');
  return out;
}

function parseCreateVisit(body: unknown): CreateVisitInput {
  const raw = asObject(body);
  const { storeId, fieldRepId, workOrderId, visitDate, notes } = raw;
  if (!isUuid(storeId)) {
    throw new BadRequestException('storeId must be a UUID');
  }
  const parsedVisitDate = parseTimestamp('visitDate', visitDate);
  if (parsedVisitDate === null) {
    throw new BadRequestException('visitDate is required');
  }
  return {
    storeId,
    fieldRepId: optionalUuid('fieldRepId', fieldRepId),
    workOrderId: optionalUuid('workOrderId', workOrderId),
    visitDate: parsedVisitDate,
    notes: optionalString('notes', notes, MAX_NOTES_LENGTH),
    ...(scheduling(raw, false) as Pick<CreateVisitInput, 'visitModel' | 'windowStart' | 'windowEnd' | 'plannedMinutes'>),
  };
}

@ApiTags('visits')
@ApiBearerAuth(BEARER_AUTH)
@ApiErrors(401, 403)
@Controller('visits')
export class VisitsController {
  constructor(private readonly visits: VisitsService) {}

  @Post()
  @ApiOperation({
    summary: 'Plan a merchandising visit (audit: visit.planned)',
    description: 'Store, field rep and work order must belong to the active tenant (400 otherwise).',
  })
  @ApiBody({ type: CreateVisitDto })
  @ApiCreatedResponse({ type: VisitDto })
  @ApiErrors(400)
  async create(@Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<VisitDto> {
    return toVisitResponse(await this.visits.create(parseCreateVisit(body), identity));
  }

  @Get()
  @AllowApiKey()
  @ApiOperation({ summary: 'List visits of the active tenant (newest first, or oldest first with updatedSince)' })
  @ApiPagination()
  @ApiQuery({ name: 'storeId', required: false, schema: { type: 'string', format: 'uuid' }, description: 'Only visits of this store' })
  @ApiQuery({ name: 'clientId', required: false, schema: { type: 'string', format: 'uuid' }, description: "Only visits to this client's stores" })
  @ApiQuery({ name: 'fieldRepId', required: false, schema: { type: 'string', format: 'uuid' }, description: 'Only visits of this field rep' })
  @ApiQuery({ name: 'from', required: false, schema: { type: 'string', format: 'date-time' }, description: 'Only visits on or after this moment' })
  @ApiQuery({ name: 'to', required: false, schema: { type: 'string', format: 'date-time' }, description: 'Only visits before this moment' })
  @ApiUpdatedSince()
  @ApiOkResponse({ type: VisitPageDto })
  @ApiErrors(400)
  async list(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
    @Query('storeId') storeId?: string,
    @Query('updatedSince') updatedSince?: string,
    @Query('clientId') clientId?: string,
    @Query('fieldRepId') fieldRepId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ): Promise<VisitPageDto> {
    assertPagination(page, limit);
    const result = await this.visits.list({
      page,
      limit,
      storeId: optionalUuid('storeId', storeId),
      updatedSince: parseTimestamp('updatedSince', updatedSince),
      clientId: optionalUuid('clientId', clientId),
      fieldRepId: optionalUuid('fieldRepId', fieldRepId),
      from: parseTimestamp('from', from),
      to: parseTimestamp('to', to),
    });
    return { ...result, items: result.items.map(toVisitResponse) };
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Edit date, notes or field representative of a visit (audit: visit.updated)',
    description: 'Completed or cancelled visits return 409.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiBody({ type: UpdateVisitDto })
  @ApiOkResponse({ type: VisitDto })
  @ApiErrors(400, 404, 409)
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<VisitDto> {
    return toVisitResponse(await this.visits.update(id, parseUpdateVisit(body), identity));
  }

  @Patch(':id/status')
  @ApiOperation({ summary: 'Change the status of a visit (audit: visit.status_changed)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiBody({ type: UpdateVisitStatusDto })
  @ApiOkResponse({ type: VisitDto })
  @ApiErrors(400, 404, 409)
  async updateStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() identity: AuthenticatedUser,
  ): Promise<VisitDto> {
    const { status } = asObject(body);
    if (!isVisitStatus(status)) {
      throw new BadRequestException(`status must be one of ${VISIT_STATUSES.join(', ')}`);
    }
    return toVisitResponse(await this.visits.updateStatus(id, status, identity));
  }
}
