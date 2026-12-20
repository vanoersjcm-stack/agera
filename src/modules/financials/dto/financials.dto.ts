import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { FINANCIAL_CATEGORIES, type FinancialCategory, LINE_CATEGORIES, type LineCategory } from '../entities/financial-line-item.entity.js';
import { FINANCIAL_MODEL_STATUSES, type FinancialModelStatus } from '../entities/financial-model.entity.js';

const AMOUNT_DOC = 'Decimal amount (NUMERIC(15,2)), sent as JSON number or string, returned as string';

export class CreateFinancialModelDto {
  @ApiProperty({ maxLength: 100, example: 'FY2026 base case' })
  modelName!: string;

  @ApiProperty({ minimum: 2000, maximum: 2100, example: 2026 })
  fiscalYear!: number;

  @ApiPropertyOptional({ enum: FINANCIAL_MODEL_STATUSES, default: 'draft' })
  status?: FinancialModelStatus;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true, example: { scenario: 'base' } })
  metadata?: Record<string, unknown>;
}

export class UpdateFinancialModelStatusDto {
  @ApiProperty({ enum: FINANCIAL_MODEL_STATUSES })
  status!: FinancialModelStatus;
}

export class FinancialModelDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty()
  modelName!: string;

  @ApiProperty({ example: 2026 })
  fiscalYear!: number;

  @ApiProperty({ enum: FINANCIAL_MODEL_STATUSES })
  status!: FinancialModelStatus;
  @ApiProperty({ enum: ['DRAFT', 'IN_REVIEW', 'FINAL_LOCKED', 'ARCHIVED_WORM', 'EXPIRED_PURGE'], description: 'IDMS lifecycle' }) idmsStatus!: string;

  @ApiProperty({ type: 'object', additionalProperties: true })
  metadata!: Record<string, unknown>;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;
}

export class CreateFinancialLineItemDto {
  @ApiProperty({ enum: FINANCIAL_CATEGORIES })
  category!: FinancialCategory;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 100, example: 'Retail licences' })
  subcategory?: string | null;

  @ApiPropertyOptional({ example: 'existing_contract', description: 'Free text; standard values: existing_contract, new_business', default: 'existing_contract' })
  lineCategory?: LineCategory;

  @ApiProperty({ example: '2026-Q1', description: 'YYYY-Qn or YYYY-MM' })
  periodCode!: string;

  @ApiProperty({ type: String, example: '125000.00', description: AMOUNT_DOC })
  projectedAmount!: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: null, description: `${AMOUNT_DOC}; null until actuals are known` })
  actualAmount?: string | null;

  @ApiPropertyOptional({ default: 'EUR', example: 'EUR', description: 'ISO 4217 code' })
  currency?: string;
}

export class UpdateFinancialLineItemDto {
  @ApiPropertyOptional({ example: 'existing_contract', description: 'Free text; standard values: existing_contract, new_business' })
  lineCategory?: LineCategory;

  @ApiPropertyOptional({ type: String, example: '125000.00', description: AMOUNT_DOC })
  projectedAmount?: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: '131250.50', description: `${AMOUNT_DOC}; null clears the actual` })
  actualAmount?: string | null;
}

export class FinancialLineItemDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ format: 'uuid' })
  modelId!: string;

  @ApiProperty({ enum: FINANCIAL_CATEGORIES })
  category!: FinancialCategory;

  @ApiProperty({ type: String, nullable: true })
  subcategory!: string | null;

  @ApiProperty({ example: 'existing_contract', description: 'Free text; standard values: existing_contract, new_business' })
  lineCategory!: LineCategory;

  @ApiProperty({ example: '2026-Q1' })
  periodCode!: string;

  @ApiProperty({ example: '125000.00' })
  projectedAmount!: string;

  @ApiProperty({ type: String, nullable: true, example: '131250.50' })
  actualAmount!: string | null;

  @ApiProperty({ type: String, nullable: true, example: '6250.50', description: 'actualAmount - projectedAmount; null without actuals' })
  variance!: string | null;

  @ApiProperty({ example: 'EUR' })
  currency!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;
}

export class PnlAggregateDto {
  @ApiProperty({ type: String, nullable: true, example: '2026-Q1', description: 'null in totals' })
  periodCode!: string | null;

  @ApiProperty({ enum: FINANCIAL_CATEGORIES })
  category!: FinancialCategory;

  @ApiProperty({ example: 'EUR' })
  currency!: string;

  @ApiProperty({ example: 3 })
  lineCount!: number;

  @ApiProperty({ example: '250000.00' })
  projected!: string;

  @ApiProperty({ description: 'true when the actual is calculated from invoices, credit notes and purchase invoices' })
  fromLedger!: boolean;

  @ApiProperty({ type: String, nullable: true, example: '262500.00', description: 'null when no line has actuals' })
  actual!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '12500.00',
    description: 'Sum of (actual - projected) over lines that have actuals',
  })
  variance!: string | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 5,
    description: 'variance as % of the projection of the lines that have actuals',
  })
  variancePercent!: number | null;
}

export class PnlFiltersDto {
  @ApiProperty({ type: String, format: 'uuid', nullable: true, description: 'null = all approved models' })
  modelId!: string | null;

  @ApiProperty({ type: Number, nullable: true })
  fiscalYear!: number | null;

  @ApiProperty({ type: String, nullable: true, example: '2026-Q1' })
  period!: string | null;
}

export class LedgerPeriodDto {
  @ApiProperty({ example: '2026-Q1' }) period!: string;
  @ApiProperty({ example: '2026-01-01' }) from!: string;
  @ApiProperty({ example: '2026-03-31' }) to!: string;
  @ApiProperty({ example: '250000.00', description: 'Sent invoices, excl. VAT' }) invoiced!: string;
  @ApiProperty({ example: '7500.00', description: 'Approved credit notes, excl. VAT' }) creditNotes!: string;
  @ApiProperty({ example: '242500.00', description: 'invoiced − creditNotes' }) netRevenue!: string;
  @ApiProperty({ example: '7000.00', description: 'Licence-fee lines after credit notes (part of netRevenue)' }) licenceFees!: string;
  @ApiProperty({ example: '90000.00' }) cogs!: string;
  @ApiProperty({ example: '152500.00', description: 'netRevenue − cogs' }) grossMargin!: string;
  @ApiProperty({ example: '110000.00' }) opex!: string;
  @ApiProperty({ example: '42500.00', description: 'grossMargin − opex' }) result!: string;
  @ApiProperty({ example: '50925.00' }) vatCharged!: string;
  @ApiProperty({ example: '18900.00' }) vatOnPurchases!: string;
  @ApiProperty({ example: '32025.00', description: 'vatCharged − vatOnPurchases' }) vatPayable!: string;
  @ApiProperty({ example: 120 }) invoiceCount!: number;
  @ApiProperty({ example: 4 }) creditNoteCount!: number;
  @ApiProperty({ example: 60 }) purchaseCount!: number;
}

export class AgeingBucketDto {
  @ApiProperty({ enum: ['not_due', '1_30', '31_60', '61_90', '90_plus'] }) bucket!: string;
  @ApiProperty({ example: 12 }) count!: number;
  @ApiProperty({ example: '48400.00', description: 'Open amount incl. VAT' }) amount!: string;
}

export class LedgerDto {
  @ApiProperty({ example: 2026 }) year!: number;
  @ApiProperty({ type: [Number], example: [2026, 2025, 2024, 2023], description: 'Fiscal years that have documents in the books, newest first' }) years!: number[];
  @ApiProperty({ type: [LedgerPeriodDto] }) quarters!: LedgerPeriodDto[];
  @ApiProperty({ type: LedgerPeriodDto }) total!: LedgerPeriodDto;
  @ApiProperty({ type: [AgeingBucketDto], description: 'Open receivables today by days past the due date' }) ageing!: AgeingBucketDto[];
}

export class PnlDto {
  @ApiProperty({ type: PnlFiltersDto })
  filters!: PnlFiltersDto;

  @ApiProperty({ type: [PnlAggregateDto], description: 'Per period, category and currency' })
  rows!: PnlAggregateDto[];

  @ApiProperty({ type: [PnlAggregateDto], description: 'Per category and currency over the whole selection' })
  totals!: PnlAggregateDto[];
}
