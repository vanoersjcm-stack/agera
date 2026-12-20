import { BadRequestException, Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, UploadedFile, UseFilters, UseInterceptors } from '@nestjs/common';
import { GENDERS, LETTER_LANGUAGES, SALUTATION_MODES } from './salutation.js';
import { FileInterceptor } from '@nestjs/platform-express';
import { AllowJobRoles } from '../auth/job-roles.js';
import { UploadExceptionFilter } from '../retailcare/media/upload-exception.filter.js';
import { MAX_IMPORT_BYTES } from './client-import.js';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiParam, ApiProperty, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { ApiErrors, BEARER_AUTH } from '../core/http/api-docs.js';
import { asObject, isUuid, oneOf, optionalString, optionalUuid, requiredString } from '../core/http/validation.js';
import { type ClientImportResult, type ClientInput, type ClientRecord, ClientsService, type ClientSummary, type ClientUpdate, type ContactInput } from './clients.service.js';
import { CLIENT_LIFECYCLES, CLIENT_STATUSES, type ClientStatus, COMPANY_SIZES, type CompanySize, CREDIT_STATUSES, type CreditStatus, ENTITY_CATEGORIES, type EntityCategory, ORGANIZATION_TYPES, type OrganizationType } from './entities/client.entity.js';
import type { Contact } from './entities/contact.entity.js';

export class ClientInputDto {
  @ApiProperty({ example: 'TechNova Electronics' }) name!: string;
  @ApiProperty({ required: false, nullable: true, type: String, example: 'TechNova Electronics B.V.' }) legalName?: string | null;
  @ApiProperty({ required: false, nullable: true, type: String }) vatNumber?: string | null;
  @ApiProperty({ required: false, nullable: true, type: String }) city?: string | null;
  @ApiProperty({ required: false, nullable: true, type: String }) country?: string | null;
  @ApiProperty({ required: false, nullable: true, type: String, description: 'Chamber of Commerce (KvK) number' }) kvkNumber?: string | null;
  @ApiProperty({ required: false, nullable: true, type: String }) sector?: string | null;
  @ApiProperty({ required: false, nullable: true, type: String }) address?: string | null;
  @ApiProperty({ required: false, example: 'Net 30 days' }) paymentTerms?: string;
  @ApiProperty({ required: false, example: '50000.00' }) creditLimit?: string;
  @ApiProperty({ required: false, enum: CREDIT_STATUSES }) creditStatus?: CreditStatus;
  @ApiProperty({ required: false, nullable: true, type: String, description: 'Customer number in the ERP system' }) erpId?: string | null;
  @ApiProperty({ required: false, nullable: true, type: String, format: 'uuid' }) accountManagerId?: string | null;
  @ApiProperty({ required: false, type: [String], description: 'Additional account managers who share this client (replaces the current list)' }) sharedAccountManagerIds?: string[];
  @ApiProperty({ required: false, enum: ENTITY_CATEGORIES, description: "'private' is visible only to its creator" }) entityCategory?: EntityCategory;
  @ApiProperty({ required: false, nullable: true, enum: ORGANIZATION_TYPES }) organizationType?: OrganizationType | null;
  @ApiProperty({ required: false, nullable: true, enum: COMPANY_SIZES, description: 'Only for commercial_enterprise' }) companySize?: CompanySize | null;
  @ApiProperty({ required: false, description: 'Key account: high-severity issues escalate above the account manager' }) isKeyAccount?: boolean;
  @ApiProperty({ required: false, enum: CLIENT_LIFECYCLES, description: "Defaults to 'client' through the API (the app's form starts new leads as 'prospect'). Prospects cannot get invoices, financial plans or stores; winning a deal makes them a client. Changing it later is for HQ admins." }) lifecycle?: 'prospect' | 'client';
  @ApiProperty({ required: false, nullable: true, type: String }) phone?: string | null;
  @ApiProperty({ required: false, nullable: true, type: String }) email?: string | null;
}

export class ClientUpdateDto extends ClientInputDto {
  @ApiProperty({ required: false, enum: CLIENT_STATUSES }) status?: ClientStatus;
}

export class ClientDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) tenantId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) legalName!: string | null;
  @ApiProperty({ type: String, nullable: true }) vatNumber!: string | null;
  @ApiProperty({ type: String, nullable: true }) city!: string | null;
  @ApiProperty({ type: String, nullable: true }) country!: string | null;
  @ApiProperty({ enum: CLIENT_STATUSES }) status!: ClientStatus;
  @ApiProperty({ type: String, nullable: true }) kvkNumber!: string | null;
  @ApiProperty({ type: String, nullable: true }) sector!: string | null;
  @ApiProperty({ type: String, nullable: true }) address!: string | null;
  @ApiProperty() paymentTerms!: string;
  @ApiProperty({ example: '50000.00' }) creditLimit!: string;
  @ApiProperty({ enum: CREDIT_STATUSES }) creditStatus!: CreditStatus;
  @ApiProperty({ type: String, nullable: true }) erpId!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) accountManagerId!: string | null;
  @ApiProperty({ type: String, nullable: true }) accountManagerName!: string | null;
  @ApiProperty({ description: 'Additional account managers who share this client', type: 'array', items: { type: 'object', properties: { id: { type: 'string', format: 'uuid' }, name: { type: 'string' } } } })
  sharedAccountManagers!: { id: string; name: string }[];
  @ApiProperty({ enum: ENTITY_CATEGORIES }) entityCategory!: EntityCategory;
  @ApiProperty({ type: String, nullable: true, enum: ORGANIZATION_TYPES }) organizationType!: OrganizationType | null;
  @ApiProperty({ type: String, nullable: true, enum: COMPANY_SIZES }) companySize!: CompanySize | null;
  @ApiProperty({ description: 'Key account: high-severity issues escalate above the account manager' }) isKeyAccount!: boolean;
  @ApiProperty({ enum: CLIENT_LIFECYCLES }) lifecycle!: 'prospect' | 'client';
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) becameClientAt!: Date | null;
  @ApiProperty({ type: String, nullable: true }) phone!: string | null;
  @ApiProperty({ type: String, nullable: true }) email!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) createdBy!: string | null;
  @ApiProperty() activeAgreements!: number;
  @ApiProperty() activeRooms!: number;
  @ApiProperty({ description: 'Planned revenue of approved financial plans for this client', example: '240000.00' }) contractValue!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ format: 'date-time' }) updatedAt!: Date;
}

export class ContactInputDto {
  @ApiProperty() firstName!: string;
  @ApiProperty({ required: false, nullable: true, type: String }) lastName?: string | null;
  @ApiProperty({ required: false, nullable: true, type: String }) email?: string | null;
  @ApiProperty({ required: false, nullable: true, type: String }) phone?: string | null;
  @ApiProperty({ required: false, nullable: true, type: String }) roleTitle?: string | null;
  @ApiProperty({ required: false, description: 'Only one primary contact per client' }) isPrimary?: boolean;
  @ApiProperty({ required: false, nullable: true, type: String, example: 'Dr.' }) academicTitlePrefix?: string | null;
  @ApiProperty({ required: false, nullable: true, type: String, example: 'P.' }) initials?: string | null;
  @ApiProperty({ required: false, nullable: true, type: String, example: 'van' }) surnamePrefix?: string | null;
  @ApiProperty({ required: false, nullable: true, type: String, example: 'PhD' }) academicTitleSuffix?: string | null;
  @ApiProperty({ required: false, enum: GENDERS }) gender?: string;
  @ApiProperty({ required: false, enum: SALUTATION_MODES, description: 'formal (default) or informal ("Beste Peter,")' }) salutationMode?: string;
  @ApiProperty({ required: false, enum: LETTER_LANGUAGES, description: 'Language of letters to this contact' }) letterLanguage?: string;
}

export class ContactDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) clientId!: string;
  @ApiProperty() firstName!: string;
  @ApiProperty({ type: String, nullable: true }) lastName!: string | null;
  @ApiProperty({ type: String, nullable: true }) email!: string | null;
  @ApiProperty({ type: String, nullable: true }) phone!: string | null;
  @ApiProperty({ type: String, nullable: true }) roleTitle!: string | null;
  @ApiProperty() isPrimary!: boolean;
  @ApiProperty({ format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ format: 'date-time' }) updatedAt!: Date;
}

export class PlanRefDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() modelName!: string;
  @ApiProperty() fiscalYear!: number;
  @ApiProperty() status!: string;
}

export class ClientRecordDto {
  @ApiProperty({ type: ClientDto }) client!: ClientDto;
  @ApiProperty({ type: [ContactDto] }) contacts!: ContactDto[];
  @ApiProperty({ type: 'array', items: { type: 'object' } }) agreements!: unknown[];
  @ApiProperty({ type: 'array', items: { type: 'object' } }) rooms!: unknown[];
  @ApiProperty({ type: [PlanRefDto] }) plans!: PlanRefDto[];
  @ApiProperty({ type: 'array', items: { type: 'object' }, description: 'Stores linked to this client' }) stores!: unknown[];
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function uuidList(name: string, value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 500 || !value.every(isUuid)) throw new BadRequestException(`${name} must be a list of ids`);
  return [...new Set(value.map((v) => v.toLowerCase()))];
}

export class ClientAssignDto {
  @ApiProperty({ type: [String], description: 'Clients to assign' }) clientIds!: string[];
  @ApiProperty({ type: String, nullable: true, format: 'uuid', description: 'Account manager; null makes the clients unassigned' }) accountManagerId!: string | null;
  @ApiProperty({ required: false, type: [String], description: 'Account managers who share these clients (replaces the current list)' }) sharedAccountManagerIds?: string[];
}

function clientFields(raw: Record<string, unknown>, partial: boolean): ClientUpdate {
  const out: ClientUpdate = {};
  if (!partial || raw.name !== undefined) out.name = requiredString('name', raw.name, 200).trim();
  for (const [key, max] of [['legalName', 200], ['vatNumber', 50], ['city', 100], ['country', 100], ['kvkNumber', 20], ['sector', 100], ['erpId', 50], ['houseNumber', 20], ['suiteNumber', 20], ['postalCode', 20]] as const) {
    if (!partial || raw[key] !== undefined) out[key] = optionalString(key, raw[key], max)?.trim() || null;
  }
  const street = raw.street !== undefined ? raw.street : raw.address;
  if (!partial || street !== undefined) out.street = optionalString('street', street, 200)?.trim() || null;
  if (raw.defaultPartnerId !== undefined) out.defaultPartnerId = optionalUuid('defaultPartnerId', raw.defaultPartnerId);
  if (raw.paymentTerms !== undefined) out.paymentTerms = requiredString('paymentTerms', raw.paymentTerms, 100).trim();
  if (raw.creditLimit !== undefined) {
    const value = typeof raw.creditLimit === 'number' ? raw.creditLimit : Number(raw.creditLimit);
    if (raw.creditLimit === '' || raw.creditLimit === null || !Number.isFinite(value) || value < 0 || value >= 1e12) {
      throw new BadRequestException('creditLimit must be a non-negative amount');
    }
    out.creditLimit = value.toFixed(2);
  }
  if (raw.creditStatus !== undefined) {
    if (!CREDIT_STATUSES.includes(raw.creditStatus as CreditStatus)) {
      throw new BadRequestException(`creditStatus must be one of ${CREDIT_STATUSES.join(', ')}`);
    }
    out.creditStatus = raw.creditStatus as CreditStatus;
  }
  if (raw.accountManagerId !== undefined) out.accountManagerId = optionalUuid('accountManagerId', raw.accountManagerId);
  if (raw.sharedAccountManagerIds !== undefined) out.sharedAccountManagerIds = uuidList('sharedAccountManagerIds', raw.sharedAccountManagerIds);
  if (!partial || raw.entityCategory !== undefined) out.entityCategory = oneOf('entityCategory', raw.entityCategory ?? 'client', ENTITY_CATEGORIES);
  if (out.entityCategory !== undefined) {
    out.customCategory = out.entityCategory === 'custom' ? requiredString('customCategory', raw.customCategory, 60).trim() || null : null;
    if (out.entityCategory === 'custom' && !out.customCategory) throw new BadRequestException('customCategory is required for a custom category');
  }
  if (!partial || raw.organizationType !== undefined) out.organizationType = raw.organizationType == null || raw.organizationType === '' ? null : oneOf('organizationType', raw.organizationType, ORGANIZATION_TYPES);
  if (!partial || raw.companySize !== undefined) out.companySize = raw.companySize == null || raw.companySize === '' ? null : oneOf('companySize', raw.companySize, COMPANY_SIZES);
  if (out.companySize && out.organizationType !== undefined && out.organizationType !== 'commercial_enterprise') throw new BadRequestException('companySize only applies to commercial_enterprise');
  if (raw.isKeyAccount !== undefined) {
    if (typeof raw.isKeyAccount !== 'boolean') throw new BadRequestException('isKeyAccount must be true or false');
    out.isKeyAccount = raw.isKeyAccount;
  }
  if (raw.lifecycle !== undefined) out.lifecycle = oneOf('lifecycle', raw.lifecycle, CLIENT_LIFECYCLES);
  if (!partial || raw.phone !== undefined) out.phone = optionalString('phone', raw.phone, 50)?.trim() || null;
  if (!partial || raw.email !== undefined) {
    const email = optionalString('email', raw.email, 255)?.trim().toLowerCase() || null;
    if (email !== null && !EMAIL.test(email)) throw new BadRequestException('email must be a valid e-mail address');
    out.email = email;
  }
  if (raw.status !== undefined) {
    if (!partial || !CLIENT_STATUSES.includes(raw.status as ClientStatus)) {
      throw new BadRequestException(`status must be one of ${CLIENT_STATUSES.join(', ')}`);
    }
    out.status = raw.status as ClientStatus;
  }
  if (partial && Object.keys(out).length === 0) throw new BadRequestException('Provide at least one field to change');
  return out;
}

function contactFields(raw: Record<string, unknown>, partial: boolean): Partial<ContactInput> {
  const out: Partial<ContactInput> = {};
  if (!partial || raw.firstName !== undefined) out.firstName = requiredString('firstName', raw.firstName, 100).trim();
  for (const [key, max] of [['lastName', 100], ['phone', 50], ['roleTitle', 150]] as const) {
    if (!partial || raw[key] !== undefined) out[key] = optionalString(key, raw[key], max)?.trim() || null;
  }
  if (!partial || raw.email !== undefined) {
    const email = optionalString('email', raw.email, 255)?.trim().toLowerCase() || null;
    if (email !== null && !EMAIL.test(email)) throw new BadRequestException('email must be a valid e-mail address');
    out.email = email;
  }
  for (const [key, max] of [['academicTitlePrefix', 40], ['initials', 20], ['surnamePrefix', 30], ['academicTitleSuffix', 40]] as const) {
    if (raw[key] !== undefined) out[key] = optionalString(key, raw[key], max)?.trim() || null;
  }
  for (const [key, values] of [['gender', GENDERS], ['salutationMode', SALUTATION_MODES], ['letterLanguage', LETTER_LANGUAGES]] as const) {
    if (raw[key] === undefined) continue;
    if (!(values as readonly unknown[]).includes(raw[key])) throw new BadRequestException(`${key} must be one of ${values.join(', ')}`);
    (out as Record<string, unknown>)[key] = raw[key];
  }
  if (raw.isPrimary !== undefined) {
    if (typeof raw.isPrimary !== 'boolean') throw new BadRequestException('isPrimary must be a boolean');
    out.isPrimary = raw.isPrimary;
  } else if (!partial) {
    out.isPrimary = false;
  }
  if (partial && Object.keys(out).length === 0) throw new BadRequestException('Provide at least one field to change');
  return out;
}

@ApiTags('clients')
@ApiBearerAuth(BEARER_AUTH)
@ApiErrors(401, 403)
@Controller({ path: 'clients', version: '1' })
export class ClientsController {
  constructor(private readonly clients: ClientsService) {}

  @Get()
  @ApiOperation({ summary: 'Clients and third parties of the active tenant with active agreements, active rooms and contract value', description: 'Account managers and field representatives see clients and operational relations (emergency services, day-to-day suppliers) only.' })
  @ApiOkResponse({ type: [ClientDto] })
  list(@CurrentUser() identity: AuthenticatedUser): Promise<ClientSummary[]> {
    return this.clients.list(identity);
  }

  @Post()
  @AllowJobRoles('HQ_ADMIN', 'ACCOUNT_MANAGER')
  @ApiOperation({ summary: 'Create a client company or third party (audit: client.created)', description: 'Account managers may create clients and operational relations only.' })
  @ApiBody({ type: ClientInputDto })
  @ApiCreatedResponse({ type: ClientDto })
  @ApiErrors(400)
  create(@Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<ClientSummary> {
    return this.clients.create(clientFields(asObject(body), false) as ClientInput, identity);
  }

  @Post('import')
  @HttpCode(200)
  @AllowJobRoles('HQ_ADMIN', 'ACCOUNT_MANAGER')
  @UseFilters(UploadExceptionFilter)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_IMPORT_BYTES, files: 1, fields: 5 } }))
  @ApiOperation({ summary: 'Bulk import clients and contacts from CSV/XLSX; dryRun=true (default) only validates (audit: clients.bulk_imported)' })
  @ApiConsumes('multipart/form-data')
  @ApiOkResponse({ schema: { type: 'object' } })
  @ApiErrors(400)
  importClients(
    @UploadedFile() file: { buffer: Buffer; originalname: string; size: number } | undefined,
    @Query('dryRun') dryRun: string | undefined,
    @CurrentUser() identity: AuthenticatedUser,
  ): Promise<ClientImportResult> {
    if (!file || file.size === 0) throw new BadRequestException('file is required (CSV or XLSX)');
    if (dryRun !== undefined && dryRun !== 'true' && dryRun !== 'false') throw new BadRequestException('dryRun must be true or false');
    return this.clients.importFile(file.buffer, file.originalname, dryRun !== 'false', identity);
  }

  @Post('assign')
  @HttpCode(200)
  @AllowJobRoles('HQ_ADMIN')
  @ApiOperation({ summary: 'Assign clients to an account manager in bulk, optionally shared with more account managers (audit: clients.assigned)', description: 'Account managers and sales team leads only see their own, their team\'s, shared and unassigned clients.' })
  @ApiBody({ type: ClientAssignDto })
  @ApiOkResponse({ schema: { type: 'object', properties: { updated: { type: 'integer' } } } })
  @ApiErrors(400)
  assign(@Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<{ updated: number }> {
    const raw = asObject(body);
    const clientIds = uuidList('clientIds', raw.clientIds);
    if (clientIds.length === 0) throw new BadRequestException('clientIds must name at least one client');
    const shared = raw.sharedAccountManagerIds === undefined ? undefined : uuidList('sharedAccountManagerIds', raw.sharedAccountManagerIds);
    return this.clients.assign(clientIds, optionalUuid('accountManagerId', raw.accountManagerId ?? null), shared, identity);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Client record with contacts, agreements, client rooms and financial plans' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: ClientRecordDto })
  @ApiErrors(400, 404)
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() identity: AuthenticatedUser): Promise<ClientRecord> {
    return this.clients.get(id, identity);
  }

  @Patch(':id')
  @AllowJobRoles('HQ_ADMIN', 'ACCOUNT_MANAGER')
  @ApiOperation({ summary: 'Update client details or archive/reactivate it (audit: client.updated)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiBody({ type: ClientUpdateDto })
  @ApiOkResponse({ type: ClientDto })
  @ApiErrors(400, 404)
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<ClientSummary> {
    return this.clients.update(id, clientFields(asObject(body), true), identity);
  }

  @Post(':id/contacts')
  @ApiOperation({ summary: 'Add a contact to a client (audit: contact.created)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiBody({ type: ContactInputDto })
  @ApiCreatedResponse({ type: ContactDto })
  @ApiErrors(400, 404)
  addContact(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<Contact> {
    return this.clients.addContact(id, contactFields(asObject(body), false) as ContactInput, identity);
  }

  @Patch(':id/contacts/:contactId')
  @ApiOperation({ summary: 'Update a contact (audit: contact.updated)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiParam({ name: 'contactId', format: 'uuid' })
  @ApiBody({ type: ContactInputDto })
  @ApiOkResponse({ type: ContactDto })
  @ApiErrors(400, 404)
  updateContact(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('contactId', ParseUUIDPipe) contactId: string,
    @Body() body: unknown,
    @CurrentUser() identity: AuthenticatedUser,
  ): Promise<Contact> {
    return this.clients.updateContact(id, contactId, contactFields(asObject(body), true), identity);
  }
}
