import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { AuditService } from '../core/audit/audit.service.js';
import { TenantContext } from '../core/tenancy/tenant-context.service.js';
import { TenantTransaction } from '../core/tenancy/tenant-transaction.service.js';
import { UserService } from '../user/user.service.js';
import { returned } from './mail-store.js';
import { decryptSecret, encryptSecret, mailKeyConfigured } from './mail-crypto.js';
import type { MailRule, RuleAction, RuleKind } from './mail-policy.js';
import { discover, probe, testLogin, type Login, type Security, type ServerSettings } from './mail-transport.js';

export interface DomainInput {
  domain: string;
  imapHost: string;
  imapPort: number;
  imapSecurity: Security;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: Security;
  allowSelfSigned: boolean;
}

export interface DomainView extends DomainInput {
  id: string;
  mailboxCount: number;
}

export interface MailboxView {
  id: string;
  ownerId: string;
  ownerName: string | null;
  address: string;
  displayName: string | null;
  username: string;
  domain: string;
  status: 'connected' | 'error' | 'disconnected';
  lastError: string | null;
  lastSyncAt: string | null;
  createdAt: string;
}

export interface RuleInput {
  name: string;
  kind: RuleKind;
  phrases: string[];
  amountOver: number | null;
  action: RuleAction;
  jobRoles: string[];
  active: boolean;
}

export interface RuleView extends MailRule {
  active: boolean;
  createdAt: string;
}

export interface ConnectInput {
  address: string;
  displayName: string | null;
  username: string | null;
  password: string | null;
}

export interface MailboxAccess {
  mailboxId: string;
  tenantId: string;
  ownerId: string;
  address: string;
  displayName: string | null;
  settings: ServerSettings;
  login: Login;
}

const DOMAIN_SQL = `SELECT d.id, d.domain, d.imap_host AS "imapHost", d.imap_port AS "imapPort", d.imap_security AS "imapSecurity",
       d.smtp_host AS "smtpHost", d.smtp_port AS "smtpPort", d.smtp_security AS "smtpSecurity", d.allow_self_signed AS "allowSelfSigned",
       (SELECT count(*)::int FROM mailboxes b WHERE b.domain_id = d.id AND b.status <> 'disconnected') AS "mailboxCount"
  FROM mail_domains d`;

const MAILBOX_SQL = `SELECT b.id, b.owner_id AS "ownerId", NULLIF(btrim(concat_ws(' ', u.first_name, u.last_name)), '') AS "ownerName", b.address,
       b.display_name AS "displayName", b.username, d.domain, b.status, b.last_error AS "lastError", b.last_sync_at AS "lastSyncAt", b.created_at AS "createdAt"
  FROM mailboxes b JOIN mail_domains d ON d.id = b.domain_id LEFT JOIN users u ON u.id = b.owner_id`;

const RULE_SQL = `SELECT id, name, kind, phrases, amount_over::float AS "amountOver", action, job_roles AS "jobRoles", active, created_at AS "createdAt" FROM mail_rules`;

export const domainOfAddress = (address: string) => address.slice(address.lastIndexOf('@') + 1).toLowerCase();

/** Server settings and decrypted login of a mailbox, for the backend only (never sent to the browser). */
export async function loadMailboxAccess(m: EntityManager, tenantId: string, mailboxId: string): Promise<MailboxAccess> {
  const [r] = await m.query(
    `SELECT b.id, b.owner_id, b.address, b.display_name, b.username, b.secret, d.imap_host, d.imap_port, d.imap_security, d.smtp_host, d.smtp_port, d.smtp_security, d.allow_self_signed
       FROM mailboxes b JOIN mail_domains d ON d.id = b.domain_id WHERE b.tenant_id = $1 AND b.id = $2 AND b.status <> 'disconnected'`,
    [tenantId, mailboxId],
  );
  if (!r) throw new ConflictException('This mailbox is not connected. Connect it again in Preferences › My mailbox.');
  return {
    mailboxId: r.id,
    tenantId,
    ownerId: r.owner_id,
    address: r.address,
    displayName: r.display_name,
    settings: {
      imapHost: r.imap_host, imapPort: r.imap_port, imapSecurity: r.imap_security,
      smtpHost: r.smtp_host, smtpPort: r.smtp_port, smtpSecurity: r.smtp_security, allowSelfSigned: r.allow_self_signed,
    },
    login: { username: r.username, password: decryptSecret(r.secret) },
  };
}

@Injectable()
export class MailboxService {
  constructor(
    private readonly context: TenantContext,
    private readonly tx: TenantTransaction,
    private readonly users: UserService,
    private readonly audit: AuditService,
  ) {}

  private get t(): string {
    return this.context.tenantId;
  }

  // Workspace setup › E-mail (HQ) ------------------------------------------------------------------------------------

  async settings(): Promise<{ keyConfigured: boolean; syncDays: number; domains: DomainView[]; mailboxes: MailboxView[]; rules: RuleView[] }> {
    return this.tx.run(async (m) => {
      const [s] = await m.query('SELECT mail_sync_days FROM tenant_settings WHERE tenant_id = $1', [this.t]);
      return {
        keyConfigured: mailKeyConfigured(),
        syncDays: s?.mail_sync_days ?? 90,
        domains: await m.query(`${DOMAIN_SQL} WHERE d.tenant_id = $1 ORDER BY d.domain`, [this.t]),
        mailboxes: await m.query(`${MAILBOX_SQL} WHERE b.tenant_id = $1 ORDER BY b.address`, [this.t]),
        rules: await m.query(`${RULE_SQL} WHERE tenant_id = $1 ORDER BY created_at`, [this.t]),
      };
    });
  }

  async saveSyncDays(days: number, identity: AuthenticatedUser): Promise<void> {
    const actor = await this.users.resolveActor(identity);
    await this.tx.run((m) =>
      m.query(
        `INSERT INTO tenant_settings (tenant_id, mail_sync_days) VALUES ($1, $2) ON CONFLICT (tenant_id) DO UPDATE SET mail_sync_days = EXCLUDED.mail_sync_days`,
        [this.t, days],
      ),
    );
    this.audit.logAction(this.t, actor.id, 'mail.settings_updated', { syncDays: days });
  }

  discover(domain: string): ReturnType<typeof discover> {
    return discover(domain);
  }

  async saveDomain(id: string | null, input: DomainInput, identity: AuthenticatedUser): Promise<DomainView> {
    const actor = await this.users.resolveActor(identity);
    const params = [this.t, input.domain, input.imapHost, input.imapPort, input.imapSecurity, input.smtpHost, input.smtpPort, input.smtpSecurity, input.allowSelfSigned];
    const saved = await this.tx.run(async (m) => {
      const [dupe] = await m.query('SELECT id FROM mail_domains WHERE tenant_id = $1 AND domain = $2 AND id IS DISTINCT FROM $3', [this.t, input.domain, id]);
      if (dupe) throw new ConflictException(`${input.domain} is already set up`);
      const rows = id
        ? await m.query(
            `UPDATE mail_domains SET domain = $2, imap_host = $3, imap_port = $4, imap_security = $5, smtp_host = $6, smtp_port = $7, smtp_security = $8,
                    allow_self_signed = $9, updated_at = NOW() WHERE tenant_id = $1 AND id = $10 RETURNING id`,
            [...params, id],
          )
        : await m.query(
            `INSERT INTO mail_domains (tenant_id, domain, imap_host, imap_port, imap_security, smtp_host, smtp_port, smtp_security, allow_self_signed)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
            params,
          );
      const [row] = returned(rows);
      if (!row?.id) throw new NotFoundException('Mail domain not found');
      const [view] = await m.query(`${DOMAIN_SQL} WHERE d.tenant_id = $1 AND d.id = $2`, [this.t, row.id]);
      return view as DomainView;
    });
    this.audit.logAction(this.t, actor.id, id ? 'mail.domain_updated' : 'mail.domain_added', { domain: input.domain, imapHost: input.imapHost, smtpHost: input.smtpHost });
    return saved;
  }

  async deleteDomain(id: string, identity: AuthenticatedUser): Promise<void> {
    const actor = await this.users.resolveActor(identity);
    const domain = await this.tx.run(async (m) => {
      const [d] = await m.query('SELECT domain FROM mail_domains WHERE tenant_id = $1 AND id = $2', [this.t, id]);
      if (!d) throw new NotFoundException('Mail domain not found');
      const [used] = await m.query('SELECT count(*)::int AS n FROM mailboxes WHERE domain_id = $1', [id]);
      if (used.n > 0) throw new ConflictException(`${used.n} mailbox(es) use ${d.domain}. They must be disconnected first.`);
      await m.query('DELETE FROM mail_domains WHERE tenant_id = $1 AND id = $2', [this.t, id]);
      return d.domain as string;
    });
    this.audit.logAction(this.t, actor.id, 'mail.domain_removed', { domain });
  }

  /** Reaches both servers without logging in (greeting only). */
  async testDomain(id: string): Promise<{ imap: string | null; smtp: string | null }> {
    const [d] = await this.tx.run((m) => m.query(`${DOMAIN_SQL} WHERE d.tenant_id = $1 AND d.id = $2`, [this.t, id]));
    if (!d) throw new NotFoundException('Mail domain not found');
    const [imap, smtp] = await Promise.all([
      probe(d.imapHost, d.imapPort, d.imapSecurity, d.allowSelfSigned, 'imap'),
      probe(d.smtpHost, d.smtpPort, d.smtpSecurity, d.allowSelfSigned, 'smtp'),
    ]);
    return { imap, smtp };
  }

  async saveRule(id: string | null, input: RuleInput, identity: AuthenticatedUser): Promise<RuleView> {
    const actor = await this.users.resolveActor(identity);
    const params = [this.t, input.name, input.kind, input.phrases, input.amountOver, input.action, input.jobRoles, input.active];
    const rule = await this.tx.run(async (m) => {
      const rows = id
        ? await m.query(
            `UPDATE mail_rules SET name = $2, kind = $3, phrases = $4, amount_over = $5, action = $6, job_roles = $7, active = $8 WHERE tenant_id = $1 AND id = $9 RETURNING id`,
            [...params, id],
          )
        : await m.query(
            'INSERT INTO mail_rules (tenant_id, name, kind, phrases, amount_over, action, job_roles, active, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id',
            [...params, actor.id],
          );
      const [row] = returned(rows);
      if (!row?.id) throw new NotFoundException('Rule not found');
      const [view] = await m.query(`${RULE_SQL} WHERE tenant_id = $1 AND id = $2`, [this.t, row.id]);
      return view as RuleView;
    });
    this.audit.logAction(this.t, actor.id, id ? 'mail.rule_updated' : 'mail.rule_added', { ruleId: rule.id, name: input.name, kind: input.kind, action: input.action, active: input.active });
    return rule;
  }

  async deleteRule(id: string, identity: AuthenticatedUser): Promise<void> {
    const actor = await this.users.resolveActor(identity);
    const [r] = returned(await this.tx.run((m) => m.query('DELETE FROM mail_rules WHERE tenant_id = $1 AND id = $2 RETURNING name', [this.t, id])));
    if (!r) throw new NotFoundException('Rule not found');
    this.audit.logAction(this.t, actor.id, 'mail.rule_removed', { ruleId: id, name: r.name });
  }

  // Preferences › My mailbox -----------------------------------------------------------------------------------------

  async mine(identity: AuthenticatedUser): Promise<{ keyConfigured: boolean; mailbox: MailboxView | null; suggested: DomainView | null; domains: string[] }> {
    const actor = await this.users.resolveActor(identity);
    return this.tx.run(async (m) => {
      const [mailbox] = await m.query(`${MAILBOX_SQL} WHERE b.tenant_id = $1 AND b.owner_id = $2`, [this.t, actor.id]);
      const domains: DomainView[] = await m.query(`${DOMAIN_SQL} WHERE d.tenant_id = $1 ORDER BY d.domain`, [this.t]);
      const mine = domainOfAddress(mailbox?.address ?? actor.email);
      return { keyConfigured: mailKeyConfigured(), mailbox: mailbox ?? null, suggested: domains.find((d) => d.domain === mine) ?? null, domains: domains.map((d) => d.domain) };
    });
  }

  private async prepare(m: EntityManager, ownerId: string, input: ConnectInput): Promise<{ domainId: string; settings: ServerSettings; login: Login; existing: { id: string; secret: string } | null }> {
    const domain = domainOfAddress(input.address);
    const [d] = await m.query(
      `SELECT id, imap_host, imap_port, imap_security, smtp_host, smtp_port, smtp_security, allow_self_signed FROM mail_domains WHERE tenant_id = $1 AND domain = $2`,
      [this.t, domain],
    );
    if (!d) throw new BadRequestException(`No mail server is set up for ${domain}. An HQ admin adds it in Symphony › Workspace setup › E-mail.`);
    const [taken] = await m.query('SELECT owner_id FROM mailboxes WHERE tenant_id = $1 AND lower(address) = $2 AND owner_id <> $3', [this.t, input.address.toLowerCase(), ownerId]);
    if (taken) throw new ConflictException(`${input.address} is already connected by someone else`);
    const [existing] = await m.query('SELECT id, secret, address FROM mailboxes WHERE tenant_id = $1 AND owner_id = $2', [this.t, ownerId]);
    const sameAddress = existing && existing.address.toLowerCase() === input.address.toLowerCase() && existing.secret;
    const password = input.password ?? (sameAddress ? decryptSecret(existing.secret) : null);
    if (!password) throw new BadRequestException('password is required');
    return {
      domainId: d.id,
      settings: {
        imapHost: d.imap_host, imapPort: d.imap_port, imapSecurity: d.imap_security,
        smtpHost: d.smtp_host, smtpPort: d.smtp_port, smtpSecurity: d.smtp_security, allowSelfSigned: d.allow_self_signed,
      },
      login: { username: input.username || input.address, password },
      existing: existing ? { id: existing.id, secret: existing.secret } : null,
    };
  }

  async test(identity: AuthenticatedUser, input: ConnectInput): Promise<{ domain: string; imap: string | null; smtp: string | null }> {
    const actor = await this.users.resolveActor(identity);
    const p = await this.tx.run((m) => this.prepare(m, actor.id, input));
    return { domain: domainOfAddress(input.address), ...(await testLogin(p.settings, p.login)) };
  }

  async connect(identity: AuthenticatedUser, input: ConnectInput): Promise<MailboxView> {
    const actor = await this.users.resolveActor(identity);
    const p = await this.tx.run((m) => this.prepare(m, actor.id, input));
    const result = await testLogin(p.settings, p.login);
    if (result.imap || result.smtp) {
      throw new BadRequestException([result.imap && `Receiving (IMAP): ${result.imap}`, result.smtp && `Sending (SMTP): ${result.smtp}`].filter(Boolean).join(' '));
    }
    const secret = encryptSecret(p.login.password);
    const view = await this.tx.run(async (m) => {
      if (p.existing) {
        const [old] = await m.query('SELECT lower(address) AS address FROM mailboxes WHERE id = $1', [p.existing.id]);
        if (old.address !== input.address.toLowerCase()) await m.query('DELETE FROM mail_folders WHERE mailbox_id = $1', [p.existing.id]);
        await m.query(
          `UPDATE mailboxes SET address = $2, display_name = $3, username = $4, secret = $5, domain_id = $6, status = 'connected', last_error = NULL WHERE id = $1`,
          [p.existing.id, input.address, input.displayName, p.login.username, secret, p.domainId],
        );
      } else {
        const [s] = await m.query('SELECT mail_sync_days FROM tenant_settings WHERE tenant_id = $1', [this.t]);
        await m.query(
          `INSERT INTO mailboxes (tenant_id, owner_id, domain_id, address, display_name, username, secret, sync_days) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [this.t, actor.id, p.domainId, input.address, input.displayName, p.login.username, secret, s?.mail_sync_days ?? 90],
        );
      }
      const [v] = await m.query(`${MAILBOX_SQL} WHERE b.tenant_id = $1 AND b.owner_id = $2`, [this.t, actor.id]);
      return v as MailboxView;
    });
    this.audit.logAction(this.t, actor.id, 'mail.mailbox_connected', { address: view.address });
    return view;
  }

  /** Stops syncing and sending and forgets the password; mail already in Agera stays in the client history. */
  async disconnect(identity: AuthenticatedUser): Promise<void> {
    const actor = await this.users.resolveActor(identity);
    const [r] = returned(
      await this.tx.run((m) =>
        m.query(`UPDATE mailboxes SET status = 'disconnected', secret = '', last_error = NULL WHERE tenant_id = $1 AND owner_id = $2 RETURNING address`, [this.t, actor.id]),
      ),
    );
    if (!r) throw new NotFoundException('No mailbox is connected');
    this.audit.logAction(this.t, actor.id, 'mail.mailbox_disconnected', { address: r.address });
  }
}
