import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiParam, ApiProperty, ApiQuery, ApiTags } from '@nestjs/swagger';
import { AllowExternal } from '../auth/allow-external.decorator.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { ApiErrors, BEARER_AUTH } from '../core/http/api-docs.js';
import { amount, amsterdamDate, asObject, isUuid, oneOf, optionalDate, optionalString, optionalUuid, requiredString } from '../core/http/validation.js';
import { DEFAULT_ONBOARDING, type DealInput, type DealRecord, DealsService, type DealUpdate, type DealView, type MilestoneInput, MilestonesService, type MilestoneUpdate, type MilestoneView } from './deals.service.js';
import { DEAL_PRIORITIES, DEAL_STAGES, type DealPriority, type DealStage } from './entities/deal.entity.js';
import { MILESTONE_OWNER_SIDES, type MilestoneOwnerSide } from './entities/room-milestone.entity.js';

export class DealInputDto {
  @ApiProperty({ format: 'uuid' }) clientId!: string;
  @ApiProperty({ example: 'Replenishment Q3' }) title!: string;
  @ApiProperty({ required: false, example: '42000.00' }) value?: string;
  @ApiProperty({ required: false, enum: DEAL_STAGES, description: 'Only on create; afterwards use PATCH /deals/:id/stage' }) stage?: DealStage;
  @ApiProperty({ required: false, nullable: true, type: String, format: 'uuid' }) ownerId?: string | null;
  @ApiProperty({ required: false, enum: DEAL_PRIORITIES }) priority?: DealPriority;
  @ApiProperty({ required: false, nullable: true, type: String, format: 'uuid' }) clientRoomId?: string | null;
  @ApiProperty({ required: false, nullable: true, type: String, format: 'date' }) dueDate?: string | null;
  @ApiProperty({ required: false, nullable: true, type: String, format: 'date', description: 'Next follow-up; defaults to 3 working days from today for an open deal' }) nextFollowUp?: string | null;
  @ApiProperty({ required: false, nullable: true, type: String }) notes?: string | null;
}

export class DealDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) clientId!: string;
  @ApiProperty() clientName!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ example: '42000.00' }) value!: string;
  @ApiProperty({ enum: DEAL_STAGES }) stage!: DealStage;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) ownerId!: string | null;
  @ApiProperty({ type: String, nullable: true }) ownerName!: string | null;
  @ApiProperty({ enum: DEAL_PRIORITIES }) priority!: DealPriority;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) clientRoomId!: string | null;
  @ApiProperty({ type: String, nullable: true }) clientRoomName!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date' }) dueDate!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date' }) nextFollowUp!: string | null;
  @ApiProperty({ enum: ['prospect', 'client'], description: "The organisation's lifecycle: a prospect becomes a client when a deal is won" }) clientLifecycle!: 'prospect' | 'client';
  @ApiProperty({ type: String, nullable: true }) notes!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ format: 'date-time' }) updatedAt!: Date;
}

export class DealRecordDto extends DealDto {
  @ApiProperty({ type: 'array', items: { type: 'object' }, description: 'Stage changes, newest first' }) history!: unknown[];
}

export class CreateProposalDto {
  @ApiProperty({ required: false, nullable: true, type: String, format: 'uuid', description: 'Active general price list or a price list of this client; its products (with their explanation) go into the proposal' }) priceListId?: string | null;
  @ApiProperty({ required: false, nullable: true, type: String, format: 'uuid', description: 'Offer template (Documents & templates) for the introduction' }) templateId?: string | null;
  @ApiProperty({ required: false, nullable: true, type: String, format: 'uuid', description: "Client room for the document; defaults to the deal's room" }) clientRoomId?: string | null;
}

export class SendProposalDto {
  @ApiProperty({ required: false, default: true, description: 'Also e-mail the primary client contact a link to the client room (needs SMTP)' }) email?: boolean;
}

export class LostDto {
  @ApiProperty({ required: false, nullable: true, type: String }) reason?: string | null;
}

export class StageDto {
  @ApiProperty({ enum: DEAL_STAGES }) stage!: DealStage;
}

export class MilestoneInputDto {
  @ApiProperty({ example: 'Legal review of the agreement' }) title!: string;
  @ApiProperty({ required: false, enum: MILESTONE_OWNER_SIDES, description: 'Who completes the step: the Agera team, the client or both' }) ownerSide?: MilestoneOwnerSide;
  @ApiProperty({ required: false, nullable: true, type: String, format: 'date', description: 'First day of a multi-day step' }) startDate?: string | null;
  @ApiProperty({ required: false, nullable: true, type: String, format: 'date' }) dueDate?: string | null;
}

export class MilestoneUpdateDto extends MilestoneInputDto {
  @ApiProperty({ required: false, description: 'Client contacts may only send this field, for client-side or shared steps' }) completed?: boolean;
}

export class MilestoneDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) clientRoomId!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ enum: MILESTONE_OWNER_SIDES }) ownerSide!: MilestoneOwnerSide;
  @ApiProperty({ type: String, nullable: true, format: 'date' }) startDate!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date' }) dueDate!: string | null;
  @ApiProperty() completed!: boolean;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) completedAt!: Date | null;
  @ApiProperty({ type: String, nullable: true }) completedByName!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: Date;
}

function dealFields(raw: Record<string, unknown>, partial: boolean): DealInput | DealUpdate {
  const out: DealUpdate & { stage?: DealStage } = {};
  if (!partial || raw.clientId !== undefined) {
    if (!isUuid(raw.clientId)) throw new BadRequestException('clientId must be a client id (UUID)');
    out.clientId = raw.clientId;
  }
  if (!partial || raw.title !== undefined) out.title = requiredString('title', raw.title, 200).trim();
  if (raw.value !== undefined) out.value = amount('value', raw.value);
  else if (!partial) out.value = '0.00';
  if (raw.priority !== undefined) out.priority = oneOf('priority', raw.priority, DEAL_PRIORITIES);
  else if (!partial) out.priority = 'medium';
  if (!partial || raw.ownerId !== undefined) out.ownerId = optionalUuid('ownerId', raw.ownerId);
  if (!partial || raw.clientRoomId !== undefined) out.clientRoomId = optionalUuid('clientRoomId', raw.clientRoomId);
  if (!partial || raw.dueDate !== undefined) out.dueDate = optionalDate('dueDate', raw.dueDate);
  if (raw.nextFollowUp !== undefined) out.nextFollowUp = optionalDate('nextFollowUp', raw.nextFollowUp);
  if (!partial || raw.notes !== undefined) out.notes = optionalString('notes', raw.notes, 5000)?.trim() || null;
  if (raw.stage !== undefined) {
    if (partial) throw new BadRequestException('Change the stage with PATCH /v1/deals/:id/stage');
    out.stage = oneOf('stage', raw.stage, DEAL_STAGES);
  }
  if (partial && Object.keys(out).length === 0) throw new BadRequestException('Provide at least one field to change');
  return out;
}

@ApiTags('deals')
@ApiBearerAuth(BEARER_AUTH)
@ApiErrors(401, 403)
@Controller({ path: 'deals', version: '1' })
export class DealsController {
  constructor(private readonly deals: DealsService) {}

  @Get()
  @ApiOperation({ summary: 'Deal pipeline of the active tenant (Vanguard)' })
  @ApiQuery({ name: 'stage', required: false, enum: DEAL_STAGES })
  @ApiQuery({ name: 'clientId', required: false })
  @ApiOkResponse({ type: [DealDto] })
  @ApiErrors(400)
  list(@Query('stage') stage?: string, @Query('clientId') clientId?: string): Promise<DealView[]> {
    if (clientId !== undefined && !isUuid(clientId)) throw new BadRequestException('clientId must be a UUID');
    return this.deals.list({ stage: stage === undefined ? undefined : oneOf('stage', stage, DEAL_STAGES), clientId });
  }

  @Post()
  @ApiOperation({ summary: 'Create a deal (audit: deal.created)' })
  @ApiBody({ type: DealInputDto })
  @ApiCreatedResponse({ type: DealRecordDto })
  @ApiErrors(400)
  create(@Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<DealRecord> {
    return this.deals.create(dealFields(asObject(body), false) as DealInput, identity);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Deal with its stage history' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: DealRecordDto })
  @ApiErrors(400, 404)
  get(@Param('id', ParseUUIDPipe) id: string): Promise<DealRecord> {
    return this.deals.get(id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Edit a deal (audit: deal.updated)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiBody({ type: DealInputDto })
  @ApiOkResponse({ type: DealRecordDto })
  @ApiErrors(400, 404)
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<DealRecord> {
    return this.deals.update(id, dealFields(asObject(body), true), identity);
  }

  @Patch(':id/stage')
  @ApiOperation({ summary: 'Move a deal to another pipeline stage (audit: deal.stage_changed)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiBody({ type: StageDto })
  @ApiOkResponse({ type: DealRecordDto })
  @ApiErrors(400, 404)
  stage(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<DealRecord> {
    return this.deals.changeStage(id, oneOf('stage', asObject(body).stage, DEAL_STAGES), identity);
  }

  @Post(':id/proposal-sent')
  @ApiOperation({ summary: 'Mark the proposal as sent, optionally with the client-room document that was sent; moves the deal to Proposal sent (audit: deal.proposal_sent)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: DealRecordDto })
  @ApiErrors(400, 404)
  proposalSent(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<DealRecord> {
    return this.deals.markProposalSent(id, optionalUuid('documentId', asObject(body).documentId), identity);
  }

  @Post(':id/notes')
  @ApiOperation({ summary: 'Add a negotiation note, counter-offer or offer (audit: deal.note_added)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: DealRecordDto })
  @ApiErrors(400, 404)
  addNote(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<DealRecord> {
    const o = asObject(body);
    return this.deals.addNote(id, {
      kind: oneOf('kind', o.kind ?? 'note', ['note', 'counter_offer', 'our_offer'] as const),
      body: requiredString('body', o.body, 4000),
      amount: o.amount === undefined || o.amount === null || o.amount === '' ? null : amount('amount', o.amount),
      nextFollowUp: o.nextFollowUp === undefined || o.nextFollowUp === '' ? undefined : optionalDate('nextFollowUp', o.nextFollowUp),
    }, identity);
  }

  @Post(':id/proposals')
  @ApiOperation({ summary: 'Create proposal: a new version from a price list and/or offer template, stored as a document in the client room; a new lead moves to Proposal (audit: deal.proposal_created)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiBody({ type: CreateProposalDto })
  @ApiCreatedResponse({ type: DealRecordDto })
  @ApiErrors(400, 404)
  createProposal(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<DealRecord> {
    const o = asObject(body);
    return this.deals.createProposal(id, { priceListId: optionalUuid('priceListId', o.priceListId), templateId: optionalUuid('templateId', o.templateId), clientRoomId: optionalUuid('clientRoomId', o.clientRoomId) }, identity);
  }

  @Post(':id/proposals/:proposalId/send')
  @HttpCode(200)
  @ApiOperation({ summary: 'Send proposal: fixes the version, moves the deal to Sent (or Negotiation for v2+), plans a follow-up 3 working days later and e-mails the client contact when e-mail is connected (audit: deal.proposal_sent)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiParam({ name: 'proposalId', format: 'uuid' })
  @ApiBody({ type: SendProposalDto })
  @ApiOkResponse({ type: DealRecordDto, description: 'The deal plus sendResult { followUpDate, emailedTo, emailError }' })
  @ApiErrors(400, 404)
  sendProposal(@Param('id', ParseUUIDPipe) id: string, @Param('proposalId', ParseUUIDPipe) proposalId: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<DealRecord> {
    const email = asObject(body ?? {}).email;
    if (email !== undefined && typeof email !== 'boolean') throw new BadRequestException('email must be true or false');
    return this.deals.sendProposal(id, proposalId, { email: email ?? true }, identity);
  }

  @Post(':id/won')
  @HttpCode(200)
  @ApiOperation({ summary: 'Won & signed: the prospect becomes a client, an agreement is drafted for approval and handover can start (audit: deal.won, client.promoted)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: DealRecordDto })
  @ApiErrors(400, 404)
  won(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() identity: AuthenticatedUser): Promise<DealRecord> {
    return this.deals.win(id, identity);
  }

  @Post(':id/lost')
  @HttpCode(200)
  @ApiOperation({ summary: 'Lost: closes the deal with an optional reason (audit: deal.lost)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiBody({ type: LostDto })
  @ApiOkResponse({ type: DealRecordDto })
  @ApiErrors(400, 404)
  lost(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<DealRecord> {
    return this.deals.lose(id, optionalString('reason', asObject(body ?? {}).reason, 500)?.trim() || null, identity);
  }

  @Post(':id/handover')
  @ApiOperation({ summary: 'Hand the deal over to operations: coordinator (HQ admin) and onboarding checklist; moves the deal to Handed to operations (audit: deal.handed_over)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: DealRecordDto })
  @ApiErrors(400, 404)
  handover(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<DealRecord> {
    const o = asObject(body);
    const coordinatorId = optionalUuid('coordinatorId', o.coordinatorId);
    if (!coordinatorId) throw new BadRequestException('coordinatorId is required');
    const items = o.items === undefined ? [...DEFAULT_ONBOARDING] : o.items;
    if (!Array.isArray(items) || items.length > 30 || items.some((i) => typeof i !== 'string' || !i.trim() || i.length > 200)) throw new BadRequestException('items must be a list of at most 30 steps');
    return this.deals.handover(id, { coordinatorId, items: (items as string[]).map((i) => i.trim()) }, identity);
  }

  @Patch(':id/onboarding/:itemId')
  @ApiOperation({ summary: 'Tick or untick an onboarding step' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiParam({ name: 'itemId', format: 'uuid' })
  @ApiOkResponse({ type: DealRecordDto })
  @ApiErrors(400, 404)
  onboarding(@Param('id', ParseUUIDPipe) id: string, @Param('itemId', ParseUUIDPipe) itemId: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<DealRecord> {
    const done = asObject(body).done;
    if (typeof done !== 'boolean') throw new BadRequestException('done must be true or false');
    return this.deals.toggleOnboarding(id, itemId, done, identity);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a deal (audit: deal.deleted)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiNoContentResponse()
  @ApiErrors(400, 404)
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() identity: AuthenticatedUser): Promise<void> {
    return this.deals.remove(id, identity);
  }
}

function milestoneFields(raw: Record<string, unknown>, partial: boolean): MilestoneInput | MilestoneUpdate {
  const out: MilestoneUpdate = {};
  if (!partial || raw.title !== undefined) out.title = requiredString('title', raw.title, 200).trim();
  if (raw.ownerSide !== undefined) out.ownerSide = oneOf('ownerSide', raw.ownerSide, MILESTONE_OWNER_SIDES);
  else if (!partial) out.ownerSide = 'internal';
  if (!partial || raw.startDate !== undefined) out.startDate = optionalDate('startDate', raw.startDate);
  if (!partial || raw.dueDate !== undefined) out.dueDate = optionalDate('dueDate', raw.dueDate);
  if (out.dueDate && out.dueDate < amsterdamDate(new Date())) throw new BadRequestException('dueDate cannot be in the past');
  if (partial && raw.completed !== undefined) {
    if (typeof raw.completed !== 'boolean') throw new BadRequestException('completed must be true or false');
    out.completed = raw.completed;
  }
  if (partial && Object.keys(out).length === 0) throw new BadRequestException('Provide at least one field to change');
  return out;
}

@ApiTags('nexus')
@ApiBearerAuth(BEARER_AUTH)
@ApiErrors(401, 403)
@Controller({ path: 'nexus/client-rooms/:roomId/milestones', version: '1' })
export class MilestonesController {
  constructor(private readonly milestones: MilestonesService) {}

  @Get()
  @AllowExternal()
  @ApiOperation({ summary: 'Mutual action plan of a client room; client contacts see their own rooms' })
  @ApiParam({ name: 'roomId', format: 'uuid' })
  @ApiOkResponse({ type: [MilestoneDto] })
  @ApiErrors(400, 404)
  list(@Param('roomId', ParseUUIDPipe) roomId: string): Promise<MilestoneView[]> {
    return this.milestones.list(roomId);
  }

  @Post()
  @ApiOperation({ summary: 'Add a step to the action plan (audit: milestone.created)' })
  @ApiParam({ name: 'roomId', format: 'uuid' })
  @ApiBody({ type: MilestoneInputDto })
  @ApiCreatedResponse({ type: MilestoneDto })
  @ApiErrors(400, 404)
  create(@Param('roomId', ParseUUIDPipe) roomId: string, @Body() body: unknown, @CurrentUser() identity: AuthenticatedUser): Promise<MilestoneView> {
    return this.milestones.create(roomId, milestoneFields(asObject(body), false) as MilestoneInput, identity);
  }

  @Patch(':id')
  @AllowExternal()
  @ApiOperation({ summary: 'Edit or tick off a step; client contacts may only tick off client-side steps (audit: milestone.completed / reopened / updated)' })
  @ApiParam({ name: 'roomId', format: 'uuid' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiBody({ type: MilestoneUpdateDto })
  @ApiOkResponse({ type: MilestoneDto })
  @ApiErrors(400, 404)
  update(
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() identity: AuthenticatedUser,
  ): Promise<MilestoneView> {
    return this.milestones.update(roomId, id, milestoneFields(asObject(body), true), identity);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove a step (audit: milestone.deleted)' })
  @ApiParam({ name: 'roomId', format: 'uuid' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiNoContentResponse()
  @ApiErrors(400, 404)
  remove(@Param('roomId', ParseUUIDPipe) roomId: string, @Param('id', ParseUUIDPipe) id: string, @CurrentUser() identity: AuthenticatedUser): Promise<void> {
    return this.milestones.remove(roomId, id, identity);
  }
}
