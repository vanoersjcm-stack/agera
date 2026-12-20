import { CLIENT_CATEGORIES } from '../clients/entities/client.entity.js';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { type EntityManager, QueryFailedError, type Repository } from 'typeorm';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { AuditService } from '../core/audit/audit.service.js';
import { TenantContext } from '../core/tenancy/tenant-context.service.js';
import { TenantRepository } from '../core/tenancy/tenant-repository.js';
import { TenantTransaction } from '../core/tenancy/tenant-transaction.service.js';
import { UserService } from '../user/user.service.js';
import { Invoice, INVOICE_TRANSITIONS, type InvoiceKind, type InvoiceStatus } from './invoice.entity.js';
import { assertStatusWritable } from '../core/idms/idms.js';

export interface InvoiceInput {
  clientId: string;
  /** Empty: the next INV-YYYY-XXXX number of the organisation. */
  invoiceNumber?: string;
  description: string | null;
  issueDate: string;
  dueDate: string | null;
  amountExclVat: string;
  vatAmount: string;
  status?: 'draft' | 'issued';
}
export type InvoiceUpdate = Partial<Omit<InvoiceInput, 'clientId' | 'status'>>;

export const LINE_SOURCES = ['agreement', 'store_visit', 'manual'] as const;
export type LineSource = (typeof LINE_SOURCES)[number];

export interface InvoiceLineInput {
  sourceType: LineSource;
  sourceId: string | null;
  description: string | null;
  quantity: string;
  unitPrice: string;
  vatRate?: string;
  productId?: string | null;
}

export interface GenerateInvoiceInput {
  clientId: string;
  thirdPartyOneOff?: boolean;
  description: string | null;
  issueDate: string;
  dueDate: string | null;
  vatRate: string;
  lines: InvoiceLineInput[];
}

export interface InvoiceLineView {
  id: string;
  position: number;
  sourceType: LineSource;
  sourceId: string | null;
  description: string;
  quantity: string;
  unitPrice: string;
  lineTotal: string;
  vatRate: string | null;
  productId: string | null;
}

export interface BillableSources {
  agreements: { id: string; title: string; annualValue: string; suggestedAmount: string }[];
  visits: { id: string; storeName: string; visitDate: string }[];
}

const cents = (value: string | number): number => Math.round(Number(value) * 100);
const euros = (value: number): string => (value / 100).toFixed(2);

export interface InvoiceView {
  id: string;
  clientId: string;
  clientName: string;
  invoiceNumber: string;
  idmsStatus: string;
  description: string | null;
  issueDate: string;
  dueDate: string | null;
  amountExclVat: string;
  vatAmount: string;
  vatRate: string | null;
  totalAmount: string;
  status: InvoiceStatus;
  kind: InvoiceKind;
  creditedInvoiceId: string | null;
  creditedInvoiceNumber: string | null;
  creditReason: string | null;
  /** Sum of payments (refunds negative). */
  paidAmount: string;
  /** Sum of issued credit notes against this invoice. */
  creditedAmount: string;
  /** Total − payments − issued credit notes; negative = owed to the client. Always 0 for credit notes and drafts. */
  openAmount: string;
  overdue: boolean;
  paidAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Open balance (incl. VAT) of invoice alias `i`: total − payments − issued credit notes; 0 for drafts and credit notes. */
export const INVOICE_OPEN_SQL = `CASE WHEN i.kind = 'invoice' AND i.status IN ('issued', 'paid', 'credited') THEN i.amount_excl_vat + i.vat_amount
    - (SELECT COALESCE(sum(amount), 0) FROM invoice_payments WHERE tenant_id = i.tenant_id AND invoice_id = i.id)
    - (SELECT COALESCE(sum(amount_excl_vat + vat_amount), 0) FROM invoices WHERE tenant_id = i.tenant_id AND credited_invoice_id = i.id AND kind = 'credit_note' AND status = 'issued')
  ELSE 0 END`;

const INVOICE_SQL = `
  SELECT i.id, i.client_id AS "clientId", c.name AS "clientName", i.invoice_number AS "invoiceNumber", i.description,
         to_char(i.issue_date, 'YYYY-MM-DD') AS "issueDate", to_char(i.due_date, 'YYYY-MM-DD') AS "dueDate",
         i.amount_excl_vat::text AS "amountExclVat", i.vat_amount::text AS "vatAmount", i.vat_rate::text AS "vatRate", (i.amount_excl_vat + i.vat_amount)::text AS "totalAmount",
         i.status, i.idms_status AS "idmsStatus", i.kind, i.credited_invoice_id AS "creditedInvoiceId", o.invoice_number AS "creditedInvoiceNumber",
         i.credit_reason AS "creditReason", b.paid::text AS "paidAmount", b.credited::text AS "creditedAmount", b.open::text AS "openAmount",
         (i.status = 'issued' AND b.open > 0 AND i.due_date < current_date) AS overdue,
         i.paid_at AS "paidAt", i.created_at AS "createdAt", i.updated_at AS "updatedAt"
    FROM invoices i JOIN clients c ON c.tenant_id = i.tenant_id AND c.id = i.client_id
    LEFT JOIN invoices o ON o.tenant_id = i.tenant_id AND o.id = i.credited_invoice_id
    CROSS JOIN LATERAL (SELECT p.paid, k.credited,
                               CASE WHEN i.kind = 'invoice' AND i.status IN ('issued', 'paid', 'credited') THEN i.amount_excl_vat + i.vat_amount - p.paid - k.credited ELSE 0 END AS open
                          FROM (SELECT COALESCE(sum(amount), 0)::numeric(14,2) AS paid FROM invoice_payments WHERE tenant_id = i.tenant_id AND invoice_id = i.id) p,
                               (SELECT COALESCE(sum(amount_excl_vat + vat_amount), 0)::numeric(14,2) AS credited FROM invoices WHERE tenant_id = i.tenant_id AND credited_invoice_id = i.id
                                   AND kind = 'credit_note' AND status = 'issued') k) b
   WHERE i.tenant_id = $1`;

export const PAYMENT_METHODS = ['bank_transfer', 'direct_debit', 'card', 'cash', 'offset'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export interface PaymentInput { paidOn: string; amount: string; method: PaymentMethod; reference: string | null }
export interface PaymentView { id: string; paidOn: string; amount: string; method: PaymentMethod; reference: string | null; createdAt: Date }
export interface CreditNoteInput {
  reason: string;
  issueDate: string;
  /** Empty: credit the whole invoice. Otherwise the original lines (and quantities) to credit. */
  lines: { lineId: string; quantity: string | null }[];
  /** Free credit amount (excl. VAT) for invoices recorded without lines, or a price correction. */
  amountExclVat?: string | null;
}

@Injectable()
export class InvoicesService {
  private readonly invoices: TenantRepository<Invoice>;

  constructor(
    @InjectRepository(Invoice) invoices: Repository<Invoice>,
    private readonly context: TenantContext,
    private readonly tx: TenantTransaction,
    private readonly userService: UserService,
    private readonly audit: AuditService,
  ) {
    this.invoices = new TenantRepository(invoices, context);
  }

  list(filter: { clientId?: string; status?: InvoiceStatus }): Promise<InvoiceView[]> {
    return this.tx.run((manager) => {
      const params: unknown[] = [this.context.tenantId];
      let sql = INVOICE_SQL;
      if (filter.clientId) sql += ` AND i.client_id = $${params.push(filter.clientId)}`;
      if (filter.status) sql += ` AND i.status = $${params.push(filter.status)}`;
      return manager.query(`${sql} ORDER BY i.issue_date DESC, i.invoice_number DESC`, params);
    });
  }

  async listForClient(clientId: string): Promise<InvoiceView[]> {
    await this.tx.run(async (manager) => {
      const [client] = await manager.query('SELECT id FROM clients WHERE tenant_id = $1 AND id = $2', [this.context.tenantId, clientId]);
      if (!client) throw new NotFoundException('Client not found');
    });
    return this.list({ clientId });
  }

  get(id: string): Promise<InvoiceView> {
    return this.tx.run((manager) => this.load(manager, id));
  }

  async create(input: InvoiceInput, identity: AuthenticatedUser): Promise<InvoiceView> {
    const actor = await this.userService.resolveActor(identity);
    const view = await this.tx.run(async (manager) => {
      await this.assertInvoiceable(manager, input.clientId, false);
      const repository = this.invoices.withManager(manager);
      const invoiceNumber = input.invoiceNumber || (await this.nextNumber(manager, input.issueDate));
      const saved = await this.unique(() => repository.save(repository.create({ ...input, invoiceNumber, status: input.status ?? 'draft' })));
      return this.load(manager, saved.id);
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'invoice.created', { invoiceId: view.id, clientId: view.clientId, invoiceNumber: view.invoiceNumber });
    return view;
  }

  async update(id: string, changes: InvoiceUpdate, identity: AuthenticatedUser): Promise<InvoiceView> {
    const actor = await this.userService.resolveActor(identity);
    const view = await this.tx.run(async (manager) => {
      const repository = this.invoices.withManager(manager);
      const invoice = await repository.findOneBy({ id });
      if (!invoice) throw new NotFoundException('Invoice not found');
      assertStatusWritable(invoice.idmsStatus);
      if (invoice.status !== 'draft') throw new ConflictException('Only draft invoices can be edited');
      await this.assertNoPendingApproval(manager, id);
      Object.assign(invoice, changes);
      if (invoice.dueDate && invoice.dueDate < invoice.issueDate) throw new BadRequestException('dueDate must be on or after issueDate');
      await this.unique(() => repository.save(invoice));
      return this.load(manager, id);
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'invoice.updated', { invoiceId: id, changes: Object.keys(changes) });
    return view;
  }

  async changeStatus(id: string, status: InvoiceStatus, identity: AuthenticatedUser): Promise<InvoiceView> {
    const actor = await this.userService.resolveActor(identity);
    let previous: InvoiceStatus = status;
    const view = await this.tx.run(async (manager) => {
      const repository = this.invoices.withManager(manager);
      const invoice = await repository.findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!invoice) throw new NotFoundException('Invoice not found');
      assertStatusWritable(invoice.idmsStatus, true);
      previous = invoice.status;
      if (invoice.status === 'draft') await this.assertNoPendingApproval(manager, id);
      if (invoice.status === 'issued' && status === 'cancelled') {
        throw new ConflictException('A sent invoice cannot be cancelled; create a credit note for it instead');
      }
      if (!INVOICE_TRANSITIONS[invoice.status].includes(status)) {
        throw new ConflictException(`An invoice that is ${invoice.status} cannot become ${status}`);
      }
      if (status === 'paid') {
        if (invoice.kind !== 'invoice') throw new ConflictException('Credit notes are settled through their invoice');
        const open = await this.load(manager, id);
        if (Number(open.openAmount) > 0) await this.insertPayment(manager, id, { paidOn: new Date().toISOString().slice(0, 10), amount: open.openAmount, method: 'bank_transfer', reference: null }, null);
        await this.recompute(manager, id);
        return this.load(manager, id);
      }
      invoice.status = status;
      invoice.paidAt = null;
      await repository.save(invoice);
      return this.load(manager, id);
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'invoice.status_changed', { invoiceId: id, from: previous, to: status });
    return view;
  }

  /** Approved agreements (active) and completed store visits of the client's stores that are not invoiced yet. */
  billable(clientId: string): Promise<BillableSources> {
    return this.tx.run(async (m) => {
      const [client] = await m.query('SELECT id FROM clients WHERE tenant_id = $1 AND id = $2', [this.context.tenantId, clientId]);
      if (!client) throw new NotFoundException('Client not found');
      const agreements = await m.query(
        `SELECT id, title, annual_value::text AS "annualValue", round(annual_value / 12, 2)::text AS "suggestedAmount"
           FROM agreements WHERE tenant_id = $1 AND client_id = $2 AND status = 'active' ORDER BY title`,
        [this.context.tenantId, clientId],
      );
      const visits = await m.query(
        `SELECT v.id, s.name AS "storeName", to_char(v.visit_date, 'YYYY-MM-DD') AS "visitDate"
           FROM merchandising_visits v JOIN stores s ON s.tenant_id = v.tenant_id AND s.id = v.store_id
          WHERE v.tenant_id = $1 AND s.client_id = $2 AND v.status = 'COMPLETED'
            AND NOT EXISTS (SELECT 1 FROM invoice_lines l WHERE l.tenant_id = v.tenant_id AND l.source_type = 'store_visit' AND l.source_id = v.id)
          ORDER BY v.visit_date DESC LIMIT 300`,
        [this.context.tenantId, clientId],
      );
      return { agreements, visits };
    });
  }

  /** A draft invoice with an automatic number and lines from approved agreements, completed store visits or free text. */
  /** HUR-13: third parties are never invoiced like clients; only an explicit special one-off invoice (which goes through Approvals) is allowed. */
  private async assertInvoiceable(m: EntityManager, clientId: string, thirdPartyOneOff: boolean): Promise<void> {
    const [row]: { entity_category: string }[] = await m.query('SELECT entity_category FROM clients WHERE tenant_id = $1 AND id = $2', [this.context.tenantId, clientId]);
    if (!row) throw new BadRequestException('clientId must be a client of the active tenant');
    if (!(CLIENT_CATEGORIES as readonly string[]).includes(row.entity_category) && !thirdPartyOneOff) {
      throw new BadRequestException('Third parties are not invoiced like clients; create a special one-off invoice for a third party instead');
    }
  }

  async generate(input: GenerateInvoiceInput, identity: AuthenticatedUser): Promise<InvoiceView> {
    const actor = await this.userService.resolveActor(identity);
    const t = this.context.tenantId;
    const view = await this.tx.run(async (m) => {
      await this.assertInvoiceable(m, input.clientId, !!input.thirdPartyOneOff);
      const lines: (InvoiceLineInput & { description: string; total: number })[] = [];
      const seen = new Set<string>();
      for (const line of input.lines) {
        let description = line.description;
        if (line.sourceId) {
          if (seen.has(line.sourceId)) throw new BadRequestException('Each agreement or store visit can be on the invoice once');
          seen.add(line.sourceId);
        }
        if (line.sourceType === 'agreement') {
          const [a] = await m.query(`SELECT title FROM agreements WHERE tenant_id = $1 AND id = $2 AND client_id = $3 AND status = 'active'`, [t, line.sourceId, input.clientId]);
          if (!a) throw new BadRequestException('Agreement lines need an approved (active) agreement of this client');
          description ||= `Agreement: ${a.title}`;
        } else if (line.sourceType === 'store_visit') {
          const [v] = await m.query(
            `SELECT s.name, to_char(v.visit_date, 'YYYY-MM-DD') AS day FROM merchandising_visits v JOIN stores s ON s.tenant_id = v.tenant_id AND s.id = v.store_id
              WHERE v.tenant_id = $1 AND v.id = $2 AND s.client_id = $3 AND v.status = 'COMPLETED'`,
            [t, line.sourceId, input.clientId],
          );
          if (!v) throw new BadRequestException('Store visit lines need a completed visit to a store of this client');
          const [billed] = await m.query(`SELECT 1 FROM invoice_lines WHERE tenant_id = $1 AND source_type = 'store_visit' AND source_id = $2`, [t, line.sourceId]);
          if (billed) throw new ConflictException('This store visit is already on an invoice');
          description ||= `Store visit ${v.name} (${v.day})`;
        } else {
          if (line.productId) {
            const [p] = await m.query('SELECT name FROM products WHERE tenant_id = $1 AND id = $2', [t, line.productId]);
            if (!p) throw new BadRequestException('productId must be a product of the active tenant');
            description ||= p.name;
          }
          if (!description) throw new BadRequestException('Free lines need a description');
        }
        lines.push({ ...line, description: description.slice(0, 255), total: Math.round(Number(line.quantity) * Number(line.unitPrice) * 100) });
      }
      const subtotal = lines.reduce((sum, l) => sum + l.total, 0);
      const vat = lines.reduce((sum, l) => sum + Math.round((l.total * cents(l.vatRate ?? input.vatRate)) / 10000), 0);
      const rates = new Set(lines.map((l) => Number(l.vatRate ?? input.vatRate)));
      const invoiceRate = rates.size === 1 ? String([...rates][0]) : null;
      const repository = this.invoices.withManager(m);
      const invoiceNumber = await this.nextNumber(m, input.issueDate);
      const saved = await this.unique(() =>
        repository.save(
          repository.create({
            clientId: input.clientId, invoiceNumber, description: input.description, issueDate: input.issueDate, dueDate: input.dueDate,
            amountExclVat: euros(subtotal), vatAmount: euros(vat), vatRate: invoiceRate, status: 'draft',
          }),
        ),
      );
      let position = 1;
      for (const l of lines) {
        await m.query(
          `INSERT INTO invoice_lines (tenant_id, invoice_id, position, source_type, source_id, description, quantity, unit_price, line_total, vat_rate, product_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [t, saved.id, position++, l.sourceType, l.sourceId, l.description, l.quantity, l.unitPrice, euros(l.total), l.vatRate ?? input.vatRate, l.productId ?? null],
        );
      }
      return this.load(m, saved.id);
    });
    this.audit.logAction(t, actor.id, 'invoice.created', { invoiceId: view.id, clientId: view.clientId, invoiceNumber: view.invoiceNumber, lines: input.lines.length });
    return view;
  }

  lines(id: string): Promise<InvoiceLineView[]> {
    return this.tx.run(async (m) => {
      await this.load(m, id);
      return m.query(
        `SELECT id, position, source_type AS "sourceType", source_id AS "sourceId", description, quantity::text AS quantity,
                unit_price::text AS "unitPrice", line_total::text AS "lineTotal",
                COALESCE(vat_rate, (SELECT i.vat_rate FROM invoices i WHERE i.tenant_id = invoice_lines.tenant_id AND i.id = invoice_lines.invoice_id))::text AS "vatRate",
                product_id AS "productId"
           FROM invoice_lines WHERE tenant_id = $1 AND invoice_id = $2 ORDER BY position`,
        [this.context.tenantId, id],
      );
    });
  }

  /** Final approval in Workflow › Approvals: the invoice is issued and locked (IN_REVIEW → FINAL_LOCKED). */
  async finalizeApproved(id: string, identity: AuthenticatedUser): Promise<void> {
    const actor = await this.userService.resolveActor(identity);
    await this.tx.run(async (m) => {
      const rows = await m.query(
        `UPDATE invoices SET status = 'issued', idms_status = 'FINAL_LOCKED' WHERE tenant_id = $1 AND id = $2 AND status = 'draft' AND idms_status = 'IN_REVIEW' RETURNING id`,
        [this.context.tenantId, id],
      );
      if (rows.length === 0) throw new ConflictException('Only a draft invoice in review can be approved');
      const [doc] = await m.query('SELECT credited_invoice_id FROM invoices WHERE tenant_id = $1 AND id = $2', [this.context.tenantId, id]);
      if (doc?.credited_invoice_id) await this.recompute(m, doc.credited_invoice_id);
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'invoice.status_changed', { invoiceId: id, from: 'draft', to: 'issued', idmsStatus: 'FINAL_LOCKED' });
  }

  payments(id: string): Promise<PaymentView[]> {
    return this.tx.run(async (m) => {
      await this.load(m, id);
      return m.query(
        `SELECT id, to_char(paid_on, 'YYYY-MM-DD') AS "paidOn", amount::text AS amount, method, reference, created_at AS "createdAt"
           FROM invoice_payments WHERE tenant_id = $1 AND invoice_id = $2 ORDER BY paid_on, created_at`,
        [this.context.tenantId, id],
      );
    });
  }

  /** A (partial) payment, or a refund as a negative amount; the invoice becomes paid when nothing is left open. */
  async addPayment(id: string, input: PaymentInput, identity: AuthenticatedUser): Promise<InvoiceView> {
    const actor = await this.userService.resolveActor(identity);
    const view = await this.tx.run(async (m) => {
      const [inv] = await m.query('SELECT kind, status FROM invoices WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [this.context.tenantId, id]);
      if (!inv) throw new NotFoundException('Invoice not found');
      if (inv.kind !== 'invoice') throw new ConflictException('Payments are recorded on the invoice, not on the credit note');
      if (!['issued', 'paid', 'credited'].includes(inv.status)) throw new ConflictException('Payments can only be recorded on a sent invoice');
      const before = await this.load(m, id);
      if (Number(input.amount) > 0 && Number(input.amount) > Number(before.openAmount) + 0.004) {
        throw new BadRequestException(`The payment is more than the open amount (${before.openAmount})`);
      }
      if (Number(input.amount) < 0 && -Number(input.amount) > -Number(before.openAmount) + 0.004) {
        throw new BadRequestException('A refund can be at most the amount owed to the client');
      }
      await this.insertPayment(m, id, input, actor.id);
      await this.recompute(m, id);
      return this.load(m, id);
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'invoice.payment_recorded', { invoiceId: id, amount: input.amount, method: input.method });
    return view;
  }

  /** A draft credit note (CN-YYYY-NNNN) for a sent invoice: the whole invoice, selected lines or a free amount. It goes through Approvals like an invoice. */
  async createCreditNote(id: string, input: CreditNoteInput, identity: AuthenticatedUser, source?: { type: 'rma_case' | 'stock_claim'; id: string; description: string; amount: string }): Promise<InvoiceView> {
    const actor = await this.userService.resolveActor(identity);
    const view = await this.tx.run((m) => this.creditNoteIn(m, id, input, source));
    this.audit.logAction(this.context.tenantId, actor.id, 'invoice.credit_note_created', { invoiceId: id, creditNoteId: view.id, creditNoteNumber: view.invoiceNumber, total: view.totalAmount });
    return view;
  }

  /** Same as createCreditNote, inside a caller's transaction (RMA credited, stock claim paid). */
  async creditNoteIn(m: EntityManager, id: string, input: CreditNoteInput, source?: { type: 'rma_case' | 'stock_claim'; id: string; description: string; amount: string }): Promise<InvoiceView> {
    const t = this.context.tenantId;
    const invoice = await this.load(m, id);
    if (invoice.kind !== 'invoice') throw new ConflictException('A credit note cannot be credited');
    if (!['issued', 'paid'].includes(invoice.status)) throw new ConflictException('Only a sent or paid invoice can be credited');
    const original: { id: string; description: string; quantity: string; unit_price: string; line_total: string; vat_rate: string | null; revenue_type: string; product_id: string | null }[] =
      await m.query('SELECT id, description, quantity::text, unit_price::text, line_total::text, vat_rate::text, revenue_type, product_id FROM invoice_lines WHERE tenant_id = $1 AND invoice_id = $2 ORDER BY position', [t, id]);
    const already: { source_id: string; qty: string }[] = await m.query(
      `SELECT l.source_id, sum(l.quantity)::text AS qty FROM invoice_lines l JOIN invoices c ON c.tenant_id = l.tenant_id AND c.id = l.invoice_id
        WHERE l.tenant_id = $1 AND c.credited_invoice_id = $2 AND c.status <> 'cancelled' AND l.source_type = 'credit' GROUP BY l.source_id`,
      [t, id],
    );
    const creditedQty = new Map(already.map((a) => [a.source_id, Number(a.qty)]));
    const defaultRate = invoice.vatRate ?? '21';
    type NewLine = { sourceType: string; sourceId: string | null; description: string; quantity: string; unitPrice: string; total: number; vatRate: string; revenueType: string; productId: string | null };
    const lines: NewLine[] = [];
    if (source) {
      lines.push({ sourceType: source.type, sourceId: source.id, description: source.description.slice(0, 255), quantity: '1', unitPrice: source.amount, total: cents(source.amount), vatRate: defaultRate, revenueType: 'product', productId: null });
    } else if (input.amountExclVat) {
      lines.push({ sourceType: 'manual', sourceId: null, description: `Credit: ${input.reason}`.slice(0, 255), quantity: '1', unitPrice: input.amountExclVat, total: cents(input.amountExclVat), vatRate: defaultRate, revenueType: 'service', productId: null });
    } else {
      const picked = input.lines.length ? input.lines : original.map((l) => ({ lineId: l.id, quantity: null }));
      if (picked.length === 0) {
        const open = cents(invoice.amountExclVat) - Math.round(cents(invoice.creditedAmount) / (1 + Number(defaultRate) / 100));
        lines.push({ sourceType: 'manual', sourceId: null, description: `Credit of ${invoice.invoiceNumber}`, quantity: '1', unitPrice: euros(open), total: open, vatRate: defaultRate, revenueType: 'service', productId: null });
      }
      for (const p of picked) {
        const l = original.find((o) => o.id === p.lineId);
        if (!l) throw new BadRequestException('lineId must be a line of this invoice');
        const left = Number(l.quantity) - (creditedQty.get(l.id) ?? 0);
        const qty = p.quantity === null ? left : Number(p.quantity);
        if (qty <= 0 || qty > left + 1e-9) {
          if (input.lines.length) throw new BadRequestException(`At most ${left} of "${l.description}" can still be credited`);
          continue;
        }
        const total = Math.round(qty * cents(l.unit_price));
        lines.push({ sourceType: 'credit', sourceId: l.id, description: `Credit: ${l.description}`.slice(0, 255), quantity: String(qty), unitPrice: l.unit_price, total, vatRate: l.vat_rate ?? defaultRate, revenueType: l.revenue_type, productId: l.product_id });
      }
    }
    if (lines.length === 0 || lines.every((l) => l.total <= 0)) throw new ConflictException('Nothing is left to credit on this invoice');
    const subtotal = lines.reduce((sum, l) => sum + l.total, 0);
    const vat = lines.reduce((sum, l) => sum + Math.round((l.total * cents(l.vatRate)) / 10000), 0);
    const openBeforeCredit = cents(invoice.amountExclVat) + cents(invoice.vatAmount) - cents(invoice.creditedAmount);
    if (subtotal + vat > openBeforeCredit + 1) throw new BadRequestException('The credit note is more than what is left of the invoice');
    const rates = new Set(lines.map((l) => Number(l.vatRate)));
    const number = await this.nextNumber(m, input.issueDate, 'CN');
    const [row] = await m.query(
      `INSERT INTO invoices (tenant_id, client_id, invoice_number, description, issue_date, due_date, amount_excl_vat, vat_amount, vat_rate, status, kind, credited_invoice_id, credit_reason)
       VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8,'draft','credit_note',$9,$10) RETURNING id`,
      [t, invoice.clientId, number, `Credit note for ${invoice.invoiceNumber}`, input.issueDate, euros(subtotal), euros(vat), rates.size === 1 ? String([...rates][0]) : null, id, input.reason.slice(0, 255)],
    );
    let position = 1;
    for (const l of lines) {
      await m.query(
        `INSERT INTO invoice_lines (tenant_id, invoice_id, position, source_type, source_id, description, quantity, unit_price, line_total, vat_rate, product_id, revenue_type)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [t, row.id, position++, l.sourceType, l.sourceId, l.description, l.quantity, l.unitPrice, euros(l.total), l.vatRate, l.productId, l.revenueType],
      );
    }
    return this.load(m, row.id);
  }

  /** Latest sent or paid invoice of a client, preferring one with a line for the product (RMA and claim credit notes). */
  async creditableInvoice(m: EntityManager, clientId: string, productId: string | null): Promise<string | null> {
    const [row] = await m.query(
      `SELECT i.id FROM invoices i WHERE i.tenant_id = $1 AND i.client_id = $2 AND i.kind = 'invoice' AND i.status IN ('issued', 'paid')
        ORDER BY EXISTS (SELECT 1 FROM invoice_lines l WHERE l.tenant_id = i.tenant_id AND l.invoice_id = i.id AND l.product_id = $3) DESC, i.issue_date DESC LIMIT 1`,
      [this.context.tenantId, clientId, productId],
    );
    return row?.id ?? null;
  }

  private async insertPayment(m: EntityManager, id: string, input: PaymentInput, actorId: string | null): Promise<void> {
    await m.query(
      'INSERT INTO invoice_payments (tenant_id, invoice_id, paid_on, amount, method, reference, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [this.context.tenantId, id, input.paidOn, input.amount, input.method, input.reference, actorId],
    );
  }

  /** Status follows the money: nothing open → paid (or credited when nothing was paid), otherwise sent. */
  private async recompute(m: EntityManager, id: string): Promise<void> {
    const inv = await this.load(m, id);
    if (inv.kind !== 'invoice' || !['issued', 'paid', 'credited'].includes(inv.status)) return;
    const open = Number(inv.openAmount);
    const paid = Number(inv.paidAmount);
    let status: InvoiceStatus = 'issued';
    let paidAt: string | null = null;
    if (open <= 0.004) {
      if (paid > 0.004) {
        status = 'paid';
        const [last] = await m.query('SELECT max(paid_on)::text AS d FROM invoice_payments WHERE tenant_id = $1 AND invoice_id = $2', [this.context.tenantId, id]);
        paidAt = last.d;
      } else status = 'credited';
    }
    if (status !== inv.status || (status === 'paid' && !inv.paidAt) || (status !== 'paid' && inv.paidAt)) {
      await m.query('UPDATE invoices SET status = $3, paid_at = $4::date WHERE tenant_id = $1 AND id = $2', [this.context.tenantId, id, status, paidAt]);
    }
  }

  /** Next INV-YYYY-XXXX of the organisation for the invoice year; skips numbers that were typed in by hand. */
  private async nextNumber(m: EntityManager, issueDate: string, series: 'INV' | 'CN' = 'INV'): Promise<string> {
    const year = Number(issueDate.slice(0, 4));
    for (;;) {
      const [row] = await m.query(
        `INSERT INTO invoice_sequences (tenant_id, series, year, last_value) VALUES ($1, $3, $2, 1)
         ON CONFLICT (tenant_id, series, year) DO UPDATE SET last_value = invoice_sequences.last_value + 1 RETURNING last_value`,
        [this.context.tenantId, year, series],
      );
      const number = `${series}-${year}-${String(row.last_value).padStart(4, '0')}`;
      const [taken] = await m.query('SELECT 1 FROM invoices WHERE tenant_id = $1 AND invoice_number = $2', [this.context.tenantId, number]);
      if (!taken) return number;
    }
  }

  private async assertNoPendingApproval(m: EntityManager, id: string): Promise<void> {
    const [pending] = await m.query(`SELECT 1 FROM approval_requests WHERE tenant_id = $1 AND entity_id = $2 AND status = 'pending'`, [this.context.tenantId, id]);
    if (pending) throw new ConflictException('This invoice is waiting for approval in Workflow › Approvals');
  }

  private async load(manager: EntityManager, id: string): Promise<InvoiceView> {
    const [invoice]: InvoiceView[] = await manager.query(`${INVOICE_SQL} AND i.id = $2`, [this.context.tenantId, id]);
    if (!invoice) throw new NotFoundException('Invoice not found');
    return invoice;
  }

  private async unique<T>(save: () => Promise<T>): Promise<T> {
    try {
      return await save();
    } catch (error) {
      if (error instanceof QueryFailedError && (error.driverError as { code?: string }).code === '23505') {
        throw new ConflictException('This invoice number is already used');
      }
      throw error;
    }
  }
}
