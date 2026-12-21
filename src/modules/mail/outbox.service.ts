import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import nodemailer, { type SendMailOptions } from 'nodemailer';
import { DataSource, type EntityManager } from 'typeorm';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { jobRoleOf } from '../auth/job-roles.js';
import { AuditService } from '../core/audit/audit.service.js';
import { StorageService } from '../core/storage/storage.service.js';
import { TenantContext } from '../core/tenancy/tenant-context.service.js';
import { runForTenant, TenantTransaction } from '../core/tenancy/tenant-transaction.service.js';
import type { User } from '../core/entities/user.entity.js';
import { UserService } from '../user/user.service.js';
import { checkMail, type Finding, type MailRule } from './mail-policy.js';
import { returned, storeMessage } from './mail-store.js';
import { friendlyError, imapClient, smtpTransport } from './mail-transport.js';
import { loadMailboxAccess, usableBy, type MailboxAccess } from './mailbox.service.js';

export const OUTBOX_SOURCES = ['compose', 'reply', 'forward', 'proposal', 'store', 'mail_merge', 'document'] as const;
export type OutboxSource = (typeof OUTBOX_SOURCES)[number];
export type OutboxStatus = 'checking' | 'review' | 'held' | 'approved' | 'sending' | 'sent' | 'failed' | 'rejected' | 'cancelled';

export interface OutgoingFile {
  originalName: string;
  mimeType: string;
  data: Buffer;
}

export interface OutgoingInput {
  to: string[];
  cc: string[];
  subject: string;
  text: string;
  source: OutboxSource;
  clientId: string | null;
  dealId: string | null;
  replyToMessageId: string | null;
  forwardMessageId: string | null;
  /** A shared mailbox the sender may use; the sender's own mailbox when empty. */
  mailboxId?: string | null;
  files: OutgoingFile[];
}

export interface OutboxView {
  id: string;
  source: OutboxSource;
  to: string[];
  cc: string[];
  subject: string;
  text: string;
  status: OutboxStatus;
  findings: Finding[];
  senderId: string;
  senderName: string | null;
  fromAddress: string;
  clientId: string | null;
  clientName: string | null;
  dealId: string | null;
  dealTitle: string | null;
  threadId: string | null;
  attempts: number;
  lastError: string | null;
  nextAttemptAt: string | null;
  approverNames: string[];
  decidedByName: string | null;
  decidedAt: string | null;
  decisionComment: string | null;
  sentAt: string | null;
  createdAt: string;
  attachments: { id: string; fileName: string; sizeBytes: number }[];
  canApprove: boolean;
}

const VIEW_SQL = `SELECT o.id, o.source, o.to_list AS "to", o.cc_list AS "cc", o.subject, o.text_body AS "text", o.status, o.findings,
       o.created_by AS "senderId", NULLIF(btrim(concat_ws(' ', s.first_name, s.last_name)), '') AS "senderName", b.address AS "fromAddress",
       o.client_id AS "clientId", c.name AS "clientName", o.deal_id AS "dealId", d.title AS "dealTitle", o.thread_id AS "threadId",
       o.attempts, o.last_error AS "lastError", o.next_attempt_at AS "nextAttemptAt", o.approver_ids AS "approverIds",
       ARRAY(SELECT NULLIF(btrim(concat_ws(' ', a.first_name, a.last_name)), '') FROM users a WHERE a.id = ANY (o.approver_ids) ORDER BY a.first_name) AS "approverNames",
       NULLIF(btrim(concat_ws(' ', x.first_name, x.last_name)), '') AS "decidedByName", o.decided_at AS "decidedAt", o.decision_comment AS "decisionComment",
       o.sent_at AS "sentAt", o.created_at AS "createdAt",
       COALESCE((SELECT json_agg(json_build_object('id', f.id, 'fileName', f.file_name, 'sizeBytes', f.size_bytes) ORDER BY f.created_at) FROM mail_attachments f WHERE f.outbox_id = o.id), '[]') AS attachments
  FROM mail_outbox o
  JOIN mailboxes b ON b.id = o.mailbox_id
  LEFT JOIN users s ON s.id = o.created_by
  LEFT JOIN users x ON x.id = o.decided_by
  LEFT JOIN clients c ON c.id = o.client_id
  LEFT JOIN deals d ON d.id = o.deal_id`;

const RETRY_MINUTES = [1, 5, 15, 60, 240];
const MAX_ATTEMPTS = 5;

async function readAll(stream: Readable | null): Promise<Buffer> {
  if (!stream) throw new Error('An attachment is missing from storage');
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/** Suite where a person reads mail, for links in notifications. */
export function mailLink(roles: string[], query: string): string {
  const role = jobRoleOf(roles);
  const suite = role === 'HQ_ADMIN' || role === 'PLATFORM_ADMIN' ? 'symphony' : role === 'FIELD_REPRESENTATIVE' ? 'retailpower' : 'nexus';
  return `/${suite}/mail?${query}`;
}

async function notify(m: EntityManager, tenantId: string, userId: string, title: string, body: string, query: string): Promise<void> {
  const [u] = await m.query('SELECT realm_roles FROM users WHERE id = $1', [userId]);
  await m.query('INSERT INTO notifications (tenant_id, user_id, title, body, link) VALUES ($1,$2,$3,$4,$5)', [
    tenantId, userId, title.slice(0, 250), body, mailLink(u?.realm_roles ?? [], query),
  ]);
}

/**
 * The one outbox all mail from Agera goes through: checks against the Workspace rules, then sends through the
 * sender's own SMTP server, or waits for the sender (review) or a manager above the sender (held).
 */
@Injectable()
export class OutboxService {
  private readonly logger = new Logger(OutboxService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly context: TenantContext,
    private readonly tx: TenantTransaction,
    private readonly users: UserService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
  ) {}

  private get t(): string {
    return this.context.tenantId;
  }

  /** The sender's team lead, that lead's lead and so on, then HQ admins (platform admins if there is no HQ admin). */
  async approversFor(m: EntityManager, tenantId: string, sender: Pick<User, 'id' | 'teamLeadId'>): Promise<{ all: string[]; first: string[] }> {
    const chain: string[] = [];
    let next = sender.teamLeadId;
    while (next && !chain.includes(next) && next !== sender.id && chain.length < 10) {
      chain.push(next);
      const [u] = await m.query('SELECT team_lead_id FROM users WHERE tenant_id = $1 AND id = $2 AND is_active', [tenantId, next]);
      next = u?.team_lead_id ?? null;
    }
    const active: { id: string }[] = chain.length ? await m.query('SELECT id FROM users WHERE id = ANY($1) AND is_active', [chain]) : [];
    const leads = chain.filter((id) => active.some((a) => a.id === id));
    const hq: { id: string }[] = await m.query(
      `SELECT id FROM users WHERE tenant_id = $1 AND is_active AND id <> $2 AND 'HQ_ADMIN' = ANY (realm_roles) ORDER BY created_at`,
      [tenantId, sender.id],
    );
    let top = hq.map((h) => h.id);
    if (!top.length) {
      const platform: { id: string }[] = await m.query(
        `SELECT id FROM users WHERE tenant_id = $1 AND is_active AND id <> $2 AND 'PLATFORM_ADMIN' = ANY (realm_roles) ORDER BY created_at`,
        [tenantId, sender.id],
      );
      top = platform.map((p) => p.id);
    }
    const all = [...new Set([...leads, ...top])];
    return { all, first: leads.length ? [leads[0]] : top };
  }

  async submit(identity: AuthenticatedUser, input: OutgoingInput): Promise<OutboxView> {
    const actor = await this.users.resolveActor(identity);
    if (!input.to.length) throw new BadRequestException('Add at least one recipient');
    const prepared = await this.tx.run(async (m) => {
      const [mb] = input.mailboxId
        ? await m.query(`SELECT b.id FROM mailboxes b WHERE b.tenant_id = $1 AND b.id = $3 AND b.status <> 'disconnected' AND ${usableBy('b', '$2')}`, [this.t, actor.id, input.mailboxId])
        : await m.query(`SELECT id FROM mailboxes WHERE tenant_id = $1 AND owner_id = $2 AND status <> 'disconnected'`, [this.t, actor.id]);
      if (!mb && input.mailboxId) throw new ForbiddenException('You may not send from this mailbox');
      if (!mb) throw new ConflictException('You have no connected mailbox yet. Your administrator connects it in Governance & admin › E-mail accounts.');
      let { clientId, dealId } = input;
      let threadId: string | null = null;
      let orig: { thread_id: string; client_id: string | null; deal_id: string | null } | undefined;
      if (input.replyToMessageId) {
        [orig] = await m.query('SELECT thread_id, client_id, deal_id FROM mail_messages WHERE tenant_id = $1 AND id = $2', [this.t, input.replyToMessageId]);
        if (!orig) throw new NotFoundException('The message you reply to was not found');
        threadId = orig.thread_id;
        clientId ??= orig.client_id;
        dealId ??= orig.deal_id;
      }
      // Links taken over from a message in your own mailbox stay, even for a client outside your portfolio.
      if (dealId) {
        const [d] = await m.query('SELECT client_id FROM deals WHERE tenant_id = $1 AND id = $2', [this.t, dealId]);
        if (!d && dealId !== orig?.deal_id) throw new BadRequestException('dealId must be a deal you can see');
        clientId ??= d?.client_id ?? null;
      }
      if (clientId && clientId === input.clientId && clientId !== orig?.client_id) {
        const [c] = await m.query('SELECT 1 FROM clients WHERE tenant_id = $1 AND id = $2', [this.t, clientId]);
        if (!c) throw new BadRequestException('clientId must be a client you can see');
      }
      const [o] = await m.query(
        `INSERT INTO mail_outbox (tenant_id, mailbox_id, created_by, source, to_list, cc_list, subject, text_body, reply_to_message_id, thread_id, client_id, deal_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [this.t, mb.id, actor.id, input.source, JSON.stringify(input.to), JSON.stringify(input.cc), input.subject, input.text, input.replyToMessageId, threadId, clientId, dealId],
      );
      for (const f of input.files) {
        const safe = f.originalName.replace(/[^\w.\- ]+/g, '_').slice(-120) || 'attachment';
        const key = `${this.t}/mail/out/${o.id}/${randomUUID()}-${safe}`;
        await this.storage.put(key, f.data);
        await m.query('INSERT INTO mail_attachments (tenant_id, outbox_id, file_name, mime_type, size_bytes, storage_key) VALUES ($1,$2,$3,$4,$5,$6)', [
          this.t, o.id, f.originalName.slice(0, 255), f.mimeType.slice(0, 150), f.data.length, key,
        ]);
      }
      if (input.forwardMessageId) {
        await m.query(
          `INSERT INTO mail_attachments (tenant_id, outbox_id, file_name, mime_type, size_bytes, storage_key)
           SELECT tenant_id, $3, file_name, mime_type, size_bytes, storage_key FROM mail_attachments WHERE tenant_id = $1 AND message_id = $2`,
          [this.t, input.forwardMessageId, o.id],
        );
      }
      const [{ n: attachments }] = await m.query('SELECT count(*)::int AS n FROM mail_attachments WHERE outbox_id = $1', [o.id]);
      const rules: MailRule[] = await m.query(
        `SELECT id, name, kind, phrases, amount_over::float AS "amountOver", action, job_roles AS "jobRoles" FROM mail_rules WHERE tenant_id = $1 AND active ORDER BY created_at`,
        [this.t],
      );
      const known: { e: string }[] = await m.query(
        `SELECT lower(email) AS e FROM contacts WHERE tenant_id = $1 AND email IS NOT NULL
         UNION SELECT lower(email) FROM clients WHERE tenant_id = $1 AND email IS NOT NULL
         UNION SELECT lower(email) FROM users WHERE tenant_id = $1
         UNION SELECT lower(address) FROM mailboxes WHERE tenant_id = $1`,
        [this.t],
      );
      const findings = checkMail(rules, { subject: input.subject, text: input.text, recipients: [...input.to, ...input.cc], attachments }, jobRoleOf(identity.roles), new Set(known.map((k) => k.e)));
      const held = findings.some((f) => f.action === 'hold');
      const status: OutboxStatus = held ? 'held' : findings.length ? 'review' : 'approved';
      const approvers = held ? await this.approversFor(m, this.t, actor) : { all: [], first: [] };
      await m.query('UPDATE mail_outbox SET status = $2, findings = $3, approver_ids = $4, updated_at = NOW() WHERE id = $1', [o.id, status, JSON.stringify(findings), approvers.all]);
      for (const userId of approvers.first) {
        await notify(m, this.t, userId, `E-mail to approve: ${input.subject}`, `${actor.email} wants to send an e-mail that needs approval: ${findings.filter((f) => f.action === 'hold').map((f) => f.rule).join(', ')}.`, `box=approvals&outbox=${o.id}`);
      }
      return { id: o.id as string, status, findings };
    });
    this.audit.logAction(this.t, actor.id, 'mail.checked', { outboxId: prepared.id, source: input.source, status: prepared.status, rules: prepared.findings.map((f) => f.rule) });
    if (prepared.status === 'held') this.audit.logAction(this.t, actor.id, 'mail.held', { outboxId: prepared.id, rules: prepared.findings.map((f) => f.rule) });
    if (prepared.status === 'approved') await this.deliver(this.t, prepared.id);
    return this.get(identity, prepared.id);
  }

  async list(identity: AuthenticatedUser, status: string | null): Promise<OutboxView[]> {
    const actor = await this.users.resolveActor(identity);
    const rows = await this.tx.run((m) =>
      m.query(`${VIEW_SQL} WHERE o.tenant_id = $1 AND o.created_by = $2 AND ($3::text IS NULL OR o.status = $3) ORDER BY o.created_at DESC LIMIT 200`, [this.t, actor.id, status]),
    );
    return rows.map((r: OutboxView & { approverIds: string[] }) => this.view(r, actor.id));
  }

  /** Held mail this person may decide on, plus what they decided in the last 30 days. */
  async approvals(identity: AuthenticatedUser): Promise<OutboxView[]> {
    const actor = await this.users.resolveActor(identity);
    const rows = await this.tx.run((m) =>
      m.query(
        `${VIEW_SQL} WHERE o.tenant_id = $1 AND ((o.status = 'held' AND $2 = ANY (o.approver_ids)) OR (o.decided_by = $2 AND o.decided_at > NOW() - interval '30 days'))
          ORDER BY (o.status = 'held') DESC, o.created_at DESC LIMIT 200`,
        [this.t, actor.id],
      ),
    );
    return rows.map((r: OutboxView & { approverIds: string[] }) => this.view(r, actor.id));
  }

  async get(identity: AuthenticatedUser, id: string): Promise<OutboxView> {
    const actor = await this.users.resolveActor(identity);
    const [row] = await this.tx.run((m) => m.query(`${VIEW_SQL} WHERE o.tenant_id = $1 AND o.id = $2`, [this.t, id]));
    if (!row || (row.senderId !== actor.id && !row.approverIds.includes(actor.id) && !jobRoleOf(identity.roles)?.match(/HQ_ADMIN|PLATFORM_ADMIN/))) {
      throw new NotFoundException('E-mail not found');
    }
    return this.view(row, actor.id);
  }

  private view(row: OutboxView & { approverIds: string[] }, actorId: string): OutboxView {
    const { approverIds, ...rest } = row;
    return { ...rest, canApprove: row.status === 'held' && approverIds.includes(actorId) && row.senderId !== actorId };
  }

  private async own(identity: AuthenticatedUser, id: string, from: OutboxStatus[], to: OutboxStatus): Promise<string> {
    const actor = await this.users.resolveActor(identity);
    const [row] = returned(
      await this.tx.run((m) =>
        m.query(
          `UPDATE mail_outbox SET status = $4, next_attempt_at = NULL, updated_at = NOW() WHERE tenant_id = $1 AND id = $2 AND created_by = $3 AND status = ANY ($5) RETURNING id`,
          [this.t, id, actor.id, to, from],
        ),
      ),
    );
    if (!row) throw new ConflictException('This e-mail can no longer be changed');
    return actor.id;
  }

  /** Orange: the sender read the warnings and sends anyway. */
  async confirm(identity: AuthenticatedUser, id: string): Promise<OutboxView> {
    const actorId = await this.own(identity, id, ['review'], 'approved');
    this.audit.logAction(this.t, actorId, 'mail.warning_confirmed', { outboxId: id });
    await this.deliver(this.t, id);
    return this.get(identity, id);
  }

  async cancel(identity: AuthenticatedUser, id: string): Promise<OutboxView> {
    const actorId = await this.own(identity, id, ['review', 'held', 'failed'], 'cancelled');
    this.audit.logAction(this.t, actorId, 'mail.cancelled', { outboxId: id });
    return this.get(identity, id);
  }

  async retry(identity: AuthenticatedUser, id: string): Promise<OutboxView> {
    const actorId = await this.own(identity, id, ['failed'], 'failed');
    this.audit.logAction(this.t, actorId, 'mail.retried', { outboxId: id });
    await this.deliver(this.t, id);
    return this.get(identity, id);
  }

  async decide(identity: AuthenticatedUser, id: string, approve: boolean, comment: string | null): Promise<OutboxView> {
    const actor = await this.users.resolveActor(identity);
    if (!approve && !comment) throw new BadRequestException('Give the sender a reason for the rejection');
    const sender = await this.tx.run(async (m) => {
      const [row] = returned(
        await m.query(
          `UPDATE mail_outbox SET status = $4, decided_by = $3, decided_at = NOW(), decision_comment = $5, updated_at = NOW()
            WHERE tenant_id = $1 AND id = $2 AND status = 'held' AND $3 = ANY (approver_ids) AND created_by <> $3 RETURNING created_by, subject`,
          [this.t, id, actor.id, approve ? 'approved' : 'rejected', comment],
        ),
      );
      if (!row) {
        const [o] = await m.query('SELECT status, created_by FROM mail_outbox WHERE tenant_id = $1 AND id = $2', [this.t, id]);
        if (!o) throw new NotFoundException('E-mail not found');
        if (o.created_by === actor.id) throw new ForbiddenException('You cannot approve your own e-mail');
        throw new ConflictException(o.status === 'held' ? 'Only a manager above the sender can decide on this e-mail' : 'This e-mail was already decided on');
      }
      const who = [actor.firstName, actor.lastName].filter(Boolean).join(' ') || actor.email;
      await notify(
        m, this.t, row.created_by,
        approve ? `E-mail approved: ${row.subject}` : `E-mail rejected: ${row.subject}`,
        approve ? `${who} approved your e-mail; it is being sent.${comment ? ` Comment: ${comment}` : ''}` : `${who} rejected your e-mail: ${comment}`,
        `box=outbox&outbox=${id}`,
      );
      return row.created_by as string;
    });
    this.audit.logAction(this.t, actor.id, approve ? 'mail.approved' : 'mail.rejected', { outboxId: id, senderId: sender, comment });
    if (approve) await this.deliver(this.t, id);
    return this.get(identity, id);
  }

  /** Sends one outbox item through the sender's SMTP server; failures are retried with back-off by the mail worker. */
  async deliver(tenantId: string, id: string): Promise<'sent' | 'failed' | 'skipped'> {
    let job: { o: Record<string, any>; access: MailboxAccess; files: { file_name: string; mime_type: string; storage_key: string }[]; reply: { message_id: string | null; refs: string[] } | null } | null;
    try {
      job = await runForTenant(this.dataSource, tenantId, async (m) => {
        const [o] = returned(
          await m.query(
            `UPDATE mail_outbox SET status = 'sending', attempts = attempts + 1, updated_at = NOW() WHERE tenant_id = $1 AND id = $2 AND status IN ('approved', 'failed') RETURNING *`,
            [tenantId, id],
          ),
        );
        if (!o) return null;
        const access = await loadMailboxAccess(m, tenantId, o.mailbox_id);
        const files = await m.query('SELECT file_name, mime_type, storage_key FROM mail_attachments WHERE outbox_id = $1 ORDER BY created_at', [id]);
        const [reply] = o.reply_to_message_id ? await m.query('SELECT message_id, refs FROM mail_messages WHERE id = $1', [o.reply_to_message_id]) : [];
        return { o, access, files, reply: reply ?? null };
      });
    } catch (error) {
      await this.fail(tenantId, id, error, true);
      return 'failed';
    }
    if (!job) return 'skipped';
    const { o, access } = job;
    const messageId = `<${randomUUID()}@${access.address.split('@')[1]}>`;
    const sentAt = new Date();
    const refs = job.reply ? [...(job.reply.refs ?? []), ...(job.reply.message_id ? [job.reply.message_id] : [])] : [];
    let options: SendMailOptions;
    try {
      options = {
        from: { name: access.displayName ?? '', address: access.address },
        to: o.to_list,
        cc: o.cc_list.length ? o.cc_list : undefined,
        subject: o.subject,
        text: o.text_body,
        messageId,
        date: sentAt,
        inReplyTo: job.reply?.message_id ?? undefined,
        references: refs.length ? refs : undefined,
        attachments: await Promise.all(job.files.map(async (f) => ({ filename: f.file_name, contentType: f.mime_type, content: await readAll(await this.storage.get(f.storage_key)) }))),
      };
      const transport = smtpTransport(access.settings, access.login);
      try {
        await transport.sendMail(options);
      } finally {
        transport.close();
      }
    } catch (error) {
      const permanent = Number(o.attempts) >= MAX_ATTEMPTS || ((error as { responseCode?: number }).responseCode ?? 0) >= 500;
      await this.fail(tenantId, id, error, permanent);
      return 'failed';
    }
    await runForTenant(this.dataSource, tenantId, async (m) => {
      const stored = await storeMessage(m, tenantId, {
        mailboxId: access.mailboxId, folder: 'sent', uid: null, direction: 'out', messageId,
        inReplyTo: job.reply?.message_id ?? null, refs,
        from: { address: access.address, name: access.displayName ?? '' },
        to: (o.to_list as string[]).map((address) => ({ address, name: '' })),
        cc: (o.cc_list as string[]).map((address) => ({ address, name: '' })),
        subject: o.subject, sentAt, text: o.text_body, html: null, seen: true, attachments: [],
        threadId: o.thread_id, clientId: o.client_id, dealId: o.deal_id,
      });
      await m.query(
        `INSERT INTO mail_attachments (tenant_id, message_id, file_name, mime_type, size_bytes, storage_key)
         SELECT tenant_id, $2, file_name, mime_type, size_bytes, storage_key FROM mail_attachments WHERE outbox_id = $1`,
        [id, stored.id],
      );
      await m.query(
        `UPDATE mail_outbox SET status = 'sent', sent_at = $2, message_id = $3, sent_message_id = $4, thread_id = $5, last_error = NULL, next_attempt_at = NULL, updated_at = NOW() WHERE id = $1`,
        [id, sentAt, messageId, stored.id, stored.threadId],
      );
    });
    this.audit.logAction(tenantId, o.created_by, 'mail.sent', { outboxId: id, to: o.to_list, subject: o.subject, clientId: o.client_id, dealId: o.deal_id, source: o.source });
    void this.appendToSent(access, options, sentAt).catch((e) => this.logger.warn(`Could not file the sent copy in ${access.address}: ${friendlyError(e)}`));
    return 'sent';
  }

  private async fail(tenantId: string, id: string, error: unknown, permanent: boolean): Promise<void> {
    const reason = friendlyError(error);
    await runForTenant(this.dataSource, tenantId, async (m) => {
      const [o] = returned(
        await m.query(
          `UPDATE mail_outbox SET status = 'failed', last_error = $3, updated_at = NOW(),
                  next_attempt_at = CASE WHEN $4 THEN NULL ELSE NOW() + make_interval(mins => ($5::int[])[LEAST(attempts, 5)]) END
            WHERE tenant_id = $1 AND id = $2 RETURNING created_by, subject, attempts`,
          [tenantId, id, reason, permanent, RETRY_MINUTES],
        ),
      );
      if (o && (permanent || Number(o.attempts) === 1)) {
        await notify(m, tenantId, o.created_by, `E-mail not sent: ${o.subject}`, `${reason}${permanent ? '' : ' Agera tries again automatically.'}`, `box=outbox&outbox=${id}`);
      }
      if (o) this.audit.logAction(tenantId, o.created_by, 'mail.failed', { outboxId: id, error: reason, final: permanent });
    });
  }

  /** Files a copy in the mailbox's Sent folder, so Outlook or a phone shows it too. */
  private async appendToSent(access: MailboxAccess, options: SendMailOptions, sentAt: Date): Promise<void> {
    const raw = await nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' }).sendMail(options);
    const client = imapClient(access.settings, access.login);
    client.on('error', () => undefined);
    await client.connect();
    try {
      const folders = await client.list();
      const sent = folders.find((f) => f.specialUse === '\\Sent') ?? folders.find((f) => /^(inbox[./])?(sent|sent items|sent messages|verzonden( items)?)$/i.test(f.path));
      const path = sent?.path ?? 'Sent';
      if (!sent) await client.mailboxCreate(path).catch(() => undefined);
      await client.append(path, raw.message as Buffer, ['\\Seen'], sentAt);
    } finally {
      await client.logout().catch(() => client.close());
    }
  }

  /** Mail worker: retries failed mail when due, and picks up approved mail a crashed request left behind. */
  async retryDue(): Promise<number> {
    const due: { tenant_id: string; id: string }[] = await this.dataSource.transaction(async (m) => {
      await m.query(`SELECT set_config('app.access_scope', 'system', true), set_config('app.current_tenant', '', true), set_config('app.portfolio', '', true)`);
      return m.query(
        `SELECT tenant_id, id FROM mail_outbox
          WHERE (status = 'failed' AND next_attempt_at <= NOW()) OR (status = 'approved' AND updated_at < NOW() - interval '2 minutes')
             OR (status = 'sending' AND updated_at < NOW() - interval '15 minutes')
          ORDER BY updated_at LIMIT 20`,
      );
    });
    for (const d of due) {
      await runForTenant(this.dataSource, d.tenant_id, (m) =>
        m.query(`UPDATE mail_outbox SET status = 'failed' WHERE id = $1 AND status = 'sending' AND updated_at < NOW() - interval '15 minutes'`, [d.id]),
      );
      await this.deliver(d.tenant_id, d.id);
    }
    return due.length;
  }
}
