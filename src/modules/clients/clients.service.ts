import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Gender, LetterLanguage, SalutationMode } from './salutation.js';
import { InjectRepository } from '@nestjs/typeorm';
import { type EntityManager, QueryFailedError, type Repository } from 'typeorm';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { AuditService } from '../core/audit/audit.service.js';
import { TenantContext } from '../core/tenancy/tenant-context.service.js';
import { TenantRepository } from '../core/tenancy/tenant-repository.js';
import { TenantTransaction } from '../core/tenancy/tenant-transaction.service.js';
import { Agreement } from '../sales-rooms/entities/agreement.entity.js';
import { DigitalSalesRoom } from '../sales-rooms/entities/digital-sales-room.entity.js';
import { UserService } from '../user/user.service.js';
import { jobRoleOf, portfolioOf } from '../auth/job-roles.js';
import { CLIENT_CATEGORIES, Client, type ClientLifecycle, type ClientStatus, type CompanySize, type CreditStatus, type EntityCategory, OPERATIONAL_CATEGORIES, type OrganizationType } from './entities/client.entity.js';
import { Contact } from './entities/contact.entity.js';
import { type ImportRow, parseImportFile } from './client-import.js';

export interface ClientInput {
  name: string;
  legalName: string | null;
  vatNumber: string | null;
  city: string | null;
  country: string | null;
  kvkNumber: string | null;
  sector: string | null;
  street?: string | null;
  houseNumber?: string | null;
  suiteNumber?: string | null;
  postalCode?: string | null;
  defaultPartnerId?: string | null;
  paymentTerms: string;
  creditLimit: string;
  creditStatus: CreditStatus;
  erpId: string | null;
  accountManagerId: string | null;
  /** Additional (shared) account managers; together with accountManagerId they own the client. */
  sharedAccountManagerIds?: string[];
  entityCategory: EntityCategory;
  customCategory?: string | null;
  organizationType: OrganizationType | null;
  companySize: CompanySize | null;
  isKeyAccount?: boolean;
  /** Prospect until a deal is won; only HQ and platform admins change it by hand. */
  lifecycle?: ClientLifecycle;
  phone: string | null;
  email: string | null;
}

/** HQ and platform admins (and accounts without a job role) see every relation; other roles clients and operational ones. */
export function seesAllRelations(identity: AuthenticatedUser): boolean {
  const role = jobRoleOf(identity.roles);
  return role === null || role === 'PLATFORM_ADMIN' || role === 'HQ_ADMIN';
}

export function relationVisible(identity: AuthenticatedUser, category: EntityCategory): boolean {
  if (jobRoleOf(identity.roles) === 'FIELD_REPRESENTATIVE') return CLIENT_CATEGORIES.includes(category) || category === 'partner';
  return seesAllRelations(identity) || category === 'private' || CLIENT_CATEGORIES.includes(category) || OPERATIONAL_CATEGORIES.includes(category);
}

export type ClientUpdate = Partial<ClientInput> & { status?: ClientStatus };

export interface ContactInput {
  firstName: string;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  roleTitle: string | null;
  isPrimary: boolean;
  academicTitlePrefix?: string | null;
  initials?: string | null;
  surnamePrefix?: string | null;
  academicTitleSuffix?: string | null;
  gender?: Gender;
  salutationMode?: SalutationMode;
  letterLanguage?: LetterLanguage;
}

export interface ClientSummary extends Client {
  activeAgreements: number;
  activeRooms: number;
  contractValue: string;
  accountManagerName: string | null;
  sharedAccountManagers: { id: string; name: string }[];
}

export type ImportAction = 'create' | 'add_contact' | 'skip' | 'error';
export interface ImportRowResult {
  row: number;
  action: ImportAction;
  name: string | null;
  kvkNumber: string | null;
  erpId: string | null;
  contactEmail: string | null;
  messages: string[];
}
export interface ClientImportResult {
  dryRun: boolean;
  fileName: string;
  summary: { total: number; valid: number; skipped: number; errors: number; clientsCreated: number; contactsAdded: number };
  ignoredColumns: string[];
  rows: ImportRowResult[];
}

const IMPORT_LIMITS: Partial<Record<keyof ImportRow, number>> = {
  name: 200, legalName: 255, kvkNumber: 20, erpId: 50, vatNumber: 50, sector: 100, address: 255, city: 100, country: 100, paymentTerms: 100,
  contactFirstName: 100, contactLastName: 100, contactEmail: 255, contactPhone: 50, contactRole: 150,
};

export interface PlanRef {
  id: string;
  modelName: string;
  fiscalYear: number;
  status: string;
}

export interface ClientRecord {
  client: ClientSummary;
  contacts: Contact[];
  agreements: Agreement[];
  rooms: DigitalSalesRoom[];
  plans: PlanRef[];
  stores: StoreRef[];
}

export interface StoreRef {
  id: string;
  storeCode: string;
  name: string;
  city: string | null;
  status: string;
}

const SUMMARY_SQL = `
  SELECT c.id,
         (SELECT count(*)::int FROM agreements a
           WHERE a.tenant_id = c.tenant_id AND a.client_id = c.id AND a.status = 'active') AS "activeAgreements",
         (SELECT count(*)::int FROM digital_sales_rooms d
           WHERE d.tenant_id = c.tenant_id AND d.client_id = c.id AND d.status = 'active') AS "activeRooms",
         (SELECT COALESCE(sum(li.projected_amount), 0)::text
            FROM financial_models m JOIN financial_line_items li ON li.model_id = m.id AND li.tenant_id = m.tenant_id
           WHERE m.tenant_id = c.tenant_id AND m.metadata->>'clientId' = c.id::text
             AND m.status = 'approved' AND li.category = 'revenue') AS "contractValue",
         (SELECT COALESCE(NULLIF(btrim(concat_ws(' ', u.first_name, u.last_name)), ''), u.email)
            FROM users u WHERE u.id = c.account_manager_id) AS "accountManagerName",
         COALESCE((SELECT json_agg(json_build_object('id', u.id, 'name', COALESCE(NULLIF(btrim(concat_ws(' ', u.first_name, u.last_name)), ''), u.email)) ORDER BY u.first_name, u.last_name)
            FROM client_account_managers m JOIN users u ON u.id = m.user_id
           WHERE m.tenant_id = c.tenant_id AND m.client_id = c.id), '[]'::json) AS "sharedAccountManagers"
    FROM clients c`;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Injectable()
export class ClientsService {
  private readonly clients: TenantRepository<Client>;
  private readonly contacts: TenantRepository<Contact>;
  private readonly agreements: TenantRepository<Agreement>;
  private readonly rooms: TenantRepository<DigitalSalesRoom>;

  constructor(
    @InjectRepository(Client) clients: Repository<Client>,
    @InjectRepository(Contact) contacts: Repository<Contact>,
    @InjectRepository(Agreement) agreements: Repository<Agreement>,
    @InjectRepository(DigitalSalesRoom) rooms: Repository<DigitalSalesRoom>,
    private readonly context: TenantContext,
    private readonly tx: TenantTransaction,
    private readonly userService: UserService,
    private readonly audit: AuditService,
  ) {
    this.clients = new TenantRepository(clients, context);
    this.contacts = new TenantRepository(contacts, context);
    this.agreements = new TenantRepository(agreements, context);
    this.rooms = new TenantRepository(rooms, context);
  }

  private async withStats(manager: EntityManager, clients: Client[]): Promise<ClientSummary[]> {
    if (clients.length === 0) return [];
    const rows: { id: string; activeAgreements: number; activeRooms: number; contractValue: string; accountManagerName: string | null; sharedAccountManagers: { id: string; name: string }[] }[] = await manager.query(
      `${SUMMARY_SQL} WHERE c.tenant_id = $1 AND c.id = ANY($2::uuid[])`,
      [this.context.tenantId, clients.map((c) => c.id)],
    );
    const stats = new Map(rows.map((r) => [r.id, r]));
    return clients.map((c) => ({
      ...c,
      activeAgreements: stats.get(c.id)?.activeAgreements ?? 0,
      activeRooms: stats.get(c.id)?.activeRooms ?? 0,
      contractValue: stats.get(c.id)?.contractValue ?? '0',
      accountManagerName: stats.get(c.id)?.accountManagerName ?? null,
      sharedAccountManagers: stats.get(c.id)?.sharedAccountManagers ?? [],
    }));
  }

  list(identity: AuthenticatedUser): Promise<ClientSummary[]> {
    return this.tx.run(async (manager) => {
      const clients = (await this.clients.withManager(manager).find({ order: { name: 'ASC' } })).filter((c) => relationVisible(identity, c.entityCategory));
      return this.withStats(manager, clients);
    });
  }

  get(id: string, identity: AuthenticatedUser): Promise<ClientRecord> {
    return this.tx.run(async (manager) => {
      const client = await this.clients.withManager(manager).findOneBy({ id });
      if (!client || !relationVisible(identity, client.entityCategory)) throw new NotFoundException('Client not found');
      const [summary] = await this.withStats(manager, [client]);
      const contacts = await this.contacts.withManager(manager).find({
        where: { clientId: id },
        order: { isPrimary: 'DESC', firstName: 'ASC', lastName: 'ASC' },
      });
      const agreements = await this.agreements.withManager(manager).find({ where: { clientId: id }, order: { createdAt: 'DESC' } });
      const rooms = await this.rooms.withManager(manager).find({ where: { clientId: id }, order: { createdAt: 'DESC' } });
      const plans: PlanRef[] = await manager.query(
        `SELECT id, model_name AS "modelName", fiscal_year AS "fiscalYear", status
           FROM financial_models WHERE tenant_id = $1 AND metadata->>'clientId' = $2 ORDER BY fiscal_year DESC, model_name`,
        [this.context.tenantId, id],
      );
      const stores: StoreRef[] = await manager.query(
        `SELECT id, store_code AS "storeCode", name, city, status FROM stores WHERE tenant_id = $1 AND client_id = $2 ORDER BY name`,
        [this.context.tenantId, id],
      );
      return { client: summary, contacts, agreements, rooms, plans, stores };
    });
  }

  async create(input: ClientInput, identity: AuthenticatedUser): Promise<ClientSummary> {
    const actor = await this.userService.resolveActor(identity);
    const { sharedAccountManagerIds, ...fields } = input;
    // An account manager's new client is theirs unless they name someone else.
    if (fields.accountManagerId === undefined && portfolioOf(identity.roles) && portfolioOf(identity.roles) !== 'rep' && CLIENT_CATEGORIES.includes(fields.entityCategory)) {
      fields.accountManagerId = actor.id;
    }
    await this.assertAccountManager(fields.accountManagerId);
    await this.assertSharedManagers(sharedAccountManagerIds);
    if (!relationVisible(identity, fields.entityCategory)) throw new ForbiddenException('Only HQ and platform admins manage this kind of relation');
    if (!CLIENT_CATEGORIES.includes(fields.entityCategory)) fields.lifecycle = 'client';
    const lifecycle = fields.lifecycle ?? 'client';
    const client = await this.tx.run(async (manager) => {
      const repository = this.clients.withManager(manager);
      const saved = await this.saveUnique(() => repository.save(repository.create({ ...fields, lifecycle, becameClientAt: lifecycle === 'client' ? new Date() : null, createdBy: actor.id })));
      if (sharedAccountManagerIds) await this.replaceShared(manager, saved.id, sharedAccountManagerIds);
      const [summary] = await this.withStats(manager, [(await repository.findOneBy({ id: saved.id })) ?? saved]);
      return summary;
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'client.created', { clientId: client.id, name: client.name });
    return client;
  }

  async update(id: string, changes: ClientUpdate, identity: AuthenticatedUser): Promise<ClientSummary> {
    const actor = await this.userService.resolveActor(identity);
    const { sharedAccountManagerIds, ...fields } = changes;
    await this.assertAccountManager(fields.accountManagerId);
    await this.assertSharedManagers(sharedAccountManagerIds);
    const client = await this.tx.run(async (manager) => {
      const repository = this.clients.withManager(manager);
      const current = await repository.findOneBy({ id });
      if (!current || !relationVisible(identity, current.entityCategory)) throw new NotFoundException('Client not found');
      if (fields.entityCategory && !relationVisible(identity, fields.entityCategory)) throw new ForbiddenException('Only HQ and platform admins manage this kind of relation');
      if (fields.lifecycle !== undefined && fields.lifecycle !== current.lifecycle) {
        if (!seesAllRelations(identity)) throw new ForbiddenException('A prospect becomes a client when a deal is won; only HQ admins change this by hand');
        if (fields.lifecycle === 'prospect') await this.assertNoClientRecords(manager, id);
        current.becameClientAt = fields.lifecycle === 'client' ? new Date() : null;
      }
      if (sharedAccountManagerIds) await this.replaceShared(manager, id, sharedAccountManagerIds);
      Object.assign(current, fields);
      await this.saveUnique(() => repository.save(current));
      const reloaded = await repository.findOneBy({ id });
      const [summary] = await this.withStats(manager, [reloaded ?? current]);
      return summary;
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'client.updated', { clientId: id, changes: Object.keys(changes) });
    return client;
  }

  /** A client with invoices, plans, stores or agreements cannot go back to prospect. */
  private async assertNoClientRecords(manager: EntityManager, id: string): Promise<void> {
    const [r] = await manager.query(
      `SELECT EXISTS (SELECT 1 FROM invoices WHERE tenant_id = $1 AND client_id = $2)
           OR EXISTS (SELECT 1 FROM financial_models WHERE tenant_id = $1 AND client_id = $2)
           OR EXISTS (SELECT 1 FROM stores WHERE tenant_id = $1 AND client_id = $2)
           OR EXISTS (SELECT 1 FROM agreements WHERE tenant_id = $1 AND client_id = $2 AND status = 'active') AS used`,
      [this.context.tenantId, id],
    );
    if (r?.used) throw new BadRequestException('This client already has invoices, financial plans, stores or an active agreement, so it cannot become a prospect again');
  }

  async addContact(clientId: string, input: ContactInput, identity: AuthenticatedUser): Promise<Contact> {
    const actor = await this.userService.resolveActor(identity);
    const contact = await this.tx.run(async (manager) => {
      if (!(await this.clients.withManager(manager).findOneBy({ id: clientId }))) throw new NotFoundException('Client not found');
      const repository = this.contacts.withManager(manager);
      if (input.isPrimary) await this.clearPrimary(manager, clientId);
      return repository.save(repository.create({ ...input, clientId }));
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'contact.created', { clientId, contactId: contact.id });
    return contact;
  }

  async updateContact(clientId: string, contactId: string, changes: Partial<ContactInput>, identity: AuthenticatedUser): Promise<Contact> {
    const actor = await this.userService.resolveActor(identity);
    const contact = await this.tx.run(async (manager) => {
      const repository = this.contacts.withManager(manager);
      const current = await repository.findOneBy({ id: contactId, clientId });
      if (!current) throw new NotFoundException('Contact not found');
      if (changes.isPrimary && !current.isPrimary) await this.clearPrimary(manager, clientId);
      Object.assign(current, changes);
      await repository.save(current);
      return (await repository.findOneBy({ id: contactId })) ?? current;
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'contact.updated', { clientId, contactId, changes: Object.keys(changes) });
    return contact;
  }

  async importFile(data: Buffer, fileName: string, dryRun: boolean, identity: AuthenticatedUser): Promise<ClientImportResult> {
    const actor = await this.userService.resolveActor(identity);
    const { rows, ignoredColumns } = parseImportFile(data);
    const t = this.context.tenantId;
    const result = await this.tx.run(async (m) => {
      const existing: { id: string; kvk_number: string | null; erp_id: string | null }[] = await m.query('SELECT id, kvk_number, erp_id FROM clients WHERE tenant_id = $1', [t]);
      const byKvk = new Map<string, string>(existing.filter((c) => c.kvk_number).map((c) => [c.kvk_number!.replace(/\s/g, ''), c.id]));
      const byErp = new Map<string, string>(existing.filter((c) => c.erp_id).map((c) => [c.erp_id!.toLowerCase(), c.id]));
      const emails = new Set<string>(((await m.query('SELECT lower(email) AS email FROM contacts WHERE tenant_id = $1 AND email IS NOT NULL', [t])) as { email: string }[]).map((r) => r.email));
      const managers = new Map<string, string>(
        ((await m.query(`SELECT id, lower(email) AS email FROM users WHERE tenant_id = $1 AND is_active AND email IS NOT NULL`, [t])) as { id: string; email: string }[]).map((u) => [u.email, u.id]),
      );
      const fileClients = new Map<string, number>();
      const out: ImportRowResult[] = [];
      const plans: { row: ImportRow; action: ImportAction; clientRef: string | number | null; managerId: string | null }[] = [];
      rows.forEach((row, i) => {
        const messages: string[] = [];
        for (const [field, max] of Object.entries(IMPORT_LIMITS) as [keyof ImportRow, number][]) {
          if ((row[field]?.length ?? 0) > max) messages.push(`${field} is longer than ${max} characters`);
        }
        if (!row.name) messages.push('name is required');
        const kvk = row.kvkNumber?.replace(/\s/g, '');
        if (kvk && !/^\d{8}$/.test(kvk)) messages.push('KvK number must be 8 digits');
        const email = row.contactEmail?.toLowerCase();
        if (email && !EMAIL_PATTERN.test(email)) messages.push('contact e-mail is not a valid address');
        if ((row.contactLastName || email || row.contactPhone || row.contactRole) && !row.contactFirstName) messages.push('contact first name is required when contact details are given');
        let managerId: string | null = null;
        if (row.accountManagerEmail) {
          managerId = managers.get(row.accountManagerEmail.toLowerCase()) ?? null;
          if (!managerId) messages.push(`account manager ${row.accountManagerEmail} is not an active colleague`);
        }
        let action: ImportAction = 'create';
        let clientRef: string | number | null = null;
        if (messages.length) action = 'error';
        else {
          const erp = row.erpId?.toLowerCase();
          clientRef = (kvk && byKvk.get(kvk)) || (erp && byErp.get(erp)) || null;
          const inFile = (kvk && fileClients.get(`kvk:${kvk}`)) ?? (erp && fileClients.get(`erp:${erp}`)) ?? null;
          const matched = clientRef ?? (typeof inFile === 'number' ? inFile : null);
          if (matched !== null) {
            clientRef = matched;
            const how = kvk && (byKvk.has(kvk) || fileClients.has(`kvk:${kvk}`)) ? `KvK ${kvk}` : `ERP ID ${row.erpId}`;
            if (!row.contactFirstName) {
              action = 'skip';
              messages.push(`Client already exists (${how})`);
            } else if (email && emails.has(email)) {
              action = 'skip';
              messages.push(`Client already exists (${how}) and contact e-mail ${email} is already known`);
            } else {
              action = 'add_contact';
              messages.push(`Client already exists (${how}); the contact is added to it`);
            }
          } else if (email && emails.has(email)) {
            action = 'skip';
            messages.push(`Contact e-mail ${email} is already known`);
          } else {
            if (kvk) fileClients.set(`kvk:${kvk}`, i);
            if (erp) fileClients.set(`erp:${erp}`, i);
          }
          if (action !== 'skip' && email) emails.add(email);
        }
        plans.push({ row, action, clientRef, managerId });
        out.push({ row: i + 2, action, name: row.name ?? null, kvkNumber: kvk ?? null, erpId: row.erpId ?? null, contactEmail: email ?? null, messages });
      });
      let clientsCreated = 0;
      let contactsAdded = 0;
      const created = new Map<number, string>();
      for (const [i, p] of plans.entries()) {
        if (p.action === 'create') clientsCreated++;
        if ((p.action === 'create' || p.action === 'add_contact') && p.row.contactFirstName) contactsAdded++;
        if (dryRun || (p.action !== 'create' && p.action !== 'add_contact')) continue;
        const r = p.row;
        let clientId: string;
        if (p.action === 'create') {
          const [c] = await m.query(
            `INSERT INTO clients (tenant_id, name, legal_name, kvk_number, erp_id, vat_number, sector, street, city, country, payment_terms, account_manager_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,COALESCE($11,'Net 30 days'),$12) RETURNING id`,
            [t, r.name, r.legalName ?? null, r.kvkNumber?.replace(/\s/g, '') ?? null, r.erpId ?? null, r.vatNumber ?? null, r.sector ?? null, r.address ?? null, r.city ?? null, r.country ?? null, r.paymentTerms ?? null, p.managerId],
          );
          clientId = c.id;
          created.set(i, clientId);
        } else {
          clientId = typeof p.clientRef === 'number' ? created.get(p.clientRef)! : (p.clientRef as string);
        }
        if (r.contactFirstName) {
          await m.query(
            `INSERT INTO contacts (tenant_id, client_id, first_name, last_name, email, phone, role_title, is_primary)
             VALUES ($1,$2,$3,$4,$5,$6,$7, NOT EXISTS (SELECT 1 FROM contacts WHERE tenant_id = $1 AND client_id = $2 AND is_primary))`,
            [t, clientId, r.contactFirstName, r.contactLastName ?? null, r.contactEmail?.toLowerCase() ?? null, r.contactPhone ?? null, r.contactRole ?? null],
          );
        }
      }
      const count = (a: ImportAction) => out.filter((o) => o.action === a).length;
      return {
        dryRun,
        fileName,
        summary: { total: out.length, valid: count('create') + count('add_contact'), skipped: count('skip'), errors: count('error'), clientsCreated, contactsAdded },
        ignoredColumns,
        rows: out,
      };
    });
    if (!dryRun) this.audit.logAction(t, actor.id, 'clients.bulk_imported', { fileName, ...result.summary });
    return result;
  }

  /** HQ: give many clients one account manager (or none), optionally sharing them with more account managers. */
  async assign(clientIds: string[], accountManagerId: string | null, sharedAccountManagerIds: string[] | undefined, identity: AuthenticatedUser): Promise<{ updated: number }> {
    const actor = await this.userService.resolveActor(identity);
    await this.assertAccountManager(accountManagerId);
    await this.assertSharedManagers(sharedAccountManagerIds);
    const updated = await this.tx.run(async (manager) => {
      const result: [{ id: string }[], number] = await manager.query(
        `UPDATE clients SET account_manager_id = $2, updated_at = now()
          WHERE tenant_id = $1 AND id = ANY($3::uuid[]) AND entity_category IN ('client', 'vendor_client') RETURNING id`,
        [this.context.tenantId, accountManagerId, clientIds],
      );
      const [rows] = result;
      if (sharedAccountManagerIds) for (const r of rows) await this.replaceShared(manager, r.id, sharedAccountManagerIds);
      return rows.length;
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'clients.assigned', { clientIds, accountManagerId, sharedAccountManagerIds: sharedAccountManagerIds ?? null, updated });
    return { updated };
  }

  private async replaceShared(manager: EntityManager, clientId: string, userIds: string[]): Promise<void> {
    await manager.query('DELETE FROM client_account_managers WHERE tenant_id = $1 AND client_id = $2', [this.context.tenantId, clientId]);
    if (userIds.length > 0) {
      await manager.query(
        `INSERT INTO client_account_managers (tenant_id, client_id, user_id) SELECT $1, $2, unnest($3::uuid[]) ON CONFLICT DO NOTHING`,
        [this.context.tenantId, clientId, [...new Set(userIds)]],
      );
    }
  }

  private async assertSharedManagers(userIds: string[] | undefined): Promise<void> {
    for (const userId of userIds ?? []) await this.assertAccountManager(userId);
  }

  private async assertAccountManager(userId: string | null | undefined): Promise<void> {
    if (userId && !(await this.userService.findInternal(userId))) {
      throw new BadRequestException('accountManagerId must be an active colleague in this organisation');
    }
  }

  private async saveUnique<T>(save: () => Promise<T>): Promise<T> {
    try {
      return await save();
    } catch (error) {
      if (error instanceof QueryFailedError && (error.driverError as { code?: string }).code === '23505') {
        throw new ConflictException('Another client already uses this ERP ID');
      }
      throw error;
    }
  }

  private async clearPrimary(manager: EntityManager, clientId: string): Promise<void> {
    await manager.query('UPDATE contacts SET is_primary = FALSE WHERE tenant_id = $1 AND client_id = $2 AND is_primary', [
      this.context.tenantId,
      clientId,
    ]);
  }
}
