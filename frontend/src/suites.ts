import { pageOff } from './workspace';
import type { LicenseTier } from './api';
import type { UserContext } from './context';
import { t, live } from './i18n';
import { suiteBase } from './router';

export type SuiteId = 'symphony' | 'nexus' | 'retailpower';

export interface Suite {
  id: SuiteId;
  name: string;
  tagline: string;
  home: string;
}

export const SUITES: Suite[] = live(() => ([
  { id: 'symphony', name: 'Symphony', tagline: t("HQ & Governance"), home: '/symphony' },
  { id: 'nexus', name: 'Nexus', tagline: t("Commercial & Client Portal"), home: '/nexus' },
  { id: 'retailpower', name: 'RetailPower', tagline: t("Field & Shelf Execution"), home: '/retailpower' },
]));

/** Breadcrumb root for a page shared by Symphony and Nexus. */
export function suiteCrumb(): { label: string; href: string } {
  const base = suiteBase();
  if (base === '/retailpower') return { label: t("RetailPower"), href: '#/retailpower' };
  return base === '/symphony' ? { label: brandLabel(t("Symphony")), href: '#/symphony' } : { label: t("Nexus"), href: '#/nexus' };
}

export interface NavItem {
  path: string;
  label: string;
  description: string;
}

/** Suites the user's job role may open; accounts with only a legacy role see all three. */
export function suitesFor(user: UserContext): Suite[] {
  if (user.jobRole === 'FIELD_REPRESENTATIVE') return SUITES.filter((s) => s.id === 'retailpower');
  return SUITES;
}

/** Suites the job role may only read; the backend refuses changes there. */
export function readOnlySuite(suite: SuiteId, user: UserContext): boolean {
  if (user.jobRole === 'HQ_ADMIN') return suite !== 'symphony';
  if (user.jobRole === 'ACCOUNT_MANAGER') return suite !== 'nexus';
  return false;
}

/** Financial plans and price lists are changed by HQ admins (and accounts without a job role); account managers only view them. */
export function canEditFinancePlans(user: UserContext): boolean {
  return user.isPlatformAdmin || !user.jobRole || user.jobRole === 'HQ_ADMIN' || user.jobRole === 'PLATFORM_ADMIN';
}

/** Pages where HQ admins may make changes although the suite is otherwise view-only for them. */
export const FINANCE_PLAN_ROUTES = ['/nexus/financial-plans', '/nexus/price-lists', '/nexus/products', '/symphony/products', '/retailpower/products'];

const MANAGER_HIDDEN = new Set(['/symphony/credit-control', '/symphony/automations', '/symphony/activity', '/symphony/retention']);

/** Pages a job role may not open, even by typing the address. */
/** Finance screens a field rep can't use (the backend refuses their data), also when the address is typed. */
const FIELD_HIDDEN = new Set([
  '/symphony/prognosis', '/symphony/invoices', '/symphony/purchase-invoices', '/symphony/profit-loss', '/symphony/credit-control',
  '/symphony/approvals', '/symphony/reports', '/nexus/financial-plans', '/nexus/prospects', '/retailpower/price-lists', ...MANAGER_HIDDEN,
]);

export function hiddenForRole(user: UserContext, path: string): boolean {
  if (user.jobRole === 'FIELD_REPRESENTATIVE') return FIELD_HIDDEN.has(path);
  return user.jobRole === 'ACCOUNT_MANAGER' && MANAGER_HIDDEN.has(path);
}

export function navFor(suite: SuiteId, user: UserContext): NavItem[] {
  const items = navItems(suite, user).filter((i) => !pageOff(i.path));
  return user.jobRole === 'ACCOUNT_MANAGER' ? items.filter((i) => !MANAGER_HIDDEN.has(i.path)) : items;
}

function navItems(suite: SuiteId, user: UserContext): NavItem[] {
  switch (suite) {
    case 'symphony':
      return [
        { path: '/symphony', label: t("Overview"), description: t("Key figures across all suites") },
        { path: '/symphony/prognosis', label: t("Prognosis"), description: t("Run-rate waterfall with what-if sliders") },
        { path: '/symphony/invoices', label: t("Invoices"), description: t("Sales invoices, credit notes and payments") },
        { path: '/symphony/purchase-invoices', label: t("Purchase invoices"), description: t("Supplier invoices: cost of goods and operating costs") },
        { path: '/symphony/financial-plans', label: t("Financial plans & approvals"), description: t("Financial plans per client: plan lines, actuals, difference and approval") },
        { path: '/symphony/pipeline', label: t("Deal pipeline"), description: t("Deals per stage; move them forward with one click") },
        { path: '/symphony/products', label: t("Products & Prices"), description: t("Product catalogue with brand, category and the 3-point explanation; prices in Price lists") },
        { path: '/symphony/price-lists', label: t("Price lists"), description: t("Client and volume prices on top of the catalogue") },
        { path: '/symphony/alerts', label: t("Alerts"), description: t("Plan deviations, inactive rooms, non-compliant stores") },
        { path: '/symphony/issues', label: t("Issues"), description: t("Issues with an owner, severity and resolution") },
        ...(user.jobRole === null || ['PLATFORM_ADMIN', 'HQ_ADMIN', 'ACCOUNT_MANAGER'].includes(user.jobRole)
          ? [{ path: '/symphony/profit-loss', label: t("Profit & loss"), description: t("Internal margin report: plan versus actual per period") }]
          : []),
        { path: '/symphony/credit-control', label: t("Credit control"), description: t("Emergency credit locks per client or organisation-wide") },
        { path: '/symphony/approvals', label: t("Approvals"), description: t("Approval chains waiting for you and all requests") },
        { path: '/symphony/mail', label: t("Mail"), description: t("Your mailbox, the outbox with check status, and e-mails waiting for your approval") },
        { path: '/symphony/agenda', label: t("Agenda"), description: t("Agenda items, store visits, rounds and milestones in one agenda") },
        { path: '/symphony/health', label: t("Account health"), description: t("Health score and engagement per client") },
        { path: '/symphony/feedback', label: t("Client feedback"), description: t("Client NPS and survey results across all accounts") },
        { path: '/symphony/automations', label: t("Automations"), description: t("When something happens, notify someone or open an exception") },
        { path: '/symphony/reports', label: t("Reports"), description: t("KPI dashboard, CSV exports and the report builder") },
        { path: '/symphony/clients', label: t("Client dossiers"), description: t("Open360: master data, contacts, contracts and stores per client") },
        { path: '/symphony/third-parties', label: t("Third parties"), description: t("Vendors, advisers, banks, landlords and other relations, with A–Z filter") },
        { path: '/symphony/activity', label: t("Activity log"), description: t("Who did what, and when") },
        ...(canEditFinancePlans(user) ? [{ path: '/symphony/workspace', label: t("Workspace setup"), description: t("Sector preset, modules, billable hours & travel rule") }, { path: '/symphony/email-accounts', label: t("E-mail accounts"), description: t("Mail servers, each person's mailbox, shared mailboxes and checks on outgoing mail") }] : []),
        { path: '/symphony/retention', label: t("Retention & erasure"), description: t("Document lifecycle, retention periods and GDPR erasure") },
        ...(user.role === 'admin' || user.isPlatformAdmin
          ? [{ path: '/symphony/people', label: t("People & access"), description: t("Invite colleagues and clients, roles, deactivate accounts") }]
          : []),
        ...(user.isPlatformAdmin || user.role === 'admin' || user.jobRole === 'ACCOUNT_MANAGER'
          ? [{ path: '/symphony/integrations', label: t("Integrations"), description: t("Integration keys for external portals and the party that uses each") }]
          : []),
        ...(user.isPlatformAdmin
          ? [
              { path: '/symphony/organisations', label: t("Organisations"), description: t("Your organisation and new organisations") },
              { path: '/symphony/connections', label: t("External systems"), description: t("ERP, e-mail, OCR, voice and e-signature: not connected yet") },
            ]
          : []),
      ];
    case 'nexus':
      return [
        { path: '/nexus', label: t("Overview"), description: t("Contract value, client rooms and alerts") },
        { path: '/nexus/prospects', label: t("Prospects"), description: t("Leads without a contract: deals, proposals and pre-sale client rooms") },
        { path: '/nexus/clients', label: t("Clients"), description: t("Contracted client companies, contacts and their deals") },
        { path: '/nexus/third-parties', label: t("Third parties"), description: t("Vendors, advisers, banks, landlords and other relations, with A–Z filter") },
        { path: '/nexus/pipeline', label: t("Deal pipeline"), description: t("Deals per stage; move them forward with one click") },
        { path: '/nexus/mail', label: t("Mail"), description: t("Your mailbox: send and receive e-mail, kept with the client and deal") },
        { path: '/nexus/agenda', label: t("Agenda"), description: t("Agenda items, store visits, rounds and milestones in one agenda") },
        { path: '/nexus/deals', label: t("Deals"), description: t("Deal list with filters, owners and due dates") },
        { path: '/nexus/agreements', label: t("Agreements"), description: t("Client agreements and approvals") },
        { path: '/nexus/client-rooms', label: t("Client rooms"), description: t("Online rooms per client deal, with engagement") },
        { path: '/nexus/financial-plans', label: t("Financial plans & approvals"), description: t("Financial plans per client: plan lines, actuals, difference and approval") },
        { path: '/nexus/products', label: t("Products & Prices"), description: t("Product catalogue with brand, category and the 3-point explanation; prices in Price lists") },
        { path: '/nexus/price-lists', label: t("Price lists"), description: t("Client and volume prices on top of the catalogue") },
        { path: '/nexus/templates', label: t("Document templates"), description: t("Proposals and letters filled with client data") },
        { path: '/nexus/mail-merge', label: t("Mail merge"), description: t("Personalised e-mail to a group of clients from a template") },
        { path: '/nexus/print', label: t("Print & Scan"), description: t("Pull printing with a release code, and scans into the client's document vault") },
        { path: '/nexus/surveys', label: t("Surveys & feedback"), description: t("Design surveys, send them to clients and see the answers") },
      ];
    case 'retailpower':
      return [
        { path: '/retailpower', label: t("Overview"), description: t("Visits, open work orders and store compliance") },
        { path: '/retailpower/back-office', label: t("Back office"), description: t("Chain performance, KPIs across chains and the photo audit gallery") },
        { path: '/retailpower/mail', label: t("Mail"), description: t("Your mailbox: e-mail with stores, clients and the office") },
        { path: '/retailpower/crew', label: t("Crew directory"), description: t("Merchandisers by availability, contract, language and brand certification") },
        { path: '/retailpower/hours', label: t("Validated hours"), description: t("Clock in/out, coordinator sign-off and HR export") },
        { path: '/retailpower/fleet', label: t("Fleet & apparel"), description: t("Vehicles with a four-photo check and crew apparel") },
        ...(user.jobRole === null || ['PLATFORM_ADMIN', 'HQ_ADMIN', 'ACCOUNT_MANAGER'].includes(user.jobRole)
          ? [{ path: '/retailpower/procurement', label: t("Procurement & POs"), description: t("Purchase orders for car rental, apparel and POS material, matched to supplier invoices") }]
          : []),
        { path: '/retailpower/rackjobbing', label: t("Rackjobbing & RMA"), description: t("Rackjobbing checklists, merchandise returns (RMA) and stock rotation claims") },
        { path: '/retailpower/work-orders', label: t("Work orders"), description: t("Client-commissioned execution jobs: assignment and status") },
        { path: '/retailpower/store-visits', label: t("Store visits"), description: t("Plan visits, write reports, add photos") },
        { path: '/retailpower/stores', label: t("Stores"), description: t("Store list and compliance") },
        { path: '/retailpower/calendar', label: t("Field agenda"), description: t("Visits per rep per day, with capacity warnings") },
        { path: '/retailpower/agenda', label: t("Agenda"), description: t("Your agenda items, visits and rounds by day, week or month") },
        { path: '/retailpower/audit-rounds', label: t("Audit rounds"), description: t("Plan visits to many stores with one checklist") },
        { path: '/retailpower/orders', label: t("Field orders"), description: t("Rep logistics and dispatch: store orders and campaign rounds") },
        { path: '/retailpower/products', label: t("Products & Prices"), description: t("Product catalogue and prices") },
        { path: '/retailpower/price-lists', label: t("Price lists"), description: t("Client and volume prices on top of the catalogue") },
        { path: '/retailpower/planograms', label: t("Planograms"), description: t("Expected shelf layouts and facings") },
        { path: '/retailpower/scan', label: t("Scan to vault"), description: t("Photograph or upload a signed form; it is stored with the client as a Draft document") },
      ];
  }
}

export const PORTAL_NAV: NavItem[] = live(() => ([
  { path: '/portal', label: t("Overview"), description: t("What Agera shares with you") },
  { path: '/portal/rooms', label: t("My client rooms"), description: t("Rooms Agera opened for your organisation") },
  { path: '/portal/agreements', label: t("My agreements"), description: t("Agreements and their status") },
  { path: '/portal/surveys', label: t("Surveys"), description: t("Questions from Agera about our service") },
]));

const SUITE_KEY = 'agera.suite';

export function rememberSuite(id: SuiteId): void {
  localStorage.setItem(SUITE_KEY, id);
}

export function lastSuite(): Suite {
  const id = localStorage.getItem(SUITE_KEY);
  return SUITES.find((s) => s.id === id) ?? SUITES[0];
}

/**
 * Vanguard is the mid-market edition (25–50 seats) of Symphony, not a separate suite: for a Vanguard
 * organisation the HQ suite is branded "Vanguard" and Symphony branding is suppressed.
 */
export function suiteName(suite: Suite, tier: LicenseTier): string {
  return suite.id === 'symphony' && tier === 'vanguard' ? 'Vanguard' : suite.name;
}

export function editionName(tier: LicenseTier): string {
  return tier === 'vanguard' ? 'Agera Vanguard (mid-market edition)' : 'Agera Symphony (Enterprise edition)';
}

const PREVIEW_KEY = 'agera.previewTier';
let activeTier: LicenseTier = 'symphony';

/** Platform admins can preview the interface of the other edition ("View as Vanguard / Enterprise"). */
export function previewTier(): LicenseTier | null {
  const v = sessionStorage.getItem(PREVIEW_KEY);
  return v === 'vanguard' || v === 'symphony' ? v : null;
}

export function setPreviewTier(tier: LicenseTier | null): void {
  if (tier) sessionStorage.setItem(PREVIEW_KEY, tier);
  else sessionStorage.removeItem(PREVIEW_KEY);
  window.location.reload();
}

export function setActiveTier(tier: LicenseTier): void {
  activeTier = tier;
}

/** Brand-aware label for breadcrumbs that name the HQ suite. */
export function brandLabel(label: string): string {
  return label === 'Symphony' && activeTier === 'vanguard' ? 'Vanguard' : label;
}

/** Old bookmarks from the first web app version. */
export const LEGACY_ROUTES: Record<string, { internal: string; external: string }> = {
  '/dashboard': { internal: '/nexus', external: '/portal' },
  '/vanguard': { internal: '/nexus/pipeline', external: '/portal' },
  '/vanguard/deals': { internal: '/nexus/deals', external: '/portal' },
  '/financials': { internal: '/symphony/profit-loss', external: '/portal' },
  '/nexus/profit-loss': { internal: '/symphony/profit-loss', external: '/portal' },
  '/dsr': { internal: '/nexus/client-rooms', external: '/portal/rooms' },
  '/rooms': { internal: '/nexus/client-rooms', external: '/portal/rooms' },
  '/anomalies': { internal: '/symphony/alerts', external: '/portal' },
  '/nexus/alerts': { internal: '/symphony/alerts', external: '/portal' },
  '/nexus/exceptions': { internal: '/symphony/issues', external: '/portal' },
};

/** Edition the screens are currently showing (the organisation's, or the platform-admin preview). */
export function currentTier(): LicenseTier {
  return activeTier;
}

export type TopicId = 'overview' | 'finance' | 'clients' | 'workflow' | 'governance' | 'sales' | 'documents' | 'issues' | 'field' | 'stores' | 'people' | 'fleet' | 'rackjobbing' | 'products';

export interface NavTopic {
  id: TopicId;
  label: string;
  items: NavItem[];
}

/** Reached from the top bar only, not from the side menu. */
const TOP_BAR_ONLY = new Set(['/symphony/third-parties', '/nexus/third-parties']);

const TOPICS: Record<SuiteId, [TopicId, string, string[]][]> = {
  symphony: [
    ['overview', 'Overview', ['/symphony', '/symphony/reports']],
    ['finance', 'Finance', ['/symphony/credit-control', '/symphony/financial-plans', '/symphony/invoices', '/symphony/prognosis', '/symphony/profit-loss', '/symphony/purchase-invoices']],
    ['issues', 'Issues & Alerts', ['/symphony/alerts', '/symphony/issues']],
    ['sales', 'Sales', ['/symphony/pipeline']],
    ['products', 'Products & Prices', ['/symphony/products', '/symphony/price-lists']],
    ['clients', 'Clients', ['/symphony/clients', '/symphony/health', '/symphony/feedback']],
    ['workflow', 'Workflow', ['/symphony/mail', '/symphony/approvals', '/symphony/automations', '/symphony/agenda']],
    ['governance', 'Governance & admin', ['/symphony/activity', '/symphony/retention', '/symphony/people', '/symphony/workspace', '/symphony/organisations', '/symphony/integrations', '/symphony/connections']],
  ],
  nexus: [
    ['overview', 'Overview', ['/nexus']],
    ['clients', 'Clients', ['/nexus/prospects', '/nexus/clients', '/nexus/client-rooms', '/nexus/surveys']],
    ['sales', 'Sales', ['/nexus/pipeline', '/nexus/deals', '/nexus/agreements', '/nexus/financial-plans', '/nexus/agenda']],
    ['products', 'Products & Prices', ['/nexus/products', '/nexus/price-lists']],
    ['documents', 'Documents & mail', ['/nexus/mail', '/nexus/templates', '/nexus/mail-merge', '/nexus/print']],
  ],
  retailpower: [
    ['overview', 'Overview', ['/retailpower', '/retailpower/mail', '/retailpower/back-office']],
    ['field', 'Field work', ['/retailpower/work-orders', '/retailpower/store-visits', '/retailpower/calendar', '/retailpower/agenda', '/retailpower/audit-rounds', '/retailpower/orders', '/retailpower/scan']],
    ['stores', 'Stores', ['/retailpower/stores', '/retailpower/planograms']],
    ['products', 'Products & Prices', ['/retailpower/products', '/retailpower/price-lists']],
    ['people', 'People', ['/retailpower/crew', '/retailpower/hours']],
    ['fleet', 'Fleet & apparel', ['/retailpower/fleet', '/retailpower/procurement']],
    ['rackjobbing', 'Rackjobbing & RMA', ['/retailpower/rackjobbing']],
  ],
};

/** The suite menu grouped into topics; a topic the role has no items in is left out, unlisted items land in a last topic. */
export function topicsFor(suite: SuiteId, user: UserContext): NavTopic[] {
  const items = navFor(suite, user);
  const byPath = new Map(items.map((i) => [i.path, i]));
  const topics = TOPICS[suite].map(([id, label, paths]) => ({
    id,
    label: t(label),
    items: paths.map((p) => byPath.get(p)).filter((i): i is NavItem => !!i),
  }));
  // Finance submenus are alphabetical in the interface language.
  topics.find((tp) => tp.id === 'finance')?.items.sort((a, b) => a.label.localeCompare(b.label));
  if (suite === 'symphony') {
    const add = (topic: TopicId, item: NavItem) => topics.find((tp) => tp.id === topic)?.items.push(item);
    if (byPath.has('/symphony/approvals')) {
      add('governance', { path: '/symphony/approvals?show=pending', label: t("Status on approvals"), description: t("Approvals waiting for a decision") });
    }
  }
  const listed = new Set(TOPICS[suite].flatMap(([, , paths]) => paths));
  const rest = items.filter((i) => !listed.has(i.path) && !TOP_BAR_ONLY.has(i.path));
  if (rest.length) topics[topics.length - 1].items.push(...rest);
  return topics.filter((tp) => tp.items.length > 0);
}
