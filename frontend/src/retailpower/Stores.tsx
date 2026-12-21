import { userContext } from '../context';
import { matchesClient, useClientFilter } from '../clientFilter';
import { type FormEvent, type MouseEvent, useMemo, useState } from 'react';
import { api, type Alert, type Store } from '../api';
import { EditStoreDrawer } from '../EditForms';
import { type ClientRef, useClients, useUsers, userName } from '../directory';
import { formatDate, formatDateTime, STORE_STATUS, VISIT_STATUS } from '../labels';
import { EmptyState, ViewFrame } from '../Layout';
import { navigate, type Route, withParams } from '../router';
import { useShell } from '../shell';
import { DetailList, Drawer, ErrorText, Field, FilterChips, FormActions, includesText, Loading, SearchInput, StatusBadge, useAction, useLoad, TableWrap } from '../ui';
import { outboxOutcome, useMyMailbox } from '../mail/Mail';
import { t, tf, live } from '../i18n';
import { addressText, postcodeStarts } from '../address';

const SUITE_CRUMB = live(() => ({ label: t("RetailPower"), href: '#/retailpower' }));
const LIST_CRUMB = live(() => ({ label: t("Stores"), href: '#/retailpower/stores' }));

/** Store compliance comes from the store-compliance alerts (latest visit report not compliant). */
export function nonCompliantStores(alerts: Alert[] | undefined): Map<string, Alert> {
  return new Map((alerts ?? []).filter((a) => a.anomalyType === 'store_compliance').map((a) => [a.sourceId, a]));
}

/** Open alerts of any kind per store (compliance, stock, visits …), separate from the compliance status. */
function openIssueCounts(alerts: Alert[] | undefined): Map<string, number> {
  const m = new Map<string, number>();
  for (const a of alerts ?? []) m.set(a.sourceId, (m.get(a.sourceId) ?? 0) + 1);
  return m;
}

export function StoresView({ route }: { route: Route }) {
  const { openNew } = useShell();
  const compliance = route.params.get('compliance') ?? 'all';
  const q = route.params.get('q') ?? '';
  const stores = useLoad(() => api.stores());
  const alerts = useLoad(() => (userContext().jobRole === 'FIELD_REPRESENTATIVE' ? Promise.resolve(null) : api.alerts()));
  const flagged = nonCompliantStores(alerts.data?.anomalies);
  const issues = openIssueCounts(alerts.data?.anomalies);
  const items = stores.data?.items ?? [];
  const clientFilter = useClientFilter();
  const clients = useClients();
  const [partner, chain, pc, city, country, area] = ['partner', 'chain', 'pc', 'city', 'country', 'area'].map((k) => route.params.get(k) ?? '');
  const [mailing, setMailing] = useState<Store | null>(null);
  const loadedAt = useMemo(() => new Date().toISOString(), [stores.data]);
  const chainName = (s: Store) => (chainOf(s) ? relName(clients, chainOf(s)) : null);
  const drill = (params: Record<string, string | null>) => (e: MouseEvent) => { e.stopPropagation(); navigate(withParams(route, params)); };
  const setParam = (k: string) => (e: { target: { value: string } }) => navigate(withParams(route, { [k]: e.target.value || null }));
  const filtered = items.filter((x) => matchesClient(clientFilter, x.clientId)).filter(
    (s) =>
      (compliance === 'all' || (compliance === 'not_compliant' && flagged.has(s.id)) || (compliance === 'compliant' && !flagged.has(s.id))
        || (compliance === 'open_issues' && issues.has(s.id)) || (compliance === 'ok' && !issues.has(s.id))) &&
      (!partner || s.partnerId === partner) && (!chain || chainOf(s) === chain) && postcodeStarts(s.postalCode, pc) &&
      (!city || s.city === city) && (!country || s.country === country) && (!area || s.region === area) &&
      includesText([s.name, s.storeCode, s.city, s.address, s.region], q),
  ).sort((a, b) => cmp(a.country, b.country) || cmp(chainName(a), chainName(b)) || cmp(a.city, b.city) || cmp(a.postalCode, b.postalCode) || a.name.localeCompare(b.name));
  return (
    <ViewFrame title={t("Stores")} subtitle={t("Sorted by country, chain, city and postal code. Click a country, chain, city or area to drill down.")} crumbs={[SUITE_CRUMB, { label: t("Stores") }]}
      actions={<>
        {stores.data && <span className="updated-at" title={t("When this list was loaded")}>{tf("Updated {time}", { time: formatDateTime(loadedAt) })}</span>}
        <button className="secondary" onClick={stores.reload}>{t("Refresh")}</button>
        <button className="primary" onClick={() => openNew('store')}>{t("+ New store")}</button>
      </>}>
      <div className="list-toolbar">
        <FilterChips
          value={compliance}
          onChange={(v) => navigate(withParams(route, { compliance: v === 'all' ? null : v }))}
          chips={[
            { value: 'all', label: t("All stores"), count: items.filter((s) => matchesClient(clientFilter, s.clientId)).length },
            { value: 'not_compliant', label: t("Not compliant"), count: items.filter((s) => matchesClient(clientFilter, s.clientId) && flagged.has(s.id)).length },
            { value: 'compliant', label: t("Compliant"), count: items.filter((s) => matchesClient(clientFilter, s.clientId) && !flagged.has(s.id)).length },
            { value: 'open_issues', label: t("Open issues"), count: items.filter((s) => matchesClient(clientFilter, s.clientId) && issues.has(s.id)).length },
            { value: 'ok', label: t("No open issues"), count: items.filter((s) => matchesClient(clientFilter, s.clientId) && !issues.has(s.id)).length },
          ]}
        />
        <SearchInput value={q} onChange={(v) => navigate(withParams(route, { q: v }))} placeholder={t("Filter by name, code or city")} />
      </div>
      <div className="list-toolbar">
        <select aria-label={t("Partner")} value={partner} onChange={setParam('partner')}><option value="">{t("All partners")}</option>{relOptions(clients, items.map((s) => s.partnerId))}</select>
        <select aria-label={t("Chain")} value={chain} onChange={setParam('chain')}><option value="">{t("All chains")}</option>{relOptions(clients, items.map(chainOf))}</select>
        <input aria-label={t("Postcode starts with")} placeholder={t("Postcode starts with")} maxLength={10} size={12} value={pc} onChange={setParam('pc')} />
        <select aria-label={t("City")} value={city} onChange={setParam('city')}><option value="">{t("All cities")}</option>{distinctValues(items.map((s) => s.city)).map((c) => <option key={c} value={c}>{c}</option>)}</select>
        <select aria-label={t("Country")} value={country} onChange={setParam('country')}><option value="">{t("All countries")}</option>{distinctValues(items.map((s) => s.country)).map((c) => <option key={c} value={c}>{c}</option>)}</select>
        <select aria-label={t("Area")} value={area} onChange={setParam('area')}><option value="">{t("All areas")}</option>{distinctValues(items.map((s) => s.region)).map((c) => <option key={c} value={c}>{c}</option>)}</select>
      </div>
      {(country || chain || city || area) && (
        <nav className="drill-path" aria-label={t("Filters")}>
          <button className="link-button" onClick={drill({ country: null, chain: null, city: null, area: null })}>{t("All stores")}</button>
          {country && <>› <button className="link-button" onClick={drill({ chain: null, city: null, area: null })}>{country}</button></>}
          {chain && <>› <button className="link-button" onClick={drill({ city: null, area: null })}>{relName(clients, chain)}</button></>}
          {city && <>› <button className="link-button" onClick={drill({ area: null })}>{city}</button></>}
          {area && <>› <strong>{area}</strong></>}
        </nav>
      )}
      {!stores.data && <Loading error={stores.error} />}
      {stores.data && filtered.length === 0 && (
        <EmptyState title={items.length === 0 ? t("No stores yet") : t("No stores match this filter")} action={items.length > 0 && <button className="secondary" onClick={() => navigate('/retailpower/stores')}>{t("Reset filters")}</button>}>
          {items.length === 0 ? t("Add the stores your field team visits with “+ New store” above.") : t("No store matches all filters. Reset the filters to see every store again.")}
        </EmptyState>
      )}
      {filtered.length > 0 && (
        <TableWrap><table className="grid clickable">
          <thead>
            <tr>
              <th>{t("Country")}</th>
              <th>{t("Chain")}</th>
              <th>{t("City")}</th>
              <th>{t("Postal code")}</th>
              <th>{t("Store")}</th>
              <th>{t("Code")}</th>
              <th>{t("Area")}</th>
              <th>{t("Partner")}</th>
              <th>{t("Compliance")}</th>
              <th>{t("Open issues")}</th>
              <th>{t("E-mail")}</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((s) => (
              <tr key={s.id} onClick={() => navigate(`/retailpower/stores/${s.id}`)}>
                <td>{s.country ? <button className="link-button" onClick={drill({ country: s.country })}>{s.country}</button> : '—'}</td>
                <td>{chainOf(s) ? <button className="link-button" onClick={drill({ chain: chainOf(s) })}>{relName(clients, chainOf(s))}</button> : '—'}</td>
                <td>{s.city ? <button className="link-button" onClick={drill({ city: s.city })}>{s.city}</button> : '—'}</td>
                <td>{s.postalCode ?? '—'}</td>
                <td><a href={`#/retailpower/stores/${s.id}`}>{s.name}</a></td>
                <td>{s.storeCode}</td>
                <td>{s.region ? <button className="link-button" onClick={drill({ area: s.region })}>{s.region}</button> : '—'}</td>
                <td>{s.partnerId ? <span className="badge">{relName(clients, s.partnerId)}</span> : '—'}</td>
                <td>{flagged.has(s.id) ? <StatusBadge status="not_compliant" label={t("Not compliant")} /> : <span className="muted">{t("Compliant")}</span>}</td>
                <td>{issues.get(s.id) ? <a href={`#/symphony/alerts?type=store_compliance&q=${encodeURIComponent(s.name)}`} onClick={(e) => e.stopPropagation()}>{issues.get(s.id)}</a> : <span className="muted">0</span>}</td>
                <td><button className="secondary" onClick={(e) => { e.stopPropagation(); setMailing(s); }}>{t("E-mail")}</button></td>
              </tr>
            ))}
          </tbody>
        </table></TableWrap>
      )}
      {mailing && <StoreMailDrawer store={mailing} clients={clients} onClose={() => setMailing(null)} />}
    </ViewFrame>
  );
}

/** The chain (retailer) of a store, independent of its client; empty until a chain is set. */
const chainOf = (s: Store) => s.chainId;
const relName = (clients: ClientRef[], id: string | null) => (id ? clients.find((c) => c.clientId === id)?.name ?? '—' : '—');
const cmp = (x: string | null, y: string | null) => (x ?? '\uffff').localeCompare(y ?? '\uffff');
const distinctValues = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b));
const relOptions = (clients: ClientRef[], ids: (string | null)[]) =>
  distinctValues(ids).map((id) => ({ id, name: relName(clients, id) })).sort((a, b) => a.name.localeCompare(b.name)).map((r) => <option key={r.id} value={r.id}>{r.name}</option>);

type MailTemplate = 'visit' | 'collection' | 'free';

/** Subject and text of an e-mail to a store, pre-filled with the store and its relations. */
function storeMail(kind: MailTemplate, s: Store, clients: ClientRef[]): { subject: string; body: string } {
  const facts = [
    `${t("Store")}: ${s.name} (${s.storeCode})`,
    `${t("Address")}: ${addressText(s)}`,
    s.chainId ? `${t("Chain")}: ${relName(clients, s.chainId)}` : null,
    s.clientId ? `${t("Client")}: ${relName(clients, s.clientId)}` : null,
    s.partnerId ? `${t("Partner")}: ${relName(clients, s.partnerId)}` : null,
  ].filter(Boolean).join('\n');
  if (kind === 'free') return { subject: s.name, body: `\n\n${facts}` };
  const [subject, text] = kind === 'visit'
    ? [tf("Planned visit to {store}", { store: s.name }), t("Our merchandiser will visit your store soon. Please let us know if a specific day or time doesn't suit you.")]
    : [tf("Collection of returns at {store}", { store: s.name }), t("We would like to collect returned goods at your store. Please confirm when the goods are ready for collection.")];
  return { subject, body: `${t("Dear store manager,")}\n\n${text}\n\n${facts}\n\n${t("Kind regards,")}` };
}

export function StoreMailDrawer({ store, clients, onClose }: { store: Store; clients: ClientRef[]; onClose: () => void }) {
  const first = storeMail('visit', store, clients);
  const [kind, setKind] = useState<MailTemplate>('visit');
  const [to, setTo] = useState(store.email ?? '');
  const [subject, setSubject] = useState(first.subject);
  const [body, setBody] = useState(first.body);
  const pick = (k: MailTemplate) => { const m = storeMail(k, store, clients); setKind(k); setSubject(m.subject); setBody(m.body); };
  const mailbox = useMyMailbox();
  const { notify } = useShell();
  const { busy, error, run } = useAction();
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (mailbox.connected) {
      const o = await run(() => api.sendOutgoing({ to: [to.trim()], subject, text: body, source: 'store', clientId: store.clientId ?? null }));
      if (o) (notify(outboxOutcome(o)), onClose());
      return;
    }
    window.location.href = `mailto:${to.trim()}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    onClose();
  };
  return (
    <Drawer title={tf("E-mail {store}", { store: store.name })} onClose={onClose}>
      <form onSubmit={send}>
        <Field label={t("Template")}>
          <select value={kind} onChange={(e) => pick(e.target.value as MailTemplate)}>
            <option value="visit">{t("Visit announcement")}</option>
            <option value="collection">{t("Collection of returns")}</option>
            <option value="free">{t("Free text")}</option>
          </select>
        </Field>
        <Field label={t("To")} hint={store.email ? undefined : t("This store has no e-mail address yet; add it under Edit store.")}>
          <input type="email" required={mailbox.connected} value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <Field label={t("Subject")}><input required value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
        <Field label={t("Message")}><textarea rows={12} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
        {!mailbox.connected && <p className="muted small">{t("To send from Agera, your administrator connects your mailbox in Governance & admin › E-mail accounts; until then this opens your e-mail program.")}</p>}
        <ErrorText error={error} />
        <FormActions busy={busy} submitLabel={mailbox.connected ? t("Send") : t("Open in e-mail program")} onCancel={onClose} />
      </form>
    </Drawer>
  );
}

/** RetailPower › Client › Partner › Chain › Store; empty levels are left out and a chain equal to the client is shown once.
 *  The store crumb switches between the stores of the same client and chain. */
function storeCrumbs(store: Store, all: Store[], clients: ClientRef[]) {
  const rel = (id: string | null) => clients.find((c) => c.clientId === id);
  const client = rel(store.clientId);
  const partner = rel(store.partnerId);
  const chain = store.chainId && store.chainId !== store.clientId ? rel(store.chainId) : undefined;
  const siblings = all.filter((s) => (s.clientId === store.clientId && chainOf(s) === chainOf(store) && s.status === 'active') || s.id === store.id)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((s) => ({ label: s.name, href: `#/retailpower/stores/${s.id}` }));
  const link = (c: ClientRef) => ({ label: c.name, href: `#/nexus/clients/${c.clientId}` });
  return [
    SUITE_CRUMB,
    ...(client ? [link(client)] : [LIST_CRUMB]),
    ...(partner ? [link(partner)] : []),
    ...(chain ? [link(chain)] : []),
    { label: store.name, menu: siblings },
  ];
}

export function StoreDossier({ id }: { id: string }) {
  const { openNew, notify } = useShell();
  const [editing, setEditing] = useState(false);
  const [mailing, setMailing] = useState(false);
  const users = useUsers();
  const stores = useLoad(() => api.stores(), [id]);
  const visits = useLoad(() => api.visits(id), [id]);
  const alerts = useLoad(() => (userContext().jobRole === 'FIELD_REPRESENTATIVE' ? Promise.resolve(null) : api.alerts()), [id]);
  const store = stores.data?.items.find((s) => s.id === id);
  const clients = useClients();
  if (!stores.data || !store) {
    return (
      <ViewFrame title={t("Store")} crumbs={[SUITE_CRUMB, LIST_CRUMB, { label: stores.data ? t("Not found") : t("Loading…") }]}>
        {stores.data ? <p className="error">{t("This store does not exist.")}</p> : <Loading error={stores.error} />}
      </ViewFrame>
    );
  }
  const issue = nonCompliantStores(alerts.data?.anomalies).get(id);
  return (
    <ViewFrame
      title={store.name}
      subtitle={
        <>
          {store.status === 'closed' && <StatusBadge status="closed" label={STORE_STATUS.closed} />}
          {issue && <StatusBadge status="not_compliant" label={t("Not compliant")} />}
        </>
      }
      crumbs={storeCrumbs(store, stores.data.items, clients)}
      actions={
        <>
          <button className="secondary" onClick={() => setEditing(true)}>{t("Edit")}</button>
          <button className="secondary" onClick={() => setMailing(true)}>{t("E-mail")}</button>
          {store.status === 'active' && <button className="primary" onClick={() => openNew('store_visit', { storeId: id })}>{t("+ Plan store visit")}</button>}
        </>
      }
    >
      {issue && <p className="callout bad">{t("Latest visit report:")} {issue.description}</p>}
      <DetailList
        items={[
          ['Store code', store.storeCode],
          ['Status', STORE_STATUS[store.status] ?? store.status],
          ['Client', relName(clients, store.clientId)],
          ['Partner', relName(clients, store.partnerId)],
          ['Chain', relName(clients, chainOf(store))],
          ['Address', addressText(store)],
          ['Region', store.region ?? '—'],
          ['E-mail', store.email ?? '—'],
          ['Phone', store.phone ?? '—'],
          ['Added', formatDate(store.createdAt)],
        ]}
      />
      <h2 className="section-title">{t("Store visits")}</h2>
      {!visits.data && <Loading error={visits.error} />}
      {visits.data?.items.length === 0 && <p className="muted">{t("No visits for this store yet.")}</p>}
      {visits.data && visits.data.items.length > 0 && (
        <TableWrap><table className="grid clickable">
          <thead>
            <tr>
              <th>{t("Date")}</th>
              <th>{t("Status")}</th>
              <th>{t("Field representative")}</th>
            </tr>
          </thead>
          <tbody>
            {visits.data.items.map((v) => (
              <tr key={v.id} onClick={() => navigate(`/retailpower/store-visits/${v.id}`)}>
                <td><a href={`#/retailpower/store-visits/${v.id}`}>{formatDate(v.visitDate)}</a></td>
                <td><StatusBadge status={v.status} label={VISIT_STATUS[v.status]} /></td>
                <td>{userName(users, v.fieldRepId)}</td>
              </tr>
            ))}
          </tbody>
        </table></TableWrap>
      )}
      {mailing && <StoreMailDrawer store={store} clients={clients} onClose={() => setMailing(false)} />}
      {editing && (
        <EditStoreDrawer
          record={store}
          onClose={() => setEditing(false)}
          onSaved={() => (setEditing(false), notify(t("Store updated")), stores.reload())}
        />
      )}
    </ViewFrame>
  );
}
