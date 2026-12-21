import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { api, getToken, teamLeadLock } from './helpers.ts';

interface ClientRow { id: string; name: string; accountManagerId: string | null; sharedAccountManagers: { id: string }[] }

describe('sales portfolios: account managers, team leads and field reps see only their own records', () => {
  const run = Date.now();
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const clients: Record<string, string> = {};

  const visibleClients = async (who: string) => new Set((await api<ClientRow[]>(tokens[who], 'GET', '/v1/clients')).body.map((c) => c.id));

  let release: (() => void) | undefined;
  after(() => release?.());

  before(async () => {
    release = await teamLeadLock();
    for (const u of ['adam', 'sam', 'tess', 'hannah', 'fiona', 'alice']) {
      tokens[u] = await getToken(u, u);
      ids[u] = (await api<{ id: string }>(tokens[u], 'GET', '/users/me')).body.id;
    }
    // sam starts outside any team
    await api(tokens.hannah, 'PATCH', `/users/${ids.sam}/profile`, { teamLeadId: null });
    for (const [key, manager, shared] of [['adam', ids.adam, []], ['sam', ids.sam, []], ['open', null, []], ['shared', ids.sam, [ids.adam]]] as const) {
      const created = await api<ClientRow>(tokens.hannah, 'POST', '/v1/clients', { name: `Portfolio ${key} ${run}`, accountManagerId: manager, sharedAccountManagerIds: shared });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      clients[key] = created.body.id;
    }
  });

  it('an account manager sees own, shared and unassigned clients, not a colleague\'s', async () => {
    const adam = await visibleClients('adam');
    assert.ok(adam.has(clients.adam) && adam.has(clients.shared) && adam.has(clients.open));
    assert.ok(!adam.has(clients.sam));
    assert.equal((await api(tokens.adam, 'GET', `/v1/clients/${clients.sam}`)).status, 404);
    assert.equal((await api(tokens.adam, 'PATCH', `/v1/clients/${clients.sam}`, { phone: '0201234567' })).status, 404);
    const hits = (await api<{ id: string }[]>(tokens.adam, 'GET', `/search?q=${encodeURIComponent(`Portfolio sam ${run}`)}&limit=20`)).body;
    assert.ok(!hits.some((h) => h.id === clients.sam), 'search must not reveal a colleague\'s client');
  });

  it('records linked to a hidden client are hidden too', async () => {
    const contact = await api<{ id: string }>(tokens.sam, 'POST', `/v1/clients/${clients.sam}/contacts`, { firstName: 'Hidden', lastName: `Contact ${run}` });
    assert.equal(contact.status, 201, JSON.stringify(contact.body));
    const own = await api<{ id: string }>(tokens.adam, 'POST', `/v1/clients/${clients.adam}/contacts`, { firstName: 'Visible', lastName: `Contact ${run}` });
    assert.equal(own.status, 201);
    const record = await api<{ contacts: { id: string }[] }>(tokens.adam, 'GET', `/v1/clients/${clients.adam}`);
    assert.ok(record.body.contacts.some((c) => c.id === own.body.id));
    const hits = (await api<{ id: string }[]>(tokens.adam, 'GET', `/search?q=${encodeURIComponent(`Contact ${run}`)}&limit=20`)).body;
    assert.ok(!hits.some((h) => h.id === contact.body.id));
  });

  it('a new client of an account manager is assigned to them', async () => {
    const created = await api<ClientRow>(tokens.adam, 'POST', '/v1/clients', { name: `Portfolio adam-own ${run}` });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.accountManagerId, ids.adam);
  });

  it('a team lead sees the clients of their team, not of other account managers', async () => {
    let tess = await visibleClients('tess');
    assert.ok(tess.has(clients.open) && !tess.has(clients.sam) && !tess.has(clients.adam));
    assert.equal((await api(tokens.hannah, 'PATCH', `/users/${ids.sam}/profile`, { teamLeadId: ids.tess })).status, 200);
    tess = await visibleClients('tess');
    assert.ok(tess.has(clients.sam) && tess.has(clients.shared) && tess.has(clients.open));
    assert.ok(!tess.has(clients.adam));
    await api(tokens.hannah, 'PATCH', `/users/${ids.sam}/profile`, { teamLeadId: null });
  });

  it('only a sales team lead can lead a team', async () => {
    assert.equal((await api(tokens.hannah, 'PATCH', `/users/${ids.sam}/profile`, { teamLeadId: ids.adam })).status, 400);
  });

  it('HQ sees every client and assigns them in bulk; account managers cannot', async () => {
    const hq = await visibleClients('hannah');
    for (const id of Object.values(clients)) assert.ok(hq.has(id));
    assert.equal((await api(tokens.adam, 'POST', '/v1/clients/assign', { clientIds: [clients.open], accountManagerId: ids.adam })).status, 403);
    const assigned = await api<{ updated: number }>(tokens.hannah, 'POST', '/v1/clients/assign', { clientIds: [clients.open], accountManagerId: ids.sam, sharedAccountManagerIds: [] });
    assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
    assert.equal(assigned.body.updated, 1);
    assert.ok(!(await visibleClients('adam')).has(clients.open), 'an assigned client is no longer visible to other account managers');
  });

  it('a field rep sees only stores they visit', async () => {
    const mine = await api<{ id: string }>(tokens.alice, 'POST', '/stores', { storeCode: `0000-PF-A-${run}`, name: 'Rep store' });
    const other = await api<{ id: string }>(tokens.alice, 'POST', '/stores', { storeCode: `0000-PF-B-${run}`, name: 'Other store' });
    assert.equal(mine.status, 201, JSON.stringify(mine.body));
    const visit = await api<{ id: string }>(tokens.alice, 'POST', '/visits', { storeId: mine.body.id, fieldRepId: ids.fiona, visitDate: new Date(Date.now() + 86400000).toISOString() });
    assert.equal(visit.status, 201, JSON.stringify(visit.body));
    const otherVisit = await api<{ id: string }>(tokens.alice, 'POST', '/visits', { storeId: other.body.id, visitDate: new Date(Date.now() + 86400000).toISOString() });
    assert.equal(otherVisit.status, 201);
    const stores = (await api<{ items: { id: string }[] }>(tokens.fiona, 'GET', '/stores?limit=100')).body.items.map((s) => s.id);
    assert.ok(stores.includes(mine.body.id));
    assert.ok(!stores.includes(other.body.id));
    const visits = (await api<{ items: { id: string }[] }>(tokens.fiona, 'GET', '/visits?limit=100')).body.items?.map((v) => v.id) ?? [];
    assert.ok(!visits.includes(otherVisit.body.id));
    const hq = (await api<{ items: { id: string }[] }>(tokens.hannah, 'GET', '/stores?limit=100')).body.items.map((s) => s.id);
    assert.ok(hq.includes(other.body.id));
  });
});
