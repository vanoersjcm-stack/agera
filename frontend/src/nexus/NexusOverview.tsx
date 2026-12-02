import { api } from '../api';
import { formatAmount } from '../format';
import { ViewFrame } from '../Layout';
import { useShell } from '../shell';
import { Loading, useLoad } from '../ui';
import { matchesClient, useClientFilter } from '../clientFilter';
import { scopedSummary } from './ClientRooms';
import { t as tr } from '../i18n';

function Tile({ href, value, label, tone }: { href: string; value: string; label: string; tone?: string }) {
  return (
    <a className={`tile ${tone ?? ''}`} href={href}>
      <strong>{value}</strong>
      <span>{label}</span>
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
  const error = pnl.error ?? rooms.error ?? agreements.error ?? alerts.error;
  const revenue = pnl.data?.totals.find((t) => t.category === 'revenue');
  const scopedRooms = rooms.data?.filter((r) => matchesClient(clientFilter, r.clientId));
  const activeRooms = scopedRooms?.filter((r) => r.status === 'active').length;
  const awaiting = agreements.data?.filter((a) => matchesClient(clientFilter, a.clientId) && a.status === 'pending_approval').length;
  const contacts = engagement.data && scopedRooms ? scopedSummary(engagement.data, clientFilter ? new Set(scopedRooms.map((r) => r.id)) : null).stakeholders : undefined;
  const alertCount = alerts.data?.anomalies.length;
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
        <Tile href="#/symphony/profit-loss" value={revenue ? formatAmount(revenue.projected, revenue.currency) : '—'} label={tr("Planned revenue (approved plans)")} />
        <Tile href="#/nexus/agreements?status=pending_approval" value={awaiting === undefined ? '—' : String(awaiting)} label={tr("Agreements awaiting approval")} tone={awaiting ? 'warn' : undefined} />
        <Tile href="#/nexus/client-rooms" value={activeRooms === undefined ? '—' : String(activeRooms)} label={tr("Active client rooms")} />
        <Tile href="#/nexus/client-rooms" value={contacts === undefined ? '—' : String(contacts)} label={`Client contacts active (last ${engagement.data?.windowDays ?? 30} days)`} />
        <Tile href="#/nexus/alerts" value={alertCount === undefined ? '—' : String(alertCount)} label={tr("Open alerts")} tone={alertCount ? 'bad' : undefined} />
      </div>
    </ViewFrame>
  );
}
