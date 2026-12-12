import { type FormEvent, useState } from 'react';
import { api, type AgeingBucketId } from '../api';
import type { UserContext } from '../context';
import { activeClients, invalidateDirectory, useClients } from '../directory';
import { formatDateTime } from '../labels';
import { EmptyState, ViewFrame } from '../Layout';
import { navigate, type Route, withParams } from '../router';
import { useShell } from '../shell';
import { Drawer, ErrorText, Field, FilterChips, FormActions, Loading, StatusBadge, useAction, useLoad, TableWrap } from '../ui';
import { live, t, tf } from '../i18n';
import { money } from '../nexus/Clients';

export const CREDIT_HOLDS_CHANGED = 'agera:credit-holds-changed';

const AGEING: Record<AgeingBucketId, string> = live(() => ({ not_due: t("Not yet due"), '1_30': t("1–30 days overdue"), '31_60': t("31–60 days overdue"), '61_90': t("61–90 days overdue"), '90_plus': t("More than 90 days overdue") }));

/** Open receivables today by days past the due date. */
function AgeingPanel() {
  const { data, error } = useLoad(() => api.ledger(new Date().getFullYear()));
  if (!data) return <Loading error={error} />;
  const total = data.ageing.reduce((s, b) => s + Number(b.amount), 0);
  return (
    <section className="card-panel">
      <h2>{t("Ageing of receivables")}</h2>
      <TableWrap><table className="grid">
        <thead><tr><th>{t("Age")}</th><th className="num">{t("Invoices")}</th><th className="num">{t("Open (incl. VAT)")}</th><th className="num">{t("Share")}</th></tr></thead>
        <tbody>{data.ageing.map((b) => (
          <tr key={b.bucket}>
            <td>{b.bucket === 'not_due' ? AGEING[b.bucket] : <a href="#/symphony/invoices?status=overdue">{AGEING[b.bucket]}</a>}</td>
            <td className="num">{b.count}</td>
            <td className={`num${b.bucket === '90_plus' && b.count ? ' bad' : ''}`}>{money(b.amount)}</td>
            <td className="num">{total > 0 ? `${Math.round((Number(b.amount) / total) * 100)}%` : '—'}</td>
          </tr>
        ))}</tbody>
        <tfoot><tr><td>{t("Total")}</td><td className="num">{data.ageing.reduce((s, b) => s + b.count, 0)}</td><td className="num">{money(total)}</td><td /></tr></tfoot>
      </table></TableWrap>
    </section>
  );
}

/** Open receivables per client (invoices − credit notes − payments) against the credit limit. */
function ExposureTable() {
  const { data, error } = useLoad(async () => {
    const [clients, invoices] = await Promise.all([api.clients(), api.invoices()]);
    const today = new Date().toISOString().slice(0, 10);
    return clients.map((c) => {
      const own = invoices.filter((i) => i.clientId === c.id && i.kind === 'invoice');
      const open = own.reduce((s, i) => s + Math.max(0, Number(i.openAmount)), 0);
      const overdue = own.filter((i) => Number(i.openAmount) > 0 && i.dueDate && i.dueDate < today).reduce((s, i) => s + Number(i.openAmount), 0);
      const limit = Number(c.creditLimit ?? 0);
      return { id: c.id, name: c.name, open, overdue, limit, usage: limit > 0 ? open / limit : null };
    }).filter((r) => r.open > 0 || r.limit > 0).sort((a, b) => (b.usage ?? 0) - (a.usage ?? 0) || b.open - a.open);
  }, []);
  return (
    <div className="card-panel">
      <div className="panel-head"><h2>{t("Exposure per client")}</h2></div>
      <p className="muted">{t("Open amount = sent invoices − credit notes − payments, incl. VAT. Click a client to see the invoices behind it.")}</p>
      {!data && <Loading error={error} />}
      {data && data.length === 0 && <p className="muted">{t("No open receivables.")}</p>}
      {data && data.length > 0 && (
        <TableWrap><table className="grid">
          <thead><tr><th>{t("Client")}</th><th className="num">{t("Open")}</th><th className="num">{t("Overdue")}</th><th className="num">{t("Credit limit")}</th><th className="num">{t("Used")}</th></tr></thead>
          <tbody>{data.map((r) => (
            <tr key={r.id}>
              <td><a href={`#/symphony/clients/${r.id}?tab=invoices`}>{r.name}</a></td>
              <td className="num">{money(r.open)}</td>
              <td className="num">{r.overdue > 0 ? <span className="bad">{money(r.overdue)}</span> : '—'}</td>
              <td className="num">{r.limit > 0 ? money(r.limit) : '—'}</td>
              <td className="num">{r.usage === null ? '—' : <StatusBadge status={r.usage > 1 ? 'not_compliant' : r.usage > 0.8 ? 'pending' : 'active'} label={`${Math.round(r.usage * 100)}%`} />}</td>
            </tr>
          ))}</tbody>
        </table></TableWrap>
      )}
    </div>
  );
}

function LockDrawer({ defaultClientId, onClose, onSaved }: { defaultClientId: string; onClose: () => void; onSaved: () => void }) {
  const clients = useClients();
  const [clientId, setClientId] = useState(defaultClientId);
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (clientId === '' && !window.confirm(t("Lock credit for ALL clients? No agreement can be activated until you release the lock."))) return;
    void run(() => api.createCreditHold({ clientId: clientId || null, reason: reason.trim() })).then((r) => r && onSaved());
  };
  return (
    <Drawer title={t("Emergency credit lock")} onClose={onClose}>
      <form onSubmit={submit}>
        <p className="muted">{t("While a lock is active, agreements for the client (or for all clients) cannot be activated. Every lock and release is recorded in the activity log.")}</p>
        <Field label={t("Client")}>
          <select value={clientId} onChange={(e) => setClientId(e.target.value)} autoFocus>
            <option value="">{t("All clients (organisation-wide)")}</option>
            {activeClients(clients).map((c) => <option key={c.clientId} value={c.clientId}>{c.name}</option>)}
          </select>
        </Field>
        <Field label={t("Reason")} hint={t("Visible to colleagues, e.g. Payment overdue > 60 days")}>
          <textarea required rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <ErrorText error={error} />
        <FormActions busy={busy} submitLabel={t("Lock credit")} onCancel={onClose} />
      </form>
    </Drawer>
  );
}

export function CreditControlView({ route, user }: { route: Route; user: UserContext }) {
  const { notify } = useShell();
  const show = route.params.get('show') ?? 'active';
  const lockFor = route.params.get('lock');
  const { data, error, reload } = useLoad(() => api.creditHolds(show === 'all'), [show]);
  const action = useAction();
  const canManage = user.role === 'admin' || user.isPlatformAdmin;
  const changed = (message: string) => {
    invalidateDirectory();
    window.dispatchEvent(new Event(CREDIT_HOLDS_CHANGED));
    notify(message);
    reload();
  };
  const release = (id: string, label: string) => {
    if (!window.confirm(tf("Release the credit lock for {name}?", { name: label }))) return;
    void action.run(() => api.releaseCreditHold(id)).then((r) => r && changed('Credit lock released'));
  };
  const holds = data ?? [];
  return (
    <ViewFrame
      title={t("Credit control")}
      subtitle={t("Emergency credit locks block agreement activation until they are released")}
      crumbs={[{ label: t("Symphony"), href: '#/symphony' }, { label: t("Credit control") }]}
      actions={canManage && <button className="primary danger-fill" onClick={() => navigate(withParams(route, { lock: '' }))}>{t("Lock credit…")}</button>}
    >
      <div className="list-toolbar">
        <FilterChips value={show} onChange={(v) => navigate(withParams(route, { show: v === 'active' ? null : v }))} chips={[{ value: 'active', label: t("Active locks") }, { value: 'all', label: t("Including released") }]} />
      </div>
      <ErrorText error={action.error} />
      {!data && <Loading error={error} />}
      {data && holds.length === 0 && <EmptyState title={show === 'all' ? t("No credit locks yet") : t("No active credit locks")}>{t("Credit is open for all clients.")}</EmptyState>}
      {holds.length > 0 && (
        <TableWrap><table className="grid">
          <thead><tr><th>{t("Applies to")}</th><th>{t("Reason")}</th><th>{t("Set")}</th><th>{t("Status")}</th><th /></tr></thead>
          <tbody>
            {holds.map((h) => {
              const label = h.clientName ?? 'all clients';
              return (
                <tr key={h.id}>
                  <td>{h.clientId ? <a href={`#/symphony/clients/${h.clientId}`}>{h.clientName}</a> : <strong>{t("All clients")}</strong>}</td>
                  <td>{h.reason}</td>
                  <td>{formatDateTime(h.createdAt)}<div className="muted small">{h.setByName ?? '—'}</div></td>
                  <td>
                    {h.active ? <StatusBadge status="not_compliant" label={t("Locked")} /> : <StatusBadge status="archived" label={t("Released")} />}
                    {h.releasedAt && <div className="muted small">{formatDateTime(h.releasedAt)} · {h.releasedByName ?? '—'}</div>}
                  </td>
                  <td>{h.active && canManage && <button className="link-button" disabled={action.busy} onClick={() => release(h.id, label)}>{t("Release")}</button>}</td>
                </tr>
              );
            })}
          </tbody>
        </table></TableWrap>
      )}
      <AgeingPanel />
      <ExposureTable />
      {lockFor !== null && canManage && (
        <LockDrawer defaultClientId={lockFor} onClose={() => navigate(withParams(route, { lock: null }))} onSaved={() => (navigate(withParams(route, { lock: null })), changed('Credit lock set'))} />
      )}
    </ViewFrame>
  );
}
