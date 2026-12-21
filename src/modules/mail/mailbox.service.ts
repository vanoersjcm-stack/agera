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

export type MailboxKind = 'personal' | 'shared';

export interface MailboxView {
  id: string;
  kind: MailboxKind;
  ownerId: string | null;
  memberIds: string[];
  memberNames: string[];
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

export interface LoginInput {
  address: string;
  username: string | null;
  password: string | null;
}

export interface MailboxInput extends LoginInput {
  kind: MailboxKind;
  ownerId: string | null;
  displayName: string | null;
  memberIds: string[];
}

export interface MailboxAccess {
  mailboxId: string;
  tenantId: string;
  ownerId: string | null;
  address: string;
  displayName: string | null;
  settings: ServerSettings;
  login: Login;
}

const DOMAIN_SQL = `SELECT d.id, d.domain, d.imap_host AS "imapHost", d.imap_port AS "imapPort", d.imap_security AS "imapSecurity",
       d.smtp_host AS "smtpHost", d.smtp_port AS "smtpPort", d.smtp_security AS "smtpSecurity", d.allow_self_signed AS "allowSelfSigned",
       (SELECT count(*)::int FROM mailboxes b WHERE b.domain_id = d.id AND b.status <> 'disconnected') AS "mailboxCount"
  FROM mail_domains d`;

const MAILBOX_SQL = `SELECT b.id, b.kind, b.owner_id AS "ownerId",
       COALESCE((SELECT array_agg(mm.user_id::text ORDER BY mm.created_at) FROM mailbox_members mm WHERE mm.mailbox_id = b.id), '{}') AS "memberIds",
       COALESCE((SELECT array_agg(btrim(concat_ws(' ', x.first_name, x.last_name)) ORDER BY mm.created_at) FROM mailbox_members mm JOIN users x ON x.id = mm.user_id WHERE mm.mailbox_id = b.id), '{}') AS "memberNames", NULLIF(btrim(concat_ws(' ', u.first_name, u.last_name)), '') AS "ownerName", b.address,
       b.display_name AS "displayName", b.username, d.domain, b.status, b.last_error AS "lastError", b.last_sync_at AS "lastSyncAt", b.created_at AS "createdAt"
  FROM mailboxes b JOIN mail_domains d ON d.id = b.domain_id LEFT JOIN users u ON u.id = b.owner_id`;

const RULE_SQL = `SELECT id, name, kind, phrases, amount_over::float AS "amountOver", action, job_roles AS "jobRoles", active, created_at AS "createdAt" FROM mail_rules`;

/** SQL condition: mailbox `alias` may be used by the user in `user` (their own, or a shared one they are a member of). */
export const usableBy = (alias: string, user: string) =>
  `(${alias}.owner_id = ${user} OR EXISTS (SELECT 1 FROM mailbox_members mm WHERE mm.mailbox_id = ${alias}.id AND mm.user_id = ${user}))`;

export const domainOfAddress = (address: string) => address.slice(address.lastIndexOf('@') + 1).toLowerCase();

/** Server settings and decrypted login of a mailbox, for the backend only (never sent to the browser). */
export async function loadMailboxAccess(m: EntityManager, tenantId: string, mailboxId: string): Promise<MailboxAccess> {
  const [r] = await m.query(
    `SELECT b.id, b.owner_id, b.address, b.display_name, b.username, b.secret, d.imap_host, d.imap_port, d.imap_security, d.smtp_host, d.smtp_port, d.smtp_security, d.allow_self_signed
       FROM mailboxes b JOIN mail_domains d ON d.id = b.domain_id WHERE b.tenant_id = $1 AND b.id = $2 AND b.status <> 'disconnected'`,
    [tenantId, mailboxId],
  );
  if (!r) throw new ConflictException('This mailbox is not connected. Your administrator connects it again in Governance & admin › E-mail accounts.');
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

  // Mailboxes (HQ, Governance & admin › E-mail accounts) ---------------------------------------------------------------

  private async prepare(m: EntityManager, id: string | null, input: LoginInput): Promise<{ domainId: string; settings: ServerSettings; login: Login; existing: { id: string; kind: MailboxKind } | null }> {
    const domain = domainOfAddress(input.address);
    const [d] = await m.query(
      `SELECT id, imap_host, imap_port, imap_security, smtp_host, smtp_port, smtp_security, allow_self_signed FROM mail_domains WHERE tenant_id = $1 AND domain = $2`,
      [this.t, domain],
    );
    if (!d) throw new BadRequestException(`No mail server is set up for ${domain}. Add the domain first under Mail servers per domain.`);
    const [taken] = await m.query('SELECT 1 FROM mailboxes WHERE tenant_id = $1 AND lower(address) = $2 AND id IS DISTINCT FROM $3', [this.t, input.address.toLowerCase(), id]);
    if (taken) throw new ConflictException(`${input.address} is already set up as a mailbox`);
    const [existing] = id ? await m.query('SELECT id, kind, secret, address FROM mailboxes WHERE tenant_id = $1 AND id = $2', [this.t, id]) : [];
    if (id && !existing) throw new NotFoundException('Mailbox not found');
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
      existing: existing ? { id: existing.id, kind: existing.kind } : null,
    };
  }

  /** Logs in to both servers with these details without saving them; an existing mailbox may keep its stored password. */
  async testMailbox(id: string | null, input: LoginInput): Promise<{ domain: string; imap: string | null; smtp: string | null }> {
    const p = await this.tx.run((m) => this.prepare(m, id, input));
    return { domain: domainOfAddress(input.address), ...(await testLogin(p.settings, p.login)) };
  }

  /** Connects (or changes) a personal or shared mailbox; the login is tested first and the password stored encrypted. */
  async saveMailbox(id: string | null, input: MailboxInput, identity: AuthenticatedUser): Promise<MailboxView> {
    const actor = await this.users.resolveActor(identity);
    const p = await this.tx.run(async (m) => {
      const prepared = await this.prepare(m, id, input);
      const kind = prepared.existing?.kind ?? input.kind;
      if (kind === 'personal') {
        if (!input.ownerId) throw new BadRequestException('Choose the person this mailbox belongs to');
        const [u] = await m.query('SELECT 1 FROM users WHERE tenant_id = $1 AND id = $2 AND is_active', [this.t, input.ownerId]);
        if (!u) throw new BadRequestException('ownerId must be an active person in this Workspace');
        const [other] = await m.query('SELECT address FROM mailboxes WHERE tenant_id = $1 AND owner_id = $2 AND id IS DISTINCT FROM $3', [this.t, input.ownerId, id]);
        if (other) throw new ConflictException(`This person already has a mailbox (${other.address})`);
      }
      const members = kind === 'shared' ? [...new Set(input.memberIds)] : [];
      if (members.length) {
        const found = await m.query('SELECT id FROM users WHERE tenant_id = $1 AND id = ANY ($2) AND is_active', [this.t, members]);
        if (found.length !== members.length) throw new BadRequestException('memberIds must be active people in this Workspace');
      }
      return { ...prepared, kind, members };
    });
    const result = await testLogin(p.settings, p.login);
    if (result.imap || result.smtp) {
      throw new BadRequestException([result.imap && `Receiving (IMAP): ${result.imap}`, result.smtp && `Sending (SMTP): ${result.smtp}`].filter(Boolean).join(' '));
    }
    const secret = encryptSecret(p.login.password);
    const owner = p.kind === 'personal' ? input.ownerId : null;
    const view = await this.tx.run(async (m) => {
      let mailboxId = p.existing?.id ?? null;
      if (mailboxId) {
        const [old] = await m.query('SELECT lower(address) AS address FROM mailboxes WHERE id = $1', [mailboxId]);
        if (old.address !== input.address.toLowerCase()) await m.query('DELETE FROM mail_folders WHERE mailbox_id = $1', [mailboxId]);
        await m.query(
          `UPDATE mailboxes SET owner_id = $2, address = $3, display_name = $4, username = $5, secret = $6, domain_id = $7, status = 'connected', last_error = NULL WHERE id = $1`,
          [mailboxId, owner, input.address, input.displayName, p.login.username, secret, p.domainId],
        );
      } else {
        const [s] = await m.query('SELECT mail_sync_days FROM tenant_settings WHERE tenant_id = $1', [this.t]);
        const [row] = await m.query(
          `INSERT INTO mailboxes (tenant_id, kind, owner_id, domain_id, address, display_name, username, secret, sync_days) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
          [this.t, p.kind, owner, p.domainId, input.address, input.displayName, p.login.username, secret, s?.mail_sync_days ?? 90],
        );
        mailboxId = row.id as string;
      }
      await m.query('DELETE FROM mailbox_members WHERE mailbox_id = $1', [mailboxId]);
      if (p.members.length) {
        await m.query('INSERT INTO mailbox_members (tenant_id, mailbox_id, user_id) SELECT $1, $2, unnest($3::uuid[])', [this.t, mailboxId, p.members]);
      }
      const [v] = await m.query(`${MAILBOX_SQL} WHERE b.tenant_id = $1 AND b.id = $2`, [this.t, mailboxId]);
      return v as MailboxView;
    });
    this.audit.logAction(this.t, actor.id, 'mail.mailbox_connected', { mailboxId: view.id, address: view.address, kind: view.kind, ownerId: view.ownerId, memberIds: view.memberIds });
    return view;
  }

  /** Stops syncing and sending and forgets the password; mail already in Agera stays in the client history. */
  async disconnectMailbox(id: string, identity: AuthenticatedUser): Promise<void> {
    const actor = await this.users.resolveActor(identity);
    const [r] = returned(
      await this.tx.run((m) =>
        m.query(`UPDATE mailboxes SET status = 'disconnected', secret = '', last_error = NULL WHERE tenant_id = $1 AND id = $2 RETURNING address`, [this.t, id]),
      ),
    );
    if (!r) throw new NotFoundException('Mailbox not found');
    this.audit.logAction(this.t, actor.id, 'mail.mailbox_disconnected', { mailboxId: id, address: r.address });
  }

  // Preferences › My mailbox (read only) -----------------------------------------------------------------------------

  async mine(identity: AuthenticatedUser): Promise<{ keyConfigured: boolean; mailbox: MailboxView | null; shared: MailboxView[] }> {
    const actor = await this.users.resolveActor(identity);
    return this.tx.run(async (m) => {
      const [mailbox] = await m.query(`${MAILBOX_SQL} WHERE b.tenant_id = $1 AND b.owner_id = $2`, [this.t, actor.id]);
      const shared: MailboxView[] = await m.query(
        `${MAILBOX_SQL} WHERE b.tenant_id = $1 AND b.kind = 'shared' AND b.status <> 'disconnected' AND EXISTS (SELECT 1 FROM mailbox_members mm WHERE mm.mailbox_id = b.id AND mm.user_id = $2) ORDER BY b.address`,
        [this.t, actor.id],
      );
      return { keyConfigured: mailKeyConfigured(), mailbox: mailbox ?? null, shared };
    });
  }
}
