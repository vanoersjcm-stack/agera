import { useEffect, useRef, useState } from 'react';
import { api, type VisitMedia, type VisitStatus, type VisitSummary } from '../api';
import { WorkflowStepper } from '../WorkflowStepper';
import { useClientFilter } from '../clientFilter';
import { isOffline, queuePhoto, queueReport } from '../offlineQueue';
import { useUsers, userName } from '../directory';
import { EditVisitDrawer } from '../EditForms';
import { COMPLIANCE, formatDate, formatDateTime, VISIT_STATUS } from '../labels';
import { EmptyState, ViewFrame } from '../Layout';
import { navigate, type Route, withParams } from '../router';
import { useShell } from '../shell';
import { DetailList, ErrorText, FilterChips, includesText, Loading, SearchInput, StatusBadge, useAction, useLoad, TableWrap } from '../ui';
import { t, tf, live } from '../i18n';

const SUITE_CRUMB = live(() => ({ label: t("RetailPower"), href: '#/retailpower' }));
const LIST_CRUMB = live(() => ({ label: t("Store visits"), href: '#/retailpower/store-visits' }));

export function StoreVisitsView({ route }: { route: Route }) {
  const { openNew } = useShell();
  const users = useUsers();
  const status = route.params.get('status') ?? 'upcoming';
  const q = route.params.get('q') ?? '';
  const clientFilter = useClientFilter();
  const visits = useLoad(() => api.visits(undefined, clientFilter?.id), [clientFilter?.id]);
  const stores = useLoad(() => api.stores());
  const storeName = (id: string) => stores.data?.items.find((s) => s.id === id)?.name ?? '…';
  const items = visits.data?.items ?? [];
  const count = (s: VisitStatus) => items.filter((v) => v.status === s).length;
  const filtered = items
    .filter(
      (v) =>
        (status === 'all' || (status === 'upcoming' ? v.status === 'PLANNED' || v.status === 'IN_PROGRESS' : v.status === status)) &&
        includesText([storeName(v.storeId), userName(users, v.fieldRepId, ''), v.notes], q),
    )
    .sort((a, b) => (status === 'upcoming' ? a.visitDate.localeCompare(b.visitDate) : b.visitDate.localeCompare(a.visitDate)));
  return (
    <ViewFrame title={t("Store visits")} crumbs={[SUITE_CRUMB, { label: t("Store visits") }]} actions={<button className="primary" onClick={() => openNew('store_visit')}>{t("+ New store visit")}</button>}>
      <div className="list-toolbar">
        <FilterChips
          value={status}
          onChange={(v) => navigate(withParams(route, { status: v === 'upcoming' ? null : v }))}
          chips={[
            { value: 'upcoming', label: t("Upcoming & ongoing"), count: count('PLANNED') + count('IN_PROGRESS') },
            { value: 'PLANNED', label: t("Planned"), count: count('PLANNED') },
            { value: 'IN_PROGRESS', label: t("In progress"), count: count('IN_PROGRESS') },
            { value: 'COMPLETED', label: t("Completed"), count: count('COMPLETED') },
            { value: 'CANCELLED', label: t("Cancelled"), count: count('CANCELLED') },
            { value: 'all', label: t("All"), count: items.length },
          ]}
        />
        <SearchInput value={q} onChange={(v) => navigate(withParams(route, { q: v }))} placeholder={t("Filter by store or field representative")} />
      </div>
      {!visits.data && <Loading error={visits.error} />}
      {visits.data && filtered.length === 0 && (
        <EmptyState title={items.length === 0 && !clientFilter ? t("No store visits yet") : t("No visits match this filter")} action={<button className="primary" onClick={() => openNew('store_visit')}>{t("+ New store visit")}</button>}>
          {items.length === 0 && !clientFilter ? t("Plan a visit to a store; the field representative then writes the report with photos.") : clientFilter && items.length === 0 ? tf("No visits to stores of {name}. Clear the client filter in the action bar to see all visits.", { name: clientFilter.name }) : t("Try another status.")}
        </EmptyState>
      )}
      {filtered.length > 0 && (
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
            {filtered.map((v) => (
              <tr key={v.id} onClick={() => navigate(`/retailpower/store-visits/${v.id}`)}>
                <td><a href={`#/retailpower/store-visits/${v.id}`}>{storeName(v.storeId)}</a></td>
                <td>{formatDateTime(v.visitDate)}</td>
                <td><StatusBadge status={v.status} label={VISIT_STATUS[v.status]} /></td>
                <td>{userName(users, v.fieldRepId)}</td>
              </tr>
            ))}
          </tbody>
        </table></TableWrap>
      )}
    </ViewFrame>
  );
}

function Photo({ media, onDelete }: { media: VisitMedia; onDelete?: () => void }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let url: string | null = null;
    api.photoBlob(media.url).then((blob) => {
      url = URL.createObjectURL(blob);
      setSrc(url);
    }, () => setSrc(null));
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [media.url]);
  return (
    <figure className="photo">
      {src ? <a href={src} target="_blank" rel="noreferrer"><img src={src} alt={t("Visit photo")} /></a> : <div className="photo-placeholder">{t("Loading…")}</div>}
      <figcaption>
        {formatDateTime(media.createdAt)}
        {onDelete && <button className="link-button danger" onClick={onDelete}>{t("Delete")}</button>}
      </figcaption>
    </figure>
  );
}

export const CHECKLIST = live(() => ([
  { key: 'shelfStocked', label: t("Shelf fully stocked") },
  { key: 'pricingCorrect', label: t("Price labels correct") },
  { key: 'promoPlaced', label: t("Promotion material placed") },
  { key: 'planogramFollowed', label: t("Shelf layout (planogram) followed") },
] as const));

export const COMPLIANCE_CHOICES = live(() => ([
  { value: 'compliant', label: t("Compliant") },
  { value: 'needs_follow_up', label: t("Needs follow-up") },
  { value: 'not_compliant', label: t("Not compliant") },
]));

function ReportStep({ summary, editable, onSaved }: { summary: VisitSummary; editable: boolean; onSaved: () => void }) {
  const { notify } = useShell();
  const report = summary.report;
  const audit = report?.auditData ?? {};
  const savedChecklist = (audit.checklist ?? {}) as Record<string, boolean>;
  const [text, setText] = useState(report?.summary ?? '');
  const [checklist, setChecklist] = useState<Record<string, boolean>>(savedChecklist);
  const [compliance, setCompliance] = useState(typeof audit.complianceStatus === 'string' ? audit.complianceStatus : '');
  const [outOfStock, setOutOfStock] = useState(Array.isArray(audit.outOfStockItems) ? (audit.outOfStockItems as string[]).join('\n') : '');
  const context = useLoad(() => api.visitContext(summary.visit.id), [summary.visit.id]);
  const products = useLoad(() => api.products(), []);
  const savedChecks = Array.isArray(audit.planogramChecks) ? (audit.planogramChecks as { productId: string; actualFacings: number }[]) : [];
  const [facings, setFacings] = useState<Record<string, string>>(Object.fromEntries(savedChecks.map((c) => [c.productId, String(c.actualFacings)])));
  const [pickProduct, setPickProduct] = useState('');
  const { openNew } = useShell();
  const planogramItems = (context.data?.planograms ?? []).flatMap((g) => g.items.map((i) => ({ ...i, planogram: g.name })));
  const planogramChecks = planogramItems
    .filter((i) => facings[i.productId] !== undefined && facings[i.productId] !== '')
    .map((i) => ({ productId: i.productId, expectedFacings: i.expectedFacings, actualFacings: Math.max(0, Math.round(Number(facings[i.productId]) || 0)) }));
  const liveScore = (() => {
    const exp = planogramChecks.reduce((s, c) => s + c.expectedFacings, 0);
    return exp ? Math.round((planogramChecks.reduce((s, c) => s + Math.min(c.actualFacings, c.expectedFacings), 0) / exp) * 100) : null;
  })();
  const save = useAction();
  const photos = useAction();
  const fileInput = useRef<HTMLInputElement>(null);
  const visitId = summary.visit.id;

  const storeId = summary.visit.storeId;
  const queueLabel = `${t("Visit")} ${formatDate(summary.visit.visitDate)}`;
  const saveReport = () => {
    const items = outOfStock.split(/[\n,]/).map((i) => i.trim()).filter(Boolean);
    const body = { summary: text.trim(), auditData: { ...audit, checklist, complianceStatus: compliance, outOfStockItems: items, ...(planogramChecks.length ? { planogramChecks } : {}) } };
    const queue = () => queueReport(visitId, storeId, body, queueLabel).then(() => notify(t("Offline: the visit report is queued and sent automatically when the connection is back")));
    if (isOffline()) return void queue();
    void save
      .run(() => api.saveVisitReport(visitId, body).catch((e: unknown) => (isOffline(e) ? queue().then(() => null) : Promise.reject(e))))
      .then((r) => {
        if (!r) return;
        setReplenishment(r.replenishmentRoomId ?? null);
        notify(r.replenishmentRoomId ? t("Visit report saved · replenishment client room updated for the client") : t("Visit report saved"));
        onSaved();
      });
  };
  const [replenishment, setReplenishment] = useState<string | null>(null);

  const upload = (files: FileList | null) => {
    if (!files?.length) return;
    const count = files.length;
    void photos
      .run(async () => {
        let queued = 0;
        for (const file of Array.from(files)) {
          if (isOffline()) (await queuePhoto(visitId, storeId, file, queueLabel), queued++);
          else await api.uploadVisitPhoto(visitId, file).catch((e: unknown) => (isOffline(e) ? queuePhoto(visitId, storeId, file, queueLabel).then(() => void queued++) : Promise.reject(e)));
        }
        if (queued) notify(t("Offline: photos are queued and uploaded automatically when the connection is back"));
        return queued < count;
      })
      .then((ok) => {
        if (fileInput.current) fileInput.current.value = '';
        if (ok) (notify(count > 1 ? tf("{n} photos added", { n: count }) : t("Photo added")), onSaved());
      });
  };

  const remove = (mediaId: string) =>
    window.confirm(t("Delete this photo?")) && void photos.run(() => api.deleteVisitPhoto(visitId, mediaId)).then((r) => r !== undefined && onSaved());

  return (
    <div className="card-panel">
      <h2>{t("Visit report")}</h2>
      <fieldset disabled={!editable || save.busy}>
        <label className="field">
          <span className="field-label">{t("Summary")}</span>
          <textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder={t("What did you find in the store?")} />
        </label>
        <div className="field">
          <span className="field-label">{t("Checklist")}</span>
          {CHECKLIST.map((c) => (
            <label key={c.key} className="check-row">
              <input type="checkbox" checked={!!checklist[c.key]} onChange={(e) => setChecklist({ ...checklist, [c.key]: e.target.checked })} />
              {c.label}
            </label>
          ))}
          {context.data?.auditRound && (
            <>
              <span className="field-hint">{t("Audit round “")}{context.data.auditRound.name}”:</span>
              {context.data.auditRound.checklist.map((item, i) => (
                <label key={`round-${i}`} className="check-row">
                  <input type="checkbox" checked={!!checklist[`round:${item}`]} onChange={(e) => setChecklist({ ...checklist, [`round:${item}`]: e.target.checked })} />
                  {item}
                </label>
              ))}
            </>
          )}
        </div>
        {planogramItems.length > 0 && (
          <div className="field">
            <span className="field-label">{t("Planogram check")} {liveScore != null && <strong className="score-pill">{liveScore}{t("% match")}</strong>}</span>
            <span className="field-hint">{t("Count the facings you see for each product; the match score is saved with the report.")}</span>
            {planogramItems.map((i) => (
              <div key={`${i.planogram}-${i.productId}`} className="line-row">
                <span className="line-name">{i.productName} <span className="muted small">{i.planogram}{i.shelf ? ` · ${i.shelf}` : ''}  {t("· expected")} {i.expectedFacings}</span></span>
                <input type="number" min={0} max={999} aria-label={tf("Facings found for {product}", { product: i.productName })} value={facings[i.productId] ?? ''} onChange={(e) => setFacings({ ...facings, [i.productId]: e.target.value })} />
              </div>
            ))}
            {typeof audit.planogramScore === 'number' && <span className="field-hint">{t("Saved score:")} {audit.planogramScore}%</span>}
          </div>
        )}
        <div className="field" role="radiogroup" aria-label={t("Compliance result")}>
          <span className="field-label">{t("Compliance result")}</span>
          <div className="radio-row">
            {COMPLIANCE_CHOICES.map((c) => (
              <label key={c.value} className={`radio-pill${compliance === c.value ? ' selected' : ''}`}>
                <input type="radio" name="compliance" value={c.value} checked={compliance === c.value} onChange={() => setCompliance(c.value)} />
                {c.label}
              </label>
            ))}
          </div>
          {typeof audit.complianceStatus === 'string' && !COMPLIANCE_CHOICES.some((c) => c.value === audit.complianceStatus) && (
            <span className="field-hint">{t("Imported result:")} {COMPLIANCE[audit.complianceStatus] ?? audit.complianceStatus}</span>
          )}
          <span className="field-hint">{t("“Not compliant” or “Needs follow-up” raises a store alert in Nexus › Alerts.")}</span>
        </div>
        <label className="field">
          <span className="field-label">{t("Out-of-stock products")}</span>
          {(products.data?.length ?? 0) > 0 && (
            <div className="line-row">
              <select value={pickProduct} onChange={(e) => setPickProduct(e.target.value)} aria-label={t("Pick an out-of-stock product")}>
                <option value="">{t("Pick from the catalogue…")}</option>
                {products.data!.map((p) => <option key={p.id} value={p.name}>{p.name} ({p.sku})</option>)}
              </select>
              <button type="button" className="secondary small" disabled={!pickProduct} onClick={() => (setOutOfStock([...outOfStock.split('\n').filter((l) => l.trim()), pickProduct].join('\n')), setPickProduct(''))}>{t("Add")}</button>
            </div>
          )}
          <textarea rows={3} value={outOfStock} onChange={(e) => setOutOfStock(e.target.value)} placeholder={t("One product per line, e.g.\nCola Zero 1.5L")} />
          <span className="field-hint">{t("If this store belongs to a client, saving opens a “Replenishment” client room where the client confirms each product.")}</span>
        </label>
        {replenishment && (
          <p className="callout">
            {t("Replenishment client room ready:")} <a href={`#/nexus/client-rooms/${replenishment}?tab=plan`}>{t("open the action plan")}</a>
          </p>
        )}
        {editable && (
          <div className="form-actions start">
            <button className="primary" onClick={saveReport} disabled={!compliance}>{save.busy ? t("Saving…") : report ? t("Update report") : t("Save report")}</button>
            {!compliance && <span className="muted">{t("Choose a compliance result to save.")}</span>}
          </div>
        )}
      </fieldset>
      <ErrorText error={save.error} />
      <h3>{t("Photos (")}{summary.media.length})</h3>
      <div className="photos">
        {summary.media.map((m) => (
          <Photo key={m.id} media={m} onDelete={editable ? () => remove(m.id) : undefined} />
        ))}
        {editable && (
          <label className="photo-add">
            <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={(e) => upload(e.target.files)} hidden />
            {photos.busy ? t("Uploading…") : t("＋ Add photo")}
          </label>
        )}
      </div>
      <p className="field-hint">{t("JPEG, PNG or WebP, up to 10 MB per photo.")}</p>
      <ErrorText error={photos.error} />
    </div>
  );
}

export function VisitDossier({ id }: { id: string }) {
  const { notify } = useShell();
  const users = useUsers();
  const summary = useLoad(() => api.visitSummary(id), [id]);
  const [editing, setEditing] = useState(false);
  const stores = useLoad(() => api.stores(), []);
  const workOrder = useLoad(() => (summary.data?.visit.workOrderId ? api.workOrder(summary.data.visit.workOrderId) : Promise.resolve(null)), [summary.data?.visit.workOrderId]);
  const action = useAction();
  const s = summary.data;
  if (!s) {
    return (
      <ViewFrame title={t("Store visit")} crumbs={[SUITE_CRUMB, LIST_CRUMB, { label: t("Loading…") }]}>
        <Loading error={summary.error} />
      </ViewFrame>
    );
  }
  const v = s.visit;
  const store = stores.data?.items.find((x) => x.id === v.storeId);
  const title = `${store?.name ?? 'Store visit'} · ${formatDate(v.visitDate)}`;
  const hasReport = !!s.report && typeof s.report.auditData.complianceStatus === 'string';
  const step = v.status === 'PLANNED' ? 0 : v.status === 'IN_PROGRESS' ? (hasReport ? 2 : 1) : 3;
  const setStatus = (status: VisitStatus, message: string) =>
    void action.run(() => api.setVisitStatus(id, status)).then((r) => r && (notify(message), summary.reload()));
  const cancel = () => window.confirm(t("Cancel this store visit?")) && setStatus('CANCELLED', 'Store visit cancelled');

  return (
    <ViewFrame
      title={title}
      subtitle={<StatusBadge status={v.status} label={VISIT_STATUS[v.status]} />}
      crumbs={[SUITE_CRUMB, LIST_CRUMB, { label: title }]}
      actions={
        (v.status === 'PLANNED' || v.status === 'IN_PROGRESS') && (
          <>
            <button className="secondary" onClick={() => setEditing(true)}>{t("Edit")}</button>
            <button className="secondary danger" disabled={action.busy} onClick={cancel}>{t("Cancel visit")}</button>
          </>
        )
      }
    >
      <div className="field-card">
      <div className="field-card-head">
        <h2>{store?.name ?? t("Store visit")}</h2>
        <p>{formatDateTime(v.visitDate)} · {VISIT_STATUS[v.status]}</p>
      </div>
      <div className="field-card-body">
      {v.status === 'CANCELLED' ? (
        <p className="callout">{t("This visit was cancelled.")}</p>
      ) : (
        <WorkflowStepper
          current={['PLANNED', 'IN_PROGRESS', 'REPORT', 'COMPLETED'][step]}
          record={title}
          link={`/retailpower/store-visits/${id}`}
          onChanged={summary.reload}
          steps={[
            { key: 'PLANNED', label: t("Planned") },
            { key: 'IN_PROGRESS', label: t("In progress"), owner: userName(users, v.fieldRepId), nudgeUserId: v.fieldRepId, advance: v.status === 'PLANNED' ? () => api.setVisitStatus(id, 'IN_PROGRESS') : undefined },
            { key: 'REPORT', label: t("Visit report"), owner: userName(users, v.fieldRepId), nudgeUserId: v.fieldRepId, prerequisite: t("Save the report with a compliance result below.") },
            { key: 'COMPLETED', label: t("Completed"), owner: userName(users, v.fieldRepId), nudgeUserId: v.fieldRepId, prerequisite: hasReport ? undefined : t("Save the report with a compliance result before completing the visit."), advance: v.status === 'IN_PROGRESS' && hasReport ? () => api.setVisitStatus(id, 'COMPLETED') : undefined },
          ]}
        />
      )}
      <ErrorText error={action.error} />
      <DetailList
        items={[
          ['Store', store ? <a href={`#/retailpower/stores/${store.id}`}>{store.name} ({store.storeCode})</a> : '…'],
          ['Date and time', formatDateTime(v.visitDate)],
          ['Field representative', userName(users, v.fieldRepId)],
          ['Linked work order', workOrder.data ? <a href={`#/retailpower/work-orders/${workOrder.data.id}`}>{workOrder.data.title}</a> : 'None'],
          ['Notes', v.notes || '—'],
        ]}
      />
      {v.status === 'PLANNED' && (
        <div className="next-step">
          <p>{t("When you arrive at the store, start the visit to write the report and add photos.")}</p>
          <button className="primary" disabled={action.busy} onClick={() => setStatus('IN_PROGRESS', 'Visit started')}>{t("Start visit")}</button>
        </div>
      )}
      {v.status !== 'PLANNED' && v.status !== 'CANCELLED' && (
        <ReportStep key={s.report?.updatedAt ?? 'new'} summary={s} editable={v.status === 'IN_PROGRESS'} onSaved={summary.reload} />
      )}
      {v.status === 'IN_PROGRESS' && (
        <div className="next-step">
          <p>{hasReport ? t("The report is saved. Complete the visit when you are done.") : t("Save the report with a compliance result before completing the visit.")}</p>
          <button className="primary" disabled={action.busy || !hasReport} onClick={() => setStatus('COMPLETED', 'Visit completed')}>{t("Complete visit")}</button>
        </div>
      )}
      </div>
      </div>
      {editing && (
        <EditVisitDrawer record={v} onClose={() => setEditing(false)} onSaved={() => (setEditing(false), notify(t("Store visit updated")), summary.reload())} />
      )}
    </ViewFrame>
  );
}
