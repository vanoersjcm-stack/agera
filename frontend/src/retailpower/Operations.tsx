/** Wave B: RetailPower back office — dashboard, crew directory, validated hours, fleet, apparel, RMA and stock rotation claims. */
import { type FormEvent, useEffect, useMemo, useState } from 'react';
import {
  api, type ApparelAssignment, type ClaimStatus, type CrewAvailability, type CrewMember, type OpsDashboard, type PoBilling, type PoCategory, type PurchaseOrder, type RackjobCheck, type ReturnChannel,
  type RmaCase, type RmaStatus, type RotationRule, type SwapRatio, type Shift, type StockClaim, type VehicleAllocation, type VehicleSide,
  type Gender, type NlRegion, type RoundStop, type WorkspaceSettings,
} from '../api';
import { canEditFinancePlans } from '../suites';
import { moduleOn } from '../workspace';
import { WorkflowStepper } from '../WorkflowStepper';
import { ComposeDrawer, MailAction, useMyMailbox } from '../mail/Mail';
import { userContext } from '../context';
import { formatAmount } from '../format';
import { useClients, useUsers } from '../directory';
import { formatDate, formatDateTime } from '../labels';
import { EmptyState, ViewFrame } from '../Layout';
import { Drawer, ErrorText, Field, FilterChips, FormActions, includesText, Loading, SearchInput, StatusBadge, Tabs, useAction, useLoad, TableWrap } from '../ui';
import { LANGUAGES, numberLocale, t, tf, live } from '../i18n';

const SUITE = live(() => ({ label: t("RetailPower"), href: '#/retailpower' }));
const SIDES: VehicleSide[] = ['front', 'back', 'left', 'right'];
const SIDE_LABEL: Record<VehicleSide, string> = live(() => ({ front: t("Front"), back: t("Back"), left: t("Left side"), right: t("Right side") }));
const AVAILABILITY_LABEL: Record<CrewAvailability, string> = live(() => ({ available: t("Available"), busy: t("Busy"), on_leave: t("On leave"), inactive: t("Inactive") }));
const DAY_LABEL = live(() => ([t("Mon"), t("Tue"), t("Wed"), t("Thu"), t("Fri"), t("Sat"), t("Sun")]));
const SHIFT_LABEL: Record<string, string> = live(() => ({ pending: t("Awaiting sign-off"), approved: t("Approved"), rejected: t("Rejected") }));
const VEHICLE_LABEL: Record<string, string> = live(() => ({ pending_check: t("Pending 4-photo check"), active: t("Vehicle active"), returned: t("Vehicle returned") }));
const CHANNEL_LABEL: Record<ReturnChannel, string> = live(() => ({ merchandiser: t("Merchandiser / rackjobber"), store: t("Direct return by store") }));

/** Return channel picker; the tracking/reference field only appears for direct returns by the store. */
function ChannelFields({ channel, tracking, onChannel, onTracking }: { channel: ReturnChannel; tracking: string; onChannel: (c: ReturnChannel) => void; onTracking: (v: string) => void }) {
  return (
    <>
      <select aria-label={t("Shipping mode")} title={t("Shipping mode")} value={channel} onChange={(e) => onChannel(e.target.value as ReturnChannel)}>
        {(Object.keys(CHANNEL_LABEL) as ReturnChannel[]).map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}
      </select>
      {channel === 'store' && <input aria-label={t("Tracking reference")} title={t("The track & trace code on the carrier's shipping label (PostNL, DHL …) that the store sends the goods with")} placeholder={t("Carrier track & trace code (optional)")} maxLength={100} value={tracking} onChange={(e) => onTracking(e.target.value)} />}
    </>
  );
}

function ChannelCell({ channel, tracking }: { channel: ReturnChannel; tracking: string | null }) {
  return <td>{CHANNEL_LABEL[channel]}{tracking && <><br /><span className="muted small">{tracking}</span></>}</td>;
}

const RMA_LABEL: Record<RmaStatus, string> = live(() => ({ open: t("Open"), approved: t("Approved"), shipped: t("Shipped back"), credited: t("Credited"), rejected: t("Rejected") }));
const RMA_FLOW: RmaStatus[] = ['open', 'approved', 'shipped', 'credited'];
const RMA_NEXT: Record<RmaStatus, RmaStatus[]> = { open: ['approved', 'rejected'], approved: ['shipped', 'rejected'], shipped: ['credited', 'rejected'], credited: [], rejected: [] };
const RMA_REASON: Record<string, string> = live(() => ({ damaged: t("Damaged"), defective: t("Defective"), wrong_delivery: t("Wrong delivery"), expired: t("Expired"), recall: t("Recall"), other: t("Other") }));
const CLAIM_LABEL: Record<ClaimStatus, string> = live(() => ({ submitted: t("Submitted"), approved: t("Approved"), rejected: t("Rejected"), paid: t("Paid") }));
const CLAIM_NEXT: Record<ClaimStatus, ClaimStatus[]> = { submitted: ['approved', 'rejected'], approved: ['paid'], rejected: [], paid: [] };
const CLAIM_TYPE: Record<string, string> = live(() => ({ price_protection: t("Price protection"), damaged: t("Damaged"), expired: t("Expired"), shrinkage: t("Shrinkage"), other: t("Other") }));
const APPAREL_ITEM: Record<string, string> = live(() => ({ polo: t("Polo shirt"), jacket: t("Jacket"), trousers: t("Trousers"), cap: t("Cap"), shoes: t("Safety shoes"), badge: t("Badge"), other: t("Other") }));

const today = () => new Date().toISOString().slice(0, 10);
const num = (n: number | null | undefined, digits = 0) => (n === null || n === undefined ? '—' : n.toLocaleString(numberLocale(), { maximumFractionDigits: digits }));
const euro = (v: string | number) => Number(v).toLocaleString(numberLocale(), { style: 'currency', currency: 'EUR' });

function useStores() {
  return useLoad(() => api.stores().then((p) => p.items)).data ?? [];
}

function Photo({ url, alt }: { url: string; alt: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let obj: string | null = null;
    api.photoBlob(url).then((blob) => {
      obj = URL.createObjectURL(blob);
      setSrc(obj);
    }, () => setSrc(null));
    return () => {
      if (obj) URL.revokeObjectURL(obj);
    };
  }, [url]);
  return src ? <a href={src} target="_blank" rel="noreferrer"><img src={src} alt={alt} /></a> : <div className="photo-placeholder">{t("Loading…")}</div>;
}

/* ---------- Back office dashboard ---------- */

export function BackOfficeView() {
  const { data, error } = useLoad<OpsDashboard>(() => api.opsDashboard());
  const k = data?.kpis;
  return (
    <ViewFrame title={t("Back office")} subtitle={t("Last 30 days across all chains")} crumbs={[SUITE, { label: t("Back office") }]}>
      {!data && <Loading error={error} />}
      {data && k && (
        <>
          <div className="kpi-grid" aria-label={t("KPIs across chains")}>
            <div className="kpi kpi-purple"><span>{t("Chains")}</span><strong><a href="#/retailpower/back-office" onClick={(e) => { e.preventDefault(); document.getElementById('chain-performance')?.scrollIntoView({ behavior: 'smooth' }); }}>{num(k.chains)}</a></strong></div>
            <div className="kpi kpi-indigo"><span>{t("Stores")}</span><strong><a href="#/retailpower/stores">{num(k.stores)}</a></strong></div>
            <div className="kpi kpi-blue"><span>{t("Visits completed")}</span><strong><a href="#/retailpower/store-visits?status=COMPLETED">{num(k.completed30)} / {num(k.visits30)}</a></strong></div>
            <div className="kpi kpi-emerald"><span>{t("Average compliance")}</span><strong><a href="#/retailpower/stores?compliance=not_compliant">{k.compliancePercent === null ? '—' : `${num(k.compliancePercent)}%`}</a></strong></div>
            <div className="kpi kpi-purple"><span>{t("Photos")}</span><strong>{num(k.photos30)}</strong></div>
            <div className="kpi kpi-indigo"><span>{t("Hours awaiting sign-off")}</span><strong><a href="#/retailpower/hours">{num(k.pendingShifts)}</a></strong></div>
            <div className="kpi kpi-blue"><span>{t("Open returns / claims")}</span><strong><a href="#/retailpower/fleet">{num(k.openRma)} / {num(k.openClaims)}</a></strong></div>
            <div className="kpi kpi-emerald"><span>{t("Crew available")}</span><strong><a href="#/retailpower/crew?availability=available">{num(k.availableCrew)}</a></strong></div>
          </div>
          <section className="card-panel" id="chain-performance">
            <h2>{t("Chain performance")}</h2>
            {(

              <TableWrap>
                <table className="grid">
                  <thead><tr><th>{t("Chain")}</th><th>{t("Stores")}</th><th>{t("Visits")}</th><th>{t("Completed")}</th><th>{t("Compliant")}</th><th>{t("Not compliant")}</th><th title={t("Stores without a compliance check yet")}>{t("Not checked yet")}</th><th>{t("Photos")}</th><th>{t("Last visit")}</th></tr></thead>
                  <tbody>
                    {data.chains.length === 0 && (
                      <tr className="muted"><td>{t("No chains yet")}</td><td>0</td><td>0</td><td>0</td><td>0</td><td>0</td><td>0</td><td>0</td><td>—</td></tr>
                    )}
                    {data.chains.map((c) => (
                      <tr key={c.clientId ?? 'none'}>
                        <td>{c.clientId ? <a href={`#/nexus/clients/${c.clientId}`}>{c.chain}</a> : c.chain ? t(c.chain) : <span className="muted">{t("No chain")}</span>}</td>
                        <td>{num(c.stores)}</td><td>{num(c.visits30)}</td><td>{num(c.completed30)}</td><td>{num(c.compliant)}</td>
                        <td>{c.nonCompliant > 0 ? <StatusBadge status="not_compliant" label={num(c.nonCompliant)} /> : 0}</td>
                        <td>{num(Math.max(0, c.stores - c.compliant - c.nonCompliant))}</td>
                        <td>{num(c.photos30)}</td><td>{c.lastVisit ? formatDate(c.lastVisit) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </section>
          <section className="card-panel">
            <h2>{t("Photo audit gallery")}</h2>
            {data.photos.length === 0 ? <p className="muted">{t("No visit photos yet.")}</p> : (
              <div className="photos">
                {data.photos.map((p) => (
                  <figure className="photo" key={p.id}>
                    <Photo url={p.url} alt={t("Visit photo")} />
                    <figcaption><a href={`#/retailpower/store-visits/${p.visitId}`}>{p.storeName}</a>{p.chain ? ` · ${p.chain}` : ''}<br />{formatDate(p.visitDate)}{p.repName ? ` · ${p.repName}` : ''}</figcaption>
                  </figure>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </ViewFrame>
  );
}

/* ---------- Crew directory ---------- */

function tagList(value: string): string[] {
  return [...new Set(value.split(',').map((s) => s.trim()).filter(Boolean))];
}

const GENDER_LABEL: Record<Gender, string> = live(() => ({ female: t("Female"), male: t("Male"), other: t("Other") }));
const NL_REGIONS: NlRegion[] = ['N', 'O', 'Z', 'W', 'M'];
const NL_REGION_LABEL: Record<NlRegion, string> = live(() => ({ N: t("North"), O: t("East"), Z: t("South"), W: t("West"), M: t("Middle") }));
const languageName = (code: string) => LANGUAGES.find((l) => l.code === code)?.name ?? code;
const lastNameOf = (c: CrewMember) => c.lastName || c.name.split(' ').slice(-1)[0];
const firstNameOf = (c: CrewMember) => (c.lastName ? c.firstName ?? '' : c.name.split(' ').slice(0, -1).join(' '));

function CrewForm({ member, onDone, onCancel }: { member: CrewMember | null; onDone: () => void; onCancel: () => void }) {
  const users = useUsers();
  const [userId, setUserId] = useState(member?.userId ?? '');
  const [contractType, setContractType] = useState(member?.contractType ?? 'fixed');
  const [availability, setAvailability] = useState<CrewAvailability>(member?.availability ?? 'available');
  const original = member?.languages ?? [];
  const [langs, setLangs] = useState<string[]>([...original, '', '', ''].slice(0, 3));
  const [certs, setCerts] = useState((member?.brandCertifications ?? []).join(', '));
  const [days, setDays] = useState<number[]>(member?.availableDays ?? [1, 2, 3, 4, 5]);
  const [homeRegion, setHomeRegion] = useState(member?.homeRegion ?? '');
  const [phone, setPhone] = useState(member?.phone ?? '');
  const [gender, setGender] = useState<Gender | ''>(member?.gender ?? '');
  const [country, setCountry] = useState(member?.residenceCountry ?? 'NL');
  const [region, setRegion] = useState<NlRegion | ''>(member?.residenceRegion ?? '');
  const [licence, setLicence] = useState(member?.drivingLicenceValid ?? false);
  const { busy, error, run } = useAction();
  const inNl = country.trim().toUpperCase() === 'NL';
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const languages = [...new Set(langs.filter(Boolean))];
    const body: Partial<CrewMember> = {
      contractType, availability, brandCertifications: tagList(certs), availableDays: days, homeRegion: homeRegion || null, phone: phone || null,
      gender: gender || null, residenceCountry: country.trim().toUpperCase() || null, residenceRegion: inNl ? region || null : null, drivingLicenceValid: licence,
      ...(JSON.stringify(languages) !== JSON.stringify(original) ? { languages } : {}),
    };
    const ok = await run(() => (member ? api.updateCrew(member.id, body) : api.createCrew({ ...body, languages, userId })));
    if (ok) onDone();
  };
  const languageOptions = (current: string) => [...LANGUAGES.map((l) => l.code as string), ...(current && !LANGUAGES.some((l) => l.code === current) ? [current] : [])];
  return (
    <form onSubmit={submit}>
      {!member && (
        <Field label={t("Person")}>
          <select required value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">{t("Choose…")}</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.email})</option>)}
          </select>
        </Field>
      )}
      <Field label={t("Gender")}>
        <select value={gender} onChange={(e) => setGender(e.target.value as Gender | '')}>
          <option value="">—</option>
          {Object.entries(GENDER_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </Field>
      <Field label={t("Residence country")} hint={t("Two-letter code, e.g. NL")}>
        <input value={country} maxLength={2} size={4} onChange={(e) => setCountry(e.target.value.toUpperCase())} />
      </Field>
      {inNl && (
        <Field label={t("Residence region (NL)")}>
          <select value={region} onChange={(e) => setRegion(e.target.value as NlRegion | '')}>
            <option value="">—</option>
            {NL_REGIONS.map((r) => <option key={r} value={r}>{r} – {NL_REGION_LABEL[r]}</option>)}
          </select>
        </Field>
      )}
      <Field label={t("Languages")} hint={t("Up to 3 languages")}>
        <div className="inline-fields">
          {langs.map((l, i) => (
            <select key={i} aria-label={tf("Language {n}", { n: i + 1 })} value={l} onChange={(e) => setLangs(langs.map((x, j) => (j === i ? e.target.value : x)))}>
              <option value="">—</option>
              {languageOptions(l).map((code) => <option key={code} value={code}>{languageName(code)}</option>)}
            </select>
          ))}
        </div>
      </Field>
      <Field label={t("Brand specs")} hint={t("Comma-separated")}><input value={certs} onChange={(e) => setCerts(e.target.value)} /></Field>
      <label className="check-row"><input type="checkbox" checked={licence} onChange={(e) => setLicence(e.target.checked)} /> {t("Driving licence is valid")}</label>
      <Field label={t("Contract")}>
        <select value={contractType} onChange={(e) => setContractType(e.target.value as 'fixed' | 'flex')}>
          <option value="fixed">{t("Fixed")}</option><option value="flex">{t("Flex")}</option>
        </select>
      </Field>
      <Field label={t("Availability")}>
        <select value={availability} onChange={(e) => setAvailability(e.target.value as CrewAvailability)}>
          {Object.entries(AVAILABILITY_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </Field>
      <Field label={t("Working days")}>
        <div className="chip-row">
          {DAY_LABEL.map((d, i) => (
            <label key={d} className="check-row"><input type="checkbox" checked={days.includes(i + 1)} onChange={(e) => setDays(e.target.checked ? [...days, i + 1].sort() : days.filter((x) => x !== i + 1))} /> {d}</label>
          ))}
        </div>
      </Field>
      <Field label={t("Work area")} hint={t("Optional: area this person usually works in")}><input value={homeRegion} maxLength={100} onChange={(e) => setHomeRegion(e.target.value)} /></Field>
      <Field label={t("Phone")}><input value={phone} maxLength={40} onChange={(e) => setPhone(e.target.value)} /></Field>
      <ErrorText error={error} />
      <FormActions busy={busy} submitLabel={member ? t("Save") : t("Add to crew")} onCancel={onCancel} />
    </form>
  );
}

export function CrewView({ initialAvailability }: { initialAvailability?: string | null }) {
  const list = useLoad(() => api.crew());
  const loadedAt = useMemo(() => new Date().toISOString(), [list.data]);
  const [availability, setAvailability] = useState(initialAvailability || 'all');
  const [language, setLanguage] = useState('');
  const [region, setRegion] = useState('');
  const [licence, setLicence] = useState('all');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [room, setRoom] = useState<CrewMember | null>(null);
  const [editing, setEditing] = useState<CrewMember | 'new' | null>(null);
  const crew = list.data ?? [];
  const shown = crew.filter((c) =>
    (availability === 'all' || c.availability === availability)
    && (!language || c.languages.includes(language))
    && (!region || c.residenceRegion === region)
    && (licence === 'all' || (licence === 'valid') === c.drivingLicenceValid)
    && includesText([c.name, c.email, ...c.brandCertifications], search))
    .sort((a, b) => lastNameOf(a).localeCompare(lastNameOf(b)) || firstNameOf(a).localeCompare(firstNameOf(b)));
  const allSelected = shown.length > 0 && shown.every((c) => selected.has(c.id));
  const select = (ids: string[], on: boolean) => {
    const next = new Set(selected);
    for (const id of ids) if (on) next.add(id); else next.delete(id);
    setSelected(next);
  };
  const mailbox = useMyMailbox();
  const [compose, setCompose] = useState<string[] | null>(null);
  const mailSelected = () => {
    const emails = crew.filter((c) => selected.has(c.id)).map((c) => c.email).filter(Boolean) as string[];
    if (mailbox.connected) setCompose(emails);
    else window.location.href = `mailto:?bcc=${emails.join(',')}`;
  };
  return (
    <ViewFrame title={t("Crew directory")} subtitle={t("Operational dispatch fields: who can go where, speaks which languages and may drive")} crumbs={[SUITE, { label: t("Crew directory") }]}
      actions={<>
        <span className="updated-at" title={t("When this list was loaded")}>{tf("Updated {time}", { time: formatDateTime(loadedAt) })}</span>
        <button className="secondary" onClick={list.reload}>{t("Refresh")}</button>
        <button className="primary" onClick={() => setEditing('new')}>{t("+ Add crew member")}</button>
      </>}>
      {!list.data && <Loading error={list.error} />}
      {list.data && (
        <>
          <div className="list-toolbar">
            <SearchInput value={search} onChange={setSearch} placeholder={t("Search name, e-mail or brand")} />
            <FilterChips value={availability} onChange={setAvailability} chips={[{ value: 'all', label: t("All") }, ...Object.entries(AVAILABILITY_LABEL).map(([value, label]) => ({ value, label }))]} />
            <FilterChips value={licence} onChange={setLicence} chips={[{ value: 'all', label: t("Any licence") }, { value: 'valid', label: t("Valid licence") }, { value: 'none', label: t("No valid licence") }]} />
            <label>{t("Language")} <select value={language} onChange={(e) => setLanguage(e.target.value)}><option value="">{t("Any")}</option>{LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}</select></label>
            <label>{t("Residence region (NL)")} <select value={region} onChange={(e) => setRegion(e.target.value)}><option value="">{t("Any region")}</option>{NL_REGIONS.map((r) => <option key={r} value={r}>{r} – {NL_REGION_LABEL[r]}</option>)}</select></label>
          </div>
          {selected.size > 0 && (
            <div className="list-toolbar">
              <strong>{tf("{n} selected", { n: selected.size })}</strong>
              <button onClick={mailSelected}>{t("E-mail selected")}</button>
              {compose && <ComposeDrawer initial={{ to: compose }} onClose={() => setCompose(null)} onDone={() => setCompose(null)} />}
              <button className="secondary" onClick={() => setSelected(new Set())}>{t("Clear selection")}</button>
            </div>
          )}
          {shown.length === 0 ? <EmptyState title={crew.length ? t("No crew members match these filters") : t("No crew members yet")} /> : (
            <TableWrap>
              <table className="grid">
                <thead><tr>
                  <th><input type="checkbox" data-row-select aria-label={t("Select all")} checked={allSelected} onChange={(e) => select(shown.map((c) => c.id), e.target.checked)} /></th>
                  <th>{t("Last name")}</th><th>{t("First name")}</th><th>{t("Gender")}</th><th>{t("Residence")}</th><th>{t("Languages")}</th><th>{t("Brand specs")}</th><th>{t("Driving licence")}</th><th>{t("Availability")}</th><th />
                </tr></thead>
                <tbody>
                  {shown.map((c) => (
                    <tr key={c.id}>
                      <td><input type="checkbox" data-row-select aria-label={tf("Select {name}", { name: c.name })} checked={selected.has(c.id)} onChange={(e) => select([c.id], e.target.checked)} /></td>
                      <td><button className="link-button" title={t("Open Data Room")} onClick={() => setRoom(c)}>{lastNameOf(c)}</button></td>
                      <td>{firstNameOf(c) || '—'}</td>
                      <td>{c.gender ? GENDER_LABEL[c.gender] : '—'}</td>
                      <td>{c.residenceCountry ?? '—'}{c.residenceRegion && <> · <span title={NL_REGION_LABEL[c.residenceRegion]}>{c.residenceRegion}</span></>}</td>
                      <td>{c.languages.slice(0, 3).map(languageName).join(', ') || '—'}</td>
                      <td>{c.brandCertifications.join(', ') || '—'}</td>
                      <td>{c.drivingLicenceValid ? <StatusBadge status="active" label={t("Valid")} /> : <span className="muted">{t("Not valid / unknown")}</span>}</td>
                      <td><StatusBadge status={c.availability === 'available' ? 'active' : c.availability === 'busy' ? 'needs_follow_up' : 'archived'} label={AVAILABILITY_LABEL[c.availability]} /></td>
                      <td><button onClick={() => setEditing(c)}>{t("Edit")}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </>
      )}
      {room && (
        <Drawer title={tf("Data Room – {name}", { name: room.name })} onClose={() => setRoom(null)}>
          <EmptyState title={t("No Data Room yet")}>{t("This crew member has no personal Data Room yet. Personal documents are not stored in Agera.")}</EmptyState>
        </Drawer>
      )}
      {editing && (
        <Drawer title={editing === 'new' ? t("Add crew member") : t("Edit crew member")} onClose={() => setEditing(null)}>
          <CrewForm member={editing === 'new' ? null : editing} onCancel={() => setEditing(null)} onDone={() => { setEditing(null); list.reload(); }} />
        </Drawer>
      )}
    </ViewFrame>
  );
}

/* ---------- Validated hours ---------- */

function position(): Promise<{ lat: number; lng: number } | undefined> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(undefined);
    navigator.geolocation.getCurrentPosition((p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }), () => resolve(undefined), { timeout: 8000 });
  });
}

const stopTime = (s: RoundStop) => (s.windowStart ? `${s.windowStart}–${s.windowEnd}` : new Date(s.visitDate).toLocaleTimeString(numberLocale(), { hour: '2-digit', minute: '2-digit' }));

function ClockCard({ onChange }: { onChange: () => void }) {
  const open = useLoad(() => api.myOpenShift());
  const round = useLoad(() => api.myRound());
  const stores = useStores();
  const [storeId, setStoreId] = useState('');
  const { busy, error, run } = useAction();
  const shift = open.data;
  const stops = round.data ?? [];
  const next = stops.find((s) => !s.clockedOut);
  useEffect(() => { if (next && !shift) setStoreId(next.storeId); }, [next?.id, shift?.id]);
  const clockIn = async () => {
    const pos = await position();
    const visitId = next && next.storeId === storeId ? next.id : null;
    if (await run(() => api.clockIn({ storeId: storeId || null, visitId, ...pos }))) { open.reload(); round.reload(); onChange(); }
  };
  const clockOut = async () => {
    const pos = await position();
    if (await run(() => api.clockOut({ ...pos }))) { open.reload(); round.reload(); onChange(); }
  };
  return (
    <section className="card-panel">
      <h2>{t("My shift")}</h2>
      {stops.length > 0 && (
        <div className="round-list">
          <h3>{tf("Today's round · {done} of {n} stops done", { done: stops.filter((s) => s.clockedOut).length, n: stops.length })}</h3>
          <ol>
            {stops.map((s) => (
              <li key={s.id} className={s.clockedOut ? 'done' : s.id === next?.id ? 'next' : undefined}>
                <span className="model-badge">{s.visitModel === 'dedicated' ? 'B' : 'A'}</span>
                {s.visitModel === 'dedicated' && s.plannedMinutes ? `${t("Dedicated")} ${Math.round(s.plannedMinutes / 6) / 10} h` : stopTime(s)} · {s.storeName}{s.city ? `, ${s.city}` : ''}{s.region ? ` · ${s.region}` : ''}
                {s.clockedOut ? ` · ${t("done")}` : s.id === next?.id ? ` · ${shift ? t("current stop") : t("next stop")}` : ''}
              </li>
            ))}
          </ol>
          <p className="muted">{t("After you clock out, the next stop moves up automatically.")}</p>
        </div>
      )}
      {open.data === null && !open.error && open.data !== undefined && !shift && (
        <div className="list-toolbar">
          <label>{t("Store")} <select value={storeId} onChange={(e) => setStoreId(e.target.value)}><option value="">{t("No store")}</option>{stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          <button className="primary" disabled={busy} onClick={clockIn}>{t("Clock in")}</button>
        </div>
      )}
      {shift && (
        <p>
          {t("Clocked in since")} {formatDateTime(shift.clockInAt)}{shift.storeName ? ` · ${shift.storeName}` : ''}
          {shift.geofenceDistanceM !== null && ` · ${num(shift.geofenceDistanceM / 1000, 2)} km ${t("from the store")}`}
          {' '}<button className="primary" disabled={busy} onClick={clockOut}>{t("Clock out")}</button>
        </p>
      )}
      <p className="muted">{t("Your location is only used to check the distance to the store (geofence).")}</p>
      <ErrorText error={error ?? open.error} />
    </section>
  );
}

const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;

function ruleText(r: WorkspaceSettings): string {
  const parts = [t("time on site")];
  if (r.billInterStore) parts.push(t("travel between stores"));
  if (r.billHomeToFirst) parts.push(tf("home → first store ({n} min)", { n: r.homeLegMinutes }));
  if (r.billLastToHome) parts.push(tf("last store → home ({n} min)", { n: r.homeLegMinutes }));
  const lunch = r.paidLunch ? t("lunch is paid") : tf("unpaid lunch of {n} min deducted on days of 5 hours or more", { n: r.lunchMinutes });
  return `${t("Billable:")} ${parts.join(' + ')} · ${lunch}.`;
}

function BillableSection({ from, to }: { from: string; to: string }) {
  const rule = useLoad(() => api.workspaceSettings());
  const days = useLoad(() => api.billableDays(new Date(`${from}T00:00`).toISOString(), new Date(`${to}T23:59:59`).toISOString()), [from, to]);
  return (
    <section className="card-panel">
      <h2>{t("Billable time per person per day")}</h2>
      {rule.data && <p className="muted">{ruleText(rule.data)} {canEditFinancePlans(userContext()) && <a href="#/symphony/workspace">{t("Change the rule")}</a>}</p>}
      {!days.data && <Loading error={days.error} />}
      {days.data?.length === 0 && <p className="muted">{t("No closed shifts in this period")}</p>}
      {days.data && days.data.length > 0 && (
        <TableWrap>
          <table className="grid">
            <thead><tr><th>{t("Person")}</th><th>{t("Day")}</th><th className="num">{t("Stops")}</th><th>{t("First in")}</th><th>{t("Last out")}</th><th className="num">{t("On site")}</th><th className="num">{t("Travel between stores")}</th><th className="num">{t("Home legs")}</th><th className="num">{t("Lunch deducted")}</th><th className="num">{t("Billable")}</th><th className="num">{t("Awaiting sign-off")}</th></tr></thead>
            <tbody>
              {days.data.map((d) => (
                <tr key={`${d.userId}|${d.day}`}>
                  <td>{d.name}</td><td>{formatDate(d.day)}</td><td className="num">{d.stops}</td>
                  <td>{new Date(d.firstIn).toLocaleTimeString(numberLocale(), { hour: '2-digit', minute: '2-digit' })}</td>
                  <td>{new Date(d.lastOut).toLocaleTimeString(numberLocale(), { hour: '2-digit', minute: '2-digit' })}</td>
                  <td className="num">{hm(d.onSiteMinutes)}</td><td className="num">{hm(d.interStoreMinutes)}</td><td className="num">{hm(d.homeLegMinutes)}</td>
                  <td className="num">{d.lunchDeductedMinutes ? `−${hm(d.lunchDeductedMinutes)}` : '—'}</td>
                  <td className="num"><strong>{hm(d.billableMinutes)}</strong></td><td className="num">{d.pendingShifts || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </section>
  );
}

function RecordShiftForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const users = useUsers();
  const stores = useStores();
  const [userId, setUserId] = useState('');
  const [storeId, setStoreId] = useState('');
  const [date, setDate] = useState(today());
  const [start, setStart] = useState('09:00');
  const [end, setEnd] = useState('17:00');
  const [notes, setNotes] = useState('');
  const { busy, error, run } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await run(() => api.recordShift({ userId, storeId: storeId || null, clockInAt: new Date(`${date}T${start}`).toISOString(), clockOutAt: new Date(`${date}T${end}`).toISOString(), notes: notes || null }));
    if (ok) onDone();
  };
  return (
    <form onSubmit={submit}>
      <Field label={t("Person")}>
        <select required value={userId} onChange={(e) => setUserId(e.target.value)}><option value="">{t("Choose…")}</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
      </Field>
      <Field label={t("Store")}><select value={storeId} onChange={(e) => setStoreId(e.target.value)}><option value="">{t("No store")}</option>{stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
      <Field label={t("Date")}><input type="date" required value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      <Field label={t("Start")}><input type="time" required value={start} onChange={(e) => setStart(e.target.value)} /></Field>
      <Field label={t("End")}><input type="time" required value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
      <Field label={t("Notes")}><textarea value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} /></Field>
      <ErrorText error={error} />
      <FormActions busy={busy} submitLabel={t("Record shift")} onCancel={onCancel} />
    </form>
  );
}

export function HoursView() {
  const [status, setStatus] = useState('pending');
  const list = useLoad(() => api.shifts(status === 'all' ? {} : { status: status as Shift['validationStatus'] }), [status]);
  const [recording, setRecording] = useState(false);
  const monthStart = new Date(); monthStart.setDate(1);
  const [from, setFrom] = useState(monthStart.toISOString().slice(0, 10));
  const [to, setTo] = useState(today());
  const { busy, error, run } = useAction();
  const decide = async (s: Shift, decision: 'approved' | 'rejected') => {
    let reason: string | undefined;
    if (decision === 'rejected') {
      reason = window.prompt(t("Why are these hours rejected?")) ?? undefined;
      if (!reason) return;
    }
    if (await run(() => api.validateShift(s.id, decision, reason))) list.reload();
  };
  const me = useLoad(() => api.me());
  const exportCsv = () => run(() => api.exportHours(new Date(`${from}T00:00`).toISOString(), new Date(`${to}T23:59:59`).toISOString()));
  return (
    <ViewFrame title={t("Validated hours")} subtitle={t("Shifts are signed off by a coordinator before they go to HR. Nobody can sign off their own hours.")} crumbs={[SUITE, { label: t("Validated hours") }]}
      actions={<button onClick={() => setRecording(true)}>{t("+ Record shift")}</button>}>
      <ClockCard onChange={list.reload} />
      <section className="card-panel">
        <h2>{t("Export approved hours for HR")}</h2>
        <div className="list-toolbar">
          <label>{t("From")} <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label>{t("To")} <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <button disabled={busy} onClick={exportCsv}>{t("Download CSV")}</button>
        </div>
      </section>
      {isCoordinator() && <BillableSection from={from} to={to} />}
      <div className="list-toolbar">
        <FilterChips value={status} onChange={setStatus} chips={[{ value: 'pending', label: t("Awaiting sign-off") }, { value: 'approved', label: t("Approved") }, { value: 'rejected', label: t("Rejected") }, { value: 'all', label: t("All") }]} />
      </div>
      <ErrorText error={error} />
      {!list.data && <Loading error={list.error} />}
      {list.data?.length === 0 && <EmptyState title={t("No shifts here")} />}
      {list.data && list.data.length > 0 && (
        <TableWrap>
          <table className="grid">
            <thead><tr><th>{t("Person")}</th><th>{t("Store")}</th><th>{t("Clock in")}</th><th>{t("Clock out")}</th><th>{t("Hours")}</th><th>{t("Distance to store (km)")}</th><th>{t("Status")}</th><th /></tr></thead>
            <tbody>
              {list.data.map((s) => (
                <tr key={s.id}>
                  <td>{s.userName}{s.contractType && <span className="muted"> · {s.contractType === 'fixed' ? t("Fixed") : t("Flex")}</span>}</td>
                  <td>{s.storeName ?? '—'}</td>
                  <td>{formatDateTime(s.clockInAt)}</td>
                  <td>{s.clockOutAt ? formatDateTime(s.clockOutAt) : <StatusBadge status="needs_follow_up" label={t("Running")} />}</td>
                  <td>{num(s.hours, 2)}</td>
                  <td>{s.geofenceDistanceM === null ? '—' : <span className={s.geofenceDistanceM > 250 ? 'error' : undefined}>{num(s.geofenceDistanceM / 1000, 2)} km</span>}</td>
                  <td><WorkflowStepper compact current={s.validationStatus === 'approved' ? 'approved' : 'pending'} stopped={s.validationStatus === 'rejected' ? SHIFT_LABEL.rejected : undefined} record={`${s.userName} · ${formatDate(s.clockInAt)}`} link="/retailpower/hours" onChanged={list.reload}
                    steps={[{ key: 'pending', label: t("Hours recorded"), done: { by: s.userName, at: s.clockOutAt } }, { key: 'approved', label: SHIFT_LABEL.approved, owner: t("a coordinator"), nudgeRole: 'HQ_ADMIN', prerequisite: s.clockOutAt ? undefined : t("The person has to clock out first."), done: s.validatedByName ? { by: s.validatedByName, at: s.validatedAt } : undefined }]} />{s.rejectionReason && <><br /><span className="muted">{s.rejectionReason}</span></>}{s.validatedByName && <><br /><span className="muted">{s.validatedByName}</span></>}</td>
                  <td>{s.validationStatus === 'pending' && s.clockOutAt && (s.userId === me.data?.id ? (
                    <span className="muted" title={t("Segregation of duties: nobody signs off their own hours")}>{t("Own hours: another coordinator signs off")}</span>
                  ) : (
                    <><button className="primary" disabled={busy} onClick={() => decide(s, 'approved')}>{t("Approve")}</button> <button disabled={busy} onClick={() => decide(s, 'rejected')}>{t("Reject")}</button></>
                  ))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {recording && (
        <Drawer title={t("Record shift")} onClose={() => setRecording(false)}>
          <RecordShiftForm onCancel={() => setRecording(false)} onDone={() => { setRecording(false); list.reload(); }} />
        </Drawer>
      )}
    </ViewFrame>
  );
}

/* ---------- Fleet, apparel, RMA, stock claims ---------- */

function VehicleCard({ v, onChange }: { v: VehicleAllocation; onChange: () => void }) {
  const [odometer, setOdometer] = useState('');
  const [damage, setDamage] = useState('');
  const { busy, error, run } = useAction();
  const complete = SIDES.every((s) => v.photos[s]);
  const upload = async (side: VehicleSide, file: File | undefined) => {
    if (file && (await run(() => api.uploadVehiclePhoto(v.id, side, file)))) onChange();
  };
  return (
    <section className="card-panel">
      <h3>{v.vehicleId} <StatusBadge status={v.status === 'pending_check' ? 'needs_follow_up' : v.status === 'active' ? 'active' : 'archived'} label={VEHICLE_LABEL[v.status]} /></h3>
      <p className="muted">{v.userName}{v.description ? ` · ${v.description}` : ''} · {t("from")} {formatDate(v.allocatedFrom)}{v.allocatedUntil ? ` ${t("until")} ${formatDate(v.allocatedUntil)}` : ''}{v.odometerKm !== null ? ` · ${num(v.odometerKm)} km` : ''}</p>
      <div className="photos">
        {SIDES.map((side) => (
          <figure className="photo" key={side}>
            {v.photos[side] ? <Photo url={api.vehiclePhotoUrl(v.id, side)} alt={SIDE_LABEL[side]} /> : <div className="photo-placeholder">{t("No photo")}</div>}
            <figcaption>
              {SIDE_LABEL[side]}
              {v.status === 'pending_check' && <label className="button-like"> {v.photos[side] ? t("Replace") : t("Upload")}<input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" hidden onChange={(e) => upload(side, e.target.files?.[0])} /></label>}
            </figcaption>
          </figure>
        ))}
      </div>
      {v.status === 'pending_check' && (
        <div className="list-toolbar">
          <label>{t("Odometer (km)")} <input type="number" min={0} value={odometer} onChange={(e) => setOdometer(e.target.value)} /></label>
          <label>{t("Damage notes")} <input value={damage} maxLength={2000} onChange={(e) => setDamage(e.target.value)} /></label>
          <button className="primary" disabled={busy || !complete} title={complete ? undefined : t("All four photos are required")}
            onClick={async () => { if (await run(() => api.completeVehicleCheck(v.id, { odometerKm: odometer ? Number(odometer) : null, damageNotes: damage || null }))) onChange(); }}>
            {t("Complete pre-trip check")}
          </button>
          {!complete && <span className="muted">{t("All four photos are required")}</span>}
        </div>
      )}
      {v.status === 'active' && <button disabled={busy} onClick={async () => { if (await run(() => api.returnVehicle(v.id))) onChange(); }}>{t("Register return")}</button>}
      <ErrorText error={error} />
    </section>
  );
}

function AllocateForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const users = useUsers();
  const [userId, setUserId] = useState('');
  const [vehicleId, setVehicleId] = useState('');
  const [description, setDescription] = useState('');
  const [fromDate, setFromDate] = useState(today());
  const [until, setUntil] = useState('');
  const { busy, error, run } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => api.allocateVehicle({ userId, vehicleId, description: description || null, allocatedFrom: fromDate || null, allocatedUntil: until || null }))) onDone();
  };
  return (
    <form onSubmit={submit}>
      <Field label={t("Person")}><select required value={userId} onChange={(e) => setUserId(e.target.value)}><option value="">{t("Choose…")}</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
      <Field label={t("Licence plate")}><input required maxLength={30} value={vehicleId} onChange={(e) => setVehicleId(e.target.value)} /></Field>
      <Field label={t("Vehicle")}><input maxLength={150} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="VW Caddy" /></Field>
      <Field label={t("From")}><input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} /></Field>
      <Field label={t("Until")}><input type="date" value={until} onChange={(e) => setUntil(e.target.value)} /></Field>
      <p className="muted">{t("The vehicle becomes active after the driver uploads four photos (front, back, left, right).")}</p>
      <ErrorText error={error} />
      <FormActions busy={busy} submitLabel={t("Allocate vehicle")} onCancel={onCancel} />
    </form>
  );
}

function FleetTab() {
  const list = useLoad(() => api.vehicles());
  const [show, setShow] = useState('current');
  const [adding, setAdding] = useState(false);
  const shown = (list.data ?? []).filter((v) => (show === 'current' ? v.status !== 'returned' : v.status === 'returned'));
  return (
    <>
      <div className="list-toolbar">
        <FilterChips value={show} onChange={setShow} chips={[{ value: 'current', label: t("Current") }, { value: 'returned', label: t("Returned vehicles") }]} />
        <button className="primary" onClick={() => setAdding(true)}>{t("+ Allocate vehicle")}</button>
      </div>
      {!list.data && <Loading error={list.error} />}
      {list.data && shown.length === 0 && <EmptyState title={t("No vehicles here")} />}
      {shown.map((v) => <VehicleCard key={v.id} v={v} onChange={list.reload} />)}
      {adding && <Drawer title={t("Allocate vehicle")} onClose={() => setAdding(false)}><AllocateForm onCancel={() => setAdding(false)} onDone={() => { setAdding(false); list.reload(); }} /></Drawer>}
    </>
  );
}

function ApparelTab() {
  const list = useLoad(() => api.apparel());
  const users = useUsers();
  const [userId, setUserId] = useState('');
  const [item, setItem] = useState('polo');
  const [size, setSize] = useState('');
  const [quantity, setQuantity] = useState('1');
  const { busy, error, run } = useAction();
  const issue = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => api.issueApparel({ userId, item, size: size || null, quantity: Number(quantity), issuedOn: null, notes: null }))) { setSize(''); list.reload(); }
  };
  return (
    <>
      <form className="list-toolbar" onSubmit={issue}>
        <select required aria-label={t("Person")} value={userId} onChange={(e) => setUserId(e.target.value)}><option value="">{t("Person…")}</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
        <select aria-label={t("Item")} value={item} onChange={(e) => setItem(e.target.value)}>{Object.entries(APPAREL_ITEM).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <input aria-label={t("Size")} placeholder={t("Size")} maxLength={10} value={size} onChange={(e) => setSize(e.target.value)} style={{ width: '6rem' }} />
        <input aria-label={t("Quantity")} type="number" min={1} max={100} value={quantity} onChange={(e) => setQuantity(e.target.value)} style={{ width: '5rem' }} />
        <button className="primary" disabled={busy}>{t("Issue")}</button>
      </form>
      <ErrorText error={error} />
      {!list.data && <Loading error={list.error} />}
      {list.data?.length === 0 && <EmptyState title={t("No apparel issued yet")} />}
      {list.data && list.data.length > 0 && (
        <TableWrap><table className="grid">
          <thead><tr><th>{t("Person")}</th><th>{t("Item")}</th><th>{t("Size")}</th><th>{t("Quantity")}</th><th>{t("Issued")}</th><th>{t("Returned")}</th><th /></tr></thead>
          <tbody>{list.data.map((a: ApparelAssignment) => (
            <tr key={a.id}>
              <td>{a.userName}</td><td>{APPAREL_ITEM[a.item] ?? a.item}</td><td>{a.size ?? '—'}</td><td>{a.quantity}</td><td>{formatDate(a.issuedOn)}</td><td>{a.returnedOn ? formatDate(a.returnedOn) : '—'}</td>
              <td>{!a.returnedOn && <button disabled={busy} onClick={async () => { if (await run(() => api.returnApparel(a.id))) list.reload(); }}>{t("Register return")}</button>}</td>
            </tr>
          ))}</tbody>
        </table></TableWrap>
      )}
    </>
  );
}

interface StoreRef { storeId: string; productId: string; clientId: string }

/** Store, product and client of a rackjob/RMA/claim; all three are required. With a store context (?store=… on the page) the store is fixed. */
function StoreProductClient({ value, onChange, lockedStoreId, hideProduct }: { value: StoreRef; onChange: (v: StoreRef) => void; lockedStoreId?: string | null; hideProduct?: boolean }) {
  const stores = useStores();
  const products = useLoad(() => api.products()).data ?? [];
  const clients = useClients();
  const storeId = lockedStoreId || value.storeId;
  const pickStore = (id: string) => onChange({ ...value, storeId: id, clientId: value.clientId || stores.find((s) => s.id === id)?.clientId || '' });
  useEffect(() => { if (lockedStoreId && value.storeId !== lockedStoreId) pickStore(lockedStoreId); });
  return (
    <>
      <select required disabled={!!lockedStoreId} title={lockedStoreId ? t("Fixed to the store you opened this page from") : undefined} aria-label={t("Store")} value={storeId} onChange={(e) => pickStore(e.target.value)}><option value="">{t("Store…")}</option>{stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
      {!hideProduct && <select required aria-label={t("Product")} value={value.productId} onChange={(e) => onChange({ ...value, productId: e.target.value })}><option value="">{t("Product…")}</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
      <select required aria-label={t("Client")} value={value.clientId} onChange={(e) => onChange({ ...value, clientId: e.target.value })}><option value="">{t("Client…")}</option>{clients.map((c) => <option key={c.clientId} value={c.clientId}>{c.name}</option>)}</select>
    </>
  );
}

/** One-click e-mail to the store confirming that the rackjobber collected the returned goods. */
function collectionMail(r: RmaCase): { subject: string; body: string } {
  const subject = tf("Collection confirmation {n}", { n: r.caseNumber });
  const body = tf("Dear {store},\n\nToday our rackjobber collected the following returned goods from your store:\n\nReturn case: {n}\nProduct: {product}\nQuantity: {qty}\n\nThe goods are on their way back to the supplier. You do not need to do anything else.\n\nKind regards,\nAgera", { store: r.storeName, n: r.caseNumber, product: r.productName ?? '—', qty: r.quantity });
  return { subject, body };
}

function RmaTab({ storeId }: { storeId: string | null }) {
  const list = useLoad(() => api.rmaCases());
  const empty = { storeId: storeId ?? '', productId: '', clientId: '' };
  const [ref, setRef] = useState(empty);
  const [reason, setReason] = useState('damaged');
  const [quantity, setQuantity] = useState('1');
  const [description, setDescription] = useState('');
  const [channel, setChannel] = useState<ReturnChannel>('merchandiser');
  const [tracking, setTracking] = useState('');
  const { busy, error, run } = useAction();
  const open = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => api.openRma({ storeId: ref.storeId, productId: ref.productId || null, clientId: ref.clientId || null, quantity: Number(quantity), reason, description: description || null, returnChannel: channel, trackingReference: channel === 'store' ? tracking || null : null }))) { setRef(empty); setReason('damaged'); setQuantity('1'); setChannel('merchandiser'); setDescription(''); setTracking(''); list.reload(); }
  };
  return (
    <>
      <form className="list-toolbar" onSubmit={open}>
        <StoreProductClient value={ref} onChange={setRef} lockedStoreId={storeId} />
        <select aria-label={t("Reason")} value={reason} onChange={(e) => setReason(e.target.value)}>{Object.entries(RMA_REASON).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <input aria-label={t("Quantity")} type="number" min={1} value={quantity} onChange={(e) => setQuantity(e.target.value)} style={{ width: '5rem' }} />
        <input aria-label={t("Description")} placeholder={t("Description")} maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />
        <ChannelFields channel={channel} tracking={tracking} onChannel={setChannel} onTracking={setTracking} />
        <button className="primary" disabled={busy}>{t("Open return case")}</button>
      </form>
      <ErrorText error={error} />
      {!list.data && <Loading error={list.error} />}
      {list.data?.length === 0 && <EmptyState title={t("No return cases yet")} />}
      {list.data && list.data.length > 0 && (
        <TableWrap><table className="grid">
          <thead><tr><th>{t("Case")}</th><th>{t("Store")}</th><th>{t("Product")}</th><th>{t("Client")}</th><th>{t("Quantity")}</th><th>{t("Reason")}</th><th>{t("Shipping mode")}</th><th>{t("Status")}</th><th>{t("Opened")}</th><th /></tr></thead>
          <tbody>{list.data.map((r: RmaCase) => (
            <tr key={r.id}>
              <td>{r.caseNumber}</td><td>{r.storeName}</td><td>{r.productName ?? '—'}</td><td>{r.clientName ?? '—'}</td><td>{r.quantity}</td><td>{RMA_REASON[r.reason] ?? r.reason}</td><ChannelCell channel={r.returnChannel} tracking={r.trackingReference} />
              <td><WorkflowStepper compact current={r.status === 'rejected' ? 'open' : r.status} stopped={r.status === 'rejected' ? RMA_LABEL.rejected : undefined} record={tf("RMA {n}", { n: r.caseNumber })} link="/retailpower/rackjobbing" onChanged={list.reload}
                steps={RMA_FLOW.map((s) => ({ key: s, label: RMA_LABEL[s], owner: t("a coordinator"), nudgeRole: 'HQ_ADMIN' as const, advance: RMA_NEXT[r.status].includes(s) ? () => api.setRmaStatus(r.id, s) : undefined, done: s === 'open' ? { by: r.openedByName, at: r.createdAt } : undefined }))} />
                {RMA_NEXT[r.status].filter((s) => s === 'rejected').map((s) => <button key={s} className="secondary danger small-btn" disabled={busy} onClick={async () => { if (await run(() => api.setRmaStatus(r.id, s))) list.reload(); }}>{RMA_LABEL[s]}</button>)}</td>
              <td>{formatDate(r.createdAt)} · {r.openedByName}</td>
              <td>{r.returnChannel === 'merchandiser' && r.status !== 'rejected' && <MailAction className="button-link" initial={{ subject: collectionMail(r).subject, text: collectionMail(r).body, source: 'store' }} mailto={`mailto:?subject=${encodeURIComponent(collectionMail(r).subject)}&body=${encodeURIComponent(collectionMail(r).body)}`}>{t("E-mail collection confirmation to store")}</MailAction>}</td>
            </tr>
          ))}</tbody>
        </table></TableWrap>
      )}
    </>
  );
}

function ClaimsTab({ storeId }: { storeId: string | null }) {
  const list = useLoad(() => api.stockClaims());
  const empty = { storeId: storeId ?? '', productId: '', clientId: '' };
  const [ref, setRef] = useState(empty);
  const [claimType, setClaimType] = useState('damaged');
  const [quantity, setQuantity] = useState('1');
  const [amount, setAmount] = useState('');
  const [channel, setChannel] = useState<ReturnChannel>('merchandiser');
  const [tracking, setTracking] = useState('');
  const { busy, error, run } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => api.submitClaim({ storeId: ref.storeId, productId: ref.productId || null, clientId: ref.clientId || null, claimType, quantity: Number(quantity), amount: amount ? decimal(amount) : 0, description: null, returnChannel: channel, trackingReference: channel === 'store' ? tracking || null : null }))) { setRef(empty); setClaimType('damaged'); setQuantity('1'); setChannel('merchandiser'); setAmount(''); setTracking(''); list.reload(); }
  };
  return (
    <>
      <form className="list-toolbar" onSubmit={submit}>
        <StoreProductClient value={ref} onChange={setRef} lockedStoreId={storeId} />
        <select aria-label={t("Claim type")} value={claimType} onChange={(e) => setClaimType(e.target.value)}>{Object.entries(CLAIM_TYPE).filter(([v]) => v !== 'price_protection').map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <input aria-label={t("Quantity")} type="number" min={1} value={quantity} onChange={(e) => setQuantity(e.target.value)} style={{ width: '5rem' }} />
        <input aria-label={t("Amount (EUR)")} placeholder={t("Amount (EUR)")} title={t("A positive amount in euros, e.g. 12,50")} inputMode="decimal" pattern="[0-9]+([.,][0-9]{1,2})?" value={amount} onChange={(e) => setAmount(e.target.value)} style={{ width: '8rem' }} />
        <ChannelFields channel={channel} tracking={tracking} onChannel={setChannel} onTracking={setTracking} />
        <button className="primary" disabled={busy}>{t("Submit claim")}</button>
      </form>
      <p className="muted">{t("A claim is decided by someone other than the person who submitted it.")}</p>
      <ErrorText error={error} />
      {!list.data && <Loading error={list.error} />}
      {list.data?.length === 0 && <EmptyState title={t("No stock rotation claims yet")} />}
      {list.data && list.data.length > 0 && (
        <TableWrap><table className="grid">
          <thead><tr><th>{t("Store")}</th><th>{t("Product")}</th><th>{t("Client")}</th><th>{t("Type")}</th><th>{t("Quantity")}</th><th>{t("Amount")}</th><th>{t("Shipping mode")}</th><th>{t("Status")}</th><th>{t("Submitted")}</th></tr></thead>
          <tbody>{list.data.map((c: StockClaim) => (
            <tr key={c.id}>
              <td>{c.storeName}</td><td>{c.productName ?? '—'}</td><td>{c.clientName ?? '—'}</td><td>{CLAIM_TYPE[c.claimType] ?? c.claimType}</td><td>{c.quantity}</td><td>{euro(c.amount)}</td><ChannelCell channel={c.returnChannel} tracking={c.trackingReference} />
              <td><StatusBadge status={c.status === 'paid' ? 'approved' : c.status} label={CLAIM_LABEL[c.status]} />{c.decidedByName && <><br /><span className="muted">{c.decidedByName}</span></>}
                <div className="button-row">{CLAIM_NEXT[c.status].map((s) => <button key={s} className={s === 'rejected' ? 'secondary danger' : 'secondary'} disabled={busy} onClick={async () => { if (await run(() => api.setClaimStatus(c.id, s))) list.reload(); }}>{CLAIM_LABEL[s]}</button>)}</div></td>
              <td>{formatDate(c.createdAt)} · {c.submittedByName}</td>
            </tr>
          ))}</tbody>
        </table></TableWrap>
      )}
    </>
  );
}

function ModuleOff() {
  return <EmptyState title={t("This module is turned off")}>{t("Turn it on under Symphony › Workspace setup.")}</EmptyState>;
}

export function FleetView() {
  const tabs = [{ id: 'fleet', label: t("Vehicles"), on: moduleOn('fleet') }, { id: 'apparel', label: t("Apparel"), on: moduleOn('apparel') }].filter((x) => x.on);
  const [tab, setTab] = useState(tabs[0]?.id ?? 'fleet');
  return (
    <ViewFrame title={t("Fleet & apparel")} subtitle={t("Vehicles with a mandatory four-photo pre-trip check, and crew apparel. Merchandise returns are under Rackjobbing & RMA.")} crumbs={[SUITE, { label: t("Fleet & apparel") }]}>
      {tabs.length === 0 ? <ModuleOff /> : <Tabs active={tab} onChange={setTab} tabs={tabs} />}
      {tab === 'fleet' && moduleOn('fleet') && <FleetTab />}
      {tab === 'apparel' && moduleOn('apparel') && <ApparelTab />}
    </ViewFrame>
  );
}

/* ---------- Rackjobbing & RMA ---------- */

/** Coordinators plan; account managers only read (the backend enforces this too). */
function isCoordinator(): boolean {
  const u = userContext();
  return u.jobRole === null || u.jobRole === 'PLATFORM_ADMIN' || u.jobRole === 'HQ_ADMIN';
}

const ROTATION_LABEL: Record<RotationRule, string> = live(() => ({ fifo: t("FIFO (first in, first out)"), expiry_check: t("Expiry date check"), none: t("No rotation") }));

const SWAP_LABEL: Record<SwapRatio, string> = live(() => ({ '1:1': t("1:1 (one new for each one taken)"), '1:2': t("1:2 (two new for each one taken)"), '2:3': t("2:3 (three new for every two taken)"), destock: t("De-stock only (take away, nothing back)"), destock_restock: t("De-stock and re-stock (enter both)") }));

/** Drop-off quantity that follows from the pick-up quantity and the swap ratio; null when it is entered by hand. */
function dropoffFor(ratio: SwapRatio, pickup: number): number | null {
  switch (ratio) {
    case '1:1': return pickup;
    case '1:2': return pickup * 2;
    case '2:3': return Math.round((pickup * 3) / 2);
    case 'destock': return 0;
    default: return null;
  }
}

interface RackjobLine { productId: string; pickup: string; dropoff: string }

function NewRackjobForm({ storeId, onDone, onCancel }: { storeId: string | null; onDone: () => void; onCancel: () => void }) {
  const products = useLoad(() => api.products()).data ?? [];
  const [ref, setRef] = useState<StoreRef>({ storeId: storeId ?? '', productId: '', clientId: '' });
  const [lines, setLines] = useState<RackjobLine[]>([{ productId: '', pickup: '0', dropoff: '0' }]);
  const [ratio, setRatio] = useState<SwapRatio>('1:1');
  const [rotation, setRotation] = useState<RotationRule>('fifo');
  const [instructions, setInstructions] = useState(() => t("Move short-dated products to the front"));
  const { busy, error, run } = useAction();
  const setLine = (i: number, patch: Partial<RackjobLine>) => setLines((ls) => ls.map((l, j) => {
    if (j !== i) return l;
    const next = { ...l, ...patch };
    const auto = dropoffFor(ratio, Number(next.pickup) || 0);
    return auto === null ? next : { ...next, dropoff: String(auto) };
  }));
  const pickRatio = (r: SwapRatio) => { setRatio(r); setLines((ls) => ls.map((l) => { const auto = dropoffFor(r, Number(l.pickup) || 0); return auto === null ? l : { ...l, dropoff: String(auto) }; })); };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await run(async () => {
      for (const l of lines) {
        await api.createRackjobCheck({ storeId: ref.storeId, productId: l.productId, visitId: null, rmaCaseId: null, pickupQty: Number(l.pickup), dropoffQty: Number(l.dropoff), rotationRule: rotation, swapRatio: ratio, priceProtectionEligible: false, instructions: instructions.trim() || null });
      }
      return true;
    });
    if (ok) onDone();
  };
  const manual = dropoffFor(ratio, 0) === null;
  return (
    <form onSubmit={submit}>
      <Field label={t("Store and client")}><div className="list-toolbar"><StoreProductClient value={ref} onChange={setRef} lockedStoreId={storeId} hideProduct /></div></Field>
      <Field label={t("Swap ratio")} hint={t("How the stock you take away is replaced; the drop-off quantity follows from it")}>
        <select value={ratio} onChange={(e) => pickRatio(e.target.value as SwapRatio)}>{(Object.keys(SWAP_LABEL) as SwapRatio[]).map((r) => <option key={r} value={r}>{SWAP_LABEL[r]}</option>)}</select>
      </Field>
      <TableWrap><table className="grid">
        <thead><tr><th>{t("Product")}</th><th className="num">{t("Pick up (units)")}</th><th className="num">{t("Drop off (units)")}</th><th /></tr></thead>
        <tbody>{lines.map((l, i) => (
          <tr key={i}>
            <td><select required aria-label={t("Product")} value={l.productId} onChange={(e) => setLine(i, { productId: e.target.value })}><option value="">{t("Product…")}</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></td>
            <td className="num"><input aria-label={t("Pick up (units)")} type="number" min={0} max={100000} value={l.pickup} onChange={(e) => setLine(i, { pickup: e.target.value })} style={{ width: '6rem' }} /></td>
            <td className="num"><input aria-label={t("Drop off (units)")} type="number" min={0} max={100000} value={l.dropoff} readOnly={!manual} onChange={(e) => setLine(i, { dropoff: e.target.value })} style={{ width: '6rem' }} /></td>
            <td>{lines.length > 1 && <button type="button" className="secondary" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>{t("Remove")}</button>}</td>
          </tr>
        ))}</tbody>
      </table></TableWrap>
      <button type="button" className="secondary" onClick={() => setLines((ls) => [...ls, { productId: '', pickup: '0', dropoff: '0' }])}>{t("+ Add product")}</button>
      <Field label={t("Stock rotation")}><select value={rotation} onChange={(e) => setRotation(e.target.value as RotationRule)}>{Object.entries(ROTATION_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
      <Field label={t("Instructions")}><textarea rows={3} maxLength={2000} value={instructions} onChange={(e) => setInstructions(e.target.value)} /></Field>
      <ErrorText error={error} />
      <FormActions busy={busy || !ref.storeId} submitLabel={lines.length > 1 ? tf("Create {n} checklists", { n: lines.length }) : t("Create checklist")} onCancel={onCancel} />
    </form>
  );
}

function CompleteRackjobForm({ check, onDone, onCancel }: { check: RackjobCheck; onDone: () => void; onCancel: () => void }) {
  const [pickup, setPickup] = useState(String(check.pickupQty));
  const [dropoff, setDropoff] = useState(String(check.dropoffQty));
  const [rotated, setRotated] = useState(check.rotationRule !== 'none');
  const [notes, setNotes] = useState('');
  const { busy, error, run } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => api.completeRackjobCheck(check.id, { actualPickupQty: Number(pickup), actualDropoffQty: Number(dropoff), rotationDone: rotated, notes: notes.trim() || null }))) onDone();
  };
  return (
    <form onSubmit={submit}>
      <p className="muted">{check.storeName}{check.productName ? ` · ${check.productName}` : ''}{check.instructions ? ` · ${check.instructions}` : ''}</p>
      <div className="field-row">
        <Field label={tf("Picked up (planned {n})", { n: check.pickupQty })}><input type="number" min={0} max={100000} value={pickup} onChange={(e) => setPickup(e.target.value)} /></Field>
        <Field label={tf("Dropped off (planned {n})", { n: check.dropoffQty })}><input type="number" min={0} max={100000} value={dropoff} onChange={(e) => setDropoff(e.target.value)} /></Field>
      </div>
      <label className="check-row"><input type="checkbox" checked={rotated} onChange={(e) => setRotated(e.target.checked)} /> {tf("Stock rotated ({rule})", { rule: ROTATION_LABEL[check.rotationRule] })}</label>
      <Field label={t("Notes")}><textarea rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      <ErrorText error={error} />
      <FormActions busy={busy} submitLabel={t("Save result")} onCancel={onCancel} />
    </form>
  );
}

function RackjobTab({ storeId }: { storeId: string | null }) {
  const list = useLoad(() => api.rackjobChecks());
  const coordinator = isCoordinator();
  const fieldRep = userContext().jobRole === 'FIELD_REPRESENTATIVE';
  const [adding, setAdding] = useState(false);
  const [completing, setCompleting] = useState<RackjobCheck | null>(null);
  return (
    <>
      <div className="list-toolbar">
        <p className="muted">{t("Per store visit and product: exact pick-up and drop-off quantities, the stock rotation rule and whether price protection applies.")}</p>
        {coordinator && <button className="primary" onClick={() => setAdding(true)}>{t("+ New rackjobbing checklist")}</button>}
      </div>
      {!list.data && <Loading error={list.error} />}
      {list.data?.length === 0 && <EmptyState title={t("No rackjobbing checklists yet")} />}
      {list.data && list.data.length > 0 && (
        <TableWrap><table className="grid">
          <thead><tr><th>{t("Store")}</th><th>{t("Product")}</th><th className="num">{t("Pick up")}</th><th className="num">{t("Drop off")}</th><th>{t("Rotation")}</th><th>{t("Price protection")}</th><th>{t("Instructions")}</th><th>{t("Status")}</th><th /></tr></thead>
          <tbody>{list.data.map((k) => (
            <tr key={k.id}>
              <td>{k.storeName}</td>
              <td>{k.productName ?? '—'}{k.productSku && <div className="muted small">{k.productSku}</div>}</td>
              <td className="num">{k.pickupQty}{k.status === 'done' && <div className="muted small">{tf("actual {n}", { n: k.actualPickupQty ?? 0 })}</div>}</td>
              <td className="num">{k.dropoffQty}{k.status === 'done' && <div className="muted small">{tf("actual {n}", { n: k.actualDropoffQty ?? 0 })}</div>}</td>
              <td>{ROTATION_LABEL[k.rotationRule]}<div className="muted small">{SWAP_LABEL[k.swapRatio] ?? k.swapRatio}</div>{k.status === 'done' && <div className="muted small">{k.rotationDone ? t("Done") : t("Not done")}</div>}</td>
              <td>{k.priceProtectionEligible ? <StatusBadge status="approved" label={t("Eligible")} /> : <span className="muted">{t("No")}</span>}</td>
              <td>{k.instructions ?? '—'}{k.resultNotes && <div className="muted small">{k.resultNotes}</div>}</td>
              <td><WorkflowStepper compact current={k.status} record={`${k.storeName}${k.productName ? ` · ${k.productName}` : ''}`} link="/retailpower/rackjobbing" onChanged={list.reload}
                steps={[{ key: 'planned', label: t("Planned"), done: { by: k.createdByName, at: k.createdAt } }, { key: 'done', label: t("Done"), owner: t("the field representative"), nudgeRole: 'FIELD_REPRESENTATIVE', prerequisite: t("Record the result with “Record result”."), done: k.completedByName ? { by: k.completedByName, at: k.completedAt } : undefined }]} /></td>
              <td>{k.status === 'planned' && (coordinator || fieldRep) && <button onClick={() => setCompleting(k)}>{t("Record result")}</button>}</td>
            </tr>
          ))}</tbody>
        </table></TableWrap>
      )}
      {adding && <Drawer title={t("New rackjobbing checklist")} onClose={() => setAdding(false)}><NewRackjobForm storeId={storeId} onCancel={() => setAdding(false)} onDone={() => { setAdding(false); list.reload(); }} /></Drawer>}
      {completing && <Drawer title={t("Record rackjobbing result")} onClose={() => setCompleting(null)}><CompleteRackjobForm check={completing} onCancel={() => setCompleting(null)} onDone={() => { setCompleting(null); list.reload(); }} /></Drawer>}
    </>
  );
}

export function RackjobbingView({ storeId = null }: { storeId?: string | null }) {
  const tabs = [
    { id: 'checklists', label: t("Rackjobbing checklists"), on: moduleOn('rackjobbing') },
    { id: 'rma', label: t("Returns (RMA)"), on: moduleOn('rma') },
    { id: 'claims', label: t("Stock rotation"), on: moduleOn('rma') },
  ].filter((x) => x.on);
  const [tab, setTab] = useState(tabs[0]?.id ?? 'checklists');
  return (
    <ViewFrame title={t("Rackjobbing & RMA")} subtitle={t("Merchandise only: rackjobbing checklists, return cases and stock rotation claims. Vehicle returns are under Fleet & apparel.")} crumbs={[SUITE, { label: t("Rackjobbing & RMA") }]}>
      {tabs.length === 0 ? <ModuleOff /> : <Tabs active={tab} onChange={setTab} tabs={tabs} />}
      {tab === 'checklists' && moduleOn('rackjobbing') && <RackjobTab storeId={storeId} />}
      {tab === 'rma' && moduleOn('rma') && <RmaTab storeId={storeId} />}
      {tab === 'claims' && moduleOn('rma') && <ClaimsTab storeId={storeId} />}
    </ViewFrame>
  );
}

/* ---------- Procurement & POs ---------- */

const PO_CATEGORY: Record<PoCategory, string> = live(() => ({ car_rental: t("Car rental"), apparel: t("Apparel"), pos_material: t("POS material") }));
const PO_BILLING_LABEL: Record<PoBilling, string> = live(() => ({ client: t("Billed separately to client"), included: t("Included in visit price") }));
const DEFAULT_BILLING: Record<PoCategory, PoBilling> = { car_rental: 'included', apparel: 'client', pos_material: 'client' };
const PO_STATUS: Record<string, string> = live(() => ({ open: t("Open"), matched: t("Matched"), disputed: t("Disputed"), cancelled: t("Cancelled") }));

interface PoLineDraft { category: PoCategory; description: string; quantity: string; unitPrice: string; billing: PoBilling }

function decimal(input: string): string {
  const s = input.replace(/[€\s]/g, '');
  return s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
}

function NewPurchaseOrderForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const clients = useClients();
  const rounds = useLoad(() => api.auditRounds()).data ?? [];
  const [supplier, setSupplier] = useState('');
  const [clientId, setClientId] = useState('');
  const [roundId, setRoundId] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<PoLineDraft[]>([{ category: 'car_rental', description: '', quantity: '1', unitPrice: '', billing: 'included' }]);
  const { busy, error, run } = useAction();
  const setLine = (i: number, patch: Partial<PoLineDraft>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const total = lines.reduce((n, l) => n + (Number(decimal(l.quantity)) || 0) * (Number(decimal(l.unitPrice)) || 0), 0);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => api.createPurchaseOrder({
      supplierName: supplier.trim(), clientId: clientId || null, auditRoundId: roundId || null, orderDate: null, notes: notes.trim() || null,
      lines: lines.map((l) => ({ ...l, description: l.description.trim(), quantity: decimal(l.quantity), unitPrice: decimal(l.unitPrice) || '0' })),
    }))) onDone();
  };
  return (
    <form onSubmit={submit}>
      <Field label={t("Supplier")}><input required maxLength={200} value={supplier} onChange={(e) => setSupplier(e.target.value)} placeholder={t("e.g. Sixt, a print shop or a uniform supplier")} autoFocus /></Field>
      <Field label={t("Client")} hint={t("Required when a line is billed separately to the client")}>
        <select value={clientId} onChange={(e) => setClientId(e.target.value)}><option value="">—</option>{clients.map((c) => <option key={c.clientId} value={c.clientId}>{c.name}</option>)}</select>
      </Field>
      <Field label={t("Campaign or audit round")} hint={t("Optional")}>
        <select value={roundId} onChange={(e) => setRoundId(e.target.value)}><option value="">—</option>{rounds.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
      </Field>
      <h3>{t("Lines")}</h3>
      {lines.map((l, i) => (
        <div key={i} className="card-panel">
          <div className="field-row">
            <Field label={t("Type")}><select value={l.category} onChange={(e) => { const category = e.target.value as PoCategory; setLine(i, { category, billing: DEFAULT_BILLING[category] }); }}>{Object.entries(PO_CATEGORY).map(([v, lb]) => <option key={v} value={v}>{lb}</option>)}</select></Field>
            <Field label={t("Billing")}><select value={l.billing} onChange={(e) => setLine(i, { billing: e.target.value as PoBilling })}>{Object.entries(PO_BILLING_LABEL).map(([v, lb]) => <option key={v} value={v}>{lb}</option>)}</select></Field>
          </div>
          <Field label={t("Description")}><input required maxLength={200} value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} /></Field>
          <div className="field-row">
            <Field label={t("Quantity")}><input required inputMode="decimal" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} /></Field>
            <Field label={t("Unit price (EUR)")}><input required inputMode="decimal" value={l.unitPrice} onChange={(e) => setLine(i, { unitPrice: e.target.value })} placeholder="0,00" /></Field>
          </div>
          {lines.length > 1 && <button type="button" className="link-button" onClick={() => setLines(lines.filter((_, j) => j !== i))}>{t("Remove line")}</button>}
        </div>
      ))}
      <button type="button" className="secondary" onClick={() => setLines([...lines, { category: 'apparel', description: '', quantity: '1', unitPrice: '', billing: 'client' }])}>{t("+ Add line")}</button>
      <p><strong>{t("Total")}: {formatAmount(total.toFixed(2), 'EUR')}</strong></p>
      <Field label={t("Notes")}><textarea rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      <ErrorText error={error} />
      <FormActions busy={busy} submitLabel={t("Create purchase order")} onCancel={onCancel} />
    </form>
  );
}

function MatchInvoiceForm({ po, onDone, onCancel }: { po: PurchaseOrder; onDone: () => void; onCancel: () => void }) {
  const [number, setNumber] = useState(po.supplierInvoiceNumber ?? '');
  const [date, setDate] = useState(po.supplierInvoiceDate ?? '');
  const [amount, setAmount] = useState('');
  const { busy, error, run } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => api.matchPurchaseOrder(po.id, { invoiceNumber: number.trim(), invoiceDate: date || null, amount: decimal(amount) }))) onDone();
  };
  return (
    <form onSubmit={submit}>
      <p className="muted">{tf("{po} from {supplier}: order total {total}. An invoice for exactly this amount is matched; any other amount is marked Disputed.", { po: po.poNumber, supplier: po.supplierName, total: formatAmount(po.total, 'EUR') })}</p>
      <Field label={t("Supplier invoice number")}><input required maxLength={60} value={number} onChange={(e) => setNumber(e.target.value)} autoFocus /></Field>
      <Field label={t("Invoice date")}><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      <Field label={t("Invoice amount (EUR)")}><input required inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0,00" /></Field>
      <ErrorText error={error} />
      <FormActions busy={busy} submitLabel={t("Match invoice")} onCancel={onCancel} />
    </form>
  );
}

export function ProcurementView() {
  const list = useLoad(() => api.purchaseOrders());
  const coordinator = isCoordinator();
  const [adding, setAdding] = useState(false);
  const [matching, setMatching] = useState<PurchaseOrder | null>(null);
  const [status, setStatus] = useState('');
  const { busy, error, run } = useAction();
  const shown = (list.data ?? []).filter((p) => !status || p.status === status);
  const sum = (k: 'billableTotal' | 'includedTotal') => (list.data ?? []).filter((p) => p.status !== 'cancelled').reduce((n, p) => n + Number(p[k]), 0);
  return (
    <ViewFrame
      title={t("Procurement & POs")}
      subtitle={t("Purchase orders for operational field costs, matched to supplier invoices. Apparel and POS material are billed separately to the client; car rental is included in the visit price.")}
      crumbs={[SUITE, { label: t("Procurement & POs") }]}
      actions={coordinator && <button className="primary" onClick={() => setAdding(true)}>{t("+ New purchase order")}</button>}
    >
      {!coordinator && <p className="callout">{t("Read-only: only HQ administrators create purchase orders and match supplier invoices.")}</p>}
      <div className="kpi-grid">
        <div className="kpi kpi-purple"><span>{t("Open orders")}</span><strong>{(list.data ?? []).filter((p) => p.status === 'open').length}</strong></div>
        <div className="kpi kpi-indigo"><span>{t("Disputed invoices")}</span><strong>{(list.data ?? []).filter((p) => p.status === 'disputed').length}</strong></div>
        <div className="kpi kpi-emerald"><span>{t("Billable to clients")}</span><strong>{formatAmount(sum('billableTotal').toFixed(2), 'EUR')}</strong></div>
        <div className="kpi kpi-blue"><span>{t("Included in visit price")}</span><strong>{formatAmount(sum('includedTotal').toFixed(2), 'EUR')}</strong></div>
      </div>
      <div className="list-toolbar">
        <FilterChips value={status} onChange={setStatus} chips={[{ value: '', label: t("All") }, ...Object.entries(PO_STATUS).map(([value, label]) => ({ value, label }))]} />
      </div>
      <ErrorText error={error} />
      {!list.data && <Loading error={list.error} />}
      {list.data && shown.length === 0 && <EmptyState title={t("No purchase orders yet")}>{coordinator ? t("Create one with “+ New purchase order”.") : null}</EmptyState>}
      {shown.length > 0 && (
        <TableWrap><table className="grid">
          <thead><tr><th>{t("PO")}</th><th>{t("Supplier")}</th><th>{t("Lines")}</th><th className="num">{t("Total")}</th><th className="num">{t("Billable to client")}</th><th className="num">{t("Included")}</th><th>{t("Supplier invoice")}</th><th>{t("Status")}</th><th /></tr></thead>
          <tbody>{shown.map((p) => (
            <tr key={p.id}>
              <td><strong>{p.poNumber}</strong><div className="muted small">{formatDate(p.orderDate)} · {p.createdByName}</div></td>
              <td>{p.supplierName}{(p.clientName || p.auditRoundName) && <div className="muted small">{[p.clientName, p.auditRoundName].filter(Boolean).join(' · ')}</div>}</td>
              <td>{p.lines.map((l) => <div key={l.id} className="small">{PO_CATEGORY[l.category]}: {l.description} · {formatAmount(l.lineTotal, 'EUR')} <span className="muted">({PO_BILLING_LABEL[l.billing]})</span></div>)}</td>
              <td className="num">{formatAmount(p.total, 'EUR')}</td>
              <td className="num">{formatAmount(p.billableTotal, 'EUR')}</td>
              <td className="num">{formatAmount(p.includedTotal, 'EUR')}</td>
              <td>{p.supplierInvoiceNumber ? <>{p.supplierInvoiceNumber} · {formatAmount(p.supplierInvoiceAmount, 'EUR')}{p.status === 'disputed' && <div className="small bad">{tf("Difference {amount}", { amount: formatAmount(p.variance, 'EUR') })}</div>}</> : '—'}</td>
              <td>{p.status === 'disputed' && <StatusBadge status="not_compliant" label={PO_STATUS.disputed} />}<WorkflowStepper compact current={p.status === 'matched' ? 'matched' : 'open'} stopped={p.status === 'cancelled' ? PO_STATUS.cancelled : undefined} record={tf("PO {n}", { n: p.poNumber })} link="/retailpower/procurement" onChanged={list.reload}
                steps={[{ key: 'open', label: PO_STATUS.open, done: { by: p.createdByName, at: p.createdAt } }, { key: 'matched', label: PO_STATUS.matched, owner: t("a coordinator"), nudgeRole: 'HQ_ADMIN', prerequisite: t("Match the supplier invoice with “Match invoice”."), done: p.matchedByName ? { by: p.matchedByName, at: p.matchedAt } : undefined }]} /></td>
              <td>{coordinator && (p.status === 'open' || p.status === 'disputed') && <button disabled={busy} onClick={() => setMatching(p)}>{t("Match invoice")}</button>}
                {coordinator && p.status === 'open' && <button disabled={busy} onClick={async () => { if (window.confirm(t("Cancel this purchase order?")) && (await run(() => api.cancelPurchaseOrder(p.id)))) list.reload(); }}>{t("Cancel")}</button>}</td>
            </tr>
          ))}</tbody>
        </table></TableWrap>
      )}
      {adding && <Drawer title={t("New purchase order")} onClose={() => setAdding(false)}><NewPurchaseOrderForm onCancel={() => setAdding(false)} onDone={() => { setAdding(false); list.reload(); }} /></Drawer>}
      {matching && <Drawer title={t("Match supplier invoice")} onClose={() => setMatching(null)}><MatchInvoiceForm po={matching} onCancel={() => setMatching(null)} onDone={() => { setMatching(null); list.reload(); }} /></Drawer>}
    </ViewFrame>
  );
}
