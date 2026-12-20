import { isClientCategory } from '../nexus/ThirdParties';
import { type FormEvent, useState } from 'react';
import { api, type CostType, type PurchaseCategory, type PurchaseInvoice } from '../api';
import { useClients } from '../directory';
import { formatDate } from '../labels';
import { EmptyState, ViewFrame } from '../Layout';
import { money } from '../nexus/Clients';
import { navigate, type Route, withParams } from '../router';
import { useShell } from '../shell';
import { Drawer, ErrorText, Field, FilterChips, FormActions, includesText, Loading, SearchInput, StatusBadge, useAction, useLoad, TableWrap } from '../ui';
import { live, t, tf } from '../i18n';

const CATEGORY: Record<PurchaseCategory, string> = live(() => ({ cogs: t("Cost of goods"), opex: t("Operating costs") }));
const COST_TYPE: Record<CostType, string> = live(() => ({
  goods: t("Goods"), subcontracting: t("Subcontracting"), car_rental: t("Car rental"), apparel: t("Apparel"), pos_material: t("POS material"),
  staff: t("Staff"), housing: t("Housing"), vehicles: t("Vehicles"), it: t("IT"), marketing: t("Marketing"), travel: t("Travel"), other: t("Other"),
}));
const today = () => new Date().toISOString().slice(0, 10);

function NewPurchaseDrawer({ onClose, onDone }: { onClose: () => void; onDone: (p: PurchaseInvoice) => void }) {
  const relations = useClients();
  const [f, setF] = useState({ supplierName: '', invoiceNumber: '', invoiceDate: today(), dueDate: '', category: 'opex' as PurchaseCategory, costType: 'other' as CostType, description: '', clientId: '', amountExclVat: '', vatRate: '21' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const action = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const supplier = relations.find((r) => r.name.toLowerCase() === f.supplierName.trim().toLowerCase());
    const p = await action.run(() => api.createPurchaseInvoice({
      supplierId: supplier?.clientId ?? null, supplierName: f.supplierName.trim(), invoiceNumber: f.invoiceNumber.trim(), invoiceDate: f.invoiceDate, dueDate: f.dueDate || null,
      category: f.category, costType: f.costType, description: f.description || null, clientId: f.clientId || null, amountExclVat: Number(f.amountExclVat).toFixed(2), vatRate: f.vatRate,
    }));
    if (p) onDone(p);
  };
  const vat = (Number(f.amountExclVat || 0) * Number(f.vatRate || 0)) / 100;
  return (
    <Drawer title={t("New purchase invoice")} onClose={onClose}>
      <form onSubmit={submit}>
        <Field label={t("Supplier")} hint={t("Pick a third party or type a name")}>
          <input required list="pi-suppliers" maxLength={200} value={f.supplierName} onChange={set('supplierName')} />
          <datalist id="pi-suppliers">{relations.filter((r) => r.entityCategory !== 'client').map((r) => <option key={r.clientId} value={r.name} />)}</datalist>
        </Field>
        <Field label={t("Supplier invoice number")}><input required maxLength={60} value={f.invoiceNumber} onChange={set('invoiceNumber')} /></Field>
        <Field label={t("Invoice date")}><input type="date" required value={f.invoiceDate} onChange={set('invoiceDate')} /></Field>
        <Field label={t("Due")}><input type="date" value={f.dueDate} min={f.invoiceDate} onChange={set('dueDate')} /></Field>
        <Field label={t("Category")} hint={t("Cost of goods lowers the gross margin; operating costs come after it")}>
          <select value={f.category} onChange={set('category')}>{(Object.keys(CATEGORY) as PurchaseCategory[]).map((c) => <option key={c} value={c}>{CATEGORY[c]}</option>)}</select>
        </Field>
        <Field label={t("Cost type")}><select value={f.costType} onChange={set('costType')}>{(Object.keys(COST_TYPE) as CostType[]).map((c) => <option key={c} value={c}>{COST_TYPE[c]}</option>)}</select></Field>
        <Field label={t("For client")} hint={t("Optional: books the cost on this client's margin")}>
          <select value={f.clientId} onChange={set('clientId')}><option value="">{t("No client (general cost)")}</option>{relations.filter((r) => isClientCategory(r.entityCategory)).map((r) => <option key={r.clientId} value={r.clientId}>{r.name}</option>)}</select>
        </Field>
        <Field label={t("Description")}><input maxLength={255} value={f.description} onChange={set('description')} /></Field>
        <Field label={t("Amount excl. VAT")}><input type="number" step="0.01" min="0" required value={f.amountExclVat} onChange={set('amountExclVat')} /></Field>
        <Field label={t("VAT %")}><select value={f.vatRate} onChange={set('vatRate')}>{['21', '9', '0'].map((v) => <option key={v} value={v}>{v}%</option>)}</select></Field>
        <p className="muted">{tf("VAT {vat} · total {total}", { vat: money(vat), total: money(Number(f.amountExclVat || 0) + vat) })}</p>
        <ErrorText error={action.error} />
        <FormActions busy={action.busy} submitLabel="Book purchase invoice" onCancel={onClose} />
      </form>
    </Drawer>
  );
}

/** Symphony › Purchase invoices: the cost ledger behind cost of goods and operating costs. */
export function PurchaseInvoicesView({ route }: { route: Route }) {
  const { notify } = useShell();
  const category = route.params.get('category') ?? 'all';
  const q = route.params.get('q') ?? '';
  const from = route.params.get('from') ?? '';
  const to = route.params.get('to') ?? '';
  const year = Number(route.params.get('year') ?? (from ? from.slice(0, 4) : new Date().getFullYear()));
  const { data, error, reload } = useLoad(() => api.purchaseInvoices({ from: `${year}-01-01`, to: `${year}-12-31` }), [year]);
  const [adding, setAdding] = useState(false);
  const action = useAction();
  const items = data ?? [];
  const filtered = items.filter((p) => (!from || p.invoiceDate >= from) && (!to || p.invoiceDate <= to)).filter((p) => (category === 'all' || (category === 'open' ? p.status === 'open' : p.category === category)) && includesText([p.supplierName, p.invoiceNumber, p.clientName, p.description, p.poNumber], q));
  const sum = (list: PurchaseInvoice[]) => list.reduce((s, p) => s + Number(p.amountExclVat), 0);
  const markPaid = (p: PurchaseInvoice) => {
    const paidOn = window.prompt(tf("Paid on (YYYY-MM-DD) for {n}", { n: p.invoiceNumber }), today());
    if (!paidOn) return;
    void action.run(() => api.markPurchaseInvoicePaid(p.id, paidOn)).then((r) => r && (notify(tf("{n} marked paid", { n: p.invoiceNumber })), reload()));
  };
  return (
    <ViewFrame title={t("Purchase invoices")} subtitle={t("Supplier invoices: the costs behind Profit & loss")}
      crumbs={[{ label: t("Symphony"), href: '#/symphony' }, { label: t("Purchase invoices") }]}
      actions={<button className="primary" onClick={() => setAdding(true)}>{t("+ New purchase invoice")}</button>}>
      <div className="tiles">
        <div className="tile"><strong>{money(sum(items.filter((p) => p.category === 'cogs')))}</strong><span>{tf("Cost of goods {year} (excl. VAT)", { year })}</span></div>
        <div className="tile"><strong>{money(sum(items.filter((p) => p.category === 'opex')))}</strong><span>{tf("Operating costs {year} (excl. VAT)", { year })}</span></div>
        <div className="tile"><strong>{money(items.filter((p) => p.status === 'open').reduce((s, p) => s + Number(p.totalAmount), 0))}</strong><span>{t("Still to pay (incl. VAT)")}</span></div>
      </div>
      {(from || to) && <p className="callout">{tf("Showing {from} to {to}", { from: from ? formatDate(from) : '…', to: to ? formatDate(to) : '…' })} · <a href="#" onClick={(e) => (e.preventDefault(), navigate(withParams(route, { from: null, to: null })))}>{t("Show all dates")}</a></p>}
      <div className="list-toolbar">
        <select aria-label={t("Year")} value={year} onChange={(e) => navigate(withParams(route, { year: e.target.value }))}>
          {[0, 1, 2].map((d) => new Date().getFullYear() - d).map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
        <FilterChips value={category} onChange={(v) => navigate(withParams(route, { category: v === 'all' ? null : v }))} chips={[
          { value: 'all', label: t("All"), count: items.length },
          { value: 'cogs', label: CATEGORY.cogs, count: items.filter((p) => p.category === 'cogs').length },
          { value: 'opex', label: CATEGORY.opex, count: items.filter((p) => p.category === 'opex').length },
          { value: 'open', label: t("Not yet paid"), count: items.filter((p) => p.status === 'open').length },
        ]} />
        <SearchInput value={q} onChange={(v) => navigate(withParams(route, { q: v }))} placeholder={t("Filter by supplier, number, client or PO")} />
      </div>
      <ErrorText error={action.error} />
      {!data && <Loading error={error} />}
      {data && filtered.length === 0 && (
        <EmptyState title={items.length === 0 ? t("No purchase invoices in this year") : t("No purchase invoices match this filter")} action={<button className="primary" onClick={() => setAdding(true)}>{t("+ New purchase invoice")}</button>}>
          {t("Matching a purchase order to its supplier invoice books it here automatically.")}
        </EmptyState>
      )}
      {filtered.length > 0 && (
        <TableWrap><table className="grid">
          <thead><tr><th>{t("Supplier")}</th><th>{t("Number")}</th><th>{t("Invoice date")}</th><th>{t("Category")}</th><th>{t("Client")}</th><th>{t("Status")}</th><th className="num">{t("Excl. VAT")}</th><th className="num">{t("VAT")}</th><th className="num">{t("Total")}</th><th /></tr></thead>
          <tbody>{filtered.map((p) => (
            <tr key={p.id}>
              <td><strong>{p.supplierName}</strong>{p.description && <div className="muted small">{p.description}</div>}</td>
              <td className="mono">{p.invoiceNumber}{p.poNumber && <div className="muted small"><a href="#/retailpower/procurement">{p.poNumber}</a></div>}</td>
              <td>{formatDate(p.invoiceDate)}{p.dueDate && <div className="muted small">{t("Due")} {formatDate(p.dueDate)}</div>}</td>
              <td>{CATEGORY[p.category]}<div className="muted small">{COST_TYPE[p.costType]}</div></td>
              <td>{p.clientId ? <a href={`#/symphony/clients/${p.clientId}`}>{p.clientName}</a> : '—'}</td>
              <td>{p.status === 'paid' ? <StatusBadge status="active" label={tf("Paid {date}", { date: formatDate(p.paidOn!) })} /> : p.overdue ? <StatusBadge status="not_compliant" label={t("Overdue")} /> : <StatusBadge status="pending" label={t("Open")} />}</td>
              <td className="num">{money(p.amountExclVat)}</td>
              <td className="num">{money(p.vatAmount)}</td>
              <td className="num">{money(p.totalAmount)}</td>
              <td>{p.status === 'open' && <button className="link-button" disabled={action.busy} onClick={() => markPaid(p)}>{t("Mark as paid")}</button>}</td>
            </tr>
          ))}</tbody>
        </table></TableWrap>
      )}
      {adding && <NewPurchaseDrawer onClose={() => setAdding(false)} onDone={(p) => (setAdding(false), notify(tf("Purchase invoice {n} booked", { n: p.invoiceNumber })), reload())} />}
    </ViewFrame>
  );
}
