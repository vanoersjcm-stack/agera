import { useState } from 'react';
import { api, type Category, type LedgerPeriod, type PnlAggregate } from '../api';
import { formatAmount, formatPercent, varianceTone } from '../format';
import { CATEGORY } from '../labels';
import { EmptyState, ViewFrame } from '../Layout';
import { navigate, type Route, withParams } from '../router';
import { Loading, useLoad, TableWrap } from '../ui';
import { useClientFilter } from '../clientFilter';
import { periodLabel } from './FinancialPlans';
import { numberLocale, t, tf } from '../i18n';

function Row({ row, label }: { row: PnlAggregate; label: string }) {
  const tone = varianceTone(row.category, row.variance);
  return (
    <tr>
      <td>{label}</td>
      <td>{CATEGORY[row.category as Category]}</td>
      <td className="num">{formatAmount(row.projected, row.currency)}</td>
      <td className="num">{formatAmount(row.actual, row.currency)}{row.actual !== null && <small className="muted" title={row.fromLedger ? t("Calculated from invoices, credit notes and purchase invoices") : t("Typed on the plan lines")}> {row.fromLedger ? t("books") : t("typed")}</small>}</td>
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

/** Result per period from the plan rows: revenue + licence fees − cost of goods − operating costs. */
function ResultRow({ rows, label }: { rows: PnlAggregate[]; label: string }) {
  const sign = (c: string) => (c === 'cogs' || c === 'opex' ? -1 : 1);
  const projected = rows.reduce((s, r) => s + sign(r.category) * Number(r.projected), 0);
  const withActual = rows.filter((r) => r.actual !== null);
  const actual = withActual.length ? withActual.reduce((s, r) => s + sign(r.category) * Number(r.actual), 0) : null;
  const currency = rows[0]?.currency ?? 'EUR';
  return (
    <tr className="result-row">
      <td><strong>{label}</strong></td>
      <td><strong>{t("Result")}</strong></td>
      <td className="num"><strong>{formatAmount(projected.toFixed(2), currency)}</strong></td>
      <td className="num"><strong>{actual === null ? '—' : formatAmount(actual.toFixed(2), currency)}</strong></td>
      <td className={`num ${actual === null ? '' : actual >= projected ? 'good' : 'bad'}`}>{actual === null ? '' : formatAmount((actual - projected).toFixed(2), currency)}</td>
    </tr>
  );
}

/** Organisation-wide figures straight from the documents, per quarter, with links to the documents behind each total. */
function LedgerSection({ year, onYear }: { year: number; onYear: (y: number) => void }) {
  const { data, error } = useLoad(() => api.ledger(year), [year]);
  const cols: LedgerPeriod[] = data ? [...data.quarters, data.total] : [];
  const inv = (p: LedgerPeriod, extra = '') => `#/symphony/invoices?from=${p.from}&to=${p.to}${extra}`;
  const pur = (p: LedgerPeriod, category: string) => `#/symphony/purchase-invoices?year=${year}&category=${category}&from=${p.from}&to=${p.to}`;
  const cell = (v: string, href?: string, cls = '') => <td className={`num ${cls}`}>{href ? <a href={href}>{formatAmount(v, 'EUR')}</a> : formatAmount(v, 'EUR')}</td>;
  const tone = (v: string) => (Number(v) < 0 ? 'bad' : 'good');
  return (
    <section className="card-panel">
      <h2>{t("From the books")} <select aria-label={t("Year")} value={year} onChange={(e) => onYear(Number(e.target.value))}>
        {[0, 1, 2].map((d) => new Date().getFullYear() - d).map((y) => <option key={y} value={y}>{y}</option>)}
      </select></h2>
      <p className="hint">{t("Every amount is the sum of the documents behind it: click it to see them. Excl. VAT unless stated.")}</p>
      {!data && <Loading error={error} />}
      {data && (
        <TableWrap><table className="grid">
          <thead><tr><th />{cols.map((p) => <th key={p.period} className="num">{p.period === String(year) ? t("Year") : periodLabel(p.period)}</th>)}</tr></thead>
          <tbody>
            <tr><td>{t("Invoiced")}</td>{cols.map((p) => cell(p.invoiced, inv(p)))}</tr>
            <tr><td>− {t("Credit notes")}</td>{cols.map((p) => cell(p.creditNotes, inv(p, '&status=credit_note')))}</tr>
            <tr><td><strong>{t("Net revenue")}</strong></td>{cols.map((p) => cell(p.netRevenue))}</tr>
            <tr><td className="muted">{t("of which licence fees")}</td>{cols.map((p) => cell(p.licenceFees, undefined, 'muted'))}</tr>
            <tr><td>− {t("Cost of goods")}</td>{cols.map((p) => cell(p.cogs, pur(p, 'cogs')))}</tr>
            <tr><td><strong>{t("Gross margin")}</strong></td>{cols.map((p) => cell(p.grossMargin))}</tr>
            <tr><td>− {t("Operating costs")}</td>{cols.map((p) => cell(p.opex, pur(p, 'opex')))}</tr>
            <tr className="result-row"><td><strong>{t("Result")}</strong></td>{cols.map((p) => cell(p.result, undefined, tone(p.result)))}</tr>
          </tbody>
        </table></TableWrap>
      )}
      {data && (
        <>
          <h3>{t("VAT overview")}</h3>
          <TableWrap><table className="grid">
            <thead><tr><th />{cols.map((p) => <th key={p.period} className="num">{p.period === String(year) ? t("Year") : periodLabel(p.period)}</th>)}</tr></thead>
            <tbody>
              <tr><td>{t("VAT charged on sales (after credit notes)")}</td>{cols.map((p) => cell(p.vatCharged, inv(p)))}</tr>
              <tr><td>− {t("VAT paid on purchases")}</td>{cols.map((p) => cell(p.vatOnPurchases, `#/symphony/purchase-invoices?year=${year}&from=${p.from}&to=${p.to}`))}</tr>
              <tr className="result-row"><td><strong>{t("VAT to pay")}</strong></td>{cols.map((p) => cell(p.vatPayable))}</tr>
              <tr><td className="muted">{t("Documents")}</td>{cols.map((p) => <td key={p.period} className="num muted">{tf("{i} inv. · {c} CN · {p} purch.", { i: p.invoiceCount, c: p.creditNoteCount, p: p.purchaseCount })}</td>)}</tr>
            </tbody>
          </table></TableWrap>
        </>
      )}
    </section>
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
  const ledgerYear = Number(route.params.get('year') ?? new Date().getFullYear());
  const models = useLoad(() => api.models());
  const clientFilter = useClientFilter();
  const pnl = useLoad(() => api.pnl({ modelId, period, clientId: modelId ? undefined : clientFilter?.id }), [modelId, period, clientFilter?.id]);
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
        <TableWrap><table className="grid">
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
            {[...new Set(pnl.data.rows.map((r) => r.periodCode))].map((code) => {
              const rows = pnl.data!.rows.filter((r) => r.periodCode === code);
              return [
                ...rows.map((row) => <Row key={`${row.periodCode}-${row.category}-${row.currency}`} row={row} label={row.periodCode ? periodLabel(row.periodCode) : ''} />),
                <ResultRow key={`${code}-result`} rows={rows} label={code ? periodLabel(code) : ''} />,
              ];
            })}
          </tbody>
          <tfoot>
            {pnl.data.totals.map((row) => (
              <Row key={`total-${row.category}-${row.currency}`} row={row} label={t("Total")} />
            ))}
            <ResultRow rows={pnl.data.totals} label={t("Total")} />
          </tfoot>
        </table></TableWrap>
      )}
      <p className="hint">{t("Difference = actual − plan, only for lines that already have an actual amount. Plans linked to a client take their actuals from the books (invoices − credit notes, purchase invoices); other plans use the amounts typed on their lines.")}</p>
      <LedgerSection year={ledgerYear} onYear={(y) => navigate(withParams(route, { year: String(y) }))} />
    </ViewFrame>
  );
}
