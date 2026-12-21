import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, StreamableFile, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { AllowJobRoles } from '../auth/job-roles.js';
import { AuditService } from '../core/audit/audit.service.js';
import { ApiErrors, BEARER_AUTH } from '../core/http/api-docs.js';
import { asObject, oneOf, optionalString, optionalUuid, requiredString } from '../core/http/validation.js';
import { TenantContext } from '../core/tenancy/tenant-context.service.js';
import { UserService } from '../user/user.service.js';
import { MailHistoryService } from './mail-history.service.js';
import { RULE_ACTIONS, RULE_KINDS } from './mail-policy.js';
import { MailService, type MailStatus } from './mail.service.js';
import { MailboxService, type DomainInput, type LoginInput, type MailboxInput, type RuleInput } from './mailbox.service.js';
import { OUTBOX_SOURCES, OutboxService, type OutgoingFile } from './outbox.service.js';

const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i;
const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;
const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
const OUTBOX_STATUSES = ['checking', 'review', 'held', 'approved', 'sending', 'sent', 'failed', 'rejected', 'cancelled'] as const;

interface UploadedFileLike {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

function addressList(name: string, value: unknown, required: boolean): string[] {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,;\s]+/) : value == null ? [] : null;
  if (!raw) throw new BadRequestException(`${name} must be a list of e-mail addresses`);
  const list = [...new Set(raw.map((v) => String(v).trim().toLowerCase()).filter(Boolean))];
  if (required && !list.length) throw new BadRequestException(`${name} needs at least one e-mail address`);
  if (list.length > 50) throw new BadRequestException(`${name} has more than 50 addresses`);
  const bad = list.find((a) => a.length > 254 || !EMAIL.test(a));
  if (bad) throw new BadRequestException(`${bad} is not a valid e-mail address`);
  return list;
}

function port(name: string, value: unknown): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new BadRequestException(`${name} must be a port number`);
  return n;
}

function hostName(name: string, value: unknown): string {
  const h = requiredString(name, value, 253).trim().toLowerCase();
  if (!HOST.test(h)) throw new BadRequestException(`${name} must be a server name such as mail.example.com`);
  return h;
}

function mailDomain(value: unknown): string {
  const d = requiredString('domain', value, 253).trim().toLowerCase().replace(/^@/, '');
  if (!DOMAIN.test(d)) throw new BadRequestException('domain must be the part after @, such as example.com');
  return d;
}

function domainInput(body: unknown): DomainInput {
  const raw = asObject(body);
  return {
    domain: mailDomain(raw.domain),
    imapHost: hostName('imapHost', raw.imapHost),
    imapPort: port('imapPort', raw.imapPort ?? 993),
    imapSecurity: oneOf('imapSecurity', raw.imapSecurity ?? 'tls', ['tls', 'starttls'] as const),
    smtpHost: hostName('smtpHost', raw.smtpHost),
    smtpPort: port('smtpPort', raw.smtpPort ?? 587),
    smtpSecurity: oneOf('smtpSecurity', raw.smtpSecurity ?? 'starttls', ['tls', 'starttls'] as const),
    allowSelfSigned: raw.allowSelfSigned === true,
  };
}

function ruleInput(body: unknown): RuleInput {
  const raw = asObject(body);
  const kind = oneOf('kind', raw.kind, RULE_KINDS);
  const phrases = Array.isArray(raw.phrases) ? raw.phrases.map((p) => String(p).trim()).filter(Boolean).slice(0, 100) : [];
  if (phrases.some((p) => p.length > 200)) throw new BadRequestException('a phrase can be at most 200 characters');
  const amountOver = raw.amountOver === null || raw.amountOver === undefined || raw.amountOver === '' ? null : Number(raw.amountOver);
  if (amountOver !== null && (!Number.isFinite(amountOver) || amountOver < 0)) throw new BadRequestException('amountOver must be a positive amount');
  if (kind === 'phrase' && !phrases.length) throw new BadRequestException('Add at least one word or phrase');
  if (kind === 'amount' && amountOver === null) throw new BadRequestException('Set the amount above which the rule applies');
  const roles = Array.isArray(raw.jobRoles) ? raw.jobRoles.map(String) : [];
  const allowed = ['HQ_ADMIN', 'ACCOUNT_MANAGER', 'SALES_TEAM_LEAD', 'FIELD_REPRESENTATIVE'];
  if (roles.some((r) => !allowed.includes(r))) throw new BadRequestException(`jobRoles must be some of ${allowed.join(', ')}`);
  return {
    name: requiredString('name', raw.name, 150).trim(),
    kind,
    phrases: kind === 'phrase' ? phrases : [],
    amountOver: kind === 'amount' ? amountOver : null,
    action: oneOf('action', raw.action, RULE_ACTIONS),
    jobRoles: roles,
    active: raw.active !== false,
  };
}

function loginInput(body: unknown): LoginInput {
  const raw = asObject(body);
  const address = requiredString('address', raw.address, 254).trim().toLowerCase();
  if (!EMAIL.test(address)) throw new BadRequestException('address must be an e-mail address');
  return {
    address,
    username: optionalString('username', raw.username, 254)?.trim() || null,
    password: typeof raw.password === 'string' && raw.password.length > 0 ? requiredString('password', raw.password, 500) : null,
  };
}
function mailboxInput(body: unknown): MailboxInput {
  const raw = asObject(body);
  const memberIds = Array.isArray(raw.memberIds) ? raw.memberIds.map((v, i) => optionalUuid(`memberIds[${i}]`, v) as string).filter(Boolean) : [];
  if (memberIds.length > 200) throw new BadRequestException('memberIds can hold at most 200 people');
  return {
    ...loginInput(body),
    kind: oneOf('kind', raw.kind ?? 'personal', ['personal', 'shared'] as const),
    ownerId: optionalUuid('ownerId', raw.ownerId || null),
    displayName: optionalString('displayName', raw.displayName, 150),
    memberIds,
  };
}

@ApiTags('E-mail')
@ApiBearerAuth(BEARER_AUTH)
@ApiErrors(401, 403)
@Controller('v1/mail')
export class MailController {
  constructor(
    private readonly mail: MailService,
    private readonly users: UserService,
    private readonly audit: AuditService,
    private readonly context: TenantContext,
    private readonly mailboxes: MailboxService,
    private readonly outbox: OutboxService,
    private readonly history: MailHistoryService,
  ) {}

  @Get('status')
  @ApiOperation({ summary: 'Whether outgoing e-mail (SMTP relay from .env) is configured and reachable' })
  status(): Promise<MailStatus> {
    return this.mail.status();
  }

  @Post('send')
  @HttpCode(202)
  @ApiOperation({ summary: 'Send a plain-text e-mail through the SMTP relay; logged in the activity log' })
  @ApiErrors(400, 503)
  async send(@Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<{ messageId: string }> {
    const raw = asObject(body);
    const to = requiredString('to', raw.to, 254).trim();
    if (!EMAIL.test(to)) throw new BadRequestException('to must be one e-mail address');
    const subject = requiredString('subject', raw.subject, 300);
    if (/[\r\n]/.test(subject)) throw new BadRequestException('subject must be a single line');
    const text = requiredString('text', raw.text, 50_000);
    const clientId = optionalUuid('clientId', raw.clientId);
    const actor = await this.users.resolveActor(identity);
    const result = await this.mail.send({ to, subject, text, replyTo: actor.email });
    this.audit.logAction(this.context.tenantId, actor.id, 'mail.sent', { to, subject, clientId });
    return result;
  }
  @Get('summary')
  @ApiOperation({ summary: 'Own mailbox state, unread count and outbox items or approvals that need attention' })
  summary(@CurrentUser() identity: AuthenticatedUser): ReturnType<MailHistoryService['summary']> {
    return this.history.summary(identity);
  }

  @Get('mailbox')
  @ApiOperation({ summary: 'Own mailbox and the shared mailboxes you may use, as set up by HQ (never includes the password)' })
  mailbox(@CurrentUser() identity: AuthenticatedUser): ReturnType<MailboxService['mine']> {
    return this.mailboxes.mine(identity);
  }

  @Get('messages')
  @ApiOperation({ summary: 'Inbox or Sent folder of your own mailbox (or a shared one you may use), newest first, 50 per page, with search' })
  messages(
    @Query('folder') folder: string | undefined,
    @Query('mailboxId') mailboxId: string | undefined,
    @Query('q') q: string | undefined,
    @Query('page') page: string | undefined,
    @CurrentUser() identity: AuthenticatedUser,
  ): ReturnType<MailHistoryService['messages']> {
    const p = page === undefined ? 1 : Number(page);
    if (!Number.isInteger(p) || p < 1) throw new BadRequestException('page must be a positive integer');
    return this.history.messages(identity, oneOf('folder', folder ?? 'inbox', ['inbox', 'sent'] as const), optionalString('q', q, 200)?.trim() || null, p, optionalUuid('mailboxId', mailboxId || null));
  }

  @Get('threads/:id')
  @ApiOperation({ summary: 'A conversation with all its messages (marks own copies as read)' })
  @ApiErrors(404)
  thread(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() identity: AuthenticatedUser): ReturnType<MailHistoryService['thread']> {
    return this.history.thread(identity, id);
  }

  @Patch('threads/:id')
  @ApiOperation({ summary: 'Link a conversation to a client and/or deal, or unlink it with null (audit: mail.linked)' })
  @ApiErrors(400, 404)
  link(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): ReturnType<MailHistoryService['link']> {
    const raw = asObject(body);
    return this.history.link(identity, id, optionalUuid('clientId', raw.clientId), optionalUuid('dealId', raw.dealId));
  }

  @Get('history')
  @ApiOperation({ summary: 'Conversations linked to a client or a deal' })
  @ApiErrors(400)
  clientHistory(@Query('clientId') clientId: string | undefined, @Query('dealId') dealId: string | undefined): ReturnType<MailHistoryService['history']> {
    return this.history.history({ clientId: optionalUuid('clientId', clientId), dealId: optionalUuid('dealId', dealId) });
  }

  @Get('attachments/:id')
  @ApiOperation({ summary: 'Download an attachment of a message you can see' })
  @ApiErrors(404)
  async attachment(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() identity: AuthenticatedUser): Promise<StreamableFile> {
    const file = await this.history.attachment(identity, id);
    return new StreamableFile(file.stream, {
      type: file.mimeType,
      length: file.sizeBytes,
      disposition: `attachment; filename="${file.fileName.replace(/["\r\n]/g, '')}"`,
    });
  }

  @Get('outbox')
  @ApiOperation({ summary: 'Own outgoing mail with its status: review (orange), held (red), sent (green), failed, rejected' })
  outboxList(@Query('status') status: string | undefined, @CurrentUser() identity: AuthenticatedUser): ReturnType<OutboxService['list']> {
    return this.outbox.list(identity, status ? oneOf('status', status, OUTBOX_STATUSES) : null);
  }

  @Post('outbox')
  @UseInterceptors(FilesInterceptor('files', 10, { limits: { fileSize: MAX_ATTACHMENT_BYTES, files: 10, fields: 20 } }))
  @ApiConsumes('application/json', 'multipart/form-data')
  @ApiOperation({ summary: 'Send an e-mail from your own mailbox: checked against the Workspace rules, then sent, or held for review or approval (audit: mail.checked, mail.sent)' })
  @ApiErrors(400, 404, 409)
  submit(@Body() body: unknown, @UploadedFiles() files: UploadedFileLike[] | undefined, @CurrentUser() identity: AuthenticatedUser): ReturnType<OutboxService['submit']> {
    const raw = asObject(body ?? {});
    const subject = requiredString('subject', raw.subject, 500);
    if (/[\r\n]/.test(subject)) throw new BadRequestException('subject must be a single line');
    const list: OutgoingFile[] = (files ?? []).map((f) => ({ originalName: f.originalname, mimeType: f.mimetype || 'application/octet-stream', data: f.buffer }));
    return this.outbox.submit(identity, {
      to: addressList('to', raw.to, true),
      cc: addressList('cc', raw.cc, false),
      subject,
      text: requiredString('text', raw.text, 100_000),
      source: oneOf('source', raw.source ?? 'compose', OUTBOX_SOURCES),
      clientId: optionalUuid('clientId', raw.clientId || null),
      dealId: optionalUuid('dealId', raw.dealId || null),
      replyToMessageId: optionalUuid('replyToMessageId', raw.replyToMessageId || null),
      forwardMessageId: optionalUuid('forwardMessageId', raw.forwardMessageId || null),
      mailboxId: optionalUuid('mailboxId', raw.mailboxId || null),
      files: list,
    });
  }

  @Get('outbox/:id')
  @ApiOperation({ summary: 'One outgoing mail with its check results (sender, approvers and HQ)' })
  @ApiErrors(404)
  outboxItem(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() identity: AuthenticatedUser): ReturnType<OutboxService['get']> {
    return this.outbox.get(identity, id);
  }

  @Post('outbox/:id/confirm')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sender read the warnings and sends anyway (audit: mail.warning_confirmed)' })
  @ApiErrors(404, 409)
  confirm(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() identity: AuthenticatedUser): ReturnType<OutboxService['confirm']> {
    return this.outbox.confirm(identity, id);
  }

  @Post('outbox/:id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sender withdraws a mail that was not sent (audit: mail.cancelled)' })
  @ApiErrors(404, 409)
  cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() identity: AuthenticatedUser): ReturnType<OutboxService['cancel']> {
    return this.outbox.cancel(identity, id);
  }

  @Post('outbox/:id/retry')
  @HttpCode(200)
  @ApiOperation({ summary: 'Try sending a failed mail again now (audit: mail.retried)' })
  @ApiErrors(404, 409)
  retry(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() identity: AuthenticatedUser): ReturnType<OutboxService['retry']> {
    return this.outbox.retry(identity, id);
  }

  @Get('approvals')
  @ApiOperation({ summary: 'Held mail waiting for you (as a manager above the sender) and your recent decisions' })
  approvals(@CurrentUser() identity: AuthenticatedUser): ReturnType<OutboxService['approvals']> {
    return this.outbox.approvals(identity);
  }

  @Post('outbox/:id/approve')
  @HttpCode(200)
  @ApiOperation({ summary: 'Approve held mail; it is sent at once and the sender is told (audit: mail.approved)' })
  @ApiErrors(403, 404, 409)
  approve(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): ReturnType<OutboxService['decide']> {
    return this.outbox.decide(identity, id, true, optionalString('comment', asObject(body ?? {}).comment, 2000));
  }

  @Post('outbox/:id/reject')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reject held mail with a reason for the sender (audit: mail.rejected)' })
  @ApiErrors(400, 403, 404, 409)
  reject(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): ReturnType<OutboxService['decide']> {
    return this.outbox.decide(identity, id, false, optionalString('comment', asObject(body ?? {}).comment, 2000));
  }
}

/** Symphony › Workspace setup › E-mail: mail servers per domain, the check rules for outgoing mail, history window. */
@ApiTags('E-mail')
@ApiBearerAuth(BEARER_AUTH)
@ApiErrors(401, 403)
@AllowJobRoles('HQ_ADMIN')
@Controller('v1/mail-settings')
export class MailSettingsController {
  constructor(private readonly mailboxes: MailboxService) {}

  @Get()
  @ApiOperation({ summary: 'Mail domains, connected mailboxes, rules for outgoing mail and the history window (HQ)' })
  settings(): ReturnType<MailboxService['settings']> {
    return this.mailboxes.settings();
  }

  @Put()
  @HttpCode(204)
  @ApiOperation({ summary: 'How many days of mail a newly connected mailbox brings in (audit: mail.settings_updated)' })
  @ApiErrors(400)
  async save(@Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<void> {
    const days = Number(asObject(body).syncDays);
    if (!Number.isInteger(days) || days < 1 || days > 3650) throw new BadRequestException('syncDays must be between 1 and 3650');
    await this.mailboxes.saveSyncDays(days, identity);
  }

  @Post('mailboxes/test')
  @HttpCode(200)
  @ApiOperation({ summary: 'Log in to the IMAP and SMTP server with these details without saving them (an existing mailbox may keep its password)' })
  @ApiErrors(400, 404, 409)
  testMailbox(@Body() body: unknown): ReturnType<MailboxService['testMailbox']> {
    return this.mailboxes.testMailbox(optionalUuid('mailboxId', asObject(body).mailboxId || null), loginInput(body));
  }

  @Post('mailboxes')
  @ApiOperation({ summary: "Connect a person's mailbox or a shared mailbox; the login is tested, then the password is stored encrypted (audit: mail.mailbox_connected)" })
  @ApiErrors(400, 409, 503)
  addMailbox(@Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): ReturnType<MailboxService['saveMailbox']> {
    return this.mailboxes.saveMailbox(null, mailboxInput(body), identity);
  }

  @Put('mailboxes/:id')
  @ApiOperation({ summary: 'Change a mailbox: address, password, owner or the people who share it (audit: mail.mailbox_connected)' })
  @ApiErrors(400, 404, 409, 503)
  updateMailbox(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): ReturnType<MailboxService['saveMailbox']> {
    return this.mailboxes.saveMailbox(id, mailboxInput(body), identity);
  }

  @Delete('mailboxes/:id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Disconnect a mailbox and forget its password; mail already linked to clients stays (audit: mail.mailbox_disconnected)' })
  @ApiErrors(404)
  disconnectMailbox(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() identity: AuthenticatedUser): Promise<void> {
    return this.mailboxes.disconnectMailbox(id, identity);
  }

  @Get('discover')
  @ApiOperation({ summary: 'Suggested IMAP/SMTP servers for a domain from its DNS SRV records' })
  @ApiErrors(400)
  discover(@Query('domain') domain: string | undefined): ReturnType<MailboxService['discover']> {
    return this.mailboxes.discover(mailDomain(domain));
  }

  @Post('domains')
  @ApiOperation({ summary: 'Add the mail servers of a domain (audit: mail.domain_added)' })
  @ApiErrors(400, 409)
  addDomain(@Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): ReturnType<MailboxService['saveDomain']> {
    return this.mailboxes.saveDomain(null, domainInput(body), identity);
  }

  @Put('domains/:id')
  @ApiOperation({ summary: 'Change the mail servers of a domain (audit: mail.domain_updated)' })
  @ApiErrors(400, 404, 409)
  updateDomain(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): ReturnType<MailboxService['saveDomain']> {
    return this.mailboxes.saveDomain(id, domainInput(body), identity);
  }

  @Delete('domains/:id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove a domain no mailbox uses (audit: mail.domain_removed)' })
  @ApiErrors(404, 409)
  removeDomain(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() identity: AuthenticatedUser): Promise<void> {
    return this.mailboxes.deleteDomain(id, identity);
  }

  @Post('domains/:id/test')
  @HttpCode(200)
  @ApiOperation({ summary: 'Check that the IMAP and SMTP servers answer (no login)' })
  @ApiErrors(404)
  testDomain(@Param('id', ParseUUIDPipe) id: string): ReturnType<MailboxService['testDomain']> {
    return this.mailboxes.testDomain(id);
  }

  @Post('rules')
  @ApiOperation({ summary: 'Add a rule for outgoing mail: warn the sender or hold for approval (audit: mail.rule_added)' })
  @ApiErrors(400)
  addRule(@Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): ReturnType<MailboxService['saveRule']> {
    return this.mailboxes.saveRule(null, ruleInput(body), identity);
  }

  @Put('rules/:id')
  @ApiOperation({ summary: 'Change a rule (audit: mail.rule_updated)' })
  @ApiErrors(400, 404)
  updateRule(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): ReturnType<MailboxService['saveRule']> {
    return this.mailboxes.saveRule(id, ruleInput(body), identity);
  }

  @Delete('rules/:id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove a rule (audit: mail.rule_removed)' })
  @ApiErrors(404)
  removeRule(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() identity: AuthenticatedUser): Promise<void> {
    return this.mailboxes.deleteRule(id, identity);
  }
}
