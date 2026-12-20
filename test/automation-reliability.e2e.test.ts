/** Review A04–A07: delayed steps run as scheduled (versioned snapshot), paused automations cancel their steps, retries with back-off, dependency-aware health. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import pg from 'pg';
import { api, getToken, tierLock } from './helpers.ts';
import { utimesSync } from 'node:fs';

interface Run { id: string; status: string; attempts: number; lastError: string | null; automationVersion: number | null; runAt: string; detail: string | null }
interface Automation { id: string; version: number; active: boolean; runs?: Run[] }

let alice: string;
let tenantId: string;
let aliceId: string;
let db: pg.Client;
const stamp = Date.now();
const made: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function asTenant<T>(work: () => Promise<T>): Promise<T> {
  await db.query('BEGIN');
  try {
    await db.query("SELECT set_config('app.current_tenant', $1, true), set_config('app.access_scope', 'internal', true)", [tenantId]);
    const result = await work();
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}
const makeDue = (runId: string) => asTenant(() => db.query("UPDATE automation_runs SET run_at = NOW() - interval '1 second' WHERE id = $1", [runId]));
const runs = async (id: string) => (await api<Automation>(alice, 'GET', `/v1/automations/${id}`)).body.runs ?? [];

/** The backend picks up due steps every 30 s. */
async function until<T>(probe: () => Promise<T | undefined>, ms = 45000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await probe();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`timed out (${probe.toString().slice(0, 120)})`);
    await sleep(1000);
  }
}

/**
 * automations.e2e pauses every active automation of this tenant (which cancels scheduled steps), so these tests hold
 * its tier lock, refreshing it because the retry test runs longer than the lock's 60 s staleness limit.
 */
let unlock: () => void = () => undefined;
let keepAlive: NodeJS.Timeout | undefined;

before(async () => {
  alice = await getToken('alice', 'alice');
  tenantId = (await api<{ id: string }>(alice, 'GET', '/tenants/me')).body.id;
  aliceId = (await api<{ id: string }>(alice, 'GET', '/users/me')).body.id;
  db = new pg.Client({ host: process.env.DB_HOST ?? 'localhost', port: Number(process.env.DB_PORT ?? 5432), user: process.env.DB_USER ?? 'symphony_user', password: process.env.DB_PASSWORD, database: process.env.DB_NAME ?? 'agera_symphony' });
  await db.connect();
  unlock = await tierLock(tenantId);
  keepAlive = setInterval(() => { try { utimesSync(`/tmp/agera-tier-${tenantId}.lock`, new Date(), new Date()); } catch { /* released */ } }, 20_000);
});

after(async () => {
  clearInterval(keepAlive);
  unlock();
  for (const id of made) await api(alice, 'DELETE', `/v1/automations/${id}`);
  await db.end();
});

describe('automation reliability', () => {
  it('runs a delayed step as it was scheduled, even after the automation is edited', async () => {
    const step = (title: string) => [{ condition: { field: 'sku', op: 'contains', value: `SNAP${stamp}` }, action: 'notify_user', config: { userId: aliceId, title }, delayMinutes: 60 }];
    const a = await api<Automation>(alice, 'POST', '/v1/automations', { name: `Snapshot ${stamp}`, trigger: 'product.created', steps: step('first {{sku}}') });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    made.push(a.body.id);
    assert.equal(a.body.version, 1);
    await api(alice, 'POST', '/v1/field/products', { sku: `SNAP${stamp}-1`, name: 'Snapshot', unitPrice: 1 });
    // Every product.created event schedules the delayed step; its condition is checked when it runs. Other tests create products too.
    await until(async () => ((await runs(a.body.id)).some((r) => r.status === 'scheduled') ? true : undefined));
    const scheduled = (await runs(a.body.id)).filter((r) => r.status === 'scheduled');
    for (const r of scheduled) assert.equal(r.automationVersion, 1);

    const edited = await api<Automation>(alice, 'PATCH', `/v1/automations/${a.body.id}`, { steps: step('second {{sku}}') });
    assert.equal(edited.body.version, 2);
    for (const r of scheduled) await makeDue(r.id);
    const ids = new Set(scheduled.map((r) => r.id));
    const ran = await until(async () => {
      const now = (await runs(a.body.id)).filter((r) => ids.has(r.id));
      return now.every((r) => r.status !== 'scheduled') ? now : undefined;
    });
    assert.ok(ran.some((r) => r.status === 'done'), JSON.stringify(ran));
    const inbox = (await api<{ items: { title: string }[] }>(alice, 'GET', '/v1/notifications')).body.items.map((n) => n.title);
    assert.ok(inbox.includes(`first SNAP${stamp}-1`), inbox.slice(0, 5).join(' | '));
    assert.ok(!inbox.includes(`second SNAP${stamp}-1`));
  });

  it('cancels one scheduled step by hand, and all of them when the automation is paused', async () => {
    const id = made[0];
    await api(alice, 'POST', '/v1/field/products', { sku: `SNAP${stamp}-2`, name: 'Cancel me', unitPrice: 1 });
    const one = await until(async () => (await runs(id)).find((r) => r.status === 'scheduled' && r.automationVersion === 2));
    assert.equal((await api(alice, 'POST', `/v1/automations/${id}/runs/${one.id}/cancel`)).status, 204);
    assert.equal((await runs(id)).find((r) => r.id === one.id)?.status, 'cancelled');
    assert.equal((await api(alice, 'POST', `/v1/automations/${id}/runs/${one.id}/cancel`)).status, 409);
    assert.equal((await api(alice, 'POST', `/v1/automations/${id}/runs/${randomUUID()}/cancel`)).status, 404);

    await api(alice, 'POST', '/v1/field/products', { sku: `SNAP${stamp}-3`, name: 'Pause me', unitPrice: 1 });
    await until(async () => ((await runs(id)).some((r) => r.status === 'scheduled') ? true : undefined));
    const waiting = (await runs(id)).filter((r) => r.status === 'scheduled').map((r) => r.id);
    await api(alice, 'PATCH', `/v1/automations/${id}`, { active: false });
    const now = (await runs(id)).filter((r) => waiting.includes(r.id));
    assert.ok(now.length > 0 && now.every((r) => r.status === 'cancelled' && r.detail === 'Automation turned off'), JSON.stringify(now));
  });

  it('retries a failing step with back-off and marks it failed after 3 attempts', async () => {
    const a = await api<Automation>(alice, 'POST', '/v1/automations', { name: `Retry ${stamp}`, trigger: 'product.created', steps: [{ condition: { field: 'sku', op: 'contains', value: `NEVER${stamp}` }, action: 'notify_user', config: { userId: aliceId, title: 't' }, delayMinutes: 0 }] });
    made.push(a.body.id);
    // A step whose user no longer exists fails on every attempt.
    const broken = { condition: null, action: 'notify_user', config: { userId: randomUUID(), title: 'broken' }, delayMinutes: 0 };
    const [{ id: runId }] = (await asTenant(() =>
      db.query(
        `INSERT INTO automation_runs (tenant_id, automation_id, step_index, status, run_at, event, step, automation_version)
         VALUES ($1,$2,0,'scheduled', NOW() - interval '1 second', '{"details":{}}', $3::jsonb, 1) RETURNING id`,
        [tenantId, a.body.id, JSON.stringify(broken)],
      ),
    )).rows as { id: string }[];
    for (const attempt of [1, 2]) {
      const r = await until(async () => (await runs(a.body.id)).find((x) => x.id === runId && x.attempts === attempt));
      assert.equal(r.status, 'scheduled');
      assert.ok(r.lastError, 'last error kept');
      assert.ok(new Date(r.runAt).getTime() > Date.now(), 'next try is in the future');
      await makeDue(runId);
    }
    const final = await until(async () => (await runs(a.body.id)).find((x) => x.id === runId && x.status === 'failed'));
    assert.equal(final.attempts, 3);
    assert.match(final.detail ?? '', /Failed after 3 attempts/);
  });

  it('reports database, storage and login health', async () => {
    const h = await api<{ status: string; checks: Record<string, { status: string; ms: number }> }>(null, 'GET', '/health');
    assert.equal(h.status, 200);
    assert.equal(h.body.status, 'ok', JSON.stringify(h.body));
    for (const k of ['database', 'storage', 'auth']) assert.equal(h.body.checks[k].status, 'ok', k);
  });
});
