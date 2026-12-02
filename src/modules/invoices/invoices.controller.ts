import { BadRequestException, Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiParam, ApiProperty, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { ApiErrors, BEARER_AUTH } from '../core/http/api-docs.js';
import { amount, asObject, isUuid, oneOf, optionalDate, optionalString, requiredString } from '../core/http/validation.js';
import { INVOICE_STATUSES, type InvoiceStatus } from './invoice.entity.js';
import { type CreditNoteInput, PAYMENT_METHODS, type PaymentInput, type PaymentView, type BillableSources, type GenerateInvoiceInput, type InvoiceInput, type InvoiceLineInput, type InvoiceLineView, InvoicesService, type InvoiceUpdate, type InvoiceView, LINE_SOURCES } from './invoices.service.js';

export class InvoiceInputDto {
  @ApiProperty({ format: 'uuid' }) clientId!: string;
  @ApiProperty({ required: false, example: 'INV-2026-0042', description: 'Leave out for the next automatic number (INV-YYYY-XXXX)' }) invoiceNumber?: string;
  @ApiProperty({ required: false, nullable: true, type: String }) description?: string | null;
  @ApiProperty({ format: 'date' }) issueDate!: string;
  @ApiProperty({ required: false, nullable: true, type: String, format: 'date' }) dueDate?: string | null;
  @ApiProperty({ example: '12500.00' }) amountExclVat!: string;
  @ApiProperty({ required: false, example: '2625.00' }) vatAmount?: string;
  @ApiProperty({ required: false, enum: ['draft', 'issued'], description: 'Only on create' }) status?: 'draft' | 'issued';
}

export class InvoiceDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) clientId!: string;
  @ApiProperty() clientName!: string;
  @ApiProperty() invoiceNumber!: string;
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty({ format: 'date' }) issueDate!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date' }) dueDate!: string | null;
  @ApiProperty() amountExclVat!: string;
  @ApiProperty() vatAmount!: string;
  @ApiProperty({ type: String, nullable: true }) vatRate!: string | null;
  @ApiProperty() totalAmount!: string;
  @ApiProperty({ enum: INVOICE_STATUSES }) status!: InvoiceStatus;
  @ApiProperty({ description: 'Issued and past its due date' }) overdue!: boolean;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) paidAt!: Date | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ format: 'date-time' }) updatedAt!: Date;
}

export class InvoiceStatusDto {
  @ApiProperty({ enum: INVOICE_STATUSES }) status!: InvoiceStatus;
}

export class InvoiceLineInputDto {
  @ApiProperty({ enum: LINE_SOURCES }) sourceType!: string;
  @ApiProperty({ required: false, nullable: true, format: 'uuid', description: 'Agreement or store visit id; empty for free lines' }) sourceId?: string | null;
  @ApiProperty({ required: false, nullable: true, type: String, description: 'Defaults to the agreement title or the store and visit date' }) description?: string | null;
  @ApiProperty({ required: false, example: '1' }) quantity?: string;
  @ApiProperty({ example: '450.00' }) unitPrice!: string;
  @ApiProperty({ required: false, example: '21', description: "Defaults to the invoice's vatRate" }) vatRate?: string;
  @ApiProperty({ required: false, nullable: true, format: 'uuid', description: 'Product from the catalogue (free lines); the description defaults to its name' }) productId?: string | null;
}

export class GenerateInvoiceDto {
  @ApiProperty({ format: 'uuid' }) clientId!: string;
  @ApiProperty({ required: false, nullable: true, type: String }) description?: string | null;
  @ApiProperty({ format: 'date' }) issueDate!: string;
  @ApiProperty({ required: false, nullable: true, type: String, format: 'date' }) dueDate?: string | null;
  @ApiProperty({ example: '21' }) vatRate!: string;
  @ApiProperty({ type: [InvoiceLineInputDto] }) lines!: InvoiceLineInputDto[];
}

function generateFields(raw: Record<string, unknown>): GenerateInvoiceInput {
  if (!isUuid(raw.clientId)) throw new BadRequestException('clientId must be a client id (UUID)');
  const issueDate = optionalDate('issueDate', raw.issueDate);
  if (!issueDate) throw new BadRequestException('issueDate is required (YYYY-MM-DD)');
  const dueDate = optionalDate('dueDate', raw.dueDate);
  if (dueDate && dueDate < issueDate) throw new BadRequestException('dueDate must be on or after issueDate');
  const vatRate = amount('vatRate', raw.vatRate ?? '21');
  if (Number(vatRate) > 100) throw new BadRequestException('vatRate must be between 0 and 100');
  if (!Array.isArray(raw.lines) || raw.lines.length === 0 || raw.lines.length > 200) throw new BadRequestException('lines must be a list of 1 to 200 lines');
  const lines = raw.lines.map((item): InvoiceLineInput => {
    const l = asObject(item);
    const sourceType = oneOf('sourceType', l.sourceType, LINE_SOURCES);
    const sourceId = sourceType === 'manual' ? null : l.sourceId;
    if (sourceType !== 'manual' && !isUuid(sourceId)) throw new BadRequestException('sourceId must be the agreement or store visit id (UUID)');
    const quantity = amount('quantity', l.quantity ?? '1');
    if (Number(quantity) <= 0) throw new BadRequestException('quantity must be more than 0');
    const lineVat = l.vatRate === undefined || l.vatRate === null || l.vatRate === '' ? vatRate : amount('vatRate', l.vatRate);
    if (Number(lineVat) > 100) throw new BadRequestException('vatRate must be between 0 and 100');
    const productId = l.productId === undefined || l.productId === null || l.productId === '' ? null : l.productId;
    if (productId !== null && (sourceType !== 'manual' || !isUuid(productId))) throw new BadRequestException('productId must be a product id (UUID) on a free line');
    return {
      sourceType, sourceId: (sourceId as string | null) ?? null, description: optionalString('description', l.description, 255)?.trim() || null,
      quantity, unitPrice: amount('unitPrice', l.unitPrice), vatRate: lineVat, productId: productId as string | null,
    };
  });
  return { clientId: raw.clientId, description: optionalString('description', raw.description, 255)?.trim() || null, issueDate, dueDate, vatRate, lines, thirdPartyOneOff: raw.thirdPartyOneOff === true };
}

export class PaymentInputDto {
  @ApiProperty({ format: 'date' }) paidOn!: string;
  @ApiProperty({ example: '1210.00', description: 'Negative for a refund to the client' }) amount!: string;
  @ApiProperty({ required: false, enum: PAYMENT_METHODS }) method?: string;
  @ApiProperty({ required: false, nullable: true, type: String }) reference?: string | null;
}

export class CreditNoteInputDto {
  @ApiProperty({ example: 'Price correction' }) reason!: string;
  @ApiProperty({ required: false, format: 'date', description: 'Defaults to today' }) issueDate?: string;
  @ApiProperty({ required: false, description: 'Lines to credit; leave out to credit the whole invoice', type: 'array', items: { type: 'object', properties: { lineId: { type: 'string', format: 'uuid' }, quantity: { type: 'string', nullable: true } } } })
  lines?: { lineId: string; quantity: string | null }[];
  @ApiProperty({ required: false, nullable: true, type: String, description: 'Free credit amount excl. VAT instead of lines' }) amountExclVat?: string | null;
}

function paymentFields(raw: Record<string, unknown>): PaymentInput {
  const paidOn = optionalDate('paidOn', raw.paidOn);
  if (!paidOn) throw new BadRequestException('paidOn is required (YYYY-MM-DD)');
  if (typeof raw.amount !== 'string' && typeof raw.amount !== 'number') throw new BadRequestException('amount is required');
  const text = String(raw.amount).trim();
  if (!/^-?\d{1,12}(\.\d{1,2})?$/.test(text) || Number(text) === 0) throw new BadRequestException('amount must be a non-zero amount with at most 2 decimals');
  return {
    paidOn, amount: Number(text).toFixed(2), method: raw.method === undefined ? 'bank_transfer' : oneOf('method', raw.method, PAYMENT_METHODS),
    reference: optionalString('reference', raw.reference, 100)?.trim() || null,
  };
}

function creditNoteFields(raw: Record<string, unknown>): CreditNoteInput {
  const reason = requiredString('reason', raw.reason, 255).trim();
  const issueDate = optionalDate('issueDate', raw.issueDate) ?? new Date().toISOString().slice(0, 10);
  const lines = raw.lines === undefined || raw.lines === null ? [] : raw.lines;
  if (!Array.isArray(lines) || lines.length > 200) throw new BadRequestException('lines must be a list of at most 200 lines');
  const parsed = lines.map((item) => {
    const l = asObject(item);
    if (!isUuid(l.lineId)) throw new BadRequestException('lineId must be an invoice line id (UUID)');
    const quantity = l.quantity === undefined || l.quantity === null || l.quantity === '' ? null : amount('quantity', l.quantity);
    if (quantity !== null && Number(quantity) <= 0) throw new BadRequestException('quantity must be more than 0');
    return { lineId: l.lineId, quantity };
  });
  const free = raw.amountExclVat === undefined || raw.amountExclVat === null || raw.amountExclVat === '' ? null : amount('amountExclVat', raw.amountExclVat);
  if (free !== null && Number(free) <= 0) throw new BadRequestException('amountExclVat must be more than 0');
  if (free !== null && parsed.length) throw new BadRequestException('Give either lines or amountExclVat, not both');
  return { reason, issueDate, lines: parsed, amountExclVat: free };
}

function invoiceFields(raw: Record<string, unknown>, partial: boolean): InvoiceInput | InvoiceUpdate {
  const out: InvoiceUpdate & { clientId?: string; status?: 'draft' | 'issued' } = {};
  if (!partial) {
    if (!isUuid(raw.clientId)) throw new BadRequestException('clientId must be a client id (UUID)');
    out.clientId = raw.clientId;
    if (raw.status !== undefined) out.status = oneOf('status', raw.status, ['draft', 'issued'] as const);
  } else if (raw.clientId !== undefined || raw.status !== undefined) {
    throw new BadRequestException('clientId and status cannot be edited here; use PATCH /v1/invoices/:id/status for the status');
  }
  if (partial ? raw.invoiceNumber !== undefined : raw.invoiceNumber !== undefined && raw.invoiceNumber !== null && raw.invoiceNumber !== '') {
    out.invoiceNumber = requiredString('invoiceNumber', raw.invoiceNumber, 50).trim();
  }
  if (!partial || raw.description !== undefined) out.description = optionalString('description', raw.description, 255)?.trim() || null;
  if (!partial || raw.issueDate !== undefined) {
    const issue = optionalDate('issueDate', raw.issueDate);
    if (!issue) throw new BadRequestException('issueDate is required (YYYY-MM-DD)');
    out.issueDate = issue;
  }
  if (!partial || raw.dueDate !== undefined) out.dueDate = optionalDate('dueDate', raw.dueDate);
  if (!partial || raw.amountExclVat !== undefined) out.amountExclVat = amount('amountExclVat', raw.amountExclVat);
  if (raw.vatAmount !== undefined) out.vatAmount = amount('vatAmount', raw.vatAmount);
  else if (!partial) out.vatAmount = '0.00';
  if (!partial && out.dueDate && out.issueDate && out.dueDate < out.issueDate) throw new BadRequestException('dueDate must be on or after issueDate');
  if (partial && Object.keys(out).length === 0) throw new BadRequestException('Provide at least one field to change');
  return out;
}

@ApiTags('invoices')
@ApiBearerAuth(BEARER_AUTH)
@ApiErrors(401, 403)
@Controller({ version: '1' })
export class InvoicesController {
  constructor(private readonly invoices: InvoicesService) {}

  @Get('invoices')
  @ApiOperation({ summary: 'Invoices of the active tenant' })
  @ApiQuery({ name: 'clientId', required: false })
  @ApiQuery({ name: 'status', required: false, enum: INVOICE_STATUSES })
  @ApiOkResponse({ type: [InvoiceDto] })
  @ApiErrors(400)
  list(@Query('clientId') clientId?: string, @Query('status') status?: string): Promise<InvoiceView[]> {
    if (clientId !== undefined && !isUuid(clientId)) throw new BadRequestException('clientId must be a UUID');
    return this.invoices.list({ clientId, status: status === undefined ? undefined : oneOf('status', status, INVOICE_STATUSES) });
  }

  @Post('invoices')
  @ApiOperation({ summary: 'Record an invoice (audit: invoice.created)' })
  @ApiBody({ type: InvoiceInputDto })
  @ApiCreatedResponse({ type: InvoiceDto })
  @ApiErrors(400, 409)
  create(@Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<InvoiceView> {
    return this.invoices.create(invoiceFields(asObject(body), false) as InvoiceInput, identity);
  }

  @Post('invoices/generate')
  @ApiOperation({
    summary: 'Generate a draft invoice from approved agreements, completed store visits and free lines (audit: invoice.created)',
    description: 'The number is assigned automatically (INV-YYYY-XXXX per organisation); subtotal, VAT and total are calculated from the lines.',
  })
  @ApiBody({ type: GenerateInvoiceDto })
  @ApiCreatedResponse({ type: InvoiceDto })
  @ApiErrors(400, 409)
  generate(@Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<InvoiceView> {
    return this.invoices.generate(generateFields(asObject(body)), identity);
  }

  @Get('clients/:id/billable')
  @ApiOperation({ summary: 'Approved agreements and completed, not yet invoiced store visits of a client' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiErrors(400, 404)
  billable(@Param('id', ParseUUIDPipe) id: string): Promise<BillableSources> {
    return this.invoices.billable(id);
  }

  @Get('invoices/:id/lines')
  @ApiOperation({ summary: 'Lines of an invoice with their source agreement or store visit' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiErrors(400, 404)
  lines(@Param('id', ParseUUIDPipe) id: string): Promise<InvoiceLineView[]> {
    return this.invoices.lines(id);
  }

  @Get('invoices/:id')
  @ApiOperation({ summary: 'One invoice' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: InvoiceDto })
  @ApiErrors(400, 404)
  get(@Param('id', ParseUUIDPipe) id: string): Promise<InvoiceView> {
    return this.invoices.get(id);
  }

  @Patch('invoices/:id')
  @ApiOperation({ summary: 'Edit a draft invoice (audit: invoice.updated)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiBody({ type: InvoiceInputDto })
  @ApiOkResponse({ type: InvoiceDto })
  @ApiErrors(400, 404, 409)
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<InvoiceView> {
    return this.invoices.update(id, invoiceFields(asObject(body), true), identity);
  }

  @Patch('invoices/:id/status')
  @ApiOperation({ summary: 'Issue, mark paid or cancel an invoice (audit: invoice.status_changed)', description: 'draft → issued | cancelled, issued → paid (records a payment of the open amount). A sent invoice cannot be cancelled: create a credit note.' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiBody({ type: InvoiceStatusDto })
  @ApiOkResponse({ type: InvoiceDto })
  @ApiErrors(400, 404, 409)
  status(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<InvoiceView> {
    return this.invoices.changeStatus(id, oneOf('status', asObject(body).status, INVOICE_STATUSES), identity);
  }

  @Get('invoices/:id/payments')
  @ApiOperation({ summary: 'Payments and refunds recorded on an invoice' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiErrors(400, 404)
  payments(@Param('id', ParseUUIDPipe) id: string): Promise<PaymentView[]> {
    return this.invoices.payments(id);
  }

  @Post('invoices/:id/payments')
  @ApiOperation({ summary: 'Record a (partial) payment or a refund (audit: invoice.payment_recorded)', description: 'The invoice becomes paid when nothing is left open.' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiBody({ type: PaymentInputDto })
  @ApiCreatedResponse({ type: InvoiceDto })
  @ApiErrors(400, 404, 409)
  addPayment(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<InvoiceView> {
    return this.invoices.addPayment(id, paymentFields(asObject(body)), identity);
  }

  @Post('invoices/:id/credit-note')
  @ApiOperation({ summary: 'Create a draft credit note (CN-YYYY-NNNN) for a sent invoice (audit: invoice.credit_note_created)', description: 'A sent invoice is never cancelled; it is credited in full or in part. The credit note goes through Approvals.' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiBody({ type: CreditNoteInputDto })
  @ApiCreatedResponse({ type: InvoiceDto })
  @ApiErrors(400, 404, 409)
  creditNote(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<InvoiceView> {
    return this.invoices.createCreditNote(id, creditNoteFields(asObject(body)), identity);
  }

  @Get('clients/:id/invoices')
  @ApiOperation({ summary: 'Invoices of one client' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: [InvoiceDto] })
  @ApiErrors(400, 404)
  forClient(@Param('id', ParseUUIDPipe) id: string): Promise<InvoiceView[]> {
    return this.invoices.listForClient(id);
  }
}
