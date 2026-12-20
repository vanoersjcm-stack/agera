import { type FormEvent, useState } from 'react';
import { api, type Agreement, type Store, type StoreStatus, type Visit, type WorkOrder, type WorkOrderPriority } from './api';
import { useUsers } from './directory';
import { STORE_STATUS, WORK_ORDER_PRIORITY } from './labels';
import { activeClients, chainRelations, partnerRelations, useClients } from './directory';
import { AddressFields, addressBody, addressValue } from './address';
import { Drawer, ErrorText, Field, FormActions, useAction } from './ui';
import { t } from './i18n';

type Change = { target: { value: string } };
const opt = (v: string) => v.trim() || null;

/** ISO timestamp → value for <input type="datetime-local"> in the browser's time zone. */
function toLocalInput(iso: string): string {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

interface EditProps<T> {
  record: T;
  onClose: () => void;
  onSaved: (updated: T) => void;
}

export function EditStoreDrawer({ record, onClose, onSaved }: EditProps<Store>) {
  const [form, setForm] = useState({
    storeCode: record.storeCode,
    name: record.name,
    region: record.region ?? '',
    email: record.email ?? '',
    phone: record.phone ?? '',
    status: record.status,
    clientId: record.clientId ?? '',
    chainId: record.chainId ?? '',
    partnerId: record.partnerId ?? '',
  });
  const [addr, setAddr] = useState(addressValue(record));
  const storeClients = useClients();
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof form) => (e: Change) => setForm({ ...form, [k]: e.target.value });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() =>
      api.updateStore(record.id, {
        storeCode: form.storeCode.trim(),
        name: form.name.trim(),
        ...addressBody(addr),
        region: opt(form.region),
        email: opt(form.email),
        phone: opt(form.phone),
        status: form.status,
        clientId: form.clientId || null,
        chainId: form.chainId || null,
        partnerId: form.partnerId || null,
      }),
    ).then((r) => r && onSaved(r));
  };
  return (
    <Drawer title={t("Edit store")} onClose={onClose}>
      <form onSubmit={submit}>
        <Field label={t("Store name")}><input required maxLength={200} value={form.name} onChange={set('name')} autoFocus /></Field>
        <Field label={t("Store code")} hint={t("Must be unique")}><input required maxLength={50} value={form.storeCode} onChange={set('storeCode')} /></Field>
        <AddressFields value={addr} onChange={setAddr} />
        <Field label={t("Region")} hint={t("Used to select stores for campaign rounds")}><input maxLength={100} value={form.region} onChange={set('region')} /></Field>
        <Field label={t("Store e-mail")} hint={t("Used for the pre-filled e-mail to the store")}><input type="email" maxLength={254} value={form.email} onChange={set('email')} /></Field>
        <Field label={t("Phone")}><input maxLength={40} value={form.phone} onChange={set('phone')} /></Field>
        <Field label={t("Client")} hint={t("The brand or client whose products this store carries")}>
          <select value={form.clientId} onChange={set('clientId')}>
            <option value="">{t("No client")}</option>
            {activeClients(storeClients).concat(storeClients.filter((c) => c.clientId === record.clientId && !activeClients(storeClients).includes(c))).map((c) => <option key={c.clientId} value={c.clientId}>{c.name}</option>)}
          </select>
        </Field>
        <Field label={t("Chain")} hint={t("Optional: the retailer this store belongs to; leave empty if it is the client itself")}>
          <select value={form.chainId} onChange={(e) => { const chainId = e.target.value; const def = storeClients.find((c) => c.clientId === chainId)?.defaultPartnerId; setForm({ ...form, chainId, partnerId: form.partnerId || def || '' }); }}>
            <option value="">{t("No chain")}</option>
            {chainRelations(storeClients).concat(storeClients.filter((c) => c.clientId === record.chainId && c.status !== 'active')).map((c) => <option key={c.clientId} value={c.clientId}>{c.name}</option>)}
          </select>
        </Field>
        <Field label={t("Partner")} hint={t("Optional: third party of category Partner that co-sponsors this store")}>
          <select value={form.partnerId} onChange={(e) => setForm({ ...form, partnerId: e.target.value })}>
            <option value="">{t("No partner")}</option>
            {partnerRelations(storeClients).concat(storeClients.filter((c) => c.clientId === record.partnerId && c.status !== 'active')).map((c) => <option key={c.clientId} value={c.clientId}>{c.name}</option>)}
          </select>
        </Field>
        <Field label={t("Status")}>
          <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as StoreStatus })}>
            {Object.entries(STORE_STATUS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </Field>
        <ErrorText error={error} />
        <FormActions busy={busy} submitLabel={t("Save changes")} onCancel={onClose} />
      </form>
    </Drawer>
  );
}

export function EditWorkOrderDrawer({ record, onClose, onSaved }: EditProps<WorkOrder>) {
  const [title, setTitle] = useState(record.title);
  const [description, setDescription] = useState(record.description ?? '');
  const [priority, setPriority] = useState<WorkOrderPriority>(record.priority);
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.updateWorkOrder(record.id, { title: title.trim(), description: opt(description), priority })).then((r) => r && onSaved(r));
  };
  return (
    <Drawer title={t("Edit work order")} onClose={onClose}>
      <form onSubmit={submit}>
        <Field label={t("Title")}><input required maxLength={255} value={title} onChange={(e) => setTitle(e.target.value)} autoFocus /></Field>
        <Field label={t("Description")}><textarea rows={5} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        <Field label={t("Priority")}>
          <select value={priority} onChange={(e) => setPriority(e.target.value as WorkOrderPriority)}>
            {Object.entries(WORK_ORDER_PRIORITY).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </Field>
        <ErrorText error={error} />
        <FormActions busy={busy} submitLabel={t("Save changes")} onCancel={onClose} />
      </form>
    </Drawer>
  );
}

export function EditVisitDrawer({ record, onClose, onSaved }: EditProps<Visit>) {
  const users = useUsers();
  const [visitDate, setVisitDate] = useState(toLocalInput(record.visitDate));
  const [fieldRepId, setFieldRepId] = useState(record.fieldRepId);
  const [notes, setNotes] = useState(record.notes ?? '');
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.updateVisit(record.id, { visitDate: new Date(visitDate).toISOString(), fieldRepId, notes: opt(notes) })).then((r) => r && onSaved(r));
  };
  return (
    <Drawer title={t("Edit store visit")} onClose={onClose}>
      <form onSubmit={submit}>
        <Field label={t("Date and time")}><input type="datetime-local" required value={visitDate} onChange={(e) => setVisitDate(e.target.value)} autoFocus /></Field>
        <Field label={t("Field representative")}>
          <select value={fieldRepId} onChange={(e) => setFieldRepId(e.target.value)}>
            {!users.some((u) => u.id === fieldRepId) && <option value={fieldRepId}>{t("Current representative")}</option>}
            {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </Field>
        <Field label={t("Notes")}><textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        <ErrorText error={error} />
        <FormActions busy={busy} submitLabel={t("Save changes")} onCancel={onClose} />
      </form>
    </Drawer>
  );
}

export function EditAgreementDrawer({ record, onClose, onSaved }: EditProps<Agreement>) {
  const [title, setTitle] = useState(record.title);
  const [documentUrl, setDocumentUrl] = useState(record.documentUrl);
  const [runRate, setRunRate] = useState({ annualValue: record.annualValue, churnRisk: record.churnRisk ?? '0', endDate: record.endDate ?? '' });
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() =>
      api.updateAgreement(record.id, {
        title: title.trim(),
        documentUrl: documentUrl.trim(),
        annualValue: runRate.annualValue || '0',
        churnRisk: runRate.churnRisk || '0',
        endDate: runRate.endDate || null,
      }),
    ).then((r) => r && onSaved(r));
  };
  return (
    <Drawer title={t("Edit agreement")} onClose={onClose}>
      <form onSubmit={submit}>
        <Field label={t("Title")}><input required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} autoFocus /></Field>
        <Field label={t("Link to the agreement document")} hint={t("A web address starting with https://")}>
          <input type="url" required maxLength={500} value={documentUrl} onChange={(e) => setDocumentUrl(e.target.value)} />
        </Field>
        <div className="field-row">
          <Field label={t("Annual value (EUR)")}><input type="number" min={0} step="0.01" value={runRate.annualValue} onChange={(e) => setRunRate({ ...runRate, annualValue: e.target.value })} /></Field>
          <Field label={t("Churn risk (EUR)")} hint={t("Part that may not renew")}><input type="number" min={0} step="0.01" value={runRate.churnRisk} onChange={(e) => setRunRate({ ...runRate, churnRisk: e.target.value })} /></Field>
        </div>
        <Field label={t("End date")}><input type="date" value={runRate.endDate} onChange={(e) => setRunRate({ ...runRate, endDate: e.target.value })} /></Field>
        <ErrorText error={error} />
        <FormActions busy={busy} submitLabel={t("Save changes")} onCancel={onClose} />
      </form>
    </Drawer>
  );
}
