import { useEffect, useState, type ReactNode } from 'react';
import { api, downloadFile, viewFile, type ApiKey, type AuditChainCheck, type AuditLog, type AuditSubject, type LicenseTier, type Tenant } from '../api';
import { useUsers, userName } from '../directory';
import { auditActionLabel, formatDate, formatDateTime } from '../labels';
import { EmptyState, ViewFrame } from '../Layout';
import { navigate, type Route, withParams } from '../router';
import { editionName } from '../suites';
import { useShell } from '../shell';
import { userContext } from '../context';
import { DetailList, Drawer, ErrorText, Loading, useAction, useLoad, TableWrap } from '../ui';
import { locale, numberLocale, t as tr, tf, live } from '../i18n';

const SUITE_CRUMB = live(() => ({ label: tr("Symphony"), href: '#/symphony' }));

function Tile({ href, value, label, tone }: { href: string; value: string; label: string; tone?: string }) {
  return (
    <a className={`tile ${tone ?? ''}`} href={href}>
      <strong>{value}</strong>
      <span>{label}</span>
    </a>
  );
}

export function SymphonyOverview() {
  const workOrders = useLoad(() => api.workOrders());
  const visits = useLoad(() => api.visits());
  // Field representatives cannot read agreements, alerts or the activity log; skip those tiles instead of asking and getting 403.
  const limited = userContext().jobRole === 'FIELD_REPRESENTATIVE';
  const agreements = useLoad(() => (limited ? Promise.resolve(undefined) : api.agreements()));
  const alerts = useLoad(() => (limited ? Promise.resolve(undefined) : api.alerts()));
  // Account managers can't read the activity log either.
  const noActivity = limited || userContext().jobRole === 'ACCOUNT_MANAGER';
  const activity = useLoad(() => (noActivity ? Promise.resolve(undefined) : api.auditLogs(1, 8)));
  const users = useUsers();
  const n = (v: number | undefined) => (v === undefined ? '—' : String(v));
  const alertCount = alerts.data?.anomalies.length;
  return (
    <ViewFrame title={tr("Overview")} crumbs={[{ label: tr("Symphony") }]} subtitle={tr("Key figures across Nexus and RetailPower")}>
      <div className="tiles">
        {!limited && <Tile href="#/symphony/alerts" value={n(alertCount)} label={tr("Open alerts")} tone={alertCount ? 'bad' : undefined} />}
        {!limited && <Tile href="#/nexus/agreements?status=pending_approval" value={n(agreements.data?.filter((a) => a.status === 'pending_approval').length)} label={tr("Agreements awaiting approval")} />}
        <Tile href="#/retailpower/work-orders" value={n(workOrders.data?.items.filter((w) => w.status === 'PENDING' || w.status === 'IN_PROGRESS').length)} label={tr("Open work orders")} />
        <Tile href="#/retailpower/store-visits" value={n(visits.data?.items.filter((v) => v.status === 'PLANNED' || v.status === 'IN_PROGRESS').length)} label={tr("Planned and ongoing store visits")} />
      </div>
      {!noActivity && (<>
      <div className="section-head">
        <h2 className="section-title"><a href="#/symphony/activity">{tr("Activity Log")}</a></h2>
        <a href="#/symphony/activity">{tr("View full activity log")}</a>
      </div>
      {!activity.data && <Loading error={activity.error} />}
      {activity.data && (
        <ol className="timeline">
          {activity.data.items.map((a) => (
            <li key={a.id}>
              <time>{formatDateTime(a.createdAt)}</time>
              <span>{auditActionLabel(a.action)}</span>
              <span className="muted">{userName(users, a.userId, 'System')}</span>
            </li>
          ))}
        </ol>
      )}
      </>)}
    </ViewFrame>
  );
}

const PAGE_SIZE = 50;

const AUDIT_TARGETS: [key: string, label: string, href: (id: string) => string][] = [
  ['dealId', 'Deal', (id) => `/nexus/deals/${id}`],
  ['agreementId', 'Agreement', (id) => `/nexus/agreements/${id}`],
  ['roomId', 'Client room', (id) => `/nexus/client-rooms/${id}`],
  ['clientRoomId', 'Client room', (id) => `/nexus/client-rooms/${id}`],
  ['dsrId', 'Client room', (id) => `/nexus/client-rooms/${id}`],
  ['eventId', 'Agenda item', (id) => `/symphony/agenda?event=${id}`],
  ['approvalId', 'Approval', (id) => `/symphony/approvals/${id}`],
  ['automationId', 'Automation', (id) => `/symphony/automations/${id}`],
  ['exceptionId', 'Issue', (id) => `/symphony/issues/${id}`],
  ['clientId', 'Client', (id) => `/nexus/clients/${id}`],
];

/** The record an activity entry is about, with a link to open it. */
function auditTarget(details: Record<string, unknown> | null): { label: string; href: string } | null {
  if (!details) return null;
  for (const [key, label, href] of AUDIT_TARGETS) {
    const id = details[key];
    if (typeof id !== 'string') continue;
    const name = [details.name, details.title].find((v): v is string => typeof v === 'string' && v.trim() !== '');
    return { label: name ? `${tr(label)}: ${name}` : tr(label), href: href(id) };
  }
  return null;
}

export function ActivityLogView({ route }: { route: Route }) {
  const users = useUsers();
  const page = Math.max(1, Number(route.params.get('page') ?? '1') || 1);
  const mine = route.params.get('mine') === '1';
  const { data, error } = useLoad(() => api.auditLogs(page, PAGE_SIZE, mine), [page, mine]);
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;
  const [chain, setChain] = useState<AuditChainCheck | null>(null);
  const [open, setOpen] = useState<AuditLog | null>(null);
  const check = useAction();
  const verify = () => void check.run(() => api.verifyAuditChain()).then((r) => r && setChain(r));
  return (
    <ViewFrame
      title={tr("Activity log")}
      crumbs={[SUITE_CRUMB, { label: tr("Activity log") }]}
      subtitle={tr("Every change in this organisation, newest first. Entries can't be changed or deleted: each one is sealed with a SHA-256 fingerprint linked to the previous entry.")}
      actions={<button className="secondary" disabled={check.busy} onClick={verify}>{check.busy ? tr("Checking…") : tr("Check chain")}</button>}
    >
      <div className="segmented" role="group" aria-label={tr("Show")}>
        <button className={mine ? '' : 'active'} aria-pressed={!mine} onClick={() => navigate(withParams(route, { mine: null, page: null }))}>{tr("All activity")}</button>
        <button className={mine ? 'active' : ''} aria-pressed={mine} onClick={() => navigate(withParams(route, { mine: '1', page: null }))}>{tr("My activity only")}</button>
      </div>
      <ErrorText error={check.error} />
      {chain && (chain.intact
        ? <p className="callout good">{tr("Chain intact: all")} {chain.checked.toLocaleString(numberLocale())} {tr("entries match their fingerprints.")}</p>
        : <p className="callout bad">{tr("Chain broken at entry")} #{chain.firstBrokenSeq} {tr("of")} {chain.checked.toLocaleString(numberLocale())}. {tr("An entry was changed outside Agera. Contact your platform administrator.")}</p>)}
      {!data && <Loading error={error} />}
      {data?.items.length === 0 && <EmptyState title={tr("No activity recorded yet")} />}
      {data && data.items.length > 0 && (
        <>
          <TableWrap><table className="grid">
            <thead>
              <tr>
                <th className="col-when">{tr("When")}</th>
                <th className="col-who">{tr("Who")}</th>
                <th>{tr("What")}</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((a) => (
                <tr key={a.id}>
                  <td>{formatDateTime(a.createdAt)}</td>
                  <td>{userName(users, a.userId, 'System')}</td>
                  <td>
                    {auditActionLabel(a.action)}
                    {(() => { const target = auditTarget(a.details); return target && <> · <a href={`#${target.href}`}>{target.label}</a></>; })()}
                    {a.action !== 'user.profile_fetched' && <> · <button type="button" className="link-button" onClick={() => setOpen(a)}>{tr("View")}</button></>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table></TableWrap>
          {open && <AuditEntryDrawer log={open} who={userName(users, open.userId, 'System')} onClose={() => setOpen(null)} />}
          <div className="pager">
            <button className="secondary" disabled={page <= 1} onClick={() => navigate(withParams(route, { page: page > 2 ? String(page - 1) : null }))}>{tr("← Newer")}</button>
            <span>{tr("Page")} {page}  {tr("of")} {pages}</span>
            <button className="secondary" disabled={page >= pages} onClick={() => navigate(withParams(route, { page: String(page + 1) }))}>{tr("Older →")}</button>
          </div>
        </>
      )}
    </ViewFrame>
  );
}

const ID_KEY = /(Id|KeycloakId)$/;
const humanKey = (k: string) => k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()).toLowerCase().replace(/^./, (c) => c.toUpperCase());
const hash = (v: string) => <code style={{ wordBreak: 'break-all', fontSize: '0.8rem' }}>{v}</code>;
const show = (v: unknown): string => (Array.isArray(v) ? v.map(show).join(', ') : v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v));

/** What the entry records, in plain words: status moves, changed fields and the other logged values. */
function auditChanges(details: Record<string, unknown> | null): [string, string][] {
  if (!details) return [];
  const out: [string, string][] = [];
  const from = details.from ?? details.previousStatus ?? details.previousRole;
  const to = details.to ?? details.newStatus ?? details.newRole;
  if (to !== undefined) out.push([tr("Change"), `${from === undefined || from === null ? '—' : show(from)} → ${show(to)}`]);
  if (Array.isArray(details.changes)) out.push([tr("Fields changed"), details.changes.map((c) => humanKey(String(c))).join(', ')]);
  if (Array.isArray(details.fields)) out.push([tr("Fields changed"), details.fields.map((c) => humanKey(String(c))).join(', ')]);
  const skip = new Set(['from', 'to', 'previousStatus', 'newStatus', 'previousRole', 'newRole', 'changes', 'fields', 'apiKeyId']);
  for (const [k, v] of Object.entries(details)) {
    if (skip.has(k) || ID_KEY.test(k) || v === null || v === undefined || v === '') continue;
    out.push([tr(humanKey(k)), show(v)]);
  }
  return out;
}

/** Screen to open for entries that aren't about one stored record. */
const ACTION_SCREENS: [prefix: string, label: string, href: string][] = [
  ['report.', 'Reports', '/symphony/reports'],
  ['shift.hours_exported', 'Validated hours', '/retailpower/hours'],
  ['retention_policy.', 'Retention', '/symphony/retention'],
  ['clients.bulk_imported', 'Clients', '/nexus/clients'],
  ['print.', 'Print & Scan', '/nexus/print'],
  ['mail_merge.', 'Mail merge', '/nexus/mail-merge'],
  ['mail.', 'Mail merge', '/nexus/mail-merge'],
  ['user.', 'People', '/symphony/people'],
  ['tenant.', 'Organisations', '/symphony/organisations'],
];

function actionScreen(log: AuditLog): { label: string; href: string } | null {
  const d = log.details ?? {};
  const route = [d.link, d.contextRoute].find((v): v is string => typeof v === 'string' && v.startsWith('/') && v.length > 1);
  if (route && log.action !== 'access.denied') return { label: tr("Screen"), href: route };
  const hit = ACTION_SCREENS.find(([p]) => log.action.startsWith(p));
  return hit ? { label: tr(hit[1]), href: hit[2] } : null;
}

function SubjectPhoto({ path }: { path: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let url: string | null = null;
    api.photoBlob(path).then((b) => setSrc((url = URL.createObjectURL(b))), () => setSrc(null));
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [path]);
  return src ? <a href={src} target="_blank" rel="noreferrer"><img className="audit-photo" src={src} alt={tr("Visit photo")} style={{ maxWidth: '100%', borderRadius: 8 }} /></a> : <p className="muted">{tr("Loading…")}</p>;
}

function SubjectCard({ s, onClose }: { s: AuditSubject; onClose: () => void }) {
  const file = useAction();
  const openFile = () => s.file && void file.run(() => (s.file!.view ? viewFile(s.file!.path) : downloadFile(s.file!.path, s.file!.name)));
  return (
    <section className="card" style={{ marginBottom: 12 }}>
      <h3 style={{ margin: '0 0 6px' }}>{tr(s.type)}{s.title ? `: ${s.title}` : ''}</h3>
      {!s.exists && <p className="callout bad">{tr("This item has since been deleted. What was logged is shown above.")}</p>}
      {s.facts.length > 0 && <DetailList items={s.facts.map(([k, v]) => [tr(k), /SHA-256/.test(k) ? hash(v) : v] as [string, ReactNode])} />}
      {s.image && <SubjectPhoto path={s.image} />}
      <ErrorText error={file.error} />
      <div className="actions" style={{ display: 'flex', gap: 8, marginTop: 8 }}>
        {s.file && <button className="secondary" disabled={file.busy} onClick={openFile}>{s.file.view ? tr("Open document") : tr("Download document")}</button>}
        {s.href && <a className="button primary" href={`#${s.href}`} onClick={onClose}>{tr("Open")} →</a>}
      </div>
    </section>
  );
}

/** The activity-log pop-up: what happened, the item it is about and the entry's sealed fingerprint. */
function AuditEntryDrawer({ log, who, onClose }: { log: AuditLog; who: string; onClose: () => void }) {
  const { data, error } = useLoad(() => api.auditEntry(log.id), [log.id]);
  const changes = auditChanges(log.details);
  return (
    <Drawer title={auditActionLabel(log.action)} onClose={onClose}>
      <h3 className="section-title">{tr("What happened")}</h3>
      <DetailList items={[[tr("When"), formatDateTime(log.createdAt)], [tr("Who"), who], ...changes]} />
      {!data && <Loading error={error} />}
      {data && (
        <>
          {data.subjects.length > 0 && <h3 className="section-title">{data.subjects.length > 1 ? tr("The items involved") : tr("The item involved")}</h3>}
          {data.subjects.map((s) => <SubjectCard key={`${s.key}:${s.id}`} s={s} onClose={onClose} />)}
          {data.subjects.length === 0 && log.action === 'access.denied' && <p className="muted">{tr("Nothing was opened or changed: the request was refused.")}</p>}
          {data.subjects.length === 0 && (() => {
            const screen = actionScreen(log);
            return screen && <p><a className="button secondary" href={`#${screen.href}`} onClick={onClose}>{tr("Open")}: {screen.label} →</a></p>;
          })()}
          <h3 className="section-title">{tr("Proof")}</h3>
          {data.sealed && data.linked
            ? <p className="callout good">{tr("Sealed and unchanged: this entry still matches its SHA-256 fingerprint and its link to the previous entry.")}</p>
            : <p className="callout bad">{tr("This entry no longer matches its fingerprint. It was changed outside Agera.")}</p>}
          <DetailList items={[[tr("Entry number"), `#${data.seq}`], [tr("Fingerprint (SHA-256)"), hash(data.rowHash)], [tr("Previous entry's fingerprint"), data.prevHash ? hash(data.prevHash) : '—']]} />
        </>
      )}
    </Drawer>
  );
}

export function OrganisationsView({ route }: { route: Route }) {
  const { openNew } = useShell();
  const { data, error } = useLoad(() => api.tenant());
  const all = useLoad(() => api.tenants(), []);
  const created = route.params.get('created');
  return (
    <ViewFrame title={tr("Organisations")} crumbs={[SUITE_CRUMB, { label: tr("Organisations") }]} actions={<button className="primary" onClick={() => openNew('organisation')}>{tr("+ New organisation")}</button>}>
      {created && <p className="callout good">{tr("Organisation “")}{created}{tr("” was created. Its users get access when they sign in with an e-mail address at its domain.")}</p>}
      <h2 className="section-title">{tr("Your organisation")}</h2>
      {!data && <Loading error={error} />}
      {data && (
        <DetailList
          items={[
            ['Name', data.name],
            ['E-mail domain', data.domain],
            ['Edition', editionName(data.licenseTier)],
            ['Seats', data.maxSeats ? `${data.activeSeats ?? '?'} of ${data.maxSeats} in use` : `${data.activeSeats ?? '?'} in use (unlimited)`],
            ['Created', formatDate(data.createdAt)],
          ]}
        />
      )}
      <h2 className="section-title">{tr("Editions")}</h2>
      <p className="muted">{tr("Vanguard is the mid-market edition (up to 50 seats); Symphony is the Enterprise edition. Changing the edition re-brands the interface and applies its limits immediately, without moving any data.")}</p>
      {all.data && <EditionTable tenants={all.data} currentId={data?.id} onChanged={all.reload} />}
    </ViewFrame>
  );
}

function EditionTable({ tenants, currentId, onChanged }: { tenants: Tenant[]; currentId?: string; onChanged: () => void }) {
  const { notify } = useShell();
  const { busy, error, run } = useAction();
  const change = (t: Tenant, licenseTier: LicenseTier) => {
    if (!window.confirm(tf("Switch {name} to {edition}?", { name: t.name, edition: editionName(licenseTier) }))) return;
    void run(() => api.setLicense(t.id, { licenseTier })).then((r) => {
      if (!r) return;
      if (t.id === currentId) window.location.reload();
      else (notify(tf("{name} is now on {edition}", { name: t.name, edition: editionName(licenseTier) })), onChanged());
    });
  };
  return (
    <>
      <ErrorText error={error} />
      <TableWrap><table className="grid">
        <thead><tr><th>{tr("Organisation")}</th><th>{tr("Edition")}</th><th>{tr("Seat limit")}</th><th /></tr></thead>
        <tbody>
          {tenants.map((t) => (
            <tr key={t.id}>
              <td>{t.name}<div className="muted small">{t.domain}</div></td>
              <td>{t.licenseTier === 'vanguard' ? tr("Vanguard") : tr("Symphony (Enterprise)")}</td>
              <td>{t.maxSeats ?? tr("Unlimited")}</td>
              <td>
                <button className="secondary small" disabled={busy} onClick={() => change(t, t.licenseTier === 'vanguard' ? 'symphony' : 'vanguard')}>
                  {t.licenseTier === 'vanguard' ? tr("Upgrade to Symphony") : tr("Switch to Vanguard")}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table></TableWrap>
    </>
  );
}

function KeyRow({ apiKey, onRevoked, canManage }: { apiKey: ApiKey; onRevoked: () => void; canManage: boolean }) {
  const { notify } = useShell();
  const { busy, error, run } = useAction();
  const expired = apiKey.expiresAt !== null && new Date(apiKey.expiresAt) < new Date();
  const revoke = () =>
    window.confirm(tf("Revoke “{name}”? Systems using this key lose access immediately.", { name: apiKey.name })) &&
    void run(() => api.revokeApiKey(apiKey.id)).then((r) => r !== undefined && (notify(tf("Integration key “{name}” revoked", { name: apiKey.name })), onRevoked()));
  return (
    <tr>
      <td>{apiKey.partyName ?? '—'}</td>
      <td>{apiKey.name}</td>
      <td><code>{apiKey.keyPrefix}…</code></td>
      <td>{formatDate(apiKey.createdAt)}</td>
      <td>{apiKey.expiresAt ? <span className={expired ? 'bad' : undefined}>{formatDate(apiKey.expiresAt)}{expired ? tr(" (expired)") : ''}</span> : tr("No expiry")}</td>
      <td>
        {canManage && <button className="secondary danger small" disabled={busy} onClick={revoke}>{tr("Revoke")}</button>}
        {error && <span className="error">{error}</span>}
      </td>
    </tr>
  );
}

export function IntegrationsView({ route, canManage }: { route: Route; canManage: boolean }) {
  const { openNew } = useShell();
  const created = route.params.get('created');
  const { data, error, reload } = useLoad(() => api.apiKeys(), [created]);
  return (
    <ViewFrame
      title={tr("Integrations")}
      crumbs={[SUITE_CRUMB, { label: tr("Integrations") }]}
      subtitle={canManage ? tr("Integration keys let external portals read work orders, store visits and reports of this organisation") : tr("Integration keys let external portals read work orders, store visits and reports of this organisation. Read-only: only a platform administrator can add or revoke keys.")}
      actions={canManage && <button className="primary" onClick={() => openNew('integration_key')}>{tr("+ New integration key")}</button>}
    >
      {!data && <Loading error={error} />}
      {data?.items.length === 0 && (
        <EmptyState title={tr("No integration keys yet")} action={canManage && <button className="primary" onClick={() => openNew('integration_key')}>{tr("+ New integration key")}</button>}>
          {tr("Create a key for each external portal or system that needs read access.")}</EmptyState>
      )}
      {data && data.items.length > 0 && (
        <TableWrap><table className="grid">
          <thead>
            <tr>
              <th>{tr("Integrated party")}</th>
              <th>{tr("Key name")}</th>
              <th>{tr("Key starts with")}</th>
              <th>{tr("Created")}</th>
              <th>{tr("Expires")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.items.map((k) => (
              <KeyRow key={k.id} apiKey={k} onRevoked={reload} canManage={canManage} />
            ))}
          </tbody>
        </table></TableWrap>
      )}
      <ErrorText error={null} />
    </ViewFrame>
  );
}
