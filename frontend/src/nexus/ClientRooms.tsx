import { matchesClient, useClientFilter } from '../clientFilter';
import { PortalSurveyCards } from './Surveys';
import { type FormEvent, useState } from 'react';
import { api, type EngagementStatus, type Milestone, type MilestoneOwnerSide, type RoomEngagement, type RoomStatus } from '../api';
import { clientName, useClients } from '../directory';
import { ACTIVITY_TYPE, AGREEMENT_STATUS, ENGAGEMENT_STATUS, formatDate, formatDateTime, ROOM_STATUS } from '../labels';
import { EmptyState, ViewFrame } from '../Layout';
import { navigate, type Route, withParams } from '../router';
import { useShell } from '../shell';
import { userContext } from '../context';
import { readOnlySuite } from '../suites';
import { RoomActivityPanel, useRecordOpened } from './RoomActivity';
import { RoomDocumentsPanel } from './Documents';
import { DetailList, ErrorText, FilterChips, includesText, Loading, SearchInput, StatusBadge, Tabs, useAction, useLoad, TableWrap } from '../ui';
import { t as tr, tf } from '../i18n';
import { ProductName } from '../ProductInfo';
import { money } from './Clients';
import { BILLING_FREQUENCY } from './Commercial';

function crumbs(external: boolean) {
  return external
    ? { suite: { label: tr("Client portal"), href: '#/portal' }, list: { label: tr("My client rooms"), href: '#/portal/rooms' } }
    : { suite: { label: tr("Nexus"), href: '#/nexus' }, list: { label: tr("Client rooms"), href: '#/nexus/client-rooms' } };
}

/** The engagement summary over the given rooms only (e.g. those of the filtered client). */
export function scopedSummary(status: EngagementStatus, roomIds: Set<string> | null): EngagementStatus['summary'] {
  if (!roomIds) return status.summary;
  const rooms = status.dsrs.filter((d) => roomIds.has(d.dsrId));
  const people = rooms.flatMap((d) => d.stakeholders);
  const count = (s: string) => people.filter((p) => p.status === s).length;
  return { activeDsrs: rooms.length, stakeholders: people.length, accepted: count('accepted'), rejected: count('rejected'), pending: count('engaged') };
}

export function EngagementSummary({ status, roomIds = null }: { status: EngagementStatus; roomIds?: Set<string> | null }) {
  const summary = scopedSummary(status, roomIds);
  return (
    <div className="kpis">
      <div><strong>{summary.stakeholders}</strong>  {tr("client contacts active (last")} {status.windowDays}  {tr("days)")}</div>
      <div className="good"><strong>{summary.accepted}</strong>  {tr("accepted terms")}</div>
      <div><strong>{summary.pending}</strong>  {tr("still deciding")}</div>
      <div className="bad"><strong>{summary.rejected}</strong>  {tr("rejected terms")}</div>
    </div>
  );
}

function EngagementTable({ room }: { room: RoomEngagement }) {
  return (
    <TableWrap><table className="grid">
      <thead>
        <tr>
          <th>{tr("Client contact")}</th>
          <th>{tr("Status")}</th>
          <th className="num">{tr("Actions")}</th>
          <th>{tr("Last action")}</th>
        </tr>
      </thead>
      <tbody>
        {room.stakeholders.map((s) => (
          <tr key={s.email}>
            <td>{s.email}</td>
            <td><StatusBadge status={s.status} label={ENGAGEMENT_STATUS[s.status] ?? s.status} /></td>
            <td className="num">{s.activityCount}</td>
            <td>{ACTIVITY_TYPE[s.lastActivityType] ?? s.lastActivityType} · {formatDateTime(s.lastActivityAt)}</td>
          </tr>
        ))}
      </tbody>
    </table></TableWrap>
  );
}

export function ClientRoomsView({ route, external }: { route: Route; external: boolean }) {
  const { openNew } = useShell();
  const clients = useClients(!external);
  const status = route.params.get('status') ?? (external ? 'all' : 'active');
  const q = route.params.get('q') ?? '';
  const rooms = useLoad(() => api.rooms());
  const engagement = useLoad(() => api.engagement());
  const c = crumbs(external);
  const base = external ? '/portal/rooms' : '/nexus/client-rooms';
  const items = rooms.data ?? [];
  const lastActivity = (id: string) => engagement.data?.dsrs.find((d) => d.dsrId === id);
  const clientFilter = useClientFilter();
  const scoped = items.filter((x) => matchesClient(clientFilter, x.clientId));
  const count = (s: RoomStatus) => scoped.filter((r) => r.status === s).length;
  const filtered = scoped.filter((r) => (status === 'all' || r.status === status) && includesText([r.roomName, external ? '' : clientName(clients, r.clientId)], q));
  return (
    <ViewFrame
      title={external ? tr("My client rooms") : tr("Client rooms")}
      crumbs={[c.suite, { label: c.list.label }]}
      actions={!external && <button className="primary" onClick={() => openNew('client_room')}>{tr("+ New client room")}</button>}
    >
      {!external && engagement.data && <EngagementSummary status={engagement.data} roomIds={clientFilter ? new Set(scoped.map((r) => r.id)) : null} />}
      <div className="list-toolbar">
        {!external && (
          <FilterChips
            value={status}
            onChange={(v) => navigate(withParams(route, { status: v === 'active' ? null : v }))}
            chips={[
              { value: 'active', label: tr("Active"), count: count('active') },
              { value: 'archived', label: tr("Archived"), count: count('archived') },
              { value: 'all', label: tr("All"), count: scoped.length },
            ]}
          />
        )}
        <SearchInput value={q} onChange={(v) => navigate(withParams(route, { q: v }))} placeholder={external ? tr("Filter by room name") : tr("Filter by room or client")} />
      </div>
      {!rooms.data && <Loading error={rooms.error} />}
      {rooms.data && filtered.length === 0 && (
        <EmptyState
          title={items.length === 0 ? (external ? tr("No client rooms shared with you yet") : tr("No client rooms yet")) : tr("No client rooms match this filter")}
          action={!external && <button className="primary" onClick={() => openNew('client_room')}>{tr("+ New client room")}</button>}
        >
          {items.length === 0 && (external ? tr("As soon as Agera opens a room for your organisation, it appears here.") : tr("A client room is an online space for one client deal; Nexus tracks what client contacts do in it."))}
        </EmptyState>
      )}
      {filtered.length > 0 && (
        <TableWrap><table className="grid clickable">
          <thead>
            <tr>
              <th>{tr("Room")}</th>
              {!external && <th>{tr("Client")}</th>}
              <th>{tr("Status")}</th>
              <th>{tr("Opened")}</th>
              <th>{tr("Last client activity")}</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((r) => {
              const e = lastActivity(r.id);
              return (
                <tr key={r.id} onClick={() => navigate(`${base}/${r.id}`)}>
                  <td><a href={`#${base}/${r.id}`}>{r.roomName}</a></td>
                  {!external && <td>{clientName(clients, r.clientId)}</td>}
                  <td><StatusBadge status={r.status} label={ROOM_STATUS[r.status]} /></td>
                  <td>{formatDate(r.createdAt)}</td>
                  <td>{e ? formatDateTime(e.lastActivityAt) : <span className="muted">{tr("None yet")}</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table></TableWrap>
      )}
    </ViewFrame>
  );
}

const SIDE_LABEL = (side: MilestoneOwnerSide, external: boolean) =>
  side === 'both' ? tr("Both parties") : side === 'client' ? (external ? tr("Your team") : tr("Client")) : tr("Agera team");

function dateRange(m: Pick<Milestone, 'startDate' | 'dueDate'>): string {
  if (m.startDate && m.dueDate && m.startDate !== m.dueDate) return `${formatDate(m.startDate)} – ${formatDate(m.dueDate)}`;
  if (m.dueDate) return tf("Due {date}", { date: formatDate(m.dueDate) });
  if (m.startDate) return tf("From {date}", { date: formatDate(m.startDate) });
  return tr("No date");
}

interface StepDraft { title: string; ownerSide: MilestoneOwnerSide; startDate: string; dueDate: string }

function StepFields({ draft, onChange, isNew }: { draft: StepDraft; onChange: (d: StepDraft) => void; isNew: boolean }) {
  const today = new Date().toLocaleDateString('sv-SE');
  return (
    <>
      <input required maxLength={200} placeholder={tr("New step, e.g. Legal review of the agreement")} aria-label={tr("Step")} value={draft.title} onChange={(e) => onChange({ ...draft, title: e.target.value })} />
      <select aria-label={tr("Action by")} value={draft.ownerSide} onChange={(e) => onChange({ ...draft, ownerSide: e.target.value as MilestoneOwnerSide })}>
        <option value="internal">{tr("Agera team")}</option>
        <option value="client">{tr("Client")}</option>
        <option value="both">{tr("Both parties")}</option>
      </select>
      <label className="small">{tr("Start")} <input type="date" aria-label={tr("Start date")} value={draft.startDate} max={draft.dueDate || undefined} onChange={(e) => onChange({ ...draft, startDate: e.target.value })} /></label>
      <label className="small">{tr("End")} <input type="date" min={isNew ? (draft.startDate > today ? draft.startDate : today) : draft.startDate || undefined} aria-label={tr("End date")} value={draft.dueDate} onChange={(e) => onChange({ ...draft, dueDate: e.target.value })} /></label>
    </>
  );
}

/** Mutual action plan: steps for the Agera team, the client or both; client contacts tick off their own and shared steps. */
function ActionPlanPanel({ roomId, external, active }: { roomId: string; external: boolean; active: boolean }) {
  const { notify } = useShell();
  const { data, error, reload } = useLoad(() => api.milestones(roomId), [roomId]);
  const empty: StepDraft = { title: '', ownerSide: 'internal', startDate: '', dueDate: '' };
  const [form, setForm] = useState<StepDraft>(empty);
  const [editing, setEditing] = useState<{ id: string; draft: StepDraft } | null>(null);
  const action = useAction();
  const steps = data ?? [];
  const done = steps.filter((m) => m.completed).length;
  const viewOnly = !external && readOnlySuite('nexus', userContext());
  const canTick = (m: Milestone) => active && !viewOnly && (!external || m.ownerSide !== 'internal');
  const toggle = (m: Milestone) =>
    void action.run(() => api.updateMilestone(roomId, m.id, { completed: !m.completed })).then((r) => r && (notify(r.completed ? tr("Step completed") : tr("Step reopened")), reload()));
  const add = (e: FormEvent) => {
    e.preventDefault();
    void action
      .run(() => api.addMilestone(roomId, { title: form.title.trim(), ownerSide: form.ownerSide, startDate: form.startDate || null, dueDate: form.dueDate || null }))
      .then((r) => r && (setForm({ ...empty, ownerSide: form.ownerSide }), notify(tr("Step added")), reload()));
  };
  const save = (e: FormEvent, m: Milestone, d: StepDraft) => {
    e.preventDefault();
    const changes: Parameters<typeof api.updateMilestone>[2] = {};
    if (d.title.trim() !== m.title) changes.title = d.title.trim();
    if (d.ownerSide !== m.ownerSide) changes.ownerSide = d.ownerSide;
    if ((d.startDate || null) !== m.startDate) changes.startDate = d.startDate || null;
    if ((d.dueDate || null) !== m.dueDate) changes.dueDate = d.dueDate || null;
    if (Object.keys(changes).length === 0) return setEditing(null);
    void action.run(() => api.updateMilestone(roomId, m.id, changes)).then((r) => r && (setEditing(null), notify(tr("Step updated")), reload()));
  };
  const remove = (m: Milestone) => {
    if (!window.confirm(tf("Remove the step “{title}”?", { title: m.title }))) return;
    void action.run(() => api.deleteMilestone(roomId, m.id)).then((r) => r !== undefined && reload());
  };
  const canEdit = !external && !viewOnly && active;
  return (
    <div className="card-panel">
      <h2>{tr("Action plan")}</h2>
      <p className="muted">
        {external
          ? tr("The steps agreed with Agera, oldest first. Tick off the steps marked “Your team” or “Both parties” when they are done.")
          : tr("Steps agreed with the client, oldest first. The client sees this plan in their portal and ticks off their own and shared steps.")}
      </p>
      {!data && <Loading error={error} />}
      {data && steps.length === 0 && <p className="muted">{tr("No steps yet.")}</p>}
      {steps.length > 0 && (
        <>
          <div className="plan-progress" role="progressbar" aria-valuenow={done} aria-valuemax={steps.length} aria-label={`${done} of ${steps.length} steps done`}>
            <div style={{ width: `${(done / steps.length) * 100}%` }} />
          </div>
          <ul className="plan-list">
            {steps.map((m) =>
              editing?.id === m.id ? (
                <li key={m.id} className="plan-item">
                  <form className="plan-edit" onSubmit={(e) => save(e, m, editing.draft)}>
                    <StepFields draft={editing.draft} onChange={(d) => setEditing({ id: m.id, draft: d })} isNew={false} />
                    <button className="primary" disabled={action.busy}>{tr("Save")}</button>
                    <button type="button" className="link-button" onClick={() => setEditing(null)}>{tr("Cancel")}</button>
                  </form>
                </li>
              ) : (
                <li key={m.id} className={`plan-item${m.completed ? ' done' : ''}`}>
                  <input type="checkbox" checked={m.completed} disabled={!canTick(m) || action.busy} onChange={() => toggle(m)} aria-label={`Done: ${m.title}`} />
                  <span className="plan-title">
                    {m.title}
                    <div className="muted small">
                      {dateRange(m)}
                      {m.completed && m.completedAt ? ` · ${m.completedByName ? tf("done {when} by {name}", { when: formatDateTime(m.completedAt), name: m.completedByName }) : tf("done {when}", { when: formatDateTime(m.completedAt) })}` : ''}
                    </div>
                  </span>
                  <span className={`plan-side ${m.ownerSide}`}>{SIDE_LABEL(m.ownerSide, external)}</span>
                  {canEdit && (
                    <button className="link-button" disabled={action.busy} onClick={() => setEditing({ id: m.id, draft: { title: m.title, ownerSide: m.ownerSide, startDate: m.startDate ?? '', dueDate: m.dueDate ?? '' } })}>
                      {tr("Edit")}
                    </button>
                  )}
                  {!external && !viewOnly && <button className="link-button danger" disabled={action.busy} onClick={() => remove(m)}>{tr("Remove")}</button>}
                </li>
              ),
            )}
          </ul>
        </>
      )}
      <ErrorText error={action.error} />
      {canEdit && (
        <form className="inline-form" onSubmit={add}>
          <StepFields draft={form} onChange={setForm} isNew />
          <button className="primary" disabled={action.busy}>{tr("Add step")}</button>
        </form>
      )}
      {!external && (
        <p className="callout small">
          <strong>{tr("Handover to RetailPower")}:</strong>{' '}
          {tr("this action plan does not start field work by itself. When the agreement is signed, open the deal in the Deal pipeline and choose “Hand over to operations”. The HQ coordinator you choose gets a notification and the onboarding checklist, and plans the work orders and store visits in RetailPower.")}{' '}
          <a href="#/nexus/pipeline">{tr("Open the Deal pipeline")}</a>
        </p>
      )}
    </div>
  );
}

/** Products and prices offered to this client, with the 3-point explanation per product to copy into proposals. */
function RoomProductsPanel({ clientId }: { clientId: string }) {
  const lists = useLoad(async () => {
    const all = (await api.priceLists(clientId)).filter((l) => l.active);
    const own = all.filter((l) => l.clientId === clientId);
    return Promise.all((own.length ? own : all.filter((l) => !l.clientId)).map((l) => api.priceList(l.id)));
  }, [clientId]);
  if (!lists.data) return <Loading error={lists.error} />;
  if (lists.data.length === 0) return <EmptyState title={tr("No active price list")}>{tr("Add a price list for this client under Products & Prices › Price lists.")}</EmptyState>;
  const general = lists.data.every((l) => !l.clientId);
  return (
    <div className="card-panel">
      <h2>{tr("Products & Prices")}</h2>
      <p className="muted">{general ? tr("This client has no own price list yet; these are the general price lists. Click ⓘ next to a product for its explanation and copy it into your proposal.") : tr("Prices agreed with this client. Click ⓘ next to a product for its explanation and copy it into your proposal.")}</p>
      {lists.data.map((l) => (
        <section key={l.id}>
          <h3><a href={`#/nexus/price-lists/${l.id}`}>{l.name}</a></h3>
          <TableWrap><table className="grid">
            <thead><tr><th>{tr("Product")}</th><th>{tr("Unit")}</th><th>{tr("Billing frequency")}</th><th className="num">{tr("From quantity")}</th><th className="num">{tr("Price")}</th></tr></thead>
            <tbody>
              {(l.items ?? []).map((i) => (
                <tr key={i.id}>
                  <td><ProductName product={{ ...i, name: i.productName }} /></td>
                  <td>{i.unit ?? '—'}</td>
                  <td>{i.billingFrequency ? BILLING_FREQUENCY[i.billingFrequency] : '—'}</td>
                  <td className="num">{i.minQuantity}</td>
                  <td className="num">{money(i.unitPrice)}</td>
                </tr>
              ))}
            </tbody>
          </table></TableWrap>
        </section>
      ))}
    </div>
  );
}

export function ClientRoomDossier({ id, route, external }: { id: string; route: Route; external: boolean }) {
  const { notify } = useShell();
  const clients = useClients(!external);
  const tab = route.params.get('tab') ?? 'details';
  const room = useLoad(() => api.room(id), [id]);
  const engagement = useLoad(() => api.engagement(id), [id]);
  const agreement = useLoad(() => (room.data?.agreementId ? api.agreement(room.data.agreementId) : Promise.resolve(null)), [room.data?.agreementId]);
  const action = useAction();
  useRecordOpened(id, external);
  const viewOnly = !external && readOnlySuite('nexus', userContext());
  const c = crumbs(external);
  const r = room.data;
  if (!r) {
    return (
      <ViewFrame title={tr("Client room")} crumbs={[c.suite, c.list, { label: tr("Loading…") }]}>
        <Loading error={room.error} />
      </ViewFrame>
    );
  }
  const stats = engagement.data?.dsrs.find((d) => d.dsrId === id);
  const agreementBase = external ? '/portal/agreements' : '/nexus/agreements';
  const toggle = () => {
    const next: RoomStatus = r.status === 'active' ? 'archived' : 'active';
    if (next === 'archived' && !window.confirm(tr("Archive this client room? Client contacts can no longer open it."))) return;
    void action.run(() => api.setRoomStatus(id, next)).then((x) => x && (notify(next === 'archived' ? tr("Client room archived") : tr("Client room reactivated")), room.reload()));
  };
  return (
    <ViewFrame
      title={r.roomName}
      subtitle={<>
        {external || viewOnly ? <StatusBadge status={r.status} label={ROOM_STATUS[r.status]} /> : (
          <button type="button" className="pill-button" title={r.status === 'active' ? tr("Archive room") : tr("Reactivate room")} disabled={action.busy} onClick={toggle}>
            <StatusBadge status={r.status} label={ROOM_STATUS[r.status]} />
          </button>
        )}{' '}
        {!external && (
          <button type="button" className="pill-button external-pill" title={tr("Show all client rooms with this status")} onClick={() => navigate(`/nexus/client-rooms${r.status === 'active' ? '' : `?status=${r.status}`}`)}>
            {tr("External client facing")}
          </button>
        )}
      </>}
      crumbs={[c.suite, c.list, { label: r.roomName }]}
      actions={
        !external && !viewOnly && (
          <button className={r.status === 'active' ? 'secondary' : 'primary'} disabled={action.busy} onClick={toggle}>
            {r.status === 'active' ? tr("Archive room") : tr("Reactivate room")}
          </button>
        )
      }
    >
      <ErrorText error={action.error} />
      {external && <PortalSurveyCards roomId={r.id} />}
      <Tabs
        tabs={[
          { id: 'details', label: tr("Details") },
          { id: 'documents', label: tr("Documents") },
          { id: 'plan', label: tr("Action plan") },
          ...(external ? [] : [{ id: 'products', label: tr("Products & Prices") }]),
          { id: 'engagement', label: `${tr("Engagement")}${stats ? ` (${stats.stakeholderCount})` : ''}` },
          { id: 'activity', label: tr("Comments & activity") },
        ]}
        active={tab}
        onChange={(t) => navigate(withParams(route, { tab: t === 'details' ? null : t }))}
      />
      {tab === 'details' && (
        <DetailList
          items={[
            ...(external ? [] : ([['Client', clientName(clients, r.clientId)]] as [string, string][])),
            [
              'Agreement',
              agreement.data ? (
                <span>
                  <a href={`#${agreementBase}/${agreement.data.id}`}>{agreement.data.title}</a> · {AGREEMENT_STATUS[agreement.data.status]}
                </span>
              ) : (
                'None linked'
              ),
            ],
            ['Opened', formatDate(r.createdAt)],
            ['Last client activity', stats ? formatDateTime(stats.lastActivityAt) : 'None yet'],
          ]}
        />
      )}
      {tab === 'details' && (
        <div className="room-grid">
          <div className="room-col">
            <h3>{tr("Document vault")}</h3>
            {agreement.data && (
              <ul>
                <li>
                  <a href={agreement.data.documentUrl} target="_blank" rel="noreferrer">{agreement.data.title}</a>
                  <div className="muted small">{tr("Agreement document ·")} {AGREEMENT_STATUS[agreement.data.status]}</div>
                </li>
              </ul>
            )}
            <RoomDocumentsPanel roomId={id} external={external} active={r.status === 'active'} compact />
            <button className="link-button" onClick={() => navigate(withParams(route, { tab: 'documents' }))}>{external ? tr("All documents") : tr("Manage documents")}</button>
          </div>
          <div className="room-col">
            <h3>{tr("Mutual action plan")}</h3>
            <ActionPlanPanel roomId={id} external={external} active={r.status === 'active'} />
          </div>
          <div className="room-col signoff-card">
            <h3>{tr("Contract sign-off")}</h3>
            {agreement.data ? (
              <>
                <p><strong>{agreement.data.title}</strong></p>
                <p className="muted">{AGREEMENT_STATUS[agreement.data.status]}</p>
                <button className="primary" onClick={() => navigate(`${agreementBase}/${agreement.data!.id}`)}>
                  {external ? (agreement.data.status === 'pending_approval' ? tr("Review and sign") : tr("View agreement")) : tr("Open agreement")}
                </button>
              </>
            ) : (
              <p className="muted">{tr("No agreement is linked to this room.")}</p>
            )}
          </div>
        </div>
      )}
      {tab === 'documents' && <RoomDocumentsPanel roomId={id} external={external} active={r.status === 'active'} />}
      {tab === 'products' && !external && <RoomProductsPanel clientId={r.clientId} />}
      {tab === 'plan' && <ActionPlanPanel roomId={id} external={external} active={r.status === 'active'} />}
      {tab === 'activity' && <RoomActivityPanel roomId={id} canComment={r.status === 'active'} />}
      {tab === 'engagement' && (
        <>
          {!engagement.data && <Loading error={engagement.error} />}
          {engagement.data && !stats && (
            <EmptyState title={tf("No client activity in the last {n} days", { n: engagement.data.windowDays })}>
              {tr("Opening the room, viewing sections, watching briefings, downloads, comments and accepting or rejecting terms appear here.")}</EmptyState>
          )}
          {stats && (
            <>
              <div className="kpis">
                {Object.entries(stats.activityCounts).map(([type, n]) => (
                  <div key={type}><strong>{n}</strong> {ACTIVITY_TYPE[type] ?? type}</div>
                ))}
              </div>
              <EngagementTable room={stats} />
            </>
          )}
        </>
      )}
    </ViewFrame>
  );
}
