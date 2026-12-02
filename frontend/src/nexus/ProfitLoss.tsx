import { useState } from 'react';
import { api, type Category, type PnlAggregate } from '../api';
import { formatAmount, formatPercent, varianceTone } from '../format';
import { CATEGORY } from '../labels';
import { EmptyState, ViewFrame } from '../Layout';
import { navigate, type Route, withParams } from '../router';
import { Loading, useLoad } from '../ui';
import { periodLabel } from './FinancialPlans';
import { numberLocale, t, tf } from '../i18n';

function Row({ row, label }: { row: PnlAggregate; label: string }) {
  const tone = varianceTone(row.category, row.variance);
  return (
    <tr>
      <td>{label}</td>
      <td>{CATEGORY[row.category as Category]}</td>
      <td className="num">{formatAmount(row.projected, row.currency)}</td>
      <td className="num">{formatAmount(row.actual, row.currency)}</td>
      <td className={`num ${tone}`}>
        {formatAmount(row.variance, row.currency)} <small>{formatPercent(row.variancePercent)}</small>
      </td>
    </tr>
  );
}

/** Plan and actual side by side per period for one category at a time; plain SVG, no chart library. */
function PnlChart({ rows }: { rows: PnlAggregate[] }) {
  const currency = rows[0].currency;
  const categories = [...new Set(rows.filter((r) => r.currency === currency).map((r) => r.category))];
  const [picked, setPicked] = useState<Category | null>(null);
  const category = picked && categories.includes(picked) ? picked : categories[0];
  const data = rows.filter((r) => r.currency === currency && r.category === category);
  const value = (v: string | null) => Math.abs(Number(v ?? 0));
  const max = Math.max(1, ...data.flatMap((r) => [value(r.projected), value(r.actual)]));
  const [W, H, top, bottom, left] = [900, 220, 12, 30, 72];
  const plotH = H - top - bottom;
  const slot = (W - left) / data.length;
  const bar = Math.min(40, slot / 3);
  const every = Math.ceil(64 / slot);
  const y = (v: number) => top + plotH - (v / max) * plotH;
  const compact = new Intl.NumberFormat(numberLocale(), { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 });
  return (
    <figure className="pnl-chart">
      <figcaption>
        <span className="pnl-tabs" role="tablist">
          {t("Plan versus actual per period")}:
          {categories.map((c) => (
            <button key={c} type="button" role="tab" aria-selected={c === category} className={c === category ? 'active' : undefined} onClick={() => setPicked(c)}>{CATEGORY[c as Category]}</button>
          ))}
        </span>
        <span className="pnl-legend"><i className="plan" /> {t("Plan")} <i className="actual" /> {t("Actual")}</span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t("Plan versus actual per period")}>
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <g key={f}>
            <line className="grid-line" x1={left} x2={W} y1={y(max * f)} y2={y(max * f)} />
            <text className="axis" x={left - 8} y={y(max * f) + 4} textAnchor="end">{compact.format(max * f)}</text>
          </g>
        ))}
        {data.map((r, i) => {
          const x = left + i * slot + slot / 2;
          const label = r.periodCode ? periodLabel(r.periodCode) : '';
          return (
            <g key={`${r.periodCode}-${r.category}`}>
              <rect className="plan" x={x - bar - 2} y={y(value(r.projected))} width={bar} height={top + plotH - y(value(r.projected))} rx={3}>
                <title>{`${label} · ${CATEGORY[r.category as Category]} · ${t("Plan")}: ${formatAmount(r.projected, r.currency)}`}</title>
              </rect>
              {r.actual !== null && (
                <rect className="actual" x={x + 2} y={y(value(r.actual))} width={bar} height={top + plotH - y(value(r.actual))} rx={3}>
                  <title>{`${label} · ${CATEGORY[r.category as Category]} · ${t("Actual")}: ${formatAmount(r.actual, r.currency)}`}</title>
                </rect>
              )}
              {i % every === 0 && <text className="axis" x={x} y={H - bottom + 20} textAnchor="middle">{label}</text>}
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

function periodOptions(): { value: string; label: string }[] {
  const year = new Date().getFullYear();
  return [year - 1, year, year + 1].flatMap((y) => [
    { value: String(y), label: tf("Full year {y}", { y }) },
    ...[1, 2, 3, 4].map((q) => ({ value: `${y}-Q${q}`, label: `Q${q} ${y}` })),
  ]);
}

/** Plan versus actual per period and category, for approved plans. */
export function ProfitLossView({ route }: { route: Route }) {
  const modelId = route.params.get('modelId') ?? '';
  const period = route.params.get('period') ?? '';
  const models = useLoad(() => api.models());
  const pnl = useLoad(() => api.pnl({ modelId, period }), [modelId, period]);
  const approved = (models.data ?? []).filter((m) => m.status === 'approved');
  const options = periodOptions();
  if (period && !options.some((o) => o.value === period)) options.unshift({ value: period, label: periodLabel(period) });
  const filtered = !!(modelId || period);
  return (
    <ViewFrame title={t("Profit & loss")} subtitle={t("Internal margin report for HQ and account managers; not shown to clients")} crumbs={[{ label: t("Symphony"), href: '#/symphony' }, { label: t("Profit & loss") }]}>
      <div className="filters">
        <label>
          {t("Financial plan")}<select value={modelId} onChange={(e) => navigate(withParams(route, { modelId: e.target.value }))}>
            <option value="">{t("All approved plans")}</option>
            {approved.map((m) => (
              <option key={m.id} value={m.id}>{m.modelName} ({m.fiscalYear})</option>
            ))}
          </select>
        </label>
        <label>
          {t("Period")}<select value={period} onChange={(e) => navigate(withParams(route, { period: e.target.value }))}>
            <option value="">{t("All periods")}</option>
            {options.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </label>
        {filtered && <button className="secondary align-end" onClick={() => navigate('/symphony/profit-loss')}>{t("Clear filters")}</button>}
      </div>
      {!pnl.data && <Loading error={pnl.error} />}
      {pnl.data && pnl.data.rows.length === 0 && (
        <EmptyState
          title={filtered ? t("No plan lines for this selection") : t("No approved financial plans yet")}
          action={<a className="button-link" href="#/nexus/financial-plans">{t("Go to financial plans")}</a>}
        >
          {filtered ? t("Try another plan or period.") : t("Approve a financial plan with plan lines to see it here.")}
        </EmptyState>
      )}
      {pnl.data && pnl.data.rows.length > 0 && <PnlChart rows={pnl.data.rows} />}
      {pnl.data && pnl.data.rows.length > 0 && (
        <table className="grid">
          <thead>
            <tr>
              <th>{t("Period")}</th>
              <th>{t("Category")}</th>
              <th className="num">{t("Plan")}</th>
              <th className="num">{t("Actual")}</th>
              <th className="num">{t("Difference")}</th>
            </tr>
          </thead>
          <tbody>
            {pnl.data.rows.map((row) => (
              <Row key={`${row.periodCode}-${row.category}-${row.currency}`} row={row} label={row.periodCode ? periodLabel(row.periodCode) : ''} />
            ))}
          </tbody>
          <tfoot>
            {pnl.data.totals.map((row) => (
              <Row key={`total-${row.category}-${row.currency}`} row={row} label={t("Total")} />
            ))}
          </tfoot>
        </table>
      )}
      <p className="hint">{t("Difference = actual − plan, only for lines that already have an actual amount.")}</p>
    </ViewFrame>
  );
}
