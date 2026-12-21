import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { ImapFlow } from 'imapflow';
import { simpleParser, type AddressObject, type ParsedMail } from 'mailparser';
import { DataSource } from 'typeorm';
import { StorageService } from '../core/storage/storage.service.js';
import { runAsSystem, runForTenant } from '../core/tenancy/tenant-transaction.service.js';
import { replyToProposal, storeMessage, type MailAddress, type StoredAttachment } from './mail-store.js';
import { friendlyError, imapClient } from './mail-transport.js';
import { loadMailboxAccess, type MailboxAccess } from './mailbox.service.js';
import { OutboxService } from './outbox.service.js';

const BATCH = 200;
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const RESYNC_MS = 2 * 60_000;
const SENT_FOLDER = /^(inbox[./])?(sent|sent items|sent messages|sent mail|verzonden( items)?)$/i;

function addresses(value: AddressObject | AddressObject[] | undefined): MailAddress[] {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  return list.flatMap((a) => a.value).filter((v) => v.address).map((v) => ({ address: v.address!.toLowerCase(), name: v.name ?? '' }));
}

function refsOf(parsed: ParsedMail): string[] {
  const r = parsed.references;
  return Array.isArray(r) ? r : r ? r.split(/\s+/).filter(Boolean) : [];
}

const sleep = (ms: number, signal: { wake?: () => void }) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.wake = () => (clearTimeout(timer), resolve());
  });

/** One live IMAP connection per mailbox: syncs Inbox and Sent, then waits in IDLE for new mail (re-sync at least every 2 minutes). */
class MailboxRunner {
  private stopped = false;
  private client: ImapFlow | null = null;
  private readonly pause: { wake?: () => void } = {};

  constructor(
    private readonly sync: MailSyncService,
    readonly tenantId: string,
    readonly mailboxId: string,
    readonly signature: string,
  ) {}

  start(): void {
    this.loop().catch((error: unknown) => new Logger(MailboxRunner.name).error(`Mailbox runner stopped: ${friendlyError(error)}`));
  }

  stop(): void {
    this.stopped = true;
    this.client?.close();
    this.pause.wake?.();
  }

  private async loop(): Promise<void> {
    let backoff = 5_000;
    while (!this.stopped) {
      let client: ImapFlow | null = null;
      try {
        const access = await this.sync.access(this.tenantId, this.mailboxId);
        client = imapClient(access.settings, access.login);
        client.on('error', () => undefined);
        this.client = client;
        await client.connect();
        await this.sync.syncMailbox(client, access);
        backoff = 5_000;
        while (!this.stopped && client.usable) {
          await client.mailboxOpen('INBOX');
          const c = client;
          await new Promise<void>((resolve) => {
            const done = () => {
              clearTimeout(timer);
              c.off('exists', done);
              c.off('close', done);
              resolve();
            };
            const timer = setTimeout(done, RESYNC_MS);
            c.on('exists', done);
            c.on('close', done);
          });
          if (this.stopped || !client.usable) break;
          await this.sync.syncMailbox(client, access);
        }
      } catch (error) {
        if (!this.stopped) {
          // A failure while recording the error must never take down the process.
          await this.sync.markError(this.tenantId, this.mailboxId, friendlyError(error)).catch(() => undefined);
          backoff = Math.min(backoff * 2, 10 * 60_000);
        }
      } finally {
        client?.close();
        this.client = null;
      }
      if (!this.stopped) await sleep(backoff, this.pause);
    }
  }
}

/**
 * Mail worker: keeps every connected mailbox in sync and retries the outbox. Runs in the mail-worker container
 * (MAIL_SYNC=on); the API container sets MAIL_SYNC=off.
 */
@Injectable()
export class MailSyncService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(MailSyncService.name);
  private readonly runners = new Map<string, MailboxRunner>();
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly storage: StorageService,
    private readonly outbox: OutboxService,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.MAIL_SYNC === 'off') return;
    this.timer = setInterval(() => void this.tick(), 30_000);
    this.timer.unref();
    setTimeout(() => void this.tick(), 3_000).unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    for (const r of this.runners.values()) r.stop();
    this.runners.clear();
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.outbox.retryDue().catch((e) => this.logger.error(`Outbox retry failed: ${e}`));
      const rows: { id: string; tenant_id: string; sig: string }[] = await runAsSystem(this.dataSource, (m) =>
        m.query(
          `SELECT b.id, b.tenant_id, md5(concat_ws('|', b.secret, b.username, b.address, d.imap_host, d.imap_port, d.imap_security, d.allow_self_signed)) AS sig
             FROM mailboxes b JOIN mail_domains d ON d.id = b.domain_id WHERE b.status <> 'disconnected'`,
        ),
      );
      const wanted = new Map(rows.map((r) => [r.id, r]));
      for (const [id, runner] of this.runners) {
        if (wanted.get(id)?.sig !== runner.signature) {
          runner.stop();
          this.runners.delete(id);
        }
      }
      for (const r of rows) {
        if (this.runners.has(r.id)) continue;
        const runner = new MailboxRunner(this, r.tenant_id, r.id, r.sig);
        this.runners.set(r.id, runner);
        runner.start();
      }
    } catch (error) {
      this.logger.error(`Mail sync tick failed: ${error}`);
    } finally {
      this.busy = false;
    }
  }

  access(tenantId: string, mailboxId: string): Promise<MailboxAccess> {
    return runForTenant(this.dataSource, tenantId, (m) => loadMailboxAccess(m, tenantId, mailboxId));
  }

  async markError(tenantId: string, mailboxId: string, error: string): Promise<void> {
    await runForTenant(this.dataSource, tenantId, (m) =>
      m.query(`UPDATE mailboxes SET status = 'error', last_error = $3 WHERE tenant_id = $1 AND id = $2 AND status <> 'disconnected'`, [tenantId, mailboxId, error]),
    ).catch(() => undefined);
  }

  /** Syncs Inbox and Sent until both are up to date. */
  async syncMailbox(client: ImapFlow, access: MailboxAccess): Promise<void> {
    const list = await client.list();
    const sent = list.find((f) => f.specialUse === '\\Sent') ?? list.find((f) => SENT_FOLDER.test(f.path));
    const [mb] = await runForTenant(this.dataSource, access.tenantId, (m) => m.query('SELECT sync_days FROM mailboxes WHERE id = $1', [access.mailboxId]));
    const days = Number(mb?.sync_days ?? 90);
    for (const [role, path] of [['inbox', 'INBOX'], ['sent', sent?.path]] as const) {
      if (!path) continue;
      for (let round = 0; round < 25 && (await this.syncFolder(client, access, role, path, days)); round++);
    }
    await runForTenant(this.dataSource, access.tenantId, (m) =>
      m.query(`UPDATE mailboxes SET status = 'connected', last_error = NULL, last_sync_at = NOW() WHERE id = $1 AND status <> 'disconnected'`, [access.mailboxId]),
    );
  }

  /** Fetches up to one batch of new messages; returns true when more are waiting. */
  private async syncFolder(client: ImapFlow, access: MailboxAccess, role: 'inbox' | 'sent', path: string, days: number): Promise<boolean> {
    const { tenantId, mailboxId } = access;
    const lock = await client.getMailboxLock(path);
    try {
      const box = client.mailbox;
      if (!box) return false;
      const validity = Number(box.uidValidity);
      const last = await runForTenant(this.dataSource, tenantId, async (m) => {
        let [f] = await m.query('SELECT id, uid_validity, last_uid FROM mail_folders WHERE mailbox_id = $1 AND role = $2', [mailboxId, role]);
        if (!f) {
          [f] = await m.query('INSERT INTO mail_folders (tenant_id, mailbox_id, path, role, uid_validity) VALUES ($1,$2,$3,$4,$5) RETURNING id, uid_validity, last_uid', [
            tenantId, mailboxId, path, role, validity,
          ]);
        }
        if (f.uid_validity !== null && Number(f.uid_validity) !== validity) {
          await m.query('UPDATE mail_messages SET uid = NULL WHERE mailbox_id = $1 AND folder = $2', [mailboxId, role]);
          await m.query('UPDATE mail_folders SET uid_validity = $2, last_uid = 0, path = $3 WHERE id = $1', [f.id, validity, path]);
          return 0;
        }
        await m.query('UPDATE mail_folders SET uid_validity = $2, path = $3 WHERE id = $1', [f.id, validity, path]);
        return Number(f.last_uid);
      });
      if (!box.exists) return false;
      const found = last === 0
        ? await client.search({ since: new Date(Date.now() - days * 86_400_000) }, { uid: true })
        : await client.search({ uid: `${last + 1}:*` }, { uid: true });
      const uids = (found || []).filter((u) => u > last).sort((a, b) => a - b);
      const batch = uids.slice(0, BATCH);
      if (!batch.length) return false;
      for await (const msg of client.fetch(batch.join(','), { uid: true, flags: true, source: true }, { uid: true })) {
        if (!msg.source) continue;
        try {
          await this.store(access, role, msg.uid, msg.source, msg.flags?.has('\\Seen') ?? false);
        } catch (error) {
          this.logger.warn(`Skipped message ${msg.uid} in ${access.address}/${path}: ${friendlyError(error)}`);
        }
        await runForTenant(this.dataSource, tenantId, (m) =>
          m.query('UPDATE mail_folders SET last_uid = GREATEST(last_uid, $3) WHERE mailbox_id = $1 AND role = $2', [mailboxId, role, msg.uid]),
        );
      }
      return uids.length > BATCH;
    } finally {
      lock.release();
    }
  }

  private async store(access: MailboxAccess, role: 'inbox' | 'sent', uid: number, source: Buffer, seen: boolean): Promise<void> {
    const { tenantId, mailboxId } = access;
    const parsed = await simpleParser(source, { skipImageLinks: true });
    const from = addresses(parsed.from)[0] ?? null;
    const direction = role === 'sent' || from?.address === access.address.toLowerCase() ? 'out' : 'in';
    const messageId = parsed.messageId ?? null;
    const duplicate = messageId
      ? (await runForTenant(this.dataSource, tenantId, (m) =>
          m.query('SELECT 1 FROM mail_messages WHERE mailbox_id = $1 AND folder = $2 AND message_id = $3 LIMIT 1', [mailboxId, role, messageId]),
        )).length > 0
      : false;
    const attachments: StoredAttachment[] = [];
    if (!duplicate) {
      for (const a of parsed.attachments) {
        if (a.related || a.size > MAX_ATTACHMENT_BYTES) continue;
        const name = a.filename || 'attachment';
        const key = `${tenantId}/mail/in/${mailboxId}/${randomUUID()}-${name.replace(/[^\w.\- ]+/g, '_').slice(-120)}`;
        await this.storage.put(key, a.content);
        attachments.push({ fileName: name, mimeType: a.contentType || 'application/octet-stream', size: a.size, storageKey: key });
      }
    }
    await runForTenant(this.dataSource, tenantId, async (m) => {
      const stored = await storeMessage(m, tenantId, {
        mailboxId, folder: role, uid, direction, messageId,
        inReplyTo: parsed.inReplyTo ?? null,
        refs: refsOf(parsed),
        from,
        to: addresses(parsed.to),
        cc: addresses(parsed.cc),
        subject: parsed.subject ?? '',
        sentAt: parsed.date ?? new Date(),
        text: parsed.text ?? null,
        html: typeof parsed.html === 'string' ? parsed.html : null,
        seen: seen || direction === 'out',
        attachments,
      });
      if (stored.created && direction === 'in' && stored.dealId) await replyToProposal(m, tenantId, stored.dealId, from?.address ?? 'The client');
    });
  }
}
