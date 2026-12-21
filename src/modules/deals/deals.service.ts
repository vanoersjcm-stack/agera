import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import type { EntityManager, Repository } from 'typeorm';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { AuditService } from '../core/audit/audit.service.js';
import { TenantContext } from '../core/tenancy/tenant-context.service.js';
import { TenantRepository } from '../core/tenancy/tenant-repository.js';
import { TenantTransaction } from '../core/tenancy/tenant-transaction.service.js';
import { UserService } from '../user/user.service.js';
import { CommercialService } from '../commercial/commercial.service.js';
import type { OfficeConfig } from '../../config/configuration.js';
import { amsterdamDate } from '../core/http/validation.js';
import { DocumentsService } from '../documents/documents.service.js';
import { MailService } from '../mail/mail.service.js';
import { OutboxService } from '../mail/outbox.service.js';
import { DealStageChange } from './entities/deal-stage-change.entity.js';
import { Deal, type DealPriority, type DealStage, OPEN_DEAL_STAGES } from './entities/deal.entity.js';
import { type MilestoneOwnerSide, RoomMilestone } from './entities/room-milestone.entity.js';

export interface DealInput {
  clientId: string;
  title: string;
  value: string;
  ownerId: string | null;
  priority: DealPriority;
  clientRoomId: string | null;
  dueDate: string | null;
  notes: string | null;
  /** Next follow-up; defaults to 3 working days from today for an open deal. */
  nextFollowUp?: string | null;
  stage?: DealStage;
}
export type DealUpdate = Partial<Omit<DealInput, 'stage'>>;

export interface DealView {
  id: string;
  clientId: string;
  clientName: string;
  title: string;
  value: string;
  stage: DealStage;
  ownerId: string | null;
  ownerName: string | null;
  priority: DealPriority;
  clientRoomId: string | null;
  clientRoomName: string | null;
  dueDate: string | null;
  nextFollowUp: string | null;
  clientLifecycle: 'prospect' | 'client';
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
}
export interface ProposalView {
  id: string; version: number; status: 'draft' | 'sent' | 'superseded' | 'accepted' | 'declined';
  documentId: string | null; documentTitle: string | null; clientRoomId: string | null; clientRoomName: string | null;
  priceListName: string | null; templateName: string | null; lineCount: number; offerValue: string;
  sentAt: Date | null; sentByName: string | null; emailedTo: string | null; followUpDate: string | null; createdByName: string | null; createdAt: Date;
}
export interface SendResult { followUpDate: string; emailedTo: string | null; emailError: string | null; outboxId: string | null; outboxStatus: string | null }
export interface StageChangeView {
  id: string;
  fromStage: DealStage | null;
  toStage: DealStage;
  changedByName: string | null;
  changedAt: Date;
}
export interface DealNoteView { id: string; kind: 'note' | 'counter_offer' | 'our_offer'; body: string; amount: string | null; createdByName: string | null; createdAt: Date }
export interface OnboardingItemView { id: string; title: string; doneAt: Date | null; doneByName: string | null }
export interface DealRecord extends DealView {
  history: StageChangeView[];
  proposalDocumentId: string | null;
  proposalDocumentTitle: string | null;
  proposalSentAt: Date | null;
  opsCoordinatorId: string | null;
  opsCoordinatorName: string | null;
  handedOverAt: Date | null;
  negotiation: DealNoteView[];
  onboarding: OnboardingItemView[];
  proposals: ProposalView[];
  wonAt: Date | null;
  lostAt: Date | null;
  lostReason: string | null;
  agreementId: string | null;
  agreementTitle: string | null;
  agreementStatus: string | null;
}

/** Adds working days (Monday–Friday) to a YYYY-MM-DD date. */
export function addWorkingDays(from: string, days: number): string {
  const d = new Date(`${from}T12:00:00Z`);
  for (let left = days; left > 0; ) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) left--;
  }
  return d.toISOString().slice(0, 10);
}

const isOpen = (stage: DealStage) => (OPEN_DEAL_STAGES as readonly string[]).includes(stage);

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
}

interface ProposalLine { sku: string; name: string; unitPrice: string; minQuantity: number; unit: string | null; billingFrequency: string | null; description: string | null; whyNeeded: string | null; whereOperates: string | null; howWorks: string | null }

const FREQUENCY: Record<string, string> = { one_off: 'one-off', monthly: 'per month', quarterly: 'per quarter', yearly: 'per year' };
const euro = (v: string | number) => `EUR ${Number(v).toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The proposal as a fixed HTML document: intro (template), products with their three-point explanation, offer value. */
function proposalHtml(p: { title: string; clientName: string; version: number; intro: string; priceListName: string | null; lines: ProposalLine[]; offerValue: string; author: string; date: string }): string {
  const rows = p.lines.map((l) => {
    const explain = [['Why you need it', l.whyNeeded], ['Where it operates', l.whereOperates], ['How it works', l.howWorks]].filter(([, v]) => v);
    const price = `${euro(l.unitPrice)}${l.unit ? ` / ${escapeHtml(l.unit)}` : ''}${l.billingFrequency && FREQUENCY[l.billingFrequency] ? ` ${FREQUENCY[l.billingFrequency]}` : ''}${l.minQuantity > 1 ? ` (from ${l.minQuantity})` : ''}`;
    return `<tr><td><strong>${escapeHtml(l.name)}</strong><br><small>${escapeHtml(l.sku)}</small>${l.description ? `<p>${escapeHtml(l.description)}</p>` : ''}${explain.length ? `<ul>${explain.map(([k, v]) => `<li><em>${k}:</em> ${escapeHtml(v as string)}</li>`).join('')}</ul>` : ''}</td><td class="num">${price}</td></tr>`;
  }).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(p.title)}</title><style>body{font-family:system-ui,sans-serif;max-width:50rem;margin:2rem auto;line-height:1.5}table{width:100%;border-collapse:collapse}td,th{border-bottom:1px solid #ddd;padding:.5rem;vertical-align:top;text-align:left}.num{text-align:right;white-space:nowrap}.intro{white-space:pre-wrap}ul{margin:.25rem 0 0 1rem;padding:0}</style></head><body>`
    + `<h1>${escapeHtml(p.title)}</h1><p>For ${escapeHtml(p.clientName)} · version ${p.version} · ${p.date} · ${escapeHtml(p.author)}</p>`
    + (p.intro ? `<div class="intro">${escapeHtml(p.intro)}</div>` : '')
    + (p.lines.length ? `<h2>Products and prices${p.priceListName ? ` (${escapeHtml(p.priceListName)})` : ''}</h2><table><thead><tr><th>Product</th><th class="num">Price excl. VAT</th></tr></thead><tbody>${rows}</tbody></table>` : '')
    + `<h2>Offer value</h2><p><strong>${euro(p.offerValue)}</strong> per year, excl. VAT.</p></body></html>`;
}
export const DEFAULT_ONBOARDING = [
  'Confirm scope and store list with the client', 'Plan the first store visits', 'Brief the field team', 'Set up price list and invoicing', 'Kick-off meeting with the client',
];

const PERSON = (alias: string) => `COALESCE(NULLIF(btrim(concat_ws(' ', ${alias}.first_name, ${alias}.last_name)), ''), ${alias}.email)`;

const DEAL_SQL = `
  SELECT d.id, d.client_id AS "clientId", c.name AS "clientName", d.title, d.value::text AS value, d.stage,
         d.owner_id AS "ownerId", ${PERSON('u')} AS "ownerName", d.priority,
         d.client_room_id AS "clientRoomId", r.room_name AS "clientRoomName",
         to_char(d.due_date, 'YYYY-MM-DD') AS "dueDate", to_char(d.next_follow_up, 'YYYY-MM-DD') AS "nextFollowUp", c.lifecycle AS "clientLifecycle", d.notes, d.created_at AS "createdAt", d.updated_at AS "updatedAt"
    FROM deals d
    JOIN clients c ON c.tenant_id = d.tenant_id AND c.id = d.client_id
    LEFT JOIN users u ON u.id = d.owner_id
    LEFT JOIN digital_sales_rooms r ON r.tenant_id = d.tenant_id AND r.id = d.client_room_id
   WHERE d.tenant_id = $1`;

@Injectable()
export class DealsService {
  private readonly deals: TenantRepository<Deal>;
  private readonly changes: TenantRepository<DealStageChange>;

  constructor(
    @InjectRepository(Deal) deals: Repository<Deal>,
    @InjectRepository(DealStageChange) changes: Repository<DealStageChange>,
    private readonly context: TenantContext,
    private readonly tx: TenantTransaction,
    private readonly userService: UserService,
    private readonly audit: AuditService,
    private readonly commercial: CommercialService,
    private readonly documents: DocumentsService,
    private readonly mail: MailService,
    private readonly outbox: OutboxService,
    config: ConfigService,
  ) {
    this.deals = new TenantRepository(deals, context);
    this.changes = new TenantRepository(changes, context);
    this.publicOrigin = config.getOrThrow<OfficeConfig>('office').publicOrigin;
  }

  private readonly publicOrigin: string;

  list(filter: { stage?: DealStage; clientId?: string }): Promise<DealView[]> {
    return this.tx.run((manager) => {
      const params: unknown[] = [this.context.tenantId];
      let sql = DEAL_SQL;
      if (filter.stage) sql += ` AND d.stage = $${params.push(filter.stage)}`;
      if (filter.clientId) sql += ` AND d.client_id = $${params.push(filter.clientId)}`;
      return manager.query(`${sql} ORDER BY d.due_date NULLS LAST, d.created_at DESC`, params);
    });
  }

  get(id: string): Promise<DealRecord> {
    return this.tx.run((manager) => this.load(manager, id));
  }

  async create(input: DealInput, identity: AuthenticatedUser): Promise<DealRecord> {
    const actor = await this.userService.resolveActor(identity);
    await this.assertOwner(input.ownerId);
    const record = await this.tx.run(async (manager) => {
      await this.assertRefs(manager, input.clientId, input.clientRoomId);
      const repository = this.deals.withManager(manager);
      const stage = input.stage ?? 'lead_ingest';
      const nextFollowUp = input.nextFollowUp !== undefined ? input.nextFollowUp : isOpen(stage) ? addWorkingDays(amsterdamDate(new Date()), 3) : null;
      const deal = await repository.save(repository.create({ ...input, stage, nextFollowUp }));
      const changes = this.changes.withManager(manager);
      await changes.save(changes.create({ dealId: deal.id, fromStage: null, toStage: deal.stage, changedBy: actor.id }));
      return this.load(manager, deal.id);
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'deal.created', { dealId: record.id, clientId: record.clientId, stage: record.stage });
    return record;
  }

  async update(id: string, changes: DealUpdate, identity: AuthenticatedUser): Promise<DealRecord> {
    const actor = await this.userService.resolveActor(identity);
    await this.assertOwner(changes.ownerId);
    const record = await this.tx.run(async (manager) => {
      const repository = this.deals.withManager(manager);
      const deal = await repository.findOneBy({ id });
      if (!deal) throw new NotFoundException('Deal not found');
      Object.assign(deal, changes);
      await this.assertRefs(manager, deal.clientId, deal.clientRoomId);
      await repository.save(deal);
      return this.load(manager, id);
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'deal.updated', { dealId: id, changes: Object.keys(changes) });
    return record;
  }

  async changeStage(id: string, stage: DealStage, identity: AuthenticatedUser): Promise<DealRecord> {
    if (stage === 'won') return this.win(id, identity);
    if (stage === 'lost') return this.lose(id, null, identity);
    const actor = await this.userService.resolveActor(identity);
    let from: DealStage | null = null;
    const record = await this.tx.run(async (manager) => {
      const repository = this.deals.withManager(manager);
      const deal = await repository.findOneBy({ id });
      if (!deal) throw new NotFoundException('Deal not found');
      from = deal.stage;
      if (deal.stage !== stage) {
        deal.stage = stage;
        await repository.save(deal);
        const changes = this.changes.withManager(manager);
        await changes.save(changes.create({ dealId: id, fromStage: from, toStage: stage, changedBy: actor.id }));
      }
      return this.load(manager, id);
    });
    if (from !== stage) this.audit.logAction(this.context.tenantId, actor.id, 'deal.stage_changed', { dealId: id, from, to: stage });
    return record;
  }

  async remove(id: string, identity: AuthenticatedUser): Promise<void> {
    const actor = await this.userService.resolveActor(identity);
    await this.tx.run(async (manager) => {
      const repository = this.deals.withManager(manager);
      const deal = await repository.findOneBy({ id });
      if (!deal) throw new NotFoundException('Deal not found');
      await repository.remove(deal);
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'deal.deleted', { dealId: id });
  }

  private async load(manager: EntityManager, id: string): Promise<DealRecord> {
    const [deal]: DealView[] = await manager.query(`${DEAL_SQL} AND d.id = $2`, [this.context.tenantId, id]);
    if (!deal) throw new NotFoundException('Deal not found');
    const history: StageChangeView[] = await manager.query(
      `SELECT s.id, s.from_stage AS "fromStage", s.to_stage AS "toStage", ${PERSON('u')} AS "changedByName", s.changed_at AS "changedAt"
         FROM deal_stage_changes s LEFT JOIN users u ON u.id = s.changed_by
        WHERE s.tenant_id = $1 AND s.deal_id = $2 ORDER BY s.changed_at DESC`,
      [this.context.tenantId, id],
    );
    const [extra] = await manager.query(
      `SELECT d.proposal_document_id AS "proposalDocumentId", rd.title AS "proposalDocumentTitle", d.proposal_sent_at AS "proposalSentAt",
              d.ops_coordinator_id AS "opsCoordinatorId", ${PERSON('o')} AS "opsCoordinatorName", d.handed_over_at AS "handedOverAt"
         FROM deals d LEFT JOIN room_documents rd ON rd.id = d.proposal_document_id LEFT JOIN users o ON o.id = d.ops_coordinator_id
        WHERE d.tenant_id = $1 AND d.id = $2`,
      [this.context.tenantId, id],
    );
    const negotiation: DealNoteView[] = await manager.query(
      `SELECT n.id, n.kind, n.body, n.amount::text AS amount, ${PERSON('u')} AS "createdByName", n.created_at AS "createdAt"
         FROM deal_notes n LEFT JOIN users u ON u.id = n.created_by WHERE n.tenant_id = $1 AND n.deal_id = $2 ORDER BY n.created_at DESC`,
      [this.context.tenantId, id],
    );
    const onboarding: OnboardingItemView[] = await manager.query(
      `SELECT i.id, i.title, i.done_at AS "doneAt", ${PERSON('u')} AS "doneByName"
         FROM deal_onboarding_items i LEFT JOIN users u ON u.id = i.done_by WHERE i.tenant_id = $1 AND i.deal_id = $2 ORDER BY i.position, i.created_at`,
      [this.context.tenantId, id],
    );
    const proposals: ProposalView[] = await manager.query(
      `SELECT p.id, p.version, p.status, p.document_id AS "documentId", rd.title AS "documentTitle", p.client_room_id AS "clientRoomId", r.room_name AS "clientRoomName",
              l.name AS "priceListName", t.name AS "templateName", jsonb_array_length(p.lines)::int AS "lineCount", p.offer_value::text AS "offerValue",
              p.sent_at AS "sentAt", ${PERSON('s')} AS "sentByName", p.emailed_to AS "emailedTo", to_char(p.follow_up_date, 'YYYY-MM-DD') AS "followUpDate",
              ${PERSON('u')} AS "createdByName", p.created_at AS "createdAt"
         FROM deal_proposals p
         LEFT JOIN room_documents rd ON rd.id = p.document_id LEFT JOIN digital_sales_rooms r ON r.id = p.client_room_id
         LEFT JOIN price_lists l ON l.id = p.price_list_id LEFT JOIN document_templates t ON t.id = p.template_id
         LEFT JOIN users s ON s.id = p.sent_by LEFT JOIN users u ON u.id = p.created_by
        WHERE p.tenant_id = $1 AND p.deal_id = $2 ORDER BY p.version DESC`,
      [this.context.tenantId, id],
    );
    const [outcome] = await manager.query(
      `SELECT d.won_at AS "wonAt", d.lost_at AS "lostAt", d.lost_reason AS "lostReason", d.agreement_id AS "agreementId", a.title AS "agreementTitle", a.status AS "agreementStatus"
         FROM deals d LEFT JOIN agreements a ON a.id = d.agreement_id WHERE d.tenant_id = $1 AND d.id = $2`,
      [this.context.tenantId, id],
    );
    return { ...deal, history, ...extra, negotiation, onboarding, proposals, ...outcome };
  }

  private async moveStage(manager: EntityManager, id: string, stage: DealStage, actorId: string): Promise<void> {
    const [d] = await manager.query('SELECT stage FROM deals WHERE tenant_id = $1 AND id = $2', [this.context.tenantId, id]);
    if (!d) throw new NotFoundException('Deal not found');
    if (d.stage === stage) return;
    await manager.query('UPDATE deals SET stage = $3, updated_at = NOW() WHERE tenant_id = $1 AND id = $2', [this.context.tenantId, id, stage]);
    await manager.query('INSERT INTO deal_stage_changes (tenant_id, deal_id, from_stage, to_stage, changed_by) VALUES ($1,$2,$3,$4,$5)', [this.context.tenantId, id, d.stage, stage, actorId]);
  }

  /** Proposal sent: records the document that went to the client and moves the deal to Proposal sent. */
  async markProposalSent(id: string, documentId: string | null, identity: AuthenticatedUser): Promise<DealRecord> {
    const actor = await this.userService.resolveActor(identity);
    const record = await this.tx.run(async (m) => {
      const [d] = await m.query('SELECT client_id FROM deals WHERE tenant_id = $1 AND id = $2', [this.context.tenantId, id]);
      if (!d) throw new NotFoundException('Deal not found');
      if (documentId) {
        const [doc] = await m.query(
          'SELECT rd.id FROM room_documents rd JOIN digital_sales_rooms r ON r.id = rd.client_room_id WHERE rd.tenant_id = $1 AND rd.id = $2 AND r.client_id = $3',
          [this.context.tenantId, documentId, d.client_id],
        );
        if (!doc) throw new BadRequestException('documentId must be a document in a client room of this client');
      }
      await m.query('UPDATE deals SET proposal_document_id = $3, proposal_sent_at = NOW() WHERE tenant_id = $1 AND id = $2', [this.context.tenantId, id, documentId]);
      await this.moveStage(m, id, 'proposal_sent', actor.id);
      return this.load(m, id);
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'deal.proposal_sent', { dealId: id, documentId });
    return record;
  }

  /** Negotiation log: notes, the client's counter-offers and our offers (with an amount excl. VAT). */
  async addNote(id: string, input: { kind: DealNoteView['kind']; body: string; amount: string | null; nextFollowUp?: string | null }, identity: AuthenticatedUser): Promise<DealRecord> {
    const actor = await this.userService.resolveActor(identity);
    const record = await this.tx.run(async (m) => {
      const deal = await this.load(m, id);
      await m.query('INSERT INTO deal_notes (tenant_id, deal_id, kind, body, amount, created_by) VALUES ($1,$2,$3,$4,$5,$6)', [this.context.tenantId, id, input.kind, input.body, input.amount, actor.id]);
      // A counter-offer opens the negotiation, which always needs a next action.
      if (input.kind === 'counter_offer' && (deal.stage === 'proposal' || deal.stage === 'proposal_sent' || deal.stage === 'lead_ingest')) {
        await this.moveStage(m, id, 'contract_negotiation', actor.id);
      }
      const today = amsterdamDate(new Date());
      const next = input.nextFollowUp ?? (input.kind === 'counter_offer' && (!deal.nextFollowUp || deal.nextFollowUp < today) ? addWorkingDays(today, 3) : undefined);
      if (next) await m.query('UPDATE deals SET next_follow_up = $3 WHERE tenant_id = $1 AND id = $2', [this.context.tenantId, id, next]);
      return this.load(m, id);
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'deal.note_added', { dealId: id, kind: input.kind });
    return record;
  }

  /** Create proposal: a new version from a price list (products with their explanation) and an optional offer template, stored in the client room. */
  async createProposal(id: string, input: { priceListId: string | null; templateId: string | null; clientRoomId: string | null }, identity: AuthenticatedUser): Promise<DealRecord> {
    const actor = await this.userService.resolveActor(identity);
    if (!input.priceListId && !input.templateId) throw new BadRequestException('Choose a price list, an offer template or both');
    const prep = await this.tx.run(async (m) => {
      const deal = await this.load(m, id);
      if (!isOpen(deal.stage)) throw new BadRequestException('This deal is closed; proposals are made for open deals only');
      const roomId = input.clientRoomId ?? deal.clientRoomId;
      if (!roomId) throw new BadRequestException('Choose the client room the proposal goes into, or create a client room for this client first');
      await this.assertRefs(m, deal.clientId, roomId);
      if (deal.clientRoomId !== roomId) await m.query('UPDATE deals SET client_room_id = $3 WHERE tenant_id = $1 AND id = $2', [this.context.tenantId, id, roomId]);
      let list: { id: string; name: string } | null = null;
      let lines: ProposalLine[] = [];
      if (input.priceListId) {
        const [l] = await m.query('SELECT id, name, client_id FROM price_lists WHERE tenant_id = $1 AND id = $2 AND active', [this.context.tenantId, input.priceListId]);
        if (!l || (l.client_id && l.client_id !== deal.clientId)) throw new BadRequestException('priceListId must be an active general price list or a price list of this client');
        list = l;
        lines = await m.query(
          `SELECT p.sku, p.name, i.unit_price::text AS "unitPrice", i.min_quantity AS "minQuantity", i.unit, i.billing_frequency AS "billingFrequency", i.description,
                  p.why_needed AS "whyNeeded", p.where_operates AS "whereOperates", p.how_works AS "howWorks"
             FROM price_list_items i JOIN products p ON p.id = i.product_id WHERE i.tenant_id = $1 AND i.price_list_id = $2 ORDER BY p.name, i.min_quantity`,
          [this.context.tenantId, l.id],
        );
      }
      if (input.templateId) {
        const [t] = await m.query('SELECT id FROM document_templates WHERE tenant_id = $1 AND id = $2 AND active', [this.context.tenantId, input.templateId]);
        if (!t) throw new BadRequestException('templateId must be an active document template');
      }
      const [{ version }] = await m.query('SELECT COALESCE(max(version), 0) + 1 AS version FROM deal_proposals WHERE tenant_id = $1 AND deal_id = $2', [this.context.tenantId, id]);
      const [me] = await m.query(`SELECT ${PERSON('u')} AS name FROM users u WHERE u.id = $1`, [actor.id]);
      return { deal, roomId, list, lines, version: Number(version), author: (me?.name as string) ?? '' };
    });
    const intro = input.templateId ? (await this.commercial.render(input.templateId, { roomId: prep.roomId }, identity)).text : '';
    const title = `${prep.deal.title} – proposal v${prep.version}`.slice(0, 200);
    const html = proposalHtml({ title, clientName: prep.deal.clientName, version: prep.version, intro, priceListName: prep.list?.name ?? null, lines: prep.lines, offerValue: prep.deal.value, author: prep.author, date: amsterdamDate(new Date()) });
    const doc = await this.documents.upload(prep.roomId, { originalName: `${title}.html`, data: Buffer.from(html, 'utf8') }, title, null, identity);
    const record = await this.tx.run(async (m) => {
      await m.query(`UPDATE deal_proposals SET status = 'superseded' WHERE tenant_id = $1 AND deal_id = $2 AND status = 'draft'`, [this.context.tenantId, id]);
      await m.query(
        `INSERT INTO deal_proposals (tenant_id, deal_id, version, document_id, client_room_id, price_list_id, template_id, lines, offer_value, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [this.context.tenantId, id, prep.version, doc.id, prep.roomId, prep.list?.id ?? null, input.templateId, JSON.stringify(prep.lines), prep.deal.value, actor.id],
      );
      if (prep.deal.stage === 'lead_ingest') await this.moveStage(m, id, 'proposal', actor.id);
      return this.load(m, id);
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'deal.proposal_created', { dealId: id, version: prep.version, documentId: doc.id, priceListId: prep.list?.id ?? null, templateId: input.templateId });
    return record;
  }

  /** Send proposal: fixes the version, shares it in the client room, plans the follow-up (3 working days) and e-mails the client contact when e-mail is connected. */
  async sendProposal(id: string, proposalId: string, input: { email: boolean }, identity: AuthenticatedUser): Promise<DealRecord & { sendResult: SendResult }> {
    const actor = await this.userService.resolveActor(identity);
    const sent = await this.tx.run(async (m) => {
      const deal = await this.load(m, id);
      const [p] = await m.query('SELECT id, version, status, document_id, client_room_id FROM deal_proposals WHERE tenant_id = $1 AND deal_id = $2 AND id = $3 FOR UPDATE', [this.context.tenantId, id, proposalId]);
      if (!p) throw new NotFoundException('Proposal not found');
      if (p.status !== 'draft') throw new BadRequestException('Only a draft can be sent. Create a new version to send a changed proposal.');
      if (!isOpen(deal.stage)) throw new BadRequestException('This deal is closed');
      const followUp = addWorkingDays(amsterdamDate(new Date()), 3);
      await m.query(`UPDATE deal_proposals SET status = 'superseded' WHERE tenant_id = $1 AND deal_id = $2 AND status = 'sent'`, [this.context.tenantId, id]);
      await m.query(`UPDATE deal_proposals SET status = 'sent', sent_at = NOW(), sent_by = $3, follow_up_date = $4 WHERE tenant_id = $1 AND id = $2`, [this.context.tenantId, proposalId, actor.id, followUp]);
      await m.query('UPDATE deals SET proposal_document_id = $3, proposal_sent_at = NOW(), next_follow_up = $4 WHERE tenant_id = $1 AND id = $2', [this.context.tenantId, id, p.document_id, followUp]);
      await this.moveStage(m, id, p.version > 1 || deal.stage === 'contract_negotiation' ? 'contract_negotiation' : 'proposal_sent', actor.id);
      const ownerId = deal.ownerId ?? actor.id;
      await m.query(
        `INSERT INTO calendar_events (tenant_id, title, description, starts_at, ends_at, visibility, client_id, created_by)
         VALUES ($1, $2, $3, ($4::date + time '09:00') AT TIME ZONE 'Europe/Amsterdam', ($4::date + time '09:30') AT TIME ZONE 'Europe/Amsterdam', 'team', $5, $6)`,
        [this.context.tenantId, `Follow up: ${deal.title}`.slice(0, 200), `Proposal v${p.version} was sent to ${deal.clientName}. Call or e-mail the client and record the outcome on the deal.`, followUp, deal.clientId, ownerId],
      );
      await m.query('INSERT INTO notifications (tenant_id, user_id, title, body, link) VALUES ($1,$2,$3,$4,$5)', [
        this.context.tenantId, ownerId, `Follow up: ${deal.title}`.slice(0, 250), `Proposal v${p.version} sent to ${deal.clientName}. Follow up on ${followUp}.`, `/nexus/deals/${id}`,
      ]);
      const [contact] = await m.query(
        `SELECT email, COALESCE(NULLIF(first_name, ''), 'Sir/Madam') AS "firstName" FROM contacts WHERE tenant_id = $1 AND client_id = $2 AND email IS NOT NULL ORDER BY is_primary DESC, created_at LIMIT 1`,
        [this.context.tenantId, deal.clientId],
      );
      return { deal, version: Number(p.version), roomId: p.client_room_id as string | null, followUp, contact: contact as { email: string; firstName: string } | undefined };
    });
    let emailedTo: string | null = null;
    let emailError: string | null = null;
    let outboxId: string | null = null;
    let outboxStatus: string | null = null;
    if (input.email) {
      if (!sent.contact) emailError = 'The client has no contact with an e-mail address, so nothing was e-mailed.';
      else {
        try {
          const link = sent.roomId ? `${this.publicOrigin}/#/portal/rooms/${sent.roomId}` : this.publicOrigin;
          const subject = `Proposal: ${sent.deal.title} (version ${sent.version})`;
          const text = `Dear ${sent.contact.firstName},\n\nOur proposal "${sent.deal.title}" (version ${sent.version}) is ready for you in your client room:\n${link}\n\nKind regards,\n${[actor.firstName, actor.lastName].filter(Boolean).join(' ') || identity.email || ''}`;
          const [mailbox] = await this.tx.run((m) =>
            m.query(`SELECT id FROM mailboxes WHERE tenant_id = $1 AND owner_id = $2 AND status <> 'disconnected'`, [this.context.tenantId, actor.id]),
          );
          if (mailbox) {
            // From the owner's own mailbox through the outbox: checked, linked to the deal; the client's reply moves it to Negotiation.
            const o = await this.outbox.submit(identity, {
              to: [sent.contact.email], cc: [], subject, text, source: 'proposal', clientId: sent.deal.clientId, dealId: id,
              replyToMessageId: null, forwardMessageId: null, files: [],
            });
            outboxId = o.id;
            outboxStatus = o.status;
            if (o.status === 'failed') emailError = `${o.lastError ?? 'The mail server refused the e-mail'} Agera tries again automatically; see Mail › Outbox.`;
            if (o.status === 'sent') emailedTo = sent.contact.email;
          } else {
            await this.mail.send({ to: sent.contact.email, subject, text, replyTo: identity.email ?? null });
            emailedTo = sent.contact.email;
          }
          if (emailedTo) await this.tx.run((m) => m.query('UPDATE deal_proposals SET emailed_to = $3 WHERE tenant_id = $1 AND id = $2', [this.context.tenantId, proposalId, emailedTo]));
        } catch (error) {
          emailError = error instanceof Error ? error.message : String(error);
        }
      }
    }
    this.audit.logAction(this.context.tenantId, actor.id, 'deal.proposal_sent', { dealId: id, proposalId, version: sent.version, followUp: sent.followUp, emailedTo });
    const record = await this.get(id);
    return { ...record, sendResult: { followUpDate: sent.followUp, emailedTo, emailError, outboxId, outboxStatus } };
  }

  /** Won: the prospect becomes a client (contacts, rooms and notes stay), an agreement is drafted for approval and handover can start. */
  async win(id: string, identity: AuthenticatedUser): Promise<DealRecord> {
    const actor = await this.userService.resolveActor(identity);
    let promoted = false;
    let agreementId: string | null = null;
    const record = await this.tx.run(async (m) => {
      const deal = await this.load(m, id);
      if (deal.stage === 'won' || deal.stage === 'ops_handoff') return deal;
      await m.query(`UPDATE deal_proposals SET status = 'accepted' WHERE tenant_id = $1 AND deal_id = $2 AND status = 'sent'`, [this.context.tenantId, id]);
      promoted = (await m.query(`UPDATE clients SET lifecycle = 'client', became_client_at = NOW() WHERE tenant_id = $1 AND id = $2 AND lifecycle = 'prospect' RETURNING id`, [this.context.tenantId, deal.clientId])).length > 0;
      agreementId = deal.agreementId;
      if (!agreementId) {
        const url = deal.clientRoomId ? `${this.publicOrigin}/#/nexus/client-rooms/${deal.clientRoomId}` : `${this.publicOrigin}/#/nexus/deals/${id}`;
        const [a] = await m.query(
          `INSERT INTO agreements (tenant_id, client_id, title, status, document_url, annual_value) VALUES ($1,$2,$3,'pending_approval',$4,$5) RETURNING id`,
          [this.context.tenantId, deal.clientId, deal.title.slice(0, 200), url, deal.value],
        );
        agreementId = a.id as string;
      }
      await m.query('UPDATE deals SET won_at = NOW(), lost_at = NULL, lost_reason = NULL, next_follow_up = NULL, agreement_id = $3 WHERE tenant_id = $1 AND id = $2', [this.context.tenantId, id, agreementId]);
      await this.moveStage(m, id, 'won', actor.id);
      await m.query('INSERT INTO notifications (tenant_id, user_id, title, body, link) VALUES ($1,$2,$3,$4,$5)', [
        this.context.tenantId, deal.ownerId ?? actor.id, `Won: ${deal.title}`.slice(0, 250),
        `${deal.clientName}${promoted ? ' is now a client' : ''}. The agreement waits for approval; hand the deal over to operations next.`, `/nexus/deals/${id}`,
      ]);
      return this.load(m, id);
    });
    if (agreementId) this.audit.logAction(this.context.tenantId, actor.id, 'deal.won', { dealId: id, clientId: record.clientId, agreementId, promoted });
    if (promoted) this.audit.logAction(this.context.tenantId, actor.id, 'client.promoted', { clientId: record.clientId, dealId: id });
    return record;
  }

  async lose(id: string, reason: string | null, identity: AuthenticatedUser): Promise<DealRecord> {
    const actor = await this.userService.resolveActor(identity);
    const record = await this.tx.run(async (m) => {
      const deal = await this.load(m, id);
      if (deal.stage === 'ops_handoff') throw new BadRequestException('This deal is already handed over to operations');
      await m.query(`UPDATE deal_proposals SET status = 'declined' WHERE tenant_id = $1 AND deal_id = $2 AND status IN ('draft', 'sent')`, [this.context.tenantId, id]);
      await m.query('UPDATE deals SET lost_at = NOW(), lost_reason = $3, next_follow_up = NULL WHERE tenant_id = $1 AND id = $2', [this.context.tenantId, id, reason]);
      await this.moveStage(m, id, 'lost', actor.id);
      return this.load(m, id);
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'deal.lost', { dealId: id, reason });
    return record;
  }

  /** Handover to operations: an HQ coordinator becomes owner of the onboarding checklist and is notified. */
  async handover(id: string, input: { coordinatorId: string; items: string[] }, identity: AuthenticatedUser): Promise<DealRecord> {
    const actor = await this.userService.resolveActor(identity);
    const record = await this.tx.run(async (m) => {
      const deal = await this.load(m, id);
      const [u] = await m.query(`SELECT id FROM users WHERE tenant_id = $1 AND id = $2 AND is_active AND 'HQ_ADMIN' = ANY (realm_roles)`, [this.context.tenantId, input.coordinatorId]);
      if (!u) throw new BadRequestException('coordinatorId must be an active HQ admin (operations coordinator) of this organisation');
      await m.query('UPDATE deals SET ops_coordinator_id = $3, handed_over_at = NOW() WHERE tenant_id = $1 AND id = $2', [this.context.tenantId, id, input.coordinatorId]);
      await m.query('DELETE FROM deal_onboarding_items WHERE tenant_id = $1 AND deal_id = $2 AND done_at IS NULL', [this.context.tenantId, id]);
      for (const [i, title] of input.items.entries()) {
        await m.query('INSERT INTO deal_onboarding_items (tenant_id, deal_id, title, position) VALUES ($1,$2,$3,$4)', [this.context.tenantId, id, title, i]);
      }
      await this.moveStage(m, id, 'ops_handoff', actor.id);
      await m.query('INSERT INTO notifications (tenant_id, user_id, title, body, link) VALUES ($1,$2,$3,$4,$5)', [
        this.context.tenantId, input.coordinatorId, `Handed to operations: ${deal.title}`, `${deal.clientName} · ${input.items.length} onboarding steps`, `/nexus/deals/${id}`,
      ]);
      return this.load(m, id);
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'deal.handed_over', { dealId: id, coordinatorId: input.coordinatorId });
    return record;
  }

  async toggleOnboarding(id: string, itemId: string, done: boolean, identity: AuthenticatedUser): Promise<DealRecord> {
    const actor = await this.userService.resolveActor(identity);
    return this.tx.run(async (m) => {
      const r = await m.query(
        'UPDATE deal_onboarding_items SET done_at = CASE WHEN $4 THEN NOW() END, done_by = CASE WHEN $4 THEN $5::uuid END WHERE tenant_id = $1 AND deal_id = $2 AND id = $3 RETURNING id',
        [this.context.tenantId, id, itemId, done, actor.id],
      );
      if (!r.length) throw new NotFoundException('Onboarding step not found');
      return this.load(m, id);
    });
  }

  private async assertOwner(ownerId: string | null | undefined): Promise<void> {
    if (ownerId && !(await this.userService.findInternal(ownerId))) {
      throw new BadRequestException('ownerId must be an active colleague in this organisation');
    }
  }

  private async assertRefs(manager: EntityManager, clientId: string, roomId: string | null): Promise<void> {
    const [client] = await manager.query('SELECT id FROM clients WHERE tenant_id = $1 AND id = $2', [this.context.tenantId, clientId]);
    if (!client) throw new BadRequestException('clientId must be a client of the active tenant');
    if (roomId) {
      const [room] = await manager.query('SELECT client_id FROM digital_sales_rooms WHERE tenant_id = $1 AND id = $2', [this.context.tenantId, roomId]);
      if (!room || room.client_id !== clientId) throw new BadRequestException('clientRoomId must be a client room of the same client');
    }
  }
}

export interface MilestoneInput {
  title: string;
  ownerSide: MilestoneOwnerSide;
  startDate: string | null;
  dueDate: string | null;
}
export type MilestoneUpdate = Partial<MilestoneInput> & { completed?: boolean };

export interface MilestoneView {
  id: string;
  clientRoomId: string;
  title: string;
  ownerSide: MilestoneOwnerSide;
  startDate: string | null;
  dueDate: string | null;
  completed: boolean;
  completedAt: Date | null;
  completedByName: string | null;
  createdAt: Date;
}

function assertDates(start: string | null | undefined, end: string | null | undefined): void {
  if (start && end && start > end) throw new BadRequestException('startDate cannot be after dueDate');
}

@Injectable()
export class MilestonesService {
  private readonly milestones: TenantRepository<RoomMilestone>;

  constructor(
    @InjectRepository(RoomMilestone) milestones: Repository<RoomMilestone>,
    private readonly context: TenantContext,
    private readonly tx: TenantTransaction,
    private readonly userService: UserService,
    private readonly audit: AuditService,
  ) {
    this.milestones = new TenantRepository(milestones, context);
  }

  list(roomId: string): Promise<MilestoneView[]> {
    return this.tx.run(async (manager) => {
      await this.assertRoom(manager, roomId);
      return this.query(manager, roomId);
    });
  }

  async create(roomId: string, input: MilestoneInput, identity: AuthenticatedUser): Promise<MilestoneView> {
    const actor = await this.userService.resolveActor(identity);
    const view = await this.tx.run(async (manager) => {
      await this.assertRoom(manager, roomId);
      const repository = this.milestones.withManager(manager);
      assertDates(input.startDate, input.dueDate);
      const saved = await repository.save(repository.create({ ...input, clientRoomId: roomId }));
      return (await this.query(manager, roomId, saved.id))[0];
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'milestone.created', { roomId, milestoneId: view.id });
    return view;
  }

  async update(roomId: string, id: string, changes: MilestoneUpdate, identity: AuthenticatedUser): Promise<MilestoneView> {
    const external = this.context.tenant.access.scope === 'external';
    if (external && Object.keys(changes).some((k) => k !== 'completed')) {
      throw new ForbiddenException('Client contacts can only tick off their own steps');
    }
    const actor = await this.userService.resolveActor(identity);
    const view = await this.tx.run(async (manager) => {
      await this.assertRoom(manager, roomId);
      const repository = this.milestones.withManager(manager);
      const milestone = await repository.findOneBy({ id, clientRoomId: roomId });
      if (!milestone) throw new NotFoundException('Step not found');
      if (external && milestone.ownerSide === 'internal') throw new ForbiddenException('This step is for the Agera team');
      const { completed, ...rest } = changes;
      Object.assign(milestone, rest);
      assertDates(milestone.startDate, milestone.dueDate);
      if (completed !== undefined && completed !== milestone.completed) {
        milestone.completed = completed;
        milestone.completedAt = completed ? new Date() : null;
        milestone.completedBy = completed ? actor.id : null;
      }
      await repository.save(milestone);
      return (await this.query(manager, roomId, id))[0];
    });
    const action = changes.completed === true ? 'milestone.completed' : changes.completed === false ? 'milestone.reopened' : 'milestone.updated';
    this.audit.logAction(this.context.tenantId, actor.id, action, { roomId, milestoneId: id });
    return view;
  }

  async remove(roomId: string, id: string, identity: AuthenticatedUser): Promise<void> {
    const actor = await this.userService.resolveActor(identity);
    await this.tx.run(async (manager) => {
      const repository = this.milestones.withManager(manager);
      const milestone = await repository.findOneBy({ id, clientRoomId: roomId });
      if (!milestone) throw new NotFoundException('Step not found');
      await repository.remove(milestone);
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'milestone.deleted', { roomId, milestoneId: id });
  }

  private async assertRoom(manager: EntityManager, roomId: string): Promise<void> {
    const [room] = await manager.query('SELECT id FROM digital_sales_rooms WHERE tenant_id = $1 AND id = $2', [this.context.tenantId, roomId]);
    if (!room) throw new NotFoundException('Client room not found');
  }

  private query(manager: EntityManager, roomId: string, id?: string): Promise<MilestoneView[]> {
    const params: unknown[] = [this.context.tenantId, roomId];
    return manager.query(
      `SELECT m.id, m.client_room_id AS "clientRoomId", m.title, m.owner_side AS "ownerSide", to_char(m.start_date, 'YYYY-MM-DD') AS "startDate", to_char(m.due_date, 'YYYY-MM-DD') AS "dueDate",
              m.completed, m.completed_at AS "completedAt", ${PERSON('u')} AS "completedByName", m.created_at AS "createdAt"
         FROM client_room_milestones m LEFT JOIN users u ON u.id = m.completed_by
        WHERE m.tenant_id = $1 AND m.client_room_id = $2${id ? ` AND m.id = $${params.push(id)}` : ''}
        ORDER BY COALESCE(m.start_date, m.due_date) NULLS LAST, m.due_date NULLS LAST, m.created_at`,
      params,
    );
  }
}
