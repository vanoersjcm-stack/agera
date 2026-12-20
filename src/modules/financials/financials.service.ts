import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { EntityManager, Repository } from 'typeorm';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { AuditService } from '../core/audit/audit.service.js';
import { TenantContext } from '../core/tenancy/tenant-context.service.js';
import { TenantRepository } from '../core/tenancy/tenant-repository.js';
import { TenantTransaction } from '../core/tenancy/tenant-transaction.service.js';
import { UserService } from '../user/user.service.js';
import { INVOICE_OPEN_SQL } from '../invoices/invoices.service.js';
import { type FinancialCategory, FinancialLineItem, type LineCategory } from './entities/financial-line-item.entity.js';
import { FinancialModel, type FinancialModelStatus } from './entities/financial-model.entity.js';
import type { PeriodFilter } from './period.js';
import { assertStatusWritable } from '../core/idms/idms.js';

export interface CreateModelInput {
  modelName: string;
  fiscalYear: number;
  status: FinancialModelStatus;
  metadata: Record<string, unknown>;
}

export interface CreateLineItemInput {
  category: FinancialCategory;
  subcategory: string | null;
  lineCategory: LineCategory;
  periodCode: string;
  projectedAmount: string;
  actualAmount: string | null;
  currency: string;
}

export interface UpdateLineItemInput {
  lineCategory?: LineCategory;
  projectedAmount?: string;
  actualAmount?: string | null;
}

export interface PnlQuery {
  modelId: string | null;
  /** Only plans linked to this client (metadata.clientId). */
  clientId?: string | null;
  fiscalYear: number | null;
  period: PeriodFilter | null;
}

export interface PnlAggregate {
  periodCode: string | null;
  category: FinancialCategory;
  currency: string;
  lineCount: number;
  projected: string;
  actual: string | null;
  variance: string | null;
  variancePercent: number | null;
  /** true when the actual comes from invoices, credit notes and purchase invoices instead of typed amounts */
  fromLedger: boolean;
}

export interface LedgerPeriod {
  period: string;
  from: string;
  to: string;
  invoiced: string;
  creditNotes: string;
  netRevenue: string;
  licenceFees: string;
  cogs: string;
  grossMargin: string;
  opex: string;
  result: string;
  vatCharged: string;
  vatOnPurchases: string;
  vatPayable: string;
  invoiceCount: number;
  creditNoteCount: number;
  purchaseCount: number;
}

export interface AgeingBucket {
  bucket: 'not_due' | '1_30' | '31_60' | '61_90' | '90_plus';
  count: number;
  amount: string;
}

export interface LedgerResult {
  year: number;
  /** Every fiscal year that has an issued sales or purchase document, newest first (always includes `year`). */
  years: number[];
  quarters: LedgerPeriod[];
  total: LedgerPeriod;
  ageing: AgeingBucket[];
}

/** Ledger amount (excl. VAT) of one plan line group `s` (client, category, start_date, end_date). */
const LEDGER_ACTUAL_SQL = `CASE s.category
  WHEN 'revenue' THEN (SELECT COALESCE(sum(CASE i.kind WHEN 'credit_note' THEN -1 ELSE 1 END * (i.amount_excl_vat
        - COALESCE((SELECT sum(l.line_total) FROM invoice_lines l WHERE l.tenant_id = i.tenant_id AND l.invoice_id = i.id AND l.revenue_type = 'licence'), 0))), 0)
      FROM invoices i WHERE i.tenant_id = $1 AND i.client_id = s.client_id AND i.status IN ('issued', 'paid', 'credited')
       AND i.issue_date >= s.start_date AND i.issue_date < s.end_date)
  WHEN 'license_fee' THEN (SELECT COALESCE(sum(CASE i.kind WHEN 'credit_note' THEN -l.line_total ELSE l.line_total END), 0)
      FROM invoices i JOIN invoice_lines l ON l.tenant_id = i.tenant_id AND l.invoice_id = i.id AND l.revenue_type = 'licence'
     WHERE i.tenant_id = $1 AND i.client_id = s.client_id AND i.status IN ('issued', 'paid', 'credited')
       AND i.issue_date >= s.start_date AND i.issue_date < s.end_date)
  ELSE (SELECT COALESCE(sum(p.amount_excl_vat), 0) FROM purchase_invoices p
     WHERE p.tenant_id = $1 AND p.client_id = s.client_id AND p.category = s.category
       AND p.invoice_date >= s.start_date AND p.invoice_date < s.end_date)
END`;

const PERIOD_START_SQL = `CASE WHEN g.period_code ~ '^[0-9]{4}-Q[1-4]$' THEN make_date(left(g.period_code, 4)::int, right(g.period_code, 1)::int * 3 - 2, 1)
  WHEN g.period_code ~ '^[0-9]{4}-[0-9]{2}$' THEN make_date(left(g.period_code, 4)::int, right(g.period_code, 2)::int, 1)
  WHEN g.period_code ~ '^[0-9]{4}$' THEN make_date(g.period_code::int, 1, 1) END`;
const PERIOD_LENGTH_SQL = `CASE WHEN g.period_code ~ '^[0-9]{4}-Q' THEN interval '3 months' WHEN g.period_code ~ '^[0-9]{4}-[0-9]{2}$' THEN interval '1 month' ELSE interval '1 year' END`;

export interface PlanDeviation {
  lineId: string;
  modelId: string;
  modelName: string;
  clientId: string | null;
  clientName: string | null;
  category: FinancialCategory;
  periodCode: string;
  currency: string;
  planned: string;
  actual: string;
  variance: string;
  deviationPercent: number;
  observedAt: Date;
}

export interface PlanYear {
  modelId: string;
  status: FinancialModelStatus;
  year: number;
  revenue: string;
  costs: string;
  actualRevenue: string;
  actualCosts: string;
}

export interface PnlResult {
  rows: PnlAggregate[];
  totals: PnlAggregate[];
}

@Injectable()
export class FinancialsService {
  private readonly models: TenantRepository<FinancialModel>;
  private readonly lineItems: TenantRepository<FinancialLineItem>;

  constructor(
    @InjectRepository(FinancialModel) models: Repository<FinancialModel>,
    @InjectRepository(FinancialLineItem) lineItems: Repository<FinancialLineItem>,
    private readonly context: TenantContext,
    private readonly tx: TenantTransaction,
    private readonly userService: UserService,
    private readonly audit: AuditService,
  ) {
    this.models = new TenantRepository(models, context);
    this.lineItems = new TenantRepository(lineItems, context);
  }

  /** Run-rate waterfall from approved plans, active agreements, paid invoices and the open deal pipeline. */
  waterfall(fiscalYear: number): Promise<{
    fiscalYear: number;
    currency: string;
    baseline: string;
    expansion: string;
    churn: string;
    prognosis: string;
    actuals: string;
    openPipeline: string;
    weightedPipeline: string;
    pipelineByStage: { stage: string; deals: number; value: string; winChance: number; weighted: string }[];
  }> {
    return this.tx.run(async (manager) => {
      const [row] = await manager.query(
        `WITH f AS (
           SELECT
             (SELECT COALESCE(sum(li.projected_amount), 0) FROM financial_models m
                JOIN financial_line_items li ON li.tenant_id = m.tenant_id AND li.model_id = m.id
               WHERE m.tenant_id = $1 AND m.status = 'approved' AND m.fiscal_year = $2 AND li.category IN ('revenue', 'license_fee')) AS baseline,
             (SELECT COALESCE(sum(a.annual_value), 0) FROM agreements a WHERE a.tenant_id = $1 AND a.status = 'active') AS expansion,
             (SELECT COALESCE(sum(a.churn_risk), 0) FROM agreements a
               WHERE a.tenant_id = $1 AND a.status = 'active' AND a.end_date BETWEEN current_date AND current_date + 90) AS churn,
             (SELECT COALESCE(sum(CASE i.kind WHEN 'credit_note' THEN -i.amount_excl_vat ELSE i.amount_excl_vat END), 0) FROM invoices i
               WHERE i.tenant_id = $1 AND i.status IN ('issued', 'paid', 'credited') AND extract(year FROM i.issue_date) = $2) AS actuals,
             (SELECT COALESCE(sum(d.value), 0) FROM deals d WHERE d.tenant_id = $1 AND d.stage IN ('lead_ingest', 'proposal', 'proposal_sent', 'contract_negotiation')) AS open_pipeline
         )
         SELECT baseline::numeric(14,2)::text AS baseline, expansion::numeric(14,2)::text AS expansion, churn::numeric(14,2)::text AS churn,
                (baseline + expansion - churn)::numeric(14,2)::text AS prognosis, actuals::numeric(14,2)::text AS actuals,
                open_pipeline::numeric(14,2)::text AS "openPipeline"
           FROM f`,
        [this.context.tenantId, fiscalYear],
      );
      // Weighted pipeline: open deals × win chance of their stage. Never part of planned sales or actuals.
      const stages: { stage: string; deals: number; value: string; winChance: number; weighted: string }[] = await manager.query(
        `SELECT s.stage, count(d.id)::int AS deals, COALESCE(sum(d.value), 0)::numeric(14,2)::text AS value, s.chance::int AS "winChance",
                COALESCE(sum(d.value * s.chance / 100), 0)::numeric(14,2)::text AS weighted
           FROM (SELECT k AS stage, ord, COALESCE((ts.win_chances->>k)::numeric, dflt) AS chance
                   FROM (VALUES ('lead_ingest', 1, 10), ('proposal', 2, 25), ('proposal_sent', 3, 40), ('contract_negotiation', 4, 60)) v(k, ord, dflt)
                   LEFT JOIN tenant_settings ts ON ts.tenant_id = $1) s
           LEFT JOIN deals d ON d.tenant_id = $1 AND d.stage = s.stage
          GROUP BY s.stage, s.ord, s.chance ORDER BY s.ord`,
        [this.context.tenantId],
      );
      const weightedPipeline = stages.reduce((sum, s) => sum + Number(s.weighted), 0).toFixed(2);
      return { fiscalYear, currency: 'EUR', ...row, weightedPipeline, pipelineByStage: stages };
    });
  }

  async createModel(input: CreateModelInput, identity: AuthenticatedUser): Promise<FinancialModel> {
    const actor = await this.userService.resolveActor(identity);
    const model = await this.tx.run(async (manager) => {
      const models = this.models.withManager(manager);
      const saved = await models.save(models.create(input));
      return this.requireModel(manager, saved.id);
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'financial_model.created', {
      modelId: model.id,
      fiscalYear: model.fiscalYear,
      status: model.status,
    });
    return model;
  }

  listModels(fiscalYear: number | null): Promise<FinancialModel[]> {
    return this.tx.run((manager) =>
      this.models.withManager(manager).find({
        where: fiscalYear === null ? {} : { fiscalYear },
        order: { fiscalYear: 'DESC', createdAt: 'DESC' },
      }),
    );
  }

  getModel(id: string): Promise<FinancialModel> {
    return this.tx.run((manager) => this.requireModel(manager, id));
  }

  async updateModelStatus(id: string, status: FinancialModelStatus, identity: AuthenticatedUser): Promise<FinancialModel> {
    const actor = await this.userService.resolveActor(identity);
    const { model, previous } = await this.tx.run(async (manager) => {
      const current = await this.requireModel(manager, id);
      assertStatusWritable(current.idmsStatus, true);
      const previousStatus = current.status;
      current.status = status;
      await this.models.withManager(manager).save(current);
      return { model: await this.requireModel(manager, id), previous: previousStatus };
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'financial_model.status_changed', {
      modelId: id,
      previousStatus: previous,
      newStatus: status,
    });
    return model;
  }

  listLineItems(modelId: string): Promise<FinancialLineItem[]> {
    return this.tx.run(async (manager) => {
      await this.requireModel(manager, modelId);
      return this.lineItems.withManager(manager).find({
        where: { modelId },
        order: { periodCode: 'ASC', category: 'ASC', createdAt: 'ASC' },
      });
    });
  }

  async addLineItem(modelId: string, input: CreateLineItemInput, identity: AuthenticatedUser): Promise<FinancialLineItem> {
    const actor = await this.userService.resolveActor(identity);
    const item = await this.tx.run(async (manager) => {
      assertStatusWritable((await this.requireModel(manager, modelId)).idmsStatus);
      const items = this.lineItems.withManager(manager);
      const saved = await items.save(items.create({ ...input, modelId }));
      return this.requireLineItem(manager, saved.id);
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'financial_line_item.created', {
      modelId,
      lineItemId: item.id,
      category: item.category,
      periodCode: item.periodCode,
    });
    return item;
  }

  async updateLineItem(id: string, input: UpdateLineItemInput, identity: AuthenticatedUser): Promise<FinancialLineItem> {
    const actor = await this.userService.resolveActor(identity);
    const item = await this.tx.run(async (manager) => {
      const current = await this.requireLineItem(manager, id);
      assertStatusWritable((await this.requireModel(manager, current.modelId)).idmsStatus);
      if (input.projectedAmount !== undefined) {
        current.projectedAmount = input.projectedAmount;
      }
      if (input.actualAmount !== undefined) {
        current.actualAmount = input.actualAmount;
      }
      if (input.lineCategory !== undefined) {
        current.lineCategory = input.lineCategory;
      }
      await this.lineItems.withManager(manager).save(current);
      return this.requireLineItem(manager, id);
    });
    this.audit.logAction(this.context.tenantId, actor.id, 'financial_line_item.updated', {
      lineItemId: id,
      projectedAmount: item.projectedAmount,
      actualAmount: item.actualAmount,
      lineCategory: item.lineCategory,
    });
    return item;
  }

  /**
   * Projected vs. actual per period and category (rows) and per category over the whole selection (totals).
   * Without a modelId only approved models are included. `variance` and `variancePercent` cover only lines
   * that already have actuals, so periods without actuals do not show the full projection as a shortfall.
   */
  pnl(query: PnlQuery): Promise<PnlResult> {
    return this.tx.run(async (manager) => {
      if (query.modelId !== null) {
        await this.requireModel(manager, query.modelId);
      }
      const params: unknown[] = [this.context.tenantId];
      const where = ['li.tenant_id = $1', 'm.tenant_id = $1'];
      if (query.modelId !== null) {
        params.push(query.modelId);
        where.push(`li.model_id = $${params.length}`);
      } else {
        where.push(`m.status = 'approved'`);
      }
      if (query.fiscalYear !== null) {
        params.push(query.fiscalYear);
        where.push(`m.fiscal_year = $${params.length}`);
      }
      if (query.clientId) {
        params.push(query.clientId);
        where.push(`m.metadata->>'clientId' = $${params.length}`);
      }
      if (query.period?.kind === 'year') {
        params.push(`${query.period.year}-%`);
        where.push(`li.period_code LIKE $${params.length}`);
      } else if (query.period?.kind === 'codes') {
        params.push(query.period.codes);
        where.push(`li.period_code = ANY($${params.length}::text[])`);
      }

      // Plans linked to a client take their actuals from the books (invoices − credit notes for revenue and licence
      // fees, purchase invoices for cost of goods and operating costs) for periods that have started. Plans without a
      // client, and future periods, keep the amounts typed on the plan lines.
      const rows: PnlAggregate[] = await manager.query(
        `WITH g AS (
           SELECT li.period_code, li.category, li.currency, li.model_id,
                  CASE WHEN m.metadata->>'clientId' ~ '^[0-9a-f-]{36}$' THEN (m.metadata->>'clientId')::uuid END AS client_id,
                  COUNT(*)::int AS n, SUM(li.projected_amount) AS projected, SUM(li.actual_amount) AS typed
             FROM financial_line_items li
             JOIN financial_models m ON m.tenant_id = li.tenant_id AND m.id = li.model_id
            WHERE ${where.join(' AND ')}
            GROUP BY li.period_code, li.category, li.currency, li.model_id, m.metadata->>'clientId'
         ), s AS (
           SELECT g.*, ${PERIOD_START_SQL} AS start_date, (${PERIOD_START_SQL} + ${PERIOD_LENGTH_SQL})::date AS end_date FROM g
         ), v AS (
           SELECT s.*, (s.client_id IS NOT NULL AND s.start_date <= current_date) AS from_ledger,
                  CASE WHEN s.client_id IS NOT NULL AND s.start_date <= current_date THEN ${LEDGER_ACTUAL_SQL} ELSE s.typed END AS actual
             FROM s
         )
         SELECT period_code AS "periodCode", category, currency, SUM(n)::int AS "lineCount",
                SUM(projected)::numeric(15,2)::text AS projected,
                SUM(actual)::numeric(15,2)::text AS actual,
                SUM(actual - projected)::numeric(15,2)::text AS variance,
                ROUND(SUM(actual - projected) * 100 / NULLIF(SUM(projected) FILTER (WHERE actual IS NOT NULL), 0), 2)::float8 AS "variancePercent",
                bool_or(from_ledger) AS "fromLedger"
           FROM v
          GROUP BY GROUPING SETS ((period_code, category, currency), (category, currency))
          ORDER BY period_code NULLS LAST,
                   array_position(ARRAY['revenue', 'license_fee', 'cogs', 'opex']::varchar[], category),
                   currency`,
        params,
      );
      return {
        rows: rows.filter((row) => row.periodCode !== null),
        totals: rows.filter((row) => row.periodCode === null),
      };
    });
  }

  /** Organisation-wide figures per quarter straight from the documents, plus ageing of open receivables today. */
  ledger(year: number): Promise<LedgerResult> {
    return this.tx.run(async (manager) => {
      const t = this.context.tenantId;
      const raw: Record<string, string | number>[] = await manager.query(
        `WITH q AS (
           SELECT 'Q' || g AS period, make_date($2, g * 3 - 2, 1) AS start_date, (make_date($2, g * 3 - 2, 1) + interval '3 months')::date AS end_date
             FROM generate_series(1, 4) g
           UNION ALL SELECT 'year', make_date($2, 1, 1), make_date($2 + 1, 1, 1)
         ), docs AS (
           SELECT i.issue_date AS d, i.kind, i.amount_excl_vat AS amt, i.vat_amount AS vat,
                  COALESCE((SELECT sum(l.line_total) FROM invoice_lines l WHERE l.tenant_id = i.tenant_id AND l.invoice_id = i.id AND l.revenue_type = 'licence'), 0) AS lic
             FROM invoices i
            WHERE i.tenant_id = $1 AND i.status IN ('issued', 'paid', 'credited') AND i.issue_date >= make_date($2, 1, 1) AND i.issue_date < make_date($2 + 1, 1, 1)
         ), pur AS (
           SELECT invoice_date AS d, category, amount_excl_vat AS amt, vat_amount AS vat FROM purchase_invoices
            WHERE tenant_id = $1 AND invoice_date >= make_date($2, 1, 1) AND invoice_date < make_date($2 + 1, 1, 1)
         )
         SELECT q.period, to_char(q.start_date, 'YYYY-MM-DD') AS "from", to_char(q.end_date - 1, 'YYYY-MM-DD') AS "to",
                s.invoiced, s.credits, s.lic, s.vat_out, s.n_inv, s.n_cn, p.cogs, p.opex, p.vat_in, p.n_pur
           FROM q
           CROSS JOIN LATERAL (SELECT COALESCE(sum(amt) FILTER (WHERE kind = 'invoice'), 0) AS invoiced,
                                      COALESCE(sum(amt) FILTER (WHERE kind = 'credit_note'), 0) AS credits,
                                      COALESCE(sum(CASE kind WHEN 'credit_note' THEN -lic ELSE lic END), 0) AS lic,
                                      COALESCE(sum(CASE kind WHEN 'credit_note' THEN -vat ELSE vat END), 0) AS vat_out,
                                      (count(*) FILTER (WHERE kind = 'invoice'))::int AS n_inv, (count(*) FILTER (WHERE kind = 'credit_note'))::int AS n_cn
                                 FROM docs WHERE d >= q.start_date AND d < q.end_date) s
           CROSS JOIN LATERAL (SELECT COALESCE(sum(amt) FILTER (WHERE category = 'cogs'), 0) AS cogs, COALESCE(sum(amt) FILTER (WHERE category = 'opex'), 0) AS opex,
                                      COALESCE(sum(vat), 0) AS vat_in, count(*)::int AS n_pur
                                 FROM pur WHERE d >= q.start_date AND d < q.end_date) p`,
        [t, year],
      );
      const cents = (v: string | number) => Math.round(Number(v) * 100);
      const eur = (c: number) => (c / 100).toFixed(2);
      const periods: LedgerPeriod[] = raw.map((r) => {
        const net = cents(r.invoiced) - cents(r.credits);
        const margin = net - cents(r.cogs);
        return {
          period: r.period === 'year' ? String(year) : `${year}-${r.period}`, from: String(r.from), to: String(r.to),
          invoiced: eur(cents(r.invoiced)), creditNotes: eur(cents(r.credits)), netRevenue: eur(net), licenceFees: eur(cents(r.lic)),
          cogs: eur(cents(r.cogs)), grossMargin: eur(margin), opex: eur(cents(r.opex)), result: eur(margin - cents(r.opex)),
          vatCharged: eur(cents(r.vat_out)), vatOnPurchases: eur(cents(r.vat_in)), vatPayable: eur(cents(r.vat_out) - cents(r.vat_in)),
          invoiceCount: Number(r.n_inv), creditNoteCount: Number(r.n_cn), purchaseCount: Number(r.n_pur),
        };
      });
      const ageingRows: { bucket: AgeingBucket['bucket']; count: number; amount: string }[] = await manager.query(
        `SELECT CASE WHEN i.due_date IS NULL OR i.due_date >= current_date THEN 'not_due'
                     WHEN current_date - i.due_date <= 30 THEN '1_30' WHEN current_date - i.due_date <= 60 THEN '31_60'
                     WHEN current_date - i.due_date <= 90 THEN '61_90' ELSE '90_plus' END AS bucket,
                count(*)::int AS count, sum(b.open)::numeric(14,2)::text AS amount
           FROM invoices i CROSS JOIN LATERAL (SELECT ${INVOICE_OPEN_SQL} AS open) b
          WHERE i.tenant_id = $1 AND i.kind = 'invoice' AND i.status = 'issued' AND b.open > 0
          GROUP BY 1`,
        [t],
      );
      const ageing = (['not_due', '1_30', '31_60', '61_90', '90_plus'] as const).map(
        (bucket) => ageingRows.find((r) => r.bucket === bucket) ?? { bucket, count: 0, amount: '0.00' },
      );
      const yearRows: { y: number }[] = await manager.query(
        `SELECT DISTINCT y::int AS y FROM (
           SELECT extract(year FROM issue_date) AS y FROM invoices WHERE tenant_id = $1 AND status IN ('issued', 'paid', 'credited') AND issue_date IS NOT NULL
           UNION SELECT extract(year FROM invoice_date) FROM purchase_invoices WHERE tenant_id = $1) x`,
        [t],
      );
      const years = [...new Set([year, ...yearRows.map((r) => Number(r.y))])].sort((a, b) => b - a);
      return { year, years, quarters: periods.slice(0, 4), total: periods[4], ageing };
    });
  }

  /** Approved plan lines whose actuals fall short of (revenue) or exceed (costs) the plan, worst first. */
  deviations(): Promise<PlanDeviation[]> {
    return this.tx.run((manager) =>
      manager.query(
        `SELECT li.id AS "lineId", m.id AS "modelId", m.model_name AS "modelName", m.metadata->>'clientId' AS "clientId",
                COALESCE(c.name, m.metadata->>'companyName') AS "clientName", li.category, li.period_code AS "periodCode", li.currency,
                li.projected_amount::text AS planned, li.actual_amount::text AS actual, li.variance::text AS variance,
                round(abs(li.variance) * 100 / li.projected_amount, 1)::float AS "deviationPercent", li.updated_at AS "observedAt"
           FROM financial_line_items li
           JOIN financial_models m ON m.tenant_id = li.tenant_id AND m.id = li.model_id
           LEFT JOIN clients c ON c.tenant_id = m.tenant_id AND c.id::text = m.metadata->>'clientId'
          WHERE li.tenant_id = $1 AND m.status = 'approved' AND li.actual_amount IS NOT NULL AND li.projected_amount > 0
            AND ((li.category IN ('revenue', 'license_fee') AND li.variance < 0) OR (li.category IN ('cogs', 'opex') AND li.variance > 0))
          ORDER BY "deviationPercent" DESC, li.period_code
          LIMIT 2000`,
        [this.context.tenantId],
      ),
    );
  }

  /** Planned and actual revenue and costs per plan per calendar year of the plan lines (draft and approved plans). */
  planYears(from: number, to: number): Promise<PlanYear[]> {
    return this.tx.run(async (manager) => {
      const rows: PlanYear[] = await manager.query(
        `SELECT m.id AS "modelId", m.status, substr(li.period_code, 1, 4)::int AS year,
                COALESCE(sum(li.projected_amount) FILTER (WHERE li.category IN ('revenue', 'license_fee')), 0)::numeric(15,2)::text AS revenue,
                COALESCE(sum(li.projected_amount) FILTER (WHERE li.category IN ('cogs', 'opex')), 0)::numeric(15,2)::text AS costs,
                COALESCE(sum(li.actual_amount) FILTER (WHERE li.category IN ('revenue', 'license_fee')), 0)::numeric(15,2)::text AS "actualRevenue",
                COALESCE(sum(li.actual_amount) FILTER (WHERE li.category IN ('cogs', 'opex')), 0)::numeric(15,2)::text AS "actualCosts"
           FROM financial_line_items li
           JOIN financial_models m ON m.tenant_id = li.tenant_id AND m.id = li.model_id
          WHERE li.tenant_id = $1 AND m.status <> 'archived' AND substr(li.period_code, 1, 4)::int BETWEEN $2 AND $3
          GROUP BY m.id, m.status, year
          ORDER BY year, m.id`,
        [this.context.tenantId, from, to],
      );
      return rows.map((r) => ({ ...r, year: Number(r.year) }));
    });
  }

  private async requireModel(manager: EntityManager, id: string): Promise<FinancialModel> {
    const model = await this.models.withManager(manager).findOneBy({ id });
    if (!model) {
      throw new NotFoundException('Financial model not found');
    }
    return model;
  }

  private async requireLineItem(manager: EntityManager, id: string): Promise<FinancialLineItem> {
    const item = await this.lineItems.withManager(manager).findOneBy({ id });
    if (!item) {
      throw new NotFoundException('Financial line item not found');
    }
    return item;
  }
}
