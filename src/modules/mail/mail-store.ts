import sanitizeHtml from 'sanitize-html';
import type { EntityManager } from 'typeorm';

/** Shared storage of mail messages (synced and sent): threading by Message-ID and linking to clients, contacts and deals. */

/** Rows of an UPDATE/DELETE ... RETURNING (TypeORM returns [rows, affected] for those on PostgreSQL). */
export function returned<T = Record<string, any>>(result: unknown): T[] {
  const r = result as unknown[];
  return (Array.isArray(r) && Array.isArray(r[0]) ? r[0] : r) as T[];
}

export interface MailAddress {
  address: string;
  name: string;
}

export interface StoredAttachment {
  fileName: string;
  mimeType: string;
  size: number;
  storageKey: string;
}

export interface MessageToStore {
  mailboxId: string;
  folder: 'inbox' | 'sent';
  uid: number | null;
  direction: 'in' | 'out';
  messageId: string | null;
  inReplyTo: string | null;
  refs: string[];
  from: MailAddress | null;
  to: MailAddress[];
  cc: MailAddress[];
  subject: string;
  sentAt: Date;
  text: string | null;
  html: string | null;
  seen: boolean;
  attachments: StoredAttachment[];
  threadId?: string | null;
  clientId?: string | null;
  dealId?: string | null;
}

export interface StoredMessage {
  id: string;
  threadId: string;
  created: boolean;
  clientId: string | null;
  dealId: string | null;
}

const FREE_MAIL = new Set([
  'gmail.com', 'googlemail.com', 'hotmail.com', 'hotmail.nl', 'outlook.com', 'outlook.nl', 'live.com', 'live.nl', 'msn.com', 'yahoo.com', 'yahoo.nl',
  'icloud.com', 'me.com', 'gmx.de', 'gmx.net', 'web.de', 'proton.me', 'protonmail.com', 'ziggo.nl', 'kpnmail.nl', 'planet.nl', 'hetnet.nl', 'home.nl',
  'xs4all.nl', 'telenet.be', 'skynet.be', 'orange.fr', 'free.fr', 'example.com',
]);

const domainOf = (address: string) => address.slice(address.lastIndexOf('@') + 1).toLowerCase();

export function normaliseSubject(subject: string): string {
  return subject.replace(/^\s*((re|fw|fwd|aw|wg|antw|tr|sv)\s*(\[\d+\])?\s*:\s*)+/i, '').trim().slice(0, 500);
}

export function snippetOf(text: string | null): string {
  return (text ?? '').replace(/^>.*$/gm, '').replace(/\s+/g, ' ').trim().slice(0, 300);
}

/** Cleans HTML mail: no scripts, forms or event handlers; remote content is blocked by the viewer's CSP until allowed. */
export function sanitizeMailHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: sanitizeHtml.defaults.allowedTags.concat(['img', 'font', 'center', 'span', 'u', 's', 'hr']),
    allowedAttributes: {
      '*': ['style', 'align', 'valign', 'width', 'height', 'bgcolor', 'color', 'border', 'cellpadding', 'cellspacing', 'colspan', 'rowspan', 'dir', 'lang', 'title'],
      a: ['href', 'name', 'target'],
      img: ['src', 'alt', 'width', 'height'],
      font: ['face', 'size', 'color'],
    },
    allowedSchemes: ['http', 'https', 'mailto', 'tel', 'data', 'cid'],
    allowedSchemesByTag: { img: ['http', 'https', 'data', 'cid'] },
    transformTags: { a: sanitizeHtml.simpleTransform('a', { target: '_blank', rel: 'noopener noreferrer' }) },
  });
}

/** Client and contact of the outside party: exact contact address, then client address, then a unique company domain. */
export async function linkAddresses(m: EntityManager, tenantId: string, addresses: string[]): Promise<{ clientId: string | null; contactId: string | null }> {
  const lower = [...new Set(addresses.map((a) => a.toLowerCase()).filter(Boolean))];
  if (!lower.length) return { clientId: null, contactId: null };
  const own: { address: string }[] = await m.query('SELECT lower(address) AS address FROM mailboxes WHERE tenant_id = $1', [tenantId]);
  const ownDomains: { domain: string }[] = await m.query('SELECT lower(domain) AS domain FROM mail_domains WHERE tenant_id = $1', [tenantId]);
  const ownSet = new Set(own.map((o) => o.address));
  const ownDomainSet = new Set(ownDomains.map((d) => d.domain));
  const outside = lower.filter((a) => !ownSet.has(a));
  if (!outside.length) return { clientId: null, contactId: null };
  const [contact] = await m.query(
    `SELECT c.id, c.client_id FROM contacts c WHERE c.tenant_id = $1 AND lower(c.email) = ANY($2) ORDER BY c.is_primary DESC, c.created_at LIMIT 1`,
    [tenantId, outside],
  );
  if (contact) return { clientId: contact.client_id, contactId: contact.id };
  const [client] = await m.query('SELECT id FROM clients WHERE tenant_id = $1 AND lower(email) = ANY($2) ORDER BY created_at LIMIT 1', [tenantId, outside]);
  if (client) return { clientId: client.id, contactId: null };
  const domains = [...new Set(outside.map(domainOf))].filter((d) => !FREE_MAIL.has(d) && !ownDomainSet.has(d));
  if (!domains.length) return { clientId: null, contactId: null };
  const byDomain: { id: string }[] = await m.query(
    `SELECT DISTINCT cl.id FROM clients cl
       LEFT JOIN contacts c ON c.client_id = cl.id AND c.tenant_id = cl.tenant_id
      WHERE cl.tenant_id = $1 AND (split_part(lower(cl.email), '@', 2) = ANY($2) OR split_part(lower(c.email), '@', 2) = ANY($2))
      LIMIT 2`,
    [tenantId, domains],
  );
  return { clientId: byDomain.length === 1 ? byDomain[0].id : null, contactId: null };
}

export async function storeMessage(m: EntityManager, tenantId: string, mail: MessageToStore): Promise<StoredMessage> {
  if (mail.messageId) {
    const same: { id: string; folder: string; uid: string | null; thread_id: string; client_id: string | null; deal_id: string | null }[] = await m.query(
      'SELECT id, folder, uid, thread_id, client_id, deal_id FROM mail_messages WHERE tenant_id = $1 AND mailbox_id = $2 AND message_id = $3 AND folder = $4',
      [tenantId, mail.mailboxId, mail.messageId, mail.folder],
    );
    const hit = same.find((s) => s.uid === null) ?? same.find((s) => mail.uid !== null && Number(s.uid) === mail.uid) ?? (mail.uid === null ? same[0] : undefined);
    if (hit) {
      if (hit.uid === null && mail.uid !== null) await m.query('UPDATE mail_messages SET uid = $2 WHERE id = $1', [hit.id, mail.uid]);
      return { id: hit.id, threadId: hit.thread_id, created: false, clientId: hit.client_id, dealId: hit.deal_id };
    }
  }

  let threadId = mail.threadId ?? null;
  if (!threadId) {
    const ids = [mail.inReplyTo, ...mail.refs, mail.messageId].filter((x): x is string => !!x);
    if (ids.length) {
      const [t] = await m.query('SELECT thread_id FROM mail_messages WHERE tenant_id = $1 AND message_id = ANY($2) ORDER BY sent_at LIMIT 1', [tenantId, ids]);
      threadId = t?.thread_id ?? null;
    }
  }
  const thread: { id: string; client_id: string | null; deal_id: string | null } | undefined = threadId
    ? (await m.query('SELECT id, client_id, deal_id FROM mail_threads WHERE tenant_id = $1 AND id = $2', [tenantId, threadId]))[0]
    : undefined;

  const counterparties = mail.direction === 'in' ? [mail.from?.address ?? '', ...mail.cc.map((a) => a.address)] : [...mail.to, ...mail.cc].map((a) => a.address);
  const found = await linkAddresses(m, tenantId, counterparties);
  const clientId = mail.clientId ?? thread?.client_id ?? found.clientId;
  const dealId = mail.dealId ?? thread?.deal_id ?? null;

  if (thread) {
    threadId = thread.id;
    await m.query(
      `UPDATE mail_threads SET last_message_at = GREATEST(last_message_at, $3), client_id = COALESCE(client_id, $4), deal_id = COALESCE(deal_id, $5) WHERE tenant_id = $1 AND id = $2`,
      [tenantId, thread.id, mail.sentAt, clientId, dealId],
    );
  } else {
    const [t] = await m.query(
      'INSERT INTO mail_threads (tenant_id, subject, client_id, deal_id, last_message_at) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [tenantId, normaliseSubject(mail.subject), clientId, dealId, mail.sentAt],
    );
    threadId = t.id as string;
  }

  const [row] = await m.query(
    `INSERT INTO mail_messages (tenant_id, mailbox_id, thread_id, folder, uid, direction, message_id, in_reply_to, refs, from_address, from_name,
                                to_list, cc_list, subject, sent_at, text_body, html_body, snippet, seen, client_id, contact_id, deal_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22) RETURNING id`,
    [
      tenantId, mail.mailboxId, threadId, mail.folder, mail.uid, mail.direction, mail.messageId?.slice(0, 998) ?? null, mail.inReplyTo?.slice(0, 998) ?? null,
      mail.refs.slice(0, 100), mail.from?.address.slice(0, 254) ?? null, mail.from?.name.slice(0, 250) || null,
      JSON.stringify(mail.to), JSON.stringify(mail.cc), mail.subject.slice(0, 500), mail.sentAt, mail.text, mail.html ? sanitizeMailHtml(mail.html) : null,
      snippetOf(mail.text), mail.seen, clientId, found.contactId, dealId,
    ],
  );
  for (const a of mail.attachments) {
    await m.query(
      'INSERT INTO mail_attachments (tenant_id, message_id, file_name, mime_type, size_bytes, storage_key) VALUES ($1,$2,$3,$4,$5,$6)',
      [tenantId, row.id, a.fileName.slice(0, 255), a.mimeType.slice(0, 150), a.size, a.storageKey],
    );
  }
  return { id: row.id, threadId, created: true, clientId, dealId };
}

/** A client's reply to a proposal mail moves the deal from Proposal sent to Negotiation and tells the owner. */
export async function replyToProposal(m: EntityManager, tenantId: string, dealId: string, from: string): Promise<boolean> {
  const [deal] = await m.query("SELECT id, title, owner_id FROM deals WHERE tenant_id = $1 AND id = $2 AND stage = 'proposal_sent'", [tenantId, dealId]);
  if (!deal) return false;
  await m.query("UPDATE deals SET stage = 'contract_negotiation', updated_at = NOW() WHERE tenant_id = $1 AND id = $2", [tenantId, dealId]);
  await m.query("INSERT INTO deal_stage_changes (tenant_id, deal_id, from_stage, to_stage, changed_by) VALUES ($1, $2, 'proposal_sent', 'contract_negotiation', NULL)", [tenantId, dealId]);
  if (deal.owner_id) {
    await m.query('INSERT INTO notifications (tenant_id, user_id, title, body, link) VALUES ($1,$2,$3,$4,$5)', [
      tenantId, deal.owner_id, `Client replied: ${deal.title}`.slice(0, 250), `${from} replied to the proposal e-mail. The deal moved to Negotiation.`, `/nexus/deals/${dealId}`,
    ]);
  }
  return true;
}
