import { AddressFields, addressBody, addressValue } from './address';
import { formatNumber } from './format';
import { formatDate, workingDaysFromToday } from './labels';
import { NewPriceListForm, NewTemplateForm } from './nexus/Commercial';
import { NewSurveyForm } from './nexus/Surveys';
import { type DocIconKind, NewMailForm, NewSpreadsheetForm, NewTextDocumentForm } from './DocumentCreate';
import { NewMemoForm, OfficeOrSimple } from './office';
import { ContactNameFields, contactNameBody, contactNameForm } from './nexus/ContactName';
import { canAddCategory, COMPANY_SIZES, ENTITY_CATEGORY, isClientCategory, ORGANIZATION_TYPE, sortedCategories } from './nexus/ThirdParties';
import { NewExceptionForm } from './symphony/Workflow';
import { NewAuditRoundForm, NewCampaignRoundForm, NewFieldOrderForm, NewPlanogramForm, NewProductForm } from './retailpower/Field';
import { type FormEvent, useEffect, useState } from 'react';
import { api, type Agreement, type BillableSources, type ClientLifecycle, type CompanySize, type GenerateInvoiceInput, type CreatedApiKey, type EntityCategory, type OptionalModule, type OrganizationType, type Product, type Store, type VisitModel, type WorkOrder } from './api';
import { activeClients, contractedClients, chainRelations, partnerRelations, clientName, invalidateDirectory, useClients, useUsers } from './directory';
import { navigate, suiteBase } from './router';
import type { NewDefaults, NewKind } from './shell';
import { Drawer, ErrorText, Field, FormActions, useAction, TableWrap } from './ui';
import { t as tr, tf, live } from './i18n';

export interface NewItem {
  kind: NewKind;
  label: string;
  group: 'Document' | 'Nexus' | 'RetailPower' | 'Symphony';
  /** Extra suites whose menu also lists this item. */
  also?: ('Nexus' | 'RetailPower' | 'Symphony')[];
  hint?: string;
  icon?: DocIconKind;
  platformAdminOnly?: boolean;
  adminOnly?: boolean;
  /** Hidden when Workspace setup turns this module off. */
  module?: OptionalModule;
}

export const NEW_ITEMS: NewItem[] = live(() => ([
  { kind: 'doc_text', label: tr("New Agera.text document"), hint: tr("Blank or from a template, filled with client data; opens in Agera Office"), icon: 'text', group: 'Document' },
  { kind: 'doc_sheet', label: tr("New Agera.calc document"), hint: tr("Blank, price tiers or a payment schedule; opens in Agera Office"), icon: 'sheet', group: 'Document' },
  { kind: 'doc_slides', label: tr("New Agera.slides document"), hint: tr("Blank 16:9 presentation; opens in Agera Office"), icon: 'slides', group: 'Document' },
  { kind: 'doc_mail', label: tr("New Agera.email"), hint: tr("Compose from a template; opens in your e-mail program"), icon: 'mail', group: 'Document' },
  { kind: 'memo', label: tr("Agera Memo"), hint: tr("A5 internal memo with From, To, Subject and Date; opens in Agera Office"), icon: 'text', group: 'Document' },
  { kind: 'deal', label: tr("Deal"), group: 'Nexus' },
  { kind: 'prospect', label: tr("Prospect"), hint: tr("New lead: deals, proposals and a client room, no invoices yet"), group: 'Nexus' },
  { kind: 'client', label: tr("Client"), group: 'Nexus' },
  { kind: 'contact', label: tr("Contact"), group: 'Nexus' },
  { kind: 'agreement', label: tr("Agreement"), group: 'Nexus' },
  { kind: 'client_room', label: tr("Client room"), group: 'Nexus' },
  { kind: 'exception', label: tr("Issue"), group: 'Nexus' },
  { kind: 'price_list', label: tr("Price list"), group: 'Nexus' },
  { kind: 'document_template', label: tr("Document template"), group: 'Nexus' },
  { kind: 'financial_plan', label: tr("Financial plan"), group: 'Nexus' },
  { kind: 'work_order', label: tr("Work order"), group: 'RetailPower' },
  { kind: 'store_visit', label: tr("Store visit"), group: 'RetailPower' },
  { kind: 'store', label: tr("Store"), group: 'RetailPower' },
  { kind: 'field_order', label: tr("Field order"), group: 'RetailPower' },
  { kind: 'audit_round', label: tr("Audit round"), group: 'RetailPower' },
  { kind: 'campaign_round', label: tr("Campaign round"), group: 'RetailPower', adminOnly: true },
  { kind: 'product', label: tr("Product"), group: 'RetailPower' },
  { kind: 'planogram', label: tr("Planogram"), group: 'RetailPower', module: 'planograms' },
  { kind: 'invoice', label: tr("Invoice"), group: 'Symphony' },
  { kind: 'automation', label: tr("Automation"), group: 'Symphony' },
  { kind: 'survey', label: tr("Survey"), group: 'Symphony', also: ['Nexus'] },
  { kind: 'user_invite', label: tr("Invite person"), group: 'Symphony', adminOnly: true },
  { kind: 'organisation', label: tr("Organisation"), group: 'Symphony', platformAdminOnly: true },
  { kind: 'integration_key', label: tr("Integration key"), group: 'Symphony', platformAdminOnly: true },
]));

interface FormProps {
  defaults: NewDefaults;
  onDone: (route?: string, message?: string) => void;
  onCancel: () => void;
}

function useSubmit(onDone: FormProps['onDone']) {
  const action = useAction();
  const submit = (e: FormEvent, work: () => Promise<{ route?: string; message: string } | undefined>) => {
    e.preventDefault();
    void action.run(work).then((result) => {
      if (result) {
        invalidateDirectory();
        onDone(result.route, result.message);
      }
    });
  };
  return { ...action, submit };
}

function WorkOrderForm({ onDone, onCancel }: FormProps) {
  const users = useUsers();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [assignee, setAssignee] = useState('');
  const { busy, error, submit } = useSubmit(onDone);
  return (
    <form
      onSubmit={(e) =>
        submit(e, async () => {
          const w = await api.createWorkOrder({ title: title.trim(), description: description.trim() || undefined, assignedUserId: assignee || null });
          return { route: `/retailpower/work-orders/${w.id}`, message: `Work order “${w.title}” created` };
        })
      }
    >
      <Field label={tr("Title")}>
        <input required maxLength={255} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={tr("e.g. Q3 shelf reset MediaMarkt")} autoFocus />
      </Field>
      <Field label={tr("Description")} hint={tr("Optional: what needs to be done")}>
        <textarea rows={4} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <Field label={tr("Assign to")} hint={tr("Optional: you can also assign it later")}>
        <select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
          <option value="">{tr("Not assigned")}</option>
          {users.map((u) => (
            <option key={u.id} value={u.id}>{u.name}</option>
          ))}
        </select>
      </Field>
      <ErrorText error={error} />
      <FormActions busy={busy} submitLabel={tr("Create work order")} onCancel={onCancel} />
    </form>
  );
}

function todayAtNine(): string {
  const d = new Date();
  d.setHours(9, 0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T09:00`;
}

function StoreVisitForm({ defaults, onDone, onCancel }: FormProps) {
  const users = useUsers();
  const [stores, setStores] = useState<Store[]>([]);
  const [workOrders, setWorkOrders] = useState<WorkOrder[]>([]);
  const [storeId, setStoreId] = useState(defaults.storeId ?? '');
  const [date, setDate] = useState(todayAtNine);
  const [rep, setRep] = useState('');
  const [workOrderId, setWorkOrderId] = useState(defaults.workOrderId ?? '');
  const [notes, setNotes] = useState('');
  const [model, setModel] = useState<VisitModel>('round');
  const [windowStart, setWindowStart] = useState('');
  const [windowEnd, setWindowEnd] = useState('');
  const [hours, setHours] = useState('6');
  const { busy, error, submit } = useSubmit(onDone);
  useEffect(() => {
    api.stores().then((p) => setStores(p.items), () => undefined);
    api.workOrders().then((p) => setWorkOrders(p.items.filter((w) => w.status === 'PENDING' || w.status === 'IN_PROGRESS')), () => undefined);
  }, []);
  return (
    <form
      onSubmit={(e) =>
        submit(e, async () => {
          const v = await api.createVisit({
            storeId,
            visitDate: new Date(date).toISOString(),
            fieldRepId: rep || null,
            workOrderId: workOrderId || null,
            notes: notes.trim() || undefined,
            visitModel: model,
            windowStart: model === 'round' && windowStart ? windowStart : null,
            windowEnd: model === 'round' && windowEnd ? windowEnd : null,
            plannedMinutes: model === 'dedicated' ? Math.round(Number(hours) * 60) : null,
          });
          return { route: `/retailpower/store-visits/${v.id}`, message: 'Store visit planned' };
        })
      }
    >
      <Field label={tr("Store")}>
        <select required value={storeId} onChange={(e) => setStoreId(e.target.value)} autoFocus>
          <option value="">{tr("Choose a store…")}</option>
          {stores.map((s) => (
            <option key={s.id} value={s.id}>{s.name} ({s.storeCode})</option>
          ))}
        </select>
      </Field>
      <Field label={tr("Date and time")}>
        <input type="datetime-local" required value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>
      <Field label={tr("Scheduling model")} hint={model === 'round' ? tr("Model A: one of 8–12 stops in a day round. Give a time window instead of a fixed time.") : tr("Model B: a dedicated visit of most of the day, for demo days or long merchandising builds (1–2 a day).")}>
        <select value={model} onChange={(e) => setModel(e.target.value as VisitModel)}>
          <option value="round">{tr("Round stop (model A)")}</option>
          <option value="dedicated">{tr("Dedicated visit (model B)")}</option>
        </select>
      </Field>
      {model === 'round' ? (
        <Field label={tr("Time window")} hint={tr("Optional: e.g. 09:00–11:00")}>
          <div className="inline-fields">
            <input type="time" aria-label={tr("Start")} required={!!windowEnd} value={windowStart} onChange={(e) => setWindowStart(e.target.value)} />
            –
            <input type="time" aria-label={tr("End")} required={!!windowStart} min={windowStart || undefined} value={windowEnd} onChange={(e) => setWindowEnd(e.target.value)} />
          </div>
        </Field>
      ) : (
        <Field label={tr("Planned duration (hours)")}>
          <input type="number" min={1} max={12} step={0.5} required value={hours} onChange={(e) => setHours(e.target.value)} />
        </Field>
      )}
      <Field label={tr("Field representative")}>
        <select value={rep} onChange={(e) => setRep(e.target.value)}>
          <option value="">{tr("Me")}</option>
          {users.map((u) => (
            <option key={u.id} value={u.id}>{u.name}</option>
          ))}
        </select>
      </Field>
      <Field label={tr("Linked work order")} hint={tr("Optional")}>
        <select value={workOrderId} onChange={(e) => setWorkOrderId(e.target.value)}>
          <option value="">{tr("None")}</option>
          {workOrders.map((w) => (
            <option key={w.id} value={w.id}>{w.title}</option>
          ))}
        </select>
      </Field>
      <Field label={tr("Notes")} hint={tr("Optional: instructions for the visit")}>
        <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <ErrorText error={error} />
      <FormActions busy={busy} submitLabel={tr("Plan visit")} onCancel={onCancel} />
    </form>
  );
}

function StoreForm({ onDone, onCancel }: FormProps) {
  const [form, setForm] = useState({ storeCode: '', name: '', region: '', email: '', phone: '', clientId: '', chainId: '', partnerId: '' });
  const [addr, setAddr] = useState(addressValue({}, 'Netherlands'));
  const allRelations = useClients();
  const storeClients = contractedClients(allRelations);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });
  const { busy, error, submit } = useSubmit(onDone);
  return (
    <form
      onSubmit={(e) =>
        submit(e, async () => {
          const s = await api.createStore({
            storeCode: form.storeCode.trim(),
            name: form.name.trim(),
            ...addressBody(addr),
            region: form.region.trim() || undefined,
            email: form.email.trim() || null,
            phone: form.phone.trim() || null,
            clientId: form.clientId || null,
            chainId: form.chainId || null,
            partnerId: form.partnerId || null,
          });
          return { route: `/retailpower/stores/${s.id}`, message: `Store “${s.name}” added` };
        })
      }
    >
      <Field label={tr("Store name")}>
        <input required maxLength={200} value={form.name} onChange={set('name')} placeholder={tr("e.g. MediaMarkt Utrecht")} autoFocus />
      </Field>
      <Field label={tr("Store code")} hint={tr("Your own unique code for this store")}>
        <input required maxLength={50} value={form.storeCode} onChange={set('storeCode')} placeholder={tr("e.g. MM-UTR-01")} />
      </Field>
      <AddressFields value={addr} onChange={setAddr} />
      <Field label={tr("Region")} hint={tr("Used to select stores for campaign rounds")}>
        <input maxLength={100} value={form.region} onChange={set('region')} placeholder={tr("e.g. Randstad")} />
      </Field>
      <Field label={tr("Store e-mail")} hint={tr("Used for the pre-filled e-mail to the store")}>
        <input type="email" maxLength={254} value={form.email} onChange={set('email')} />
      </Field>
      <Field label={tr("Phone")}><input maxLength={40} value={form.phone} onChange={set('phone')} /></Field>
      <Field label={tr("Client")} hint={tr("Optional: the brand or client whose products this store carries")}>
        <select value={form.clientId} onChange={set('clientId')}>
          <option value="">{tr("No client")}</option>
          {storeClients.map((c) => <option key={c.clientId} value={c.clientId}>{c.name}</option>)}
        </select>
      </Field>
      <Field label={tr("Chain")} hint={tr("Optional: the retailer this store belongs to; leave empty if it is the client itself")}>
        <select value={form.chainId} onChange={(e) => { const chainId = e.target.value; const def = allRelations.find((c) => c.clientId === chainId)?.defaultPartnerId; setForm({ ...form, chainId, partnerId: form.partnerId || def || '' }); }}>
          <option value="">{tr("No chain")}</option>
          {chainRelations(allRelations).map((c) => <option key={c.clientId} value={c.clientId}>{c.name}</option>)}
        </select>
      </Field>
      <Field label={tr("Partner")} hint={tr("Optional: third party of category Partner that co-sponsors this store")}>
        <select value={form.partnerId} onChange={(e) => setForm({ ...form, partnerId: e.target.value })}>
          <option value="">{tr("No partner")}</option>
          {partnerRelations(allRelations).map((c) => <option key={c.clientId} value={c.clientId}>{c.name}</option>)}
        </select>
      </Field>
      <ErrorText error={error} />
      <FormActions busy={busy} submitLabel={tr("Add store")} onCancel={onCancel} />
    </form>
  );
}

function NoClients({ onCancel, onNewClient }: { onCancel: () => void; onNewClient: () => void }) {
  return (
    <div>
      <p>{tr("There are no clients yet. Add the client company first.")}</p>
      <div className="form-actions">
        <button className="secondary" onClick={onCancel}>{tr("Cancel")}</button>
        <button className="primary" onClick={onNewClient}>{tr("+ New client")}</button>
      </div>
    </div>
  );
}

function AgreementForm({ defaults, onDone, onCancel, onSwitch }: FormProps & { onSwitch: (kind: NewKind) => void }) {
  const clients = useClients();
  const [clientId, setClientId] = useState(defaults.clientId ?? '');
  const [title, setTitle] = useState('');
  const [documentUrl, setDocumentUrl] = useState('');
  const [runRate, setRunRate] = useState({ annualValue: '', churnRisk: '', endDate: '' });
  const { busy, error, submit } = useSubmit(onDone);
  if (activeClients(clients).length === 0) return <NoClients onCancel={onCancel} onNewClient={() => onSwitch('client')} />;
  return (
    <form
      onSubmit={(e) =>
        submit(e, async () => {
          const a = await api.createAgreement({
            clientId,
            title: title.trim(),
            documentUrl: documentUrl.trim(),
            annualValue: runRate.annualValue || '0',
            churnRisk: runRate.churnRisk || '0',
            endDate: runRate.endDate || null,
          });
          return { route: `/nexus/agreements/${a.id}`, message: `Agreement “${a.title}” created, awaiting approval` };
        })
      }
    >
      <Field label={tr("Client")}>
        <select required value={clientId} onChange={(e) => setClientId(e.target.value)} autoFocus>
          <option value="">{tr("Choose a client…")}</option>
          {activeClients(clients).map((c) => (
            <option key={c.clientId} value={c.clientId}>{c.name}</option>
          ))}
        </select>
      </Field>
      <Field label={tr("Title")}>
        <input required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={tr("e.g. Retail activation 2026")} />
      </Field>
      <Field label={tr("Document link")} hint={tr("Paste the link to the agreement, e.g. from SharePoint, OneDrive or Agera Office. “https://” is added if you leave it out.")}>
        <input required type="text" inputMode="url" maxLength={500} value={documentUrl} onChange={(e) => setDocumentUrl(e.target.value)} placeholder="https://agera.sharepoint.com/…/agreement.pdf" />
      </Field>
      <div className="field-row">
        <Field label={tr("Annual value (EUR)")}><input type="number" min={0} step="0.01" value={runRate.annualValue} onChange={(e) => setRunRate({ ...runRate, annualValue: e.target.value })} /></Field>
        <Field label={tr("Churn risk (EUR)")} hint={tr("Part that may not renew")}><input type="number" min={0} step="0.01" value={runRate.churnRisk} onChange={(e) => setRunRate({ ...runRate, churnRisk: e.target.value })} /></Field>
      </div>
      <Field label={tr("End date")}><input type="date" value={runRate.endDate} onChange={(e) => setRunRate({ ...runRate, endDate: e.target.value })} /></Field>
      <p className="muted">{tr("New agreements start as “Awaiting approval”.")}</p>
      <ErrorText error={error} />
      <FormActions busy={busy} submitLabel={tr("Create agreement")} onCancel={onCancel} />
    </form>
  );
}

function ClientRoomForm({ defaults, onDone, onCancel, onSwitch }: FormProps & { onSwitch: (kind: NewKind) => void }) {
  const clients = useClients();
  const [agreements, setAgreements] = useState<Agreement[]>([]);
  const [clientId, setClientId] = useState(defaults.clientId ?? '');
  const [roomName, setRoomName] = useState('');
  const [agreementId, setAgreementId] = useState(defaults.agreementId ?? '');
  const { busy, error, submit } = useSubmit(onDone);
  useEffect(() => {
    api.agreements().then(setAgreements, () => undefined);
  }, []);
  if (activeClients(clients).length === 0) return <NoClients onCancel={onCancel} onNewClient={() => onSwitch('client')} />;
  const forClient = agreements.filter((a) => a.clientId === clientId && a.status !== 'expired');
  return (
    <form
      onSubmit={(e) =>
        submit(e, async () => {
          const r = await api.createRoom({ clientId, roomName: roomName.trim(), agreementId: agreementId || null });
          return { route: `/nexus/client-rooms/${r.id}`, message: `Client room “${r.roomName}” opened` };
        })
      }
    >
      <Field label={tr("Client")}>
        <select required value={clientId} onChange={(e) => (setClientId(e.target.value), setAgreementId(''))} autoFocus>
          <option value="">{tr("Choose a client…")}</option>
          {activeClients(clients).map((c) => (
            <option key={c.clientId} value={c.clientId}>{c.name}</option>
          ))}
        </select>
      </Field>
      <Field label={tr("Room name")}>
        <input required maxLength={150} value={roomName} onChange={(e) => setRoomName(e.target.value)} placeholder={tr("e.g. Retail activation 2026")} />
      </Field>
      <Field label={tr("Linked agreement")} hint={clientId ? tr("Optional") : tr("Choose a client first")}>
        <select value={agreementId} onChange={(e) => setAgreementId(e.target.value)} disabled={!clientId}>
          <option value="">{tr("None")}</option>
          {forClient.map((a) => (
            <option key={a.id} value={a.id}>{a.title}</option>
          ))}
        </select>
      </Field>
      {clientId && <p className="muted">{tr("Contacts of")} {clientName(clients, clientId)}  {tr("with a client login can open this room.")}</p>}
      <ErrorText error={error} />
      <FormActions busy={busy} submitLabel={tr("Open client room")} onCancel={onCancel} />
    </form>
  );
}

function FinancialPlanForm({ defaults, onDone, onCancel }: FormProps) {
  const clients = useClients();
  const year = new Date().getFullYear();
  const [modelName, setModelName] = useState('');
  const [fiscalYear, setFiscalYear] = useState(String(year));
  const [client, setClient] = useState(defaults.clientId ?? '');
  const [newClient, setNewClient] = useState('');
  const { busy, error, submit } = useSubmit(onDone);
  return (
    <form
      onSubmit={(e) =>
        submit(e, async () => {
          let metadata: Record<string, unknown> | undefined;
          if (client === 'new') {
            const created = await api.createClient({ name: newClient.trim(), legalName: null, vatNumber: null, city: null, country: null });
            metadata = { clientId: created.id, companyName: created.name };
          } else if (client) metadata = { clientId: client, companyName: clientName(clients, client) };
          const m = await api.createModel({ modelName: modelName.trim(), fiscalYear: Number(fiscalYear), metadata });
          return { route: `${suiteBase()}/financial-plans/${m.id}`, message: `Financial plan “${m.modelName}” created as draft` };
        })
      }
    >
      <Field label={tr("Plan name")}>
        <input required maxLength={100} value={modelName} onChange={(e) => setModelName(e.target.value)} placeholder={tr("e.g. TechNova 2027 contract")} autoFocus />
      </Field>
      <Field label={tr("Fiscal year")}>
        <select value={fiscalYear} onChange={(e) => setFiscalYear(e.target.value)}>
          {[year - 1, year, year + 1, year + 2].map((y) => (
            <option key={y} value={y}>{y}</option>
          ))}
        </select>
      </Field>
      <Field label={tr("Client")}>
        <select value={client} onChange={(e) => {
          const next = e.target.value;
          const prefix = (id: string) => (id && id !== 'new' ? `${clientName(clients, id)} ` : '');
          if (!modelName.trim() || modelName.startsWith(prefix(client))) setModelName(prefix(next) + modelName.slice(prefix(client).length));
          setClient(next);
        }}>
          <option value="">{tr("No client (internal plan)")}</option>
          {contractedClients(clients).map((c) => (
            <option key={c.clientId} value={c.clientId}>{c.name}</option>
          ))}
          <option value="new">{tr("New client…")}</option>
        </select>
      </Field>
      {client === 'new' && (
        <Field label={tr("Client company name")}>
          <input required maxLength={200} value={newClient} onChange={(e) => setNewClient(e.target.value)} placeholder={tr("e.g. TechNova Electronics B.V.")} />
        </Field>
      )}
      <p className="muted">{tr("The plan starts as a draft. Add plan lines in the plan, then approve it.")}</p>
      <ErrorText error={error} />
      <FormActions busy={busy} submitLabel={tr("Create plan")} onCancel={onCancel} />
    </form>
  );
}

function ClientForm({ defaults, onDone, onCancel }: FormProps) {
  const [name, setName] = useState('');
  const thirdParty = defaults.thirdParty === '1';
  const [customCategory, setCustomCategory] = useState('');
  const [entityCategory, setEntityCategory] = useState<EntityCategory | ''>((defaults.entityCategory as EntityCategory) || (thirdParty ? '' : 'client'));
  const [organizationType, setOrganizationType] = useState<OrganizationType | ''>('');
  const [companySize, setCompanySize] = useState<CompanySize | ''>('');
  const [lifecycle, setLifecycle] = useState<ClientLifecycle>(defaults.lifecycle === 'prospect' ? 'prospect' : 'client');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [legalName, setLegalName] = useState('');
  const [vatNumber, setVatNumber] = useState('');
  const [addr, setAddr] = useState(addressValue({}, 'Netherlands'));
  const { busy, error, submit } = useSubmit(onDone);
  const opt = (v: string) => v.trim() || null;
  return (
    <form
      onSubmit={(e) =>
        submit(e, async () => {
          const c = await api.createClient({
            name: name.trim(), legalName: opt(legalName), vatNumber: opt(vatNumber), ...addressBody(addr), phone: opt(phone), email: opt(email),
            entityCategory: entityCategory || undefined, ...(isClientCategory(entityCategory as EntityCategory) ? { lifecycle } : {}), ...(entityCategory === 'custom' ? { customCategory: customCategory.trim() } : {}), organizationType: organizationType || null, companySize: organizationType === 'commercial_enterprise' ? companySize || null : null,
          });
          return { route: `/nexus/clients/${c.id}`, message: c.lifecycle === 'prospect' ? tf("Prospect “{name}” created. Add a deal to start the offer.", { name: c.name }) : tf("“{name}” created", { name: c.name }) };
        })
      }
    >
      <Field label={tr("Company name")}>
        <input required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} placeholder={tr("e.g. TechNova Electronics")} autoFocus />
      </Field>
      <Field label={tr("Category")} hint={entityCategory === 'private' ? tr("Only you can see this entry, administrators included.") : undefined}>
        <select required value={entityCategory} onChange={(e) => setEntityCategory(e.target.value as EntityCategory)}>
          {thirdParty && <option value="" disabled>{tr("Choose a category…")}</option>}
          {sortedCategories(thirdParty).map((k) => <option key={k} value={k}>{ENTITY_CATEGORY[k]}</option>)}
          {thirdParty && canAddCategory() && <option value="custom">{tr("+ Add a category…")}</option>}
        </select>
      </Field>
      {!thirdParty && isClientCategory(entityCategory as EntityCategory) && (
        <Field label={tr("Stage")} hint={lifecycle === 'prospect' ? tr("A prospect can have deals, proposals and a client room. It becomes a client when a deal is won; only clients get invoices, financial plans, stores and store visits.") : tr("Choose Client only for a signed customer you are moving into Agera.")}>
          <select value={lifecycle} onChange={(e) => setLifecycle(e.target.value as ClientLifecycle)}>
            <option value="prospect">{tr("Prospect (lead, no contract yet)")}</option>
            <option value="client">{tr("Client (contracted)")}</option>
          </select>
        </Field>
      )}
      {entityCategory === 'custom' && (
        <Field label={tr("New category name")} hint={tr("The category appears in the Third parties filter as soon as this relation is saved.")}>
          <input required maxLength={60} value={customCategory} onChange={(e) => setCustomCategory(e.target.value)} placeholder={tr("e.g. Event venue")} />
        </Field>
      )}
      <Field label={tr("Organisation type")} hint={tr("Optional")}>
        <select value={organizationType} onChange={(e) => setOrganizationType(e.target.value as OrganizationType | '')}>
          <option value="">{tr("Not specified")}</option>
          {(Object.keys(ORGANIZATION_TYPE) as OrganizationType[]).map((k) => <option key={k} value={k}>{ORGANIZATION_TYPE[k]}</option>)}
        </select>
      </Field>
      {organizationType === 'commercial_enterprise' && (
        <Field label={tr("Company size")}>
          <select value={companySize} onChange={(e) => setCompanySize(e.target.value as CompanySize | '')}>
            <option value="">{tr("Not specified")}</option>
            {COMPANY_SIZES.map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
        </Field>
      )}
      <Field label={tr("Phone")} hint={tr("Optional")}>
        <input type="tel" maxLength={50} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+31 20 123 4567" />
      </Field>
      <Field label={tr("Email")} hint={tr("Optional")}>
        <input type="email" maxLength={255} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="info@example.nl" />
      </Field>
      <Field label={tr("Legal name")} hint={tr("Optional, as registered with the Chamber of Commerce")}>
        <input maxLength={200} value={legalName} onChange={(e) => setLegalName(e.target.value)} placeholder={tr("e.g. TechNova Electronics B.V.")} />
      </Field>
      <Field label={tr("VAT number")} hint={tr("Optional")}>
        <input maxLength={50} value={vatNumber} onChange={(e) => setVatNumber(e.target.value)} placeholder={tr("e.g. NL123456789B01")} />
      </Field>
      <AddressFields value={addr} onChange={setAddr} />
      <p className="muted">{tr("After creating the client you can add contacts, agreements and client rooms from its record.")}</p>
      <ErrorText error={error} />
      <FormActions busy={busy} submitLabel={entityCategory === 'client' ? (lifecycle === 'prospect' ? tr("Create prospect") : tr("Create client")) : tr("Create")} onCancel={onCancel} />
    </form>
  );
}

function ContactForm({ defaults, onDone, onCancel, onSwitch }: FormProps & { onSwitch: (kind: NewKind) => void }) {
  const clients = useClients();
  const [clientId, setClientId] = useState(defaults.clientId ?? '');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [roleTitle, setRoleTitle] = useState('');
  const [isPrimary, setIsPrimary] = useState(false);
  const [names, setNames] = useState(contactNameForm());
  const { busy, error, submit } = useSubmit(onDone);
  if (activeClients(clients).length === 0 && !defaults.clientId) return <NoClients onCancel={onCancel} onNewClient={() => onSwitch('client')} />;
  const opt = (v: string) => v.trim() || null;
  return (
    <form
      onSubmit={(e) =>
        submit(e, async () => {
          const k = await api.addContact(clientId, {
            firstName: firstName.trim(),
            lastName: opt(lastName),
            email: opt(email),
            phone: opt(phone),
            roleTitle: opt(roleTitle),
            isPrimary,
            ...contactNameBody(names),
          });
          return { route: `/nexus/clients/${clientId}?tab=contacts`, message: `Contact “${k.firstName}${k.lastName ? ` ${k.lastName}` : ''}” added` };
        })
      }
    >
      <Field label={tr("Client")}>
        <select required value={clientId} onChange={(e) => setClientId(e.target.value)}>
          <option value="">{tr("Choose a client…")}</option>
          {activeClients(clients).map((c) => (
            <option key={c.clientId} value={c.clientId}>{c.name}</option>
          ))}
        </select>
      </Field>
      <Field label={tr("First name")}>
        <input required maxLength={100} value={firstName} onChange={(e) => setFirstName(e.target.value)} autoFocus />
      </Field>
      <Field label={tr("Last name")}>
        <input maxLength={100} value={lastName} onChange={(e) => setLastName(e.target.value)} />
      </Field>
      <ContactNameFields value={names} onChange={setNames} />
      <Field label={tr("Job title")} hint={tr("Optional, e.g. Category manager")}>
        <input maxLength={150} value={roleTitle} onChange={(e) => setRoleTitle(e.target.value)} />
      </Field>
      <Field label={tr("E-mail")}>
        <input type="email" maxLength={255} value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <Field label={tr("Phone")}>
        <input type="tel" maxLength={50} value={phone} onChange={(e) => setPhone(e.target.value)} />
      </Field>
      <label className="checkbox">
        <input type="checkbox" checked={isPrimary} onChange={(e) => setIsPrimary(e.target.checked)} />  {tr("Primary contact for this client")}</label>
      <ErrorText error={error} />
      <FormActions busy={busy} submitLabel={tr("Add contact")} onCancel={onCancel} />
    </form>
  );
}

function OrganisationForm({ onDone, onCancel }: FormProps) {
  const [name, setName] = useState('');
  const [domain, setDomain] = useState('');
  const { busy, error, submit } = useSubmit(onDone);
  return (
    <form
      onSubmit={(e) =>
        submit(e, async () => {
          const t = await api.createTenant({ name: name.trim(), domain: domain.trim().toLowerCase() });
          return { route: `/symphony/organisations?created=${encodeURIComponent(t.name)}`, message: `Organisation “${t.name}” created` };
        })
      }
    >
      <Field label={tr("Organisation name")}>
        <input required maxLength={255} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
      <Field label={tr("E-mail domain")} hint={tr("People who sign in with an address at this domain belong to this organisation, e.g. technova.nl")}>
        <input required maxLength={255} value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="example.com" />
      </Field>
      <ErrorText error={error} />
      <FormActions busy={busy} submitLabel={tr("Create organisation")} onCancel={onCancel} />
    </form>
  );
}

function IntegrationKeyForm({ onDone, onCancel }: FormProps) {
  const [name, setName] = useState('');
  const [expires, setExpires] = useState('');
  const [party, setParty] = useState('');
  const [created, setCreated] = useState<CreatedApiKey | null>(null);
  const { busy, error, run } = useAction();
  if (created) {
    return (
      <div>
        <p><strong>{tr("Copy this key now.")}</strong>  {tr("For security it is shown only once.")}</p>
        <code className="secret">{created.key}</code>
        <div className="form-actions">
          <button className="secondary" onClick={() => void navigator.clipboard?.writeText(created.key)}>{tr("Copy key")}</button>
          <button className="primary" onClick={() => onDone(`/symphony/integrations?created=${created.id}`, `Integration key “${created.name}” created`)}>{tr("Done")}</button>
        </div>
      </div>
    );
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void run(() => api.createApiKey({ name: name.trim(), partyName: party.trim() || null, expiresAt: expires ? new Date(`${expires}T23:59:59`).toISOString() : undefined })).then(
          (k) => k && setCreated(k),
        );
      }}
    >
      <Field label={tr("Key name")} hint={tr("Which portal or system uses this key")}>
        <input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} placeholder={tr("e.g. Retailer portal")} autoFocus />
      </Field>
      <Field label={tr("Integrated party")} hint={tr("The outside company or organisation that uses this key")}>
        <input maxLength={150} value={party} onChange={(e) => setParty(e.target.value)} placeholder={tr("e.g. Albert Heijn")} />
      </Field>
      <Field label={tr("Expires on")} hint={tr("Optional; leave empty for no expiry date")}>
        <input type="date" value={expires} onChange={(e) => setExpires(e.target.value)} />
      </Field>
      <p className="muted">{tr("Integration keys can only read work orders, store visits and reports of this organisation.")}</p>
      <ErrorText error={error} />
      <FormActions busy={busy} submitLabel={tr("Create key")} onCancel={onCancel} />
    </form>
  );
}

interface InvoiceItem { key: number; productId: string | null; description: string; quantity: string; unitPrice: string; vatRate: string }
const VAT_RATES = ['21', '9', '0'];
let invoiceLineKey = 0;

/** Product prices from the client's own active price lists first, then general ones. */
async function clientPrices(clientId: string): Promise<Record<string, string>> {
  try {
    const lists = (await api.priceLists(clientId))
      .filter((l) => l.active && (l.clientId === clientId || l.clientId === null))
      .sort((a, b) => Number(b.clientId === clientId) - Number(a.clientId === clientId));
    const prices: Record<string, string> = {};
    for (const l of lists) for (const item of (await api.priceList(l.id)).items ?? []) prices[item.productId] ??= item.unitPrice;
    return prices;
  } catch {
    return {};
  }
}

function InvoiceForm({ defaults, onDone, onCancel, onSwitch }: FormProps & { onSwitch: (kind: NewKind) => void }) {
  const clients = useClients();
  const today = new Date().toISOString().slice(0, 10);
  const [form, setForm] = useState({ clientId: defaults?.clientId ?? '', description: '', issueDate: today, dueDate: '', vatRate: '21', visitPrice: '' });
  const [oneOff, setOneOff] = useState(false);
  const [agreements, setAgreements] = useState<Record<string, string>>({});
  const [visits, setVisits] = useState<string[]>([]);
  const [sources, setSources] = useState<BillableSources | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [items, setItems] = useState<InvoiceItem[]>([]);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });
  const { busy, error, submit } = useSubmit(onDone);
  useEffect(() => {
    void api.products().then((list) => setProducts(list.filter((p) => p.active))).catch(() => setProducts([]));
  }, []);
  useEffect(() => {
    setSources(null);
    setAgreements({});
    setVisits([]);
    setPrices({});
    if (form.clientId) {
      void api.billable(form.clientId).then(setSources).catch(() => setSources({ agreements: [], visits: [] }));
      void clientPrices(form.clientId).then(setPrices);
    }
  }, [form.clientId]);
  if (activeClients(clients).length === 0) return <NoClients onCancel={onCancel} onNewClient={() => onSwitch('client')} />;
  const setItem = (key: number, patch: Partial<InvoiceItem>) => setItems((cur) => cur.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const describe = (key: number, text: string) => {
    const product = products.find((p) => p.name === text);
    setItem(key, product ? { description: product.name, productId: product.id, unitPrice: prices[product.id] ?? product.unitPrice } : { description: text, productId: null });
  };
  const addItem = () => setItems((cur) => [...cur, { key: ++invoiceLineKey, productId: null, description: '', quantity: '1', unitPrice: '', vatRate: form.vatRate }]);
  const lines: GenerateInvoiceInput['lines'] = [
    ...Object.entries(agreements).map(([id, price]) => ({ sourceType: 'agreement' as const, sourceId: id, unitPrice: price || '0', vatRate: form.vatRate })),
    ...visits.map((id) => ({ sourceType: 'store_visit' as const, sourceId: id, unitPrice: form.visitPrice || '0', vatRate: form.vatRate })),
    ...items.filter((l) => l.description.trim()).map((l) => ({
      sourceType: 'manual' as const, sourceId: null, description: l.description.trim(), productId: l.productId, quantity: l.quantity || '1', unitPrice: l.unitPrice || '0', vatRate: l.vatRate,
    })),
  ];
  const lineCents = (l: { quantity?: string; unitPrice: string }) => Math.round(Number(l.quantity ?? '1') * Number(l.unitPrice) * 100);
  const subtotal = lines.reduce((sum, l) => sum + lineCents(l), 0) / 100;
  const vat = lines.reduce((sum, l) => sum + Math.round((lineCents(l) * Number(l.vatRate ?? form.vatRate)) / 100), 0) / 100;
  const toggle = (id: string, price: string) => setAgreements((cur) => {
    const next = { ...cur };
    if (id in next) delete next[id];
    else next[id] = price;
    return next;
  });
  return (
    <form
      onSubmit={(e) =>
        submit(e, async () => {
          if (items.some((l) => !l.description.trim())) throw new Error(tr("Every invoice line needs a product or description"));
          if (lines.length === 0) throw new Error(tr("Choose at least one agreement or store visit, or add a line"));
          const i = await api.generateInvoice({
            clientId: form.clientId,
            thirdPartyOneOff: oneOff,
            description: form.description.trim() || (oneOff ? tr("Special one-off invoice (third party)") : null),
            issueDate: form.issueDate,
            dueDate: form.dueDate || null,
            vatRate: form.vatRate,
            lines,
          });
          if (defaults?.generate === '1') return { route: `/symphony/invoices?q=${encodeURIComponent(i.invoiceNumber)}&approve=${i.id}`, message: tf("Draft invoice {n} created. Choose the approvers to submit it.", { n: i.invoiceNumber }) };
          return { route: `/symphony/invoices?q=${encodeURIComponent(i.invoiceNumber)}`, message: tf("Draft invoice {n} created. Open it to send it for approval.", { n: i.invoiceNumber }) };
        })
      }
    >
      <p className="muted">{tr("The invoice number is assigned automatically (INV-YEAR-0001, counted per organisation). The invoice starts as a draft; send it for approval in Workflow › Approvals to issue and lock it.")}</p>
      <label className="inline-label"><input type="checkbox" checked={oneOff} onChange={(e) => { setOneOff(e.target.checked); setForm((f) => ({ ...f, clientId: '' })); }} /> {tr("Special one-off invoice to a third party")}</label>
      {oneOff && <p className="hint">{tr("Third parties are not part of normal client invoicing. This invoice is marked as a one-off and must be approved in Workflow › Approvals before it is issued.")}</p>}
      <Field label={oneOff ? tr("Third party") : tr("Client")}>
        <select required value={form.clientId} onChange={set('clientId')} autoFocus>
          <option value="">{oneOff ? tr("Choose a third party…") : tr("Choose a client…")}</option>
          {activeClients(clients).filter((c) => (oneOff ? !isClientCategory(c.entityCategory) : isClientCategory(c.entityCategory) && c.lifecycle !== 'prospect')).map((c) => <option key={c.clientId} value={c.clientId}>{c.name}</option>)}
        </select>
      </Field>
      {form.clientId && !sources && <p className="muted">{tr("Loading…")}</p>}
      {sources && (
        <>
          <Field label={tr("Approved agreements")} hint={tr("Suggested amount: one month of the annual value. You can change it.")}>
            {sources.agreements.length === 0 && <p className="muted small">{tr("This client has no approved (active) agreements.")}</p>}
            {sources.agreements.map((a) => (
              <div key={a.id} className="line-row">
                <label className="check"><input type="checkbox" checked={a.id in agreements} onChange={() => toggle(a.id, a.suggestedAmount)} /> {a.title}</label>
                {a.id in agreements && <input type="number" min={0} step="0.01" aria-label={tr("Amount excl. VAT (EUR)")} value={agreements[a.id]} onChange={(e) => setAgreements({ ...agreements, [a.id]: e.target.value })} />}
              </div>
            ))}
          </Field>
          <Field label={tr("Completed store visits not invoiced yet")}>
            {sources.visits.length === 0 && <p className="muted small">{tr("No completed store visits to invoice for this client.")}</p>}
            {sources.visits.length > 0 && (
              <>
                <label className="check"><input type="checkbox" checked={visits.length === sources.visits.length} onChange={(e) => setVisits(e.target.checked ? sources.visits.map((v) => v.id) : [])} /> {tr("Select all")}</label>
                <div className="scroll-list">
                  {sources.visits.map((v) => (
                    <label key={v.id} className="check"><input type="checkbox" checked={visits.includes(v.id)} onChange={(e) => setVisits(e.target.checked ? [...visits, v.id] : visits.filter((x) => x !== v.id))} /> {v.storeName} · {formatDate(v.visitDate)}</label>
                  ))}
                </div>
              </>
            )}
          </Field>
          {visits.length > 0 && <Field label={tr("Price per store visit (EUR)")}><input required type="number" min={0} step="0.01" value={form.visitPrice} onChange={set('visitPrice')} /></Field>}
          <Field label={tr("Invoice lines")} hint={tr("Pick a product from the catalogue or type your own description. Prices come from the client's price list when it has one.")}>
            {items.map((l, index) => (
              <div key={l.key} className="invoice-line" role="group" aria-label={tf("Line {n}", { n: index + 1 })}>
                <input className="invoice-line-desc" list="invoice-products" maxLength={255} value={l.description} onChange={(e) => describe(l.key, e.target.value)} aria-label={tr("Description")} placeholder={tr("Product or description")} />
                <label>{tr("Qty")}<input required type="number" min="0.01" step="0.01" value={l.quantity} onChange={(e) => setItem(l.key, { quantity: e.target.value })} /></label>
                <label>{tr("Unit price (EUR)")}<input required type="number" min={0} step="0.01" value={l.unitPrice} onChange={(e) => setItem(l.key, { unitPrice: e.target.value })} /></label>
                <label>{tr("VAT %")}
                  <select value={l.vatRate} onChange={(e) => setItem(l.key, { vatRate: e.target.value })}>
                    {VAT_RATES.map((r) => <option key={r} value={r}>{r}%</option>)}
                  </select>
                </label>
                <span className="invoice-line-total">€ {formatNumber(lineCents({ quantity: l.quantity || '0', unitPrice: l.unitPrice || '0' }) / 100)}</span>
                <button type="button" className="client-chip-remove" onClick={() => setItems((cur) => cur.filter((x) => x.key !== l.key))} aria-label={tr("Remove line")} title={tr("Remove line")}>×</button>
              </div>
            ))}
            <datalist id="invoice-products">{products.map((p) => <option key={p.id} value={p.name}>{p.sku}</option>)}</datalist>
            <button type="button" className="secondary" onClick={addItem}>{tr("+ Add line")}</button>
          </Field>
        </>
      )}
      <Field label={tr("Invoice description")} hint={tr("Optional, shown above the lines")}><input maxLength={255} value={form.description} onChange={set('description')} /></Field>
      <div className="field-row">
        <Field label={tr("Invoice date")}><input required type="date" value={form.issueDate} onChange={set('issueDate')} /></Field>
        <Field label={tr("Due date")}><input type="date" min={form.issueDate} value={form.dueDate} onChange={set('dueDate')} /></Field>
      </div>
      <Field label={tr("Default VAT rate")} hint={tr("Used for agreement and store visit lines and for new lines")}>
        <select value={form.vatRate} onChange={set('vatRate')}>
          <option value="21">21%</option>
          <option value="9">9%</option>
          <option value="0">{tr("0% / reverse charge")}</option>
        </select>
      </Field>
      <TableWrap><table className="grid totals">
        <tbody>
          <tr><td>{tr("Subtotal")}</td><td className="num">€ {formatNumber(subtotal)}</td></tr>
          <tr><td>{tr("VAT")}</td><td className="num">€ {formatNumber(vat)}</td></tr>
          <tr><th>{tr("Total")}</th><th className="num">€ {formatNumber(subtotal + vat)}</th></tr>
        </tbody>
      </table></TableWrap>
      <ErrorText error={error} />
      <FormActions busy={busy} submitLabel={tr("Create draft invoice")} onCancel={onCancel} />
    </form>
  );
}

function DealForm({ defaults, onDone, onCancel, onSwitch }: FormProps & { onSwitch: (kind: NewKind) => void }) {
  const clients = useClients();
  const users = useUsers();
  const [form, setForm] = useState({ clientId: defaults?.clientId ?? '', title: '', value: '', priority: 'medium', ownerId: '', dueDate: '', nextFollowUp: workingDaysFromToday(3), notes: '' });
  useEffect(() => { void api.me().then((m) => setForm((f) => (f.ownerId ? f : { ...f, ownerId: m.id }))).catch(() => undefined); }, []);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });
  const { busy, error, submit } = useSubmit(onDone);
  const chosen = clients.find((c) => c.clientId === form.clientId);
  if (activeClients(clients).length === 0) return <NoClients onCancel={onCancel} onNewClient={() => onSwitch('client')} />;
  return (
    <form
      onSubmit={(e) =>
        submit(e, async () => {
          const d = await api.createDeal({
            clientId: form.clientId,
            title: form.title.trim(),
            value: form.value || '0',
            priority: form.priority as 'low' | 'medium' | 'high',
            ownerId: form.ownerId || null,
            dueDate: form.dueDate || null,
            nextFollowUp: form.nextFollowUp || null,
            notes: form.notes.trim() || null,
          });
          return { route: `/nexus/deals/${d.id}`, message: tf("Deal “{title}” added to the pipeline. Next: Create proposal.", { title: d.title }) };
        })
      }
    >
      <Field label={tr("Prospect or client")} hint={chosen?.lifecycle === 'prospect' ? tr("A prospect: the deal stays in the weighted pipeline until it is won. Winning it makes this organisation a client.") : tr("New lead? Create it first with + New › Prospect.")}>
        <select required value={form.clientId} onChange={set('clientId')} autoFocus>
          <option value="">{tr("Choose a prospect or client…")}</option>
          {activeClients(clients).filter((c) => isClientCategory(c.entityCategory)).map((c) => <option key={c.clientId} value={c.clientId}>{c.name}{c.lifecycle === 'prospect' ? ` (${tr("prospect")})` : ''}</option>)}
        </select>
      </Field>
      <Field label={tr("Deal name")}><input required maxLength={200} value={form.title} onChange={set('title')} placeholder={tr("e.g. Shelf replenishment Q3")} /></Field>
      <div className="field-row">
        <Field label={tr("Value (EUR)")}><input type="number" min={0} step="0.01" value={form.value} onChange={set('value')} /></Field>
        <Field label={tr("Priority")}>
          <select value={form.priority} onChange={set('priority')}>
            <option value="low">{tr("Low")}</option>
            <option value="medium">{tr("Medium")}</option>
            <option value="high">{tr("High")}</option>
          </select>
        </Field>
      </div>
      <Field label={tr("Deal owner")}>
        <select required value={form.ownerId} onChange={set('ownerId')}>
          <option value="">{tr("Choose the owner…")}</option>
          {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
      </Field>
      <div className="field-row">
        <Field label={tr("Next follow-up")} hint={tr("Also shown on the pipeline card")}><input required type="date" value={form.nextFollowUp} onChange={set('nextFollowUp')} /></Field>
        <Field label={tr("Expected close date")}><input type="date" value={form.dueDate} onChange={set('dueDate')} /></Field>
      </div>
      <Field label={tr("Notes")}><textarea rows={3} value={form.notes} onChange={set('notes')} /></Field>
      <ErrorText error={error} />
      <FormActions busy={busy} submitLabel={tr("Add deal")} onCancel={onCancel} />
    </form>
  );
}

const TITLES: Record<NewKind, string> = {
  price_list: 'New price list',
  document_template: 'New document template',
  exception: 'New exception',
  product: 'New product',
  planogram: 'New planogram',
  field_order: 'New field order',
  audit_round: 'New audit round',
  campaign_round: 'New campaign round',
  work_order: 'New work order',
  deal: 'New deal',
  invoice: 'New invoice',
  store_visit: 'New store visit',
  store: 'New store',
  agreement: 'New agreement',
  client_room: 'New client room',
  prospect: 'New prospect',
  client: 'New client',
  contact: 'New contact',
  financial_plan: 'New financial plan',
  survey: 'New survey',
  doc_text: 'New Agera.text document',
  doc_sheet: 'New Agera.calc document',
  doc_slides: 'New Agera.slides document',
  doc_mail: 'New Agera.email',
  memo: 'Agera Memo',
  automation: 'New automation',
  user_invite: 'Invite a person',
  organisation: 'New organisation',
  integration_key: 'New integration key',
};

export function NewDrawer({
  kind,
  defaults,
  onClose,
  onSwitch,
  notify,
}: {
  kind: NewKind;
  defaults: NewDefaults;
  onClose: () => void;
  onSwitch: (kind: NewKind) => void;
  notify: (message: string) => void;
}) {
  const onDone = (route?: string, message?: string) => {
    onClose();
    if (message) notify(message);
    if (route) navigate(route);
  };
  const props = { defaults, onDone, onCancel: onClose };
  return (
    <Drawer title={kind === 'client' && defaults.thirdParty === '1' ? tr("New third party") : kind === 'invoice' && defaults.generate === '1' ? tr("Generate invoice from agreement / visit") : TITLES[kind]} onClose={onClose}>
      {kind === 'prospect' && <ClientForm {...props} defaults={{ ...defaults, lifecycle: 'prospect' }} />}
      {kind === 'deal' && <DealForm {...props} onSwitch={onSwitch} />}
      {kind === 'invoice' && <InvoiceForm {...props} onSwitch={onSwitch} />}
      {kind === 'work_order' && <WorkOrderForm {...props} />}
      {kind === 'store_visit' && <StoreVisitForm {...props} />}
      {kind === 'store' && <StoreForm {...props} />}
      {kind === 'agreement' && <AgreementForm {...props} onSwitch={onSwitch} />}
      {kind === 'client_room' && <ClientRoomForm {...props} onSwitch={onSwitch} />}
      {kind === 'client' && <ClientForm {...props} />}
      {kind === 'contact' && <ContactForm {...props} onSwitch={onSwitch} />}
      {kind === 'financial_plan' && <FinancialPlanForm {...props} />}
      {kind === 'survey' && <NewSurveyForm {...props} />}
      {kind === 'doc_text' && <OfficeOrSimple format="docx" {...props} simple={<NewTextDocumentForm {...props} />} />}
      {kind === 'doc_sheet' && <OfficeOrSimple format="xlsx" {...props} simple={<NewSpreadsheetForm {...props} />} />}
      {kind === 'doc_slides' && <OfficeOrSimple format="pptx" {...props} simple={null} />}
      {kind === 'doc_mail' && <NewMailForm {...props} />}
      {kind === 'memo' && <NewMemoForm {...props} />}
      {kind === 'organisation' && <OrganisationForm {...props} />}
      {kind === 'integration_key' && <IntegrationKeyForm {...props} />}
      {kind === 'product' && <NewProductForm {...props} />}
      {kind === 'exception' && <NewExceptionForm {...props} />}
      {kind === 'price_list' && <NewPriceListForm {...props} />}
      {kind === 'document_template' && <NewTemplateForm {...props} />}
      {kind === 'planogram' && <NewPlanogramForm {...props} />}
      {kind === 'field_order' && <NewFieldOrderForm {...props} />}
      {kind === 'audit_round' && <NewAuditRoundForm {...props} />}
      {kind === 'campaign_round' && <NewCampaignRoundForm {...props} />}
    </Drawer>
  );
}
