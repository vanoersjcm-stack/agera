import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuditLog } from '../entities/index.js';
import { TenantContext } from '../tenancy/tenant-context.service.js';
import { TenantRepository } from '../tenancy/tenant-repository.js';
import { TenantTransaction } from '../tenancy/tenant-transaction.service.js';
import { resolveAuditSubjects, type AuditSubject } from './audit-subjects.js';
import { AUDIT_LOG_EVENT, type AuditLogEvent } from './audit.events.js';

export interface AuditChainCheck {
  intact: boolean;
  checked: number;
  /** Position (seq) of the first row whose hash does not match; null when intact. */
  firstBrokenSeq: number | null;
  headHash: string | null;
}

export interface AuditEntryProof {
  entry: AuditLog;
  seq: number;
  rowHash: string;
  prevHash: string | null;
  /** The entry still matches its SHA-256 fingerprint. */
  sealed: boolean;
  /** Its link to the previous entry matches that entry's fingerprint. */
  linked: boolean;
  subjects: AuditSubject[];
}

export interface AuditLogPage {
  items: AuditLog[];
  page: number;
  limit: number;
  total: number;
}

@Injectable()
export class AuditService {
  private readonly auditLogs: TenantRepository<AuditLog>;

  constructor(
    private readonly events: EventEmitter2,
    @InjectRepository(AuditLog) repository: Repository<AuditLog>,
    context: TenantContext,
    private readonly transaction: TenantTransaction,
  ) {
    this.auditLogs = new TenantRepository(repository, context);
  }

  /** Fire-and-forget: the write happens in AuditLogListener and never delays the caller. */
  logAction(tenantId: string, userId: string | null, action: string, details?: Record<string, unknown>): void {
    const event: AuditLogEvent = { tenantId, userId, action, details: details ?? null };
    this.events.emit(AUDIT_LOG_EVENT, event);
  }

  async findForActiveTenant(page: number, limit: number, onlySubject: string | null = null): Promise<AuditLogPage> {
    let where = {};
    if (onlySubject) {
      const [me] = await this.transaction.run((m) => m.query('SELECT id FROM users WHERE keycloak_id = $1 AND tenant_id = app_current_tenant()', [onlySubject]));
      if (!me) return { items: [], page, limit, total: 0 };
      where = { userId: me.id };
    }
    const [items, total] = await this.auditLogs.findAndCount({
      where,
      order: { createdAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
    return { items, page, limit, total };
  }

  /** One entry with its fingerprint check and the records it is about, or null when it isn't in this organisation. */
  async findOneWithProof(id: string): Promise<AuditEntryProof | null> {
    return this.transaction.run(async (m) => {
      const [row] = await m.query(
        `SELECT a.seq, a.row_hash, a.prev_hash, app_audit_row_hash(a.prev_hash, a) = a.row_hash AS sealed,
                COALESCE((SELECT p.row_hash FROM audit_logs p WHERE p.tenant_id = a.tenant_id AND p.seq < a.seq ORDER BY p.seq DESC LIMIT 1), '') = COALESCE(a.prev_hash, '') AS linked
           FROM audit_logs a WHERE a.tenant_id = app_current_tenant() AND a.id = $1`, [id]);
      if (!row) return null;
      const entry = await this.auditLogs.findOne({ where: { id } });
      if (!entry) return null;
      return {
        entry, seq: Number(row.seq), rowHash: row.row_hash, prevHash: row.prev_hash ?? null, sealed: row.sealed === true, linked: row.linked === true,
        subjects: await resolveAuditSubjects(m, entry.details),
      };
    });
  }

  /** Recomputes the active tenant's SHA-256 chain in the database. */
  async verifyChain(): Promise<AuditChainCheck> {
    const [row] = await this.transaction.run((m) => m.query('SELECT checked, first_broken_seq, head_hash FROM app_verify_audit_chain()'));
    const firstBrokenSeq = row.first_broken_seq === null ? null : Number(row.first_broken_seq);
    return { intact: firstBrokenSeq === null, checked: Number(row.checked), firstBrokenSeq, headHash: row.head_hash ?? null };
  }
}
