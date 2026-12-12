import { matchesClient, useClientFilter } from '../clientFilter';
import { api, type Invoice, type InvoiceLine, type InvoiceStatus, type PaymentMethod } from '../api';
import { formatDate } from '../labels';
import { formatNumber } from '../format';
import { EmptyState, ViewFrame } from '../Layout';
import { money } from '../nexus/Clients';
import { navigate, type Route, withParams } from '../router';
import { useShell } from '../shell';
import { ErrorText, Field, FilterChips, FormActions, includesText, Loading, SearchInput, StatusBadge, useAction, useLoad, TableWrap } from '../ui';
import { t, tf, live } from '../i18n';
import { IdmsBadge, IdmsControl } from '../Idms';
import { useState } from 'react';
import { ApprovalPanel } from './Workflow';
import { Drawer } from '../ui';

export const INVOICE_STATUS: Record<InvoiceStatus, string> = { draft: 'Draft', issued: 'Sent', paid: 'Paid', cancelled: 'Cancelled', credited: 'Credited' };
const PAYMENT_METHOD: Record<PaymentMethod, string> = live(() => ({ bank_transfer: t("Bank transfer"), direct_debit: t("Direct debit"), card: t("Card"), cash: t("Cash"), offset: t("Offset") }));
const isCredit = (i: Invoice) => i.kind === 'credit_note';
/** Signed amount: credit notes count negative. */
const signed = (i: Invoice, amount: string) => (isCredit(i) ? -Number(amount) : Number(amount));
const today = () => new Date().toISOString().slice(0, 10);

function badge(i: Invoice) {
  if (isCredit(i)) return <StatusBadge status={i.status === 'issued' ? 'active' : i.status === 'cancelled' ? 'archived' : 'pending'} label={i.status === 'issued' ? t("Credit note") : tf("Credit note · {status}", { status: t(INVOICE_STATUS[i.status]).toLowerCase() })} />;
  if (i.overdue) return <StatusBadge status="not_compliant" label={Number(i.paidAmount) > 0 ? t("Overdue · partly paid") : t("Overdue")} />;
  if (i.status === 'issued' && Number(i.paidAmount) > 0) return <StatusBadge status="pending" label={t("Partly paid")} />;
  return <StatusBadge status={i.status === 'paid' ? 'active' : i.status === 'cancelled' || i.status === 'credited' ? 'archived' : 'pending'} label={t(INVOICE_STATUS[i.status])} />;
}

const SOURCE: Record<string, string> = live(() => ({
  agreement: t("Agreement"), store_visit: t("Store visit"), manual: t("Free line"), field_order: t("Field order"), purchase_order: t("Purchase order (passed on)"),
  rma_case: t("Return (RMA)"), stock_claim: t("Stock claim"), credit: t("Credited line"),
}));

/** Records a (partial) payment; the invoice becomes paid when nothing is left open. */
function PaymentDrawer({ invoice, onClose, onDone }: { invoice: Invoice; onClose: () => void; onDone: () => void }) {
  const owed = Number(invoice.openAmount) < 0;
  const [paidOn, setPaidOn] = useState(today());
  const [amount, setAmount] = useState(Math.abs(Number(invoice.openAmount)).toFixed(2));
  const [method, setMethod] = useState<PaymentMethod>('bank_transfer');
  const [reference, setReference] = useState('');
  const action = useAction();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = (owed ? -Math.abs(Number(amount)) : Number(amount)).toFixed(2);
    if (await action.run(() => api.addInvoicePayment(invoice.id, { paidOn, amount: value, method, reference: reference || null }))) onDone();
  };
  return (
    <Drawer title={owed ? tf("Refund on {n}", { n: invoice.invoiceNumber }) : tf("Record payment on {n}", { n: invoice.invoiceNumber })} onClose={onClose}>
      <p className="muted">{owed ? tf("{amount} is owed to the client after a credit note.", { amount: money(String(-Number(invoice.openAmount))) }) : tf("Open: {amount} of {total}", { amount: money(invoice.openAmount), total: money(invoice.totalAmount) })}</p>
      <form onSubmit={submit}>
        <Field label={t("Date")}><input type="date" required value={paidOn} onChange={(e) => setPaidOn(e.target.value)} /></Field>
        <Field label={owed ? t("Refund amount (incl. VAT)") : t("Amount received (incl. VAT)")} hint={owed ? undefined : t("Less than the open amount records a partial payment")}>
          <input type="number" step="0.01" min="0.01" required value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label={t("Method")}><select value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>{(Object.keys(PAYMENT_METHOD) as PaymentMethod[]).map((m) => <option key={m} value={m}>{PAYMENT_METHOD[m]}</option>)}</select></Field>
        <Field label={t("Reference")}><input value={reference} maxLength={100} placeholder={t("e.g. bank statement line")} onChange={(e) => setReference(e.target.value)} /></Field>
        <ErrorText error={action.error} />
        <FormActions busy={action.busy} submitLabel={owed ? "Record refund" : "Record payment"} onCancel={onClose} />
      </form>
    </Drawer>
  );
}

/** A sent invoice is never cancelled: this drafts a credit note for the whole invoice, selected lines or an amount. */
function CreditNoteDrawer({ invoice, onClose, onDone }: { invoice: Invoice; onClose: () => void; onDone: (cn: Invoice) => void }) {
  const { data: lines, error } = useLoad(() => api.invoiceLines(invoice.id), [invoice.id]);
  const [mode, setMode] = useState<'all' | 'lines' | 'amount'>('all');
  const [reason, setReason] = useState('');
  const [issueDate, setIssueDate] = useState(today());
  const [qty, setQty] = useState<Record<string, string>>({});
  const [amount, setAmount] = useState('');
  const action = useAction();
  const picked = (lines ?? []).filter((l) => Number(qty[l.id] ?? 0) > 0);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = { reason, issueDate, ...(mode === 'lines' ? { lines: picked.map((l) => ({ lineId: l.id, quantity: qty[l.id] })) } : mode === 'amount' ? { amountExclVat: Number(amount).toFixed(2) } : {}) };
    const cn = await action.run(() => api.createCreditNote(invoice.id, body));
    if (cn) onDone(cn);
  };
  return (
    <Drawer title={tf("Credit note for {n}", { n: invoice.invoiceNumber })} onClose={onClose}>
      <p className="muted">{t("A sent invoice cannot be cancelled or changed. A credit note corrects it; it goes through Approvals and then lowers what the client owes.")}</p>
      {Number(invoice.creditedAmount) > 0 && <p className="muted">{tf("Already credited: {amount}", { amount: money(invoice.creditedAmount) })}</p>}
      <form onSubmit={submit}>
        <Field label={t("Reason")}><input required maxLength={255} value={reason} placeholder={t("e.g. price correction, goods returned, invoiced to the wrong client")} onChange={(e) => setReason(e.target.value)} /></Field>
        <Field label={t("Credit note date")}><input type="date" required value={issueDate} onChange={(e) => setIssueDate(e.target.value)} /></Field>
        <Field label={t("What to credit")}>
          <label className="check-row"><input type="radio" checked={mode === 'all'} onChange={() => setMode('all')} /> {t("The whole invoice (what is left of it)")}</label>
          {lines && lines.length > 0 && <label className="check-row"><input type="radio" checked={mode === 'lines'} onChange={() => setMode('lines')} /> {t("Selected lines")}</label>}
          <label className="check-row"><input type="radio" checked={mode === 'amount'} onChange={() => setMode('amount')} /> {t("An amount (price correction)")}</label>
        </Field>
        {!lines && <Loading error={error} />}
        {mode === 'lines' && lines && (
          <TableWrap><table className="grid">
            <thead><tr><th>{t("Line")}</th><th className="num">{t("Invoiced")}</th><th className="num">{t("Credit qty")}</th></tr></thead>
            <tbody>{lines.filter((l: InvoiceLine) => l.sourceType !== 'credit').map((l) => (
              <tr key={l.id}><td>{l.description}</td><td className="num">{formatNumber(Number(l.quantity))} × {money(l.unitPrice)}</td>
                <td className="num"><input type="number" min="0" max={l.quantity} step="0.01" style={{ width: '6em' }} value={qty[l.id] ?? ''} onChange={(e) => setQty({ ...qty, [l.id]: e.target.value })} /></td></tr>
            ))}</tbody>
          </table></TableWrap>
        )}
        {mode === 'amount' && <Field label={t("Amount excl. VAT")}><input type="number" step="0.01" min="0.01" required value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>}
        <ErrorText error={action.error} />
        <FormActions busy={action.busy || (mode === 'lines' && picked.length === 0)} submitLabel="Create credit note" onCancel={onClose} />
      </form>
    </Drawer>
  );
}

function PaymentsList({ invoice }: { invoice: Invoice }) {
  const { data } = useLoad(() => api.invoicePayments(invoice.id), [invoice.id]);
  if (!data || data.length === 0) return null;
  return (
    <>
      <h3>{t("Payments")}</h3>
      <TableWrap><table className="grid">
        <thead><tr><th>{t("Date")}</th><th>{t("Method")}</th><th>{t("Reference")}</th><th className="num">{t("Amount")}</th></tr></thead>
        <tbody>{data.map((p) => <tr key={p.id}><td>{formatDate(p.paidOn)}</td><td>{PAYMENT_METHOD[p.method]}</td><td>{p.reference ?? '—'}</td><td className="num">{money(p.amount)}</td></tr>)}</tbody>
      </table></TableWrap>
    </>
  );
}

/** Lines with their source agreement or store visit, totals and the approval chain. */
function InvoiceDrawer({ invoice, onClose, onChanged, approve = false }: { invoice: Invoice; onClose: () => void; onChanged: () => void; approve?: boolean }) {
  const { data, error } = useLoad(() => api.invoiceLines(invoice.id), [invoice.id]);
  const link = (sourceType: string, id: string | null) => (sourceType === 'agreement' ? `#/nexus/agreements/${id}` : sourceType === 'store_visit' ? `#/retailpower/store-visits/${id}`
    : sourceType === 'rma_case' || sourceType === 'stock_claim' ? '#/retailpower/operations' : null);
  return (
    <Drawer title={tf("Invoice {n}", { n: invoice.invoiceNumber })} onClose={onClose}>
      <p className="muted">{invoice.clientName} · {formatDate(invoice.issueDate)}{invoice.description ? ` · ${invoice.description}` : ''}</p>
      {isCredit(invoice) && <p>{t("Credits invoice")} <strong className="mono">{invoice.creditedInvoiceNumber}</strong>{invoice.creditReason ? ` · ${invoice.creditReason}` : ''}</p>}
      {!data && <Loading error={error} />}
      {data && data.length === 0 && <p className="muted">{t("This invoice was recorded with one amount, without lines.")}</p>}
      {data && data.length > 0 && (
        <TableWrap><table className="grid">
          <thead><tr><th>{t("Line")}</th><th className="num">{t("Qty")}</th><th className="num">{t("VAT %")}</th><th className="num">{t("Amount")}</th></tr></thead>
          <tbody>
            {data.map((l) => {
              const href = link(l.sourceType, l.sourceId);
              return (
                <tr key={l.id}>
                  <td>{l.description}<br /><small className="muted">{href ? <a href={href}>{SOURCE[l.sourceType]}</a> : SOURCE[l.sourceType]}</small></td>
                  <td className="num">{formatNumber(Number(l.quantity))} × {money(l.unitPrice)}</td>
                  <td className="num">{l.vatRate !== null ? `${formatNumber(Number(l.vatRate), 0)}%` : '—'}</td>
                  <td className="num">{money(l.lineTotal)}</td>
                </tr>
              );
            })}
          </tbody>
        </table></TableWrap>
      )}
      <TableWrap><table className="grid totals">
        <tbody>
          <tr><td>{t("Subtotal")}</td><td className="num">{money(invoice.amountExclVat)}</td></tr>
          <tr><td>{t("VAT")}{invoice.vatRate ? ` (${formatNumber(Number(invoice.vatRate), 0)}%)` : ''}</td><td className="num">{money(invoice.vatAmount)}</td></tr>
          <tr><th>{t("Total")}</th><th className="num">{money(invoice.totalAmount)}</th></tr>
          {!isCredit(invoice) && Number(invoice.creditedAmount) > 0 && <tr><td>{t("Credited")}</td><td className="num">− {money(invoice.creditedAmount)}</td></tr>}
          {!isCredit(invoice) && Number(invoice.paidAmount) !== 0 && <tr><td>{t("Paid")}</td><td className="num">− {money(invoice.paidAmount)}</td></tr>}
          {!isCredit(invoice) && ['issued', 'paid', 'credited'].includes(invoice.status) && <tr><th>{Number(invoice.openAmount) < 0 ? t("Owed to the client") : t("Open")}</th><th className="num">{money(String(Math.abs(Number(invoice.openAmount))))}</th></tr>}
        </tbody>
      </table></TableWrap>
      {!isCredit(invoice) && <PaymentsList invoice={invoice} />}
      <ApprovalPanel entityType="invoice" entityId={invoice.id} canRequest={invoice.status === 'draft' && invoice.idmsStatus === 'DRAFT'} onChanged={onChanged} startOpen={approve} />
    </Drawer>
  );
}

/** Invoice table with status actions; shared by Symphony › Invoices and the client dossier. */
export function InvoiceTable({ invoices, showClient, onChanged, approveId }: { invoices: Invoice[]; showClient: boolean; onChanged: () => void; approveId?: string | null }) {
  const { notify } = useShell();
  const action = useAction();
  const [open, setOpen] = useState<Invoice | null>(() => invoices.find((i) => i.id === approveId) ?? null);
  const [paying, setPaying] = useState<Invoice | null>(null);
  const [crediting, setCrediting] = useState<Invoice | null>(null);
  const change = (i: Invoice, status: InvoiceStatus) => {
    if (status === 'cancelled' && !window.confirm(tf("Cancel draft {n}?", { n: i.invoiceNumber }))) return;
    void action.run(() => api.setInvoiceStatus(i.id, status)).then((r) => r && (notify(tf("Invoice {n}: {status}", { n: i.invoiceNumber, status: INVOICE_STATUS[status].toLowerCase() })), onChanged()));
  };
  return (
    <>
      <ErrorText error={action.error} />
      <TableWrap><table className="grid">
        <thead>
          <tr>
            <th>{t("Invoice number")}</th>
            {showClient && <th>{t("Client")}</th>}
            <th>{t("Invoice date")}</th>
            <th>{t("Due")}</th>
            <th>{t("Status")}</th>
            <th>{t("Lifecycle")}</th>
            <th className="num">{t("Excl. VAT")}</th>
            <th className="num">{t("Total")}</th>
            <th className="num">{t("Open")}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {invoices.map((i) => (
            <tr key={i.id}>
              <td><strong className="mono">{i.invoiceNumber}</strong>{i.description && <div className="muted small">{i.description}</div>}</td>
              {showClient && <td><a href={`#/symphony/clients/${i.clientId}?tab=invoices`}>{i.clientName}</a></td>}
              <td>{formatDate(i.issueDate)}</td>
              <td>{i.dueDate ? formatDate(i.dueDate) : '—'}</td>
              <td>{badge(i)}{i.paidAt && <div className="muted small">{formatDate(i.paidAt)}</div>}</td>
              <td>{i.idmsStatus === 'DRAFT' || i.idmsStatus === 'IN_REVIEW' ? <IdmsBadge status={i.idmsStatus} /> : <IdmsControl kind="invoices" id={i.id} status={i.idmsStatus} onChanged={onChanged} compact />}</td>
              <td className="num">{money(String(signed(i, i.amountExclVat)))}</td>
              <td className="num">{money(String(signed(i, i.totalAmount)))}</td>
              <td className="num">{isCredit(i) || !['issued', 'paid', 'credited'].includes(i.status) ? '—' : <span className={i.overdue ? 'bad' : undefined}>{money(i.openAmount)}</span>}</td>
              <td><div className="row-actions">
                <button className="link-button" onClick={() => setOpen(i)}>{i.status === 'draft' && i.idmsStatus === 'DRAFT' ? t("Send for approval…") : t("Details & approval")}</button>
                {i.status === 'draft' && i.idmsStatus === 'DRAFT' && <button className="link-button danger" disabled={action.busy} onClick={() => change(i, 'cancelled')}>{t("Cancel draft")}</button>}
                {!isCredit(i) && i.status === 'issued' && Number(i.openAmount) > 0 && <button className="link-button" onClick={() => setPaying(i)}>{t("Record payment…")}</button>}
                {!isCredit(i) && Number(i.openAmount) < 0 && <button className="link-button" onClick={() => setPaying(i)}>{t("Record refund…")}</button>}
                {!isCredit(i) && (i.status === 'issued' || i.status === 'paid') && <button className="link-button" onClick={() => setCrediting(i)}>{t("Credit note…")}</button>}
              </div></td>
            </tr>
          ))}
        </tbody>
      </table></TableWrap>
      {paying && <PaymentDrawer invoice={paying} onClose={() => setPaying(null)} onDone={() => (notify(tf("Payment recorded on {n}", { n: paying.invoiceNumber })), setPaying(null), onChanged())} />}
      {crediting && <CreditNoteDrawer invoice={crediting} onClose={() => setCrediting(null)} onDone={(cn) => (notify(tf("Credit note {n} drafted: send it for approval", { n: cn.invoiceNumber })), setCrediting(null), onChanged(), setOpen(cn))} />}
      {open && <InvoiceDrawer invoice={open} approve={open.id === approveId} onClose={() => setOpen(null)} onChanged={() => (setOpen(null), onChanged())} />}
    </>
  );
}

export function InvoicesView({ route }: { route: Route }) {
  const { openNew } = useShell();
  const status = route.params.get('status') ?? 'all';
  const q = route.params.get('q') ?? '';
  const from = route.params.get('from') ?? '';
  const to = route.params.get('to') ?? '';
  const { data, error, reload } = useLoad(() => api.invoices());
  const items = data ?? [];
  const overdue = items.filter((i) => i.overdue);
  const clientFilter = useClientFilter();
  const matches = (i: Invoice, v: string) => (v === 'overdue' ? i.overdue : v === 'credit_note' ? isCredit(i) : v === 'partly_paid' ? !isCredit(i) && i.status === 'issued' && Number(i.paidAmount) > 0 : !isCredit(i) && i.status === v);
  const inClient = items.filter((x) => matchesClient(clientFilter, x.clientId));
  const filtered = inClient.filter((i) => (!from || i.issueDate >= from) && (!to || i.issueDate <= to)).filter((i) => (status === 'all' || matches(i, status)) && includesText([i.invoiceNumber, i.clientName, i.description, i.creditedInvoiceNumber], q));
  const year = new Date().getFullYear();
  const booked = (i: Invoice) => ['issued', 'paid', 'credited'].includes(i.status) && i.issueDate.startsWith(String(year));
  const netThisYear = items.filter(booked).reduce((s, i) => s + signed(i, i.amountExclVat), 0);
  const creditsThisYear = items.filter((i) => isCredit(i) && booked(i)).reduce((s, i) => s + Number(i.amountExclVat), 0);
  const open = items.filter((i) => !isCredit(i)).reduce((s, i) => s + Math.max(0, Number(i.openAmount)), 0);
  return (
    <ViewFrame title={t("Invoices")} crumbs={[{ label: t("Symphony"), href: '#/symphony' }, { label: t("Invoices") }]} actions={<>
      <button className="primary" onClick={() => openNew('invoice', { generate: '1' })}>{t("+ Generate from agreement / visit")}</button>
      <button className="secondary" onClick={() => openNew('invoice')}>{t("+ New invoice")}</button>
    </>}>
      <div className="tiles">
        <div className="tile"><strong>{money(String(netThisYear))}</strong><span>{tf("Net invoiced in {year} (excl. VAT, after {credits} credit notes)", { year, credits: money(String(creditsThisYear)) })}</span></div>
        <div className="tile"><strong>{money(String(open))}</strong><span>{t("Open receivables (incl. VAT)")}</span></div>
        <div className="tile"><strong className={overdue.length ? 'bad' : undefined}>{overdue.length}</strong><span>{t("Overdue invoices")}</span></div>
      </div>
      {(from || to) && <p className="callout">{tf("Showing {from} to {to}", { from: from ? formatDate(from) : '…', to: to ? formatDate(to) : '…' })} · <a href="#" onClick={(e) => (e.preventDefault(), navigate(withParams(route, { from: null, to: null })))}>{t("Show all dates")}</a></p>}
      <div className="list-toolbar">
        <FilterChips
          value={status}
          onChange={(v) => navigate(withParams(route, { status: v === 'all' ? null : v }))}
          chips={[
            { value: 'all', label: t("All"), count: inClient.length },
            { value: 'draft', label: t("Draft"), count: inClient.filter((i) => i.status === 'draft').length },
            { value: 'issued', label: t("Sent"), count: inClient.filter((i) => matches(i, 'issued')).length },
            { value: 'partly_paid', label: t("Partly paid"), count: inClient.filter((i) => matches(i, 'partly_paid')).length },
            { value: 'overdue', label: t("Overdue"), count: overdue.length },
            { value: 'paid', label: t("Paid"), count: inClient.filter((i) => matches(i, 'paid')).length },
            { value: 'credited', label: t("Credited"), count: inClient.filter((i) => matches(i, 'credited')).length },
            { value: 'credit_note', label: t("Credit notes"), count: inClient.filter(isCredit).length },
          ]}
        />
        <SearchInput value={q} onChange={(v) => navigate(withParams(route, { q: v }))} placeholder={t("Filter by number, client or description")} />
      </div>
      {!data && <Loading error={error} />}
      {data && filtered.length === 0 && (
        <EmptyState title={items.length === 0 ? t("No invoices yet") : t("No invoices match this filter")} action={<button className="primary" onClick={() => openNew('invoice')}>{t("+ New invoice")}</button>}>
          {t("Record invoices here until the ERP connection exists. Invoices minus credit notes are the revenue in Profit & loss and the prognosis.")}</EmptyState>
      )}
      {filtered.length > 0 && <InvoiceTable key={route.params.get('approve') ?? ''} invoices={filtered} showClient onChanged={reload} approveId={route.params.get('approve')} />}
    </ViewFrame>
  );
}

export function ClientInvoicesPanel({ clientId }: { clientId: string }) {
  const { openNew } = useShell();
  const { data, error, reload } = useLoad(() => api.clientInvoices(clientId), [clientId]);
  const items = data ?? [];
  const paid = items.filter((i) => !isCredit(i)).reduce((s, i) => s + Number(i.paidAmount), 0);
  const open = items.filter((i) => !isCredit(i)).reduce((s, i) => s + Math.max(0, Number(i.openAmount)), 0);
  return (
    <div className="card-panel">
      <div className="panel-head">
        <h2>{t("Invoices")}</h2>
        <button className="primary" onClick={() => openNew('invoice', { clientId })}>{t("+ New invoice")}</button>
      </div>
      {!data && <Loading error={error} />}
      {data && items.length === 0 && <p className="muted">{t("No invoices recorded for this client yet.")}</p>}
      {items.length > 0 && (
        <>
          <p className="muted">{t("Paid:")} {money(String(paid))} · {t("Open:")} {money(String(open))} {t("(incl. VAT)")}</p>
          <InvoiceTable invoices={items} showClient={false} onChanged={reload} />
        </>
      )}
    </div>
  );
}
