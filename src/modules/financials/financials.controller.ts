import { BadRequestException, Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
  ApiProperty,
} from '@nestjs/swagger';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { parseAmount, parseOptionalAmount } from '../core/http/amounts.js';
import { ApiErrors, BEARER_AUTH } from '../core/http/api-docs.js';
import { asObject, oneOf, optionalString, optionalUuid, requiredString } from '../core/http/validation.js';
import { AllowJobRoles } from '../auth/job-roles.js';
import {
  CreateFinancialLineItemDto,
  CreateFinancialModelDto,
  FinancialLineItemDto,
  FinancialModelDto,
  LedgerDto,
  PnlDto,
  UpdateFinancialLineItemDto,
  UpdateFinancialModelStatusDto,
} from './dto/financials.dto.js';
import { type FinancialLineItem, FINANCIAL_CATEGORIES, isFinancialCategory, LINE_CATEGORIES } from './entities/financial-line-item.entity.js';
import { type FinancialModel, FINANCIAL_MODEL_STATUSES, isFinancialModelStatus } from './entities/financial-model.entity.js';
import {
  type CreateLineItemInput,
  type CreateModelInput,
  FinancialsService,
  type UpdateLineItemInput,
} from './financials.service.js';
import { PERIOD_CODE_PATTERN, parsePeriodFilter } from './period.js';

function toModelResponse(model: FinancialModel): FinancialModelDto {
  return {
    id: model.id,
    tenantId: model.tenantId,
    modelName: model.modelName,
    fiscalYear: model.fiscalYear,
    status: model.status,
    idmsStatus: model.idmsStatus,
    metadata: model.metadata,
    createdAt: model.createdAt,
    updatedAt: model.updatedAt,
  };
}

function toLineItemResponse(item: FinancialLineItem): FinancialLineItemDto {
  return {
    id: item.id,
    tenantId: item.tenantId,
    modelId: item.modelId,
    category: item.category,
    subcategory: item.subcategory ?? null,
    lineCategory: item.lineCategory,
    periodCode: item.periodCode,
    projectedAmount: item.projectedAmount,
    actualAmount: item.actualAmount ?? null,
    variance: item.variance ?? null,
    currency: item.currency,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

function parseFiscalYear(value: unknown, name = 'fiscalYear'): number {
  const year = typeof value === 'string' && /^\d{4}$/.test(value) ? Number(value) : value;
  if (typeof year !== 'number' || !Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new BadRequestException(`${name} must be an integer between 2000 and 2100`);
  }
  return year;
}

function parseCreateModel(body: unknown): CreateModelInput {
  const { modelName, fiscalYear, status, metadata } = asObject(body);
  if (status !== undefined && !isFinancialModelStatus(status)) {
    throw new BadRequestException(`status must be one of ${FINANCIAL_MODEL_STATUSES.join(', ')}`);
  }
  if (metadata !== undefined && (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata))) {
    throw new BadRequestException('metadata must be a JSON object');
  }
  return {
    modelName: requiredString('modelName', modelName, 100),
    fiscalYear: parseFiscalYear(fiscalYear),
    status: status ?? 'draft',
    metadata: (metadata as Record<string, unknown> | undefined) ?? {},
  };
}

function parseCreateLineItem(body: unknown): CreateLineItemInput {
  const { category, subcategory, lineCategory, periodCode, projectedAmount, actualAmount, currency } = asObject(body);
  if (!isFinancialCategory(category)) {
    throw new BadRequestException(`category must be one of ${FINANCIAL_CATEGORIES.join(', ')}`);
  }
  if (typeof periodCode !== 'string' || !PERIOD_CODE_PATTERN.test(periodCode)) {
    throw new BadRequestException('periodCode must be YYYY-Qn or YYYY-MM');
  }
  if (currency !== undefined && (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency))) {
    throw new BadRequestException('currency must be a 3-letter ISO 4217 code');
  }
  return {
    category,
    subcategory: optionalString('subcategory', subcategory, 100),
    lineCategory: lineCategory === undefined ? 'existing_contract' : requiredString('lineCategory', lineCategory, 60),
    periodCode,
    projectedAmount: parseAmount('projectedAmount', projectedAmount),
    actualAmount: parseOptionalAmount('actualAmount', actualAmount),
    currency: currency ?? 'EUR',
  };
}

function parseUpdateLineItem(body: unknown): UpdateLineItemInput {
  const raw = asObject(body);
  const input: UpdateLineItemInput = {};
  if (raw.projectedAmount !== undefined) {
    input.projectedAmount = parseAmount('projectedAmount', raw.projectedAmount);
  }
  if (raw.actualAmount !== undefined) {
    input.actualAmount = parseOptionalAmount('actualAmount', raw.actualAmount);
  }
  if (raw.lineCategory !== undefined) {
    input.lineCategory = requiredString('lineCategory', raw.lineCategory, 60);
  }
  if (Object.keys(input).length === 0) {
    throw new BadRequestException('Provide projectedAmount, actualAmount and/or lineCategory');
  }
  return input;
}

export class WaterfallDto {
  @ApiProperty({ example: 2026 }) fiscalYear!: number;
  @ApiProperty({ example: 'EUR' }) currency!: string;
  @ApiProperty({ description: 'Planned revenue of approved financial plans for the fiscal year', example: '500000.00' }) baseline!: string;
  @ApiProperty({ description: 'Annual value of active agreements', example: '120000.00' }) expansion!: string;
  @ApiProperty({ description: 'Churn risk of active agreements ending within 90 days', example: '30000.00' }) churn!: string;
  @ApiProperty({ description: 'baseline + expansion - churn', example: '590000.00' }) prognosis!: string;
  @ApiProperty({ description: 'Paid invoices (excl. VAT) in the fiscal year', example: '210000.00' }) actuals!: string;
  @ApiProperty({ description: 'Value of open Vanguard deals (not yet handed to operations), for what-if analysis', example: '80000.00' }) openPipeline!: string;
  @ApiProperty({ description: 'Open deals × win chance of their stage (Workspace setup). Shown separately; never part of planned sales, the prognosis or actuals', example: '32000.00' }) weightedPipeline!: string;
  @ApiProperty({ type: 'array', items: { type: 'object' }, description: 'Per open stage: deals, value, winChance (%) and weighted value' }) pipelineByStage!: unknown[];
}

export class PlanDeviationDto {
  @ApiProperty({ format: 'uuid' }) lineId!: string;
  @ApiProperty({ format: 'uuid' }) modelId!: string;
  @ApiProperty() modelName!: string;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) clientId!: string | null;
  @ApiProperty({ type: String, nullable: true }) clientName!: string | null;
  @ApiProperty({ enum: FINANCIAL_CATEGORIES }) category!: string;
  @ApiProperty({ example: '2026-Q1' }) periodCode!: string;
  @ApiProperty({ example: 'EUR' }) currency!: string;
  @ApiProperty({ example: '100000.00' }) planned!: string;
  @ApiProperty({ example: '82000.00' }) actual!: string;
  @ApiProperty({ example: '-18000.00', description: 'actual - planned' }) variance!: string;
  @ApiProperty({ example: 18, description: 'Adverse deviation in % of the planned amount' }) deviationPercent!: number;
  @ApiProperty() observedAt!: Date;
}

export class PlanYearDto {
  @ApiProperty({ format: 'uuid' }) modelId!: string;
  @ApiProperty({ enum: FINANCIAL_MODEL_STATUSES }) status!: string;
  @ApiProperty({ example: 2026 }) year!: number;
  @ApiProperty({ example: '240000.00', description: 'Planned revenue and licence fees' }) revenue!: string;
  @ApiProperty({ example: '90000.00', description: 'Planned cost of goods and operating costs' }) costs!: string;
  @ApiProperty({ example: '120000.00' }) actualRevenue!: string;
  @ApiProperty({ example: '40000.00' }) actualCosts!: string;
}

@ApiTags('financials')
@ApiBearerAuth(BEARER_AUTH)
@ApiErrors(401, 403)
@Controller({ path: 'financials', version: '1' })
export class FinancialsController {
  constructor(private readonly financials: FinancialsService) {}

  @Get('waterfall')
  @ApiOperation({ summary: 'Run-rate waterfall: baseline → signed expansion → known churn → live prognosis, with invoiced actuals' })
  @ApiQuery({ name: 'fiscalYear', required: false, type: Number, example: 2026, description: 'Defaults to the current year' })
  @ApiOkResponse({ type: WaterfallDto })
  @ApiErrors(400)
  waterfall(@Query('fiscalYear') fiscalYear?: string): Promise<WaterfallDto> {
    return this.financials.waterfall(fiscalYear === undefined || fiscalYear === '' ? new Date().getFullYear() : parseFiscalYear(fiscalYear));
  }

  @Get('pnl')
  @AllowJobRoles('HQ_ADMIN', 'ACCOUNT_MANAGER')
  @ApiOperation({
    summary: 'Aggregated P&L: projection vs. actuals per period and category (internal margin report: platform admins, HQ admins and account managers only)',
    description:
      'Filtered by the caller\'s tenant (enforced by PostgreSQL row-level security) and optionally by model, fiscal ' +
      'year and period. Without modelId, only approved models are aggregated. A quarter (2026-Q1) also includes ' +
      'monthly lines of that quarter (2026-01..03).',
  })
  @ApiQuery({ name: 'modelId', required: false, format: 'uuid' })
  @ApiQuery({ name: 'clientId', required: false, format: 'uuid', description: 'Only plans linked to this client' })
  @ApiQuery({ name: 'fiscalYear', required: false, type: Number, example: 2026 })
  @ApiQuery({ name: 'period', required: false, description: 'YYYY, YYYY-Qn or YYYY-MM', example: '2026-Q1' })
  @ApiOkResponse({ type: PnlDto })
  @ApiErrors(400, 404)
  async pnl(
    @Query('modelId') modelId?: string,
    @Query('fiscalYear') fiscalYear?: string,
    @Query('period') period?: string,
    @Query('clientId') clientId?: string,
  ): Promise<PnlDto> {
    const filters = {
      modelId: optionalUuid('modelId', modelId),
      fiscalYear: fiscalYear === undefined ? null : parseFiscalYear(fiscalYear),
      period: period === undefined || period === '' ? null : period,
    };
    const result = await this.financials.pnl({
      modelId: filters.modelId,
      clientId: optionalUuid('clientId', clientId),
      fiscalYear: filters.fiscalYear,
      period: parsePeriodFilter(period),
    });
    return { filters, ...result };
  }

  @Get('ledger')
  @AllowJobRoles('HQ_ADMIN', 'ACCOUNT_MANAGER')
  @ApiOperation({
    summary: 'Figures from the books per quarter: invoiced, credit notes, net revenue, cost of goods, operating costs, result, VAT; plus receivables ageing',
    description: 'Sums of the documents themselves (sent invoices, approved credit notes, purchase invoices), excl. VAT unless stated.',
  })
  @ApiQuery({ name: 'year', required: false, type: Number, example: 2026 })
  @ApiOkResponse({ type: LedgerDto })
  @ApiErrors(400)
  ledger(@Query('year') year?: string): Promise<LedgerDto> {
    return this.financials.ledger(year === undefined || year === '' ? new Date().getFullYear() : parseFiscalYear(year));
  }

  @Get('deviations')
  @AllowJobRoles('HQ_ADMIN', 'ACCOUNT_MANAGER')
  @ApiOperation({ summary: 'Approved plan lines with an adverse deviation from plan (revenue short, costs over), with planned, actual and deviation %' })
  @ApiOkResponse({ type: [PlanDeviationDto] })
  deviations(): Promise<PlanDeviationDto[]> {
    return this.financials.deviations();
  }

  @Get('plan-years')
  @AllowJobRoles('HQ_ADMIN', 'ACCOUNT_MANAGER')
  @ApiOperation({ summary: 'Planned and actual revenue and costs per financial plan per year (draft and approved plans)' })
  @ApiQuery({ name: 'from', required: false, type: Number, example: 2025 })
  @ApiQuery({ name: 'to', required: false, type: Number, example: 2028 })
  @ApiOkResponse({ type: [PlanYearDto] })
  @ApiErrors(400)
  planYears(@Query('from') from?: string, @Query('to') to?: string): Promise<PlanYearDto[]> {
    const start = from ? parseFiscalYear(from) : 2025;
    const end = to ? parseFiscalYear(to) : 2028;
    if (end < start || end - start > 10) throw new BadRequestException('to must be at most 10 years after from');
    return this.financials.planYears(start, end);
  }

  @Post('models')
  @ApiOperation({ summary: 'Create a financial model (audit: financial_model.created)' })
  @ApiBody({ type: CreateFinancialModelDto })
  @ApiCreatedResponse({ type: FinancialModelDto })
  @ApiErrors(400)
  async createModel(@Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<FinancialModelDto> {
    return toModelResponse(await this.financials.createModel(parseCreateModel(body), identity));
  }

  @Get('models')
  @ApiOperation({ summary: 'List financial models of the tenant' })
  @ApiQuery({ name: 'fiscalYear', required: false, type: Number })
  @ApiOkResponse({ type: [FinancialModelDto] })
  @ApiErrors(400)
  async listModels(@Query('fiscalYear') fiscalYear?: string): Promise<FinancialModelDto[]> {
    const year = fiscalYear === undefined ? null : parseFiscalYear(fiscalYear);
    return (await this.financials.listModels(year)).map(toModelResponse);
  }

  @Get('models/:id')
  @ApiOperation({ summary: 'Get a financial model' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: FinancialModelDto })
  @ApiErrors(400, 404)
  async getModel(@Param('id', ParseUUIDPipe) id: string): Promise<FinancialModelDto> {
    return toModelResponse(await this.financials.getModel(id));
  }

  @Patch('models/:id/status')
  @ApiOperation({ summary: 'Change a model status (audit: financial_model.status_changed)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiBody({ type: UpdateFinancialModelStatusDto })
  @ApiOkResponse({ type: FinancialModelDto })
  @ApiErrors(400, 404)
  async updateModelStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() identity: AuthenticatedUser,
  ): Promise<FinancialModelDto> {
    const { status } = asObject(body);
    if (!isFinancialModelStatus(status)) {
      throw new BadRequestException(`status must be one of ${FINANCIAL_MODEL_STATUSES.join(', ')}`);
    }
    return toModelResponse(await this.financials.updateModelStatus(id, status, identity));
  }

  @Get('models/:id/line-items')
  @ApiOperation({ summary: 'List the line items of a model' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: [FinancialLineItemDto] })
  @ApiErrors(400, 404)
  async listLineItems(@Param('id', ParseUUIDPipe) id: string): Promise<FinancialLineItemDto[]> {
    return (await this.financials.listLineItems(id)).map(toLineItemResponse);
  }

  @Post('models/:id/line-items')
  @ApiOperation({ summary: 'Add a projected (and optionally actual) line item (audit: financial_line_item.created)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiBody({ type: CreateFinancialLineItemDto })
  @ApiCreatedResponse({ type: FinancialLineItemDto })
  @ApiErrors(400, 404)
  async addLineItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() identity: AuthenticatedUser,
  ): Promise<FinancialLineItemDto> {
    return toLineItemResponse(await this.financials.addLineItem(id, parseCreateLineItem(body), identity));
  }

  @Patch('line-items/:id')
  @ApiOperation({ summary: 'Record actuals or revise the projection (audit: financial_line_item.updated)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiBody({ type: UpdateFinancialLineItemDto })
  @ApiOkResponse({ type: FinancialLineItemDto })
  @ApiErrors(400, 404)
  async updateLineItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() identity: AuthenticatedUser,
  ): Promise<FinancialLineItemDto> {
    return toLineItemResponse(await this.financials.updateLineItem(id, parseUpdateLineItem(body), identity));
  }
}
