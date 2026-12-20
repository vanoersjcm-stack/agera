import { ApprovalPanel } from '../symphony/Workflow';
import { type FormEvent, useState } from 'react';
import { api, type Category, type LineCategory, type LineItem, type PlanStatus, type PlanYear } from '../api';
import { formatAmount, varianceTone } from '../format';
import { CATEGORY, formatDate, LINE_CATEGORY, PLAN_STATUS } from '../labels';
import { IdmsBadge, IdmsControl } from '../Idms';
import { EmptyState, ViewFrame } from '../Layout';
import { navigate, type Route, suiteBase, withParams } from '../router';
import { useShell } from '../shell';
import { userContext } from '../context';
import { canEditFinancePlans, suiteCrumb } from '../suites';
import { type ClientRef, useClients } from '../directory';
import { DetailList, ErrorText, Field, FilterChips, includesText, Loading, SearchInput, StatusBadge, useAction, useLoad, TableWrap } from '../ui';
import { t as tr, tf, locale } from '../i18n';

const TITLE = () => tr("Financial plans & approvals");
const listCrumb = () => ({ label: TITLE(), href: `#${suiteBase()}/financial-plans` });
const PLAN_YEARS = [2025, 2026, 2027, 2028];

function planClient(metadata: Record<string, unknown>, clients: ClientRef[]): string {
  if (typeof metadata.companyName === 'string') return metadata.companyName;
  return clients.find((c) => c.clientId === metadata.clientId)?.name ?? '—';
}

export function FinancialPlansView({ route }: { route: Route }) {
  const { openNew } = useShell();
  const status = route.params.get('status') ?? 'all';
  const year = route.params.get('year') ?? 'all';
  const q = route.params.get('q') ?? '';
  const { data, error } = useLoad(() => api.models());
  const years = useLoad(() => api.planYears(PLAN_YEARS[0], PLAN_YEARS[PLAN_YEARS.length - 1]));
  const approvals = useLoad(() => api.approvals({ status: 'pending' }));
  const items = data ?? [];
  const count = (s: PlanStatus) => items.filter((m) => m.status === s).length;
  const clients = useClients();
  const filtered = items.filter((m) => (status === 'all' || m.status === status) && (year === 'all' || String(m.fiscalYear) === year) && includesText([m.modelName, planClient(m.metadata, clients)], q));
  const pending = (approvals.data ?? []).filter((a) => a.entityType === 'financial_plan' && a.status === 'pending');
  const sum = (rows: PlanYear[], k: 'revenue' | 'costs' | 'actualRevenue') => rows.reduce((s, r) => s + Number(r[k]), 0);
  const perModel = (id: string, k: 'revenue' | 'costs') => sum((years.data ?? []).filter((r) => r.modelId === id && (year === 'all' || String(r.year) === year)), k);
  const base = suiteBase();
  return (
    <ViewFrame title={TITLE()} crumbs={[suiteCrumb(), { label: TITLE() }]} actions={canEditFinancePlans(userContext()) && <button className="primary" onClick={() => openNew('financial_plan')}>{tr("+ New financial plan")}</button>}>
      <section className="card-panel plan-approvals">
        <h2 className="section-title">{tf("Waiting for approval ({n})", { n: String(pending.length) })}</h2>
        {!approvals.data && <Loading error={approvals.error} />}
        {approvals.data && pending.length === 0 && <p className="muted">{tr("No financial plan is waiting for approval.")}</p>}
        {pending.length > 0 && (
          <ul className="plain-list">
            {pending.map((a) => (
              <li key={a.id}>
                <a href={`#${base}/financial-plans/${a.entityId}`}>{a.entityLabel}</a>
                <span className="muted small"> · {a.clientName ?? '—'} · {tr("requested by")} {a.requestedByName ?? '—'} · {formatDate(a.createdAt)}</span>{' '}
                <a className="button-link small" href={`#/symphony/approvals/${a.id}`}>{tr("Open approval")}</a>
              </li>
            ))}
          </ul>
        )}
      </section>
      <div className="tiles plan-years">
        {PLAN_YEARS.map((y) => {
          const rows = (years.data ?? []).filter((r) => r.year === y && r.status === 'approved');
          return (
            <a key={y} className={`tile ${year === String(y) ? 'active' : ''}`} href={`#${withParams(route, { year: year === String(y) ? null : String(y) })}`}>
              <strong>{years.data ? formatAmount(String(sum(rows, 'revenue')), 'EUR') : '—'}</strong>
              <span>{tf("{year}: planned revenue (approved)", { year: String(y) })}</span>
              <small className="muted">{years.data ? `${tr("Costs")} ${formatAmount(String(sum(rows, 'costs')), 'EUR')} · ${tr("Invoiced")} ${formatAmount(String(sum(rows, 'actualRevenue')), 'EUR')}` : ''}</small>
            </a>
          );
        })}
      </div>
      <div className="list-toolbar">
        <FilterChips
          value={year}
          onChange={(v) => navigate(withParams(route, { year: v === 'all' ? null : v }))}
          chips={[{ value: 'all', label: tr("All years") }, ...PLAN_YEARS.map((y) => ({ value: String(y), label: String(y), count: items.filter((m) => m.fiscalYear === y).length }))]}
        />
        <FilterChips
          value={status}
          onChange={(v) => navigate(withParams(route, { status: v === 'all' ? null : v }))}
          chips={[
            { value: 'all', label: tr("All"), count: items.length },
            { value: 'draft', label: tr("Draft"), count: count('draft') },
            { value: 'approved', label: tr("Approved"), count: count('approved') },
            { value: 'archived', label: tr("Archived"), count: count('archived') },
          ]}
        />
        <SearchInput value={q} onChange={(v) => navigate(withParams(route, { q: v }))} placeholder={tr("Filter by plan or client")} />
      </div>
      {!data && <Loading error={error} />}
      {data && filtered.length === 0 && (
        <EmptyState title={items.length === 0 ? tr("No financial plans yet") : tr("No plans match this filter")} action={canEditFinancePlans(userContext()) && <button className="primary" onClick={() => openNew('financial_plan')}>{tr("+ New financial plan")}</button>}>
          {items.length === 0 ? tr("A financial plan holds the expected revenue and costs per period, for example for one client contract.") : undefined}
        </EmptyState>
      )}
      {filtered.length > 0 && (
        <TableWrap><table className="grid clickable">
          <thead>
            <tr>
              <th>{tr("Plan")}</th>
              <th>{tr("Client")}</th>
              <th>{tr("Fiscal year")}</th>
              <th className="num">{tr("Planned revenue")}</th>
              <th className="num">{tr("Planned costs")}</th>
              <th>{tr("Status")}</th>
              <th>{tr("Lifecycle")}</th>
              <th>{tr("Last change")}</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((m) => (
              <tr key={m.id} onClick={() => navigate(`${base}/financial-plans/${m.id}`)}>
                <td><a href={`#${base}/financial-plans/${m.id}`}>{m.modelName}</a></td>
                <td>{planClient(m.metadata, clients)}</td>
                <td>{m.fiscalYear}</td>
                <td className="num">{years.data ? formatAmount(String(perModel(m.id, 'revenue')), 'EUR') : '…'}</td>
                <td className="num">{years.data ? formatAmount(String(perModel(m.id, 'costs')), 'EUR') : '…'}</td>
                <td><StatusBadge status={m.status} label={PLAN_STATUS[m.status]} /></td>
                <td><IdmsBadge status={m.idmsStatus} /></td>
                <td>{formatDate(m.updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table></TableWrap>
      )}
    </ViewFrame>
  );
}

const PERIODS = (year: number) => [
  ...[1, 2, 3, 4].map((q) => ({ value: `${year}-Q${q}`, label: `Q${q} ${year}` })),
  ...Array.from({ length: 12 }, (_, i) => ({
    value: `${year}-${String(i + 1).padStart(2, '0')}`,
    label: new Date(year, i, 1).toLocaleDateString(locale(), { month: 'long', year: 'numeric' }),
  })),
];

function periodLabel(code: string): string {
  const q = /^(\d{4})-Q([1-4])$/.exec(code);
  if (q) return `Q${q[2]} ${q[1]}`;
  const m = /^(\d{4})-(\d{2})$/.exec(code);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, 1).toLocaleDateString(locale(), { month: 'short', year: 'numeric' }) : code;
}

/** Accepts "1.234,56", "1,234.56" or "1234.56" and returns a plain decimal string. */
function normaliseAmount(input: string): string {
  const s = input.replace(/[€\s]/g, '');
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma > lastDot) return s.replace(/\./g, '').replace(',', '.');
  return s.replace(/,/g, '');
}

const lineCategoryLabel = (c: string) => LINE_CATEGORY[c] ?? c;
const OTHER = '__other';

/** Every standard category plus the ones already used in this plan; "Other…" lets the user type a new one. */
function LineCategoryInput({ value, onCommit, disabled, known = [] }: { value: string; onCommit: (v: string) => void; disabled?: boolean; known?: string[] }) {
  const options = [...new Set([...Object.keys(LINE_CATEGORY), ...known.filter(Boolean), ...(value ? [value] : [])])];
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState('');
  if (typing) {
    return (
      <span className="inline-edit">
        <input autoFocus aria-label={tr("Line category")} maxLength={60} value={text} disabled={disabled} placeholder={tr("New line category")}
          onChange={(e) => setText(e.target.value)} onBlur={() => { if (text.trim()) onCommit(text.trim()); setTyping(false); }} />
      </span>
    );
  }
  return (
    <select aria-label={tr("Line category")} value={value} disabled={disabled} onChange={(e) => (e.target.value === OTHER ? (setText(''), setTyping(true)) : onCommit(e.target.value))}>
      {options.map((c) => <option key={c} value={c}>{lineCategoryLabel(c)}</option>)}
      <option value={OTHER}>{tr("Other (type a new category)…")}</option>
    </select>
  );
}

function LineCategoryCell({ line, editable, onSaved, known }: { line: LineItem; editable: boolean; onSaved: () => void; known: string[] }) {
  const { busy, run } = useAction();
  if (!editable) return <>{lineCategoryLabel(line.lineCategory)}</>;
  return <LineCategoryInput value={line.lineCategory} known={known} disabled={busy} onCommit={(v) => void run(() => api.updateLineItem(line.id, { lineCategory: v })).then((r) => r && onSaved())} />;
}

function AddLineForm({ modelId, year, known, onDone, onCancel }: { modelId: string; year: number; known: string[]; onDone: () => void; onCancel: () => void }) {
  const [category, setCategory] = useState<Category>('revenue');
  const [lineCategory, setLineCategory] = useState<LineCategory>('existing_contract');
  const [description, setDescription] = useState('');
  const [period, setPeriod] = useState(`${year}-Q1`);
  const [projected, setProjected] = useState('');
  const [actual, setActual] = useState('');
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() =>
      api.createLineItem(modelId, {
        category,
        lineCategory,
        subcategory: description.trim() || undefined,
        periodCode: period,
        projectedAmount: normaliseAmount(projected),
        actualAmount: actual.trim() ? normaliseAmount(actual) : null,
      }),
    ).then((r) => r && onDone());
  };
  return (
    <form className="card-panel inline-form" onSubmit={submit}>
      <h3>{tr("New plan line")}</h3>
      <div className="field-row">
        <Field label={tr("Category")}>
          <select value={category} onChange={(e) => setCategory(e.target.value as Category)}>
            {(Object.keys(CATEGORY) as Category[]).map((c) => (
              <option key={c} value={c}>{CATEGORY[c]}</option>
            ))}
          </select>
        </Field>
        <Field label={tr("Period")}>
          <select value={period} onChange={(e) => setPeriod(e.target.value)}>
            {PERIODS(year).map((p) => (
              <option key={p.value} value={p.value}>{p.label}</option>
            ))}
          </select>
        </Field>
      </div>
      <Field label={tr("Line category")} hint={tr("Pick a category, or choose “Other” to type your own")}>
        <LineCategoryInput value={lineCategory} known={known} onCommit={setLineCategory} />
      </Field>
      <Field label={tr("Description")} hint={tr("Optional, e.g. the project or cost type")}>
        <input maxLength={100} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <div className="field-row">
        <Field label={tr("Planned amount (EUR)")}>
          <input required inputMode="decimal" value={projected} onChange={(e) => setProjected(e.target.value)} placeholder="0,00" />
        </Field>
        <Field label={tr("Actual amount (EUR)")} hint={tr("Optional; fill in when known")}>
          <input inputMode="decimal" value={actual} onChange={(e) => setActual(e.target.value)} placeholder="—" />
        </Field>
      </div>
      <ErrorText error={error} />
      <div className="form-actions start">
        <button type="button" className="secondary" onClick={onCancel}>{tr("Cancel")}</button>
        <button type="submit" className="primary" disabled={busy}>{busy ? tr("Saving…") : tr("Add line")}</button>
      </div>
    </form>
  );
}

function ActualCell({ line, editable, onSaved }: { line: LineItem; editable: boolean; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(line.actualAmount ?? '');
  const { busy, error, run } = useAction();
  if (!editing) {
    return (
      <span>
        {formatAmount(line.actualAmount, line.currency)}{' '}
        {editable && <button className="link-button" onClick={() => setEditing(true)}>{line.actualAmount === null ? tr("Record actual") : tr("Edit")}</button>}
      </span>
    );
  }
  return (
    <form
      className="inline-edit"
      onSubmit={(e) => {
        e.preventDefault();
        void run(() => api.updateLineItem(line.id, { actualAmount: value.trim() ? normaliseAmount(value) : null })).then((r) => r && (setEditing(false), onSaved()));
      }}
    >
      <input autoFocus inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} aria-label={tr("Actual amount")} />
      <button className="primary small" disabled={busy}>{tr("Save")}</button>
      <button type="button" className="link-button" onClick={() => setEditing(false)}>{tr("Cancel")}</button>
      {error && <span className="error">{error}</span>}
    </form>
  );
}

export function PlanDossier({ id }: { id: string }) {
  const clients = useClients();
  const { notify } = useShell();
  const plan = useLoad(() => api.model(id), [id]);
  const lines = useLoad(() => api.lineItems(id), [id]);
  const [adding, setAdding] = useState(false);
  const action = useAction();
  const m = plan.data;
  if (!m) {
    return (
      <ViewFrame title={tr("Financial plan")} crumbs={[suiteCrumb(), listCrumb(), { label: tr("Loading…") }]}>
        <Loading error={plan.error} />
      </ViewFrame>
    );
  }
  const canEdit = canEditFinancePlans(userContext());
  const editable = canEdit && m.status !== 'archived';
  const setStatus = (status: PlanStatus, message: string, confirm?: string) => {
    if (confirm && !window.confirm(confirm)) return;
    void action.run(() => api.setModelStatus(id, status)).then((r) => r && (notify(message), plan.reload()));
  };
  const known = [...new Set((lines.data ?? []).map((l) => l.lineCategory))];
  const totals = (lines.data ?? []).reduce<Record<string, { projected: number; actual: number; currency: string }>>((acc, l) => {
    const t = (acc[l.category] ??= { projected: 0, actual: 0, currency: l.currency });
    t.projected += Number(l.projectedAmount);
    t.actual += Number(l.actualAmount ?? 0);
    return acc;
  }, {});
  return (
    <ViewFrame
      title={m.modelName}
      subtitle={<><StatusBadge status={m.status} label={PLAN_STATUS[m.status]} /> <IdmsControl kind="financial_models" id={id} status={m.idmsStatus} onChanged={plan.reload} /></>}
      crumbs={[suiteCrumb(), listCrumb(), { label: m.modelName }]}
      actions={
        <>
          {m.status === 'approved' && <a className="button-link" href={`#/symphony/profit-loss?modelId=${id}`}>View in Profit &amp; loss</a>}
          {canEdit && m.status !== 'archived' && (
            <button className="secondary" disabled={action.busy} onClick={() => setStatus('archived', 'Plan archived', 'Archive this plan? It no longer counts in Profit & loss and Alerts.')}>
              {tr("Archive")}</button>
          )}
          {canEdit && m.status === 'draft' && (
            <button className="primary" disabled={action.busy} onClick={() => setStatus('approved', 'Plan approved')}>{tr("Approve plan ✓")}</button>
          )}
          {canEdit && m.status === 'archived' && (
            <button className="secondary" disabled={action.busy} onClick={() => setStatus('draft', 'Plan restored as draft')}>{tr("Restore as draft")}</button>
          )}
        </>
      }
    >
      <ApprovalPanel entityType="financial_plan" entityId={id} canRequest={canEdit && m.status === 'draft'} onChanged={plan.reload} />
      <ol className="stepper compact">
        <li className={m.status === 'draft' ? 'current' : 'done'}><span className="step-index">1</span>{tr("Draft")}</li>
        <li className={m.status === 'approved' ? 'current' : m.status === 'archived' ? 'done' : undefined}><span className="step-index">2</span>{tr("Approved")}</li>
        <li className={m.status === 'archived' ? 'current' : undefined}><span className="step-index">3</span>{tr("Archived")}</li>
      </ol>
      <ErrorText error={action.error} />
      <DetailList items={[['Client', planClient(m.metadata, clients)], ['Fiscal year', String(m.fiscalYear)], ['Created', formatDate(m.createdAt)]]} />
      <p className="muted">Only approved plans count in Profit &amp; loss and Alerts.</p>
      <div className="section-head">
        <h2 className="section-title">{tr("Plan lines")}</h2>
        {editable && !adding && <button className="primary" onClick={() => setAdding(true)}>{tr("+ Line")}</button>}
      </div>
      {adding && <AddLineForm modelId={id} year={m.fiscalYear} known={known} onCancel={() => setAdding(false)} onDone={() => (setAdding(false), notify(tr("Plan line added")), lines.reload())} />}
      {!lines.data && <Loading error={lines.error} />}
      {lines.data?.length === 0 && !adding && <p className="muted">{tr("No plan lines yet. Add the expected revenue and costs per period.")}</p>}
      {lines.data && lines.data.length > 0 && (
        <TableWrap><table className="grid">
          <thead>
            <tr>
              <th>{tr("Period")}</th>
              <th>{tr("Category")}</th>
              <th>{tr("Line category")}</th>
              <th>{tr("Description")}</th>
              <th className="num">{tr("Planned")}</th>
              <th className="num">{tr("Actual")}</th>
              <th className="num">{tr("Difference")}</th>
            </tr>
          </thead>
          <tbody>
            {lines.data.map((l) => (
              <tr key={l.id}>
                <td>{periodLabel(l.periodCode)}</td>
                <td>{CATEGORY[l.category]}</td>
                <td><LineCategoryCell line={l} known={known} editable={editable} onSaved={lines.reload} /></td>
                <td>{l.subcategory ?? '—'}</td>
                <td className="num">{formatAmount(l.projectedAmount, l.currency)}</td>
                <td className="num"><ActualCell line={l} editable={editable} onSaved={lines.reload} /></td>
                <td className={`num ${varianceTone(l.category, l.variance)}`}>{formatAmount(l.variance, l.currency)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            {Object.entries(totals).map(([cat, t]) => (
              <tr key={cat}>
                <td>{tr("Total")}</td>
                <td>{CATEGORY[cat as Category]}</td>
                <td />
                <td />
                <td className="num">{formatAmount(String(t.projected), t.currency)}</td>
                <td className="num">{formatAmount(String(t.actual), t.currency)}</td>
                <td className={`num variance-total ${varianceTone(cat as Category, String(t.actual - t.projected))}`}>{formatAmount(String(t.actual - t.projected), t.currency)}</td>
              </tr>
            ))}
          </tfoot>
        </table></TableWrap>
      )}
    </ViewFrame>
  );
}

export { periodLabel };
