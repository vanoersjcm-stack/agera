import type { EntityManager } from 'typeorm';

/** A record an activity entry is about, summarised for the activity-log pop-up. */
export interface AuditSubject {
  key: string;
  type: string;
  id: string;
  exists: boolean;
  title: string | null;
  facts: [label: string, value: string][];
  href: string | null;
  /** Authenticated API path of a file to open (view) or download. */
  file: { path: string; name: string; view: boolean } | null;
  /** Authenticated API path of an image to show inline. */
  image: string | null;
}

type Row = Record<string, unknown>;
type Built = Omit<AuditSubject, 'key' | 'type' | 'id' | 'exists'>;
interface Spec { type: string; sql: string; build: (r: Row, id: string, details: Row) => Built }

const eur = (v: unknown) => (v === null || v === undefined ? '—' : new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' }).format(Number(v)));
const day = (v: unknown) => (v ? new Date(String(v)).toISOString().slice(0, 10) : '—');
const s = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : String(v));
const facts = (...pairs: [string, unknown][]): [string, string][] => pairs.filter(([, v]) => v !== undefined).map(([k, v]) => [k, s(v)]);
const plain = (title: unknown, href: string | null, f: [string, string][] = []): Built => ({ title: title ? String(title) : null, facts: f, href, file: null, image: null });
const T = 'tenant_id = app_current_tenant() AND id = $1';

const INVOICE: Spec = {
  type: 'Invoice',
  sql: `SELECT i.invoice_number, i.kind, i.status, i.issue_date, i.due_date, i.amount_excl_vat, i.amount_excl_vat + i.vat_amount AS total, c.name AS client
          FROM invoices i LEFT JOIN clients c ON c.tenant_id = i.tenant_id AND c.id = i.client_id WHERE i.tenant_id = app_current_tenant() AND i.id = $1`,
  build: (r) => plain(`${r.kind === 'credit_note' ? 'Credit note' : 'Invoice'} ${s(r.invoice_number)}`, `/symphony/invoices?q=${encodeURIComponent(s(r.invoice_number))}`,
      facts(['Client', r.client], ['Status', r.status], ['Date', day(r.issue_date)], ['Due', day(r.due_date)], ['Excl. VAT', eur(r.amount_excl_vat)], ['Total incl. VAT', eur(r.total)])),
};

const ROOM: Spec = {
  type: 'Client room',
  sql: `SELECT r.room_name, r.status, c.name AS client FROM digital_sales_rooms r LEFT JOIN clients c ON c.tenant_id = r.tenant_id AND c.id = r.client_id WHERE r.tenant_id = app_current_tenant() AND r.id = $1`,
  build: (r, id) => plain(r.room_name, `/nexus/client-rooms/${id}`, facts(['Client', r.client], ['Status', r.status])),
};

export const SPECS: [key: string, spec: Spec][] = [
  ['creditNoteId', INVOICE],
  ['invoiceId', INVOICE],
  ['purchaseInvoiceId', {
    type: 'Purchase invoice',
    sql: `SELECT invoice_number, supplier_name, category, status, invoice_date, amount_excl_vat, amount_excl_vat + vat_amount AS total FROM purchase_invoices WHERE ${T}`,
    build: (r) => plain(`${s(r.invoice_number)} – ${s(r.supplier_name)}`, `/symphony/purchase-invoices?q=${encodeURIComponent(s(r.invoice_number))}`,
      facts(['Category', r.category], ['Status', r.status], ['Date', day(r.invoice_date)], ['Excl. VAT', eur(r.amount_excl_vat)], ['Total incl. VAT', eur(r.total)])),
  }],
  ['purchaseOrderId', {
    type: 'Purchase order',
    sql: `SELECT po_number, supplier_name, status, created_at FROM purchase_orders WHERE ${T}`,
    build: (r) => plain(`${s(r.po_number)} – ${s(r.supplier_name)}`, '/retailpower/procurement', facts(['Status', r.status], ['Created', day(r.created_at)])),
  }],
  ['rmaId', {
    type: 'Return (RMA)',
    sql: `SELECT r.case_number, r.status, r.reason, r.quantity, st.name AS store, p.name AS product FROM rma_cases r LEFT JOIN stores st ON st.tenant_id = r.tenant_id AND st.id = r.store_id LEFT JOIN products p ON p.tenant_id = r.tenant_id AND p.id = r.product_id WHERE r.tenant_id = app_current_tenant() AND r.id = $1`,
    build: (r) => plain(r.case_number, '/retailpower/rackjobbing', facts(['Store', r.store], ['Product', r.product], ['Quantity', r.quantity], ['Reason', r.reason], ['Status', r.status])),
  }],
  ['claimId', {
    type: 'Stock claim',
    sql: `SELECT c.claim_type, c.status, c.amount, c.quantity, st.name AS store FROM stock_protection_claims c LEFT JOIN stores st ON st.tenant_id = c.tenant_id AND st.id = c.store_id WHERE c.tenant_id = app_current_tenant() AND c.id = $1`,
    build: (r) => plain(`${s(r.claim_type)} – ${s(r.store)}`, '/retailpower/rackjobbing', facts(['Quantity', r.quantity], ['Amount', eur(r.amount)], ['Status', r.status])),
  }],
  ['checkId', {
    type: 'Rackjobbing check',
    sql: `SELECT k.status, k.pickup_qty, k.dropoff_qty, st.name AS store, p.name AS product FROM rackjob_checks k LEFT JOIN stores st ON st.tenant_id = k.tenant_id AND st.id = k.store_id LEFT JOIN products p ON p.tenant_id = k.tenant_id AND p.id = k.product_id WHERE k.tenant_id = app_current_tenant() AND k.id = $1`,
    build: (r) => plain(`${s(r.product)} – ${s(r.store)}`, '/retailpower/rackjobbing', facts(['Pick up', r.pickup_qty], ['Drop off', r.dropoff_qty], ['Status', r.status])),
  }],
  ['mediaId', {
    type: 'Visit photo',
    sql: `SELECT visit_id, mime_type, file_size_bytes, created_at FROM visit_media WHERE ${T}`,
    build: (r, id) => ({ ...plain('Visit photo', `/retailpower/store-visits/${s(r.visit_id)}`, facts(['Taken', day(r.created_at)], ['Size', `${Math.round(Number(r.file_size_bytes) / 1024)} KB`])), image: `/api/visits/${s(r.visit_id)}/media/${id}` }),
  }],
  ['reportId', {
    type: 'Visit report',
    sql: `SELECT visit_id, summary, updated_at FROM visit_reports WHERE ${T}`,
    build: (r) => plain('Visit report', `/retailpower/store-visits/${s(r.visit_id)}`, facts(['Summary', r.summary], ['Saved', day(r.updated_at)])),
  }],
  ['documentId', {
    type: 'Document',
    sql: `SELECT d.title, d.current_version, d.file_format, d.client_room_id, d.updated_at, c.name AS client, v.file_name, v.sha256
            FROM room_documents d LEFT JOIN clients c ON c.tenant_id = d.tenant_id AND c.id = d.client_id
            LEFT JOIN room_document_versions v ON v.tenant_id = d.tenant_id AND v.document_id = d.id AND v.version = d.current_version
           WHERE d.tenant_id = app_current_tenant() AND d.id = $1`,
    build: (r, id, d) => {
      const version = typeof d.version === 'number' ? d.version : null;
      const q = version ? `?version=${version}` : '';
      const room = r.client_room_id ? String(r.client_room_id) : null;
      return {
        ...plain(r.title, room ? `/nexus/client-rooms/${room}` : null,
          facts(['Client', r.client], ['Version', version ? `${version} (now ${s(r.current_version)})` : r.current_version], ['Format', r.file_format], ['Last changed', day(r.updated_at)], ['File fingerprint (SHA-256)', r.sha256])),
        file: room
          ? { path: `/v1/nexus/client-rooms/${room}/documents/${id}/download${q ? `${q}&view=1` : '?view=1'}`, name: s(r.file_name), view: true }
          : { path: `/v1/documents/${id}/download${q}`, name: s(r.file_name ?? r.title), view: false },
      };
    },
  }],
  ['jobId', {
    type: 'Print job',
    sql: `SELECT status, copies, version, created_at, released_at FROM print_jobs WHERE ${T}`,
    build: (r) => plain('Print job', '/nexus/print', facts(['Status', r.status], ['Copies', r.copies], ['Version', r.version], ['Queued', day(r.created_at)], ['Released', day(r.released_at)])),
  }],
  ['visitId', {
    type: 'Store visit',
    sql: `SELECT v.visit_date, v.status, st.name AS store, u.first_name || ' ' || u.last_name AS rep FROM merchandising_visits v LEFT JOIN stores st ON st.tenant_id = v.tenant_id AND st.id = v.store_id LEFT JOIN users u ON u.id = v.field_rep_id WHERE v.tenant_id = app_current_tenant() AND v.id = $1`,
    build: (r, id) => plain(`${s(r.store)} – ${day(r.visit_date)}`, `/retailpower/store-visits/${id}`, facts(['Field rep', r.rep], ['Status', r.status])),
  }],
  ['workOrderId', {
    type: 'Work order',
    sql: `SELECT title, status, priority, created_at FROM work_orders WHERE ${T}`,
    build: (r, id) => plain(r.title, `/retailpower/work-orders/${id}`, facts(['Status', r.status], ['Priority', r.priority], ['Created', day(r.created_at)])),
  }],
  ['orderId', {
    type: 'Field order',
    sql: `SELECT f.status, f.created_at, st.name AS store FROM field_orders f LEFT JOIN stores st ON st.tenant_id = f.tenant_id AND st.id = f.store_id WHERE f.tenant_id = app_current_tenant() AND f.id = $1`,
    build: (r, id) => plain(`Field order – ${s(r.store)}`, `/retailpower/orders/${id}`, facts(['Status', r.status], ['Created', day(r.created_at)])),
  }],
  ['planogramId', { type: 'Planogram', sql: `SELECT name FROM planograms WHERE ${T}`, build: (r, id) => plain(r.name, `/retailpower/planograms/${id}`) }],
  ['roundId', { type: 'Round', sql: `SELECT name, status FROM audit_rounds WHERE ${T}`, build: (r, id) => plain(r.name, `/retailpower/audit-rounds/${id}`, facts(['Status', r.status])) }],
  ['lineItemId', {
    type: 'Plan line',
    sql: `SELECT model_id, category, period_code, projected_amount, actual_amount FROM financial_line_items WHERE ${T}`,
    build: (r) => plain(`${s(r.category)} ${s(r.period_code)}`, `/nexus/financial-plans/${s(r.model_id)}`, facts(['Plan', eur(r.projected_amount)], ['Actual', eur(r.actual_amount)])),
  }],
  ['modelId', {
    type: 'Financial plan',
    sql: `SELECT model_name, fiscal_year, status FROM financial_models WHERE ${T}`,
    build: (r, id) => plain(r.model_name, `/nexus/financial-plans/${id}`, facts(['Year', r.fiscal_year], ['Status', r.status])),
  }],
  ['milestoneId', {
    type: 'Milestone',
    sql: `SELECT client_room_id, title, due_date, completed FROM client_room_milestones WHERE ${T}`,
    build: (r) => plain(r.title, `/nexus/client-rooms/${s(r.client_room_id)}`, facts(['Due', day(r.due_date)], ['Completed', r.completed ? 'Yes' : 'No'])),
  }],
  ['eventId', {
    type: 'Agenda item',
    sql: `SELECT title, starts_at, ends_at, status, location FROM calendar_events WHERE ${T}`,
    build: (r, id) => plain(r.title, `/symphony/agenda?event=${id}`, facts(['Starts', r.starts_at ? new Date(String(r.starts_at)).toISOString().slice(0, 16).replace('T', ' ') : null], ['Location', r.location], ['Status', r.status])),
  }],
  ['approvalId', {
    type: 'Approval',
    sql: `SELECT entity_type, entity_label, status, created_at, decided_at FROM approval_requests WHERE ${T}`,
    build: (r, id) => plain(r.entity_label, `/symphony/approvals/${id}`, facts(['For', r.entity_type], ['Status', r.status], ['Requested', day(r.created_at)], ['Decided', day(r.decided_at)])),
  }],
  ['dealId', { type: 'Deal', sql: `SELECT title, stage, value FROM deals WHERE ${T}`, build: (r, id) => plain(r.title, `/nexus/deals/${id}`, facts(['Stage', r.stage], ['Value', eur(r.value)])) }],
  ['agreementId', { type: 'Agreement', sql: `SELECT title, status, annual_value FROM agreements WHERE ${T}`, build: (r, id) => plain(r.title, `/nexus/agreements/${id}`, facts(['Status', r.status], ['Annual value', eur(r.annual_value)])) }],
  ['roomId', ROOM],
  ['clientRoomId', ROOM],
  ['dsrId', ROOM],
  ['surveyId', { type: 'Survey', sql: `SELECT title, status FROM surveys WHERE ${T}`, build: (r, id) => plain(r.title, `/nexus/surveys/${id}`, facts(['Status', r.status])) }],
  ['templateId', { type: 'Template', sql: `SELECT name FROM document_templates WHERE ${T}`, build: (r) => plain(r.name, '/nexus/templates') }],
  ['priceListId', { type: 'Price list', sql: `SELECT name FROM price_lists WHERE ${T}`, build: (r, id) => plain(r.name, `/nexus/price-lists/${id}`) }],
  ['productId', { type: 'Product', sql: `SELECT name, sku, unit_price FROM products WHERE ${T}`, build: (r) => plain(r.name, '/retailpower/products', facts(['SKU', r.sku], ['Price', eur(r.unit_price)])) }],
  ['storeId', { type: 'Store', sql: `SELECT name, city, status FROM stores WHERE ${T}`, build: (r, id) => plain(r.name, `/retailpower/stores/${id}`, facts(['City', r.city], ['Status', r.status])) }],
  ['contactId', {
    type: 'Contact',
    sql: `SELECT first_name || ' ' || last_name AS name, email, client_id FROM contacts WHERE ${T}`,
    build: (r) => plain(r.name, r.client_id ? `/nexus/clients/${s(r.client_id)}` : null, facts(['E-mail', r.email])),
  }],
  ['exceptionId', { type: 'Issue', sql: `SELECT title, status FROM exceptions WHERE ${T}`, build: (r, id) => plain(r.title, `/nexus/exceptions/${id}`, facts(['Status', r.status])) }],
  ['automationId', { type: 'Automation', sql: `SELECT name FROM automations WHERE ${T}`, build: (r, id) => plain(r.name, `/symphony/automations/${id}`) }],
  ['assetId', { type: 'Bookable asset', sql: `SELECT name FROM bookable_assets WHERE ${T}`, build: (r) => plain(r.name, '/symphony/agenda') }],
  ['holdId', {
    type: 'Credit hold',
    sql: `SELECT h.reason, h.created_at, h.released_at, c.name AS client FROM credit_holds h LEFT JOIN clients c ON c.tenant_id = h.tenant_id AND c.id = h.client_id WHERE h.tenant_id = app_current_tenant() AND h.id = $1`,
    build: (r) => plain(`Credit hold – ${s(r.client)}`, '/symphony/credit-control', facts(['Reason', r.reason], ['Set', day(r.created_at)], ['Released', day(r.released_at)])),
  }],
  ['leaveId', {
    type: 'Leave request',
    sql: `SELECT l.leave_type, l.start_date, l.end_date, l.status, u.first_name || ' ' || u.last_name AS who FROM leave_requests l LEFT JOIN users u ON u.id = l.user_id WHERE l.tenant_id = app_current_tenant() AND l.id = $1`,
    build: (r) => plain(`${s(r.leave_type)} – ${s(r.who)}`, '/retailpower/agenda', facts(['From', day(r.start_date)], ['Until', day(r.end_date)], ['Status', r.status])),
  }],
  ['shiftId', {
    type: 'Shift',
    sql: `SELECT clock_in_at, clock_out_at, validation_status FROM shift_logs WHERE ${T}`,
    build: (r) => plain('Shift', '/retailpower/hours', facts(['Clock in', r.clock_in_at ? new Date(String(r.clock_in_at)).toISOString().slice(0, 16).replace('T', ' ') : null], ['Clock out', r.clock_out_at ? new Date(String(r.clock_out_at)).toISOString().slice(0, 16).replace('T', ' ') : null], ['Validation', r.validation_status])),
  }],
  ['allocationId', { type: 'Vehicle allocation', sql: `SELECT vehicle_description, status, allocated_from FROM vehicle_allocations WHERE ${T}`, build: (r) => plain(r.vehicle_description, '/retailpower/fleet', facts(['Status', r.status], ['From', day(r.allocated_from)])) }],
  ['assignmentId', { type: 'Apparel', sql: `SELECT item, quantity FROM apparel_assignments WHERE ${T}`, build: (r) => plain(r.item, '/retailpower/fleet', facts(['Quantity', r.quantity])) }],
  ['merchandiserId', {
    type: 'Crew member',
    sql: `SELECT u.first_name || ' ' || u.last_name AS name, m.contract_type, m.home_region FROM merchandisers m LEFT JOIN users u ON u.id = m.user_id WHERE m.tenant_id = app_current_tenant() AND m.id = $1`,
    build: (r) => plain(r.name, '/retailpower/crew', facts(['Contract', r.contract_type], ['Region', r.home_region])),
  }],
  ['apiKeyId', { type: 'API key', sql: `SELECT name, key_prefix, expires_at FROM api_keys WHERE id = $1`, build: (r) => plain(r.name, '/symphony/integrations', facts(['Prefix', r.key_prefix], ['Expires', day(r.expires_at)])) }],
  ['userId', {
    type: 'User',
    sql: `SELECT first_name || ' ' || last_name AS name, email, title FROM users WHERE ${T}`,
    build: (r) => plain(r.name, `/symphony/people?q=${encodeURIComponent(s(r.email))}`, facts(['E-mail', r.email], ['Function', r.title])),
  }],
  ['clientId', { type: 'Client', sql: `SELECT name, city, status FROM clients WHERE ${T}`, build: (r, id) => plain(r.name, `/nexus/clients/${id}`, facts(['City', r.city], ['Status', r.status])) }],
];

/** idms.transitioned / approval.requested name their record by kind. */
const KIND_KEYS: Record<string, string> = {
  documents: 'documentId', agreements: 'agreementId', financial_models: 'modelId', invoices: 'invoiceId',
  agreement: 'agreementId', financial_plan: 'modelId', invoice: 'invoiceId', document: 'documentId',
};

export async function resolveAuditSubjects(m: EntityManager, details: Row | null): Promise<AuditSubject[]> {
  if (!details) return [];
  const d: Row = { ...details };
  if (typeof d.recordId === 'string' && typeof d.kind === 'string' && KIND_KEYS[d.kind] && !d[KIND_KEYS[d.kind]]) d[KIND_KEYS[d.kind]] = d.recordId;
  if (typeof d.recordId === 'string' && typeof d.documentClass === 'string' && KIND_KEYS[d.documentClass] && !d[KIND_KEYS[d.documentClass]]) d[KIND_KEYS[d.documentClass]] = d.recordId;
  if (typeof d.entityId === 'string' && typeof d.entityType === 'string' && KIND_KEYS[d.entityType] && !d[KIND_KEYS[d.entityType]]) d[KIND_KEYS[d.entityType]] = d.entityId;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const out: AuditSubject[] = [];
  const seen = new Set<string>();
  for (const [key, spec] of SPECS) {
    const id = d[key];
    if (typeof id !== 'string' || !uuid.test(id) || seen.has(id) || out.length >= 3) continue;
    seen.add(id);
    const [row] = (await m.query(spec.sql, [id])) as Row[];
    out.push(row
      ? { key, type: spec.type, id, exists: true, ...spec.build(row, id, d) }
      : { key, type: spec.type, id, exists: false, title: null, facts: [], href: null, file: null, image: null });
  }
  return out;
}
