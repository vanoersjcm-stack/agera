import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable } from '@nestjs/common';

export type TenantSource = 'claim' | 'domain' | 'apiKey' | 'switch';

/** Row-level security scope within the tenant; mirrored into `app.access_scope` / `app.current_client`. */
export type TenantAccess = { scope: 'internal' } | { scope: 'external'; clientId: string } | { scope: 'apiKey' };

export interface ActiveTenant {
  id: string;
  name: string;
  domain: string;
  source: TenantSource;
  access: TenantAccess;
  /** Set when a platform admin views another organisation; all writes are rejected. */
  readOnly?: boolean;
  /** Edition from the token's `tenant_license_tier` claim (home organisation only, when fresh). */
  licenseTier?: 'vanguard' | 'symphony';
  /** Keycloak subject of the signed-in user, mirrored into `app.current_subject` (private records). */
  subject?: string;
  /** Database id of the acting user when known without a token (e.g. Agera Office), mirrored into `app.current_user`. */
  userId?: string;
  /** Own portfolio only (account managers, sales team leads, field reps), mirrored into `app.portfolio`. */
  portfolio?: 'own' | 'team' | 'rep';
}

@Injectable()
export class TenantContext {
  private readonly storage = new AsyncLocalStorage<ActiveTenant>();

  run<T>(tenant: ActiveTenant, fn: () => T): T {
    return this.storage.run(tenant, fn);
  }

  get tenant(): ActiveTenant {
    const tenant = this.storage.getStore();
    if (!tenant) {
      throw new Error('No active tenant in the current execution context');
    }
    return tenant;
  }

  get tenantId(): string {
    return this.tenant.id;
  }
}
