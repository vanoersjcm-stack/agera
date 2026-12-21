import { usableBy } from './mailbox.service.js';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Readable } from 'node:stream';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { AuditService } from '../core/audit/audit.service.js';
import { StorageService } from '../core/storage/storage.service.js';
import { TenantContext } from '../core/tenancy/tenant-context.service.js';
import { TenantTransaction } from '../core/tenancy/tenant-transaction.service.js';
import { UserService } from '../user/user.service.js';

export interface MessageListItem {
  id: string;
  threadId: string;
  folder: 'inbox' | 'sent';
  direction: 'in' | 'out';
  fromAddress: string | null;
  fromName: string | null;
  to: { address: string; name: string }[];
  subject: string;
  snippet: string;
  sentAt: string;
  seen: boolean;
  hasAttachments: boolean;
  clientId: string | null;
  clientName: string | null;
  dealId: string | null;
  dealTitle: string | null;
}

export interface ThreadMessage extends MessageListItem {
  cc: { address: string; name: string }[];
  text: string | null;
  html: string | null;
  mine: boolean;
  attachments: { id: string; fileName: string; mimeType: string; sizeBytes: number }[];
}

export interface ThreadView {
  id: string;
  subject: string;
  clientId: string | null;
  clientName: string | null;
  dealId: string | null;
  dealTitle: string | null;
  messages: ThreadMessage[];
}

export interface ThreadSummary {
  id: string;
  subject: string;
  lastMessageAt: string;
  messageCount: number;
  lastFrom: string | null;
  snippet: string;
  dealId: string | null;
  dealTitle: string | null;
  clientId: string | null;
  clientName: string | null;
}

const LIST_COLUMNS = `m.id, m.thread_id AS "threadId", m.folder, m.direction, m.from_address AS "fromAddress", m.from_name AS "fromName", m.to_list AS "to",
       m.subject, m.snippet, m.sent_at AS "sentAt", m.seen, EXISTS (SELECT 1 FROM mail_attachments a WHERE a.message_id = m.id) AS "hasAttachments",
       t.client_id AS "clientId", c.name AS "clientName", t.deal_id AS "dealId", d.title AS "dealTitle"`;
const LIST_FROM = `FROM mail_messages m JOIN mail_threads t ON t.id = m.thread_id LEFT JOIN clients c ON c.id = t.client_id LEFT JOIN deals d ON d.id = t.deal_id`;

/** Reading side of mail: own mailbox folders, conversations, and the mail history of clients and deals. */
@Injectable()
export class MailHistoryService {
  constructor(
    private readonly context: TenantContext,
    private readonly tx: TenantTransaction,
    private readonly users: UserService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
  ) {}

  private get t(): string {
    return this.context.tenantId;
  }

  /** Top-bar badge: unread mail plus outbox items and approvals that need this person. */
  async summary(identity: AuthenticatedUser): Promise<{ connected: boolean; status: string | null; unread: number; review: number; failed: number; held: number; approvals: number }> {
    const actor = await this.users.resolveActor(identity);
    return this.tx.run(async (m) => {
      const [mb] = await m.query(
        `SELECT b.id, b.status FROM mailboxes b WHERE b.tenant_id = $1 AND b.status <> 'disconnected' AND ${usableBy('b', '$2')} ORDER BY (b.owner_id = $2) DESC NULLS LAST LIMIT 1`,
        [this.t, actor.id],
      );
      const [counts] = await m.query(
        `SELECT (SELECT count(*)::int FROM mail_messages x JOIN mailboxes b ON b.id = x.mailbox_id
                  WHERE x.tenant_id = $1 AND x.folder = 'inbox' AND NOT x.seen AND b.status <> 'disconnected' AND ${usableBy('b', '$3')} AND $2::uuid IS NOT NULL) AS unread,
                (SELECT count(*)::int FROM mail_outbox WHERE tenant_id = $1 AND created_by = $3 AND status = 'review') AS review,
                (SELECT count(*)::int FROM mail_outbox WHERE tenant_id = $1 AND created_by = $3 AND status = 'failed') AS failed,
                (SELECT count(*)::int FROM mail_outbox WHERE tenant_id = $1 AND created_by = $3 AND status = 'held') AS held,
                (SELECT count(*)::int FROM mail_outbox WHERE tenant_id = $1 AND status = 'held' AND $3 = ANY (approver_ids) AND created_by <> $3) AS approvals`,
        [this.t, mb?.id ?? null, actor.id],
      );
      return { connected: !!mb && mb.status !== 'disconnected', status: mb?.status ?? null, ...counts };
    });
  }

  async messages(identity: AuthenticatedUser, folder: 'inbox' | 'sent', q: string | null, page: number, mailboxId: string | null = null): Promise<{ items: MessageListItem[]; total: number; page: number }> {
    const actor = await this.users.resolveActor(identity);
    return this.tx.run(async (m) => {
      const [mb] = mailboxId
        ? await m.query(`SELECT b.id FROM mailboxes b WHERE b.tenant_id = $1 AND b.id = $3 AND ${usableBy('b', '$2')}`, [this.t, actor.id, mailboxId])
        : await m.query('SELECT id FROM mailboxes WHERE tenant_id = $1 AND owner_id = $2', [this.t, actor.id]);
      if (mailboxId && !mb) throw new NotFoundException('Mailbox not found');
      if (!mb) return { items: [], total: 0, page };
      const like = q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
      const where = `m.tenant_id = $1 AND m.mailbox_id = $2 AND m.folder = $3
        AND ($4::text IS NULL OR m.subject ILIKE $4 OR m.from_address ILIKE $4 OR m.from_name ILIKE $4 OR m.to_list::text ILIKE $4 OR m.text_body ILIKE $4 OR c.name ILIKE $4)`;
      const [{ total }] = await m.query(`SELECT count(*)::int AS total ${LIST_FROM} WHERE ${where}`, [this.t, mb.id, folder, like]);
      const items = await m.query(`SELECT ${LIST_COLUMNS} ${LIST_FROM} WHERE ${where} ORDER BY m.sent_at DESC LIMIT 50 OFFSET $5`, [this.t, mb.id, folder, like, (page - 1) * 50]);
      return { items, total, page };
    });
  }

  /**
   * A conversation is open to the people whose mailbox holds it and, once linked to a client, to everyone who may
   * see that client (the portfolio rules of row-level security apply).
   */
  async thread(identity: AuthenticatedUser, id: string): Promise<ThreadView> {
    const actor = await this.users.resolveActor(identity);
    return this.tx.run(async (m) => {
      const [t] = await m.query(
        `SELECT t.id, t.subject, t.client_id AS "clientId", c.name AS "clientName", t.deal_id AS "dealId", d.title AS "dealTitle"
           FROM mail_threads t LEFT JOIN clients c ON c.id = t.client_id LEFT JOIN deals d ON d.id = t.deal_id WHERE t.tenant_id = $1 AND t.id = $2`,
        [this.t, id],
      );
      const rows: (ThreadMessage & { messageId: string | null })[] = t
        ? await m.query(
            `SELECT ${LIST_COLUMNS}, m.cc_list AS cc, m.text_body AS text, m.html_body AS html, m.message_id AS "messageId", ${usableBy('b', '$3')} AS mine,
                    COALESCE((SELECT json_agg(json_build_object('id', a.id, 'fileName', a.file_name, 'mimeType', a.mime_type, 'sizeBytes', a.size_bytes) ORDER BY a.created_at)
                                FROM mail_attachments a WHERE a.message_id = m.id), '[]') AS attachments
               ${LIST_FROM} JOIN mailboxes b ON b.id = m.mailbox_id
              WHERE m.tenant_id = $1 AND m.thread_id = $2 AND (t.client_id IS NOT NULL OR ${usableBy('b', '$3')})
              ORDER BY m.sent_at, (b.owner_id = $3) DESC NULLS LAST`,
            [this.t, id, actor.id],
          )
        : [];
      if (!t || !rows.length) throw new NotFoundException('Conversation not found');
      const seen = new Set<string>();
      const messages = rows.filter((r) => {
        if (!r.messageId) return true;
        if (seen.has(r.messageId)) return false;
        seen.add(r.messageId);
        return true;
      }).map(({ messageId: _, ...r }) => r);
      await m.query(
        `UPDATE mail_messages SET seen = true WHERE thread_id = $1 AND NOT seen AND mailbox_id IN (SELECT b.id FROM mailboxes b WHERE b.tenant_id = $2 AND ${usableBy('b', '$3')})`,
        [id, this.t, actor.id],
      );
      return { ...t, messages };
    });
  }

  /** Links a conversation to a client and/or deal (or unlinks it); the messages follow. */
  async link(identity: AuthenticatedUser, id: string, clientId: string | null, dealId: string | null): Promise<ThreadView> {
    const actor = await this.users.resolveActor(identity);
    await this.thread(identity, id);
    await this.tx.run(async (m) => {
      let client = clientId;
      if (dealId) {
        const [d] = await m.query('SELECT client_id FROM deals WHERE tenant_id = $1 AND id = $2', [this.t, dealId]);
        if (!d) throw new BadRequestException('dealId must be a deal you can see');
        if (client && client !== d.client_id) throw new BadRequestException('The deal belongs to another client');
        client = d.client_id;
      }
      if (client) {
        const [c] = await m.query('SELECT 1 FROM clients WHERE tenant_id = $1 AND id = $2', [this.t, client]);
        if (!c) throw new BadRequestException('clientId must be a client you can see');
      }
      await m.query('UPDATE mail_threads SET client_id = $3, deal_id = $4 WHERE tenant_id = $1 AND id = $2', [this.t, id, client, dealId]);
      await m.query('UPDATE mail_messages SET client_id = $3, deal_id = $4 WHERE tenant_id = $1 AND thread_id = $2', [this.t, id, client, dealId]);
    });
    this.audit.logAction(this.t, actor.id, 'mail.linked', { threadId: id, clientId, dealId });
    return this.thread(identity, id);
  }

  /** Conversations linked to a client or a deal (the E-mail tab). */
  async history(filter: { clientId: string | null; dealId: string | null }): Promise<ThreadSummary[]> {
    if (!filter.clientId && !filter.dealId) throw new BadRequestException('clientId or dealId is required');
    return this.tx.run((m) =>
      m.query(
        `SELECT t.id, t.subject, t.last_message_at AS "lastMessageAt", t.client_id AS "clientId", c.name AS "clientName", t.deal_id AS "dealId", d.title AS "dealTitle",
                (SELECT count(DISTINCT COALESCE(x.message_id, x.id::text))::int FROM mail_messages x WHERE x.thread_id = t.id) AS "messageCount",
                l.from_name AS "lastFromName", COALESCE(l.from_name, l.from_address) AS "lastFrom", COALESCE(l.snippet, '') AS snippet
           FROM mail_threads t
           LEFT JOIN clients c ON c.id = t.client_id
           LEFT JOIN deals d ON d.id = t.deal_id
           LEFT JOIN LATERAL (SELECT from_name, from_address, snippet FROM mail_messages x WHERE x.thread_id = t.id ORDER BY x.sent_at DESC LIMIT 1) l ON true
          WHERE t.tenant_id = $1 AND ($2::uuid IS NULL OR t.client_id = $2) AND ($3::uuid IS NULL OR t.deal_id = $3)
            AND EXISTS (SELECT 1 FROM mail_messages x WHERE x.thread_id = t.id)
          ORDER BY t.last_message_at DESC LIMIT 200`,
        [this.t, filter.clientId, filter.dealId],
      ),
    );
  }

  async attachment(identity: AuthenticatedUser, id: string): Promise<{ stream: Readable; fileName: string; mimeType: string; sizeBytes: number }> {
    const actor = await this.users.resolveActor(identity);
    const [a] = await this.tx.run((m) =>
      m.query(
        `SELECT a.file_name, a.mime_type, a.size_bytes, a.storage_key FROM mail_attachments a
           LEFT JOIN mail_messages msg ON msg.id = a.message_id
           LEFT JOIN mail_threads t ON t.id = msg.thread_id
           LEFT JOIN mailboxes b ON b.id = msg.mailbox_id
           LEFT JOIN mail_outbox o ON o.id = a.outbox_id
          WHERE a.tenant_id = $1 AND a.id = $2
            AND ((msg.id IS NOT NULL AND (t.client_id IS NOT NULL OR ${usableBy('b', '$3')})) OR (o.id IS NOT NULL AND (o.created_by = $3 OR $3 = ANY (o.approver_ids))))`,
        [this.t, id, actor.id],
      ),
    );
    if (!a) throw new NotFoundException('Attachment not found');
    const stream = await this.storage.get(a.storage_key);
    if (!stream) throw new NotFoundException('Attachment file is missing');
    return { stream, fileName: a.file_name, mimeType: a.mime_type, sizeBytes: a.size_bytes };
  }
}
