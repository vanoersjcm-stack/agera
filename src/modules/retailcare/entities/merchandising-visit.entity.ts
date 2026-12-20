import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/** Model A: a stop in a multi-visit round (time window); model B: a dedicated visit (1-2 a day, planned duration). */
export const VISIT_MODELS = ['round', 'dedicated'] as const;
export type VisitModel = (typeof VISIT_MODELS)[number];
import type { VisitStatus } from './visit-status.js';

@Entity({ name: 'merchandising_visits' })
export class MerchandisingVisit {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @Column({ name: 'store_id', type: 'uuid' })
  storeId!: string;

  @Column({ name: 'field_rep_id', type: 'uuid' })
  fieldRepId!: string;

  @Column({ name: 'work_order_id', type: 'uuid', nullable: true })
  workOrderId!: string | null;

  @Column({ name: 'visit_date', type: 'timestamptz', precision: 3 })
  visitDate!: Date;

  @Column({ type: 'text', nullable: true })
  notes!: string | null;

  @Column({ name: 'visit_model', type: 'varchar', length: 10, default: 'round' })
  visitModel!: VisitModel;

  @Column({ name: 'window_start', type: 'time', nullable: true })
  windowStart!: string | null;

  @Column({ name: 'window_end', type: 'time', nullable: true })
  windowEnd!: string | null;

  @Column({ name: 'planned_minutes', type: 'smallint', nullable: true })
  plannedMinutes!: number | null;

  @Column({ type: 'varchar', length: 50, default: 'PLANNED' })
  status!: VisitStatus;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz', precision: 3 })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz', precision: 3 })
  updatedAt!: Date;
}
