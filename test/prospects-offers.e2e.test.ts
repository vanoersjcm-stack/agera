/** Directive 3.5: prospect vs client lifecycle and the offer workflow (proposal versions, follow-up, negotiation, won, weighted pipeline). */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import pg from 'pg';
import { ACME_TEST, API_URL, api, getToken } from './helpers.ts';


interface Proposal { id: string; version: number; status: string; documentId: string | null; lineCount: number; sentAt: string | null; followUpDate: string | null }
interface Deal {
  id: string; stage: string; clientId: string; clientLifecycle: string; nextFollowUp: string | null; proposals: Proposal[];
  wonAt: string | null; lostReason: string | null; agreementId: string | null; agreementStatus: string | null; history: { fromStage: string | null; toStage: string }[];
}

let alice: string;
let carol: string;
let prospectId: string;
let roomId: string;
let priceListId: string;
let templateId: string;
let dealId: string;
const stamp = Date.now();
const isWeekday = (d: string) => ![0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay());

before(async () => {
  [alice, carol] = await Promise.all([getToken('alice', 'alice'), getToken('carol', 'carol')]);
  const prospect = await api<{ id: string; lifecycle: string }>(alice, 'POST', '/v1/clients', { name: `Prospect ${stamp}`, lifecycle: 'prospect' });
  assert.equal(prospect.status, 201, JSON.stringify(prospect.body));
  assert.equal(prospect.body.lifecycle, 'prospect');
  prospectId = prospect.body.id;
  const room = await api<{ id: string }>(alice, 'POST', '/v1/dsrs', { clientId: prospectId, roomName: `Pre-sale ${stamp}` });
  assert.equal(room.status, 201, JSON.stringify(room.body));
  roomId = room.body.id;
  const product = await api<{ id: string }>(alice, 'POST', '/v1/field/products', { sku: `PX-${stamp}`, name: `Shelf scan ${stamp}`, unitPrice: 10, whyNeeded: 'Empty shelves cost sales', whereOperates: 'In every store', howWorks: 'A rep scans each shelf' });
  assert.equal(product.status, 201, JSON.stringify(product.body));
  const list = await api<{ id: string }>(alice, 'POST', '/v1/price-lists', { name: `Offer list ${stamp}`, items: [{ productId: product.body.id, unitPrice: 12.5, minQuantity: 1 }] });
  assert.equal(list.status, 201, JSON.stringify(list.body));
  priceListId = list.body.id;
  const tpl = await api<{ id: string }>(alice, 'POST', '/v1/document-templates', { name: `Offer ${stamp}`, kind: 'proposal', body: 'Dear {{client.name}},\nHere is our offer.' });
  assert.equal(tpl.status, 201, JSON.stringify(tpl.body));
  templateId = tpl.body.id;
});

describe('prospect lifecycle', () => {
  it('refuses invoices, financial plans and stores for a prospect', async () => {
    const invoice = await api<{ message: string }>(alice, 'POST', '/v1/invoices', { clientId: prospectId, invoiceNumber: `PR-${stamp}`, issueDate: '2026-01-15', amountExclVat: '100.00' });
    assert.equal(invoice.status, 400, JSON.stringify(invoice.body));
    assert.match(invoice.body.message, /prospect/);
    assert.equal((await api(alice, 'POST', '/v1/financials/models', { modelName: `Plan ${stamp}`, fiscalYear: 2027, metadata: { clientId: prospectId } })).status, 400);
    assert.equal((await api(alice, 'POST', '/stores', { storeCode: `PS${stamp}`.slice(0, 20), name: 'Prospect store', clientId: prospectId })).status, 400);
  });

  it('lists the lifecycle and keeps API-created records as clients by default', async () => {
    const plain = await api<{ id: string; lifecycle: string; becameClientAt: string | null }>(alice, 'POST', '/v1/clients', { name: `Plain ${stamp}` });
    assert.equal(plain.body.lifecycle, 'client');
    assert.ok(plain.body.becameClientAt);
    assert.equal((await api(alice, 'PATCH', `/v1/clients/${plain.body.id}`, { lifecycle: 'lead' })).status, 400);
  });
});

describe('offer workflow', () => {
  it('creates a deal with a next follow-up on a working day', async () => {
    const created = await api<Deal>(alice, 'POST', '/v1/deals', { clientId: prospectId, title: `Offer ${stamp}`, value: 24000 });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.clientLifecycle, 'prospect');
    assert.ok(created.body.nextFollowUp && isWeekday(created.body.nextFollowUp));
    dealId = created.body.id;
  });

  it('creates proposal v1 from a price list and template into the client room', async () => {
    assert.equal((await api(alice, 'POST', `/v1/deals/${dealId}/proposals`, {})).status, 400);
    const r = await api<Deal>(alice, 'POST', `/v1/deals/${dealId}/proposals`, { priceListId, templateId, clientRoomId: roomId });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.stage, 'proposal');
    assert.equal(r.body.proposals.length, 1);
    assert.equal(r.body.proposals[0].version, 1);
    assert.equal(r.body.proposals[0].status, 'draft');
    assert.equal(r.body.proposals[0].lineCount, 1);
    const res = await fetch(`${API_URL}/v1/nexus/client-rooms/${roomId}/documents/${r.body.proposals[0].documentId}/download`, { headers: { Authorization: `Bearer ${alice}` } });
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.match(html, new RegExp(`Prospect ${stamp}`));
    assert.match(html, /Empty shelves cost sales/);
    assert.match(html, /EUR 12,50/);
  });

  it('sends v1: fixes it, plans a follow-up 3 working days out and reports e-mail honestly', async () => {
    const deal = (await api<Deal>(alice, 'GET', `/v1/deals/${dealId}`)).body;
    const sent = await api<Deal & { sendResult: { followUpDate: string; emailedTo: string | null; emailError: string | null } }>(alice, 'POST', `/v1/deals/${dealId}/proposals/${deal.proposals[0].id}/send`, { email: true });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.stage, 'proposal_sent');
    assert.equal(sent.body.proposals[0].status, 'sent');
    assert.ok(isWeekday(sent.body.sendResult.followUpDate));
    assert.equal(sent.body.nextFollowUp, sent.body.sendResult.followUpDate);
    assert.ok(sent.body.sendResult.emailedTo || sent.body.sendResult.emailError, 'either e-mailed or an honest reason');
    assert.equal((await api(alice, 'POST', `/v1/deals/${dealId}/proposals/${deal.proposals[0].id}/send`, {})).status, 400);
  });

  it('a counter-offer moves the deal to negotiation; v2 keeps v1 in the history', async () => {
    const note = await api<Deal>(alice, 'POST', `/v1/deals/${dealId}/notes`, { kind: 'counter_offer', body: 'Client asks 10% off', amount: '21600' });
    assert.equal(note.status, 201, JSON.stringify(note.body));
    assert.equal(note.body.stage, 'contract_negotiation');
    const v2 = await api<Deal>(alice, 'POST', `/v1/deals/${dealId}/proposals`, { priceListId });
    assert.equal(v2.status, 201, JSON.stringify(v2.body));
    assert.deepEqual(v2.body.proposals.map((p) => [p.version, p.status]), [[2, 'draft'], [1, 'sent']]);
    const sent = await api<Deal>(alice, 'POST', `/v1/deals/${dealId}/proposals/${v2.body.proposals[0].id}/send`, { email: false });
    assert.equal(sent.body.stage, 'contract_negotiation');
    assert.deepEqual(sent.body.proposals.map((p) => [p.version, p.status]), [[2, 'sent'], [1, 'superseded']]);
  });

  it('counts open deals in the weighted pipeline only', async () => {
    const w = await api<{ weightedPipeline: string; openPipeline: string; pipelineByStage: { stage: string; winChance: number; weighted: string }[] }>(alice, 'GET', '/v1/financials/waterfall');
    assert.equal(w.status, 200, JSON.stringify(w.body));
    const neg = w.body.pipelineByStage.find((s) => s.stage === 'contract_negotiation');
    assert.equal(neg?.winChance, 60);
    assert.ok(Number(w.body.weightedPipeline) <= Number(w.body.openPipeline));
  });

  it('won: the prospect becomes a client with an agreement drafted for approval', async () => {
    const won = await api<Deal>(alice, 'POST', `/v1/deals/${dealId}/won`);
    assert.equal(won.status, 200, JSON.stringify(won.body));
    assert.equal(won.body.stage, 'won');
    assert.equal(won.body.clientLifecycle, 'client');
    assert.ok(won.body.agreementId);
    assert.equal(won.body.agreementStatus, 'pending_approval');
    assert.equal(won.body.proposals[0].status, 'accepted');
    assert.equal(won.body.nextFollowUp, null);
    const client = await api<{ client: { lifecycle: string; becameClientAt: string | null } }>(alice, 'GET', `/v1/clients/${prospectId}`);
    assert.equal(client.body.client.lifecycle, 'client');
    assert.ok(client.body.client.becameClientAt);
    const store = await api(alice, 'POST', '/stores', { storeCode: `PW${stamp}`.slice(0, 20), name: 'Won store', clientId: prospectId });
    assert.equal(store.status, 201, JSON.stringify(store.body));
    assert.equal((await api(alice, 'PATCH', `/v1/clients/${prospectId}`, { lifecycle: 'prospect' })).status, 400);
  });

  it('lost: closes a deal with a reason', async () => {
    const d = await api<Deal>(alice, 'POST', '/v1/deals', { clientId: prospectId, title: `Lost ${stamp}`, value: 1000 });
    const lost = await api<Deal>(alice, 'POST', `/v1/deals/${d.body.id}/lost`, { reason: 'Budget frozen' });
    assert.equal(lost.status, 200, JSON.stringify(lost.body));
    assert.equal(lost.body.stage, 'lost');
    assert.equal(lost.body.lostReason, 'Budget frozen');
  });

  it('the client opening the sent proposal (not staff) moves the deal to negotiation', async () => {
    const d = await api<Deal>(alice, 'POST', '/v1/deals', { clientId: prospectId, title: `Room offer ${stamp}`, value: 5000, clientRoomId: roomId });
    const p = await api<Deal>(alice, 'POST', `/v1/deals/${d.body.id}/proposals`, { templateId });
    assert.equal(p.status, 201, JSON.stringify(p.body));
    const sent = await api<Deal>(alice, 'POST', `/v1/deals/${d.body.id}/proposals/${p.body.proposals[0].id}/send`, { email: false });
    assert.equal(sent.body.stage, 'proposal_sent');
    const documentId = p.body.proposals[0].documentId;
    const staff = await api(alice, 'POST', '/v1/nexus/dsr-activities', { dsrId: roomId, stakeholderEmail: 'staff@freelance.eu', activityType: 'comment' });
    assert.equal(staff.status, 201, JSON.stringify(staff.body));
    assert.equal((await api<Deal>(alice, 'GET', `/v1/deals/${d.body.id}`)).body.stage, 'proposal_sent');
    const db = new pg.Client({ host: process.env.DB_HOST ?? 'localhost', port: Number(process.env.DB_PORT ?? 5432), user: process.env.DB_USER ?? 'symphony_user', password: process.env.DB_PASSWORD, database: process.env.DB_NAME ?? 'agera_symphony' });
    await db.connect();
    try {
      await db.query('BEGIN');
      await db.query(`SELECT set_config('app.current_tenant', $1, true), set_config('app.access_scope', 'external', true), set_config('app.current_client', $2, true)`, [ACME_TEST, prospectId]);
      await db.query(`INSERT INTO dsr_activities (tenant_id, dsr_id, stakeholder_email, activity_type, details) VALUES ($1, $2, 'buyer@prospect.example', 'view', $3)`, [ACME_TEST, roomId, JSON.stringify({ documentId, version: 1 })]);
      await db.query('COMMIT');
    } finally {
      await db.end();
    }
    const after = await api<Deal>(alice, 'GET', `/v1/deals/${d.body.id}`);
    assert.equal(after.body.stage, 'contract_negotiation');
    assert.equal(after.body.history[0].toStage, 'contract_negotiation');
  });

  it('keeps deals internal', async () => {
    assert.equal((await api(carol, 'POST', `/v1/deals/${dealId}/won`)).status, 403);
  });
});

describe('workspace win chances', () => {
  it('reads and validates win chances', async () => {
    const s = await api<{ winChances: Record<string, number> }>(alice, 'GET', '/v1/operations/settings');
    assert.equal(s.status, 200);
    assert.equal(s.body.winChances.lead_ingest, 10);
    assert.equal((await api(alice, 'PATCH', '/v1/operations/settings', { winChances: { proposal: 120 } })).status, 400);
  });
});
