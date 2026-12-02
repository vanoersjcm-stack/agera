import { BadRequestException, Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiParam, ApiProperty, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { ApiErrors, BEARER_AUTH } from '../core/http/api-docs.js';
import { amount, asObject, isUuid, oneOf, optionalDate, optionalString, optionalUuid, requiredString } from '../core/http/validation.js';
import { COST_TYPES, PURCHASE_CATEGORIES, PurchaseInvoicesService, type PurchaseInvoiceView } from './purchase-invoices.service.js';

export class PurchaseInvoiceInputDto {
  @ApiProperty({ required: false, nullable: true, type: String, format: 'uuid', description: 'Supplier as a relation (third party)' }) supplierId?: string | null;
  @ApiProperty({ example: 'Sixt B.V.' }) supplierName!: string;
  @ApiProperty({ example: 'SX-2026-1182' }) invoiceNumber!: string;
  @ApiProperty({ format: 'date' }) invoiceDate!: string;
  @ApiProperty({ required: false, nullable: true, type: String, format: 'date' }) dueDate?: string | null;
  @ApiProperty({ enum: PURCHASE_CATEGORIES, description: 'cogs = cost of goods, opex = operating costs' }) category!: string;
  @ApiProperty({ enum: COST_TYPES }) costType!: string;
  @ApiProperty({ required: false, nullable: true, type: String }) description?: string | null;
  @ApiProperty({ required: false, nullable: true, type: String, format: 'uuid', description: 'Client the cost belongs to (margin per client)' }) clientId?: string | null;
  @ApiProperty({ example: '1450.00' }) amountExclVat!: string;
  @ApiProperty({ required: false, example: '21' }) vatRate?: string;
}

export class PurchaseInvoiceDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() supplierName!: string;
  @ApiProperty() invoiceNumber!: string;
  @ApiProperty({ format: 'date' }) invoiceDate!: string;
  @ApiProperty({ enum: PURCHASE_CATEGORIES }) category!: string;
  @ApiProperty({ enum: COST_TYPES }) costType!: string;
  @ApiProperty({ type: String, nullable: true }) clientName!: string | null;
  @ApiProperty({ type: String, nullable: true }) poNumber!: string | null;
  @ApiProperty() amountExclVat!: string;
  @ApiProperty() vatAmount!: string;
  @ApiProperty() totalAmount!: string;
  @ApiProperty({ enum: ['open', 'paid'] }) status!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date' }) paidOn!: string | null;
}

@ApiTags('invoices')
@ApiBearerAuth(BEARER_AUTH)
@ApiErrors(401, 403)
@Controller({ path: 'purchase-invoices', version: '1' })
export class PurchaseInvoicesController {
  constructor(private readonly purchases: PurchaseInvoicesService) {}

  @Get()
  @ApiOperation({ summary: 'Purchase invoices (cost ledger), newest first' })
  @ApiQuery({ name: 'from', required: false, type: String }) @ApiQuery({ name: 'to', required: false, type: String })
  @ApiQuery({ name: 'category', required: false, enum: PURCHASE_CATEGORIES }) @ApiQuery({ name: 'clientId', required: false, type: String })
  @ApiQuery({ name: 'status', required: false, enum: ['open', 'paid'] })
  @ApiOkResponse({ type: [PurchaseInvoiceDto] })
  @ApiErrors(400)
  list(@Query('from') from?: string, @Query('to') to?: string, @Query('category') category?: string, @Query('clientId') clientId?: string, @Query('status') status?: string): Promise<PurchaseInvoiceView[]> {
    if (clientId !== undefined && !isUuid(clientId)) throw new BadRequestException('clientId must be a UUID');
    return this.purchases.list({
      from: optionalDate('from', from) ?? undefined, to: optionalDate('to', to) ?? undefined,
      category: category === undefined ? undefined : oneOf('category', category, PURCHASE_CATEGORIES), clientId,
      status: status === undefined ? undefined : oneOf('status', status, ['open', 'paid'] as const),
    });
  }

  @Post()
  @ApiOperation({ summary: 'Book a supplier invoice (audit: purchase_invoice.created)' })
  @ApiBody({ type: PurchaseInvoiceInputDto })
  @ApiCreatedResponse({ type: PurchaseInvoiceDto })
  @ApiErrors(400)
  create(@Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<PurchaseInvoiceView> {
    const raw = asObject(body);
    const invoiceDate = optionalDate('invoiceDate', raw.invoiceDate);
    if (!invoiceDate) throw new BadRequestException('invoiceDate is required (YYYY-MM-DD)');
    const value = amount('amountExclVat', raw.amountExclVat);
    const vatRate = raw.vatRate === undefined || raw.vatRate === null || raw.vatRate === '' ? '21' : amount('vatRate', raw.vatRate);
    if (Number(vatRate) > 100) throw new BadRequestException('vatRate must be between 0 and 100');
    return this.purchases.create({
      supplierId: optionalUuid('supplierId', raw.supplierId), supplierName: requiredString('supplierName', raw.supplierName, 200).trim(),
      invoiceNumber: requiredString('invoiceNumber', raw.invoiceNumber, 60).trim(), invoiceDate, dueDate: optionalDate('dueDate', raw.dueDate),
      category: oneOf('category', raw.category, PURCHASE_CATEGORIES), costType: oneOf('costType', raw.costType, COST_TYPES),
      description: optionalString('description', raw.description, 255)?.trim() || null, clientId: optionalUuid('clientId', raw.clientId),
      amountExclVat: value, vatRate,
    }, identity);
  }

  @Patch(':id/paid')
  @ApiOperation({ summary: 'Mark a purchase invoice paid (audit: purchase_invoice.paid)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiBody({ schema: { type: 'object', properties: { paidOn: { type: 'string', format: 'date' } } } })
  @ApiOkResponse({ type: PurchaseInvoiceDto })
  @ApiErrors(400, 404, 409)
  markPaid(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<PurchaseInvoiceView> {
    const paidOn = optionalDate('paidOn', asObject(body).paidOn) ?? new Date().toISOString().slice(0, 10);
    return this.purchases.markPaid(id, paidOn, identity);
  }
}
