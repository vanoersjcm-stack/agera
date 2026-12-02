/** Activity-log pop-up: GET /audit-logs/:id returns the entry, its fingerprint check and the records it is about. */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { randomUUID } from 'node:crypto';
import { api, getToken, waitFor } from './helpers.ts';

interface Subject { key: string; type: string; id: string; exists: boolean; title: string | null; facts: [string, string][]; href: string | null }
interface Detail { entry: { id: string; action: string }; seq: number; rowHash: string; prevHash: string | null; sealed: boolean; linked: boolean; subjects: Subject[] }
interface Log { id: string; action: string; details: Record<string, unknown> | null }

describe('activity entry detail', () => {
  let hq: string;
  let manager: string;
  let field: string;
  before(async () => { [hq, manager, field] = await Promise.all(['hannah', 'adam', 'fiona'].map((u) => getToken(u, u))); });

  it('resolves an invoice entry with a sealed, linked fingerprint', async () => {
    const alice = await getToken('alice', 'alice');
    const client = await api<{ id: string }>(alice, 'POST', '/v1/clients', { name: `Audit ${Date.now()}` });
    const number = `AUD-${Date.now()}`;
    const inv = await api<{ id: string }>(hq, 'POST', '/v1/invoices', { clientId: client.body.id, invoiceNumber: number, issueDate: '2026-01-15', amountExclVat: '250.00' });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    const log = await waitFor(async () => {
      const r = await api<{ items: Log[] }>(hq, 'GET', '/audit-logs?limit=50');
      return r.body.items.find((l) => l.action === 'invoice.created' && l.details?.invoiceId === inv.body.id);
    });
    const r = await api<Detail>(hq, 'GET', `/audit-logs/${log.id}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.entry.id, log.id);
    assert.equal(r.body.sealed, true);
    assert.equal(r.body.linked, true);
    assert.match(r.body.rowHash, /^[0-9a-f]{64}$/);
    const subject = r.body.subjects.find((s) => s.key === 'invoiceId');
    assert.ok(subject?.exists, JSON.stringify(r.body.subjects));
    assert.equal(subject.title, `Invoice ${number}`);
    assert.equal(subject.href, `/symphony/invoices?q=${number}`);
  });

  it('refuses unknown ids and roles without the activity log', async () => {
    assert.equal((await api(hq, 'GET', `/audit-logs/${randomUUID()}`)).status, 404);
    assert.equal((await api(hq, 'GET', '/audit-logs/not-a-uuid')).status, 400);
    assert.equal((await api(field, 'GET', `/audit-logs/${randomUUID()}`)).status, 403);
    assert.equal((await api(manager, 'GET', `/audit-logs/${randomUUID()}`)).status, 403);
  });
});
