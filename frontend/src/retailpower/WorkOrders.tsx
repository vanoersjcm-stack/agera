import { useState } from 'react';
import { useClientFilter } from '../clientFilter';
import { api, type WorkOrderStatus } from '../api';
import { useUsers, userName } from '../directory';
import { EditWorkOrderDrawer } from '../EditForms';
import { formatDate, formatDateTime, VISIT_STATUS, WORK_ORDER_PRIORITY, WORK_ORDER_STATUS } from '../labels';
import { EmptyState, ViewFrame } from '../Layout';
import { navigate, type Route, withParams } from '../router';
import { useShell } from '../shell';
import { DetailList, ErrorText, FilterChips, includesText, Loading, SearchInput, StatusBadge, Tabs, useAction, useLoad, TableWrap } from '../ui';
import { t, tf, live } from '../i18n';

/** Readable work-order number, e.g. WO-0007. */
export const workOrderNumber = (n: number | undefined) => (n ? `WO-${String(n).padStart(4, '0')}` : '—');

const SUITE_CRUMB = live(() => ({ label: t("RetailPower"), href: '#/retailpower' }));
const LIST_CRUMB = live(() => ({ label: t("Work orders"), href: '#/retailpower/work-orders' }));

/** Mirrors ALLOWED_TRANSITIONS in the backend; COMPLETED and CANCELLED are final. */
const NEXT: Record<WorkOrderStatus, { status: WorkOrderStatus; label: string }[]> = live(() => ({
  PENDING: [
    { status: 'IN_PROGRESS', label: t("Start") },
    { status: 'COMPLETED', label: t("Complete") },
    { status: 'CANCELLED', label: t("Cancel work order") },
  ],
  IN_PROGRESS: [
    { status: 'COMPLETED', label: t("Complete") },
    { status: 'PENDING', label: t("Back to pending") },
    { status: 'CANCELLED', label: t("Cancel work order") },
  ],
  COMPLETED: [],
  CANCELLED: [],
}));

export function WorkOrdersView({ route }: { route: Route }) {
  const { openNew } = useShell();
  const users = useUsers();
  const status = route.params.get('status') ?? 'open';
  const q = route.params.get('q') ?? '';
  const clientFilter = useClientFilter();
  const { data, error } = useLoad(() => api.workOrders(clientFilter?.id), [clientFilter?.id]);
  const visits = useLoad(() => api.visits());
  const stores = useLoad(() => api.stores());
  const items = data?.items ?? [];
  const planned = (woId: string) => (visits.data?.items ?? [])
    .filter((v) => v.workOrderId === woId && (v.status === 'PLANNED' || v.status === 'IN_PROGRESS'))
    .sort((a, b) => a.visitDate.localeCompare(b.visitDate))[0];
  const storeName = (id: string) => stores.data?.items.find((s) => s.id === id)?.name ?? '';
  const count = (s: WorkOrderStatus) => items.filter((w) => w.status === s).length;
  const filtered = items.filter(
    (w) =>
      (status === 'all' || (status === 'open' ? w.status === 'PENDING' || w.status === 'IN_PROGRESS' : w.status === status)) &&
      includesText([workOrderNumber(w.number), w.title, w.description, userName(users, w.assignedUserId, '')], q),
  );
  return (
    <ViewFrame
      title={t("Work orders")}
      crumbs={[SUITE_CRUMB, { label: t("Work orders") }]}
      actions={<button className="primary" onClick={() => openNew('work_order')}>{t("+ New work order")}</button>}
    >
      <div className="list-toolbar">
        <FilterChips
          value={status}
          onChange={(v) => navigate(withParams(route, { status: v === 'open' ? null : v }))}
          chips={[
            { value: 'open', label: t("Open"), count: count('PENDING') + count('IN_PROGRESS') },
            { value: 'PENDING', label: t("Pending"), count: count('PENDING') },
            { value: 'IN_PROGRESS', label: t("In progress"), count: count('IN_PROGRESS') },
            { value: 'COMPLETED', label: t("Completed"), count: count('COMPLETED') },
            { value: 'CANCELLED', label: t("Cancelled"), count: count('CANCELLED') },
            { value: 'all', label: t("All"), count: items.length },
          ]}
        />
        <SearchInput value={q} onChange={(v) => navigate(withParams(route, { q: v }))} placeholder={t("Filter by title or assignee")} />
      </div>
      {clientFilter && (
        <p className="muted">{tf("Showing work orders with a store visit for {name}. Work orders without a store visit have no client yet and are hidden while the filter is on.", { name: clientFilter.name })}</p>
      )}
      {!data && <Loading error={error} />}
      {data && filtered.length === 0 && (
        <EmptyState
          title={items.length === 0 && !clientFilter ? t("No work orders yet") : t("No work orders match this filter")}
          action={<button className="primary" onClick={() => openNew('work_order')}>{t("+ New work order")}</button>}
        >
          {items.length === 0 && !clientFilter ? t("Work orders are field tasks that you can assign to a colleague and link to store visits.") : t("Try another status or clear the filter.")}
        </EmptyState>
      )}
      {filtered.length > 0 && (
        <TableWrap><table className="grid clickable">
          <thead>
            <tr>
              <th>{t("No.")}</th>
              <th>{t("Title")}</th>
              <th>{t("Planned")}</th>
              <th>{t("Status")}</th>
              <th>{t("Assigned to")}</th>
              <th>{t("Last change")}</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((w) => (
              <tr key={w.id} onClick={() => navigate(`/retailpower/work-orders/${w.id}`)}>
                <td>{workOrderNumber(w.number)}</td>
                <td><a href={`#/retailpower/work-orders/${w.id}`}>{w.title}</a></td>
                <td>{((v) => (v ? <>{formatDateTime(v.visitDate)}<div className="small muted">{storeName(v.storeId)}</div></> : <span className="muted">{t("Not planned")}</span>))(planned(w.id))}</td>
                <td><StatusBadge status={w.status} label={WORK_ORDER_STATUS[w.status]} /></td>
                <td>{userName(users, w.assignedUserId, t("Not assigned"))}</td>
                <td>{formatDateTime(w.updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table></TableWrap>
      )}
    </ViewFrame>
  );
}

export function WorkOrderDossier({ id }: { id: string }) {
  const { openNew, notify } = useShell();
  const users = useUsers();
  const [tab, setTab] = useState('details');
  const [editing, setEditing] = useState(false);
  const order = useLoad(() => api.workOrder(id), [id]);
  const logs = useLoad(() => api.workOrderLogs(id), [id]);
  const visits = useLoad(() => api.visits(), [id]);
  const stores = useLoad(() => api.stores(), []);
  const action = useAction();
  const w = order.data;
  if (!w) {
    return (
      <ViewFrame title={t("Work order")} crumbs={[SUITE_CRUMB, LIST_CRUMB, { label: t("Loading…") }]}>
        <Loading error={order.error} />
      </ViewFrame>
    );
  }
  const final = NEXT[w.status].length === 0;
  const linked = (visits.data?.items ?? []).filter((v) => v.workOrderId === id);
  const storeName = (storeId: string) => stores.data?.items.find((s) => s.id === storeId)?.name ?? 'Store';
  const refresh = () => (order.reload(), logs.reload());
  const setStatus = (status: WorkOrderStatus, label: string) =>
    void action.run(() => api.setWorkOrderStatus(id, status)).then((r) => r && (notify(tf("Work order: {status}", { status: label.toLowerCase() })), refresh()));
  const assign = (userId: string) =>
    void action.run(() => api.assignWorkOrder(id, userId || null)).then((r) => r && (notify(userId ? tf("Assigned to {name}", { name: userName(users, userId) }) : t("Unassigned")), refresh()));

  return (
    <ViewFrame
      title={`${workOrderNumber(w.number)} · ${w.title}`}
      subtitle={
        <>
          <StatusBadge status={w.status} label={WORK_ORDER_STATUS[w.status]} />
          {w.priority !== 'normal' && <StatusBadge status={`priority_${w.priority}`} label={tf("{level} priority", { level: WORK_ORDER_PRIORITY[w.priority] })} />}
        </>
      }
      crumbs={[SUITE_CRUMB, LIST_CRUMB, { label: w.title }]}
      actions={
        <>
          <button className="secondary" onClick={() => setEditing(true)}>{t("Edit")}</button>
          <label className="inline-field">
            {t("Assigned to")}<select value={w.assignedUserId ?? ''} disabled={final || action.busy} onChange={(e) => assign(e.target.value)}>
              <option value="">{t("Not assigned")}</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>{u.name}</option>
              ))}
            </select>
          </label>
          {NEXT[w.status].map((n) => (
            <button key={n.status} className={n.status === 'CANCELLED' ? 'secondary danger' : n.status === 'PENDING' ? 'secondary' : 'primary'} disabled={action.busy} onClick={() => setStatus(n.status, n.label)}>
              {n.label}
            </button>
          ))}
        </>
      }
    >
      <ErrorText error={action.error} />
      <Tabs
        tabs={[
          { id: 'details', label: t("Details") },
          { id: 'history', label: `${t("History")} (${logs.data?.length ?? '…'})` },
          { id: 'visits', label: `${t("Store visits")} (${visits.data ? linked.length : '…'})` },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'details' && (
        <DetailList
          items={[
            ['Description', w.description || <span className="muted">{t("No description")}</span>],
            ['Priority', WORK_ORDER_PRIORITY[w.priority] ?? w.priority],
            ['Assigned to', userName(users, w.assignedUserId, 'Not assigned')],
            ['Created', formatDateTime(w.createdAt)],
            ['Last change', formatDateTime(w.updatedAt)],
            ['Completed', w.completedAt ? formatDateTime(w.completedAt) : '—'],
          ]}
        />
      )}
      {tab === 'history' && (
        <>
          {!logs.data && <Loading error={logs.error} />}
          <ol className="timeline">
            {logs.data?.map((l) => (
              <li key={l.id}>
                <time>{formatDateTime(l.createdAt)}</time>
                <span>
                  {l.previousStatus ? `${WORK_ORDER_STATUS[l.previousStatus]} → ${WORK_ORDER_STATUS[l.newStatus]}` : tf("Created as {status}", { status: WORK_ORDER_STATUS[l.newStatus] })}
                </span>
                <span className="muted">{t("by")} {userName(users, l.changedByUserId)}</span>
              </li>
            ))}
          </ol>
        </>
      )}
      {tab === 'visits' && (
        <>
          {!final && (
            <div className="section-actions">
              <button className="primary" onClick={() => openNew('store_visit', { workOrderId: id })}>{t("+ Plan store visit")}</button>
            </div>
          )}
          {visits.data && linked.length === 0 && <p className="muted">{t("No store visits linked to this work order yet.")}</p>}
          {linked.length > 0 && (
            <TableWrap><table className="grid clickable">
              <thead>
                <tr>
                  <th>{t("Store")}</th>
                  <th>{t("Date")}</th>
                  <th>{t("Status")}</th>
                  <th>{t("Field representative")}</th>
                </tr>
              </thead>
              <tbody>
                {linked.map((v) => (
                  <tr key={v.id} onClick={() => navigate(`/retailpower/store-visits/${v.id}`)}>
                    <td><a href={`#/retailpower/store-visits/${v.id}`}>{storeName(v.storeId)}</a></td>
                    <td>{formatDate(v.visitDate)}</td>
                    <td><StatusBadge status={v.status} label={VISIT_STATUS[v.status]} /></td>
                    <td>{userName(users, v.fieldRepId)}</td>
                  </tr>
                ))}
              </tbody>
            </table></TableWrap>
          )}
        </>
      )}
      {editing && (
        <EditWorkOrderDrawer record={w} onClose={() => setEditing(false)} onSaved={() => (setEditing(false), notify(t("Work order updated")), refresh())} />
      )}
    </ViewFrame>
  );
}
