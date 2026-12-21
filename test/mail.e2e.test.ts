/** Own mailboxes over IMAP/SMTP (GreenMail on localhost:3993/3465): connect, outbox checks and approvals by hierarchy, sync and linking. */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import pg from 'pg';
import { ACME_TEST, api, getToken, teamLeadLock, waitFor } from './helpers.ts';

const MAIL_HOST = process.env.TEST_MAIL_HOST ?? 'localhost';
const stamp = Date.now();
interface Outbox { id: string; status: string; findings: { rule: string; action: string }[]; approverNames: string[]; canApprove: boolean; lastError: string | null; decisionComment: string | null }

let sam: string;
let tess: string;
let hannah: string;
let db: pg.Client;
let clientId: string;
let dealId: string;
let tessId: string;
let samId: string;
let tessBox: string;

const smtp = (user: string, pass: string) => nodemailer.createTransport({ host: MAIL_HOST, port: 3465, secure: true, auth: { user, pass }, tls: { rejectUnauthorized: false } });

async function inboxOf(user: string, pass: string): Promise<{ subject: string; messageId: string }[]> {
  const c = new ImapFlow({ host: MAIL_HOST, port: 3993, secure: true, auth: { user, pass }, tls: { rejectUnauthorized: false }, logger: false });
  await c.connect();
  const out: { subject: string; messageId: string }[] = [];
  const lock = await c.getMailboxLock('INBOX');
  try {
    if ((c.mailbox && c.mailbox.exists) || 0) for await (const m of c.fetch('1:*', { envelope: true })) out.push({ subject: m.envelope?.subject ?? '', messageId: m.envelope?.messageId ?? '' });
  } finally {
    lock.release();
    await c.logout();
  }
  return out;
}

async function send(token: string, body: Record<string, unknown>): Promise<Outbox> {
  const r = await api<Outbox>(token, 'POST', '/v1/mail/outbox', body);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}

before(async () => {
  [sam, tess, hannah] = await Promise.all([getToken('sam', 'sam'), getToken('tess', 'tess'), getToken('hannah', 'hannah')]);
  db = new pg.Client({ host: process.env.DB_HOST ?? 'localhost', port: Number(process.env.DB_PORT ?? 5432), user: process.env.POSTGRES_USER ?? 'agera', password: process.env.POSTGRES_PASSWORD, database: process.env.DB_NAME ?? 'agera_symphony' });
  await db.connect();
  for (const sql of ['DELETE FROM mail_outbox WHERE tenant_id = $1', 'DELETE FROM mail_threads WHERE tenant_id = $1', 'DELETE FROM mailboxes WHERE tenant_id = $1', 'DELETE FROM mail_domains WHERE tenant_id = $1', 'DELETE FROM mail_rules WHERE tenant_id = $1']) await db.query(sql, [ACME_TEST]);
  const ids = await db.query(`SELECT id, email FROM users WHERE tenant_id = $1 AND email IN ('sam@acme.test', 'tess@acme.test')`, [ACME_TEST]);
  samId = ids.rows.find((r) => r.email === 'sam@acme.test').id;
  tessId = ids.rows.find((r) => r.email === 'tess@acme.test').id;
  const client = await api<{ id: string }>(sam, 'POST', '/v1/clients', { name: `Mail client ${stamp}`, lifecycle: 'prospect', email: 'client@c2client.test' });
  assert.equal(client.status, 201, JSON.stringify(client.body));
  clientId = client.body.id;
  const deal = await api<{ id: string }>(sam, 'POST', '/v1/deals', { clientId, title: `Mail offer ${stamp}`, value: 5000 });
  assert.equal(deal.status, 201, JSON.stringify(deal.body));
  dealId = deal.body.id;
});

after(async () => {
  await db.end();
});

describe('workspace mail settings (HQ)', () => {
  it('adds a domain, tests its servers and refuses account managers', async () => {
    const body = { domain: 'acme.test', imapHost: MAIL_HOST, imapPort: 3993, imapSecurity: 'tls', smtpHost: MAIL_HOST, smtpPort: 3465, smtpSecurity: 'tls', allowSelfSigned: true };
    assert.equal((await api(sam, 'POST', '/v1/mail-settings/domains', body)).status, 403);
    const d = await api<{ id: string }>(hannah, 'POST', '/v1/mail-settings/domains', body);
    assert.equal(d.status, 201, JSON.stringify(d.body));
    const t = await api<{ imap: string | null; smtp: string | null }>(hannah, 'POST', `/v1/mail-settings/domains/${d.body.id}/test`);
    assert.deepEqual(t.body, { imap: null, smtp: null });
    assert.equal((await api(hannah, 'POST', '/v1/mail-settings/domains', body)).status, 409);
  });
});

describe('mailboxes (set up by HQ)', () => {
  it('only HQ sets up mailboxes; a wrong password is refused and the right one stored encrypted', async () => {
    assert.equal((await api(sam, 'PUT', '/v1/mail/mailbox', { address: 'sam@acme.test', password: 'sampw' })).status, 404);
    assert.equal((await api(sam, 'POST', '/v1/mail-settings/mailboxes', { kind: 'personal', ownerId: samId, address: 'sam@acme.test', password: 'sampw' })).status, 403);
    const test = await api<{ imap: string | null }>(hannah, 'POST', '/v1/mail-settings/mailboxes/test', { address: 'sam@acme.test', password: 'wrong' });
    assert.equal(test.status, 200, JSON.stringify(test.body));
    assert.ok(test.body.imap);
    const bad = await api(hannah, 'POST', '/v1/mail-settings/mailboxes', { kind: 'personal', ownerId: samId, address: 'sam@acme.test', password: 'wrong' });
    assert.equal(bad.status, 400, JSON.stringify(bad.body));
    const ok = await api<Record<string, unknown>>(hannah, 'POST', '/v1/mail-settings/mailboxes', { kind: 'personal', ownerId: samId, address: 'sam@acme.test', displayName: 'Sam', password: 'sampw' });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.status, 'connected');
    assert.ok(!('secret' in ok.body) && !('password' in ok.body));
    const row = await db.query('SELECT secret FROM mailboxes WHERE owner_id = $1', [samId]);
    assert.match(row.rows[0].secret, /^v1\./);
    assert.ok(!row.rows[0].secret.includes('sampw'));
    const mine = await api<{ mailbox: { address: string } }>(sam, 'GET', '/v1/mail/mailbox');
    assert.equal(mine.body.mailbox.address, 'sam@acme.test');
    assert.ok(!JSON.stringify(mine.body).includes('v1.'));
    const dup = await api(hannah, 'POST', '/v1/mail-settings/mailboxes', { kind: 'personal', ownerId: samId, address: 'adam@acme.test', password: 'adampw' });
    assert.equal(dup.status, 409, JSON.stringify(dup.body));
    const t = await api<{ id: string }>(hannah, 'POST', '/v1/mail-settings/mailboxes', { kind: 'personal', ownerId: tessId, address: 'tess@acme.test', password: 'tesspw' });
    assert.equal(t.status, 201, JSON.stringify(t.body));
    tessBox = t.body.id;
    const changed = await api<{ displayName: string }>(hannah, 'PUT', `/v1/mail-settings/mailboxes/${tessBox}`, { kind: 'personal', ownerId: tessId, address: 'tess@acme.test', displayName: 'Tess T.' });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.equal(changed.body.displayName, 'Tess T.');
  });

  it('a shared mailbox is used only by its members', async () => {
    const shared = await api<{ id: string; kind: string; memberIds: string[] }>(hannah, 'POST', '/v1/mail-settings/mailboxes', { kind: 'shared', address: 'adam@acme.test', displayName: 'Finance', password: 'adampw', memberIds: [samId] });
    assert.equal(shared.status, 201, JSON.stringify(shared.body));
    assert.equal(shared.body.kind, 'shared');
    assert.deepEqual(shared.body.memberIds, [samId]);
    const samMine = await api<{ shared: { address: string }[] }>(sam, 'GET', '/v1/mail/mailbox');
    assert.deepEqual(samMine.body.shared.map((b) => b.address), ['adam@acme.test']);
    const tessMine = await api<{ shared: unknown[] }>(tess, 'GET', '/v1/mail/mailbox');
    assert.deepEqual(tessMine.body.shared, []);
    const o = await send(sam, { to: ['client@c2client.test'], subject: `Shared ${stamp}`, text: 'From finance', mailboxId: shared.body.id });
    assert.equal(o.status, 'sent', JSON.stringify(o));
    await waitFor(async () => ((await inboxOf('client@c2client.test', 'clientpw')).some((m) => m.subject === `Shared ${stamp}`) ? true : undefined), 10000);
    const row = await db.query('SELECT b.address FROM mail_outbox o JOIN mailboxes b ON b.id = o.mailbox_id WHERE o.id = $1', [o.id]);
    assert.equal(row.rows[0].address, 'adam@acme.test');
    assert.equal((await api(tess, 'POST', '/v1/mail/outbox', { to: ['client@c2client.test'], subject: 's', text: 't', mailboxId: shared.body.id })).status, 403);
    assert.equal((await api(sam, 'GET', `/v1/mail/messages?folder=sent&mailboxId=${shared.body.id}`)).status, 200);
    assert.equal((await api(tess, 'GET', `/v1/mail/messages?folder=sent&mailboxId=${shared.body.id}`)).status, 404);
  });
});

describe('outbox', () => {
  it('sends straight away when no rule matches, linked to the client', async () => {
    const o = await send(sam, { to: ['client@c2client.test'], subject: `Hello ${stamp}`, text: 'Plain hello', clientId, dealId });
    assert.equal(o.status, 'sent', JSON.stringify(o));
    await waitFor(async () => ((await inboxOf('client@c2client.test', 'clientpw')).some((m) => m.subject === `Hello ${stamp}`) ? true : undefined), 10000);
    const history = await api<{ subject: string }[]>(sam, 'GET', `/v1/mail/history?clientId=${clientId}`);
    assert.ok(history.body.some((t) => t.subject === `Hello ${stamp}`), JSON.stringify(history.body));
  });

  it('orange: a warning rule waits for the sender to confirm', async () => {
    assert.equal((await api(hannah, 'POST', '/v1/mail-settings/rules', { name: 'Guarantees', kind: 'phrase', phrases: ['guarantee'], action: 'warn' })).status, 201);
    const o = await send(sam, { to: ['client@c2client.test'], subject: `Promise ${stamp}`, text: 'We Guarantee results.' });
    assert.equal(o.status, 'review');
    assert.equal(o.findings[0].rule, 'Guarantees');
    const c = await api<Outbox>(sam, 'POST', `/v1/mail/outbox/${o.id}/confirm`);
    assert.equal(c.body.status, 'sent', JSON.stringify(c.body));
  });

  it('red: a hold rule waits for a manager above the sender', async () => {
    assert.equal((await api(hannah, 'POST', '/v1/mail-settings/rules', { name: 'Large amounts', kind: 'amount', amountOver: 10000, action: 'hold' })).status, 201);
    // Sam reports to Tess only while this test holds the team-lead lock (the portfolio test changes Sam's team lead too).
    const release = await teamLeadLock();
    try {
    await db.query('UPDATE users SET team_lead_id = $2 WHERE id = $1', [samId, tessId]);
    const o = await send(sam, { to: ['client@c2client.test'], subject: `Discount ${stamp}`, text: 'You get a discount of € 25.000,00 this year.' });
    assert.equal(o.status, 'held');
    assert.ok(o.approverNames.length >= 2, JSON.stringify(o.approverNames));
    assert.equal((await api(sam, 'POST', `/v1/mail/outbox/${o.id}/approve`, {})).status, 403);
    const pending = await api<Outbox[]>(tess, 'GET', '/v1/mail/approvals');
    assert.ok(pending.body.some((p) => p.id === o.id && p.canApprove));
    const notes = await db.query(`SELECT 1 FROM notifications WHERE user_id = $1 AND title LIKE $2`, [tessId, `%Discount ${stamp}%`]);
    assert.equal(notes.rowCount, 1);
    const a = await api<Outbox>(tess, 'POST', `/v1/mail/outbox/${o.id}/approve`, { comment: 'Fine' });
    assert.equal(a.body.status, 'sent', JSON.stringify(a.body));
    assert.equal((await db.query(`SELECT 1 FROM notifications WHERE user_id = $1 AND title LIKE $2`, [samId, `E-mail approved: Discount ${stamp}`])).rowCount, 1);
    } finally {
      await db.query('UPDATE users SET team_lead_id = NULL WHERE id = $1', [samId]);
      release();
    }
  });

  it('rejected: needs a reason, which the sender sees', async () => {
    const o = await send(sam, { to: ['client@c2client.test'], subject: `Big ${stamp}`, text: 'Price: 50000 EUR' });
    assert.equal(o.status, 'held');
    assert.equal((await api(hannah, 'POST', `/v1/mail/outbox/${o.id}/reject`, {})).status, 400);
    const r = await api<Outbox>(hannah, 'POST', `/v1/mail/outbox/${o.id}/reject`, { comment: 'Not authorised' });
    assert.equal(r.body.status, 'rejected');
    const mine = await api<Outbox[]>(sam, 'GET', '/v1/mail/outbox?status=rejected');
    assert.equal(mine.body.find((x) => x.id === o.id)?.decisionComment, 'Not authorised');
    assert.equal((await api(sam, 'POST', `/v1/mail/outbox/${o.id}/confirm`)).status, 409);
  });

  it('keeps outbox items private to the sender and approvers', async () => {
    const [o] = (await api<Outbox[]>(sam, 'GET', '/v1/mail/outbox')).body;
    assert.equal((await api(await getToken('adam', 'adam'), 'GET', `/v1/mail/outbox/${o.id}`)).status, 404);
  });
});

describe('sync', () => {
  it('brings in the client reply, threads it and moves a sent proposal to negotiation', async () => {
    await db.query(`UPDATE deals SET stage = 'proposal_sent' WHERE id = $1`, [dealId]);
    const sent = await db.query(`SELECT message_id FROM mail_outbox WHERE subject = $1 AND status = 'sent'`, [`Hello ${stamp}`]);
    const original = sent.rows[0].message_id as string;
    await smtp('client@c2client.test', 'clientpw').sendMail({
      from: 'Client <client@c2client.test>', to: 'sam@acme.test', subject: `Re: Hello ${stamp}`, text: 'Thanks, we have a counter-offer.',
      inReplyTo: original, references: [original], attachments: [{ filename: 'counter.txt', content: 'counter offer' }],
    });
    const item = await waitFor(async () => {
      const list = await api<{ items: { subject: string; threadId: string; clientId: string | null; hasAttachments: boolean }[] }>(sam, 'GET', `/v1/mail/messages?folder=inbox&q=${encodeURIComponent(`Hello ${stamp}`)}`);
      return list.body.items.find((m) => m.subject === `Re: Hello ${stamp}`);
    }, 75000);
    assert.equal(item.clientId, clientId);
    assert.ok(item.hasAttachments);
    const thread = await api<{ messages: { subject: string; attachments: { id: string }[] }[]; dealId: string | null }>(sam, 'GET', `/v1/mail/threads/${item.threadId}`);
    assert.equal(thread.body.dealId, dealId);
    assert.ok(thread.body.messages.length >= 2, JSON.stringify(thread.body.messages.map((m) => m.subject)));
    const deal = await api<{ stage: string }>(sam, 'GET', `/v1/deals/${dealId}`);
    assert.equal(deal.body.stage, 'contract_negotiation');
    const unread = await api<{ unread: number }>(sam, 'GET', '/v1/mail/summary');
    assert.equal(typeof unread.body.unread, 'number');
  });

  it('shows client-linked mail to colleagues who may see the client, not unlinked mail', async () => {
    const hq = await api<{ subject: string }[]>(hannah, 'GET', `/v1/mail/history?clientId=${clientId}`);
    assert.ok(hq.body.length >= 1);
    const inbox = await api<{ items: unknown[] }>(hannah, 'GET', '/v1/mail/messages?folder=inbox');
    assert.equal(inbox.body.items.length, 0);
  });

  it('keeps your own mail visible when it is linked to a client outside your portfolio', async () => {
    const before = await db.query('SELECT account_manager_id FROM clients WHERE id = $1', [clientId]);
    const shared = await db.query('DELETE FROM client_account_managers WHERE client_id = $1 RETURNING user_id', [clientId]);
    const other = await db.query(`SELECT id FROM users WHERE tenant_id = $1 AND email = 'hannah@acme.test'`, [ACME_TEST]);
    await db.query('UPDATE clients SET account_manager_id = $2 WHERE id = $1', [clientId, other.rows[0].id]);
    try {
      const inbox = await api<{ items: { id: string; subject: string; clientId: string | null }[] }>(sam, 'GET', `/v1/mail/messages?folder=inbox&q=${encodeURIComponent(`Hello ${stamp}`)}`);
      const own = inbox.body.items.find((m) => m.clientId === clientId);
      assert.ok(own, JSON.stringify(inbox.body));
      const reply = await api<Outbox>(sam, 'POST', '/v1/mail/outbox', { to: ['client@c2client.test'], subject: `Re: ${own.subject}`, text: 'Noted.', replyToMessageId: own.id, clientId });
      assert.equal(reply.status, 201, JSON.stringify(reply.body));
      const outbox = await api<{ subject: string }[]>(sam, 'GET', '/v1/mail/outbox');
      assert.ok(outbox.body.some((o) => o.subject === `Hello ${stamp}`));
    } finally {
      await db.query('UPDATE clients SET account_manager_id = $2 WHERE id = $1', [clientId, before.rows[0].account_manager_id]);
      for (const r of shared.rows) await db.query('INSERT INTO client_account_managers (tenant_id, client_id, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [ACME_TEST, clientId, r.user_id]);
    }
  });

  it('disconnecting forgets the password but keeps the history', async () => {
    assert.equal((await api(tess, 'DELETE', `/v1/mail-settings/mailboxes/${tessBox}`)).status, 403);
    assert.equal((await api(hannah, 'DELETE', `/v1/mail-settings/mailboxes/${tessBox}`)).status, 204);
    const row = await db.query('SELECT status, secret FROM mailboxes WHERE owner_id = $1', [tessId]);
    assert.deepEqual(row.rows[0], { status: 'disconnected', secret: '' });
    assert.equal((await api(tess, 'POST', '/v1/mail/outbox', { to: ['x@c2client.test'], subject: 's', text: 't' })).status, 409);
  });
});
