import { type FormEvent, useEffect, useState } from 'react';
import { api, type AccountRole, type MailSettings, type UserAccount } from '../api';
import { MailboxDrawer, type MailboxEdit } from '../mail/Mail';
import type { UserContext } from '../context';
import { activeClients, useClients } from '../directory';
import { formatDate, JOB_ROLE_LABEL } from '../labels';
import { EmptyState, ViewFrame } from '../Layout';
import { navigate, type Route, withParams } from '../router';
import { Drawer, ErrorText, Field, FilterChips, FormActions, Loading, SearchInput, StatusBadge, useAction, useLoad, TableWrap } from '../ui';
import { t, tf } from '../i18n';

const ROLE_LABEL: Record<AccountRole, string> = JOB_ROLE_LABEL;
const INTERNAL_ROLES: AccountRole[] = ['PLATFORM_ADMIN', 'HQ_ADMIN', 'ACCOUNT_MANAGER', 'SALES_TEAM_LEAD', 'FIELD_REPRESENTATIVE'];

function InviteDrawer({ canGrantPlatformAdmin, leads, onClose, onInvited }: { canGrantPlatformAdmin: boolean; leads: UserAccount[]; onClose: () => void; onInvited: (email: string, password: string, profileSaved: boolean) => void }) {
  const clients = activeClients(useClients(true));
  const { data: org } = useLoad(() => api.tenant());
  const [form, setForm] = useState({ firstName: '', lastName: '', email: '', role: 'ACCOUNT_MANAGER' as AccountRole, clientId: '', title: '', zone: '', teamLeadId: '' });
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const external = form.role === 'CLIENT_VIEWER';
  const sales = form.role === 'ACCOUNT_MANAGER' || form.role === 'SALES_TEAM_LEAD';
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await api.inviteUser({
        email: form.email.trim(),
        firstName: form.firstName.trim(),
        lastName: form.lastName.trim(),
        role: form.role,
        ...(external ? { clientId: form.clientId, entityId: form.clientId } : { entityId: org?.id }),
      });
      const profile = external ? {} : {
        ...(form.title.trim() ? { title: form.title.trim() } : {}),
        ...(form.zone.trim() ? { zone: form.zone.trim() } : {}),
        ...(sales && form.teamLeadId ? { teamLeadId: form.teamLeadId } : {}),
      };
      const profileSaved = Object.keys(profile).length === 0 || (await api.setUserProfile(r.user.id, profile).then(() => true, () => false));
      return { ...r, profileSaved };
    }).then((r) => r && onInvited(r.user.email, r.temporaryPassword, r.profileSaved));
  };
  const roles = [...INTERNAL_ROLES, 'CLIENT_VIEWER' as const].filter((r) => r !== 'PLATFORM_ADMIN' || canGrantPlatformAdmin);
  return (
    <Drawer title={t("Invite a person")} onClose={onClose}>
      <form onSubmit={submit}>
        <Field label={t("First name")}><input required maxLength={100} value={form.firstName} onChange={set('firstName')} autoFocus /></Field>
        <Field label={t("Last name")}><input required maxLength={100} value={form.lastName} onChange={set('lastName')} /></Field>
        <Field label={t("E-mail")} hint={t("This is also the sign-in name")}><input type="email" required maxLength={255} value={form.email} onChange={set('email')} /></Field>
        <Field label={t("Role")}>
          <select value={form.role} onChange={set('role')}>
            {roles.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
          </select>
        </Field>
        {external ? (
          <Field label={t("Entity")} hint={t("The client company this contact belongs to. Client contacts only see this client's rooms and agreements")}>
            <select required value={form.clientId} onChange={set('clientId')}>
              <option value="">{t("Choose a client…")}</option>
              {clients.map((c) => <option key={c.clientId} value={c.clientId}>{c.name}</option>)}
            </select>
          </Field>
        ) : (
          <>
            <Field label={t("Entity")} hint={t("Staff accounts are bound to your own organisation")}>
              <select required value={org?.id ?? ''} disabled={!org} onChange={() => undefined}>
                {org ? <option value={org.id}>{org.name}</option> : <option value="">—</option>}
              </select>
            </Field>
            <Field label={t("Job title / function")} hint={t("Pick from the list or type your own. This does not change the security role or what the person can open.")}>
              <input list="invite-job-title-options" maxLength={150} value={form.title} onChange={set('title')} />
              <datalist id="invite-job-title-options">{JOB_TITLES.map((j) => <option key={j} value={j} />)}</datalist>
            </Field>
            <Field label={t("Region / zone")} hint={t("e.g. Noord-Holland or Benelux")}><input maxLength={100} value={form.zone} onChange={set('zone')} /></Field>
            {sales && (
              <Field label={t("Sales team lead")} hint={t("The team lead sees this person's clients and results. Give someone the Sales team lead role to add them here.")}>
                <select value={form.teamLeadId} onChange={set('teamLeadId')}>
                  <option value="">{t("No team")}</option>
                  {leads.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>
              </Field>
            )}
          </>
        )}
        <ErrorText error={error} />
        <FormActions busy={busy} submitLabel={t("Send invitation")} onCancel={onClose} />
      </form>
    </Drawer>
  );
}

/** HUR-13: job title / function is descriptive only and separate from the five security roles. */
const JOB_TITLES = [
  'CEO', 'CFO', 'CIO', 'COO', 'CLE', 'Management Assistant', 'Administration (Controller)', 'Administration (Client Credit)',
  'Field Marketing Lead', ...['North', 'East', 'South', 'West', 'Midden', 'Special Accounts'].map((r) => `Field Marketing Lead (${r})`),
  'Senior IT Consultant', 'IT Consultant', 'Senior Marketing Consultant', 'Marketing Consultant',
];

function ProfileDrawer({ account, leads, onClose, onSaved }: { account: UserAccount; leads: UserAccount[]; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState(account.title ?? '');
  const [zone, setZone] = useState(account.zone ?? '');
  const [teamLeadId, setTeamLeadId] = useState(account.teamLeadId ?? '');
  const sales = account.role === 'ACCOUNT_MANAGER' || account.role === 'SALES_TEAM_LEAD';
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.setUserProfile(account.id, { title: title.trim() || null, zone: zone.trim() || null, ...(sales ? { teamLeadId: teamLeadId || null } : {}) })).then((r) => r && onSaved());
  };
  return (
    <Drawer title={tf("Job title and region · {name}", { name: account.name })} onClose={onClose}>
      <form onSubmit={submit}>
        <Field label={t("Job title / function")} hint={t("Pick from the list or type your own. This does not change the security role or what the person can open.")}>
          <input list="job-title-options" maxLength={150} value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
          <datalist id="job-title-options">{JOB_TITLES.map((j) => <option key={j} value={j} />)}</datalist>
        </Field>
        <Field label={t("Region / zone")} hint={t("e.g. Noord-Holland or Benelux")}><input maxLength={100} value={zone} onChange={(e) => setZone(e.target.value)} /></Field>
        {sales && (
          <Field label={t("Sales team lead")} hint={t("The team lead sees this person's clients and results. Give someone the Sales team lead role to add them here.")}>
            <select value={teamLeadId} onChange={(e) => setTeamLeadId(e.target.value)}>
              <option value="">{t("No team")}</option>
              {leads.filter((l) => l.id !== account.id).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </Field>
        )}
        <ErrorText error={error} />
        <FormActions busy={busy} submitLabel={t("Save")} onCancel={onClose} />
      </form>
    </Drawer>
  );
}

function AccountRow({ account, self, canGrantPlatformAdmin, leads, mail, onMailbox, onChanged }: { account: UserAccount; self: boolean; canGrantPlatformAdmin: boolean; leads: UserAccount[]; mail: MailSettings | null; onMailbox: (edit: MailboxEdit) => void; onChanged: (message: string) => void }) {
  const lead = leads.find((l) => l.id === account.teamLeadId);
  const { busy, error, run } = useAction();
  const [editing, setEditing] = useState(false);
  const locked = self || (account.role === 'PLATFORM_ADMIN' && !canGrantPlatformAdmin);
  const external = account.role === 'CLIENT_VIEWER';
  const roles = (external ? ['CLIENT_VIEWER' as const] : INTERNAL_ROLES).filter((r) => r !== 'PLATFORM_ADMIN' || canGrantPlatformAdmin || account.role === 'PLATFORM_ADMIN');
  const changeRole = (role: AccountRole) => void run(() => api.setUserRole(account.id, role)).then((r) => r && onChanged(`${account.name} is now ${ROLE_LABEL[role]}`));
  const toggle = () => {
    if (account.isActive && !window.confirm(tf("Deactivate {name}? They can no longer sign in.", { name: account.name }))) return;
    void run(() => api.setUserStatus(account.id, !account.isActive)).then((r) => r && onChanged(account.isActive ? tf("{name} deactivated", { name: account.name }) : tf("{name} reactivated", { name: account.name })));
  };
  return (
    <tr>
      <td>{account.name}{self && <span className="muted">  {t("(you)")}</span>}<div className="muted small">{account.email}</div><ErrorText error={error} /></td>
      <td>
        <select aria-label={tf("Role of {name}", { name: account.name })} value={account.role} disabled={locked || busy || external} onChange={(e) => changeRole(e.target.value as AccountRole)}>
          {roles.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
        </select>
      </td>
      <td>
        {[account.title, account.zone].filter(Boolean).join(' · ') || <span className="muted">—</span>}{' '}
        <button className="link-button" onClick={() => setEditing(true)} aria-label={`Edit job title of ${account.name}`}>{t("Edit")}</button>
        {lead && <div className="muted small">{tf("Team of {name}", { name: lead.name })}</div>}
        {editing && <ProfileDrawer account={account} leads={leads} onClose={() => setEditing(false)} onSaved={() => (setEditing(false), onChanged(`${account.name} updated`))} />}
      </td>
      {mail && <td>{external ? <span className="muted">—</span> : <MailboxCell account={account} mail={mail} onMailbox={onMailbox} />}</td>}
      <td><StatusBadge status={account.isActive ? 'active' : 'archived'} label={account.isActive ? t("Active") : t("Deactivated")} /></td>
      <td>{formatDate(account.createdAt)}</td>
      <td>{!locked && <button className={account.isActive ? 'link-button danger' : 'link-button'} disabled={busy} onClick={toggle}>{account.isActive ? t("Deactivate") : t("Reactivate")}</button>}</td>
    </tr>
  );
}

function MailboxCell({ account, mail, onMailbox }: { account: UserAccount; mail: MailSettings; onMailbox: (edit: MailboxEdit) => void }) {
  const m = mail.mailboxes.find((x) => x.kind === 'personal' && x.ownerId === account.id);
  const on = m && m.status !== 'disconnected';
  const start = () => onMailbox({ mailbox: m ?? null, kind: 'personal', ownerId: account.id, ownerName: account.name, address: m?.address ?? account.email, displayName: m?.displayName ?? account.name });
  return (
    <>
      {on ? <>{m.address} <span className={`badge tone-${m.status === 'connected' ? 'good' : 'bad'}`}>{m.status === 'connected' ? t("Connected") : t("Error")}</span></> : <span className="muted">{t("None")}</span>}{' '}
      {account.isActive && <button className="link-button" onClick={start} aria-label={tf("Mailbox of {name}", { name: account.name })}>{on ? t("Change") : t("Connect")}</button>}
    </>
  );
}

export function PeopleView({ route, user }: { route: Route; user: UserContext }) {
  const q = route.params.get('q') ?? '';
  const role = route.params.get('role') ?? '';
  const status = route.params.get('status') ?? 'active';
  const page = Number(route.params.get('page') ?? '1') || 1;
  const { data, error, reload } = useLoad(() => api.userAccounts({ q, role, status: status === 'all' ? undefined : status, page, limit: 25 }), [q, role, status, page]);
  const me = useLoad(() => api.me(), []);
  const leads = useLoad(() => api.userAccounts({ role: 'SALES_TEAM_LEAD', status: 'active', limit: 100 }), [data]);
  const org = useLoad(() => api.tenant(), []);
  const mail = useLoad(() => api.mailSettings().catch(() => null), []);
  const [mailbox, setMailbox] = useState<MailboxEdit | null>(null);
  const seatsFull = org.data?.maxSeats != null && (org.data.activeSeats ?? 0) >= org.data.maxSeats;
  const startInvite = route.params.get('invite') === '1';
  const [inviting, setInviting] = useState(startInvite);
  useEffect(() => {
    if (startInvite) setInviting(true);
  }, [startInvite]);
  const [invited, setInvited] = useState<{ email: string; password: string; profileSaved: boolean } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const canGrant = user.isPlatformAdmin;
  const available = data?.managementAvailable !== false;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;
  return (
    <ViewFrame
      title={t("People & access")}
      crumbs={[{ label: t("Symphony"), href: '#/symphony' }, { label: t("People & access") }]}
      actions={<button className="primary" disabled={!available} onClick={() => setInviting(true)}>{t("+ Invite person")}</button>}
    >
      {org.data?.maxSeats != null && (
        <p className={`callout${seatsFull ? ' bad' : ''}`}>
          {org.data.activeSeats ?? 0}  {t("of")} {org.data.maxSeats}  {t("seats in use on your Agera Vanguard licence.")}{seatsFull && t(" All seats are taken: deactivate a colleague or upgrade to Agera Symphony (Enterprise) to invite more people. Client users do not use a seat.")}
        </p>
      )}
      {!available && <p className="callout bad">{t("User management is not connected to the sign-in service yet. Ask your system administrator to run the latest update.")}</p>}
      {invited && (
        <div className="callout">
          <strong>{t("Invitation created for")} {invited.email}.</strong>  {t("Share this one-time password with them securely; they choose their own password at first sign-in:")}<code className="secret">{invited.password}</code>
          {!invited.profileSaved && <p className="error">{t("The job title, region or team lead could not be saved. Set them with Edit next to the person.")}</p>}
          <button className="link-button" onClick={() => setInvited(null)}>{t("Done")}</button>
        </div>
      )}
      {message && <p className="callout">{message}</p>}
      <div className="list-toolbar">
        <FilterChips
          value={status}
          onChange={(v) => navigate(withParams(route, { status: v === 'active' ? null : v, page: null }))}
          chips={[
            { value: 'active', label: t("Active") },
            { value: 'inactive', label: t("Deactivated") },
            { value: 'all', label: t("All") },
          ]}
        />
        <select aria-label={t("Filter by role")} value={role} onChange={(e) => navigate(withParams(route, { role: e.target.value || null, page: null }))}>
          <option value="">{t("All roles")}</option>
          {(Object.keys(ROLE_LABEL) as AccountRole[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
        </select>
        <SearchInput value={q} onChange={(v) => navigate(withParams(route, { q: v, page: null }))} placeholder={t("Search by name or e-mail")} />
      </div>
      {!data && <Loading error={error} />}
      {data && data.items.length === 0 && <EmptyState title={t("Nobody matches this filter")} />}
      {data && data.items.length > 0 && (
        <TableWrap><table className="grid">
          <thead><tr><th>{t("Person")}</th><th>{t("Security role")}</th><th>{t("Job title / function · region · team")}</th>{mail.data && <th>{t("Mailbox")}</th>}<th>{t("Status")}</th><th>{t("Added")}</th><th /></tr></thead>
          <tbody>
            {data.items.map((a) => (
              <AccountRow key={`${a.id}-${a.role}-${a.isActive}-${a.title}-${a.zone}-${a.teamLeadId}`} account={a} self={a.id === me.data?.id} canGrantPlatformAdmin={canGrant} leads={leads.data?.items ?? []} mail={mail.data ?? null} onMailbox={setMailbox} onChanged={(m) => (setMessage(m), reload())} />
            ))}
          </tbody>
        </table></TableWrap>
      )}
      {pages > 1 && (
        <div className="pager">
          <button className="secondary" disabled={page <= 1} onClick={() => navigate(withParams(route, { page: String(page - 1) }))}>{t("Previous")}</button>
          <span>{t("Page")} {page}  {t("of")} {pages}</span>
          <button className="secondary" disabled={page >= pages} onClick={() => navigate(withParams(route, { page: String(page + 1) }))}>{t("Next")}</button>
        </div>
      )}
      {mail.data && (
        <p className="muted small">{t("Mailboxes are connected here or in E-mail accounts, never by the person themselves.")} <a href="#/symphony/email-accounts">{t("Mail servers and shared mailboxes")}</a></p>
      )}
      {mailbox && mail.data && <MailboxDrawer edit={mailbox} domains={mail.data.domains.map((d) => d.domain)} people={[]} onClose={() => setMailbox(null)} onSaved={() => (setMailbox(null), mail.reload(), setMessage(t("Mailbox saved")))} />}
      {inviting && <InviteDrawer canGrantPlatformAdmin={canGrant} leads={leads.data?.items ?? []} onClose={() => setInviting(false)} onInvited={(email, password, profileSaved) => (setInviting(false), setInvited({ email, password, profileSaved }), reload())} />}
    </ViewFrame>
  );
}
