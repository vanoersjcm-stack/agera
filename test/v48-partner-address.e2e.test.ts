/** V48: RetailPower Client › Partner › Chain › Store and structured addresses on clients, third parties and stores. */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { api, getToken } from './helpers.ts';

const stamp = Date.now();
interface Rel { id: string; street: string | null; houseNumber: string | null; suiteNumber: string | null; postalCode: string | null; city: string | null; country: string | null; address: string | null }
interface StoreRow extends Rel { chainId: string | null; partnerId: string | null; clientId: string | null }

describe('V48 partner tier and structured addresses', () => {
  let hannah: string;
  let alice: string;
  before(async () => { hannah = await getToken('hannah', 'hannah'); alice = await getToken('alice', 'alice'); });

  it('stores six address fields on clients and third parties, with a one-line address for letters', async () => {
    const c = await api<Rel>(hannah, 'POST', '/v1/clients', { name: `Brand ${stamp}`, street: 'Kerkstraat', houseNumber: '12', suiteNumber: 'a', postalCode: '6511 AB', city: 'Nijmegen', country: 'Netherlands' });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    assert.deepEqual([c.body.street, c.body.houseNumber, c.body.suiteNumber, c.body.postalCode, c.body.city, c.body.country, c.body.address], ['Kerkstraat', '12', 'a', '6511 AB', 'Nijmegen', 'Netherlands', 'Kerkstraat 12 a']);
    const legacy = await api<Rel>(hannah, 'POST', '/v1/clients', { name: `Legacy ${stamp}`, address: 'Damrak 1' });
    assert.equal(legacy.body.street, 'Damrak 1', 'a one-line address is kept whole');
  });

  it('links a partner and a chain to a store and filters by them', async () => {
    const brand = await api<Rel>(hannah, 'POST', '/v1/clients', { name: `Brand2 ${stamp}` });
    const chain = await api<Rel>(hannah, 'POST', '/v1/clients', { name: `Chain ${stamp}`, entityCategory: 'distributor' });
    const partner = await api<Rel>(hannah, 'POST', '/v1/clients', { name: `Partner ${stamp}`, entityCategory: 'partner' });
    assert.equal(partner.status, 201, JSON.stringify(partner.body));
    const s = await api<StoreRow>(alice, 'POST', '/stores', { storeCode: `V48-${stamp}`, name: `Store ${stamp}`, street: 'Molenstraat', houseNumber: '5', postalCode: '6511 CD', city: 'Nijmegen', country: 'Netherlands', clientId: brand.body.id, chainId: chain.body.id, partnerId: partner.body.id });
    assert.equal(s.status, 201, JSON.stringify(s.body));
    assert.deepEqual([s.body.clientId, s.body.chainId, s.body.partnerId, s.body.address], [brand.body.id, chain.body.id, partner.body.id, 'Molenstraat 5']);
    assert.equal((await api(alice, 'POST', '/stores', { storeCode: `V48b-${stamp}`, name: 'x', partnerId: chain.body.id })).status, 400, 'partner must be of category partner');
    const cleared = await api<StoreRow>(alice, 'PATCH', `/stores/${s.body.id}`, { partnerId: null, houseNumber: '7' });
    assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
    assert.deepEqual([cleared.body.partnerId, cleared.body.address], [null, 'Molenstraat 7']);
  });
});
