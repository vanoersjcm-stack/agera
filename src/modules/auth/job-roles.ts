import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthenticatedRequest } from './authenticated-user.js';

/** Job roles (Keycloak realm roles). Accounts without one keep the access of their legacy role. */
/** A sales team lead also holds ACCOUNT_MANAGER, so jobRoleOf returns ACCOUNT_MANAGER and the same suite access applies. */
export const JOB_ROLES = ['PLATFORM_ADMIN', 'HQ_ADMIN', 'ACCOUNT_MANAGER', 'SALES_TEAM_LEAD', 'FIELD_REPRESENTATIVE', 'CLIENT_VIEWER'] as const;
export type JobRole = (typeof JOB_ROLES)[number];

export function jobRoleOf(roles: readonly string[]): JobRole | null {
  return JOB_ROLES.find((r) => roles.includes(r)) ?? null;
}

/** Which records a person sees within the organisation (row-level security `app.portfolio`); undefined = everything. */
export type Portfolio = 'own' | 'team' | 'rep';

export function portfolioOf(roles: readonly string[]): Portfolio | undefined {
  const role = jobRoleOf(roles);
  if (role === 'ACCOUNT_MANAGER' || role === 'SALES_TEAM_LEAD') return roles.includes('SALES_TEAM_LEAD') ? 'team' : 'own';
  if (role === 'FIELD_REPRESENTATIVE') return 'rep';
  return undefined;
}

const ALLOWED_KEY = 'allowedJobRoles';
/** Replaces the suite matrix for an endpoint: only these job roles (and platform admins) may call it. */
export const AllowJobRoles = (...roles: JobRole[]) => SetMetadata(ALLOWED_KEY, roles);

const COORDINATOR_KEY = 'coordinatorOnly';
/** Coordinator action in RetailPower operations (sign-off, allocation, decisions); refused to field representatives. */
export const CoordinatorOnly = () => SetMetadata(COORDINATOR_KEY, true);

type Area = 'symphony' | 'nexus' | 'retailpower' | 'workflow';
const AREA: Record<string, Area> = {
  InvoicesController: 'symphony', PurchaseInvoicesController: 'symphony', AutomationController: 'symphony', CreditHoldsController: 'symphony', ReportsController: 'symphony', AuditController: 'symphony', RetentionController: 'symphony',
  WorkflowController: 'workflow',
  ClientsController: 'nexus', SurveysController: 'nexus', DealsController: 'nexus', MilestonesController: 'nexus', PriceListsController: 'nexus',
  DocumentTemplatesController: 'nexus', RoomTemplateDocumentsController: 'nexus', NexusController: 'nexus', RoomDocumentsController: 'nexus',
  SignaturesController: 'nexus', AgreementsController: 'nexus', SalesRoomsController: 'nexus', FinancialsController: 'nexus',
  OfficeDocumentsController: 'nexus', AnomaliesController: 'nexus',
  FieldController: 'retailpower', ProductsController: 'retailpower', OperationsController: 'retailpower', WorkOrdersController: 'retailpower', VisitsController: 'retailpower',
  VisitRecordsController: 'retailpower', StoresController: 'retailpower',
};
/** Financial plans, price lists and the product catalogue: HQ admins change them; sales roles only read them (in every suite). */
const FINANCE_PLANNING = new Set(['FinancialsController', 'PriceListsController', 'ProductsController']);
/** Controllers whose POST endpoints only read (queries, exports). */
const READ_ONLY_POSTS = new Set(['ReportsController']);

export function mayAccess(role: JobRole, controller: string, write: boolean, coordinatorOnly: boolean): boolean {
  const area = AREA[controller];
  if (role === 'PLATFORM_ADMIN' || role === 'CLIENT_VIEWER') return true; // client viewers are limited by ExternalAccessGuard
  if (coordinatorOnly && role !== 'HQ_ADMIN') return false;
  if (!area) return true;
  switch (role) {
    case 'HQ_ADMIN':
      return area === 'symphony' || area === 'workflow' || !write || controller === 'OperationsController' || FINANCE_PLANNING.has(controller);
    case 'ACCOUNT_MANAGER':
    case 'SALES_TEAM_LEAD':
      if (FINANCE_PLANNING.has(controller)) return !write;
      if (area === 'nexus' || area === 'workflow') return true;
      if (['AuditController', 'CreditHoldsController', 'AutomationController', 'RetentionController'].includes(controller)) return false;
      return !write;
    case 'FIELD_REPRESENTATIVE':
      if (controller === 'ProductsController') return !write;
      return area === 'retailpower' || (controller === 'ClientsController' && !write);
  }
}

/** Enforces the job-role matrix (sec-2): which suites a role may read or change. */
@Injectable()
export class JobRoleGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest & { method: string }>();
    const role = request.user ? jobRoleOf(request.user.roles) : null;
    if (!role) return true;
    const controller = context.getClass().name;
    const allowed = this.reflector.getAllAndOverride<JobRole[] | undefined>(ALLOWED_KEY, [context.getHandler(), context.getClass()]);
    if (allowed) {
      if (role === 'PLATFORM_ADMIN' || allowed.includes(role)) return true;
      throw new ForbiddenException('Not available to your role');
    }
    const write = !['GET', 'HEAD', 'OPTIONS'].includes(request.method) && !READ_ONLY_POSTS.has(controller);
    const coordinatorOnly = this.reflector.getAllAndOverride<boolean | undefined>(COORDINATOR_KEY, [context.getHandler(), context.getClass()]) ?? false;
    if (!mayAccess(role, controller, write, coordinatorOnly)) throw new ForbiddenException('Not available to your role');
    return true;
  }
}
