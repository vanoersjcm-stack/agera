import { matchesClient, useClientFilter } from '../clientFilter';
import { api, type Invoice, type InvoiceStatus } from '../api';
import { formatDate } from '../labels';
import { formatNumber } from '../format';
import { EmptyState, ViewFrame } from '../Layout';
import { money } from '../nexus/Clients';
import { navigate, type Route, withParams } from '../router';
import { useShell } from '../shell';
import { ErrorText, FilterChips, includesText, Loading, SearchInput, StatusBadge, useAction, useLoad } from '../ui';
import { t, tf, live } from '../i18n';
import { IdmsBadge, IdmsControl } from '../Idms';
import { useState } from 'react';
import { ApprovalPanel } from './Workflow';
import { Drawer } from '../ui';

export const INVOICE_STATUS: Record<InvoiceStatus, string> = { draft: 'Draft', issued: 'Sent', paid: 'Paid', cancelled: 'Cancelled' };
const NEXT: Record<InvoiceStatus, { status: InvoiceStatus; label: string }[]> = live(() => ({
  draft: [{ status: 'cancelled', label: t("Cancel") }],
  issued: [{ status: 'paid', label: t("Mark as paid") }, { status: 'cancelled', label: t("Cancel") }],
  paid: [],
  cancelled: [],
}));

function badge(i: Invoice) {
  return i.overdue ? <StatusBadge status="not_compliant" label={t("Overdue")} /> : <StatusBadge status={i.status === 'paid' ? 'active' : i.status === 'cancelled' ? 'archived' : 'pending'} label={INVOICE_STATUS[i.status]} />;
}

const SOURCE: Record<string, string> = live(() => ({ agreement: t("Agreement"), store_visit: t("Store visit"), manual: t("Free line") }));

/** Lines with their source agreement or store visit, totals and the approval chain. */
function InvoiceDrawer({ invoice, onClose, onChanged, approve = false }: { invoice: Invoice; onClose: () => void; onChanged: () => void; approve?: boolean }) {
  const { data, error } = useLoad(() => api.invoiceLines(invoice.id), [invoice.id]);
  const link = (sourceType: string, id: string | null) => (sourceType === 'agreement' ? `#/nexus/agreements/${id}` : sourceType === 'store_visit' ? `#/retailpower/store-visits/${id}` : null);
  return (
    <Drawer title={tf("Invoice {n}", { n: invoice.invoiceNumber })} onClose={onClose}>
      <p className="muted">{invoice.clientName} · {formatDate(invoice.issueDate)}{invoice.description ? ` · ${invoice.description}` : ''}</p>
      {!data && <Loading error={error} />}
      {data && data.length === 0 && <p className="muted">{t("This invoice was recorded with one amount, without lines.")}</p>}
      {data && data.length > 0 && (
        <table className="grid">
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
        </table>
      )}
      <table className="grid totals">
        <tbody>
          <tr><td>{t("Subtotal")}</td><td className="num">{money(invoice.amountExclVat)}</td></tr>
          <tr><td>{t("VAT")}{invoice.vatRate ? ` (${formatNumber(Number(invoice.vatRate), 0)}%)` : ''}</td><td className="num">{money(invoice.vatAmount)}</td></tr>
          <tr><th>{t("Total")}</th><th className="num">{money(invoice.totalAmount)}</th></tr>
        </tbody>
      </table>
      <ApprovalPanel entityType="invoice" entityId={invoice.id} canRequest={invoice.status === 'draft' && invoice.idmsStatus === 'DRAFT'} onChanged={onChanged} startOpen={approve} />
    </Drawer>
  );
}

/** Invoice table with status actions; shared by Symphony › Invoices and the client dossier. */
export function InvoiceTable({ invoices, showClient, onChanged, approveId }: { invoices: Invoice[]; showClient: boolean; onChanged: () => void; approveId?: string | null }) {
  const { notify } = useShell();
  const action = useAction();
  const [open, setOpen] = useState<Invoice | null>(() => invoices.find((i) => i.id === approveId) ?? null);
  const change = (i: Invoice, status: InvoiceStatus) => {
    if (status === 'cancelled' && !window.confirm(tf("Cancel invoice {n}?", { n: i.invoiceNumber }))) return;
    void action.run(() => api.setInvoiceStatus(i.id, status)).then((r) => r && (notify(tf("Invoice {n}: {status}", { n: i.invoiceNumber, status: INVOICE_STATUS[status].toLowerCase() })), onChanged()));
  };
  return (
    <>
      <ErrorText error={action.error} />
      <table className="grid">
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
              <td className="num">{money(i.amountExclVat)}</td>
              <td className="num">{money(i.totalAmount)}</td>
              <td><div className="row-actions">
                <button className="link-button" onClick={() => setOpen(i)}>{i.status === 'draft' && i.idmsStatus === 'DRAFT' ? t("Send for approval…") : t("Details & approval")}</button>
                {(i.idmsStatus === 'ARCHIVED_WORM' || i.idmsStatus === 'EXPIRED_PURGE' || i.idmsStatus === 'IN_REVIEW' ? [] : NEXT[i.status]).map((n) => (
                  <button key={n.status} className={n.status === 'cancelled' ? 'link-button danger' : 'link-button'} disabled={action.busy} onClick={() => change(i, n.status)}>
                    {n.label}
                  </button>
                ))}
              </div></td>
            </tr>
          ))}
        </tbody>
      </table>
      {open && <InvoiceDrawer invoice={open} approve={open.id === approveId} onClose={() => setOpen(null)} onChanged={() => (setOpen(null), onChanged())} />}
    </>
  );
}

export function InvoicesView({ route }: { route: Route }) {
  const { openNew } = useShell();
  const status = route.params.get('status') ?? 'all';
  const q = route.params.get('q') ?? '';
  const { data, error, reload } = useLoad(() => api.invoices());
  const items = data ?? [];
  const overdue = items.filter((i) => i.overdue);
  const clientFilter = useClientFilter();
  const filtered = items.filter((x) => matchesClient(clientFilter, x.clientId)).filter((i) => (status === 'all' || (status === 'overdue' ? i.overdue : i.status === status)) && includesText([i.invoiceNumber, i.clientName, i.description], q));
  const year = new Date().getFullYear();
  const paidThisYear = items.filter((i) => i.status === 'paid' && i.paidAt?.startsWith(String(year))).reduce((s, i) => s + Number(i.amountExclVat), 0);
  const open = items.filter((i) => i.status === 'issued').reduce((s, i) => s + Number(i.totalAmount), 0);
  return (
    <ViewFrame title={t("Invoices")} crumbs={[{ label: t("Symphony"), href: '#/symphony' }, { label: t("Invoices") }]} actions={<>
      <button className="primary" onClick={() => openNew('invoice', { generate: '1' })}>{t("+ Generate from agreement / visit")}</button>
      <button className="secondary" onClick={() => openNew('invoice')}>{t("+ New invoice")}</button>
    </>}>
      <div className="tiles">
        <div className="tile"><strong>{money(paidThisYear)}</strong><span>{t("Invoiced and paid in")} {year}  {t("(excl. VAT)")}</span></div>
        <div className="tile"><strong>{money(open)}</strong><span>{t("Sent, not yet paid")}</span></div>
        <div className="tile"><strong className={overdue.length ? 'bad' : undefined}>{overdue.length}</strong><span>{t("Overdue invoices")}</span></div>
      </div>
      <div className="list-toolbar">
        <FilterChips
          value={status}
          onChange={(v) => navigate(withParams(route, { status: v === 'all' ? null : v }))}
          chips={[
            { value: 'all', label: t("All"), count: items.length },
            { value: 'draft', label: t("Draft"), count: items.filter((i) => i.status === 'draft').length },
            { value: 'issued', label: t("Sent"), count: items.filter((i) => i.status === 'issued').length },
            { value: 'overdue', label: t("Overdue"), count: overdue.length },
            { value: 'paid', label: t("Paid"), count: items.filter((i) => i.status === 'paid').length },
          ]}
        />
        <SearchInput value={q} onChange={(v) => navigate(withParams(route, { q: v }))} placeholder={t("Filter by number, client or description")} />
      </div>
      {!data && <Loading error={error} />}
      {data && filtered.length === 0 && (
        <EmptyState title={items.length === 0 ? t("No invoices yet") : t("No invoices match this filter")} action={<button className="primary" onClick={() => openNew('invoice')}>{t("+ New invoice")}</button>}>
          {t("Record invoices here until the ERP connection exists; paid invoices feed the prognosis.")}</EmptyState>
      )}
      {filtered.length > 0 && <InvoiceTable key={route.params.get('approve') ?? ''} invoices={filtered} showClient onChanged={reload} approveId={route.params.get('approve')} />}
    </ViewFrame>
  );
}

export function ClientInvoicesPanel({ clientId }: { clientId: string }) {
  const { openNew } = useShell();
  const { data, error, reload } = useLoad(() => api.clientInvoices(clientId), [clientId]);
  const items = data ?? [];
  const paid = items.filter((i) => i.status === 'paid').reduce((s, i) => s + Number(i.amountExclVat), 0);
  const open = items.filter((i) => i.status === 'issued').reduce((s, i) => s + Number(i.totalAmount), 0);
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
          <p className="muted">{t("Paid:")} {money(paid)}  {t("excl. VAT · Open:")} {money(open)}</p>
          <InvoiceTable invoices={items} showClient={false} onChanged={reload} />
        </>
      )}
    </div>
  );
}
