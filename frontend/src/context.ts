import { keycloak, userRoles } from './auth';
import type { UserRole } from './api';
import { JOB_ROLE_LABEL, ROLE } from './labels';

export type Scope = 'internal' | 'external';

export interface UserContext {
  scope: Scope;
  role: UserRole | 'client';
  /** Plain-language role shown in the user menu, e.g. "Administrator" or "Client contact". */
  roleLabel: string;
  isPlatformAdmin: boolean;
  clientId: string | null;
  /** Job role from the token; null for accounts that still have only a legacy role (full access). */
  jobRole: JobRole | null;
  /** Account manager who also sees the clients of their team (jobRole stays ACCOUNT_MANAGER). */
  teamLead: boolean;
}

export type JobRole = 'PLATFORM_ADMIN' | 'HQ_ADMIN' | 'ACCOUNT_MANAGER' | 'SALES_TEAM_LEAD' | 'FIELD_REPRESENTATIVE' | 'CLIENT_VIEWER';
/** A sales team lead also holds ACCOUNT_MANAGER, which comes first, so every account-manager rule applies to them too. */
const JOB_ROLES: JobRole[] = ['PLATFORM_ADMIN', 'HQ_ADMIN', 'ACCOUNT_MANAGER', 'SALES_TEAM_LEAD', 'FIELD_REPRESENTATIVE', 'CLIENT_VIEWER'];

/** Derived from the token only: External_Client users get the client portal, everyone else is internal. */
export function userContext(): UserContext {
  const roles = userRoles();
  const clientId = (keycloak.tokenParsed?.client_id as string | undefined) ?? null;
  const jobRole = JOB_ROLES.find((r) => roles.includes(r)) ?? null;
  const teamLead = roles.includes('SALES_TEAM_LEAD') && (jobRole === 'ACCOUNT_MANAGER' || jobRole === 'SALES_TEAM_LEAD');
  if (roles.includes('External_Client')) {
    return { scope: 'external', role: 'client', roleLabel: 'Client contact', isPlatformAdmin: false, clientId, jobRole, teamLead: false };
  }
  const role: UserRole = roles.includes('platform-admin') ? 'platform-admin' : roles.includes('admin') ? 'admin' : 'user';
  return { scope: 'internal', role, roleLabel: teamLead ? JOB_ROLE_LABEL.SALES_TEAM_LEAD : jobRole ? JOB_ROLE_LABEL[jobRole] : ROLE[role], isPlatformAdmin: role === 'platform-admin', clientId: null, jobRole, teamLead };
}

export function displayName(): string {
  const t = keycloak.tokenParsed as { name?: string; given_name?: string; family_name?: string; email?: string } | undefined;
  return t?.name || [t?.given_name, t?.family_name].filter(Boolean).join(' ') || t?.email || 'Signed-in user';
}
