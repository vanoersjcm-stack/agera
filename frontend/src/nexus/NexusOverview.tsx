import { api } from '../api';
import { formatAmount } from '../format';
import { ViewFrame } from '../Layout';
import { useShell } from '../shell';
import { Loading, useLoad } from '../ui';
import { matchesClient, useClientFilter } from '../clientFilter';
import { scopedSummary } from './ClientRooms';
import { t as tr, tf } from '../i18n';

function Tile({ href, value, label, tone, extra }: { href: string; value: string; label: string; tone?: string; extra?: string }) {
  return (
    <a className={`tile ${tone ?? ''}`} href={href}>
      <strong>{value}</strong>
      <span>{label}</span>
      {extra && <small className="muted">{extra}</small>}
    </a>
  );
}

export function NexusOverview() {
  const { openNew } = useShell();
  const clientFilter = useClientFilter();
  const pnl = useLoad(() => api.pnl({ clientId: clientFilter?.id }), [clientFilter?.id]);
  const rooms = useLoad(() => api.rooms());
  const agreements = useLoad(() => api.agreements());
  const engagement = useLoad(() => api.engagement());
  const alerts = useLoad(() => api.alerts(clientFilter?.id), [clientFilter?.id]);
  const year = new Date().getFullYear();
  const invoices = useLoad(() => api.invoices({ clientId: clientFilter?.id }), [clientFilter?.id]);
  // Same rule as the Prognosis actuals: issued, paid or credited invoices of this year, credit notes deducted, excl. VAT.
  const invoiced = invoices.data
    ?.filter((i) => ['issued', 'paid', 'credited'].includes(i.status) && i.issueDate.startsWith(String(year)))
    .reduce((s, i) => s + (i.kind === 'credit_note' ? -1 : 1) * Number(i.amountExclVat), 0);
  const error = pnl.error ?? rooms.error ?? agreements.error ?? alerts.error;
  const revenue = pnl.data?.totals.find((t) => t.category === 'revenue');
  const scopedRooms = rooms.data?.filter((r) => matchesClient(clientFilter, r.clientId));
  const activeRooms = scopedRooms?.filter((r) => r.status === 'active').length;
  const awaiting = agreements.data?.filter((a) => matchesClient(clientFilter, a.clientId) && a.status === 'pending_approval').length;
  const contacts = engagement.data && scopedRooms ? scopedSummary(engagement.data, clientFilter ? new Set(scopedRooms.map((r) => r.id)) : null).stakeholders : undefined;
  // Nexus is commercial: cost deviations and store compliance are left to Symphony and RetailPower.
  const alertCount = alerts.data?.anomalies.filter((a) => a.anomalyType === 'dsr_stagnation' || (a.anomalyType === 'financial_variance' && ['revenue', 'license_fee'].includes(String(a.details.category)))).length;
  return (
    <ViewFrame
      title={tr("Nexus overview")}
      crumbs={[{ label: tr("Nexus") }]}
      actions={
        <>
          <button className="secondary" onClick={() => openNew('client_room')}>{tr("+ New client room")}</button>
          <button className="primary" onClick={() => openNew('agreement')}>{tr("+ New agreement")}</button>
        </>
      }
    >
      {error && <Loading error={error} />}
      <div className="tiles">
        <Tile href="#/symphony/profit-loss" value={revenue ? formatAmount(revenue.projected, revenue.currency) : '—'} label={tr("Planned revenue (approved plans)")}
          extra={invoiced === undefined ? undefined : tf("Invoiced to date ({year}): {amount}", { year: String(year), amount: formatAmount(invoiced.toFixed(2), revenue?.currency ?? 'EUR') })} />
        <Tile href="#/nexus/agreements?status=pending_approval" value={awaiting === undefined ? '—' : String(awaiting)} label={tr("Agreements awaiting approval")} tone={awaiting ? 'warn' : undefined} />
        <Tile href="#/nexus/client-rooms" value={activeRooms === undefined ? '—' : String(activeRooms)} label={tr("Active client rooms")} />
        <Tile href="#/nexus/client-rooms" value={contacts === undefined ? '—' : String(contacts)} label={`Client contacts active (last ${engagement.data?.windowDays ?? 30} days)`} />
        <Tile href="#/symphony/alerts" value={alertCount === undefined ? '—' : String(alertCount)} label={tr("Open commercial alerts")} tone={alertCount ? 'bad' : undefined} />
      </div>
    </ViewFrame>
  );
}
