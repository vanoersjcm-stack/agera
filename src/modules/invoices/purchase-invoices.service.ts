import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { AuditService } from '../core/audit/audit.service.js';
import { TenantContext } from '../core/tenancy/tenant-context.service.js';
import { TenantTransaction } from '../core/tenancy/tenant-transaction.service.js';
import { UserService } from '../user/user.service.js';

export const PURCHASE_CATEGORIES = ['cogs', 'opex'] as const;
export const COST_TYPES = ['goods', 'subcontracting', 'car_rental', 'apparel', 'pos_material', 'staff', 'housing', 'vehicles', 'it', 'marketing', 'travel', 'other'] as const;
export type PurchaseCategory = (typeof PURCHASE_CATEGORIES)[number];
export type CostType = (typeof COST_TYPES)[number];

export interface PurchaseInvoiceInput {
  supplierId: string | null;
  supplierName: string;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string | null;
  category: PurchaseCategory;
  costType: CostType;
  description: string | null;
  clientId: string | null;
  amountExclVat: string;
  vatRate: string;
}

export interface PurchaseInvoiceView {
  id: string; supplierId: string | null; supplierName: string; invoiceNumber: string; invoiceDate: string; dueDate: string | null;
  category: PurchaseCategory; costType: CostType; description: string | null; clientId: string | null; clientName: string | null;
  purchaseOrderId: string | null; poNumber: string | null; amountExclVat: string; vatAmount: string; vatRate: string | null; totalAmount: string;
  status: 'open' | 'paid'; paidOn: string | null; overdue: boolean; createdAt: Date;
}

const SQL = `
  SELECT p.id, p.supplier_id AS "supplierId", p.supplier_name AS "supplierName", p.invoice_number AS "invoiceNumber",
         to_char(p.invoice_date, 'YYYY-MM-DD') AS "invoiceDate", to_char(p.due_date, 'YYYY-MM-DD') AS "dueDate", p.category, p.cost_type AS "costType",
         p.description, p.client_id AS "clientId", c.name AS "clientName", p.purchase_order_id AS "purchaseOrderId", o.po_number AS "poNumber",
         p.amount_excl_vat::text AS "amountExclVat", p.vat_amount::text AS "vatAmount", p.vat_rate::text AS "vatRate", (p.amount_excl_vat + p.vat_amount)::text AS "totalAmount",
         p.status, to_char(p.paid_on, 'YYYY-MM-DD') AS "paidOn", (p.status = 'open' AND p.due_date < current_date) AS overdue, p.created_at AS "createdAt"
    FROM purchase_invoices p
    LEFT JOIN clients c ON c.tenant_id = p.tenant_id AND c.id = p.client_id
    LEFT JOIN purchase_orders o ON o.tenant_id = p.tenant_id AND o.id = p.purchase_order_id
   WHERE p.tenant_id = $1`;

/** Purchase invoices: the cost ledger behind cost of goods and operating costs in Profit & loss. */
@Injectable()
export class PurchaseInvoicesService {
  constructor(
    private readonly context: TenantContext,
    private readonly tx: TenantTransaction,
    private readonly userService: UserService,
    private readonly audit: AuditService,
  ) {}

  list(filter: { from?: string; to?: string; category?: PurchaseCategory; clientId?: string; status?: 'open' | 'paid' }): Promise<PurchaseInvoiceView[]> {
    const params: unknown[] = [this.context.tenantId];
    let where = '';
    const add = (clause: string, value: unknown) => { params.push(value); where += ` AND ${clause.replace('?', `$${params.length}`)}`; };
    if (filter.from) add('p.invoice_date >= ?', filter.from);
    if (filter.to) add('p.invoice_date <= ?', filter.to);
    if (filter.category) add('p.category = ?', filter.category);
    if (filter.clientId) add('p.client_id = ?', filter.clientId);
    if (filter.status) add('p.status = ?', filter.status);
    return this.tx.run((m) => m.query(`${SQL}${where} ORDER BY p.invoice_date DESC, p.invoice_number DESC LIMIT 2000`, params));
  }

  async create(input: PurchaseInvoiceInput, identity: AuthenticatedUser): Promise<PurchaseInvoiceView> {
    const actor = await this.userService.resolveActor(identity);
    if (input.dueDate && input.dueDate < input.invoiceDate) throw new BadRequestException('dueDate cannot be before invoiceDate');
    const view = await this.tx.run(async (m) => {
      const t = this.context.tenantId;
      for (const [name, id] of [['supplierId', input.supplierId], ['clientId', input.clientId]] as const) {
        if (id && (await m.query('SELECT 1 FROM clients WHERE tenant_id = $1 AND id = $2', [t, id])).length === 0) throw new BadRequestException(`${name} is not a relation of this organisation`);
      }
      const vat = (Math.round(Number(input.amountExclVat) * Number(input.vatRate)) / 100).toFixed(2);
      const [row] = await m.query(
        `INSERT INTO purchase_invoices (tenant_id, supplier_id, supplier_name, invoice_number, invoice_date, due_date, category, cost_type, description, client_id, amount_excl_vat, vat_amount, vat_rate, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
        [t, input.supplierId, input.supplierName, input.invoiceNumber, input.invoiceDate, input.dueDate, input.category, input.costType, input.description, input.clientId, input.amountExclVat, vat, input.vatRate, actor.id],
      );
      return this.load(m, row.id);
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'purchase_invoice.created', { purchaseInvoiceId: view.id, supplier: view.supplierName, total: view.totalAmount });
    return view;
  }

  async markPaid(id: string, paidOn: string, identity: AuthenticatedUser): Promise<PurchaseInvoiceView> {
    const actor = await this.userService.resolveActor(identity);
    const view = await this.tx.run(async (m) => {
      const current = await this.load(m, id);
      if (current.status === 'paid') throw new ConflictException('This purchase invoice is already paid');
      if (paidOn < current.invoiceDate) throw new BadRequestException('paidOn cannot be before the invoice date');
      await m.query(`UPDATE purchase_invoices SET status = 'paid', paid_on = $3 WHERE tenant_id = $1 AND id = $2`, [this.context.tenantId, id, paidOn]);
      return this.load(m, id);
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'purchase_invoice.paid', { purchaseInvoiceId: id, paidOn });
    return view;
  }

  private async load(m: { query: (sql: string, params: unknown[]) => Promise<PurchaseInvoiceView[]> }, id: string): Promise<PurchaseInvoiceView> {
    const [row] = await m.query(`${SQL} AND p.id = $2`, [this.context.tenantId, id]);
    if (!row) throw new NotFoundException('Purchase invoice not found');
    return row;
  }
}
