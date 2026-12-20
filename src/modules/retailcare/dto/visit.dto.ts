import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PageMetaDto } from '../../core/http/api-docs.js';
import { VISIT_STATUSES, type VisitStatus } from '../entities/visit-status.js';

export const MAX_NOTES_LENGTH = 10_000;

export class CreateVisitDto {
  @ApiProperty({ format: 'uuid', description: 'Store of the caller tenant' })
  storeId!: string;

  @ApiProperty({ type: String, format: 'date-time', example: '2026-11-02T09:30:00.000Z', description: 'Timezone required' })
  visitDate!: string;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'Active user of the caller tenant; defaults to the caller',
  })
  fieldRepId?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true, description: 'Work order of the caller tenant' })
  workOrderId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: MAX_NOTES_LENGTH })
  notes?: string | null;

  @ApiPropertyOptional({ enum: ['round', 'dedicated'], description: 'Model A: stop in a multi-visit round (default); model B: dedicated visit (1-2 a day)' })
  visitModel?: 'round' | 'dedicated';

  @ApiPropertyOptional({ type: String, nullable: true, example: '09:00', description: 'Time window start (HH:MM); give both ends or neither' })
  windowStart?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: '11:00', description: 'Time window end (HH:MM)' })
  windowEnd?: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true, minimum: 5, maximum: 720, description: 'Planned duration in minutes (dedicated visits)' })
  plannedMinutes?: number | null;
}

export class UpdateVisitDto {
  @ApiPropertyOptional({ type: String, format: 'date-time' })
  visitDate?: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: MAX_NOTES_LENGTH })
  notes?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', description: 'Active user of the same tenant' })
  fieldRepId?: string;
}

export class UpdateVisitStatusDto {
  @ApiProperty({ enum: VISIT_STATUSES, enumName: 'VisitStatus', description: 'COMPLETED and CANCELLED are final' })
  status!: VisitStatus;
}

export class VisitDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ format: 'uuid' })
  storeId!: string;

  @ApiProperty({ format: 'uuid' })
  fieldRepId!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  workOrderId!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  visitDate!: Date;

  @ApiProperty({ type: String, nullable: true })
  notes!: string | null;

  @ApiProperty({ enum: ['round', 'dedicated'] })
  visitModel!: 'round' | 'dedicated';

  @ApiProperty({ type: String, nullable: true, example: '09:00' })
  windowStart!: string | null;

  @ApiProperty({ type: String, nullable: true, example: '11:00' })
  windowEnd!: string | null;

  @ApiProperty({ type: Number, nullable: true })
  plannedMinutes!: number | null;

  @ApiProperty({ enum: VISIT_STATUSES, enumName: 'VisitStatus' })
  status!: VisitStatus;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time', description: 'Changes on every update; use for updatedSince' })
  updatedAt!: Date;
}

export class VisitPageDto extends PageMetaDto {
  @ApiProperty({ type: [VisitDto] })
  items!: VisitDto[];
}
