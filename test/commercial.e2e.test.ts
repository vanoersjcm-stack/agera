/** Wave 4 (audit G22/G15): client price lists with quantity tiers, and document templates rendered into client rooms. */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { api, getToken } from './helpers.ts';

let alice: string;
let carol: string;
let clientId: string;
let storeId: string;
let productId: string;
let roomId: string;
const stamp = Date.now();

before(async () => {
  [alice, carol] = await Promise.all([getToken('alice', 'alice'), getToken('carol', 'carol')]);
  const client = await api<{ id: string }>(alice, 'POST', '/v1/clients', { name: `Pricing ${stamp}` });
  assert.equal(client.status, 201, JSON.stringify(client.body));
  clientId = client.body.id;
  storeId = (await api<{ id: string }>(alice, 'POST', '/stores', { storeCode: `PL${stamp}`.slice(0, 20), name: `Price store ${stamp}`, clientId })).body.id;
  productId = (await api<{ id: string }>(alice, 'POST', '/v1/field/products', { sku: `PL-${stamp}`, name: 'Water 1L', unitPrice: 1 })).body.id;
  const room = await api<{ id: string }>(alice, 'POST', '/v1/dsrs', { clientId, roomName: `Templates ${stamp}` });
  assert.equal(room.status, 201, JSON.stringify(room.body));
  roomId = room.body.id;
});

describe('/v1/price-lists', () => {
  it('applies the client price list with quantity tiers to field orders', async () => {
    const list = await api<{ id: string; itemCount: number; items: unknown[] }>(alice, 'POST', '/v1/price-lists', {
      name: `Contract ${stamp}`,
      clientId,
      items: [{ productId, unitPrice: 0.95 }, { productId, unitPrice: 0.8, minQuantity: 10 }],
    });
    assert.equal(list.status, 201, JSON.stringify(list.body));
    assert.equal(list.body.items.length, 2);
    const order = async (quantity: number) =>
      (await api<{ lines: { unitPrice: string }[] }>(alice, 'POST', '/v1/field/orders', { storeId, lines: [{ productId, quantity }] })).body.lines[0].unitPrice;
    assert.equal(await order(2), '0.95');
    assert.equal(await order(12), '0.80');
    await api(alice, 'PATCH', `/v1/price-lists/${list.body.id}`, { active: false });
    assert.equal(await order(12), '1.00');
    assert.equal((await api(alice, 'POST', '/v1/price-lists', { name: 'Dup', items: [{ productId, unitPrice: 1 }, { productId, unitPrice: 2 }] })).status, 400);
    assert.equal((await api(alice, 'POST', '/v1/price-lists', { name: 'Bad dates', validFrom: '2026-02-01', validTo: '2026-01-01' })).status, 400);
    assert.ok((await api<{ id: string }[]>(alice, 'GET', `/v1/price-lists?clientId=${clientId}`)).body.some((l) => l.id === list.body.id));
    assert.equal((await api(carol, 'GET', '/v1/price-lists')).status, 403);
  });
});

describe('/v1/price-lists commercial columns (HUR-11)', () => {
  it('stores the commercial columns per line and refuses third parties as the client', async () => {
    const line = { productId, unitPrice: 49.5, minQuantity: 1, commercialModel: 'saas_subscription', targetSuite: 'Symphony', unit: 'user', billingFrequency: 'monthly', vatRate: 21, validFrom: '2027-01-01', description: 'Seat' };
    const list = await api<{ id: string; items: Record<string, unknown>[] }>(alice, 'POST', '/v1/price-lists', { name: `HUR-11 ${Date.now()}`, clientId, items: [line] });
    assert.equal(list.status, 201);
    const item = list.body.items[0];
    assert.deepEqual([item.commercialModel, item.targetSuite, item.unit, item.billingFrequency, Number(item.vatRate), item.validFrom, item.description], ['saas_subscription', 'Symphony', 'user', 'monthly', 21, '2027-01-01', 'Seat']);
    assert.equal((await api(alice, 'POST', '/v1/price-lists', { name: 'Bad model', items: [{ ...line, commercialModel: 'lease' }] })).status, 400);
    assert.equal((await api(alice, 'POST', '/v1/price-lists', { name: 'Bad VAT', items: [{ ...line, vatRate: 120 }] })).status, 400);
    const bank = await api<{ id: string }>(alice, 'POST', '/v1/clients', { name: `HUR-11 bank ${Date.now()}`, entityCategory: 'bank' });
    assert.equal(bank.status, 201);
    assert.equal((await api(alice, 'POST', '/v1/price-lists', { name: 'Third party', clientId: bank.body.id, items: [] })).status, 400);
  });
});

describe('/v1/price-lists import with SKUs not in the catalogue', () => {
  it('adds an unknown SKU to the catalogue once and reuses an existing SKU', async () => {
    const list = await api<{ id: string }>(alice, 'POST', '/v1/price-lists', { name: `Import ${stamp}`, clientId: null, items: [] });
    assert.equal(list.status, 201, JSON.stringify(list.body));
    const sku = `NEW-${stamp}`;
    const r = await api<{ items: { productId: string; sku: string; productName: string; unitPrice: string; minQuantity: number }[] }>(alice, 'PATCH', `/v1/price-lists/${list.body.id}`, {
      items: [{ sku, productName: 'Agera Symphony seat', unitPrice: 49.5, vatRate: 21 }, { sku, productName: 'Agera Symphony seat', unitPrice: 45, minQuantity: 10 }, { productId, unitPrice: 0.9 }],
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.items.length, 3);
    const added = r.body.items.filter((i) => i.sku === sku);
    assert.equal(new Set(added.map((i) => i.productId)).size, 1);
    const catalogue = (await api<{ sku: string; name: string; unitPrice: string }[]>(alice, 'GET', '/v1/field/products?includeInactive=true')).body.filter((p) => p.sku === sku);
    assert.deepEqual(catalogue.map((p) => [p.name, p.unitPrice]), [['Agera Symphony seat', '49.50']]);
    const again = await api<{ items: { productId: string }[] }>(alice, 'PATCH', `/v1/price-lists/${list.body.id}`, { items: [{ sku: sku.toLowerCase(), productName: 'Other name', unitPrice: 40 }] });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.items[0].productId, added[0].productId);
    assert.equal((await api(alice, 'PATCH', `/v1/price-lists/${list.body.id}`, { items: [{ sku: 'X' }] })).status, 400);
  });
});

describe('/v1/document-templates', () => {
  it('renders placeholders and stores the result as a room document', async () => {
    const tpl = await api<{ id: string }>(alice, 'POST', '/v1/document-templates', { name: `Proposal ${stamp}`, kind: 'proposal', body: 'Dear {{client.name}},\nRoom: {{room.name}}\nVAT: {{client.vat}}' });
    assert.equal(tpl.status, 201, JSON.stringify(tpl.body));
    const listed = await api<{ placeholders: string[]; items: { id: string }[] }>(alice, 'GET', '/v1/document-templates');
    assert.ok(listed.body.placeholders.includes('client.name'));
    assert.ok(listed.body.items.some((t) => t.id === tpl.body.id));
    const preview = await api<{ text: string; missing: string[] }>(alice, 'POST', `/v1/document-templates/${tpl.body.id}/render`, { roomId });
    assert.equal(preview.status, 201, JSON.stringify(preview.body));
    assert.match(preview.body.text, new RegExp(`Dear Pricing ${stamp},`));
    assert.match(preview.body.text, new RegExp(`Room: Templates ${stamp}`));
    assert.deepEqual(preview.body.missing, ['client.vat']);
    const byClient = await api<{ text: string; missing: string[] }>(alice, 'POST', `/v1/document-templates/${tpl.body.id}/render`, { clientId });
    assert.equal(byClient.status, 201, JSON.stringify(byClient.body));
    assert.match(byClient.body.text, new RegExp(`Dear Pricing ${stamp},`));
    assert.deepEqual(byClient.body.missing.sort(), ['client.vat', 'room.name']);
    const blank = await api<{ text: string }>(alice, 'POST', `/v1/document-templates/${tpl.body.id}/render`, {});
    assert.match(blank.body.text, /Dear \[client\.name\],/);
    assert.equal((await api(alice, 'POST', `/v1/document-templates/${tpl.body.id}/render`, { clientId: '00000000-0000-4000-8000-000000000000' })).status, 404);
    const doc = await api<{ id: string; title: string; currentVersion: number }>(alice, 'POST', `/v1/nexus/client-rooms/${roomId}/documents/from-template`, { templateId: tpl.body.id });
    assert.equal(doc.status, 201, JSON.stringify(doc.body));
    assert.equal(doc.body.title, `Proposal ${stamp}`);
    assert.equal((await api(alice, 'POST', '/v1/document-templates', { name: 'x', kind: 'poem', body: 'y' })).status, 400);
    assert.equal((await api(carol, 'GET', '/v1/document-templates')).status, 403);
  });
});
