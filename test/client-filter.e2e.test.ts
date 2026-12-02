/** The client pill narrows overview figures: P&L and alerts accept a clientId. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, describe, it } from 'node:test';
import { api, getToken } from './helpers.ts';

describe('client filter on overview figures', () => {
  let hq: string;
  before(async () => { hq = await getToken('hannah', 'hannah'); });

  it('P&L for an unknown client has no plan lines', async () => {
    const r = await api<{ totals: unknown[] }>(hq, 'GET', `/v1/financials/pnl?clientId=${randomUUID()}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.totals, []);
    assert.equal((await api(hq, 'GET', '/v1/financials/pnl?clientId=nope')).status, 400);
  });

  it('alerts for an unknown client are empty and a subset of all alerts', async () => {
    const all = await api<{ anomalies: unknown[] }>(hq, 'GET', '/v1/nexus/anomalies');
    const none = await api<{ anomalies: unknown[] }>(hq, 'GET', `/v1/nexus/anomalies?clientId=${randomUUID()}`);
    assert.equal(all.status, 200);
    assert.equal(none.status, 200, JSON.stringify(none.body));
    assert.deepEqual(none.body.anomalies, []);
    assert.equal((await api(hq, 'GET', '/v1/nexus/anomalies?clientId=nope')).status, 400);
  });
});
