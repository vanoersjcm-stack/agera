import { useEffect, useRef, useState } from 'react';
import type { VisitContext, VisitSummary } from './api';
import { formatDate, formatDateTime } from './labels';
import { cacheGet, type OfflineProfile, PROFILE_DAYS } from './offlineDb';
import { assignedVisits, type AssignedVisit } from './offlinePrefetch';
import { queuePhoto, queueReport, useOfflineQueue } from './offlineQueue';
import { CHECKLIST, COMPLIANCE_CHOICES } from './retailpower/StoreVisits';
import { t, tf } from './i18n';

/**
 * Offline field mode: opened when the installed app starts without a connection. It shows the visits that were saved
 * on this device for the last signed-in user, and queues visit reports and photos. Nothing is sent from here: the
 * queue is sent after the user is back online and signed in again (as the same user).
 */
export function OfflineApp({ profile }: { profile: OfflineProfile }) {
  const [online, setOnline] = useState(navigator.onLine);
  const [data, setData] = useState<{ visits: AssignedVisit[]; savedAt: number } | null | undefined>(undefined);
  const [open, setOpen] = useState<AssignedVisit | null>(null);
  const queue = useOfflineQueue();
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    void assignedVisits().then(setData, () => setData(null));
    return () => (window.removeEventListener('online', sync), window.removeEventListener('offline', sync));
  }, []);
  return (
    <div className="offline-app">
      <header className="offline-app-head">
        <img src="/icons/agera-192.png" alt="" width={32} height={32} />
        <div>
          <strong>{t("Agera · offline field mode")}</strong>
          <div className="muted small">{profile.name} · {profile.tenantName}</div>
        </div>
        <span className="offline-pill" role="status">{tf("{n} items waiting to be sent", { n: queue.queued })}</span>
      </header>
      <main>
        {online ? (
          <p className="callout">
            {t("You're back online.")} <button className="primary small" onClick={() => window.location.assign('/')}>{t("Sign in and send")}</button>
          </p>
        ) : (
          <p className="callout">{tf("You're offline. Reports and photos you save here stay on this device and are sent when you're back online and signed in as {name}.", { name: profile.name })}</p>
        )}
        {open ? (
          <OfflineVisit item={open} onBack={() => setOpen(null)} />
        ) : data === undefined ? (
          <p className="muted">{t("Loading…")}</p>
        ) : !data || data.visits.length === 0 ? (
          <p className="muted">{t("No visits were saved on this device. Open Agera once while online to save your upcoming visits for offline use.")}</p>
        ) : (
          <>
            <h2>{t("My upcoming visits")}</h2>
            <p className="muted small">{tf("Saved on this device {when}. Offline mode can be opened for {days} days after your last sign-in.", { when: formatDateTime(new Date(data.savedAt).toISOString()), days: PROFILE_DAYS })}</p>
            <ul className="offline-visits">
              {data.visits.map((v) => (
                <li key={v.visit.id}>
                  <button className="link" onClick={() => setOpen(v)}>
                    <strong>{v.storeName}</strong>{v.storeCity ? ` · ${v.storeCity}` : ''}
                    <span className="muted"> · {formatDate(v.visit.visitDate)}</span>
                  </button>
                  {queue.entries.some((e) => e.visitId === v.visit.id) && <span className="badge">{t("Queued")}</span>}
                </li>
              ))}
            </ul>
          </>
        )}
      </main>
    </div>
  );
}

function OfflineVisit({ item, onBack }: { item: AssignedVisit; onBack: () => void }) {
  const visitId = item.visit.id;
  const storeId = item.visit.storeId;
  const label = `${item.storeName} · ${formatDate(item.visit.visitDate)}`;
  const [summary, setSummary] = useState<VisitSummary | null>(null);
  const [context, setContext] = useState<VisitContext | null>(null);
  const [text, setText] = useState('');
  const [checklist, setChecklist] = useState<Record<string, boolean>>({});
  const [compliance, setCompliance] = useState('');
  const [outOfStock, setOutOfStock] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const files = useRef<HTMLInputElement>(null);
  useEffect(() => {
    void cacheGet<VisitSummary>(`/visits/${visitId}/summary`).then((h) => {
      if (!h) return;
      setSummary(h.data);
      const audit = h.data.report?.auditData ?? {};
      setText(h.data.report?.summary ?? '');
      setChecklist((audit.checklist ?? {}) as Record<string, boolean>);
      if (typeof audit.complianceStatus === 'string') setCompliance(audit.complianceStatus);
      if (Array.isArray(audit.outOfStockItems)) setOutOfStock((audit.outOfStockItems as string[]).join('\n'));
    });
    void cacheGet<VisitContext>(`/v1/field/visits/${visitId}/context`).then((h) => h && setContext(h.data));
  }, [visitId]);

  const save = () => {
    const audit = summary?.report?.auditData ?? {};
    const items = outOfStock.split(/[\n,]/).map((i) => i.trim()).filter(Boolean);
    void queueReport(visitId, storeId, { summary: text.trim(), auditData: { ...audit, checklist, complianceStatus: compliance, outOfStockItems: items } }, label).then(
      () => setMessage(t("Saved on this device. It is sent when you're back online and signed in.")),
      (e: unknown) => setMessage(e instanceof Error ? e.message : String(e)),
    );
  };
  const addPhotos = (list: FileList | null) => {
    if (!list?.length) return;
    void Promise.all(Array.from(list).map((f) => queuePhoto(visitId, storeId, f, label))).then(
      () => (setMessage(tf("{n} photos saved on this device", { n: list.length })), files.current && (files.current.value = '')),
      (e: unknown) => setMessage(e instanceof Error ? e.message : String(e)),
    );
  };

  return (
    <div className="card-panel">
      <button className="secondary small" onClick={onBack}>← {t("My upcoming visits")}</button>
      <h2>{item.storeName}</h2>
      <p className="muted">{formatDateTime(item.visit.visitDate)}{item.visit.notes ? ` · ${item.visit.notes}` : ''}</p>
      {!summary && <p className="muted small">{t("The details of this visit were not saved on this device; you can still write a report.")}</p>}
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
        {context?.auditRound?.checklist.map((entry, i) => (
          <label key={`round-${i}`} className="check-row">
            <input type="checkbox" checked={!!checklist[`round:${entry}`]} onChange={(e) => setChecklist({ ...checklist, [`round:${entry}`]: e.target.checked })} />
            {entry}
          </label>
        ))}
      </div>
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
      </div>
      <label className="field">
        <span className="field-label">{t("Out-of-stock products")}</span>
        <textarea rows={3} value={outOfStock} onChange={(e) => setOutOfStock(e.target.value)} placeholder={t("One product per line, e.g.\nCola Zero 1.5L")} />
      </label>
      <div className="form-actions start">
        <button className="primary" disabled={!compliance} onClick={save}>{t("Save report on this device")}</button>
        <label className="photo-add">
          <input ref={files} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden onChange={(e) => addPhotos(e.target.files)} />
          {t("＋ Add photo")}
        </label>
        {!compliance && <span className="muted">{t("Choose a compliance result to save.")}</span>}
      </div>
      {message && <p className="callout" role="status">{message}</p>}
    </div>
  );
}
