import { type FormEvent, useMemo, useState } from 'react';
import { keycloak } from './auth';
import { api, type BookableAsset, type PlanningMode, type CalendarDocument, type Store, type CalendarEvent, type CalendarItem, type CalendarKind } from './api';
import { userContext } from './context';
import { activeClients, useClients, useUsers, userName } from './directory';
import { getLanguage, live, locale, t, tf } from './i18n';
import { openOfficeEditor } from './office';
import { AttendanceCheck, FindTime, MandatoryOptions, PlanningChoice, type RoomConflicts, type VisitConflicts } from './AgendaPlanning';
import { AppointmentAssets, BOOKING_MODE, isAgendaAdmin, LeaveGrid, RoomsPanel } from './AgendaResources';
import { formatDateTime } from './labels';
import { EmptyState, ViewFrame } from './Layout';
import { navigate, type Route, withParams } from './router';
import { useShell } from './shell';
import { DetailList, Drawer, ErrorText, Field, FilterChips, FormActions, Loading, StatusBadge, useAction, useLoad } from './ui';

type Mode = 'day' | 'week' | 'month';
const KIND: Record<CalendarKind, string> = live(() => ({ appointment: t("Agenda item"), visit: t("Store visit"), round: t("Round"), milestone: t("Milestone"), leave: t("Leave") }));
const RESPONSE: Record<string, string> = live(() => ({ pending: t("No answer yet"), accepted: t("Accepted"), declined: t("Declined"), unable: t("Can't attend") }));

const DAY = 86_400_000;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const monday = (d: Date) => { const s = startOfDay(d); s.setDate(s.getDate() - ((s.getDay() + 6) % 7)); return s; };
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const toLocalInput = (d: Date) => `${dayKey(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
/** All-day items carry a plain date; timed items an ISO timestamp. */
const itemDay = (i: CalendarItem) => (i.allDay && i.start.length === 10 ? i.start : dayKey(new Date(i.start)));
const myEmail = () => (keycloak.tokenParsed as { email?: string } | undefined)?.email ?? '';
const time = (iso: string) => new Date(iso).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });

function range(mode: Mode, anchor: Date): { from: Date; to: Date; days: Date[] } {
  if (mode === 'day') return { from: startOfDay(anchor), to: addDays(anchor, 1), days: [startOfDay(anchor)] };
  if (mode === 'week') { const m = monday(anchor); return { from: m, to: addDays(m, 7), days: Array.from({ length: 7 }, (_, i) => addDays(m, i)) }; }
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const m = monday(first);
  return { from: m, to: addDays(m, 42), days: Array.from({ length: 42 }, (_, i) => addDays(m, i)) };
}

function shift(mode: Mode, anchor: Date, n: number): Date {
  if (mode === 'month') return new Date(anchor.getFullYear(), anchor.getMonth() + n, 1);
  return addDays(anchor, n * (mode === 'week' ? 7 : 1));
}

/** Agera Calendar: Agera's own appointments plus dated records from the other modules, all stored in Agera. */
export function CalendarView({ route }: { route: Route }) {
  const user = userContext();
  const field = user.jobRole === 'FIELD_REPRESENTATIVE';
  const mode = (['day', 'week', 'month'].includes(route.params.get('view') ?? '') ? route.params.get('view') : 'week') as Mode;
  const scope = field ? 'mine' : route.params.get('scope') === 'team' ? 'team' : 'mine';
  const anchor = useMemo(() => { const d = route.params.get('date'); return d ? new Date(`${d}T00:00:00`) : startOfDay(new Date()); }, [route.params]);
  const { from, to, days } = range(mode, anchor);
  const [reload, setReload] = useState(0);
  const [creating, setCreating] = useState<Date | null>(null);
  const [creatingAsset, setCreatingAsset] = useState<BookableAsset | undefined>(undefined);
  const items = useLoad(() => api.calendar(from.toISOString(), to.toISOString(), scope), [from.getTime(), to.getTime(), scope, reload]);
  const eventId = route.params.get('event');
  const byDay = new Map<string, CalendarItem[]>();
  for (const i of items.data ?? []) byDay.set(itemDay(i), [...(byDay.get(itemDay(i)) ?? []), i]);
  const go = (changes: Record<string, string | null>) => navigate(withParams(route, changes));
  const title = mode === 'month'
    ? anchor.toLocaleDateString(locale(), { month: 'long', year: 'numeric' })
    : mode === 'week' ? tf("Week of {date}", { date: from.toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' }) })
    : anchor.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const today = dayKey(new Date());
  const { notify } = useShell();

  const tab = (['leave', 'rooms'].includes(route.params.get('tab') ?? '') ? route.params.get('tab') : 'agenda') as 'agenda' | 'leave' | 'rooms';
  const open = (i: CalendarItem) => (i.kind === 'appointment' ? go({ event: i.id }) : i.kind === 'leave' ? go({ tab: 'leave' }) : i.link && navigate(i.link));
  const chip = (i: CalendarItem) => (
    <button key={`${i.kind}-${i.id}`} type="button" className={`cal-item cal-${i.kind}${i.provisional ? ' cal-provisional' : ''}`} onClick={() => open(i)} title={[KIND[i.kind], i.provisional ? t("Provisional") : null, i.ownerName, i.detail].filter(Boolean).join(' · ')}>
      {!i.allDay && <span className="cal-time">{time(i.start)}</span>} {i.title}
    </button>
  );

  return (
    <ViewFrame
      title={t("Agenda")}
      subtitle={title}
      crumbs={[{ label: t("Agenda") }]}
      actions={
        <>
          <button className="secondary" onClick={() => go({ date: dayKey(shift(mode, anchor, -1)) })} aria-label={t("Previous")}>‹</button>
          <button className="secondary" onClick={() => go({ date: null })}>{t("Today")}</button>
          <button className="secondary" onClick={() => go({ date: dayKey(shift(mode, anchor, 1)) })} aria-label={t("Next")}>›</button>
        </>
      }
    >
      <div className="agenda-tabs">
        <button type="button" className="chip chip-action" onClick={() => { setCreatingAsset(undefined); setCreating(new Date()); }}>{t("+ New agenda item")}</button>
        <FilterChips chips={[{ value: 'agenda', label: t("Agenda") }, { value: 'leave', label: t("Leave & vacation") }, { value: 'rooms', label: t("Rooms & equipment") }]} value={tab} onChange={(v) => go({ tab: v === 'agenda' ? null : v, event: null })} />
      </div>
      {tab === 'leave' ? <LeaveGrid route={route} anchor={anchor} /> : tab === 'rooms' ? (<>
        <div className="cal-toolbar">
          <FilterChips chips={[{ value: 'day', label: t("Day") }, { value: 'week', label: t("Week") }, { value: 'month', label: t("Month") }]} value={mode} onChange={(v) => go({ view: v === 'week' ? null : v })} />
        </div>
        <RoomsPanel from={from} to={to} reload={reload} days={mode === 'month' ? days.filter((d) => d.getMonth() === anchor.getMonth()) : days} onCreate={(day, asset) => { setCreatingAsset(asset); setCreating(day); }} />
      </>) : (<>
      <div className="cal-toolbar">
        <FilterChips chips={[{ value: 'day', label: t("Day") }, { value: 'week', label: t("Week") }, { value: 'month', label: t("Month") }]} value={mode} onChange={(v) => go({ view: v === 'week' ? null : v })} />
        {!field && <FilterChips chips={[{ value: 'mine', label: t("My agenda") }, { value: 'team', label: t("Team agenda") }]} value={scope} onChange={(v) => go({ scope: v === 'mine' ? null : v })} />}
        <span className="cal-legend">
          {(Object.keys(KIND) as CalendarKind[]).filter((k) => !(field && k === 'milestone')).map((k) => <span key={k} className={`cal-item cal-${k}`}>{KIND[k]}</span>)}
        </span>
      </div>
      {!items.data && <Loading error={items.error} />}
      {items.data && mode !== 'day' && (
        <div className={`agenda-grid ${mode}`}>
          {days.slice(0, 7).map((d) => <div key={`h${d.getDay()}`} className="agenda-head">{d.toLocaleDateString(locale(), { weekday: 'short' })}</div>)}
          {days.map((d) => {
            const k = dayKey(d);
            const list = byDay.get(k) ?? [];
            const outside = mode === 'month' && d.getMonth() !== anchor.getMonth();
            return (
              <div key={k} className={`agenda-cell${outside ? ' outside' : ''}${k === today ? ' today' : ''}`} onDoubleClick={() => (k < today ? notify(t("Agenda items can't be scheduled in the past.")) : setCreating(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 9)))}>
                <button type="button" className="agenda-date" onClick={() => go({ view: 'day', date: k })}>{d.getDate()}</button>
                {(mode === 'month' ? list.slice(0, 4) : list).map(chip)}
                {mode === 'month' && list.length > 4 && <button type="button" className="agenda-more" onClick={() => go({ view: 'day', date: k })}>{tf("+{n} more", { n: list.length - 4 })}</button>}
              </div>
            );
          })}
        </div>
      )}
      {items.data && mode === 'day' && ((byDay.get(dayKey(anchor)) ?? []).length === 0
        ? <EmptyState title={t("Nothing planned on this day")}>{t("Create an agenda item with “+ New agenda item”.")}</EmptyState>
        : (
          <ul className="agenda-day">
            {(byDay.get(dayKey(anchor)) ?? []).map((i) => (
              <li key={`${i.kind}-${i.id}`}>
                <span className="agenda-day-time">{i.allDay ? t("All day") : `${time(i.start)}–${time(i.end)}`}</span>
                {chip(i)}
                <span className="muted">{[KIND[i.kind], i.ownerName, i.detail].filter(Boolean).join(' · ')}</span>
              </li>
            ))}
          </ul>
        ))}
      </>)}
      {creating && <AppointmentForm start={creating} asset={creatingAsset} onClose={() => { setCreating(null); setCreatingAsset(undefined); }} onSaved={(e) => { setCreating(null); setCreatingAsset(undefined); setReload((n) => n + 1); go({ event: e.id, date: dayKey(new Date(e.startsAt)) }); }} />}
      {eventId && <AppointmentDrawer id={eventId} onClose={() => go({ event: null })} onChanged={() => setReload((n) => n + 1)} />}
    </ViewFrame>
  );
}

/** Today as YYYY-MM-DD in local time; agenda items can't start before it. */
const todayKey = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

function AppointmentForm({ start, event, asset, onClose, onSaved }: { start: Date; event?: CalendarEvent; asset?: BookableAsset; onClose: () => void; onSaved: (e: CalendarEvent) => void }) {
  const [provisional, setProvisional] = useState(false);
  const [travelDay, setTravelDay] = useState(false);
  const users = useUsers();
  const clients = activeClients(useClients());
  const s0 = event ? new Date(event.startsAt) : (() => { const d = new Date(start); if (d.getMinutes() || d.getSeconds()) { d.setHours(d.getHours() + 1, 0, 0, 0); } return d; })();
  const e0 = event ? new Date(event.endsAt) : new Date(s0.getTime() + 3_600_000);
  const [title, setTitle] = useState(event?.title ?? '');
  const [startsAt, setStartsAt] = useState(toLocalInput(s0));
  const [endsAt, setEndsAt] = useState(toLocalInput(e0));
  const [allDay, setAllDay] = useState(event?.allDay ?? false);
  const [location, setLocation] = useState(event?.location ?? (asset?.category === 'meeting_room' ? asset.name : ''));
  const [description, setDescription] = useState(event?.description ?? '');
  const [visibility, setVisibility] = useState<'team' | 'private'>(event?.visibility ?? 'team');
  const [clientId, setClientId] = useState(event?.clientId ?? '');
  const [attendeeIds, setAttendeeIds] = useState<string[]>(event?.attendees.map((a) => a.userId) ?? []);
  const [storeId, setStoreId] = useState(event?.storeId ?? '');
  const [booked, setBooked] = useState<string[]>(asset ? [asset.id] : []);
  const [buffer, setBuffer] = useState('0');
  const [planning, setPlanning] = useState<PlanningMode>('fixed');
  const [optionalIds, setOptionalIds] = useState<string[]>([]);
  const [visitConflicts, setVisitConflicts] = useState<VisitConflicts>('flag');
  const [roomConflicts, setRoomConflicts] = useState<RoomConflicts>('free_only');
  const admin = isAgendaAdmin(userContext());
  const assets = useLoad(() => api.bookableAssets(), []).data ?? [];
  const stores = useLoad(() => api.stores().catch(() => ({ items: [] as Store[] })), []).data?.items ?? [];
  const rooms = assets.filter((a) => a.category === 'meeting_room');
  const clientStores = stores.filter((st) => clientId && st.clientId === clientId);
  const pickLocation = (value: string) => {
    const [kind, id] = value.split(':');
    const room = kind === 'room' ? rooms.find((a) => a.id === id) : undefined;
    const store = kind === 'store' ? clientStores.find((st) => st.id === id) : undefined;
    if (room) {
      setLocation(room.name); setStoreId('');
      if (!event && !(room.bookingMode === 'coordinator_only' && !admin)) setBooked((b) => (b.includes(room.id) ? b : [...b, room.id]));
    }
    if (store) { setLocation([store.name, store.address, store.city].filter(Boolean).join(', ').slice(0, 200)); setStoreId(store.id); }
  };
  const { busy, error, run, setError } = useAction();
  const colleagues = users.filter((u) => u.email !== myEmail());

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    const s = allDay ? new Date(`${startsAt.slice(0, 10)}T00:00:00`) : new Date(startsAt);
    const e = allDay ? new Date(`${endsAt.slice(0, 10)}T23:59:00`) : new Date(endsAt);
    if (e < s) { setError(t("The end must be after the start")); return; }
    const body = { title, startsAt: s.toISOString(), endsAt: e.toISOString(), allDay, location: location || null, description: description || null, visibility, clientId: clientId || null, storeId: storeId || null, attendeeIds, ...(event ? {} : { planningMode: planning, optionalIds: optionalIds.filter((id) => attendeeIds.includes(id)), ...(planning === 'mandatory' ? { visitConflicts, roomConflicts } : {}), assets: booked.map((assetId) => ({ assetId, bufferMinutes: Number(buffer) })), provisional, travelDay: provisional && travelDay }) };
    const saved = await run(() => (event ? api.updateCalendarEvent(event.id, body) : api.createCalendarEvent(body)));
    if (saved) onSaved(saved);
  };

  return (
    <Drawer title={event ? t("Change agenda item") : t("New agenda item")} onClose={onClose}>
      <form onSubmit={submit} className="form">
        <Field label={t("Title")}><input required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("e.g. Quarterly review with Jumbo")} /></Field>
        {!event && <PlanningChoice mode={planning} onChange={setPlanning} />}
        <label className="checkbox"><input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} /> {t("All day")}</label>
        <Field label={t("Start")}><input required min={event ? undefined : allDay ? todayKey() : `${todayKey()}T00:00`} type={allDay ? 'date' : 'datetime-local'} value={allDay ? startsAt.slice(0, 10) : startsAt} onChange={(e) => setStartsAt(allDay ? `${e.target.value}T00:00` : e.target.value)} /></Field>
        <Field label={t("End")}><input required type={allDay ? 'date' : 'datetime-local'} value={allDay ? endsAt.slice(0, 10) : endsAt} onChange={(e) => setEndsAt(allDay ? `${e.target.value}T23:59` : e.target.value)} /></Field>
        <Field label={t("Location")} hint={t("Or type any location")}>
          <select value="" onChange={(e) => pickLocation(e.target.value)} aria-label={t("Choose a location…")}>
            <option value="">{t("Choose a location…")}</option>
            {rooms.length > 0 && <optgroup label={t("Rooms")}>{rooms.map((a) => <option key={a.id} value={`room:${a.id}`}>{a.name}</option>)}</optgroup>}
            {clientStores.length > 0 && <optgroup label={t("Stores of this client")}>{clientStores.map((st) => <option key={st.id} value={`store:${st.id}`}>{[st.name, st.city].filter(Boolean).join(' · ')}</option>)}</optgroup>}
          </select>
          <input maxLength={200} value={location} onChange={(e) => { setLocation(e.target.value); setStoreId(''); }} placeholder={t("e.g. HQ meeting room 2 or the client's office")} />
        </Field>
        <Field label={t("Client")} hint={t("Optional: links the agenda item to a client")}>
          <select value={clientId} onChange={(e) => { setClientId(e.target.value); setStoreId(''); }}>
            <option value="">{t("No client")}</option>
            {clients.map((c) => <option key={c.clientId} value={c.clientId}>{c.name}</option>)}
          </select>
        </Field>
        <Field label={tf("Invitees ({n} selected)", { n: attendeeIds.length })} hint={t("Colleagues get a notification in Agera and can accept or decline")}>
          <div className="checklist-box">
            {colleagues.map((u) => (
              <label key={u.id} className="checkbox">
                <input type="checkbox" checked={attendeeIds.includes(u.id)} onChange={(e) => setAttendeeIds(e.target.checked ? [...attendeeIds, u.id] : attendeeIds.filter((x) => x !== u.id))} /> {userName(users, u.id)}
                {!event && attendeeIds.includes(u.id) && (
                  <button type="button" className={`link-button plan-optional${optionalIds.includes(u.id) ? ' on' : ''}`} onClick={(e) => { e.preventDefault(); setOptionalIds(optionalIds.includes(u.id) ? optionalIds.filter((x) => x !== u.id) : [...optionalIds, u.id]); }}>
                    {optionalIds.includes(u.id) ? t("optional") : t("required")}
                  </button>
                )}
              </label>
            ))}
          </div>
        </Field>
        {event ? <p className="muted small">{t("Book rooms and equipment in the agenda item's details.")}</p> : (
          <Field label={t("Rooms & equipment to book")} hint={t("Booked together with the agenda item. A double booking stops the save.")}>
            <div className="checklist-box">
              {assets.map((a) => {
                const locked = a.bookingMode === 'coordinator_only' && !admin;
                return (
                  <label key={a.id} className="checkbox" title={locked ? t("Only HQ or platform admins can book this") : undefined}>
                    <input type="checkbox" disabled={locked} checked={booked.includes(a.id)} onChange={(e) => setBooked(e.target.checked ? [...booked, a.id] : booked.filter((x) => x !== a.id))} />
                    {' '}{a.name}{a.bookingMode === 'coordinator_only' ? ` (${BOOKING_MODE.coordinator_only})` : ''}
                  </label>
                );
              })}
            </div>
            {booked.length > 0 && (
              <select value={buffer} onChange={(e) => setBuffer(e.target.value)} aria-label={t("Buffer after the meeting")}>
                <option value="0">{t("No buffer")}</option>
                <option value="15">{tf("+{n} min buffer", { n: 15 })}</option>
                <option value="30">{tf("+{n} min buffer", { n: 30 })}</option>
              </select>
            )}
          </Field>
        )}
        {!event && planning === 'mandatory' && <MandatoryOptions visits={visitConflicts} rooms={roomConflicts} onVisits={setVisitConflicts} onRooms={setRoomConflicts} />}
        {!event && planning !== 'find' && !allDay && <AttendanceCheck userIds={attendeeIds} optionalIds={optionalIds} assetIds={booked} start={new Date(startsAt)} end={new Date(endsAt)} buffer={Number(buffer)} />}
        {!event && planning === 'find' && <FindTime userIds={attendeeIds} optionalIds={optionalIds} assetIds={booked} buffer={Number(buffer)} onPick={(st, en) => { setAllDay(false); setStartsAt(toLocalInput(st)); setEndsAt(toLocalInput(en)); setPlanning('fixed'); }} />}
        {!event && (
          <fieldset className="toggle-group">
            <label className="inline-label"><input type="checkbox" checked={provisional} onChange={(e) => setProvisional(e.target.checked)} /> {t("Create provisional agenda hold")}</label>
            <p className="hint">{t("Holds the time in the Agenda (shown hatched) until you confirm or cancel it.")}</p>
            {provisional && <label className="inline-label"><input type="checkbox" checked={travelDay} onChange={(e) => setTravelDay(e.target.checked)} /> {t("+1 travel day (the day before)")}</label>}
          </fieldset>
        )}
        <Field label={t("Visibility")}>
          <select value={visibility} onChange={(e) => setVisibility(e.target.value as 'team' | 'private')}>
            <option value="team">{t("Team: colleagues see it in the team agenda")}</option>
            <option value="private">{t("Private: only you and the invitees")}</option>
          </select>
        </Field>
        <Field label={t("Notes")}><textarea rows={3} maxLength={4000} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        <ErrorText error={error} />
        <FormActions busy={busy} submitLabel={event ? t("Save") : t("Create agenda item")} onCancel={onClose} />
      </form>
    </Drawer>
  );
}

function AppointmentDrawer({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const users = useUsers();
  const [reload, setReload] = useState(0);
  const [editing, setEditing] = useState(false);
  const ev = useLoad(() => api.calendarEvent(id), [id, reload]);
  const { busy, error, run } = useAction();
  const e = ev.data;
  const myId = users.find((u) => u.email === myEmail())?.id;
  const organiser = !!e && e.createdBy === myId;
  const mine = e?.attendees.find((a) => a.userId === myId);
  const act = async (fn: () => Promise<unknown>) => { if (await run(fn)) { setReload((n) => n + 1); onChanged(); } };
  if (editing && e) return <AppointmentForm start={new Date(e.startsAt)} event={e} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); setReload((n) => n + 1); onChanged(); }} />;
  return (
    <Drawer title={e?.title ?? t("Agenda item")} onClose={onClose}>
      {!e && <Loading error={ev.error} />}
      {e && (
        <>
          {e.status === 'cancelled' && <p className="notice">{t("This agenda item is cancelled.")}</p>}
          {e.status === 'provisional' && <p className="notice">{t("Provisional hold: not confirmed yet. The organiser can confirm or cancel it.")}</p>}
          {e.planningMode === 'mandatory' && <p className="notice">{t("Mandatory meeting: it overrides the invitees' planning.")}{e.overrides && e.overrides.length > 0 && ` ${tf("{n} items overridden.", { n: e.overrides.length })}`}</p>}
          {e.overriddenBy?.map((o) => <p key={o.eventId} className="notice">{tf("Overridden by the mandatory meeting {title} ({when}). Please reschedule.", { title: o.title, when: formatDateTime(o.startsAt) })} <a href={`#/calendar?event=${o.eventId}`}>{t("Open")}</a></p>)}
          <DetailList items={[
            ["When", e.allDay ? `${new Date(e.startsAt).toLocaleDateString(locale())} · ${t("All day")}` : `${formatDateTime(e.startsAt)} – ${time(e.endsAt)}`],
            ["Location", e.location ?? '—'],
            ["Client", e.clientName ?? '—'],
            ["Organiser", e.createdByName],
            ["Visibility", e.visibility === 'private' ? t("Private") : t("Team")],
            ["Notes", e.description ?? '—'],
          ]} />
          <h3>{t("Invitees")}</h3>
          {e.attendees.length === 0 ? <p className="muted">{t("No invitees")}</p> : (
            <ul className="plain-list">
              {e.attendees.map((a) => <li key={a.userId}>{a.name}{a.required === false && <span className="muted small"> · {t("optional")}</span>} <StatusBadge status={a.response === 'accepted' ? 'ok' : a.response === 'declined' || a.response === 'unable' ? 'danger' : 'pending'} label={RESPONSE[a.response]} />{a.reason && <span className="muted small"> — {a.reason}</span>}</li>)}
            </ul>
          )}
          <AppointmentAssets event={e} myId={myId} onChanged={() => { setReload((n) => n + 1); onChanged(); }} />
          <AppointmentDocuments event={e} myId={myId} onChanged={() => setReload((n) => n + 1)} />
          <ErrorText error={error} />
          {e.status !== 'cancelled' && (
            <div className="form-actions">
              {mine && mine.response !== 'accepted' && <button className="primary" disabled={busy} onClick={() => act(() => api.respondCalendarEvent(id, 'accepted'))}>{t("Accept")}</button>}
              {mine && e.planningMode !== 'mandatory' && mine.response !== 'declined' && <button className="secondary" disabled={busy} onClick={() => act(() => api.respondCalendarEvent(id, 'declined'))}>{t("Decline")}</button>}
              {mine && e.planningMode === 'mandatory' && mine.response !== 'unable' && <button className="secondary" disabled={busy} onClick={() => { const reason = window.prompt(t("Why can't you attend? The organiser gets your reason.")); if (reason?.trim()) act(() => api.respondCalendarEvent(id, 'unable', reason.trim())); }}>{t("Can't attend")}</button>}
              {organiser && <button className="secondary" disabled={busy} onClick={() => setEditing(true)}>{t("Change or move")}</button>}
              {organiser && e.status === 'provisional' && <button className="primary" disabled={busy} onClick={() => act(() => api.confirmCalendarEvent(id))}>{t("Confirm agenda item")}</button>}
              {organiser && <button className="secondary danger" disabled={busy} onClick={() => window.confirm(t("Cancel this agenda item? Invitees get a notification.")) && act(() => api.cancelCalendarEvent(id))}>{t("Cancel agenda item")}</button>}
            </div>
          )}
          <p className="muted">{tf("Created by {name}", { name: e.createdByName ?? userName(users, e.createdBy) })}</p>
        </>
      )}
    </Drawer>
  );
}

const OFFICE_FORMATS = new Set(['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp']);

function openDocument(d: CalendarDocument): void {
  if (d.fileFormat && OFFICE_FORMATS.has(d.fileFormat)) openOfficeEditor(d.id);
  else void api.downloadOfficeDocument(d.id, d.title);
}

/** Meeting materials and meeting notes linked to an appointment. */
function AppointmentDocuments({ event: e, myId, onChanged }: { event: CalendarEvent; myId: string | undefined; onChanged: () => void }) {
  const { busy, error, run } = useAction();
  const [picking, setPicking] = useState(false);
  const [choice, setChoice] = useState('');
  const organiser = e.createdBy === myId;
  const participant = organiser || e.attendees.some((a) => a.userId === myId);
  const notes = e.documents.find((d) => d.kind === 'notes');
  const candidates = useLoad(
    async () => {
      if (!picking) return [];
      const [drafts, client] = await Promise.all([api.officeDrafts(), e.clientId ? api.officeDocuments(e.clientId) : Promise.resolve([])]);
      const linked = new Set(e.documents.map((d) => d.id));
      const seen = new Set<string>();
      return [...client, ...drafts].filter((d) => !linked.has(d.id) && !seen.has(d.id) && seen.add(d.id));
    },
    [picking, e.id, e.documents.length],
  );
  const act = async (fn: () => Promise<CalendarEvent>, open?: (ev: CalendarEvent) => void) => {
    const ev = await run(fn);
    if (ev) { onChanged(); open?.(ev); }
    return ev;
  };
  const createNotes = () => act(() => api.createMeetingNotes(e.id, getLanguage() === 'nl' ? 'nl' : 'en'), (ev) => {
    const n = ev.documents.find((d) => d.kind === 'notes');
    if (n) openOfficeEditor(n.id);
  });
  return (
    <section className="cal-docs">
      <h3>{t("Documents")}</h3>
      {e.documents.length === 0 ? <p className="muted">{t("No documents linked yet")}</p> : (
        <ul className="plain-list">
          {e.documents.map((d) => (
            <li key={d.id} className="cal-doc">
              <span className="cal-doc-title">{d.title}{d.kind === 'notes' && <> <StatusBadge status="ok" label={t("Meeting notes")} /></>}</span>
              <button className="secondary small" onClick={() => openDocument(d)}>{t("Open")}</button>
              {(organiser || d.addedBy === myId) && (
                <button className="link-button danger" disabled={busy} onClick={() => window.confirm(t("Remove this document from the agenda item? The document itself is kept.")) && act(() => api.detachCalendarDocument(e.id, d.id))}>{t("Remove")}</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {participant && (
        <div className="form-actions">
          {notes
            ? <button className="primary" onClick={() => openOfficeEditor(notes.id)}>{t("Open meeting notes")}</button>
            : <button className="primary" disabled={busy} onClick={createNotes}>{t("Create meeting notes")}</button>}
          {!picking && <button className="secondary" onClick={() => setPicking(true)}>{t("Attach a document")}</button>}
        </div>
      )}
      {picking && (
        <div className="cal-attach">
          {!candidates.data ? <Loading error={candidates.error} /> : (
            <>
              <select value={choice} onChange={(ev) => setChoice(ev.target.value)} aria-label={t("Choose a document")}>
                <option value="">{t("Choose a document")}</option>
                {candidates.data.map((d) => <option key={d.id} value={d.id}>{d.title}{d.clientName ? ` · ${d.clientName}` : ''}</option>)}
              </select>
              <button className="primary" disabled={busy || !choice} onClick={async () => { if (await act(() => api.attachCalendarDocument(e.id, choice))) { setChoice(''); setPicking(false); } }}>{t("Attach")}</button>
              <button className="secondary" onClick={() => setPicking(false)}>{t("Cancel")}</button>
            </>
          )}
        </div>
      )}
      <p className="muted small">{t("Everyone who can see this agenda item can open its documents.")}</p>
      <ErrorText error={error} />
    </section>
  );
}
