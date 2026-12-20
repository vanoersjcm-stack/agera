import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { api, getToken } from './helpers.ts';

interface Deviation { lineId: string; modelId: string; planned: string; actual: string; deviationPercent: number; category: string }
interface PlanYear { modelId: string; year: number; revenue: string; costs: string; actualRevenue: string }

describe('round 3: plan deviations, plan years and key-account escalation', () => {
  const run = Date.now();
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};

  before(async () => {
    for (const u of ['alice', 'sam', 'tess', 'hannah', 'fiona']) {
      tokens[u] = await getToken(u, u);
      ids[u] = (await api<{ id: string }>(tokens[u], 'GET', '/users/me')).body.id;
    }
  });

  it('lists adverse deviations of approved plans with planned, actual and the real percentage', async () => {
    const model = await api<{ id: string }>(tokens.hannah, 'POST', '/v1/financials/models', { modelName: `Deviation plan ${run}`, fiscalYear: 2027, status: 'approved' });
    assert.equal(model.status, 201, JSON.stringify(model.body));
    const lines: Record<string, string> = {};
    for (const [key, category, period, planned, actual] of [
      ['small', 'revenue', '2027-Q1', '1000.00', '950.00'],
      ['mid', 'revenue', '2027-Q2', '1000.00', '820.00'],
      ['big', 'opex', '2027-Q3', '1000.00', '1400.00'],
      ['fine', 'revenue', '2027-Q4', '1000.00', '1100.00'],
    ]) {
      const line = await api<{ id: string }>(tokens.hannah, 'POST', `/v1/financials/models/${model.body.id}/line-items`, { category, periodCode: period, projectedAmount: planned, actualAmount: actual });
      assert.equal(line.status, 201, JSON.stringify(line.body));
      lines[key] = line.body.id;
    }
    const res = await api<Deviation[]>(tokens.hannah, 'GET', '/v1/financials/deviations');
    assert.equal(res.status, 200);
    const mine = new Map(res.body.filter((d) => d.modelId === model.body.id).map((d) => [d.lineId, d]));
    assert.equal(mine.get(lines.small)?.deviationPercent, 5);
    assert.equal(mine.get(lines.mid)?.deviationPercent, 18);
    assert.equal(mine.get(lines.big)?.deviationPercent, 40);
    assert.equal(mine.get(lines.big)?.planned, '1000.00');
    assert.equal(mine.get(lines.big)?.actual, '1400.00');
    assert.ok(!mine.has(lines.fine), 'revenue above plan is not an alert');

    const years = await api<PlanYear[]>(tokens.hannah, 'GET', '/v1/financials/plan-years?from=2025&to=2028');
    assert.equal(years.status, 200);
    const y = years.body.find((r) => r.modelId === model.body.id && r.year === 2027);
    assert.equal(y?.revenue, '3000.00');
    assert.equal(y?.costs, '1000.00');
    assert.equal(y?.actualRevenue, '2870.00');
    assert.equal((await api(tokens.hannah, 'GET', '/v1/financials/plan-years?from=2028&to=2025')).status, 400);
    assert.equal((await api(tokens.fiona, 'GET', '/v1/financials/deviations')).status, 403);
  });

  it('escalates high-severity issues on key accounts above the account manager', async () => {
    // alice is the account manager here: other test files change sam's and adam's team in parallel.
    assert.equal((await api(tokens.hannah, 'PATCH', `/users/${ids.alice}/profile`, { teamLeadId: ids.tess })).status, 200);
    const key = await api<{ id: string; isKeyAccount: boolean }>(tokens.hannah, 'POST', '/v1/clients', { name: `Key account ${run}`, accountManagerId: ids.alice, isKeyAccount: true });
    assert.equal(key.status, 201, JSON.stringify(key.body));
    assert.equal(key.body.isKeyAccount, true);
    const normal = await api<{ id: string }>(tokens.hannah, 'POST', '/v1/clients', { name: `Normal account ${run}`, accountManagerId: ids.alice });
    assert.equal((await api(tokens.hannah, 'POST', '/v1/clients', { name: `Bad ${run}`, isKeyAccount: 'yes' })).status, 400);

    type Exc = { id: string; executiveId: string | null; keyAccount: boolean };
    const high = await api<Exc>(tokens.hannah, 'POST', '/v1/exceptions', { title: `Key outage ${run}`, severity: 'high', clientId: key.body.id, ownerId: ids.alice });
    assert.equal(high.status, 201, JSON.stringify(high.body));
    assert.equal(high.body.executiveId, ids.tess, 'escalated to the team lead');
    const low = await api<Exc>(tokens.hannah, 'POST', '/v1/exceptions', { title: `Key minor ${run}`, severity: 'low', clientId: key.body.id, ownerId: ids.alice });
    assert.equal(low.body.executiveId, null);
    const other = await api<Exc>(tokens.hannah, 'POST', '/v1/exceptions', { title: `Normal outage ${run}`, severity: 'high', clientId: normal.body.id, ownerId: ids.alice });
    assert.equal(other.body.executiveId, null, 'no escalation without key account');

    const raised = await api<Exc>(tokens.hannah, 'PATCH', `/v1/exceptions/${low.body.id}`, { severity: 'high' });
    assert.equal(raised.status, 200, JSON.stringify(raised.body));
    assert.equal(raised.body.executiveId, ids.tess, 'raising severity escalates too');
    const listed = (await api<Exc[]>(tokens.hannah, 'GET', '/v1/exceptions')).body.find((e) => e.id === high.body.id);
    assert.equal(listed?.keyAccount, true);

    assert.equal((await api(tokens.hannah, 'PATCH', `/users/${ids.alice}/profile`, { teamLeadId: null })).status, 200);
    const hq = await api<Exc>(tokens.hannah, 'POST', '/v1/exceptions', { title: `Key no lead ${run}`, severity: 'high', clientId: key.body.id, ownerId: ids.alice });
    assert.ok(hq.body.executiveId && hq.body.executiveId !== ids.tess, 'without a team lead an HQ admin is the escalation owner');
  });
});
