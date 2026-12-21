import { accessToken } from './auth';
import { cacheable, cacheGet, cachePut } from './offlineDb';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const CONNECTION_LOST = 'The connection to the Agera server was interrupted. Check your network and try again.';

async function send<T>(method: string, path: string, body?: BodyInit, contentType?: string): Promise<T> {
  const headers: Record<string, string> = { Authorization: `Bearer ${await accessToken()}`, ...organisationHeader() };
  if (contentType) headers['Content-Type'] = contentType;
  const url = path.startsWith('/api/') ? path : `/api${path}`;
  const offlineKey = method === 'GET' && cacheable(url.slice(4)) ? url.slice(4) : null;
  // Field data saved for offline use is served from the device when there is no connection.
  const fromDevice = async (): Promise<T> => {
    const hit = offlineKey ? await cacheGet<T>(offlineKey).catch(() => null) : null;
    if (hit) return hit.data;
    throw new ApiError(0, CONNECTION_LOST);
  };
  let response: Response;
  try {
    if (offlineKey && !navigator.onLine) return await fromDevice();
    response = await fetch(url, { method, headers, body });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    // A dropped connection (shown by browsers as "Failed to fetch") is retried once for reads.
    if (method !== 'GET') throw new ApiError(0, CONNECTION_LOST);
    await new Promise((r) => window.setTimeout(r, 800));
    try {
      response = await fetch(url, { method, headers, body });
    } catch {
      return fromDevice();
    }
  }
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = (data as { message?: string | string[] } | null)?.message;
    throw new ApiError(response.status, Array.isArray(message) ? message.join(', ') : (message ?? response.statusText));
  }
  if (offlineKey) void cachePut(offlineKey, data).catch(() => undefined);
  return data as T;
}

export interface RoomDocument {
  id: string;
  clientRoomId: string;
  title: string;
  currentVersion: number;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedByName: string | null;
  downloads: number;
  idmsStatus: IdmsStatus;
  createdAt: string;
  updatedAt: string;
}

export interface RoomDocumentVersion {
  id: string;
  version: number;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  uploadedByName: string | null;
  createdAt: string;
}

export interface AgreementSignature {
  id: string;
  agreementId: string;
  clientRoomId: string | null;
  signerName: string;
  signerEmail: string;
  contentSha256: string;
  signedAt: string;
}

export type SurveyQuestionType = 'nps' | 'csat' | 'rating' | 'single_choice' | 'multi_choice' | 'text';
export type SurveyStatus = 'draft' | 'active' | 'closed' | 'archived';
export interface SurveyQuestion { id: string; type: SurveyQuestionType; label: string; required: boolean; options?: string[]; minRating?: number; maxRating?: number; showIf?: { questionId: string; equals: string } | null }
export interface SurveyDispatch { id: string; targetType: 'single_client' | 'client_cohort' | 'client_room'; clientId: string | null; clientName: string | null; clientRoomId: string | null; clientRoomName: string | null; filterCriteria: Record<string, unknown> | null; totalTargeted: number; totalContacts: number; totalResponded: number; dispatchedByName: string | null; createdAt: string }
export interface Survey { id: string; title: string; description: string | null; status: SurveyStatus; questions: SurveyQuestion[]; createdByName: string | null; responseCount: number; targetedClients: number; dispatchCount: number; nps: number | null; createdAt: string; updatedAt: string; dispatches?: SurveyDispatch[] }
export interface SurveyList { tier: LicenseTier; maxActive: number | null; activeCount: number; questionTypes: SurveyQuestionType[]; items: Survey[] }
export interface SurveyAudience { targetType: 'single_client' | 'client_cohort' | 'client_room' | 'client_list'; clientId?: string | null; clientRoomId?: string | null; all?: boolean; sector?: string | null; minArr?: number | null; maxArr?: number | null; accountManagerId?: string | null; maxHealthScore?: number | null; clientIds?: string[] }
export type ImportAction = 'create' | 'add_contact' | 'skip' | 'error';
export interface ClientImportResult {
  dryRun: boolean; fileName: string; ignoredColumns: string[];
  summary: { total: number; valid: number; skipped: number; errors: number; clientsCreated: number; contactsAdded: number };
  rows: { row: number; action: ImportAction; name: string | null; kvkNumber: string | null; erpId: string | null; contactEmail: string | null; messages: string[] }[];
}
export interface MailMergeBody extends SurveyAudience { templateId: string | null; subject?: string | null; message?: string | null; recipients: 'primary' | 'all' }
export interface MailMergePreview {
  template: { id: string | null; name: string };
  mails: { clientId: string; clientName: string; contactId: string; contactName: string; email: string; subject: string; text: string; missing: string[] }[];
  clientsWithoutEmail: { id: string; name: string }[];
  mail: MailStatus;
  ownMailbox: boolean;
}
export interface NpsResult { score: number | null; promoters: number; passives: number; detractors: number; count: number }
export interface SurveyAnalytics {
  surveyId: string; title: string; status: SurveyStatus; totalResponses: number; targetedClients: number; respondedClients: number; responseRate: number | null; nps: NpsResult;
  questions: { id: string; label: string; type: SurveyQuestionType; answered: number; skipped: number; distribution?: Record<string, number>; average?: number | null; texts?: string[]; nps?: NpsResult }[];
  bySector: { name: string; responses: number; nps: number | null }[]; byAccountManager: { name: string; responses: number; nps: number | null }[];
  respondents: { id: string; clientId: string | null; clientName: string | null; sector: string | null; accountManagerName: string | null; respondentEmail: string | null; contactName: string | null; npsScore: number | null; submittedAt: string }[];
}
export interface FeedbackSummary { responses: number; nps: NpsResult; clients: { clientId: string; name: string; responses: number; lastAt: string; nps: number | null; averageScore: number | null }[]; surveys: Survey[] }
export interface PortalSurvey { id: string; title: string; description: string | null; questions: SurveyQuestion[]; answered: boolean; clientRoomIds: string[] }
export type SurveyAnswers = Record<string, string | number | string[]>;

export interface AutomationStep {
  condition: { field: string; op: 'equals' | 'not_equals' | 'contains' | 'exists'; value: string | null } | null;
  action: 'notify_user' | 'create_exception';
  config: { userId?: string | null; title: string; message?: string | null; severity?: 'low' | 'medium' | 'high' };
  delayMinutes: number;
}
export interface AutomationRun { id: string; stepIndex: number; status: 'scheduled' | 'done' | 'skipped' | 'failed' | 'cancelled'; runAt: string; detail: string | null; attempts: number; lastError: string | null; automationVersion: number | null; createdAt: string }
export interface Automation { id: string; name: string; trigger: string; steps: AutomationStep[]; active: boolean; version: number; runCount: number; lastRunAt: string | null; createdAt: string; runs?: AutomationRun[] }
export interface AutomationList { tier: LicenseTier; maxActive: number | null; activeCount: number; items: Automation[] }
export interface AutomationCatalog { triggers: { value: string; label: string }[]; operators: string[]; actions: string[] }
export interface AutomationBody { name?: string; trigger?: string; steps?: AutomationStep[]; active?: boolean }
export interface ReportColumn { key: string; label: string; type: 'text' | 'number' | 'date' }
export interface ReportDataset { key: string; label: string; columns: ReportColumn[] }
export interface ReportDefinition {
  dataset: string;
  columns: string[];
  filters: { column: string; op: 'equals' | 'not_equals' | 'contains' | 'gt' | 'lt'; value: string }[];
  groupBy: string | null;
  aggregate: { fn: 'count' | 'sum' | 'avg' | 'min' | 'max'; column: string | null } | null;
  sort: { column: string; direction: 'asc' | 'desc' } | null;
  limit: number;
}
export interface ReportResult { columns: ReportColumn[]; rows: Record<string, unknown>[] }
export interface SavedReport { id: string; name: string; definition: ReportDefinition; pinned: boolean; createdAt: string; updatedAt: string }
export interface Kpis {
  activeClients: number; activeAgreementValue: string; openDeals: number; pipelineValue: string; overdueInvoices: number; overdueAmount: string;
  openExceptions: number; openWorkOrders: number; visitsCompletedThisMonth: number; visitsThisMonth: number;
  dealsByStage: { stage: string; count: number; value: string }[]; invoicesByStatus: { status: string; count: number; value: string }[]; tier: LicenseTier;
}

/** Fetches an authenticated file and hands it to the browser as a download. */
export async function downloadFile(path: string, fileName: string): Promise<void> {
  const response = await fetch(`/api${path}`, { headers: { Authorization: `Bearer ${await accessToken()}`, ...organisationHeader() } });
  if (!response.ok) throw new ApiError(response.status, response.statusText);
  const url = URL.createObjectURL(await response.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export async function viewFile(path: string): Promise<void> {
  const tab = window.open('', '_blank');
  const response = await fetch(`/api${path}`, { headers: { Authorization: `Bearer ${await accessToken()}`, ...organisationHeader() } });
  if (!response.ok) { tab?.close(); throw new ApiError(response.status, response.statusText); }
  const url = URL.createObjectURL(await response.blob());
  if (tab) tab.location.href = url; else window.location.assign(url);
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

const VIEW_KEY = 'agera.viewOrganisation';

/** Organisation a platform admin is viewing read-only, or null for their own organisation. */
export function viewingOrganisation(): string | null {
  return sessionStorage.getItem(VIEW_KEY);
}

export function switchOrganisation(id: string | null): void {
  if (id) sessionStorage.setItem(VIEW_KEY, id);
  else sessionStorage.removeItem(VIEW_KEY);
  window.location.hash = '#/symphony';
  window.location.reload();
}

function organisationHeader(): Record<string, string> {
  const id = viewingOrganisation();
  return id ? { 'X-Agera-Organisation': id } : {};
}

function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  return body === undefined ? send<T>(method, path) : send<T>(method, path, JSON.stringify(body), 'application/json');
}

function query(params: Record<string, string | number | null | undefined>): string {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '') as [string, string][];
  const q = new URLSearchParams(entries.map(([k, v]) => [k, String(v)]));
  return q.size ? `?${q}` : '';
}

export interface HealthCheck { status: 'ok' | 'down'; ms: number; error?: string }
export interface Health { status: 'ok' | 'degraded' | 'down'; checks?: Record<'database' | 'storage' | 'auth', HealthCheck> }

export interface Page<T> {
  items: T[];
  page: number;
  limit: number;
  total: number;
}

/* ---------- RetailPower field catalogue ---------- */

export interface Product { id: string; sku: string; name: string; brand: string | null; category: string | null; unitPrice: string; active: boolean; whyNeeded: string | null; whereOperates: string | null; howWorks: string | null; createdAt: string; updatedAt: string }
export interface PlanogramItem { id: string; productId: string; productName: string; sku: string; expectedFacings: number; shelf: string | null }
export interface PlanogramSummary { id: string; name: string; category: string | null; storeId: string | null; storeName: string | null; active: boolean; itemCount: number; totalFacings: number; updatedAt: string }
export interface Planogram { id: string; name: string; category: string | null; storeId: string | null; storeName: string | null; active: boolean; updatedAt: string; items: PlanogramItem[] }
export type FieldOrderStatus = 'draft' | 'submitted' | 'confirmed' | 'delivered' | 'cancelled';
export interface FieldOrderLine { id: string; productId: string; productName: string; sku: string; quantity: number; unitPrice: string; lineTotal: string }
export interface FieldOrder {
  id: string; storeId: string; storeName: string; clientId: string | null; clientName: string | null; visitId: string | null; status: FieldOrderStatus;
  notes: string | null; createdByName: string | null; submittedAt: string | null; createdAt: string; updatedAt: string; total: string; lineCount?: number; lines?: FieldOrderLine[];
}
export interface AuditRoundVisit { id: string; storeId: string; storeName: string; storeCode: string; visitDate: string; status: VisitStatus; fieldRepName: string | null; complianceStatus: string | null; planogramScore: number | null }
export interface AuditRound {
  id: string; name: string; checklist: string[]; dueDate: string | null; status: 'open' | 'closed'; createdByName: string | null; createdAt: string;
  roundType: 'audit' | 'campaign'; merchandiserCount?: number; requirements?: CampaignRequirements; merchandiserIds?: string[]; merchandiserNames?: string[];
  visitCount?: number; completedCount?: number; issueCount?: number; visits?: AuditRoundVisit[];
}
export interface CampaignRequirements { vehicles: number; posMaterials: string | null; apparel: string | null }
export interface VisitContext { auditRound: { id: string; name: string; checklist: string[] } | null; planograms: Planogram[] }

/* ---------- Commercial ---------- */

export type CommercialModel = 'saas_subscription' | 'on_premise_perpetual' | 'sla_maintenance' | 'pre_install_setup' | 'consultancy_field';
export type BillingFrequency = 'one_off' | 'monthly' | 'quarterly' | 'yearly';
export interface PriceLineExtra { commercialModel?: CommercialModel | null; targetSuite?: string | null; unit?: string | null; billingFrequency?: BillingFrequency | null; vatRate?: string | null; validFrom?: string | null; description?: string | null }
export interface PriceListItem extends PriceLineExtra { id: string; productId: string; sku: string; productName: string; catalogPrice: string; unitPrice: string; minQuantity: number; brand?: string | null; category?: string | null; whyNeeded?: string | null; whereOperates?: string | null; howWorks?: string | null }
export interface PriceList {
  id: string; name: string; clientId: string | null; clientName: string | null; validFrom: string | null; validTo: string | null; active: boolean; itemCount: number;
  createdAt: string; updatedAt: string; items?: PriceListItem[];
}
export type TemplateKind = 'proposal' | 'agreement' | 'letter' | 'mail';
export interface DocumentTemplate { id: string; name: string; kind: TemplateKind; body: string; active: boolean; createdAt: string; updatedAt: string }
export interface PriceListBody { name: string; clientId: string | null; validFrom: string | null; validTo: string | null; active?: boolean; items: (({ productId: string } | { sku: string; productName: string }) & { unitPrice: string | number; minQuantity: number } & PriceLineExtra)[] }

/* ---------- Workflow ---------- */

export type ApprovalEntity = 'financial_plan' | 'agreement' | 'invoice';
export interface ApprovalStep { id: string; stepOrder: number; approverId: string; approverName: string; decision: 'pending' | 'approved' | 'rejected'; comment: string | null; decidedAt: string | null }
export interface Approval {
  id: string; entityType: ApprovalEntity; entityId: string; entityLabel: string; note: string | null; status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  requestedById: string | null; requestedByName: string | null; createdAt: string; decidedAt: string | null; steps: ApprovalStep[]; currentApproverId: string | null;
  clientId: string | null; clientName: string | null;
}
export type ExceptionSeverity = 'low' | 'medium' | 'high';
export type ExceptionStatus = 'open' | 'in_progress' | 'resolved';
export interface ExceptionRecord {
  id: string; title: string; description: string | null; severity: ExceptionSeverity; status: ExceptionStatus; ownerId: string | null; ownerName: string | null;
  clientContactId: string | null; clientContactName: string | null; clientContactEmail: string | null; executiveId: string | null; executiveName: string | null;
  storeId: string | null; storeName: string | null; clientId: string | null; clientName: string | null; source: string | null; resolution: string | null;
  createdByName: string | null; resolvedAt: string | null; createdAt: string; updatedAt: string;
  /** The client is a key account: high-severity issues escalate above the account manager. */
  keyAccount: boolean;
}
export interface AppNotification { id: string; title: string; body: string | null; link: string | null; readAt: string | null; createdAt: string }
export interface ClientHealth {
  clientId: string; name: string; creditStatus: string; overdueInvoices: number; atRiskAgreements: number; openExceptions: number; activeRooms: number;
  engagementScore: number; score: number; band: 'healthy' | 'watch' | 'at_risk'; factors: string[]; surveyNps: number | null;
}

/* ---------- Symphony ---------- */

export type LicenseTier = 'vanguard' | 'symphony';

export interface Tenant {
  readOnly?: boolean;
  licenseTier: LicenseTier;
  maxSeats: number | null;
  activeSeats?: number;
  id: string;
  name: string;
  domain: string;
  createdAt: string;
}

export interface UserProfile {
  licenseTier?: LicenseTier;
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  title: string | null;
  zone: string | null;
  roles: string[];
}

export type UserRole = 'platform-admin' | 'admin' | 'user';

export interface UserSummary {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  title: string | null;
  jobRole?: string | null;
}

export type MailSecurity = 'tls' | 'starttls';
export interface MailDomain {
  id: string;
  domain: string;
  imapHost: string;
  imapPort: number;
  imapSecurity: MailSecurity;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: MailSecurity;
  allowSelfSigned: boolean;
  mailboxCount: number;
}
export type MailDomainInput = Omit<MailDomain, 'id' | 'mailboxCount'>;
export type MailboxKind = 'personal' | 'shared';
export interface Mailbox {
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
export type MailRuleKind = 'phrase' | 'amount' | 'attachment' | 'unknown_recipient';
export type MailRuleAction = 'warn' | 'hold';
export interface MailRule {
  id: string;
  name: string;
  kind: MailRuleKind;
  phrases: string[];
  amountOver: number | null;
  action: MailRuleAction;
  jobRoles: string[];
  active: boolean;
}
export type MailRuleInput = Omit<MailRule, 'id'>;
export interface MailSettings { keyConfigured: boolean; syncDays: number; domains: MailDomain[]; mailboxes: Mailbox[]; rules: MailRule[] }
export interface MyMailbox { keyConfigured: boolean; mailbox: Mailbox | null; shared: Mailbox[] }
export interface MailboxInput { kind: MailboxKind; ownerId: string | null; address: string; displayName: string | null; username: string | null; password: string | null; memberIds: string[] }
export interface MailSummary { connected: boolean; status: Mailbox['status'] | null; unread: number; review: number; failed: number; held: number; approvals: number }
export interface MailAddress { address: string; name: string }
export interface MailListItem {
  id: string;
  threadId: string;
  folder: 'inbox' | 'sent';
  direction: 'in' | 'out';
  fromAddress: string | null;
  fromName: string | null;
  to: MailAddress[];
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
export interface MailAttachment { id: string; fileName: string; mimeType?: string; sizeBytes: number }
export interface MailThreadMessage extends MailListItem { cc: MailAddress[]; text: string | null; html: string | null; mine: boolean; attachments: MailAttachment[] }
export interface MailThread { id: string; subject: string; clientId: string | null; clientName: string | null; dealId: string | null; dealTitle: string | null; messages: MailThreadMessage[] }
export interface MailThreadSummary { id: string; subject: string; lastMessageAt: string; messageCount: number; lastFrom: string | null; snippet: string; dealId: string | null; dealTitle: string | null; clientId: string | null; clientName: string | null }
export type OutboxStatus = 'checking' | 'review' | 'held' | 'approved' | 'sending' | 'sent' | 'failed' | 'rejected' | 'cancelled';
export type OutboxSource = 'compose' | 'reply' | 'forward' | 'proposal' | 'store' | 'mail_merge' | 'document';
export interface MailFinding { ruleId: string; rule: string; action: MailRuleAction; detail: string }
export interface OutboxItem {
  id: string;
  source: OutboxSource;
  to: string[];
  cc: string[];
  subject: string;
  text: string;
  status: OutboxStatus;
  findings: MailFinding[];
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
  attachments: MailAttachment[];
  canApprove: boolean;
}
export interface OutgoingMail {
  to: string[];
  cc?: string[];
  subject: string;
  text: string;
  source?: OutboxSource;
  clientId?: string | null;
  dealId?: string | null;
  replyToMessageId?: string | null;
  forwardMessageId?: string | null;
  mailboxId?: string | null;
  files?: File[];
}

export interface MailStatus {
  configured: boolean;
  connected: boolean;
  host: string | null;
  port: number;
  from: string | null;
  error: string | null;
}

export interface AuditChainCheck {
  intact: boolean;
  checked: number;
  firstBrokenSeq: number | null;
  headHash: string | null;
}

export interface AuditLog {
  id: string;
  userId: string | null;
  action: string;
  details: Record<string, unknown> | null;
  createdAt: string;
}

export interface AuditSubject {
  key: string;
  type: string;
  id: string;
  exists: boolean;
  title: string | null;
  facts: [string, string][];
  href: string | null;
  file: { path: string; name: string; view: boolean } | null;
  image: string | null;
}

export interface AuditEntryDetail {
  entry: AuditLog;
  seq: number;
  rowHash: string;
  prevHash: string | null;
  sealed: boolean;
  linked: boolean;
  subjects: AuditSubject[];
}

export interface ApiKey {
  id: string;
  partyName: string | null;
  tenantId: string;
  name: string;
  keyPrefix: string;
  createdAt: string;
  expiresAt: string | null;
}

export interface CreatedApiKey extends ApiKey {
  key: string;
}

export interface SearchHit {
  entityType: 'client' | 'store' | 'work_order' | 'agreement' | 'client_room';
  id: string;
  title: string;
  subtitle: string;
  route: string;
}

/* ---------- RetailPower ---------- */

export type WorkOrderStatus = 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';

export type WorkOrderPriority = 'low' | 'normal' | 'high' | 'urgent';

export interface WorkOrder {
  id: string;
  number: number;
  title: string;
  description: string | null;
  status: WorkOrderStatus;
  priority: WorkOrderPriority;
  assignedUserId: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface WorkOrderLog {
  id: string;
  previousStatus: WorkOrderStatus | null;
  newStatus: WorkOrderStatus;
  changedByUserId: string;
  createdAt: string;
}

export type StoreStatus = 'active' | 'closed';

export interface Store {
  id: string;
  storeCode: string;
  name: string;
  address: string | null;
  street: string | null;
  houseNumber: string | null;
  suiteNumber: string | null;
  city: string | null;
  postalCode: string | null;
  country: string | null;
  region: string | null;
  status: StoreStatus;
  clientId: string | null;
  chainId: string | null;
  partnerId: string | null;
  email: string | null;
  phone: string | null;
  createdAt: string;
  updatedAt?: string;
}

export type VisitStatus = 'PLANNED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';

export interface Visit {
  id: string;
  storeId: string;
  fieldRepId: string;
  workOrderId: string | null;
  visitDate: string;
  notes: string | null;
  /** Model A: stop in a multi-visit round (time window); model B: dedicated visit (1-2 a day). */
  visitModel: VisitModel;
  windowStart: string | null;
  windowEnd: string | null;
  plannedMinutes: number | null;
  status: VisitStatus;
  createdAt: string;
  updatedAt: string;
}

export type VisitModel = 'round' | 'dedicated';
export type SectorPreset = 'retail' | 'b2b' | 'cleaning';
export type OptionalModule = 'rackjobbing' | 'rma' | 'apparel' | 'fleet' | 'planograms';
export type OpenDealStage = 'lead_ingest' | 'proposal' | 'proposal_sent' | 'contract_negotiation';
export interface WorkspaceSettings { sectorPreset: SectorPreset; disabledModules: OptionalModule[]; billHomeToFirst: boolean; billInterStore: boolean; billLastToHome: boolean; homeLegMinutes: number; paidLunch: boolean; lunchMinutes: number; roundCapacity: number; dedicatedCapacity: number; winChances: Record<OpenDealStage, number>; updatedAt: string | null }
export interface RoundStop { id: string; storeId: string; storeName: string; city: string | null; region: string | null; visitModel: VisitModel; windowStart: string | null; windowEnd: string | null; plannedMinutes: number | null; visitDate: string; status: VisitStatus; clockedOut: boolean; clockedIn: boolean }
export interface BillableDay { userId: string; name: string; day: string; stops: number; firstIn: string; lastOut: string; onSiteMinutes: number; interStoreMinutes: number; homeLegMinutes: number; lunchDeductedMinutes: number; billableMinutes: number; pendingShifts: number }

export interface VisitReport {
  id: string;
  summary: string | null;
  auditData: Record<string, unknown>;
  updatedAt: string;
  replenishmentRoomId?: string | null;
}

export interface VisitMedia {
  id: string;
  visitId: string;
  mimeType: string;
  fileSizeBytes: number;
  url: string;
  createdAt: string;
}

export interface VisitSummary {
  visit: Visit;
  report: VisitReport | null;
  media: VisitMedia[];
}

/* ---------- Nexus ---------- */

export type Category = 'revenue' | 'cogs' | 'opex' | 'license_fee';
export type PlanStatus = 'draft' | 'approved' | 'archived';

export interface FinancialModel {
  id: string;
  modelName: string;
  fiscalYear: number;
  status: PlanStatus;
  idmsStatus: IdmsStatus;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

/** Free text; 'existing_contract' and 'new_business' are the standard values. */
export type LineCategory = string;

export interface LineItem {
  id: string;
  modelId: string;
  category: Category;
  subcategory: string | null;
  lineCategory: LineCategory;
  periodCode: string;
  projectedAmount: string;
  actualAmount: string | null;
  variance: string | null;
  currency: string;
}

export interface PnlAggregate {
  periodCode: string | null;
  category: Category;
  currency: string;
  lineCount: number;
  projected: string;
  actual: string | null;
  variance: string | null;
  variancePercent: number | null;
  fromLedger: boolean;
}

export interface LedgerPeriod {
  period: string; from: string; to: string;
  invoiced: string; creditNotes: string; netRevenue: string; licenceFees: string; cogs: string; grossMargin: string; opex: string; result: string;
  vatCharged: string; vatOnPurchases: string; vatPayable: string; invoiceCount: number; creditNoteCount: number; purchaseCount: number;
}
export type AgeingBucketId = 'not_due' | '1_30' | '31_60' | '61_90' | '90_plus';
export interface Ledger { year: number; years: number[]; quarters: LedgerPeriod[]; total: LedgerPeriod; ageing: { bucket: AgeingBucketId; count: number; amount: string }[] }

export interface PlanDeviation {
  lineId: string; modelId: string; modelName: string; clientId: string | null; clientName: string | null; category: Category; periodCode: string;
  currency: string; planned: string; actual: string; variance: string; deviationPercent: number; observedAt: string;
}
export interface PlanYear { modelId: string; status: PlanStatus; year: number; revenue: string; costs: string; actualRevenue: string; actualCosts: string }

export interface Pnl {
  rows: PnlAggregate[];
  totals: PnlAggregate[];
}

export interface StakeholderState {
  email: string;
  status: 'accepted' | 'rejected' | 'engaged';
  activityCount: number;
  lastActivityType: string;
  lastActivityAt: string;
}

export interface RoomEngagement {
  dsrId: string;
  activityCount: number;
  stakeholderCount: number;
  lastActivityAt: string;
  activityCounts: Record<string, number>;
  stakeholders: StakeholderState[];
}

export interface EngagementStatus {
  generatedAt: string;
  windowDays: number;
  summary: { activeDsrs: number; stakeholders: number; accepted: number; rejected: number; pending: number };
  dsrs: RoomEngagement[];
}

export type AlertType = 'financial_variance' | 'dsr_stagnation' | 'store_compliance';

export interface Alert {
  anomalyType: AlertType;
  sourceId: string;
  description: string;
  observedAt: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface Alerts {
  generatedAt: string;
  anomalies: Alert[];
}

export type ClientStatus = 'active' | 'archived';
export type ClientLifecycle = 'prospect' | 'client';

export type CreditStatus = 'approved' | 'review_required' | 'locked';

export type EntityCategory =
  | 'custom'
  | 'partner'
  | 'client' | 'vendor_client' | 'vendor_non_client' | 'vendor_prospect' | 'accountant' | 'notary' | 'lawyer' | 'consultant'
  | 'shareholder' | 'bank' | 'insurer' | 'agent' | 'distributor' | 'landlord' | 'tenant' | 'office_outfitter' | 'sister_company'
  | 'subsidiary' | 'office_supplier' | 'apparel_supplier' | 'apparel_printer' | 'taxi_company' | 'telecom_domain_provider' | 'private'
  | 'doctor' | 'hospital' | 'fire_department' | 'emergency_112_191' | 'police' | 'cleaning_supplier' | 'packaging_supplier'
  | 'car_rental' | 'apparel_merchandiser' | 'catering';
export type OrganizationType = 'commercial_enterprise' | 'sole_proprietor' | 'foundation_nonprofit' | 'government' | 'semi_government';
export type CompanySize = 'SME' | 'Mid-Market' | 'Large' | 'Enterprise';

export interface Client {
  id: string;
  name: string;
  legalName: string | null;
  vatNumber: string | null;
  city: string | null;
  country: string | null;
  status: ClientStatus;
  kvkNumber: string | null;
  sector: string | null;
  address: string | null;
  street: string | null;
  houseNumber: string | null;
  suiteNumber: string | null;
  postalCode: string | null;
  defaultPartnerId: string | null;
  paymentTerms: string;
  creditLimit: string;
  creditStatus: CreditStatus;
  erpId: string | null;
  accountManagerId: string | null;
  accountManagerName: string | null;
  /** Additional account managers who share this client. */
  sharedAccountManagers: { id: string; name: string }[];
  entityCategory: EntityCategory;
  customCategory?: string | null;
  organizationType: OrganizationType | null;
  companySize: CompanySize | null;
  isKeyAccount: boolean;
  /** Prospect until a deal is won; prospects get no invoices, plans or stores. */
  lifecycle: ClientLifecycle;
  becameClientAt: string | null;
  phone: string | null;
  email: string | null;
  createdBy: string | null;
  activeAgreements: number;
  activeRooms: number;
  contractValue: string;
  createdAt: string;
  updatedAt: string;
}

export interface Contact {
  id: string;
  clientId: string;
  firstName: string;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  roleTitle: string | null;
  isPrimary: boolean;
  academicTitlePrefix?: string | null;
  initials?: string | null;
  surnamePrefix?: string | null;
  academicTitleSuffix?: string | null;
  gender?: 'male' | 'female' | 'unknown';
  salutationMode?: 'formal' | 'informal';
  letterLanguage?: 'nl' | 'en' | 'de' | 'fr';
}

export type ClientInput = Pick<Client, 'name' | 'legalName' | 'vatNumber' | 'city' | 'country'> &
  Partial<Pick<Client, 'street' | 'houseNumber' | 'suiteNumber' | 'postalCode' | 'defaultPartnerId'>> &
  Partial<Pick<Client, 'isKeyAccount' | 'kvkNumber' | 'sector' | 'address' | 'paymentTerms' | 'creditLimit' | 'creditStatus' | 'erpId' | 'accountManagerId' | 'lifecycle' | 'entityCategory' | 'customCategory' | 'organizationType' | 'companySize' | 'phone' | 'email'>>;
export type ContactInput = Omit<Contact, 'id' | 'clientId'>;

export interface ClientRecord {
  client: Client;
  contacts: Contact[];
  agreements: Agreement[];
  rooms: ClientRoom[];
  stores: { id: string; storeCode: string; name: string; city: string | null; status: StoreStatus }[];
  plans: { id: string; modelName: string; fiscalYear: number; status: PlanStatus }[];
}

export interface RoomActivity {
  id: string;
  dsrId: string;
  stakeholderEmail: string;
  activityType: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export type AgreementStatus = 'pending_approval' | 'active' | 'expired';

export type AccountRole = 'PLATFORM_ADMIN' | 'HQ_ADMIN' | 'ACCOUNT_MANAGER' | 'SALES_TEAM_LEAD' | 'FIELD_REPRESENTATIVE' | 'CLIENT_VIEWER';

export interface UserAccount {
  id: string;
  name: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  role: AccountRole;
  title: string | null;
  zone: string | null;
  /** Sales team lead this person reports to. */
  teamLeadId: string | null;
  isActive: boolean;
  createdAt: string;
}

export interface UserAccountPage {
  items: UserAccount[];
  page: number;
  limit: number;
  total: number;
  managementAvailable: boolean;
}

export type NudgeRole = 'PLATFORM_ADMIN' | 'HQ_ADMIN' | 'ACCOUNT_MANAGER' | 'FIELD_REPRESENTATIVE';
export type IdmsStatus = 'DRAFT' | 'IN_REVIEW' | 'FINAL_LOCKED' | 'ARCHIVED_WORM' | 'EXPIRED_PURGE';
export type IdmsKind = 'documents' | 'agreements' | 'financial_models' | 'invoices';
export type DocumentClass = 'invoice' | 'agreement' | 'financial_plan' | 'office_doc' | 'visit_report' | 'survey_response';
export type ErasureMode = 'pseudonymize' | 'hard_delete';

export interface RetentionPolicy {
  documentClass: DocumentClass;
  lifecycle: boolean;
  wormRetentionYears: number;
  autoPurgeDays: number | null;
  erasureMode: ErasureMode;
  updatedByName: string | null;
  updatedAt: string;
}

export interface RetentionRun {
  expired: number;
  pseudonymized: number;
  deleted: number;
  byClass: Partial<Record<DocumentClass, number>>;
}

export interface Agreement {
  id: string;
  clientId: string;
  title: string;
  status: AgreementStatus;
  idmsStatus: IdmsStatus;
  documentUrl: string;
  annualValue: string;
  churnRisk: string | null;
  endDate: string | null;
  createdAt: string;
  updatedAt: string;
}

export type InvoiceStatus = 'draft' | 'issued' | 'paid' | 'cancelled' | 'credited';
export type PaymentMethod = 'bank_transfer' | 'direct_debit' | 'card' | 'cash' | 'offset';

export interface Invoice {
  id: string;
  clientId: string;
  clientName: string;
  invoiceNumber: string;
  description: string | null;
  issueDate: string;
  dueDate: string | null;
  amountExclVat: string;
  vatAmount: string;
  vatRate: string | null;
  totalAmount: string;
  status: InvoiceStatus;
  idmsStatus: IdmsStatus;
  kind: 'invoice' | 'credit_note';
  creditedInvoiceId: string | null;
  creditedInvoiceNumber: string | null;
  creditReason: string | null;
  paidAmount: string;
  creditedAmount: string;
  openAmount: string;
  overdue: boolean;
  paidAt: string | null;
  createdAt: string;
}

export interface InvoicePayment { id: string; paidOn: string; amount: string; method: PaymentMethod; reference: string | null; createdAt: string }
export interface PaymentInput { paidOn: string; amount: string; method: PaymentMethod; reference?: string | null }
export interface CreditNoteInput { reason: string; issueDate?: string; lines?: { lineId: string; quantity: string | null }[]; amountExclVat?: string | null }
export type PurchaseCategory = 'cogs' | 'opex';
export type CostType = 'goods' | 'subcontracting' | 'car_rental' | 'apparel' | 'pos_material' | 'staff' | 'housing' | 'vehicles' | 'it' | 'marketing' | 'travel' | 'other';
export interface PurchaseInvoice {
  id: string; supplierId: string | null; supplierName: string; invoiceNumber: string; invoiceDate: string; dueDate: string | null;
  category: PurchaseCategory; costType: CostType; description: string | null; clientId: string | null; clientName: string | null;
  purchaseOrderId: string | null; poNumber: string | null; amountExclVat: string; vatAmount: string; vatRate: string | null; totalAmount: string;
  status: 'open' | 'paid'; paidOn: string | null; overdue: boolean; createdAt: string;
}
export interface PurchaseInvoiceInput {
  supplierId?: string | null; supplierName: string; invoiceNumber: string; invoiceDate: string; dueDate?: string | null;
  category: PurchaseCategory; costType: CostType; description?: string | null; clientId?: string | null; amountExclVat: string; vatRate?: string;
}

export interface InvoiceLine {
  id: string;
  position: number;
  sourceType: 'agreement' | 'store_visit' | 'manual' | 'field_order' | 'purchase_order' | 'rma_case' | 'stock_claim' | 'credit';
  sourceId: string | null;
  description: string;
  quantity: string;
  unitPrice: string;
  lineTotal: string;
  vatRate: string | null;
  productId: string | null;
}

export interface BillableSources {
  agreements: { id: string; title: string; annualValue: string; suggestedAmount: string }[];
  visits: { id: string; storeName: string; visitDate: string }[];
}

export interface GenerateInvoiceInput {
  clientId: string;
  thirdPartyOneOff?: boolean;
  description: string | null;
  issueDate: string;
  dueDate: string | null;
  vatRate: string;
  lines: { sourceType: InvoiceLine['sourceType']; sourceId: string | null; description?: string | null; quantity?: string; unitPrice: string; vatRate?: string; productId?: string | null }[];
}

export interface InvoiceInput {
  clientId: string;
  invoiceNumber?: string;
  description?: string | null;
  issueDate: string;
  dueDate?: string | null;
  amountExclVat: string;
  vatAmount?: string;
  status?: 'draft' | 'issued';
}

export interface CreditHold {
  id: string;
  clientId: string | null;
  clientName: string | null;
  reason: string;
  setByName: string | null;
  createdAt: string;
  releasedAt: string | null;
  releasedByName: string | null;
  active: boolean;
}

export interface Waterfall {
  fiscalYear: number;
  currency: string;
  baseline: string;
  expansion: string;
  churn: string;
  prognosis: string;
  actuals: string;
  openPipeline: string;
  weightedPipeline: string;
  pipelineByStage: { stage: OpenDealStage; deals: number; value: string; winChance: number; weighted: string }[];
}

export type RoomStatus = 'active' | 'archived';

export type DealStage = OpenDealStage | 'won' | 'lost' | 'ops_handoff';
export type DealPriority = 'low' | 'medium' | 'high';

export interface Deal {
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
  clientLifecycle: ClientLifecycle;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DealProposal {
  id: string; version: number; status: 'draft' | 'sent' | 'superseded' | 'accepted' | 'declined';
  documentId: string | null; documentTitle: string | null; clientRoomId: string | null; clientRoomName: string | null;
  priceListName: string | null; templateName: string | null; lineCount: number; offerValue: string;
  sentAt: string | null; sentByName: string | null; emailedTo: string | null; followUpDate: string | null; createdByName: string | null; createdAt: string;
}

export interface DealRecord extends Deal {
  proposals: DealProposal[];
  wonAt: string | null; lostAt: string | null; lostReason: string | null;
  agreementId: string | null; agreementTitle: string | null; agreementStatus: string | null;
  history: { id: string; fromStage: DealStage | null; toStage: DealStage; changedByName: string | null; changedAt: string }[];
  proposalDocumentId: string | null; proposalDocumentTitle: string | null; proposalSentAt: string | null;
  opsCoordinatorId: string | null; opsCoordinatorName: string | null; handedOverAt: string | null;
  negotiation: { id: string; kind: 'note' | 'counter_offer' | 'our_offer'; body: string; amount: string | null; createdByName: string | null; createdAt: string }[];
  onboarding: { id: string; title: string; doneAt: string | null; doneByName: string | null }[];
}

export interface DealInput {
  clientId: string;
  title: string;
  value?: string;
  stage?: DealStage;
  ownerId?: string | null;
  priority?: DealPriority;
  clientRoomId?: string | null;
  dueDate?: string | null;
  nextFollowUp?: string | null;
  notes?: string | null;
}

export type MilestoneOwnerSide = 'internal' | 'client' | 'both';

export interface Milestone {
  id: string;
  clientRoomId: string;
  title: string;
  ownerSide: MilestoneOwnerSide;
  startDate: string | null;
  dueDate: string | null;
  completed: boolean;
  completedAt: string | null;
  completedByName: string | null;
  createdAt: string;
}

export interface ClientRoom {
  id: string;
  clientId: string;
  agreementId: string | null;
  roomName: string;
  status: RoomStatus;
  createdAt: string;
  updatedAt: string;
}

/* ---------- RetailPower operations (V26) ---------- */

export type ContractType = 'fixed' | 'flex';
export type CrewAvailability = 'available' | 'busy' | 'on_leave' | 'inactive';
export interface CrewMember { id: string; userId: string; name: string; email: string; isActive: boolean; contractType: ContractType; languages: string[]; brandCertifications: string[]; availableDays: number[]; availability: CrewAvailability; homeRegion: string | null; phone: string | null; notes: string | null; openVisits: number; vehicleId: string | null; firstName: string | null; lastName: string | null; gender: Gender | null; residenceCountry: string | null; residenceRegion: NlRegion | null; drivingLicenceValid: boolean; updatedAt: string }
export type Gender = 'female' | 'male' | 'other';
/** Netherlands residence regions: Noord, Oost, Zuid, West, Midden. */
export type NlRegion = 'N' | 'O' | 'Z' | 'W' | 'M';
export type ShiftStatus = 'pending' | 'approved' | 'rejected';
export interface Shift { id: string; userId: string; userName: string; contractType: ContractType | null; storeId: string | null; storeName: string | null; visitId: string | null; clockInAt: string; clockOutAt: string | null; clockInLat: number | null; clockInLng: number | null; geofenceDistanceM: number | null; hours: number | null; validationStatus: ShiftStatus; validatedByName: string | null; validatedAt: string | null; rejectionReason: string | null; notes: string | null }
export type VehicleSide = 'front' | 'back' | 'left' | 'right';
export interface VehicleAllocation { id: string; userId: string; userName: string; vehicleId: string; description: string | null; allocatedFrom: string; allocatedUntil: string | null; status: 'pending_check' | 'active' | 'returned'; checkCompletedAt: string | null; odometerKm: number | null; damageNotes: string | null; returnedAt: string | null; photos: Record<VehicleSide, boolean> }
export interface ApparelAssignment { id: string; userId: string; userName: string; item: string; size: string | null; quantity: number; issuedOn: string; returnedOn: string | null; notes: string | null }
export type RmaStatus = 'open' | 'approved' | 'shipped' | 'credited' | 'rejected';
export interface ScanNotification { requested: boolean; smtp: 'connected' | 'not_connected'; recipients: number; sent: number; failed: number }
export type RotationRule = 'fifo' | 'expiry_check' | 'none';
export type SwapRatio = '1:1' | '1:2' | '2:3' | 'destock' | 'destock_restock';
export interface RackjobCheck {
  id: string; storeId: string; storeName: string; productId: string | null; productName: string | null; productSku: string | null; visitId: string | null; visitDate: string | null;
  rmaCaseId: string | null; rmaCaseNumber: string | null; pickupQty: number; dropoffQty: number; rotationRule: RotationRule; swapRatio: SwapRatio; priceProtectionEligible: boolean; instructions: string | null;
  status: 'planned' | 'done'; actualPickupQty: number | null; actualDropoffQty: number | null; rotationDone: boolean | null; resultNotes: string | null; completedByName: string | null; completedAt: string | null;
  createdByName: string; createdAt: string;
}
export type PoCategory = 'car_rental' | 'apparel' | 'pos_material';
export type PoBilling = 'client' | 'included';
export type PoStatus = 'open' | 'matched' | 'disputed' | 'cancelled';
export interface PurchaseOrderLine { id: string; category: PoCategory; description: string; quantity: string; unitPrice: string; lineTotal: string; billing: PoBilling }
export interface PurchaseOrder {
  id: string; poNumber: string; supplierName: string; clientId: string | null; clientName: string | null; auditRoundId: string | null; auditRoundName: string | null; orderDate: string; status: PoStatus; notes: string | null;
  supplierInvoiceNumber: string | null; supplierInvoiceDate: string | null; supplierInvoiceAmount: string | null; matchedByName: string | null; matchedAt: string | null; createdByName: string; createdAt: string;
  total: string; billableTotal: string; includedTotal: string; variance: string | null; lines: PurchaseOrderLine[];
}
export interface RmaCase { id: string; caseNumber: string; storeId: string; storeName: string; productName: string | null; clientName: string | null; quantity: number; reason: string; status: RmaStatus; description: string | null; returnChannel: ReturnChannel; trackingReference: string | null; openedByName: string; createdAt: string }
export type ReturnChannel = 'merchandiser' | 'store';
export type ClaimStatus = 'submitted' | 'approved' | 'rejected' | 'paid';
export interface StockClaim { id: string; storeId: string; storeName: string; productName: string | null; clientName: string | null; claimType: string; quantity: number; amount: string; status: ClaimStatus; description: string | null; returnChannel: ReturnChannel; trackingReference: string | null; submittedByName: string; decidedByName: string | null; createdAt: string }
export interface OpsChainRow { clientId: string | null; chain: string; stores: number; visits30: number; completed30: number; nonCompliant: number; compliant: number; photos30: number; lastVisit: string | null }
export interface OpsDashboard {
  kpis: { chains: number; stores: number; visits30: number; completed30: number; compliancePercent: number | null; photos30: number; openRma: number; openClaims: number; pendingShifts: number; availableCrew: number };
  chains: OpsChainRow[];
  photos: { id: string; visitId: string; url: string; storeName: string; chain: string | null; visitDate: string; repName: string | null; createdAt: string }[];
}


export type CalendarKind = 'appointment' | 'visit' | 'round' | 'milestone' | 'leave';
export type BookingMode = 'self_service' | 'coordinator_only';
export type AssetCategory = 'meeting_room' | 'av_equipment' | 'other';
export interface BookableAsset { id: string; name: string; category: AssetCategory; bookingMode: BookingMode; active: boolean; notes: string | null }
export interface EventAsset { assetId: string; name: string; category: AssetCategory; bookingMode: BookingMode; bufferMinutes: number; bookedBy: string }
export interface AssetBooking {
  assetId: string; assetName: string; bookingMode: BookingMode; eventId: string; eventTitle: string | null; private: boolean;
  startsAt: string; endsAt: string; blockedUntil: string; bufferMinutes: number; bookedByName: string;
}
export type LeaveType = 'vacation' | 'leave' | 'sick' | 'other';
export interface LeaveRequest {
  id: string; userId: string; userName: string; leaveType: LeaveType; startDate: string; endDate: string; note: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled'; decidedByName: string | null; decidedAt: string | null; createdAt: string;
}
export interface LeaveGridData { employees: { id: string; name: string }[]; requests: LeaveRequest[]; canApprove: boolean }
export interface CalendarItem { id: string; kind: CalendarKind; title: string; start: string; end: string; allDay: boolean; link: string | null; ownerName: string | null; status: string | null; detail: string | null; provisional?: boolean }
export interface CalendarAttendee { userId: string; name: string; response: 'pending' | 'accepted' | 'declined' | 'unable'; required?: boolean; reason?: string | null }
export interface CalendarDocument {
  id: string;
  title: string;
  fileFormat: string | null;
  kind: 'attachment' | 'notes';
  clientName: string | null;
  addedBy: string;
}

export interface CalendarEvent {
  assets: EventAsset[];
  id: string; title: string; description: string | null; location: string | null; startsAt: string; endsAt: string; allDay: boolean;
  visibility: 'team' | 'private'; status: 'scheduled' | 'provisional' | 'cancelled'; clientId: string | null; clientName: string | null; storeId: string | null; storeName: string | null;
  createdBy: string; createdByName: string; attendees: CalendarAttendee[]; documents: CalendarDocument[]; planningMode?: PlanningMode;
  overrides?: CalendarOverride[]; overriddenBy?: { eventId: string; title: string; startsAt: string }[];
}
export interface CalendarEventInput { title: string; description?: string | null; location?: string | null; startsAt: string; endsAt: string; allDay?: boolean; visibility?: 'team' | 'private'; clientId?: string | null; storeId?: string | null; attendeeIds?: string[]; assets?: { assetId: string; bufferMinutes: number }[]; planningMode?: PlanningMode; optionalIds?: string[]; visitConflicts?: 'flag' | 'move'; roomConflicts?: 'free_only' | 'take_over'; provisional?: boolean; travelDay?: boolean }
export type PlanningMode = 'fixed' | 'find' | 'mandatory';
export interface CalendarOverride { kind: 'event' | 'visit' | 'asset'; action: 'flagged' | 'moved' | 'taken_over'; detail: string | null }
export interface BusyPeriod { start: string; end: string; source?: 'event' | 'leave' | 'visit'; refId: string | null; title: string | null; mandatory?: boolean }
export interface Availability { people: { userId: string; name: string; busy: BusyPeriod[] }[]; assets: { assetId: string; name: string; bookingMode: BookingMode; busy: BusyPeriod[] }[] }

export const api = {
  // Symphony
  tenant: () => request<Tenant>('GET', '/tenants/me'),
  tenants: () => request<Tenant[]>('GET', '/tenants'),
  createTenant: (body: { name: string; domain: string }) => request<Tenant>('POST', '/tenants', body),
  setLicense: (id: string, body: { licenseTier: LicenseTier; maxSeats?: number | null }) => request<Tenant>('PATCH', `/tenants/${id}/license`, body),
  me: () => request<UserProfile>('GET', '/users/me'),
  surveys: () => request<SurveyList>('GET', '/v1/surveys'),
  survey: (id: string) => request<Survey>('GET', `/v1/surveys/${id}`),
  createSurvey: (body: { title: string; description?: string | null; questions: SurveyQuestion[] }) => request<Survey>('POST', '/v1/surveys', body),
  updateSurvey: (id: string, body: { title?: string; description?: string | null; questions?: SurveyQuestion[] }) => request<Survey>('PATCH', `/v1/surveys/${id}`, body),
  setSurveyStatus: (id: string, status: SurveyStatus) => request<Survey>('PATCH', `/v1/surveys/${id}/status`, { status }),
  surveyAudience: (body: SurveyAudience) => request<{ clients: number; contacts: number; sectors: string[] }>('POST', '/v1/surveys/audience', body),
  dispatchSurvey: (id: string, body: SurveyAudience) => request<{ id: string; totalTargeted: number; totalContacts: number }>('POST', `/v1/surveys/${id}/dispatch`, body),
  surveyAnalytics: (id: string, filter: { sector?: string; accountManagerId?: string } = {}) => request<SurveyAnalytics>('GET', `/v1/surveys/${id}/analytics${query(filter)}`),
  exportSurvey: (id: string, title: string) => downloadFile(`/v1/surveys/${id}/export`, `${title.replace(/[^\w-]+/g, '-')}-${new Date().toISOString().slice(0, 10)}.csv`),
  feedbackSummary: () => request<FeedbackSummary>('GET', '/v1/surveys/summary'),
  portalSurveys: () => request<PortalSurvey[]>('GET', '/v1/portal/surveys'),
  respondSurvey: (id: string, answers: SurveyAnswers) => request<{ id: string }>('POST', `/v1/portal/surveys/${id}/respond`, { answers }),
  automationCatalog: () => request<AutomationCatalog>('GET', '/v1/automations/catalog'),
  automations: () => request<AutomationList>('GET', '/v1/automations'),
  automation: (id: string) => request<Automation>('GET', `/v1/automations/${id}`),
  createAutomation: (body: AutomationBody) => request<Automation>('POST', '/v1/automations', body),
  updateAutomation: (id: string, body: AutomationBody) => request<Automation>('PATCH', `/v1/automations/${id}`, body),
  deleteAutomation: (id: string) => request<void>('DELETE', `/v1/automations/${id}`),
  cancelAutomationRun: (id: string, runId: string) => request<void>('POST', `/v1/automations/${id}/runs/${runId}/cancel`),
  reportDatasets: () => request<ReportDataset[]>('GET', '/v1/reports/datasets'),
  kpis: () => request<Kpis>('GET', '/v1/reports/kpis'),
  exportDataset: (key: string) => downloadFile(`/v1/reports/datasets/${key}/export`, `agera-${key}-${new Date().toISOString().slice(0, 10)}.csv`),
  runReport: (def: ReportDefinition) => request<ReportResult>('POST', '/v1/reports/run', def),
  savedReports: () => request<SavedReport[]>('GET', '/v1/reports/saved'),
  saveReport: (name: string, definition: ReportDefinition, pinned: boolean) => request<SavedReport>('POST', '/v1/reports/saved', { name, definition, pinned }),
  updateSavedReport: (id: string, body: { name?: string; definition?: ReportDefinition; pinned?: boolean }) => request<SavedReport>('PATCH', `/v1/reports/saved/${id}`, body),
  deleteSavedReport: (id: string) => request<void>('DELETE', `/v1/reports/saved/${id}`),
  users: () => request<UserSummary[]>('GET', '/users'),
  auditEntry: (id: string) => request<AuditEntryDetail>('GET', `/audit-logs/${id}`),
  auditLogs: (page: number, limit = 50, mine = false) => request<Page<AuditLog>>('GET', `/audit-logs${query({ page, limit, mine: mine ? 'true' : null })}`),
  verifyAuditChain: () => request<AuditChainCheck>('GET', '/audit-logs/verify'),
  // RetailPower operations
  opsDashboard: () => request<OpsDashboard>('GET', '/v1/operations/dashboard'),
  crew: () => request<CrewMember[]>('GET', '/v1/operations/crew'),
  createCrew: (body: Partial<CrewMember> & { userId: string }) => request<{ id: string }>('POST', '/v1/operations/crew', body),
  updateCrew: (id: string, body: Partial<CrewMember>) => request<{ id: string }>('PATCH', `/v1/operations/crew/${id}`, body),
  shifts: (params: { status?: ShiftStatus; from?: string; to?: string; userId?: string } = {}) => request<Shift[]>('GET', `/v1/operations/shifts${query(params)}`),
  myOpenShift: () => request<Shift | null>('GET', '/v1/operations/shifts/mine/open'),
  myRound: () => request<RoundStop[]>('GET', '/v1/operations/shifts/mine/round'),
  billableDays: (from: string, to: string) => request<BillableDay[]>('GET', `/v1/operations/hours/billable${query({ from, to })}`),
  workspaceSettings: () => request<WorkspaceSettings>('GET', '/v1/operations/settings'),
  updateWorkspaceSettings: (body: Partial<Omit<WorkspaceSettings, 'updatedAt'>>) => request<WorkspaceSettings>('PATCH', '/v1/operations/settings', body),
  clockIn: (body: { storeId?: string | null; visitId?: string | null; lat?: number; lng?: number; notes?: string | null }) => request<Shift>('POST', '/v1/operations/shifts/clock-in', body),
  clockOut: (body: { lat?: number; lng?: number }) => request<Shift>('POST', '/v1/operations/shifts/clock-out', body),
  recordShift: (body: { userId: string; storeId: string | null; clockInAt: string; clockOutAt: string; notes: string | null }) => request<Shift>('POST', '/v1/operations/shifts', body),
  validateShift: (id: string, decision: 'approved' | 'rejected', reason?: string) => request<Shift>('PATCH', `/v1/operations/shifts/${id}/validation`, { decision, reason }),
  exportHours: (from: string, to: string) => downloadFile(`/v1/operations/shifts/export.csv${query({ from, to })}`, `validated-hours-${from.slice(0, 10)}-${to.slice(0, 10)}.csv`),
  vehicles: () => request<VehicleAllocation[]>('GET', '/v1/operations/vehicles'),
  allocateVehicle: (body: { userId: string; vehicleId: string; description: string | null; allocatedFrom: string | null; allocatedUntil: string | null }) => request<VehicleAllocation>('POST', '/v1/operations/vehicles', body),
  uploadVehiclePhoto: (id: string, side: VehicleSide, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return send<VehicleAllocation>('POST', `/v1/operations/vehicles/${id}/photos/${side}`, form);
  },
  vehiclePhotoUrl: (id: string, side: VehicleSide) => `/api/v1/operations/vehicles/${id}/photos/${side}`,
  completeVehicleCheck: (id: string, body: { odometerKm: number | null; damageNotes: string | null }) => request<VehicleAllocation>('POST', `/v1/operations/vehicles/${id}/check`, body),
  returnVehicle: (id: string) => request<VehicleAllocation>('POST', `/v1/operations/vehicles/${id}/return`),
  apparel: () => request<ApparelAssignment[]>('GET', '/v1/operations/apparel'),
  issueApparel: (body: { userId: string; item: string; size: string | null; quantity: number; issuedOn: string | null; notes: string | null }) => request<{ id: string }>('POST', '/v1/operations/apparel', body),
  returnApparel: (id: string) => request<{ id: string }>('POST', `/v1/operations/apparel/${id}/return`),
  rmaCases: () => request<RmaCase[]>('GET', '/v1/operations/rma'),
  openRma: (body: { storeId: string; productId: string | null; clientId: string | null; quantity: number; reason: string; description: string | null; returnChannel: ReturnChannel; trackingReference: string | null }) => request<RmaCase>('POST', '/v1/operations/rma', body),
  setRmaStatus: (id: string, status: RmaStatus) => request<RmaCase>('PATCH', `/v1/operations/rma/${id}/status`, { status }),
  stockClaims: () => request<StockClaim[]>('GET', '/v1/operations/stock-claims'),
  rackjobChecks: () => request<RackjobCheck[]>('GET', '/v1/operations/rackjobbing'),
  createRackjobCheck: (body: { storeId: string; productId: string | null; visitId: string | null; rmaCaseId: string | null; pickupQty: number; dropoffQty: number; rotationRule: RotationRule; swapRatio: SwapRatio; priceProtectionEligible: boolean; instructions: string | null }) =>
    request<RackjobCheck>('POST', '/v1/operations/rackjobbing', body),
  completeRackjobCheck: (id: string, body: { actualPickupQty: number; actualDropoffQty: number; rotationDone: boolean; notes: string | null }) => request<RackjobCheck>('POST', `/v1/operations/rackjobbing/${id}/complete`, body),
  purchaseOrders: () => request<PurchaseOrder[]>('GET', '/v1/operations/purchase-orders'),
  createPurchaseOrder: (body: { supplierName: string; clientId: string | null; auditRoundId: string | null; orderDate: string | null; notes: string | null; lines: { category: PoCategory; description: string; quantity: string; unitPrice: string; billing: PoBilling }[] }) =>
    request<PurchaseOrder>('POST', '/v1/operations/purchase-orders', body),
  matchPurchaseOrder: (id: string, body: { invoiceNumber: string; invoiceDate: string | null; amount: string }) => request<PurchaseOrder>('POST', `/v1/operations/purchase-orders/${id}/match`, body),
  cancelPurchaseOrder: (id: string) => request<PurchaseOrder>('POST', `/v1/operations/purchase-orders/${id}/cancel`),
  submitClaim: (body: { storeId: string; productId: string | null; clientId: string | null; claimType: string; quantity: number; amount: string | number; description: string | null; returnChannel: ReturnChannel; trackingReference: string | null }) => request<StockClaim>('POST', '/v1/operations/stock-claims', body),
  setClaimStatus: (id: string, status: ClaimStatus) => request<StockClaim>('PATCH', `/v1/operations/stock-claims/${id}/status`, { status }),
  mailStatus: () => request<MailStatus>('GET', '/v1/mail/status'),
  mailSummary: () => request<MailSummary>('GET', '/v1/mail/summary'),
  myMailbox: () => request<MyMailbox>('GET', '/v1/mail/mailbox'),
  mailMessages: (folder: 'inbox' | 'sent', q: string, page: number, mailboxId?: string | null) => request<{ items: MailListItem[]; total: number; page: number }>('GET', `/v1/mail/messages${query({ folder, q: q || undefined, page, mailboxId: mailboxId || undefined })}`),
  mailThread: (id: string) => request<MailThread>('GET', `/v1/mail/threads/${id}`),
  linkMailThread: (id: string, body: { clientId: string | null; dealId: string | null }) => request<MailThread>('PATCH', `/v1/mail/threads/${id}`, body),
  mailHistory: (filter: { clientId?: string; dealId?: string }) => request<MailThreadSummary[]>('GET', `/v1/mail/history${query(filter)}`),
  downloadMailAttachment: (a: MailAttachment) => downloadFile(`/v1/mail/attachments/${a.id}`, a.fileName),
  outbox: (status?: OutboxStatus) => request<OutboxItem[]>('GET', `/v1/mail/outbox${query({ status })}`),
  outboxItem: (id: string) => request<OutboxItem>('GET', `/v1/mail/outbox/${id}`),
  sendOutgoing: (mail: OutgoingMail) => {
    const form = new FormData();
    mail.to.forEach((a) => form.append('to', a));
    (mail.cc ?? []).forEach((a) => form.append('cc', a));
    form.append('subject', mail.subject);
    form.append('text', mail.text);
    form.append('source', mail.source ?? 'compose');
    for (const key of ['clientId', 'dealId', 'replyToMessageId', 'forwardMessageId', 'mailboxId'] as const) if (mail[key]) form.append(key, mail[key]!);
    (mail.files ?? []).forEach((f) => form.append('files', f));
    return send<OutboxItem>('POST', '/v1/mail/outbox', form);
  },
  confirmOutgoing: (id: string) => request<OutboxItem>('POST', `/v1/mail/outbox/${id}/confirm`),
  cancelOutgoing: (id: string) => request<OutboxItem>('POST', `/v1/mail/outbox/${id}/cancel`),
  retryOutgoing: (id: string) => request<OutboxItem>('POST', `/v1/mail/outbox/${id}/retry`),
  mailApprovals: () => request<OutboxItem[]>('GET', '/v1/mail/approvals'),
  approveOutgoing: (id: string, comment: string | null) => request<OutboxItem>('POST', `/v1/mail/outbox/${id}/approve`, { comment }),
  rejectOutgoing: (id: string, comment: string) => request<OutboxItem>('POST', `/v1/mail/outbox/${id}/reject`, { comment }),
  mailSettings: () => request<MailSettings>('GET', '/v1/mail-settings'),
  testMailbox: (mailboxId: string | null, body: { address: string; username: string | null; password: string | null }) => request<{ domain: string; imap: string | null; smtp: string | null }>('POST', '/v1/mail-settings/mailboxes/test', { ...body, mailboxId }),
  saveMailbox: (id: string | null, body: MailboxInput) => request<Mailbox>(id ? 'PUT' : 'POST', id ? `/v1/mail-settings/mailboxes/${id}` : '/v1/mail-settings/mailboxes', body),
  disconnectMailbox: (id: string) => request<null>('DELETE', `/v1/mail-settings/mailboxes/${id}`),
  saveMailSyncDays: (syncDays: number) => request<null>('PUT', '/v1/mail-settings', { syncDays }),
  discoverMailDomain: (domain: string) => request<Omit<MailDomainInput, 'domain' | 'allowSelfSigned'> & { found: boolean; provider?: string }>('GET', `/v1/mail-settings/discover${query({ domain })}`),
  addMailDomain: (body: MailDomainInput) => request<MailDomain>('POST', '/v1/mail-settings/domains', body),
  updateMailDomain: (id: string, body: MailDomainInput) => request<MailDomain>('PUT', `/v1/mail-settings/domains/${id}`, body),
  removeMailDomain: (id: string) => request<null>('DELETE', `/v1/mail-settings/domains/${id}`),
  testMailDomain: (id: string) => request<{ imap: string | null; smtp: string | null }>('POST', `/v1/mail-settings/domains/${id}/test`),
  addMailRule: (body: MailRuleInput) => request<MailRule>('POST', '/v1/mail-settings/rules', body),
  updateMailRule: (id: string, body: MailRuleInput) => request<MailRule>('PUT', `/v1/mail-settings/rules/${id}`, body),
  removeMailRule: (id: string) => request<null>('DELETE', `/v1/mail-settings/rules/${id}`),
  importClients: (file: File, dryRun: boolean) => {
    const form = new FormData();
    form.append('file', file);
    return send<ClientImportResult>('POST', `/v1/clients/import?dryRun=${dryRun}`, form);
  },
  mailMergePreview: (body: MailMergeBody) => request<MailMergePreview>('POST', '/v1/mail-merge/preview', body),
  mailMergeSend: (body: MailMergeBody) => request<{ sent: number; waiting: number; failed: { email: string; error: string }[] }>('POST', '/v1/mail-merge/send', body),
  sendMail: (input: { to: string; subject: string; text: string; clientId?: string }) => request<{ messageId: string }>('POST', '/v1/mail/send', input),
  apiKeys: () => request<Page<ApiKey>>('GET', '/api-keys?limit=100'),
  createApiKey: (body: { name: string; partyName?: string | null; expiresAt?: string }) => request<CreatedApiKey>('POST', '/api-keys', body),
  revokeApiKey: (id: string) => request<null>('DELETE', `/api-keys/${id}`),
  search: (q: string) => request<SearchHit[]>('GET', `/search${query({ q })}`),

  // RetailPower
  workOrders: (clientId?: string) => request<Page<WorkOrder>>('GET', `/work-orders${query({ limit: 100, clientId })}`),
  workOrder: (id: string) => request<WorkOrder>('GET', `/work-orders/${id}`),
  workOrderLogs: (id: string) => request<WorkOrderLog[]>('GET', `/work-orders/${id}/logs`),
  userAccounts: (params: { q?: string; role?: string; status?: string; page?: number; limit?: number }) =>
    request<UserAccountPage>('GET', `/users/accounts${query(params)}`),
  inviteUser: (body: { email: string; firstName: string; lastName: string; role: AccountRole; clientId?: string; entityId?: string }) =>
    request<{ user: UserAccount; temporaryPassword: string }>('POST', '/users', body),
  setUserProfile: (id: string, body: { title?: string | null; zone?: string | null; teamLeadId?: string | null }) => request<UserAccount>('PATCH', `/users/${id}/profile`, body),
  setUserRole: (id: string, role: AccountRole) => request<UserAccount>('PATCH', `/users/${id}/role`, { role }),
  setUserStatus: (id: string, isActive: boolean) => request<UserAccount>('PATCH', `/users/${id}/status`, { isActive }),
  updateWorkOrder: (id: string, body: { title?: string; description?: string | null; priority?: WorkOrderPriority }) =>
    request<WorkOrder>('PATCH', `/work-orders/${id}`, body),
  updateStore: (id: string, body: Partial<Pick<Store, 'storeCode' | 'name' | 'street' | 'houseNumber' | 'suiteNumber' | 'city' | 'postalCode' | 'country' | 'region' | 'status' | 'clientId' | 'chainId' | 'partnerId' | 'email' | 'phone'>>) =>
    request<Store>('PATCH', `/stores/${id}`, body),
  updateVisit: (id: string, body: { visitDate?: string; notes?: string | null; fieldRepId?: string } & Partial<Pick<Visit, 'visitModel' | 'windowStart' | 'windowEnd' | 'plannedMinutes'>>) =>
    request<Visit>('PATCH', `/visits/${id}`, body),
  updateAgreement: (id: string, body: { title?: string; documentUrl?: string; annualValue?: string; churnRisk?: string; endDate?: string | null }) =>
    request<Agreement>('PATCH', `/v1/agreements/${id}`, body),
  createWorkOrder: (body: { title: string; description?: string; priority?: WorkOrderPriority; assignedUserId?: string | null }) =>
    request<WorkOrder>('POST', '/work-orders', body),
  assignWorkOrder: (id: string, assignedUserId: string | null) =>
    request<WorkOrder>('PATCH', `/work-orders/${id}/assign`, { assignedUserId }),
  setWorkOrderStatus: (id: string, status: WorkOrderStatus) => request<WorkOrder>('PATCH', `/work-orders/${id}/status`, { status }),
  /** All stores, page by page (the API serves at most 100 per page), so filters see every store. */
  stores: async () => {
    const first = await request<Page<Store>>('GET', '/stores?limit=100&page=1');
    const items = [...first.items];
    for (let page = 2; items.length < first.total && page <= 100; page++) items.push(...(await request<Page<Store>>('GET', `/stores?limit=100&page=${page}`)).items);
    return { ...first, items };
  },
  createStore: (body: { storeCode: string; name: string; region?: string } & Partial<Pick<Store, 'street' | 'houseNumber' | 'suiteNumber' | 'city' | 'postalCode' | 'country' | 'clientId' | 'chainId' | 'partnerId' | 'email' | 'phone'>>) =>
    request<Store>('POST', '/stores', body),
  visits: (storeId?: string, clientId?: string, filter: { fieldRepId?: string; from?: string; to?: string; page?: number } = {}) => request<Page<Visit>>('GET', `/visits${query({ limit: 100, storeId, clientId, ...filter })}`),
  visitSummary: (id: string) => request<VisitSummary>('GET', `/visits/${id}/summary`),
  createVisit: (body: { storeId: string; visitDate: string; fieldRepId?: string | null; workOrderId?: string | null; notes?: string } & Partial<Pick<Visit, 'visitModel' | 'windowStart' | 'windowEnd' | 'plannedMinutes'>>) =>
    request<Visit>('POST', '/visits', body),
  setVisitStatus: (id: string, status: VisitStatus) => request<Visit>('PATCH', `/visits/${id}/status`, { status }),
  saveVisitReport: (id: string, body: { summary: string; auditData: Record<string, unknown> }) =>
    request<VisitReport>('POST', `/visits/${id}/report`, body),
  uploadVisitPhoto: (id: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return send<VisitMedia>('POST', `/visits/${id}/media`, form);
  },
  deleteVisitPhoto: (visitId: string, mediaId: string) => request<null>('DELETE', `/visits/${visitId}/media/${mediaId}`),
  /** Photos need the bearer token, so they are fetched as blobs and shown via object URLs. */
  photoBlob: async (url: string) => {
    const response = await fetch(url, { headers: { Authorization: `Bearer ${await accessToken()}`, ...organisationHeader() } });
    if (!response.ok) throw new ApiError(response.status, response.statusText);
    return response.blob();
  },

  // Nexus
  models: () => request<FinancialModel[]>('GET', '/v1/financials/models'),
  model: (id: string) => request<FinancialModel>('GET', `/v1/financials/models/${id}`),
  createModel: (body: { modelName: string; fiscalYear: number; metadata?: Record<string, unknown> }) =>
    request<FinancialModel>('POST', '/v1/financials/models', body),
  setModelStatus: (id: string, status: PlanStatus) => request<FinancialModel>('PATCH', `/v1/financials/models/${id}/status`, { status }),
  lineItems: (modelId: string) => request<LineItem[]>('GET', `/v1/financials/models/${modelId}/line-items`),
  createLineItem: (
    modelId: string,
    body: { category: Category; subcategory?: string; lineCategory?: LineCategory; periodCode: string; projectedAmount: string; actualAmount?: string | null },
  ) => request<LineItem>('POST', `/v1/financials/models/${modelId}/line-items`, body),
  updateLineItem: (id: string, body: { projectedAmount?: string; actualAmount?: string | null; lineCategory?: LineCategory }) =>
    request<LineItem>('PATCH', `/v1/financials/line-items/${id}`, body),
  pnl: (params: { modelId?: string; period?: string; clientId?: string }) => request<Pnl>('GET', `/v1/financials/pnl${query(params)}`),
  ledger: (year: number) => request<Ledger>('GET', `/v1/financials/ledger?year=${year}`),
  planDeviations: () => request<PlanDeviation[]>('GET', '/v1/financials/deviations'),
  planYears: (from: number, to: number) => request<PlanYear[]>('GET', `/v1/financials/plan-years?from=${from}&to=${to}`),
  engagement: (roomId?: string) => request<EngagementStatus>('GET', `/v1/nexus/dsr-status${query({ dsrId: roomId })}`),
  activities: (roomId: string) => request<RoomActivity[]>('GET', `/v1/nexus/dsr-activities${query({ dsrId: roomId })}`),
  recordActivity: (body: { dsrId: string; stakeholderEmail: string; activityType: string; details?: Record<string, unknown> }) =>
    request<RoomActivity>('POST', '/v1/nexus/dsr-activities', body),
  alerts: (clientId?: string) => request<Alerts>('GET', `/v1/nexus/anomalies${query({ clientId })}`),
  deals: (params: { stage?: DealStage; clientId?: string } = {}) => {
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v) as [string, string][]).toString();
    return request<Deal[]>('GET', `/v1/deals${q ? `?${q}` : ''}`);
  },
  deal: (id: string) => request<DealRecord>('GET', `/v1/deals/${id}`),
  createDeal: (body: DealInput) => request<DealRecord>('POST', '/v1/deals', body),
  updateDeal: (id: string, body: Partial<Omit<DealInput, 'stage'>>) => request<DealRecord>('PATCH', `/v1/deals/${id}`, body),
  setDealStage: (id: string, stage: DealStage) => request<DealRecord>('PATCH', `/v1/deals/${id}/stage`, { stage }),
  deleteDeal: (id: string) => request<void>('DELETE', `/v1/deals/${id}`).then(() => true),
  milestones: (roomId: string) => request<Milestone[]>('GET', `/v1/nexus/client-rooms/${roomId}/milestones`),
  addMilestone: (roomId: string, body: { title: string; ownerSide: MilestoneOwnerSide; startDate: string | null; dueDate: string | null }) =>
    request<Milestone>('POST', `/v1/nexus/client-rooms/${roomId}/milestones`, body),
  updateMilestone: (roomId: string, id: string, body: Partial<{ title: string; ownerSide: MilestoneOwnerSide; startDate: string | null; dueDate: string | null; completed: boolean }>) =>
    request<Milestone>('PATCH', `/v1/nexus/client-rooms/${roomId}/milestones/${id}`, body),
  deleteMilestone: (roomId: string, id: string) => request<void>('DELETE', `/v1/nexus/client-rooms/${roomId}/milestones/${id}`).then(() => true),
  invoices: (params: { clientId?: string; status?: InvoiceStatus } = {}) => {
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v) as [string, string][]).toString();
    return request<Invoice[]>('GET', `/v1/invoices${q ? `?${q}` : ''}`);
  },
  clientInvoices: (clientId: string) => request<Invoice[]>('GET', `/v1/clients/${clientId}/invoices`),
  createInvoice: (body: InvoiceInput) => request<Invoice>('POST', '/v1/invoices', body),
  generateInvoice: (body: GenerateInvoiceInput) => request<Invoice>('POST', '/v1/invoices/generate', body),
  billable: (clientId: string) => request<BillableSources>('GET', `/v1/clients/${clientId}/billable`),
  invoiceLines: (id: string) => request<InvoiceLine[]>('GET', `/v1/invoices/${id}/lines`),
  setInvoiceStatus: (id: string, status: InvoiceStatus) => request<Invoice>('PATCH', `/v1/invoices/${id}/status`, { status }),
  invoicePayments: (id: string) => request<InvoicePayment[]>('GET', `/v1/invoices/${id}/payments`),
  addInvoicePayment: (id: string, body: PaymentInput) => request<Invoice>('POST', `/v1/invoices/${id}/payments`, body),
  createCreditNote: (id: string, body: CreditNoteInput) => request<Invoice>('POST', `/v1/invoices/${id}/credit-note`, body),
  purchaseInvoices: (params: { from?: string; to?: string; category?: PurchaseCategory; clientId?: string; status?: 'open' | 'paid' } = {}) =>
    request<PurchaseInvoice[]>('GET', `/v1/purchase-invoices${query(params)}`),
  createPurchaseInvoice: (body: PurchaseInvoiceInput) => request<PurchaseInvoice>('POST', '/v1/purchase-invoices', body),
  markPurchaseInvoicePaid: (id: string, paidOn: string) => request<PurchaseInvoice>('PATCH', `/v1/purchase-invoices/${id}/paid`, { paidOn }),
  creditHolds: (includeReleased = false) => request<CreditHold[]>('GET', `/v1/governance/credit-holds${includeReleased ? '?includeReleased=true' : ''}`),
  createCreditHold: (body: { clientId: string | null; reason: string }) => request<CreditHold>('POST', '/v1/governance/credit-holds', body),
  releaseCreditHold: (id: string) => request<CreditHold>('DELETE', `/v1/governance/credit-holds/${id}`),
  waterfall: (fiscalYear: number) => request<Waterfall>('GET', `/v1/financials/waterfall?fiscalYear=${fiscalYear}`),
  rooms: () => request<ClientRoom[]>('GET', '/v1/dsrs'),
  room: (id: string) => request<ClientRoom>('GET', `/v1/dsrs/${id}`),
  createRoom: (body: { clientId: string; roomName: string; agreementId?: string | null }) => request<ClientRoom>('POST', '/v1/dsrs', body),
  setRoomStatus: (id: string, status: RoomStatus) => request<ClientRoom>('PATCH', `/v1/dsrs/${id}/status`, { status }),
  health: () => request<Health>('GET', '/health'),
  clients: () => request<Client[]>('GET', '/v1/clients'),
  approvals: (params: { mine?: boolean; entityId?: string; status?: string } = {}) =>
    request<Approval[]>('GET', `/v1/approvals${query({ mine: params.mine ? 'true' : undefined, entityId: params.entityId, status: params.status })}`),
  approval: (id: string) => request<Approval>('GET', `/v1/approvals/${id}`),
  requestApproval: (body: { entityType: ApprovalEntity; entityId: string; approverIds: string[]; note?: string | null }) => request<Approval>('POST', '/v1/approvals', body),
  decideApproval: (id: string, decision: 'approved' | 'rejected', comment?: string) => request<Approval>('POST', `/v1/approvals/${id}/decision`, { decision, comment: comment || null }),
  cancelApproval: (id: string) => request<Approval>('POST', `/v1/approvals/${id}/cancel`),
  exceptions: (status?: string) => request<ExceptionRecord[]>('GET', `/v1/exceptions${status ? `?status=${status}` : ''}`),
  exception: (id: string) => request<ExceptionRecord>('GET', `/v1/exceptions/${id}`),
  createException: (body: { title: string; description?: string | null; severity: ExceptionSeverity; ownerId?: string | null; clientContactId?: string | null; executiveId?: string | null; storeId?: string | null; clientId?: string | null; source?: string | null }) =>
    request<ExceptionRecord>('POST', '/v1/exceptions', body),
  updateException: (id: string, body: Partial<{ title: string; description: string | null; severity: ExceptionSeverity; status: ExceptionStatus; ownerId: string | null; clientContactId: string | null; executiveId: string | null; resolution: string | null }>) =>
    request<ExceptionRecord>('PATCH', `/v1/exceptions/${id}`, body),
  notifications: () => request<{ unread: number; items: AppNotification[] }>('GET', '/v1/notifications'),
  nudge: (body: { role: NudgeRole | null; userId: string | null; step: string; record: string; link: string }) => request<{ notified: number }>('POST', '/v1/notifications/nudge', body),
  readNotifications: (id?: string) => request<null>('POST', '/v1/notifications/read', id ? { id } : {}),
  clientsHealth: () => request<ClientHealth[]>('GET', '/v1/clients-health'),
  priceLists: (clientId?: string) => request<PriceList[]>('GET', `/v1/price-lists${clientId ? `?clientId=${clientId}` : ''}`),
  priceList: (id: string) => request<PriceList>('GET', `/v1/price-lists/${id}`),
  createPriceList: (body: PriceListBody) => request<PriceList>('POST', '/v1/price-lists', body),
  updatePriceList: (id: string, body: Partial<PriceListBody>) => request<PriceList>('PATCH', `/v1/price-lists/${id}`, body),
  documentTemplates: (includeInactive = false) => request<{ placeholders: string[]; items: DocumentTemplate[] }>('GET', `/v1/document-templates${includeInactive ? '?includeInactive=true' : ''}`),
  createDocumentTemplate: (body: { name: string; kind: TemplateKind; body: string }) => request<DocumentTemplate>('POST', '/v1/document-templates', body),
  updateDocumentTemplate: (id: string, body: Partial<{ name: string; kind: TemplateKind; body: string; active: boolean }>) => request<DocumentTemplate>('PATCH', `/v1/document-templates/${id}`, body),
  renderTemplate: (id: string, target: { roomId?: string; clientId?: string }) => request<{ name: string; text: string; missing: string[] }>('POST', `/v1/document-templates/${id}/render`, target),
  generateRoomDocument: (roomId: string, templateId: string, title?: string) => request<RoomDocument>('POST', `/v1/nexus/client-rooms/${roomId}/documents/from-template`, { templateId, title: title || null }),
  products: (includeInactive = false) => request<Product[]>('GET', `/v1/field/products${includeInactive ? '?includeInactive=true' : ''}`),
  createProduct: (body: { sku: string; name: string; brand?: string | null; category?: string | null; unitPrice: string | number }) => request<Product>('POST', '/v1/field/products', body),
  updateProduct: (id: string, body: Partial<{ sku: string; name: string; brand: string | null; category: string | null; unitPrice: string | number; active: boolean }>) =>
    request<Product>('PATCH', `/v1/field/products/${id}`, body),
  planograms: (storeId?: string) => request<PlanogramSummary[]>('GET', `/v1/field/planograms${storeId ? `?storeId=${storeId}` : ''}`),
  planogram: (id: string) => request<Planogram>('GET', `/v1/field/planograms/${id}`),
  createPlanogram: (body: { name: string; category?: string | null; storeId?: string | null; items?: { productId: string; expectedFacings: number; shelf?: string | null }[] }) =>
    request<Planogram>('POST', '/v1/field/planograms', body),
  updatePlanogram: (id: string, body: Partial<{ name: string; category: string | null; storeId: string | null; active: boolean; items: { productId: string; expectedFacings: number; shelf?: string | null }[] }>) =>
    request<Planogram>('PATCH', `/v1/field/planograms/${id}`, body),
  fieldOrders: (status?: FieldOrderStatus) => request<FieldOrder[]>('GET', `/v1/field/orders${status ? `?status=${status}` : ''}`),
  fieldOrder: (id: string) => request<FieldOrder>('GET', `/v1/field/orders/${id}`),
  createFieldOrder: (body: { storeId: string; visitId?: string | null; notes?: string | null; lines: { productId: string; quantity: number }[] }) => request<FieldOrder>('POST', '/v1/field/orders', body),
  updateFieldOrder: (id: string, body: { notes?: string | null; lines?: { productId: string; quantity: number }[] }) => request<FieldOrder>('PATCH', `/v1/field/orders/${id}`, body),
  setFieldOrderStatus: (id: string, status: FieldOrderStatus) => request<FieldOrder>('PATCH', `/v1/field/orders/${id}/status`, { status }),
  auditRounds: () => request<AuditRound[]>('GET', '/v1/field/audit-rounds'),
  auditRound: (id: string) => request<AuditRound>('GET', `/v1/field/audit-rounds/${id}`),
  calendar: (from: string, to: string, scope: 'mine' | 'team') =>
    request<CalendarItem[]>('GET', `/v1/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&scope=${scope}`),
  calendarEvent: (id: string) => request<CalendarEvent>('GET', `/v1/calendar/events/${id}`),
  calendarAvailability: (body: { userIds: string[]; assetIds: string[]; from: string; to: string }) => request<Availability>('POST', '/v1/calendar/availability', body),
  createCalendarEvent: (body: CalendarEventInput) => request<CalendarEvent>('POST', '/v1/calendar/events', body),
  bookableAssets: (includeInactive = false) => request<BookableAsset[]>('GET', `/v1/calendar/assets${includeInactive ? '?includeInactive=true' : ''}`),
  createAsset: (body: Partial<Omit<BookableAsset, 'id'>>) => request<BookableAsset>('POST', '/v1/calendar/assets', body),
  updateAsset: (id: string, body: Partial<Omit<BookableAsset, 'id'>>) => request<BookableAsset>('PATCH', `/v1/calendar/assets/${id}`, body),
  assetBookings: (from: string, to: string) => request<AssetBooking[]>('GET', `/v1/calendar/bookings?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
  bookAsset: (eventId: string, assetId: string, bufferMinutes: number) => request<CalendarEvent>('POST', `/v1/calendar/events/${eventId}/assets`, { assetId, bufferMinutes }),
  releaseAsset: (eventId: string, assetId: string) => request<CalendarEvent>('DELETE', `/v1/calendar/events/${eventId}/assets/${assetId}`),
  leave: (from: string, to: string) => request<LeaveGridData>('GET', `/v1/calendar/leave?from=${from}&to=${to}`),
  requestLeave: (body: { userId: string | null; leaveType: LeaveType; startDate: string; endDate: string; note: string | null }) => request<LeaveRequest>('POST', '/v1/calendar/leave', body),
  decideLeave: (id: string, decision: 'approved' | 'rejected') => request<LeaveRequest>('POST', `/v1/calendar/leave/${id}/decision`, { decision }),
  cancelLeave: (id: string) => request<LeaveRequest>('POST', `/v1/calendar/leave/${id}/cancel`),
  updateCalendarEvent: (id: string, body: Partial<CalendarEventInput>) => request<CalendarEvent>('PATCH', `/v1/calendar/events/${id}`, body),
  confirmCalendarEvent: (id: string) => request<CalendarEvent>('POST', `/v1/calendar/events/${id}/confirm`),
  cancelCalendarEvent: (id: string) => request<CalendarEvent>('POST', `/v1/calendar/events/${id}/cancel`),
  respondCalendarEvent: (id: string, response: 'accepted' | 'declined' | 'unable', reason?: string) => request<CalendarEvent>('POST', `/v1/calendar/events/${id}/respond`, { response, reason }),
  attachCalendarDocument: (id: string, documentId: string) =>
    request<CalendarEvent>('POST', `/v1/calendar/events/${id}/documents`, { documentId }),
  detachCalendarDocument: (id: string, documentId: string) =>
    request<CalendarEvent>('DELETE', `/v1/calendar/events/${id}/documents/${documentId}`),
  createMeetingNotes: (id: string, language: 'en' | 'nl') =>
    request<CalendarEvent>('POST', `/v1/calendar/events/${id}/meeting-notes`, { language }),
  createCampaignRound: (body: { name: string; checklist: string[]; visitDate: string; merchandiserIds: string[]; storeIds: string[]; requirements: CampaignRequirements }) =>
    request<AuditRound>('POST', '/v1/field/campaign-rounds', body),
  createAuditRound: (body: { name: string; checklist: string[]; dueDate?: string | null; visitDate: string; fieldRepId?: string | null; storeIds: string[] }) =>
    request<AuditRound>('POST', '/v1/field/audit-rounds', body),
  setAuditRoundStatus: (id: string, status: 'open' | 'closed') => request<AuditRound>('PATCH', `/v1/field/audit-rounds/${id}/status`, { status }),
  visitContext: (visitId: string) => request<VisitContext>('GET', `/v1/field/visits/${visitId}/context`),
  roomDocuments: (roomId: string) => request<RoomDocument[]>('GET', `/v1/nexus/client-rooms/${roomId}/documents`),
  documentVersions: (roomId: string, id: string) => request<RoomDocumentVersion[]>('GET', `/v1/nexus/client-rooms/${roomId}/documents/${id}/versions`),
  uploadRoomDocument: (roomId: string, file: File, fields: { title?: string; documentId?: string } = {}) => {
    const form = new FormData();
    form.append('file', file);
    if (fields.title) form.append('title', fields.title);
    if (fields.documentId) form.append('documentId', fields.documentId);
    return send<RoomDocument>('POST', `/v1/nexus/client-rooms/${roomId}/documents`, form);
  },
  editorStatus: () => request<{ connected: boolean; editor: string }>('GET', '/v1/documents/editor-status'),
  printStatus: () => request<PrintStatus>('GET', '/v1/print/status'),
  printJobs: () => request<PrintJob[]>('GET', '/v1/print/jobs'),
  queuePrint: (documentId: string, copies = 1) => request<PrintJob>('POST', '/v1/print/queue', { documentId, copies }),
  releasePrint: (code: string) => request<PrintJob>('POST', '/v1/print/release', { code }),
  scanToVault: (file: File, fields: { clientId: string; clientRoomId?: string; title?: string; notifyClients?: boolean }) => {
    const form = new FormData();
    form.append('clientId', fields.clientId);
    if (fields.clientRoomId) form.append('clientRoomId', fields.clientRoomId);
    if (fields.title) form.append('title', fields.title);
    if (fields.notifyClients) form.append('notifyClients', 'true');
    form.append('file', file);
    return send<OfficeDocument & { notification?: ScanNotification }>('POST', '/v1/documents/scan-ingest', form);
  },
  officeDocuments: (clientId: string) => request<OfficeDocument[]>('GET', `/v1/documents?clientId=${clientId}`),
  officeDrafts: () => request<OfficeDocument[]>('GET', '/v1/documents?drafts=true'),
  idmsTransition: (kind: IdmsKind, id: string, to: IdmsStatus) => request<{ id: string; idmsStatus: IdmsStatus }>('POST', `/v1/idms/${kind}/${id}/transition`, { to }),
  retentionPolicies: () => request<RetentionPolicy[]>('GET', '/v1/idms/retention-policies'),
  updateRetentionPolicy: (documentClass: DocumentClass, body: { wormRetentionYears: number; autoPurgeDays: number | null; erasureMode: ErasureMode }) =>
    request<RetentionPolicy>('PUT', `/v1/idms/retention-policies/${documentClass}`, body),
  runRetention: () => request<RetentionRun>('POST', '/v1/idms/retention/run'),
  createOfficeDocument: (body: NewOfficeDocument) => request<OfficeDocument>('POST', '/v1/documents', body),
  officeVersions: (id: string) => request<OfficeVersion[]>('GET', `/v1/documents/${id}/versions`),
  officeSession: (id: string) => request<EditorSession>('POST', `/v1/documents/${id}/session`),
  downloadOfficeDocument: (id: string, fileName: string, version?: number) => downloadFile(`/v1/documents/${id}/download${version ? `?version=${version}` : ''}`, fileName),
  renameRoomDocument: (roomId: string, id: string, title: string) => request<RoomDocument>('PATCH', `/v1/nexus/client-rooms/${roomId}/documents/${id}`, { title }),
  deleteRoomDocument: (roomId: string, id: string) => request<null>('DELETE', `/v1/nexus/client-rooms/${roomId}/documents/${id}`),
  dealProposalSent: (id: string, documentId: string | null) => request<DealRecord>('POST', `/v1/deals/${id}/proposal-sent`, { documentId }),
  addDealNote: (id: string, body: { kind: 'note' | 'counter_offer' | 'our_offer'; body: string; amount?: string | null; nextFollowUp?: string | null }) => request<DealRecord>('POST', `/v1/deals/${id}/notes`, body),
  createProposal: (id: string, body: { priceListId: string | null; templateId: string | null; clientRoomId: string | null }) => request<DealRecord>('POST', `/v1/deals/${id}/proposals`, body),
  sendProposal: (id: string, proposalId: string, email: boolean) =>
    request<DealRecord & { sendResult: { followUpDate: string; emailedTo: string | null; emailError: string | null; outboxId: string | null; outboxStatus: OutboxStatus | null } }>('POST', `/v1/deals/${id}/proposals/${proposalId}/send`, { email }),
  dealWon: (id: string) => request<DealRecord>('POST', `/v1/deals/${id}/won`),
  dealLost: (id: string, reason: string | null) => request<DealRecord>('POST', `/v1/deals/${id}/lost`, { reason }),
  dealHandover: (id: string, body: { coordinatorId: string; items: string[] }) => request<DealRecord>('POST', `/v1/deals/${id}/handover`, body),
  dealOnboarding: (id: string, itemId: string, done: boolean) => request<DealRecord>('PATCH', `/v1/deals/${id}/onboarding/${itemId}`, { done }),
  parsePriceFile: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return send<{ headers: string[]; rows: string[][] }>('POST', '/v1/price-lists/import/parse', form);
  },
  viewRoomDocument: (roomId: string, id: string) => viewFile(`/v1/nexus/client-rooms/${roomId}/documents/${id}/download?view=1`),
  downloadRoomDocument: (roomId: string, id: string, fileName: string, version?: number) =>
    downloadFile(`/v1/nexus/client-rooms/${roomId}/documents/${id}/download${version ? `?version=${version}` : ''}`, fileName),
  signatures: (agreementId: string) => request<AgreementSignature[]>('GET', `/v1/agreements/${agreementId}/signatures`),
  signAgreement: (agreementId: string, body: { signerName: string; signatureImage: string }) =>
    request<AgreementSignature>('POST', `/v1/agreements/${agreementId}/signatures`, body),
  signatureImageUrl: (agreementId: string, signatureId: string) => `/api/v1/agreements/${agreementId}/signatures/${signatureId}/image`,
  client: (id: string) => request<ClientRecord>('GET', `/v1/clients/${id}`),
  createClient: (body: ClientInput) => request<Client>('POST', '/v1/clients', body),
  updateClient: (id: string, body: Partial<ClientInput> & { status?: ClientStatus; sharedAccountManagerIds?: string[] }) => request<Client>('PATCH', `/v1/clients/${id}`, body),
  assignClients: (body: { clientIds: string[]; accountManagerId: string | null; sharedAccountManagerIds?: string[] }) => request<{ updated: number }>('POST', '/v1/clients/assign', body),
  addContact: (clientId: string, body: ContactInput) => request<Contact>('POST', `/v1/clients/${clientId}/contacts`, body),
  updateContact: (clientId: string, contactId: string, body: Partial<ContactInput>) =>
    request<Contact>('PATCH', `/v1/clients/${clientId}/contacts/${contactId}`, body),
  agreements: () => request<Agreement[]>('GET', '/v1/agreements'),
  agreement: (id: string) => request<Agreement>('GET', `/v1/agreements/${id}`),
  createAgreement: (body: { clientId: string; title: string; documentUrl: string; annualValue?: string; churnRisk?: string; endDate?: string | null }) => request<Agreement>('POST', '/v1/agreements', body),
  setAgreementStatus: (id: string, status: AgreementStatus) => request<Agreement>('PATCH', `/v1/agreements/${id}/status`, { status }),
};

export interface PrintStatus {
  configured: boolean;
  connected: boolean;
  printer: string | null;
  jobTtlMinutes: number;
  error: string | null;
}

export interface PrintJob {
  id: string;
  documentId: string;
  documentTitle: string;
  version: number;
  status: 'queued' | 'released' | 'expired';
  code: string | null;
  copies: number;
  expiresAt: string;
  releasedAt: string | null;
  createdAt: string;
}

export interface OfficeDocument {
  id: string;
  title: string;
  clientId: string;
  clientName: string | null;
  clientRoomId: string | null;
  roomName: string | null;
  contactId: string | null;
  contactName: string | null;
  dealId: string | null;
  dealName: string | null;
  fileFormat: string | null;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  currentVersion: number;
  idmsStatus: IdmsStatus;
  editable: boolean;
  lastModifiedByName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OfficeVersion {
  id: string;
  version: number;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  uploadedByName: string | null;
  createdAt: string;
}

export interface NewOfficeDocument {
  /** Null: a personal document visible only to its creator. */
  clientId: string | null;
  contactId?: string | null;
  clientRoomId?: string | null;
  title: string;
  format: 'docx' | 'xlsx' | 'pptx';
  templateId?: string | null;
  starterCsv?: string | null;
  memo?: { from?: string | null; to: string; subject: string; date: string; body: string; language: 'nl' | 'en' } | null;
}

export interface EditorSession {
  documentId: string;
  editorUrl: string;
  accessToken: string;
  accessTokenTtl: number;
  documentTitle: string;
  clientName: string | null;
  contactName: string | null;
  fileFormat: string;
}
