import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { api, getToken } from './helpers.ts';

const UNKNOWN = '00000000-0000-4000-8000-000000000000';

describe('job roles (sec-2)', () => {
  let field: string;
  let manager: string;
  let hq: string;
  let viewer: string;

  before(async () => {
    [field, manager, hq, viewer] = await Promise.all(['fiona', 'adam', 'hannah', 'victor'].map((u) => getToken(u, u)));
  });

  it('FIELD_REPRESENTATIVE works in RetailPower only', async () => {
    for (const path of ['/stores', '/v1/operations/crew', '/v1/operations/shifts/mine/open', '/v1/operations/rma', '/v1/clients', '/v1/notifications']) {
      assert.equal((await api(field, 'GET', path)).status, 200, path);
    }
    for (const path of ['/v1/invoices', '/v1/governance/credit-holds', '/audit-logs', '/audit-logs/verify', '/v1/automations', '/v1/reports/kpis', '/v1/deals', '/v1/agreements', '/v1/financials/models', '/v1/surveys', '/v1/approvals']) {
      assert.equal((await api(field, 'GET', path)).status, 403, path);
    }
    assert.equal((await api(field, 'POST', '/v1/clients', { name: 'Not allowed' })).status, 403);
  });

  it('FIELD_REPRESENTATIVE cannot do coordinator actions', async () => {
    assert.equal((await api(field, 'PATCH', `/v1/operations/shifts/${UNKNOWN}/validation`, { status: 'approved' })).status, 403);
    assert.equal((await api(field, 'GET', '/v1/operations/shifts/export.csv')).status, 403);
    assert.equal((await api(field, 'PATCH', `/v1/operations/rma/${UNKNOWN}/status`, { status: 'approved' })).status, 403);
  });

  it('ACCOUNT_MANAGER works in Nexus but not in Symphony admin', async () => {
    for (const path of ['/v1/clients', '/v1/deals', '/v1/agreements', '/v1/surveys', '/stores', '/v1/invoices']) {
      assert.equal((await api(manager, 'GET', path)).status, 200, path);
    }
    for (const path of ['/audit-logs', '/audit-logs/verify', '/v1/governance/credit-holds', '/users/accounts', '/v1/automations', '/v1/idms/retention-policies']) {
      assert.equal((await api(manager, 'GET', path)).status, 403, path);
    }
    assert.equal((await api(manager, 'POST', '/v1/governance/credit-holds', { scope: 'tenant', reason: 'x' })).status, 403);
    assert.equal((await api(manager, 'POST', '/v1/invoices', {})).status, 403);
    assert.equal((await api(manager, 'POST', '/v1/automations', {})).status, 403);
    assert.equal((await api(manager, 'POST', '/v1/operations/rma', {})).status, 403);
  });

  it('ACCOUNT_MANAGER views financial plans but cannot send them for approval, approve them or move their lifecycle', async () => {
    const client = await api<{ id: string }>(manager, 'POST', '/v1/clients', { name: `Plan client ${Date.now()}` });
    assert.equal(client.status, 201, JSON.stringify(client.body));
    const plan = await api<{ id: string }>(hq, 'POST', '/v1/financials/models', { modelName: `HQ plan ${Date.now()}`, fiscalYear: 2027, metadata: { clientId: client.body.id } });
    assert.equal(plan.status, 201, JSON.stringify(plan.body));
    assert.equal((await api(manager, 'GET', `/v1/financials/models/${plan.body.id}`)).status, 200);
    const company = await api<{ id: string }>(hq, 'POST', '/v1/financials/models', { modelName: `Company plan ${Date.now()}`, fiscalYear: 2027 });
    assert.equal((await api(manager, 'GET', `/v1/financials/models/${company.body.id}`)).status, 404, 'company-wide plans are not visible to account managers');
    const managerId = (await api<{ id: string }>(manager, 'GET', '/users/me')).body.id;
    assert.equal((await api(manager, 'POST', '/v1/approvals', { entityType: 'financial_plan', entityId: plan.body.id, approverIds: [managerId] })).status, 403);
    assert.equal((await api(manager, 'POST', `/v1/idms/financial_models/${plan.body.id}/transition`, { to: 'IN_REVIEW' })).status, 403);
    const request = await api<{ id: string }>(hq, 'POST', '/v1/approvals', { entityType: 'financial_plan', entityId: plan.body.id, approverIds: [managerId] });
    assert.equal(request.status, 201, JSON.stringify(request.body));
    assert.equal((await api(manager, 'POST', `/v1/approvals/${request.body.id}/decision`, { decision: 'approved' })).status, 403);
    assert.equal((await api(hq, 'POST', `/v1/approvals/${request.body.id}/cancel`)).status < 300, true);
  });

  it('HQ_ADMIN runs Symphony, manages relations, reads the rest of Nexus and signs off RetailPower operations', async () => {
    for (const path of ['/audit-logs', '/v1/governance/credit-holds', '/users/accounts', '/v1/deals', '/stores']) {
      assert.equal((await api(hq, 'GET', path)).status, 200, path);
    }
    assert.equal((await api(hq, 'POST', '/v1/clients', { name: `HQ relation ${Date.now()}`, entityCategory: 'bank' })).status, 201, 'HQ admins manage third parties');
    assert.equal((await api(hq, 'POST', '/v1/deals', { title: 'Not allowed' })).status, 403);
    assert.notEqual((await api(hq, 'PATCH', `/v1/operations/shifts/${UNKNOWN}/validation`, { status: 'approved' })).status, 403);
    assert.equal((await api(hq, 'GET', '/tenants')).status, 403);
    assert.equal((await api(hq, 'GET', '/api-keys')).status, 200, 'integrations are readable');
    assert.equal((await api(hq, 'POST', '/api-keys', { name: 'x' })).status, 403);
  });

  it('CLIENT_VIEWER only reaches the client portal', async () => {
    for (const path of ['/v1/clients', '/v1/deals', '/stores', '/v1/invoices', '/audit-logs', '/v1/operations/crew', '/users/accounts']) {
      assert.equal((await api(viewer, 'GET', path)).status, 403, path);
    }
    assert.equal((await api(viewer, 'GET', '/v1/portal/surveys')).status, 200);
  });

  it('the audit chain verifies after the refusals were logged', async () => {
    const res = await api<{ intact: boolean }>(hq, 'GET', '/audit-logs/verify');
    assert.equal(res.status, 200);
    assert.equal(res.body.intact, true);
  });
});
