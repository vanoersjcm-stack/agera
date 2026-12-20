/** Round 4: product brand/category lists and 3-point explanation, multi-day shared action-plan steps, agreement links. */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { api, getToken } from './helpers.ts';

const C1 = 'c1e00000-0000-4000-8000-000000000001';
const NEXT_YEAR = new Date().getFullYear() + 1;
interface Product { id: string; brand: string | null; category: string | null; whyNeeded: string | null; whereOperates: string | null; howWorks: string | null }
interface Step { id: string; title: string; ownerSide: string; startDate: string | null; dueDate: string | null; completed: boolean }

describe('round 4: products & prices, action plan, agreement links', () => {
  const run = Date.now();
  let alice: string;
  let carol: string;

  before(async () => {
    [alice, carol] = await Promise.all([getToken('alice', 'alice'), getToken('carol', 'carol')]);
  });

  it('stores and returns the 3-point explanation of a product', async () => {
    const created = await api<Product>(alice, 'POST', '/v1/field/products', {
      sku: `R4-${run}`, name: `Seat Nexus ${run}`, brand: 'Agera', category: 'Seat Nexus', unitPrice: 25,
      whyNeeded: 'One place for every client conversation', whereOperates: 'Nexus', howWorks: 'Per named user, billed monthly',
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.whyNeeded, 'One place for every client conversation');
    assert.equal(created.body.whereOperates, 'Nexus');
    assert.equal(created.body.category, 'Seat Nexus');
    const updated = await api<Product>(alice, 'PATCH', `/v1/field/products/${created.body.id}`, { howWorks: null });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.howWorks, null);
    assert.equal(updated.body.whyNeeded, 'One place for every client conversation', 'unchanged fields are kept');
    assert.equal((await api(alice, 'PATCH', `/v1/field/products/${created.body.id}`, { whyNeeded: 'x'.repeat(1001) })).status, 400);
    const list = await api<Product[]>(alice, 'GET', '/v1/field/products?includeInactive=true');
    assert.ok(list.body.some((p) => p.id === created.body.id && p.whereOperates === 'Nexus'));
  });

  it('lets HQ admins change the catalogue; account managers and field reps only read it', async () => {
    const [hannah, sam, fiona] = await Promise.all([getToken('hannah', 'hannah'), getToken('sam', 'sam'), getToken('fiona', 'fiona')]);
    const p = await api<Product>(hannah, 'POST', '/v1/field/products', { sku: `R4HQ-${run}`, name: `HQ product ${run}`, unitPrice: 5 });
    assert.equal(p.status, 201, JSON.stringify(p.body));
    assert.equal((await api(hannah, 'PATCH', `/v1/field/products/${p.body.id}`, { whyNeeded: 'HQ explains it' })).status, 200);
    for (const token of [sam, fiona]) {
      assert.equal((await api(token, 'GET', '/v1/field/products')).status, 200);
      assert.equal((await api(token, 'PATCH', `/v1/field/products/${p.body.id}`, { unitPrice: 1 })).status, 403);
      assert.equal((await api(token, 'POST', '/v1/field/products', { sku: `R4X-${run}`, name: 'Not allowed', unitPrice: 1 })).status, 403);
    }
  });

  it('plans multi-day steps for both parties, oldest first, editable afterwards', async () => {
    const room = await api<{ id: string }>(alice, 'POST', '/v1/dsrs', { clientId: C1, roomName: `R4 plan ${run}` });
    assert.equal(room.status, 201, JSON.stringify(room.body));
    const url = `/v1/nexus/client-rooms/${room.body.id}/milestones`;
    const late = await api<Step>(alice, 'POST', url, { title: 'Go live', ownerSide: 'internal', startDate: `${NEXT_YEAR}-03-01`, dueDate: `${NEXT_YEAR}-03-05` });
    assert.equal(late.status, 201, JSON.stringify(late.body));
    const shared = await api<Step>(alice, 'POST', url, { title: 'Workshop', ownerSide: 'both', startDate: `${NEXT_YEAR}-01-10`, dueDate: `${NEXT_YEAR}-01-12` });
    assert.equal(shared.status, 201, JSON.stringify(shared.body));
    assert.equal(shared.body.startDate, `${NEXT_YEAR}-01-10`);
    assert.equal(shared.body.ownerSide, 'both');
    assert.equal((await api(alice, 'POST', url, { title: 'Wrong way round', startDate: `${NEXT_YEAR}-02-10`, dueDate: `${NEXT_YEAR}-02-01` })).status, 400);
    assert.equal((await api(alice, 'POST', url, { title: 'Bad side', ownerSide: 'everyone' })).status, 400);

    const list = await api<Step[]>(alice, 'GET', url);
    assert.deepEqual(list.body.map((s) => s.title), ['Workshop', 'Go live'], 'oldest step on top');

    const edited = await api<Step>(alice, 'PATCH', `${url}/${shared.body.id}`, { title: 'Kick-off workshop', startDate: `${NEXT_YEAR}-01-09` });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal(edited.body.title, 'Kick-off workshop');
    assert.equal(edited.body.dueDate, `${NEXT_YEAR}-01-12`);
    assert.equal((await api(alice, 'PATCH', `${url}/${shared.body.id}`, { startDate: `${NEXT_YEAR}-01-20` })).status, 400, 'start after end');

    const ticked = await api<Step>(carol, 'PATCH', `${url}/${shared.body.id}`, { completed: true });
    assert.equal(ticked.status, 200, JSON.stringify(ticked.body));
    assert.equal(ticked.body.completed, true);
    assert.equal((await api(carol, 'PATCH', `${url}/${late.body.id}`, { completed: true })).status, 403);
  });

  it('accepts an agreement link without https:// and still refuses other schemes', async () => {
    const client = await api<{ id: string }>(alice, 'POST', '/v1/clients', { name: `R4 agreement ${run}` });
    const ok = await api<{ documentUrl: string }>(alice, 'POST', '/v1/agreements', { clientId: client.body.id, title: `R4 ${run}`, documentUrl: 'docs.example.com/r4.pdf' });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.documentUrl, 'https://docs.example.com/r4.pdf');
    assert.equal((await api(alice, 'POST', '/v1/agreements', { clientId: client.body.id, title: `R4b ${run}`, documentUrl: 'ftp://docs.example.com/r4.pdf' })).status, 400);
  });
});
