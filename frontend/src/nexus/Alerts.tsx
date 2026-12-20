import { useEffect } from 'react';
import { type Alert, api, type PlanDeviation } from '../api';
import { formatAmount, formatNumber } from '../format';
import { CATEGORY, COMPLIANCE, formatDateTime } from '../labels';
import { EmptyState, ViewFrame } from '../Layout';
import { navigate, type Route, withParams } from '../router';
import { FilterChips, includesText, Loading, SearchInput, useLoad, TableWrap } from '../ui';
import { useClientFilter } from '../clientFilter';
import { useClients } from '../directory';
import { userContext } from '../context';
import { periodLabel } from './FinancialPlans';
import { t as tr, tf, locale } from '../i18n';

const POLL_MS = 60_000;

type Bucket = 'dev_0_10' | 'dev_10_25' | 'dev_25' | 'dsr_stagnation' | 'store_compliance';

interface Row {
  key: string;
  bucket: Bucket;
  subject: string;
  what: string;
  planned: string | null;
  actual: string | null;
  deviation: string | null;
  since: string;
  href: string;
  linkLabel: string;
}

const bucketOf = (pct: number): Bucket => (pct <= 10 ? 'dev_0_10' : pct <= 25 ? 'dev_10_25' : 'dev_25');

const BUCKET_LABEL = (): Record<Bucket, string> => ({
  dev_0_10: tr("Plan deviation 0–10%"),
  dev_10_25: tr("Plan deviation 10–25%"),
  dev_25: tr("Plan deviation 25%+"),
  dsr_stagnation: tr("Client room inactive 7+ days"),
  store_compliance: tr("Store not compliant"),
});

const TONE: Record<Bucket, string> = { dev_0_10: 'tone-warn', dev_10_25: 'tone-bad', dev_25: 'tone-bad', dsr_stagnation: 'tone-warn', store_compliance: 'tone-bad' };

function deviationRow(d: PlanDeviation): Row {
  const revenue = d.category === 'revenue' || d.category === 'license_fee';
  return {
    key: `dev:${d.lineId}`,
    bucket: bucketOf(d.deviationPercent),
    subject: d.clientName ?? d.modelName,
    what: `${CATEGORY[d.category]} ${periodLabel(d.periodCode)} · ${d.modelName}`,
    planned: formatAmount(d.planned, d.currency),
    actual: formatAmount(d.actual, d.currency),
    deviation: tf(revenue ? "{pct}% below plan" : "{pct}% over budget", { pct: formatNumber(d.deviationPercent, 1) }),
    since: d.observedAt,
    href: `#/symphony/financial-plans/${d.modelId}`,
    linkLabel: tr("Open plan"),
  };
}

function anomalyRow(a: Alert, clientName: (id: unknown) => string | undefined): Row | null {
  const d = a.details;
  if (a.anomalyType === 'dsr_stagnation') {
    return {
      key: `dsr:${a.sourceId}`, bucket: 'dsr_stagnation', subject: clientName(d.clientId) ?? String(d.roomName ?? ''),
      what: tf("No client activity in “{room}” since {when}", { room: String(d.roomName ?? tr("client room")), when: formatDateTime(a.observedAt) }),
      planned: null, actual: null, deviation: d.daysInactive !== undefined ? tf("{n} days inactive", { n: String(d.daysInactive) }) : null,
      since: a.observedAt, href: `#/nexus/client-rooms/${a.sourceId}?tab=engagement`, linkLabel: tr("Open client room"),
    };
  }
  if (a.anomalyType === 'store_compliance') {
    return {
      key: `store:${a.sourceId}`, bucket: 'store_compliance', subject: String(d.storeName ?? d.storeCode ?? tr("Store")),
      what: COMPLIANCE[String(d.complianceStatus)] ?? String(d.complianceStatus ?? tr("not compliant")),
      planned: null, actual: null, deviation: null, since: a.observedAt, href: `#/retailpower/stores/${a.sourceId}`, linkLabel: tr("Open store"),
    };
  }
  return null; // plan deviations come from the deviations list, with every bucket
}

/** Alerts are evaluated live by the database on every request and polled here. */
export function AlertsView({ route }: { route: Route }) {
  const type = route.params.get('type') ?? 'all';
  const q = route.params.get('q') ?? '';
  const clientFilter = useClientFilter();
  const clients = useClients();
  const role = userContext().jobRole;
  const seesPlans = role === null || role === 'PLATFORM_ADMIN' || role === 'HQ_ADMIN' || role === 'ACCOUNT_MANAGER';
  const { data, error, reload } = useLoad(() => api.alerts(clientFilter?.id), [clientFilter?.id]);
  const deviations = useLoad(() => (seesPlans ? api.planDeviations() : Promise.resolve([] as PlanDeviation[])));
  useEffect(() => {
    const timer = window.setInterval(() => (reload(), deviations.reload()), POLL_MS);
    return () => window.clearInterval(timer);
  }, [reload, deviations.reload]);
  const clientName = (id: unknown) => clients.find((c) => c.clientId === id)?.name;
  const rows: Row[] = [
    ...(deviations.data ?? []).filter((d) => !clientFilter || d.clientId === clientFilter.id).map(deviationRow),
    ...(data?.anomalies ?? []).map((a) => anomalyRow(a, clientName)).filter((r): r is Row => r !== null),
  ];
  const count = (b: Bucket) => rows.filter((r) => r.bucket === b).length;
  const inType = (r: Row) => type === 'all' || r.bucket === type || (type === 'financial_variance' && (r.bucket === 'dev_10_25' || r.bucket === 'dev_25'));
  const filtered = rows.filter((r) => inType(r) && includesText([r.subject, r.what], q));
  const labels = BUCKET_LABEL();
  return (
    <ViewFrame title={tr("Alerts")} crumbs={[{ label: tr("Symphony"), href: '#/symphony' }, { label: tr("Issues & Alerts") }, { label: tr("Alerts") }]}>
      <div className="list-toolbar">
        <FilterChips
          value={type}
          onChange={(v) => navigate(withParams(route, { type: v === 'all' ? null : v }))}
          chips={[
            { value: 'all', label: tr("All alerts"), count: rows.length },
            ...(['dev_0_10', 'dev_10_25', 'dev_25', 'dsr_stagnation', 'store_compliance'] as Bucket[]).map((b) => ({ value: b, label: labels[b], count: count(b) })),
          ]}
        />
        <SearchInput value={q} onChange={(v) => navigate(withParams(route, { q: v }))} placeholder={tr("Filter by client, store or plan")} />
      </div>
      {(!data || !deviations.data) && <Loading error={error ?? deviations.error} />}
      {data && deviations.data && filtered.length === 0 && (
        <EmptyState title={tr("No open alerts")}>
          {tr("No approved plan line is behind plan, every active client room had client activity in the last 7 days, and no store report is flagged.")}</EmptyState>
      )}
      {filtered.length > 0 && (
        <TableWrap><table className="grid">
          <thead>
            <tr>
              <th>{tr("Alert")}</th>
              <th>{tr("Client / store")}</th>
              <th>{tr("What happened")}</th>
              <th className="num">{tr("Planned")}</th>
              <th className="num">{tr("Actual")}</th>
              <th>{tr("Deviation")}</th>
              <th>{tr("Since")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {filtered.map((r) => (
              <tr key={r.key}>
                <td><span className={`badge ${TONE[r.bucket]}`}>{labels[r.bucket]}</span></td>
                <td>{r.subject || '—'}</td>
                <td>{r.what}</td>
                <td className="num">{r.planned ?? '—'}</td>
                <td className="num">{r.actual ?? '—'}</td>
                <td>{r.deviation ?? '—'}</td>
                <td>{formatDateTime(r.since)}</td>
                <td><a className="button-link" href={r.href}>{r.linkLabel}</a></td>
              </tr>
            ))}
          </tbody>
        </table></TableWrap>
      )}
      {data && <p className="muted">{tr("Updated")} {new Date(data.generatedAt).toLocaleTimeString(locale())}  {tr("· refreshes every minute")}</p>}
    </ViewFrame>
  );
}
