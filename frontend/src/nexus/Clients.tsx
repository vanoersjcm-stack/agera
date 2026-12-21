import { AddressFields, addressBody, addressText, addressValue } from '../address';
import { EmailHistory } from '../mail/Mail';
import { partnerRelations, useClients as useRelations } from '../directory';
import { ContactNameFields, contactNameBody, contactNameForm } from './ContactName';
import { ClientOfficeDocuments } from '../office';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { api, type Client, type CompanySize, type EntityCategory, type OrganizationType, type ClientRecord, type Invoice, type Contact, type CreditStatus, type RoomActivity } from '../api';
import { invalidateDirectory, useUsers } from '../directory';
import { ClientInvoicesPanel } from '../symphony/Invoices';
import { HealthBadge } from '../symphony/Workflow';
import { ACTIVITY_TYPE, AGREEMENT_STATUS, CLIENT_LIFECYCLE, CLIENT_STATUS, CREDIT_STATUS, formatDate, formatDateTime, PLAN_STATUS, ROOM_STATUS } from '../labels';
import { EmptyState, ViewFrame } from '../Layout';
import { navigate, type Route, suiteBase, withParams } from '../router';
import { useShell } from '../shell';
import { DetailList, Drawer, ErrorText, Field, FilterChips, FormActions, includesText, Loading, SearchInput, StatusBadge, Tabs, useAction, useLoad, TableWrap } from '../ui';
import { ClientImportDrawer } from './ClientImport';
import { categoryLabel, COMPANY_SIZES, ENTITY_CATEGORY, isClientCategory, ORGANIZATION_TYPE, organizationLabel, PhoneLink } from './ThirdParties';
import { userContext } from '../context';
import { readOnlySuite } from '../suites';
import { t as tr, tf, numberLocale, live } from '../i18n';

const SUITE = live(() => ({ label: tr("Nexus"), href: '#/nexus' }));
const LIST = live(() => ({ label: tr("Clients"), href: '#/nexus/clients' }));
const PROSPECTS = live(() => ({ label: tr("Prospects"), href: '#/nexus/prospects' }));

export const SECTORS = ['Supermarkets / Food Retail', 'Health & Beauty / Drugstores', 'DIY & Garden', 'Hospitality', 'Wholesale'];

export function money(value: string | number): string {
  return new Intl.NumberFormat(numberLocale(), { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value));
}

export function contactName(c: Pick<Contact, 'firstName' | 'lastName'>): string {
  return [c.firstName, c.lastName].filter(Boolean).join(' ');
}

export function ClientsView({ route }: { route: Route }) {
  const base = `/${route.segments[0] === 'symphony' ? 'symphony' : 'nexus'}/clients`;
  const prospects = route.segments[1] === 'prospects';
  const { openNew } = useShell();
  const status = route.params.get('status') ?? 'active';
  const q = route.params.get('q') ?? '';
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState<string | null>(null);
  const ctx = userContext();
  const role = ctx.jobRole;
  const canImport = role === null || role === 'PLATFORM_ADMIN' || role === 'HQ_ADMIN' || role === 'ACCOUNT_MANAGER';
  const canAssign = role === null || role === 'PLATFORM_ADMIN' || role === 'HQ_ADMIN';
  const owner = route.params.get('owner') ?? 'all';
  const [assigning, setAssigning] = useState(false);
  const me = useLoad(() => (canAssign ? Promise.resolve(null) : api.me()), []);
  const { data, error } = useLoad(() => api.clients(), [imported]);
  const items = (data ?? []).filter((c) => isClientCategory(c.entityCategory) && (c.lifecycle === 'prospect') === prospects);
  const otherCount = (data ?? []).filter((c) => isClientCategory(c.entityCategory) && c.status === 'active' && (c.lifecycle === 'prospect') !== prospects).length;
  const unassigned = (c: Client) => !c.accountManagerId && c.sharedAccountManagers.length === 0;
  const mine = (c: Client) => !!me.data && (c.accountManagerId === me.data.id || c.sharedAccountManagers.some((m) => m.id === me.data?.id));
  const ownerMatch = (c: Client) => owner === 'all' || (owner === 'unassigned' ? unassigned(c) : mine(c));
  const count = (s: string) => items.filter((c) => c.status === s && ownerMatch(c)).length;
  const filtered = items.filter((c) => (status === 'all' || c.status === status) && ownerMatch(c) && includesText([c.name, c.legalName, c.city, c.vatNumber, c.erpId, c.kvkNumber, c.accountManagerName, ...c.sharedAccountManagers.map((m) => m.name)], q));
  return (
    <ViewFrame title={prospects ? tr("Prospects") : tr("Clients")} crumbs={[base.startsWith('/symphony') ? { label: tr("Symphony"), href: '#/symphony' } : SUITE, { label: prospects ? tr("Prospects") : tr("Clients") }]} actions={<>{canAssign && <button className="secondary" onClick={() => setAssigning(true)} disabled={filtered.length === 0}>{tr("Assign account managers")}</button>}{canImport && <button className="secondary" onClick={() => setImporting(true)}>{tr("Import")}</button>}{prospects ? <button className="primary" onClick={() => openNew('prospect')}>{tr("+ New prospect")}</button> : <button className="primary" onClick={() => openNew('client')}>{tr("+ New client")}</button>}</>}>
      {importing && <ClientImportDrawer onClose={() => setImporting(false)} onImported={(m) => { setImporting(false); setImported(m); }} />}
      {imported && <p className="callout good">{imported}</p>}
      {assigning && <AssignClientsDrawer clients={filtered} onClose={() => setAssigning(false)} onSaved={(m) => { setAssigning(false); setImported(m); }} />}
      {!canAssign && <p className="callout">{ctx.teamLead ? tr("You see the clients of your team, clients shared with your team and clients that have no account manager yet. Figures cover these clients only.") : tr("You see your own clients, clients shared with you and clients that have no account manager yet. Figures cover these clients only.")}</p>}
      {!base.startsWith('/symphony') && (
        <Tabs
          active={prospects ? 'prospects' : 'clients'}
          onChange={(v) => navigate(v === 'prospects' ? '/nexus/prospects' : '/nexus/clients')}
          tabs={[
            { id: 'prospects', label: `${tr("Prospects")} (${prospects ? count('active') : otherCount})` },
            { id: 'clients', label: `${tr("Clients")} (${prospects ? otherCount : count('active')})` },
          ]}
        />
      )}
      {prospects && <p className="callout">{tr("Prospects are leads without a contract. They can have deals, proposals, notes and a pre-sale client room, but no invoices, financial plans, stores or store visits. A prospect becomes a client when one of its deals is marked Won.")}</p>}
      <div className="list-toolbar">
        <FilterChips
          value={owner}
          onChange={(v) => navigate(withParams(route, { owner: v === 'all' ? null : v }))}
          chips={[
            { value: 'all', label: tr("All account managers"), count: items.length },
            ...(canAssign ? [] : [{ value: 'mine', label: tr("Mine"), count: items.filter(mine).length }]),
            { value: 'unassigned', label: tr("Unassigned"), count: items.filter(unassigned).length },
          ]}
        />
        <FilterChips
          value={status}
          onChange={(v) => navigate(withParams(route, { status: v === 'active' ? null : v }))}
          chips={[
            { value: 'active', label: tr("Active"), count: count('active') },
            { value: 'archived', label: tr("Archived"), count: count('archived') },
            { value: 'all', label: tr("All"), count: items.length },
          ]}
        />
        <SearchInput value={q} onChange={(v) => navigate(withParams(route, { q: v }))} placeholder={tr("Filter by name, city, ERP ID, KvK or account manager")} />
      </div>
      {!data && <Loading error={error} />}
      {data && filtered.length === 0 && (
        <EmptyState
          title={items.length === 0 ? (prospects ? tr("No prospects yet") : tr("No clients yet")) : prospects ? tr("No prospects match this filter") : tr("No clients match this filter")}
          action={prospects ? <button className="primary" onClick={() => openNew('prospect')}>{tr("+ New prospect")}</button> : <button className="primary" onClick={() => openNew('client')}>{tr("+ New client")}</button>}
        />
      )}
      {filtered.length > 0 && (
        <TableWrap><table className="grid clickable">
          <thead>
            <tr>
              <th>{tr("Client")}</th>
              <th>{tr("ERP ID")}</th>
              <th>{tr("Account manager")}</th>
              <th>{tr("City")}</th>
              <th>{tr("Status")}</th>
              <th className="num">{tr("Active agreements")}</th>
              <th className="num">{tr("Active client rooms")}</th>
              <th className="num">{tr("Contract value")}</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((c) => (
              <tr key={c.id} onClick={() => navigate(`${base}/${c.id}`)}>
                <td>
                  <a href={`#${base}/${c.id}`}>{c.name}</a>
                  {c.legalName && c.legalName !== c.name && <div className="muted small">{c.legalName}</div>}
                </td>
                <td>{c.erpId ?? <span className="muted">—</span>}</td>
                <td>{c.accountManagerName ?? <span className="muted">{tr("Not assigned")}</span>}{c.sharedAccountManagers.length > 0 && <div className="muted small">{tf("Shared with {names}", { names: c.sharedAccountManagers.map((m) => m.name).join(', ') })}</div>}</td>
                <td>{c.city ?? '—'}</td>
                <td><StatusBadge status={c.status} label={CLIENT_STATUS[c.status]} /></td>
                <td className="num">{c.activeAgreements}</td>
                <td className="num">{c.activeRooms}</td>
                <td className="num">{money(c.contractValue)}</td>
              </tr>
            ))}
          </tbody>
        </table></TableWrap>
      )}
    </ViewFrame>
  );
}

function SharedManagersField({ value, primary, onChange }: { value: string[]; primary: string; onChange: (ids: string[]) => void }) {
  const users = useUsers().filter((u) => u.id !== primary && (!u.jobRole || u.jobRole === 'ACCOUNT_MANAGER' || u.jobRole === 'SALES_TEAM_LEAD'));
  return (
    <Field label={tr("Shared with account managers")} hint={tr("These account managers also see this client and everything linked to it.")}>
      <div className="check-list">
        {users.length === 0 && <span className="muted">—</span>}
        {users.map((u) => (
          <label key={u.id} className="check">
            <input type="checkbox" checked={value.includes(u.id)} onChange={(e) => onChange(e.target.checked ? [...value, u.id] : value.filter((x) => x !== u.id))} /> {u.name}
          </label>
        ))}
      </div>
    </Field>
  );
}

function AssignClientsDrawer({ clients, onClose, onSaved }: { clients: Client[]; onClose: () => void; onSaved: (message: string) => void }) {
  const users = useUsers();
  const [selected, setSelected] = useState<string[]>(clients.filter((c) => !c.accountManagerId).map((c) => c.id));
  const [manager, setManager] = useState('');
  const [shared, setShared] = useState<string[]>([]);
  const [keepShared, setKeepShared] = useState(true);
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (selected.length === 0) return;
    void run(() => api.assignClients({ clientIds: selected, accountManagerId: manager || null, ...(keepShared ? {} : { sharedAccountManagerIds: shared.filter((id) => id !== manager) }) }))
      .then((r) => r && (invalidateDirectory(), onSaved(tf("{count} clients assigned", { count: r.updated }))));
  };
  const all = selected.length === clients.length;
  return (
    <Drawer title={tr("Assign account managers")} onClose={onClose}>
      <form onSubmit={submit}>
        <p className="muted">{tr("Clients without an account manager are visible to every account manager until you assign them.")}</p>
        <Field label={tr("Account manager")}>
          <select value={manager} onChange={(e) => setManager(e.target.value)}>
            <option value="">{tr("Not assigned")}</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </Field>
        <label className="check"><input type="checkbox" checked={keepShared} onChange={(e) => setKeepShared(e.target.checked)} /> {tr("Keep the current shared account managers")}</label>
        {!keepShared && <SharedManagersField value={shared} primary={manager} onChange={setShared} />}
        <Field label={tf("Clients ({selected} of {total} selected)", { selected: selected.length, total: clients.length })}>
          <label className="check"><input type="checkbox" checked={all} onChange={() => setSelected(all ? [] : clients.map((c) => c.id))} /> {tr("Select all")}</label>
          <div className="check-list">
            {clients.map((c) => (
              <label key={c.id} className="check">
                <input type="checkbox" checked={selected.includes(c.id)} onChange={(e) => setSelected(e.target.checked ? [...selected, c.id] : selected.filter((x) => x !== c.id))} />{' '}
                {c.name} <span className="muted small">{c.accountManagerName ?? tr("Not assigned")}</span>
              </label>
            ))}
          </div>
        </Field>
        <ErrorText error={error} />
        <FormActions busy={busy} submitLabel={tr("Assign")} onCancel={onClose} />
      </form>
    </Drawer>
  );
}

function EditClientDrawer({ client, onClose, onSaved }: { client: Client; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({
    name: client.name,
    legalName: client.legalName ?? '',
    vatNumber: client.vatNumber ?? '',
    kvkNumber: client.kvkNumber ?? '',
    sector: client.sector ?? '',
    defaultPartnerId: client.defaultPartnerId ?? '',
    erpId: client.erpId ?? '',
    paymentTerms: client.paymentTerms,
    creditLimit: client.creditLimit,
    creditStatus: client.creditStatus,
    accountManagerId: client.accountManagerId ?? '',
    entityCategory: client.entityCategory ?? 'client',
    organizationType: client.organizationType ?? '',
    companySize: client.companySize ?? '',
    isKeyAccount: client.isKeyAccount ? 'yes' : '',
    phone: client.phone ?? '',
    email: client.email ?? '',
  });
  const users = useUsers();
  const relations = useRelations();
  const [shared, setShared] = useState(client.sharedAccountManagers.map((m) => m.id));
  const [addr, setAddr] = useState(addressValue(client));
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const opt = (v: string) => v.trim() || null;
    void run(() =>
      api.updateClient(client.id, {
        name: form.name.trim(),
        legalName: opt(form.legalName),
        vatNumber: opt(form.vatNumber),
        ...addressBody(addr),
        kvkNumber: opt(form.kvkNumber),
        sector: opt(form.sector),
        defaultPartnerId: form.entityCategory === 'partner' ? null : form.defaultPartnerId || null,
        erpId: opt(form.erpId),
        paymentTerms: form.paymentTerms.trim() || 'Net 30 days',
        creditLimit: form.creditLimit || '0',
        creditStatus: form.creditStatus,
        accountManagerId: form.accountManagerId || null,
        ...(isClientCategory(form.entityCategory as EntityCategory) ? { sharedAccountManagerIds: shared.filter((id) => id !== form.accountManagerId) } : {}),
        entityCategory: form.entityCategory as EntityCategory,
        organizationType: (form.organizationType || null) as OrganizationType | null,
        companySize: form.organizationType === 'commercial_enterprise' ? ((form.companySize || null) as CompanySize | null) : null,
        isKeyAccount: isClientCategory(form.entityCategory as EntityCategory) && form.isKeyAccount === 'yes',
        phone: opt(form.phone),
        email: opt(form.email),
      }),
    ).then((r) => r && onSaved());
  };
  return (
    <Drawer title={tr("Edit client")} onClose={onClose}>
      <form onSubmit={submit}>
        <Field label={tr("Company name")}><input required maxLength={200} value={form.name} onChange={set('name')} autoFocus /></Field>
        <Field label={tr("Category")} hint={form.entityCategory === 'private' ? tr("Only you can see this entry, administrators included.") : undefined}>
          <select value={form.entityCategory} onChange={set('entityCategory')}>
            {(Object.keys(ENTITY_CATEGORY) as EntityCategory[]).map((k) => <option key={k} value={k}>{ENTITY_CATEGORY[k]}</option>)}
          </select>
        </Field>
        <Field label={tr("Organisation type")}>
          <select value={form.organizationType} onChange={set('organizationType')}>
            <option value="">{tr("Not specified")}</option>
            {(Object.keys(ORGANIZATION_TYPE) as OrganizationType[]).map((k) => <option key={k} value={k}>{ORGANIZATION_TYPE[k]}</option>)}
          </select>
        </Field>
        {form.organizationType === 'commercial_enterprise' && (
          <Field label={tr("Company size")}>
            <select value={form.companySize} onChange={set('companySize')}>
              <option value="">{tr("Not specified")}</option>
              {COMPANY_SIZES.map((k) => <option key={k} value={k}>{k}</option>)}
            </select>
          </Field>
        )}
        <Field label={tr("Phone")}><input type="tel" maxLength={50} value={form.phone} onChange={set('phone')} /></Field>
        <Field label={tr("Email")}><input type="email" maxLength={255} value={form.email} onChange={set('email')} /></Field>
        <Field label={tr("Legal name")}><input maxLength={200} value={form.legalName} onChange={set('legalName')} /></Field>
        <Field label={tr("VAT number")}><input maxLength={50} value={form.vatNumber} onChange={set('vatNumber')} /></Field>
        <AddressFields value={addr} onChange={setAddr} />
        {form.entityCategory !== 'partner' && (
          <Field label={tr("Default partner")} hint={tr("Optional: proposed as partner for new stores of this chain in RetailPower")}>
            <select value={form.defaultPartnerId} onChange={set('defaultPartnerId')}>
              <option value="">{tr("No partner")}</option>
              {partnerRelations(relations).map((c) => <option key={c.clientId} value={c.clientId}>{c.name}</option>)}
            </select>
          </Field>
        )}
        <Field label={tr("Chamber of Commerce (KvK) number")}><input maxLength={20} value={form.kvkNumber} onChange={set('kvkNumber')} /></Field>
        <Field label={tr("Sector")}>
          <select value={SECTORS.includes(form.sector) || !form.sector ? form.sector : '__other'} onChange={(e) => setForm((f) => ({ ...f, sector: e.target.value === '__other' ? ' ' : e.target.value }))}>
            <option value="">{tr("Choose a sector…")}</option>
            {SECTORS.map((s) => <option key={s} value={s}>{tr(s)}</option>)}
            <option value="__other">{tr("Other…")}</option>
          </select>
          {!SECTORS.includes(form.sector) && form.sector !== '' && <input maxLength={100} value={form.sector.trimStart()} onChange={set('sector')} placeholder={tr("Other sector")} />}
        </Field>
        <Field label={tr("ERP client number")} hint={tr("Client number in your ERP system; must be unique")}><input maxLength={50} value={form.erpId} onChange={set('erpId')} /></Field>
        <Field label={tr("Account manager")}>
          <select value={form.accountManagerId} onChange={set('accountManagerId')}>
            <option value="">{tr("Not assigned")}</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </Field>
        {isClientCategory(form.entityCategory as EntityCategory) && <SharedManagersField value={shared} primary={form.accountManagerId} onChange={setShared} />}
        {isClientCategory(form.entityCategory as EntityCategory) && (
          <Field label={tr("Key account")} hint={tr("High-severity issues for a key account escalate to the account manager's team lead, or to HQ.")}>
            <label className="check"><input type="checkbox" checked={form.isKeyAccount === 'yes'} onChange={(e) => setForm({ ...form, isKeyAccount: e.target.checked ? 'yes' : '' })} /> {tr("This client is a key account")}</label>
          </Field>
        )}
        <Field label={tr("Payment terms")}><input required maxLength={100} value={form.paymentTerms} onChange={set('paymentTerms')} /></Field>
        <div className="field-row">
          <Field label={tr("Credit limit (EUR)")}><input type="number" min={0} step="0.01" value={form.creditLimit} onChange={set('creditLimit')} /></Field>
          <Field label={tr("Credit status")}>
            <select value={form.creditStatus} onChange={set('creditStatus')}>
              {(Object.keys(CREDIT_STATUS) as CreditStatus[]).map((s) => <option key={s} value={s}>{CREDIT_STATUS[s]}</option>)}
            </select>
          </Field>
        </div>
        <ErrorText error={error} />
        <FormActions busy={busy} submitLabel={tr("Save changes")} onCancel={onClose} />
      </form>
    </Drawer>
  );
}

function EditContactDrawer({ contact, onClose, onSaved }: { contact: Contact; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({
    firstName: contact.firstName,
    lastName: contact.lastName ?? '',
    roleTitle: contact.roleTitle ?? '',
    email: contact.email ?? '',
    phone: contact.phone ?? '',
  });
  const [isPrimary, setIsPrimary] = useState(contact.isPrimary);
  const [names, setNames] = useState(contactNameForm(contact));
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const opt = (v: string) => v.trim() || null;
    void run(() =>
      api.updateContact(contact.clientId, contact.id, {
        firstName: form.firstName.trim(),
        lastName: opt(form.lastName),
        roleTitle: opt(form.roleTitle),
        email: opt(form.email),
        phone: opt(form.phone),
        isPrimary,
        ...contactNameBody(names),
      }),
    ).then((r) => r && onSaved());
  };
  return (
    <Drawer title={tr("Edit contact")} onClose={onClose}>
      <form onSubmit={submit}>
        <Field label={tr("First name")}><input required maxLength={100} value={form.firstName} onChange={set('firstName')} autoFocus /></Field>
        <Field label={tr("Last name")}><input maxLength={100} value={form.lastName} onChange={set('lastName')} /></Field>
        <ContactNameFields value={names} onChange={setNames} />
        <Field label={tr("Job title")}><input maxLength={150} value={form.roleTitle} onChange={set('roleTitle')} /></Field>
        <Field label={tr("E-mail")}><input type="email" maxLength={255} value={form.email} onChange={set('email')} /></Field>
        <Field label={tr("Phone")}><input type="tel" maxLength={50} value={form.phone} onChange={set('phone')} /></Field>
        <label className="checkbox">
          <input type="checkbox" checked={isPrimary} onChange={(e) => setIsPrimary(e.target.checked)} />  {tr("Primary contact for this client")}</label>
        <ErrorText error={error} />
        <FormActions busy={busy} submitLabel={tr("Save changes")} onCancel={onClose} />
      </form>
    </Drawer>
  );
}

function ClientActivity({ record }: { record: ClientRecord }) {
  const roomIds = record.rooms.map((r) => r.id);
  const { data, error } = useLoad(
    async () => (await Promise.all(roomIds.map((id) => api.activities(id)))).flat().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 100),
    [roomIds.join(',')],
  );
  if (roomIds.length === 0) return <p className="muted">{tr("Activity appears here once the client has a client room.")}</p>;
  if (!data) return <Loading error={error} />;
  if (data.length === 0) return <p className="muted">{tr("No client activity yet.")}</p>;
  const roomName = (a: RoomActivity) => record.rooms.find((r) => r.id === a.dsrId)?.roomName ?? '';
  return (
    <ol className="timeline">
      {data.map((a) => (
        <li key={a.id}>
          <time>{formatDateTime(a.createdAt)}</time>
          <span>
            {ACTIVITY_TYPE[a.activityType] ?? a.activityType} · <a href={`#/nexus/client-rooms/${a.dsrId}`}>{roomName(a)}</a>
            {typeof a.details.text === 'string' && <span className="comment-text">{a.details.text}</span>}
            {typeof a.details.reason === 'string' && a.details.reason && <span className="comment-text">{a.details.reason}</span>}
          </span>
          <span className="muted">{a.stakeholderEmail}</span>
        </li>
      ))}
    </ol>
  );
}

function InfoCard({ title, items }: { title: string; items: [string, ReactNode][] }) {
  return (
    <div className="info-card">
      <h3>{title}</h3>
      <dl>
        {items.map(([k, v], i) => (
          <div key={`${k}-${i}`}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function RunRateKpis({ contractValue, invoices }: { contractValue: number; invoices: Invoice[] }) {
  const year = new Date().getFullYear();
  const thisYear = invoices.filter((i) => i.status !== 'draft' && i.status !== 'cancelled' && new Date(i.issueDate).getFullYear() === year);
  const invoiced = thisYear.reduce((sum, i) => sum + Number(i.amountExclVat), 0);
  const open = invoices.filter((i) => i.status === 'issued').reduce((sum, i) => sum + Number(i.amountExclVat), 0);
  const expected = contractValue * ((new Date().getMonth() + 1) / 12);
  return (
    <div className="kpi-grid">
      <div className="kpi kpi-indigo"><span>{tr("Contract value (annual)")}</span><strong>{money(contractValue)}</strong></div>
      <div className="kpi kpi-emerald"><span>{tr("Invoiced in")} {year}  {tr("(excl. VAT)")}</span><strong>{money(invoiced)}</strong></div>
      <div className="kpi kpi-blue"><span>{tr("Open invoices")}</span><strong>{money(open)}</strong></div>
      <div className="kpi kpi-purple"><span>{tr("Variance vs. run-rate to date")}</span><strong>{invoiced - expected >= 0 ? '+' : '−'}{money(Math.abs(invoiced - expected))}</strong></div>
    </div>
  );
}

export function ClientDossier({ id, route }: { id: string; route: Route }) {
  const { openNew, notify } = useShell();
  const { data, error, reload } = useLoad(() => api.client(id), [id]);
  const [editing, setEditing] = useState(false);
  const [editContact, setEditContact] = useState<Contact | null>(null);
  const action = useAction();
  const invoices = useLoad(() => api.clientInvoices(id), [id]);
  const tab = route.params.get('tab') ?? 'overview';
  if (!data) {
    return (
      <ViewFrame title={tr("Client")} crumbs={[SUITE, LIST, { label: tr("Loading…") }]}>
        <Loading error={error} />
      </ViewFrame>
    );
  }
  const { client, contacts, agreements, rooms, plans, stores } = data;
  const primary = contacts.find((k) => k.isPrimary);
  const saved = (message: string) => {
    setEditing(false);
    setEditContact(null);
    invalidateDirectory();
    notify(message);
    reload();
  };
  const toggleArchive = () => {
    const archive = client.status === 'active';
    if (archive && !window.confirm(tf("Archive {name}? It will no longer be offered when creating agreements or client rooms.", { name: client.name }))) return;
    void action.run(() => api.updateClient(id, { status: archive ? 'archived' : 'active' })).then((r) => r && saved(archive ? 'Client archived' : 'Client reactivated'));
  };
  return (
    <ViewFrame
      title={client.name}
      subtitle={[client.legalName !== client.name ? client.legalName : null, client.city].filter(Boolean).join(' · ') || undefined}
      crumbs={[SUITE, client.lifecycle === 'prospect' ? PROSPECTS : LIST, { label: client.name }]}
      actions={
        <>
          {isClientCategory(client.entityCategory) && <StatusBadge status={client.lifecycle === 'prospect' ? 'pending' : 'active'} label={CLIENT_LIFECYCLE[client.lifecycle]} />}
          <StatusBadge status={client.status} label={CLIENT_STATUS[client.status]} />
          <button className="secondary" onClick={() => setEditing(true)}>{tr("Edit")}</button>
          {client.lifecycle === 'prospect' && client.status === 'active' && !readOnlySuite('nexus', userContext()) && <button className="primary" onClick={() => openNew('deal', { clientId: id })}>{tr("+ New deal")}</button>}
          <button className="secondary" disabled={action.busy} onClick={toggleArchive}>{client.status === 'active' ? tr("Archive") : tr("Reactivate")}</button>
          {client.status === 'active' && client.lifecycle !== 'prospect' && <button className="primary" onClick={() => openNew('agreement', { clientId: id })}>{tr("+ New agreement")}</button>}
        </>
      }
    >
      <div className="dossier-banner">
        <div className="dossier-avatar" aria-hidden>{client.name.slice(0, 1).toUpperCase()}</div>
        <div className="dossier-facts">
          <span><small>{tr("KvK")}</small><b className="mono">{client.kvkNumber ?? '—'}</b></span>
          <span><small>{tr("ERP ID")}</small><b className="mono">{client.erpId ?? '—'}</b></span>
          <span><small>{tr("Account manager")}</small><b>{client.accountManagerName ?? tr("Not assigned")}</b>{client.sharedAccountManagers.length > 0 && <small>{tf("Shared with {names}", { names: client.sharedAccountManagers.map((m) => m.name).join(', ') })}</small>}</span>
          <span><small>{tr("Credit status")}</small><b>{CREDIT_STATUS[client.creditStatus]}</b></span>
          <span><small>{tr("Account health")}</small><b><HealthBadge clientId={id} /></b></span>
        </div>
        <span className="topbar-spacer" />
        {rooms.length > 0 && <button className="secondary" onClick={() => navigate(`/nexus/client-rooms/${(rooms.find((x) => x.status === 'active') ?? rooms[0]).id}`)}>{tr("Open linked client room")}</button>}
        <button className="secondary" onClick={() => navigate(client.lifecycle === 'prospect' ? '/nexus/prospects' : '/nexus/clients')}>{tr("Back to list")}</button>
      </div>
      {client.lifecycle === 'prospect' && (
        <p className="callout">
          {tr("Prospect: this organisation has no contract yet. Work it through a deal: Create proposal, Send, Negotiate, then mark the deal Won to make it a client. Invoices, financial plans, stores and store visits open up once it is a client.")}{' '}
          <a href={`#/nexus/deals?q=${encodeURIComponent(client.name)}`}>{tr("Open its deals")}</a>
          {(userContext().jobRole === null || userContext().jobRole === 'PLATFORM_ADMIN' || userContext().jobRole === 'HQ_ADMIN') && (
            <>{' · '}<button className="link" disabled={action.busy} onClick={() => {
              if (!window.confirm(tf("Mark {name} as a client without a won deal? Use this only for a signed customer.", { name: client.name }))) return;
              void action.run(() => api.updateClient(id, { lifecycle: 'client' })).then((r) => r && saved('Marked as client'));
            }}>{tr("Mark as client (HQ)")}</button></>
          )}
        </p>
      )}
      <ErrorText error={action.error} />
      <Tabs
        tabs={[
          { id: 'overview', label: tr("Master data") },
          { id: 'contacts', label: `${tr("Contacts")} (${contacts.length})` },
          { id: 'agreements', label: `${tr("Agreements")} (${agreements.length})` },
          { id: 'rooms', label: `${tr("Client rooms")} (${rooms.length})` },
          { id: 'documents', label: tr("Office documents") },
          { id: 'financials', label: `${tr("Financial plans")} (${plans.length})` },
          { id: 'stores', label: `${tr("Stores")} (${stores.length})` },
          { id: 'invoices', label: tr("Financials & run-rate") },
          { id: 'activity', label: tr("Activity") },
    { id: 'email', label: tr("E-mail") },
        ]}
        active={tab}
        onChange={(t) => navigate(withParams(route, { tab: t === 'overview' ? null : t }))}
      />
      {tab === 'overview' && (
        <div className="info-grid">
          <InfoCard
            title={isClientCategory(client.entityCategory) ? tr("Company details") : tr("Details")}
            items={[
              [isClientCategory(client.entityCategory) ? 'Company name' : 'Name', client.name],
              ['Legal name', client.legalName ?? '—'],
              ['Chamber of Commerce (KvK)', <span className="mono">{client.kvkNumber ?? '—'}</span>],
              ['VAT number', <span className="mono">{client.vatNumber ?? '—'}</span>],
              ['Category', categoryLabel(client)],
              ['Organisation type', organizationLabel(client)],
              ['Phone', <PhoneLink phone={client.phone} />],
              ['Email', client.email ? <a href={`mailto:${client.email}`}>{client.email}</a> : '—'],
              ['Sector', client.sector ?? '—'],
              ['Address', addressText(client)],
              [isClientCategory(client.entityCategory) ? (client.lifecycle === 'prospect' ? 'Prospect since' : 'Client since') : 'Added on', formatDate(client.lifecycle === 'client' && isClientCategory(client.entityCategory) ? client.becameClientAt ?? client.createdAt : client.createdAt)],
            ]}
          />
          {isClientCategory(client.entityCategory) && <InfoCard
            title={tr("Credit & payment terms")}
            items={[
              ['Payment terms', client.paymentTerms],
              ['Credit limit', <span className="mono">{money(client.creditLimit)}</span>],
              ['Credit status', CREDIT_STATUS[client.creditStatus]],
              ['ERP client number', <span className="mono">{client.erpId ?? '—'}</span>],
              ['Account manager', client.accountManagerName ?? 'Not assigned'],
            ]}
          />}
          <InfoCard
            title={tr("Contacts")}
            items={
              contacts.length === 0
                ? [['Contacts', 'No contacts yet']]
                : [...contacts]
                    .sort((x, y) => (x.id === primary?.id ? -1 : y.id === primary?.id ? 1 : 0))
                    .slice(0, 6)
                    .map((k): [string, ReactNode] => [
                      k.id === primary?.id ? 'Primary contact' : k.roleTitle || 'Contact',
                      <>{contactName(k)}{k.email && <div className="muted small">{k.email}</div>}</>,
                    ])
            }
          />
        </div>
      )}
      {tab === 'contacts' && (
        <div className="card-panel">
          <div className="panel-head">
            <h2>{tr("Contacts")}</h2>
            {client.status === 'active' && <button className="primary" onClick={() => openNew('contact', { clientId: id })}>{tr("+ New contact")}</button>}
          </div>
          {contacts.length === 0 ? (
            <p className="muted">{tr("No contacts yet.")}</p>
          ) : (
            <TableWrap><table className="grid">
              <thead>
                <tr><th>{tr("Name")}</th><th>{tr("Job title")}</th><th>{tr("E-mail")}</th><th>{tr("Phone")}</th><th /></tr>
              </thead>
              <tbody>
                {contacts.map((k) => (
                  <tr key={k.id}>
                    <td>{contactName(k)} {k.isPrimary && <StatusBadge status="active" label={tr("Primary")} />}</td>
                    <td>{k.roleTitle ?? '—'}</td>
                    <td>{k.email ? <a href={`mailto:${k.email}`}>{k.email}</a> : '—'}</td>
                    <td>{k.phone ? <a href={`tel:${k.phone}`}>{k.phone}</a> : '—'}</td>
                    <td><button className="link-button" onClick={() => setEditContact(k)}>{tr("Edit")}</button></td>
                  </tr>
                ))}
              </tbody>
            </table></TableWrap>
          )}
        </div>
      )}
      {tab === 'agreements' && (
        <div className="card-panel">
          <div className="panel-head">
            <h2>{tr("Agreements")}</h2>
            {client.status === 'active' && <button className="primary" onClick={() => openNew('agreement', { clientId: id })}>{tr("+ New agreement")}</button>}
          </div>
          {agreements.length === 0 ? <p className="muted">{tr("No agreements yet.")}</p> : (
            <TableWrap><table className="grid clickable">
              <thead><tr><th>{tr("Title")}</th><th>{tr("Status")}</th><th>{tr("Created")}</th></tr></thead>
              <tbody>
                {agreements.map((a) => (
                  <tr key={a.id} onClick={() => navigate(`/nexus/agreements/${a.id}`)}>
                    <td><a href={`#/nexus/agreements/${a.id}`}>{a.title}</a></td>
                    <td><StatusBadge status={a.status} label={AGREEMENT_STATUS[a.status]} /></td>
                    <td>{formatDate(a.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table></TableWrap>
          )}
        </div>
      )}
      {tab === 'rooms' && (
        <div className="card-panel">
          <div className="panel-head">
            <h2>{tr("Client rooms")}</h2>
            {client.status === 'active' && <button className="primary" onClick={() => openNew('client_room', { clientId: id })}>{tr("+ New client room")}</button>}
          </div>
          {rooms.length === 0 ? <p className="muted">{tr("No client rooms yet.")}</p> : (
            <TableWrap><table className="grid clickable">
              <thead><tr><th>{tr("Room")}</th><th>{tr("Status")}</th><th>{tr("Opened")}</th></tr></thead>
              <tbody>
                {rooms.map((r) => (
                  <tr key={r.id} onClick={() => navigate(`/nexus/client-rooms/${r.id}`)}>
                    <td><a href={`#/nexus/client-rooms/${r.id}`}>{r.roomName}</a></td>
                    <td><StatusBadge status={r.status} label={ROOM_STATUS[r.status]} /></td>
                    <td>{formatDate(r.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table></TableWrap>
          )}
        </div>
      )}
      {tab === 'documents' && <ClientOfficeDocuments clientId={id} canCreate={client.status === 'active'} openNew={openNew} />}
      {tab === 'financials' && (
        <div className="card-panel">
          <div className="panel-head">
            <h2>{tr("Financial plans")}</h2>
            <button className="primary" onClick={() => openNew('financial_plan', { clientId: id })}>{tr("+ New financial plan")}</button>
          </div>
          {plans.length === 0 ? <p className="muted">{tr("No financial plans yet.")}</p> : (
            <TableWrap><table className="grid clickable">
              <thead><tr><th>{tr("Plan")}</th><th>{tr("Fiscal year")}</th><th>{tr("Status")}</th></tr></thead>
              <tbody>
                {plans.map((p) => (
                  <tr key={p.id} onClick={() => navigate(`${suiteBase()}/financial-plans/${p.id}`)}>
                    <td><a href={`#${suiteBase()}/financial-plans/${p.id}`}>{p.modelName}</a></td>
                    <td>{p.fiscalYear}</td>
                    <td><StatusBadge status={p.status} label={PLAN_STATUS[p.status]} /></td>
                  </tr>
                ))}
              </tbody>
            </table></TableWrap>
          )}
        </div>
      )}
      {tab === 'invoices' && (
        <>
          <RunRateKpis contractValue={Number(client.contractValue) || 0} invoices={invoices.data ?? []} />
          <ClientInvoicesPanel clientId={id} />
        </>
      )}
      {tab === 'stores' && (
        <div className="card-panel">
          <div className="panel-head">
            <h2>{tr("Stores of this client")}</h2>
          </div>
          {stores.length === 0 ? <p className="muted">{tr("No stores linked yet. Link a store to this client from the store's Edit panel in RetailPower.")}</p> : (
            <TableWrap><table className="grid clickable">
              <thead><tr><th>{tr("Store")}</th><th>{tr("Code")}</th><th>{tr("City")}</th><th>{tr("Status")}</th></tr></thead>
              <tbody>
                {stores.map((s) => (
                  <tr key={s.id} onClick={() => navigate(`/retailpower/stores/${s.id}`)}>
                    <td><a href={`#/retailpower/stores/${s.id}`}>{s.name}</a></td>
                    <td>{s.storeCode}</td>
                    <td>{s.city ?? '—'}</td>
                    <td><StatusBadge status={s.status} label={s.status === 'active' ? tr("Open") : tr("Closed")} /></td>
                  </tr>
                ))}
              </tbody>
            </table></TableWrap>
          )}
        </div>
      )}
      {tab === 'email' && (
        <div className="card-panel">
          <h2>{tr("E-mail")}</h2>
          <EmailHistory clientId={id} defaultTo={primary?.email ?? client.email ?? null} />
        </div>
      )}
      {tab === 'activity' && (
        <div className="card-panel">
          <h2>{tr("Client activity in rooms")}</h2>
          <ClientActivity record={data} />
        </div>
      )}
      {editing && <EditClientDrawer client={client} onClose={() => setEditing(false)} onSaved={() => saved('Client updated')} />}
      {editContact && <EditContactDrawer contact={editContact} onClose={() => setEditContact(null)} onSaved={() => saved('Contact updated')} />}
    </ViewFrame>
  );
}
