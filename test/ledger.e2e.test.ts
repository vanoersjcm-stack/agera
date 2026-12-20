/** V50 ledger: a sent invoice is credited, not cancelled; partial payments; purchase invoices as the cost ledger. */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { api, getToken } from './helpers.ts';

interface Invoice { id: string; invoiceNumber: string; status: string; kind: string; idmsStatus: string; totalAmount: string; amountExclVat: string; paidAmount: string; creditedAmount: string; openAmount: string; creditedInvoiceNumber: string | null; issueDate: string }
interface Line { id: string; description: string; quantity: string; lineTotal: string; sourceType: string; sourceId: string | null }
interface Purchase { id: string; status: string; totalAmount: string; vatAmount: string; category: string; paidOn: string | null; clientName: string | null }

const year = new Date().getFullYear();
const stamp = Date.now();
let alice: string;
let carol: string;
let aliceId: string;
let clientId: string;
let invoice: Invoice;

async function approve(id: string): Promise<void> {
  const req = await api<{ id: string }>(alice, 'POST', '/v1/approvals', { entityType: 'invoice', entityId: id, approverIds: [aliceId] });
  assert.equal(req.status, 201, JSON.stringify(req.body));
  assert.ok((await api(alice, 'POST', `/v1/approvals/${req.body.id}/decision`, { decision: 'approved' })).status < 300);
}

before(async () => {
  [alice, carol] = await Promise.all([getToken('alice', 'alice'), getToken('carol', 'carol')]);
  aliceId = (await api<{ id: string }>(alice, 'GET', '/users/me')).body.id;
  clientId = (await api<{ id: string }>(alice, 'POST', '/v1/clients', { name: `Ledger ${stamp}` })).body.id;
  const created = await api<Invoice>(alice, 'POST', '/v1/invoices/generate', {
    clientId, issueDate: `${year}-01-10`, vatRate: '21',
    lines: [
      { sourceType: 'manual', description: 'Merchandising January', quantity: '10', unitPrice: '80' },
      { sourceType: 'manual', description: 'Display material', quantity: '4', unitPrice: '50' },
    ],
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  await approve(created.body.id);
  invoice = (await api<Invoice>(alice, 'GET', `/v1/invoices/${created.body.id}`)).body;
});

describe('credit notes and payments', () => {
  it('starts sent with the whole amount open', () => {
    assert.equal(invoice.status, 'issued');
    assert.equal(invoice.kind, 'invoice');
    assert.equal(invoice.totalAmount, '1210.00');
    assert.equal(invoice.openAmount, '1210.00');
  });

  it('refuses to cancel a sent invoice', async () => {
    const res = await api<{ message: string }>(alice, 'PATCH', `/v1/invoices/${invoice.id}/status`, { status: 'cancelled' });
    assert.equal(res.status, 409);
    assert.match(res.body.message, /credit note/);
  });

  it('records a partial payment and refuses an overpayment', async () => {
    const paid = await api<Invoice>(alice, 'POST', `/v1/invoices/${invoice.id}/payments`, { paidOn: `${year}-01-20`, amount: '500', method: 'bank_transfer', reference: 'NL12 batch 1' });
    assert.equal(paid.status, 201, JSON.stringify(paid.body));
    assert.equal(paid.body.status, 'issued');
    assert.equal(paid.body.paidAmount, '500.00');
    assert.equal(paid.body.openAmount, '710.00');
    assert.equal((await api(alice, 'POST', `/v1/invoices/${invoice.id}/payments`, { paidOn: `${year}-01-21`, amount: '800' })).status, 400);
    assert.equal((await api(alice, 'POST', `/v1/invoices/${invoice.id}/payments`, { paidOn: `${year}-01-21`, amount: '0' })).status, 400);
    assert.equal((await api(alice, 'POST', `/v1/invoices/${invoice.id}/payments`, { paidOn: `${year}-01-21`, amount: '-10' })).status, 400, 'nothing is owed to the client');
    const list = await api<{ amount: string; reference: string }[]>(alice, 'GET', `/v1/invoices/${invoice.id}/payments`);
    assert.deepEqual(list.body.map((p) => [p.amount, p.reference]), [['500.00', 'NL12 batch 1']]);
  });

  it('credits selected lines with a CN number; the credit counts once approved', async () => {
    const lines = (await api<Line[]>(alice, 'GET', `/v1/invoices/${invoice.id}/lines`)).body;
    const display = lines.find((l) => l.description === 'Display material')!;
    const cn = await api<Invoice>(alice, 'POST', `/v1/invoices/${invoice.id}/credit-note`, { reason: 'Two displays not delivered', lines: [{ lineId: display.id, quantity: '2' }] });
    assert.equal(cn.status, 201, JSON.stringify(cn.body));
    assert.equal(cn.body.kind, 'credit_note');
    assert.match(cn.body.invoiceNumber, new RegExp(`^CN-${year}-\\d{4}$`));
    assert.equal(cn.body.creditedInvoiceNumber, invoice.invoiceNumber);
    assert.equal(cn.body.totalAmount, '121.00');
    assert.equal((await api<Invoice>(alice, 'GET', `/v1/invoices/${invoice.id}`)).body.openAmount, '710.00', 'a draft credit note does not count yet');
    const cnLines = (await api<Line[]>(alice, 'GET', `/v1/invoices/${cn.body.id}/lines`)).body;
    assert.deepEqual(cnLines.map((l) => [l.sourceType, l.sourceId, l.quantity]), [['credit', display.id, '2.00']]);
    assert.equal((await api(alice, 'POST', `/v1/invoices/${invoice.id}/credit-note`, { reason: 'Too many', lines: [{ lineId: display.id, quantity: '3' }] })).status, 400, 'only 2 displays are left to credit');
    await approve(cn.body.id);
    const after = (await api<Invoice>(alice, 'GET', `/v1/invoices/${invoice.id}`)).body;
    assert.equal(after.creditedAmount, '121.00');
    assert.equal(after.openAmount, '589.00');
    assert.equal((await api(alice, 'POST', `/v1/invoices/${cn.body.id}/payments`, { paidOn: `${year}-01-22`, amount: '1' })).status, 409, 'payments go on the invoice');
    assert.equal((await api(alice, 'POST', `/v1/invoices/${cn.body.id}/credit-note`, { reason: 'x' })).status, 409);
  });

  it('becomes paid when the rest is paid', async () => {
    const paid = await api<Invoice>(alice, 'POST', `/v1/invoices/${invoice.id}/payments`, { paidOn: `${year}-02-05`, amount: '589.00' });
    assert.equal(paid.body.status, 'paid');
    assert.equal(paid.body.openAmount, '0.00');
  });

  it('a fully credited unpaid invoice becomes credited', async () => {
    const other = await api<Invoice>(alice, 'POST', '/v1/invoices/generate', { clientId, issueDate: `${year}-02-01`, vatRate: '21', lines: [{ sourceType: 'manual', description: 'Wrong client', quantity: '1', unitPrice: '300' }] });
    await approve(other.body.id);
    const cn = await api<Invoice>(alice, 'POST', `/v1/invoices/${other.body.id}/credit-note`, { reason: 'Invoiced to the wrong client' });
    assert.equal(cn.body.totalAmount, '363.00');
    await approve(cn.body.id);
    const after = (await api<Invoice>(alice, 'GET', `/v1/invoices/${other.body.id}`)).body;
    assert.equal(after.status, 'credited');
    assert.equal(after.openAmount, '0.00');
  });

  it('is internal only', async () => {
    assert.equal((await api(carol, 'GET', `/v1/invoices/${invoice.id}/payments`)).status, 403);
    assert.equal((await api(carol, 'POST', `/v1/invoices/${invoice.id}/credit-note`, { reason: 'x' })).status, 403);
  });
});

describe('/v1/purchase-invoices', () => {
  let purchaseId: string;
  it('books a supplier invoice with VAT', async () => {
    const res = await api<Purchase>(alice, 'POST', '/v1/purchase-invoices', {
      supplierName: 'Sixt B.V.', invoiceNumber: `SX-${stamp}`, invoiceDate: `${year}-01-31`, dueDate: `${year}-03-01`,
      category: 'cogs', costType: 'car_rental', clientId, amountExclVat: '1450.00', vatRate: '21',
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.vatAmount, '304.50');
    assert.equal(res.body.totalAmount, '1754.50');
    assert.equal(res.body.clientName, `Ledger ${stamp}`);
    purchaseId = res.body.id;
  });

  it('validates, lists, filters and marks paid', async () => {
    assert.equal((await api(alice, 'POST', '/v1/purchase-invoices', { supplierName: 'X', invoiceNumber: 'X', invoiceDate: `${year}-01-01`, category: 'tax', costType: 'it', amountExclVat: '1' })).status, 400);
    assert.equal((await api(alice, 'POST', '/v1/purchase-invoices', { supplierName: 'X', invoiceNumber: 'X', invoiceDate: `${year}-01-01`, category: 'opex', costType: 'it', amountExclVat: '-1' })).status, 400);
    const list = await api<Purchase[]>(alice, 'GET', `/v1/purchase-invoices?clientId=${clientId}&category=cogs`);
    assert.deepEqual(list.body.map((p) => p.id), [purchaseId]);
    const paid = await api<Purchase>(alice, 'PATCH', `/v1/purchase-invoices/${purchaseId}/paid`, { paidOn: `${year}-02-10` });
    assert.equal(paid.body.status, 'paid');
    assert.equal(paid.body.paidOn, `${year}-02-10`);
    assert.equal((await api(alice, 'PATCH', `/v1/purchase-invoices/${purchaseId}/paid`, {})).status, 409);
    assert.equal((await api(carol, 'GET', '/v1/purchase-invoices')).status, 403);
  });
});

describe('operational events feed the ledger', () => {
  it('a paid stock claim becomes a draft credit note on the client invoice', async () => {
    const bob = await getToken('bob', 'bob');
    const store = await api<{ id: string }>(alice, 'POST', '/stores', { storeCode: `LG-${stamp}`, name: `Ledger store ${stamp}`, clientId });
    assert.equal(store.status, 201, JSON.stringify(store.body));
    const product = await api<{ id: string }>(alice, 'POST', '/v1/field/products', { sku: `LG-${stamp}`, name: `Ledger product ${stamp}`, unitPrice: '4.00' });
    assert.equal(product.status, 201, JSON.stringify(product.body));
    const claim = await api<{ id: string }>(bob, 'POST', '/v1/operations/stock-claims', { storeId: store.body.id, productId: product.body.id, clientId, claimType: 'price_protection', quantity: 10, amount: 40 });
    assert.equal(claim.status, 201, JSON.stringify(claim.body));
    for (const status of ['approved', 'paid']) assert.equal((await api(alice, 'PATCH', `/v1/operations/stock-claims/${claim.body.id}/status`, { status })).status, 200);
    const notes = (await api<Invoice[]>(alice, 'GET', `/v1/clients/${clientId}/invoices`)).body.filter((i) => i.kind === 'credit_note' && i.idmsStatus === 'DRAFT');
    assert.equal(notes.length, 1);
    assert.equal(notes[0].amountExclVat, '40.00');
    const lines = (await api<Line[]>(alice, 'GET', `/v1/invoices/${notes[0].id}/lines`)).body;
    assert.deepEqual(lines.map((l) => [l.sourceType, l.sourceId]), [['stock_claim', claim.body.id]]);
  });

  it('matching a purchase order books its purchase invoice', async () => {
    const po = await api<{ id: string; poNumber: string }>(alice, 'POST', '/v1/operations/purchase-orders', { supplierName: 'Sixt Benelux', clientId, lines: [{ category: 'car_rental', description: 'Van, 2 days', quantity: 2, unitPrice: '90.00' }] });
    assert.equal(po.status, 201, JSON.stringify(po.body));
    assert.equal((await api(alice, 'POST', `/v1/operations/purchase-orders/${po.body.id}/match`, { invoiceNumber: `SX-M-${stamp}`, amount: '180.00', invoiceDate: `${year}-02-03` })).status, 201);
    const booked = (await api<(Purchase & { poNumber: string; invoiceNumber: string })[]>(alice, 'GET', `/v1/purchase-invoices?clientId=${clientId}`)).body.find((p) => p.poNumber === po.body.poNumber);
    assert.ok(booked, 'purchase invoice booked');
    assert.equal(booked.invoiceNumber, `SX-M-${stamp}`);
    assert.equal(booked.totalAmount, '217.80');
    assert.equal(booked.category, 'cogs');
  });
});

describe('figures from the books', () => {
  interface Period { period: string; invoiced: string; creditNotes: string; netRevenue: string; cogs: string; opex: string; grossMargin: string; result: string; vatCharged: string; vatOnPurchases: string; vatPayable: string }
  interface PnlRow { periodCode: string | null; category: string; actual: string | null; fromLedger: boolean }

  it('adds up per quarter: net revenue − cost of goods − operating costs = result, VAT charged − VAT on purchases', async () => {
    const res = await api<{ quarters: Period[]; total: Period; ageing: { bucket: string; count: number; amount: string }[] }>(alice, 'GET', `/v1/financials/ledger?year=${year}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.quarters.length, 4);
    assert.deepEqual(res.body.ageing.map((b) => b.bucket), ['not_due', '1_30', '31_60', '61_90', '90_plus']);
    const c = (v: string) => Math.round(Number(v) * 100);
    for (const p of [...res.body.quarters, res.body.total]) {
      assert.equal(c(p.netRevenue), c(p.invoiced) - c(p.creditNotes), p.period);
      assert.equal(c(p.result), c(p.netRevenue) - c(p.cogs) - c(p.opex), p.period);
      assert.equal(c(p.vatPayable), c(p.vatCharged) - c(p.vatOnPurchases), p.period);
    }
    assert.equal(res.body.quarters.reduce((s, q) => s + c(q.invoiced), 0), c(res.body.total.invoiced));
    assert.ok(c(res.body.quarters[0].invoiced) >= 100000, 'the January invoice counts in Q1');
  });

  it('takes plan actuals for a client-linked plan from that client\'s invoices and credit notes', async () => {
    const model = await api<{ id: string }>(alice, 'POST', '/v1/financials/models', { modelName: `Ledger plan ${stamp}`, fiscalYear: year, metadata: { clientId } });
    assert.equal(model.status, 201, JSON.stringify(model.body));
    for (const [category, amount] of [['revenue', '1500.00'], ['cogs', '400.00']]) {
      assert.equal((await api(alice, 'POST', `/v1/financials/models/${model.body.id}/line-items`, { category, periodCode: `${year}-Q1`, projectedAmount: amount, actualAmount: '1.00' })).status, 201);
    }
    const pnl = await api<{ rows: PnlRow[] }>(alice, 'GET', `/v1/financials/pnl?modelId=${model.body.id}`);
    assert.equal(pnl.status, 200, JSON.stringify(pnl.body));
    const all = (await api<Invoice[]>(alice, 'GET', `/v1/invoices?clientId=${clientId}`)).body
      .filter((i) => ['issued', 'paid', 'credited'].includes(i.status) && i.issueDate.slice(5, 7) <= '03');
    const expected = all.reduce((s, i) => s + (i.kind === 'credit_note' ? -1 : 1) * Math.round(Number(i.amountExclVat) * 100), 0);
    const revenue = pnl.body.rows.find((r) => r.category === 'revenue')!;
    assert.equal(revenue.fromLedger, true);
    assert.equal(Math.round(Number(revenue.actual) * 100), expected, 'typed 1.00 is ignored');
    const purchases = (await api<{ category: string; invoiceDate: string; amountExclVat: string }[]>(alice, 'GET', `/v1/purchase-invoices?clientId=${clientId}&category=cogs&from=${year}-01-01&to=${year}-03-31`)).body;
    assert.equal(Number(pnl.body.rows.find((r) => r.category === 'cogs')!.actual), purchases.reduce((s, p) => s + Number(p.amountExclVat), 0));
  });
});
