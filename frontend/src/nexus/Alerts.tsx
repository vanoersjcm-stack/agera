import { useEffect } from 'react';
import { type Alert, type AlertType, api } from '../api';
import { formatAmount } from '../format';
import { ALERT_TYPE, CATEGORY, COMPLIANCE, formatDateTime } from '../labels';
import { EmptyState, ViewFrame } from '../Layout';
import { navigate, type Route, withParams } from '../router';
import { FilterChips, Loading, useLoad, TableWrap } from '../ui';
import { useClientFilter } from '../clientFilter';
import { periodLabel } from './FinancialPlans';
import { t as tr, tf, locale } from '../i18n';

const POLL_MS = 60_000;

function describe(a: Alert): string {
  const d = a.details;
  switch (a.anomalyType) {
    case 'financial_variance':
      return `${CATEGORY[d.category as keyof typeof CATEGORY] ?? String(d.category)} ${periodLabel(String(d.periodCode))}: ${formatAmount(String(d.variance), String(d.currency ?? 'EUR'))} against plan`;
    case 'dsr_stagnation':
      return tf("No client activity in “{room}” since {when}", { room: String(d.roomName ?? tr("client room")), when: formatDateTime(a.observedAt) });
    case 'store_compliance':
      return `${String(d.storeName ?? d.storeCode ?? 'Store')}: ${COMPLIANCE[String(d.complianceStatus)] ?? String(d.complianceStatus ?? 'not compliant')}`;
  }
}

function openLink(a: Alert): { href: string; label: string } {
  switch (a.anomalyType) {
    case 'financial_variance':
      return { href: `#/nexus/financial-plans/${String(a.details.modelId)}`, label: tr("Open plan") };
    case 'dsr_stagnation':
      return { href: `#/nexus/client-rooms/${a.sourceId}?tab=engagement`, label: tr("Open client room") };
    case 'store_compliance':
      return { href: `#/retailpower/stores/${a.sourceId}`, label: tr("Open store") };
  }
}

/** Alerts are evaluated live by the database on every request and polled here. */
export function AlertsView({ route }: { route: Route }) {
  const type = route.params.get('type') ?? 'all';
  const clientFilter = useClientFilter();
  const { data, error, reload } = useLoad(() => api.alerts(clientFilter?.id), [clientFilter?.id]);
  useEffect(() => {
    const timer = window.setInterval(reload, POLL_MS);
    return () => window.clearInterval(timer);
  }, [reload]);
  const items = data?.anomalies ?? [];
  const count = (t: AlertType) => items.filter((a) => a.anomalyType === t).length;
  const filtered = items.filter((a) => type === 'all' || a.anomalyType === type);
  return (
    <ViewFrame title={tr("Alerts")} crumbs={[{ label: tr("Nexus"), href: '#/nexus' }, { label: tr("Alerts") }]}>
      <FilterChips
        value={type}
        onChange={(v) => navigate(withParams(route, { type: v === 'all' ? null : v }))}
        chips={[
          { value: 'all', label: tr("All alerts"), count: items.length },
          { value: 'financial_variance', label: ALERT_TYPE.financial_variance, count: count('financial_variance') },
          { value: 'dsr_stagnation', label: ALERT_TYPE.dsr_stagnation, count: count('dsr_stagnation') },
          { value: 'store_compliance', label: ALERT_TYPE.store_compliance, count: count('store_compliance') },
        ]}
      />
      {!data && <Loading error={error} />}
      {data && filtered.length === 0 && (
        <EmptyState title={tr("No open alerts")}>
          {tr("All approved plan lines are within 10% of plan, every active client room had client activity in the last 7 days, and no store report is flagged.")}</EmptyState>
      )}
      {filtered.length > 0 && (
        <TableWrap><table className="grid">
          <thead>
            <tr>
              <th>{tr("Alert")}</th>
              <th>{tr("What happened")}</th>
              <th>{tr("Since")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {filtered.map((a) => {
              const link = openLink(a);
              return (
                <tr key={`${a.anomalyType}:${a.sourceId}`}>
                  <td><span className="badge tone-bad">{ALERT_TYPE[a.anomalyType]}</span></td>
                  <td>{describe(a)}</td>
                  <td>{formatDateTime(a.observedAt)}</td>
                  <td><a className="button-link" href={link.href}>{link.label}</a></td>
                </tr>
              );
            })}
          </tbody>
        </table></TableWrap>
      )}
      {data && <p className="muted">{tr("Updated")} {new Date(data.generatedAt).toLocaleTimeString(locale())}  {tr("· refreshes every minute")}</p>}
    </ViewFrame>
  );
}
