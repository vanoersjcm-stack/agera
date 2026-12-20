/** Round 5: scheduling models, hours & travel rule, crew dispatch fields, store e-mail and sector presets / module switches. */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { api, getToken, setupUsers } from './helpers.ts';

const base = '/v1/operations';
const stamp = Date.now();

let hq: string;
let hqId: string;
let alice: string;
let bob: string;
let fiona: string;
let bobId: string;
let storeId: string;

before(async () => {
  const users = await setupUsers();
  hq = users.tenantA.token;
  hqId = users.tenantA.profile.id;
  [alice, bob, fiona] = await Promise.all([getToken('alice', 'alice'), getToken('bob', 'bob'), getToken('fiona', 'fiona')]);
  bobId = (await api<{ id: string }>(bob, 'GET', '/users/me')).body.id;
  const store = await api<{ id: string }>(alice, 'POST', '/stores', { storeCode: `R5${stamp}`.slice(0, 20), name: `R5 store ${stamp}`, email: 'filiaal@example.nl' });
  assert.equal(store.status, 201, JSON.stringify(store.body));
  storeId = store.body.id;
});

after(async () => {
  await api(hq, 'PATCH', `${base}/settings`, {
    sectorPreset: 'retail', disabledModules: [], billHomeToFirst: false, billInterStore: true, billLastToHome: false, homeLegMinutes: 30, paidLunch: false, lunchMinutes: 30, roundCapacity: 12, dedicatedCapacity: 2,
  });
});

describe('workspace setup', () => {
  it('only HQ changes the setup, and values are validated', async () => {
    assert.equal((await api(fiona, 'PATCH', `${base}/settings`, { sectorPreset: 'b2b' })).status, 403);
    assert.equal((await api(hq, 'PATCH', `${base}/settings`, { sectorPreset: 'shipping' })).status, 400);
    assert.equal((await api(hq, 'PATCH', `${base}/settings`, { disabledModules: ['payroll'] })).status, 400);
    assert.equal((await api(hq, 'PATCH', `${base}/settings`, { homeLegMinutes: 500 })).status, 400);
    const saved = await api<{ sectorPreset: string; disabledModules: string[] }>(hq, 'PATCH', `${base}/settings`, { sectorPreset: 'cleaning', disabledModules: ['rma', 'fleet', 'rma'] });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.sectorPreset, 'cleaning');
    assert.deepEqual(saved.body.disabledModules.sort(), ['fleet', 'rma']);
    assert.equal((await api<{ sectorPreset: string }>(fiona, 'GET', `${base}/settings`)).body.sectorPreset !== undefined, true);
  });

  it('a turned-off module refuses changes but stays readable', async () => {
    await api(hq, 'PATCH', `${base}/settings`, { disabledModules: ['rma'] });
    const refused = await api<{ message: string }>(hq, 'POST', `${base}/rma`, {});
    assert.equal(refused.status, 403);
    assert.match(refused.body.message, /turned off/);
    assert.equal((await api(hq, 'POST', `${base}/stock-claims`, {})).status, 403);
    assert.equal((await api(hq, 'GET', `${base}/rma`)).status, 200);
    await api(hq, 'PATCH', `${base}/settings`, { disabledModules: [] });
    assert.equal((await api(hq, 'POST', `${base}/rma`, {})).status, 400, 'back on: normal validation');
  });

  it('turns planograms off as a module and sets the agenda capacity per organisation', async () => {
    assert.equal((await api(hq, 'PATCH', `${base}/settings`, { roundCapacity: 0 })).status, 400);
    assert.equal((await api(hq, 'PATCH', `${base}/settings`, { dedicatedCapacity: 11 })).status, 400);
    const saved = await api<{ disabledModules: string[]; roundCapacity: number; dedicatedCapacity: number }>(hq, 'PATCH', `${base}/settings`, {
      disabledModules: ['planograms'], roundCapacity: 10, dedicatedCapacity: 3,
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual([saved.body.disabledModules, saved.body.roundCapacity, saved.body.dedicatedCapacity], [['planograms'], 10, 3]);
    const refused = await api<{ message: string }>(hq, 'POST', '/v1/field/planograms', { name: 'Off' });
    assert.equal(refused.status, 403);
    assert.match(refused.body.message, /Planograms is turned off/);
    assert.equal((await api(hq, 'GET', '/v1/field/planograms')).status, 200, 'existing planograms stay readable');
    await api(hq, 'PATCH', `${base}/settings`, { disabledModules: [], roundCapacity: 12, dedicatedCapacity: 2 });
  });
});

describe('billable hours & travel rule', () => {
  it('counts on-site time, inter-store travel and home legs, and deducts an unpaid lunch', async () => {
    await api(hq, 'PATCH', `${base}/settings`, { billHomeToFirst: true, billInterStore: true, billLastToHome: true, homeLegMinutes: 20, paidLunch: false, lunchMinutes: 30 });
    const day = new Date(Date.UTC(2001, 0, 1) + (stamp % 7000) * 86_400_000).toISOString().slice(0, 10);
    for (const [from, to] of [['08:00', '10:00'], ['10:30', '12:30'], ['13:00', '15:00']]) {
      const r = await api(hq, 'POST', `${base}/shifts`, { userId: hqId, clockInAt: `${day}T${from}:00Z`, clockOutAt: `${day}T${to}:00Z` });
      assert.equal(r.status, 201, JSON.stringify(r.body));
    }
    const range = `from=${day}T00:00:00Z&to=${day}T23:59:00Z`;
    type Day = { userId: string; stops: number; onSiteMinutes: number; interStoreMinutes: number; homeLegMinutes: number; lunchDeductedMinutes: number; billableMinutes: number; pendingShifts: number };
    const find = async () => (await api<Day[]>(hq, 'GET', `${base}/hours/billable?${range}`)).body.find((d) => d.userId === hqId);
    const d = await find();
    assert.ok(d);
    assert.deepEqual(
      [d.stops, d.onSiteMinutes, d.interStoreMinutes, d.homeLegMinutes, d.lunchDeductedMinutes, d.billableMinutes, d.pendingShifts],
      [3, 360, 60, 40, 30, 430, 3],
    );
    await api(hq, 'PATCH', `${base}/settings`, { billHomeToFirst: false, billInterStore: false, billLastToHome: false, paidLunch: true });
    assert.equal((await find())?.billableMinutes, 360);
    assert.equal((await api(fiona, 'GET', `${base}/hours/billable?${range}`)).status, 403);
  });
});

describe('scheduling models', () => {
  it('plans a round stop with a time window and a dedicated visit with a duration', async () => {
    const today = new Date();
    today.setHours(9, 0, 0, 0);
    const round = await api<{ id: string; visitModel: string; windowStart: string; windowEnd: string }>(bob, 'POST', '/visits', {
      storeId, visitDate: today.toISOString(), windowStart: '09:00', windowEnd: '10:30',
    });
    assert.equal(round.status, 201, JSON.stringify(round.body));
    assert.deepEqual([round.body.visitModel, round.body.windowStart, round.body.windowEnd], ['round', '09:00', '10:30']);
    const dedicated = await api<{ visitModel: string; plannedMinutes: number; windowStart: null }>(bob, 'POST', '/visits', {
      storeId, visitDate: today.toISOString(), visitModel: 'dedicated', plannedMinutes: 480,
    });
    assert.equal(dedicated.status, 201, JSON.stringify(dedicated.body));
    assert.deepEqual([dedicated.body.visitModel, dedicated.body.plannedMinutes, dedicated.body.windowStart], ['dedicated', 480, null]);
    for (const bad of [{ visitModel: 'weekly' }, { windowStart: '9h' , windowEnd: '10:00' }, { windowStart: '11:00', windowEnd: '10:00' }, { windowStart: '09:00' }, { plannedMinutes: 1 }]) {
      assert.equal((await api(bob, 'POST', '/visits', { storeId, visitDate: today.toISOString(), ...bad })).status, 400, JSON.stringify(bad));
    }
    assert.equal((await api(bob, 'PATCH', `/visits/${round.body.id}`, { windowStart: '11:00' })).status, 400, 'start after end');
    const moved = await api<{ windowStart: string }>(bob, 'PATCH', `/visits/${round.body.id}`, { windowStart: '08:30' });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal(moved.body.windowStart, '08:30');

    const stops = (await api<{ id: string; storeName: string; windowStart: string | null; clockedOut: boolean }[]>(bob, 'GET', `${base}/shifts/mine/round`)).body;
    const mine = stops.filter((s) => s.storeName === `R5 store ${stamp}`);
    assert.equal(mine.length, 2);
    assert.equal(mine[0].id, round.body.id, 'time-window stops first, in route order');
    assert.equal(mine[0].clockedOut, false);
  });
});

describe('crew dispatch fields', () => {
  it('validates languages (max 3 of 8), NL region and stores gender, residence and driving licence', async () => {
    let crew = (await api<{ id: string; userId: string }[]>(alice, 'GET', `${base}/crew`)).body.find((c) => c.userId === bobId);
    if (!crew) {
      const created = await api<{ id: string }>(alice, 'POST', `${base}/crew`, { userId: bobId });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      crew = { id: created.body.id, userId: bobId };
    }
    const patch = (body: object) => api(alice, 'PATCH', `${base}/crew/${crew.id}`, body);
    assert.equal((await patch({ languages: ['nl', 'en', 'de', 'fr'] })).status, 400);
    assert.equal((await patch({ languages: ['nl', 'xx'] })).status, 400);
    assert.equal((await patch({ residenceCountry: 'BE', residenceRegion: 'N' })).status, 400);
    assert.equal((await patch({ gender: 'robot' })).status, 400);
    const ok = await patch({ languages: ['NL', 'en', 'ar'], gender: 'female', residenceCountry: 'nl', residenceRegion: 'Z', drivingLicenceValid: true });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const row = (await api<Record<string, unknown>[]>(alice, 'GET', `${base}/crew`)).body.find((c) => c.id === crew.id);
    assert.deepEqual(
      [row?.languages, row?.gender, row?.residenceCountry, row?.residenceRegion, row?.drivingLicenceValid],
      [['nl', 'en', 'ar'], 'female', 'NL', 'Z', true],
    );
    assert.ok(row?.lastName !== undefined && row?.updatedAt);
  });
});

describe('store e-mail', () => {
  it('stores a valid e-mail address and refuses an invalid one', async () => {
    assert.equal((await api(alice, 'PATCH', `/stores/${storeId}`, { email: 'not-an-address' })).status, 400);
    const ok = await api<{ email: string; phone: string }>(alice, 'PATCH', `/stores/${storeId}`, { email: 'manager@example.nl', phone: '+31 20 123 4567' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual([ok.body.email, ok.body.phone], ['manager@example.nl', '+31 20 123 4567']);
  });
});
