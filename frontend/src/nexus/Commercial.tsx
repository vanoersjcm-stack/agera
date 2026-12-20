import { isClientCategory } from './ThirdParties';
import { type FormEvent, useRef, useState } from 'react';
import { api, type BillingFrequency, type CommercialModel, type DocumentTemplate, type PriceLineExtra, type PriceList, type PriceListItem, type Product, type TemplateKind } from '../api';
import { downloadXlsx } from '../xlsx';
import { DataGrid, type GridColumn } from '../DataGrid';
import { matchesClient, useClientFilter } from '../clientFilter';
import { formatDate } from '../labels';
import { formatNumber } from '../format';
import { EmptyState, ViewFrame } from '../Layout';
import { navigate, type Route, suiteBase, withParams } from '../router';
import { type NewDefaults, useShell } from '../shell';
import { Drawer, ErrorText, Field, FilterChips, FormActions, Loading, StatusBadge, useAction, useLoad, TableWrap } from '../ui';
import { money } from './Clients';
import { userContext } from '../context';
import { canEditFinancePlans, suiteCrumb } from '../suites';
import { ProductName } from '../ProductInfo';
import { t as tr, tf, live } from '../i18n';

const SUITE = live(() => ({ label: tr("Nexus"), href: '#/nexus' }));
export const TEMPLATE_KIND: Record<TemplateKind, string> = { proposal: 'Proposal', agreement: 'Agreement', letter: 'Letter', mail: 'E-mail text' };

interface FormProps { defaults: NewDefaults; onDone: (route?: string, message?: string) => void; onCancel: () => void }
interface Line extends PriceLineExtra { productId: string; minQuantity: number; unitPrice: string }

export const COMMERCIAL_MODEL: Record<CommercialModel, string> = live(() => ({
  saas_subscription: tr("SaaS Subscription"), on_premise_perpetual: tr("On-Premise Perpetual"), sla_maintenance: tr("SLA & Maintenance"),
  pre_install_setup: tr("Pre-Install & Setup"), consultancy_field: tr("Consultancy & Field"),
}));
export const BILLING_FREQUENCY: Record<BillingFrequency, string> = live(() => ({ one_off: tr("One-off"), monthly: tr("Monthly"), quarterly: tr("Quarterly"), yearly: tr("Yearly") }));
const TARGET_SUITES = ['Symphony', 'Nexus', 'RetailPower', 'Vanguard edition', 'All suites'];
const extraOf = (i: PriceLineExtra): PriceLineExtra => ({ commercialModel: i.commercialModel ?? null, targetSuite: i.targetSuite ?? null, unit: i.unit ?? null, billingFrequency: i.billingFrequency ?? null, vatRate: i.vatRate ?? null, validFrom: i.validFrom ?? null, description: i.description ?? null });

/* ---------- Price lists ---------- */

function PriceListEditor({ list, clientId, onDone, onCancel }: { list?: PriceList; clientId?: string; onDone: (p: PriceList) => void; onCancel: () => void }) {
  const products = useLoad(() => api.products(), []);
  const clients = useLoad(() => api.clients(), []);
  const [name, setName] = useState(list?.name ?? '');
  const [client, setClient] = useState(list?.clientId ?? clientId ?? '');
  const [validFrom, setValidFrom] = useState(list?.validFrom ?? '');
  const [validTo, setValidTo] = useState(list?.validTo ?? '');
  const [lines, setLines] = useState<Line[]>(list?.items?.map((i) => ({ productId: i.productId, minQuantity: i.minQuantity, unitPrice: i.unitPrice, ...extraOf(i) })) ?? []);
  const [adding, setAdding] = useState('');
  const { busy, error, run } = useAction();
  const product = (id: string) => products.data?.find((p) => p.id === id);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body = { name: name.trim(), clientId: client || null, validFrom: validFrom || null, validTo: validTo || null, items: lines.map((l) => ({ ...l, unitPrice: l.unitPrice || '0' })) };
    void run(() => (list ? api.updatePriceList(list.id, body) : api.createPriceList(body))).then((r) => r && onDone(r));
  };
  const set = (idx: number, patch: Partial<Line>) => setLines(lines.map((l, i) => (i === idx ? { ...l, ...patch } : l)));
  return (
    <form onSubmit={submit}>
      <Field label={tr("Name")}><input required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} placeholder={tr("e.g. TechNova contract prices 2027")} autoFocus /></Field>
      <Field label={tr("Client")} hint={tr("A client price list replaces catalogue prices on that client's field orders")}>
        <select value={client} onChange={(e) => setClient(e.target.value)}>
          <option value="">{tr("General (no client)")}</option>
          {clients.data?.filter((c) => c.status === 'active' && isClientCategory(c.entityCategory)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </Field>
      <div className="form-grid two">
        <Field label={tr("Valid from")}><input type="date" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} /></Field>
        <Field label={tr("Valid until")}><input type="date" value={validTo} onChange={(e) => setValidTo(e.target.value)} /></Field>
      </div>
      <Field label={tr("Prices")} hint={tr("Add the same product again with a higher minimum quantity for a volume price")}>
        {lines.length === 0 && <p className="muted">{tr("No prices yet.")}</p>}
        {lines.map((l, idx) => (
          <div key={idx} className="line-row">
            <span className="line-name">{product(l.productId)?.name ?? '…'} <small className="muted">{tr("catalogue")} {money(product(l.productId)?.unitPrice ?? '0')}</small></span>
            <label className="inline-label">{tr("from")} <input type="number" min={1} aria-label={tr("Minimum quantity")} value={l.minQuantity} onChange={(e) => set(idx, { minQuantity: Math.max(1, Number(e.target.value) || 1) })} /></label>
            <label className="inline-label">€ <input type="number" min={0} step="0.01" aria-label={tr("Price")} value={l.unitPrice} onChange={(e) => set(idx, { unitPrice: e.target.value })} /></label>
            <button type="button" className="link-button danger" onClick={() => setLines(lines.filter((_, i) => i !== idx))}>{tr("Remove")}</button>
            <div className="line-extra">
              <select aria-label={tr("Commercial model")} value={l.commercialModel ?? ''} onChange={(e) => set(idx, { commercialModel: (e.target.value || null) as CommercialModel | null })}>
                <option value="">{tr("Commercial model…")}</option>
                {(Object.keys(COMMERCIAL_MODEL) as CommercialModel[]).map((k) => <option key={k} value={k}>{COMMERCIAL_MODEL[k]}</option>)}
              </select>
              <select aria-label={tr("Target suite")} value={l.targetSuite ?? ''} onChange={(e) => set(idx, { targetSuite: e.target.value || null })}>
                <option value="">{tr("Target suite…")}</option>
                {TARGET_SUITES.map((s) => <option key={s} value={s}>{tr(s)}</option>)}
                {l.targetSuite && !TARGET_SUITES.includes(l.targetSuite) && <option value={l.targetSuite}>{l.targetSuite}</option>}
              </select>
              <input aria-label={tr("Unit")} placeholder={tr("Unit (e.g. user, hour, licence)")} maxLength={40} value={l.unit ?? ''} onChange={(e) => set(idx, { unit: e.target.value || null })} />
              <select aria-label={tr("Billing frequency")} value={l.billingFrequency ?? ''} onChange={(e) => set(idx, { billingFrequency: (e.target.value || null) as BillingFrequency | null })}>
                <option value="">{tr("Billing frequency…")}</option>
                {(Object.keys(BILLING_FREQUENCY) as BillingFrequency[]).map((k) => <option key={k} value={k}>{BILLING_FREQUENCY[k]}</option>)}
              </select>
              <label className="inline-label">{tr("VAT %")} <input type="number" min={0} max={100} step="0.01" value={l.vatRate ?? ''} onChange={(e) => set(idx, { vatRate: e.target.value || null })} /></label>
              <label className="inline-label">{tr("Valid from")} <input type="date" value={l.validFrom ?? ''} onChange={(e) => set(idx, { validFrom: e.target.value || null })} /></label>
              <input aria-label={tr("Description")} placeholder={tr("Description")} maxLength={1000} value={l.description ?? ''} onChange={(e) => set(idx, { description: e.target.value || null })} />
            </div>
          </div>
        ))}
        <div className="line-row">
          <select value={adding} onChange={(e) => setAdding(e.target.value)} aria-label={tr("Add product")}>
            <option value="">{tr("+ Add a product")}</option>
            {products.data?.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.sku})</option>)}
          </select>
          <button type="button" className="secondary small" disabled={!adding}
            onClick={() => (setLines([...lines, { productId: adding, minQuantity: lines.some((l) => l.productId === adding) ? 10 : 1, unitPrice: product(adding)?.unitPrice ?? '0', vatRate: '21' }]), setAdding(''))}>{tr("+ Add a product")}</button>
        </div>
        {products.data?.length === 0 && <p className="field-hint">{tr("The catalogue is empty: add products under RetailPower › Products first.")}</p>}
      </Field>
      <ErrorText error={error} />
      <FormActions busy={busy} submitLabel={list ? tr("Save price list") : tr("Create price list")} onCancel={onCancel} />
    </form>
  );
}

export function NewPriceListForm({ defaults, onDone, onCancel }: FormProps) {
  return <PriceListEditor clientId={defaults.clientId} onCancel={onCancel} onDone={(p) => onDone(`${suiteBase()}/price-lists/${p.id}`, 'Price list created')} />;
}

export function PriceListsView({ route }: { route: Route }) {
  const { openNew } = useShell();
  const filter = useClientFilter();
  const show = route.params.get('show') ?? 'active';
  const lists = useLoad(() => api.priceLists(), []);
  const items = (lists.data ?? []).filter((l) => (show === 'all' || l.active === (show === 'active')) && (!filter || l.clientId === filter.id || l.clientId === null));
  return (
    <ViewFrame title={tr("Price lists")} subtitle={tr("Client-specific and volume prices on top of the product catalogue")} crumbs={[suiteCrumb(), { label: tr("Price lists") }]} actions={canEditFinancePlans(userContext()) && <button className="primary" onClick={() => openNew('price_list')}>{tr("+ New price list")}</button>}>
      <div className="list-toolbar">
        <FilterChips value={show} onChange={(v) => navigate(withParams(route, { show: v === 'active' ? null : v }))} chips={[{ value: 'active', label: tr("Active") }, { value: 'inactive', label: tr("Inactive") }, { value: 'all', label: tr("All") }]} />
      </div>
      {!lists.data && <Loading error={lists.error} />}
      {lists.data && items.length === 0 && <EmptyState title={tr("No price lists")}>{tr("Create one with “+ New price list”. Without a price list, field orders use catalogue prices.")}</EmptyState>}
      {items.length > 0 && (
        <TableWrap><table className="grid clickable">
          <thead><tr><th>{tr("Price list")}</th><th>{tr("Client")}</th><th>{tr("Valid")}</th><th className="num">{tr("Prices")}</th><th>{tr("Status")}</th></tr></thead>
          <tbody>
            {items.map((l) => (
              <tr key={l.id} onClick={() => navigate(`${suiteBase()}/price-lists/${l.id}`)}>
                <td><a href={`#${suiteBase()}/price-lists/${l.id}`}>{l.name}</a></td>
                <td>{l.clientName ?? tr("General")}</td>
                <td>{l.validFrom ? formatDate(l.validFrom) : tr("always")} – {l.validTo ? formatDate(l.validTo) : 'open'}</td>
                <td className="num">{l.itemCount}</td>
                <td>{l.active ? <StatusBadge status="active" label={tr("Active")} /> : <StatusBadge status="archived" label={tr("Inactive")} />}</td>
              </tr>
            ))}
          </tbody>
        </table></TableWrap>
      )}
    </ViewFrame>
  );
}

const priceDiff = (i: PriceListItem): number | null => (Number(i.catalogPrice) ? Math.round((Number(i.unitPrice) / Number(i.catalogPrice) - 1) * 1000) / 10 : null);
const priceColumns = (): GridColumn<PriceListItem>[] => [
  { key: 'sku', label: tr("SKU"), value: (i) => i.sku, mono: true },
  { key: 'product', label: tr("Product"), value: (i) => i.productName, render: (i) => <ProductName product={{ ...i, name: i.productName }} /> },
  { key: 'brand', label: tr("Brand"), value: (i) => i.brand ?? '', filter: 'select', hidden: true },
  { key: 'category', label: tr("Category"), value: (i) => i.category ?? '', filter: 'select', hidden: true },
  { key: 'model', label: tr("Commercial model"), value: (i) => (i.commercialModel ? COMMERCIAL_MODEL[i.commercialModel] : ''), filter: 'select' },
  { key: 'suite', label: tr("Target suite"), value: (i) => (i.targetSuite ? tr(i.targetSuite) : ''), filter: 'select' },
  { key: 'unit', label: tr("Unit"), value: (i) => i.unit ?? '', filter: 'select' },
  { key: 'billing', label: tr("Billing frequency"), value: (i) => (i.billingFrequency ? BILLING_FREQUENCY[i.billingFrequency] : ''), filter: 'select' },
  { key: 'tier', label: tr("From quantity"), value: (i) => i.minQuantity, num: true },
  { key: 'catalogue', label: tr("Catalogue"), value: (i) => Number(i.catalogPrice), render: (i) => money(i.catalogPrice), num: true },
  { key: 'price', label: tr("Price"), value: (i) => Number(i.unitPrice), render: (i) => <strong>{money(i.unitPrice)}</strong>, num: true },
  { key: 'vat', label: tr("VAT %"), value: (i) => (i.vatRate ? Number(i.vatRate) : null), num: true, hidden: true },
  { key: 'diff', label: tr("Difference"), value: priceDiff, render: (i) => { const d = priceDiff(i); return !d ? '—' : `${d > 0 ? '+' : ''}${formatNumber(d, 1)}%`; }, num: true },
  { key: 'validFrom', label: tr("Valid from"), value: (i) => i.validFrom ?? '', render: (i) => (i.validFrom ? formatDate(i.validFrom) : '—'), hidden: true },
  { key: 'description', label: tr("Description"), value: (i) => i.description ?? '', hidden: true },
];

export function PriceListDossier({ id }: { id: string }) {
  const { notify } = useShell();
  const list = useLoad(() => api.priceList(id), [id]);
  const [editing, setEditing] = useState(false);
  const [importing, setImporting] = useState(false);
  const action = useAction();
  const crumbs = [suiteCrumb(), { label: tr("Price lists"), href: `#${suiteBase()}/price-lists` }];
  if (!list.data) return <ViewFrame title={tr("Price list")} crumbs={[...crumbs, { label: tr("Loading…") }]}><Loading error={list.error} /></ViewFrame>;
  const l = list.data;
  const canEdit = canEditFinancePlans(userContext());
  return (
    <ViewFrame title={l.name} subtitle={l.clientName ? tf("Prices for {client}", { client: l.clientName }) : tr("General price list")} crumbs={[...crumbs, { label: l.name }]}
      actions={<>
        <button className="secondary" onClick={() => downloadPriceTemplate(l)}>{tr("Export (.xlsx)")}</button>
        {canEdit && <>
        <button className="primary" onClick={() => setImporting(true)}>{tr("Import prices")}</button>
        <button className="secondary" onClick={() => setEditing(true)}>{tr("Edit")}</button>
        <button className="secondary" disabled={action.busy} onClick={() => void action.run(() => api.updatePriceList(id, { active: !l.active })).then((r) => r && (notify(r.active ? tr("Price list activated") : tr("Price list deactivated")), list.reload()))}>{l.active ? tr("Deactivate") : tr("Activate")}</button>
        </>}
      </>}>
      <ErrorText error={action.error} />
      <p className="muted">{l.active ? tr("Active") : tr("Inactive")}  {tr("· valid")} {l.validFrom ? formatDate(l.validFrom) : 'always'} – {l.validTo ? formatDate(l.validTo) : 'open'}{l.clientId && <> · <a href={`#/nexus/clients/${l.clientId}`}>{tr("open client")}</a></>}</p>
      {l.items?.length === 0 ? <EmptyState title={tr("No prices")}>{tr("Use Edit to add products.")}</EmptyState> : (
        <DataGrid id="price-list-items" rows={l.items ?? []} rowKey={(i) => i.id} columns={priceColumns()} exportName={l.name} />
      )}
      {importing && <PriceImport list={l} onClose={() => setImporting(false)} onDone={(n) => (setImporting(false), notify(tf("{count} prices imported", { count: n })), list.reload())} />}
      {editing && (
        <Drawer title={tr("Edit price list")} onClose={() => setEditing(false)}>
          <PriceListEditor list={l} onCancel={() => setEditing(false)} onDone={() => (setEditing(false), notify(tr("Price list saved")), list.reload())} />
        </Drawer>
      )}
    </ViewFrame>
  );
}

/* ---------- Document templates ---------- */

const STARTER = 'Dear {{contact.name}},\n\nThank you for your time. As discussed, this proposal for {{client.name}} ...\n\n{{priceList}}\n\nKind regards,\n{{user.name}}\n{{today}}';

function TemplateEditor({ template, placeholders, onDone, onCancel }: { template?: DocumentTemplate; placeholders: string[]; onDone: (t: DocumentTemplate) => void; onCancel: () => void }) {
  const [name, setName] = useState(template?.name ?? '');
  const [kind, setKind] = useState<TemplateKind>(template?.kind ?? 'proposal');
  const [body, setBody] = useState(template?.body ?? STARTER);
  const area = useRef<HTMLTextAreaElement>(null);
  const { busy, error, run } = useAction();
  const insert = (p: string) => {
    const el = area.current;
    const at = el?.selectionStart ?? body.length;
    const token = `{{${p}}}`;
    const end = el?.selectionEnd ?? at;
    const before = body.slice(0, at);
    const pad = before && !/\s$/.test(before) ? ' ' : '';
    setBody(before + pad + token + body.slice(end));
    const caret = at + pad.length + token.length;
    setTimeout(() => { el?.focus(); el?.setSelectionRange(caret, caret); }, 0);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const b = { name: name.trim(), kind, body };
    void run(() => (template ? api.updateDocumentTemplate(template.id, b) : api.createDocumentTemplate(b))).then((r) => r && onDone(r));
  };
  return (
    <form onSubmit={submit}>
      <Field label={tr("Name")}><input required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} autoFocus /></Field>
      <Field label={tr("Type")}><select value={kind} onChange={(e) => setKind(e.target.value as TemplateKind)}>{Object.entries(TEMPLATE_KIND).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
      <Field label={tr("Text")} hint={tr("Click a field to insert it at the cursor. Fields are filled from the client room when you generate a document.")}>
        <div className="placeholder-chips">{placeholders.map((p) => <button key={p} type="button" className="chip" onClick={() => insert(p)}>{p}</button>)}</div>
        <textarea ref={area} required rows={14} maxLength={50000} value={body} onChange={(e) => setBody(e.target.value)} className="mono" />
      </Field>
      <ErrorText error={error} />
      <FormActions busy={busy} submitLabel={template ? tr("Save template") : tr("Create template")} onCancel={onCancel} />
    </form>
  );
}

export function NewTemplateForm({ onDone, onCancel }: FormProps) {
  const data = useLoad(() => api.documentTemplates(), []);
  if (!data.data) return <Loading error={data.error} />;
  return <TemplateEditor placeholders={data.data.placeholders} onCancel={onCancel} onDone={() => onDone('/nexus/templates', 'Template created')} />;
}

/** HUR-14.1: editable standard letters; {{contact.salutation}} gives the formal salutation in the contact's letter language. */
const STANDARD_LETTERS: { name: string; body: string }[] = [
  { name: 'Brief (NL)', body: '{{client.name}}\nT.a.v. {{contact.name}}\n{{client.address}}\n{{client.city}}\n\n{{today}}\n\nBetreft: \n\n{{contact.salutation}}\n\n\n\nMet vriendelijke groet,\n\n{{user.name}}' },
  { name: 'Letter (EN)', body: '{{client.name}}\nAttn. {{contact.name}}\n{{client.address}}\n{{client.city}}\n\n{{today}}\n\nSubject: \n\n{{contact.salutation}}\n\n\n\nYours sincerely,\n\n{{user.name}}' },
  { name: 'Brief (DE)', body: '{{client.name}}\nz. Hd. {{contact.name}}\n{{client.address}}\n{{client.city}}\n\n{{today}}\n\nBetreff: \n\n{{contact.salutation}}\n\n\n\nMit freundlichen Grüßen\n\n{{user.name}}' },
  { name: 'Lettre (FR)', body: '{{client.name}}\nÀ l’attention de {{contact.name}}\n{{client.address}}\n{{client.city}}\n\n{{today}}\n\nObjet : \n\n{{contact.salutation}}\n\n\n\nVeuillez agréer l’expression de nos salutations distinguées.\n\n{{user.name}}' },
];

export function TemplatesView() {
  const { openNew, notify } = useShell();
  const data = useLoad(() => api.documentTemplates(true), []);
  const [editing, setEditing] = useState<DocumentTemplate | null>(null);
  const action = useAction();
  return (
    <ViewFrame title={tr("Document templates")} subtitle={tr("Proposals, agreements and letters filled with client data, generated into a client room")} crumbs={[SUITE, { label: tr("Document templates") }]} actions={<>
      {data.data && STANDARD_LETTERS.some((l) => !data.data!.items.some((t) => t.name === l.name)) && (
        <button className="secondary" disabled={action.busy} onClick={() => void action.run(async () => {
          for (const l of STANDARD_LETTERS.filter((x) => !data.data!.items.some((t) => t.name === x.name))) await api.createDocumentTemplate({ name: l.name, kind: 'letter', body: l.body });
          return true;
        }).then((r) => r && (notify(tr("Standard letters added: NL, EN, DE and FR. Edit them like any template.")), data.reload()))}>{tr("+ Standard letters (NL/EN/DE/FR)")}</button>
      )}
      <button className="primary" onClick={() => openNew('document_template')}>{tr("+ New template")}</button>
    </>}>
      <ErrorText error={action.error} />
      {!data.data && <Loading error={data.error} />}
      {data.data?.items.length === 0 && <EmptyState title={tr("No templates")}>{tr("Create one with “+ New template”, then use “Generate from template” in a client room's Documents tab.")}</EmptyState>}
      {data.data && data.data.items.length > 0 && (
        <TableWrap><table className="grid">
          <thead><tr><th>{tr("Template")}</th><th>{tr("Type")}</th><th>{tr("Updated")}</th><th>{tr("Status")}</th><th className="col-action">{tr("Edit")}</th><th className="col-action">{tr("Active")}</th></tr></thead>
          <tbody>
            {data.data.items.map((t) => (
              <tr key={t.id}>
                <td>{t.name}<div className="muted small">{t.body.slice(0, 90)}{t.body.length > 90 ? '…' : ''}</div></td>
                <td>{TEMPLATE_KIND[t.kind]}</td>
                <td>{formatDate(t.updatedAt)}</td>
                <td>{t.active ? <StatusBadge status="active" label={tr("Active")} /> : <StatusBadge status="archived" label={tr("Inactive")} />}</td>
                <td className="col-action"><button className="secondary" onClick={() => setEditing(t)}>{tr("Edit")}</button></td>
                <td className="col-action">
                  <button className={t.active ? 'secondary danger' : 'primary'} disabled={action.busy} onClick={() => void action.run(() => api.updateDocumentTemplate(t.id, { active: !t.active })).then((r) => r && (notify(r.active ? tr("Template activated") : tr("Template deactivated")), data.reload()))}>{t.active ? tr("Deactivate") : tr("Activate")}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table></TableWrap>
      )}
      {editing && data.data && (
        <Drawer title={tr("Edit template")} onClose={() => setEditing(null)}>
          <TemplateEditor template={editing} placeholders={data.data.placeholders} onCancel={() => setEditing(null)} onDone={() => (setEditing(null), notify(tr("Template saved")), data.reload())} />
        </Drawer>
      )}
    </ViewFrame>
  );
}

/** Drawer in a room's Documents tab: pick a template, preview it with the room's data, and store it as a document. */
export function GenerateDocumentDrawer({ roomId, onClose, onDone }: { roomId: string; onClose: () => void; onDone: () => void }) {
  const data = useLoad(() => api.documentTemplates(), []);
  const [templateId, setTemplateId] = useState('');
  const [title, setTitle] = useState('');
  const [preview, setPreview] = useState<{ text: string; missing: string[] } | null>(null);
  const { busy, error, run } = useAction();
  const choose = (id: string) => {
    setTemplateId(id);
    setPreview(null);
    setTitle(data.data?.items.find((t) => t.id === id)?.name ?? '');
    if (id) void run(() => api.renderTemplate(id, { roomId })).then((r) => r && setPreview(r));
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.generateRoomDocument(roomId, templateId, title.trim())).then((r) => r && onDone());
  };
  return (
    <Drawer title={tr("Generate from template")} onClose={onClose}>
      <form onSubmit={submit}>
        {!data.data && <Loading error={data.error} />}
        {data.data?.items.length === 0 && <p className="muted">{tr("No templates yet. Create one under")} <a href="#/nexus/templates">{tr("Nexus › Document templates")}</a>.</p>}
        {data.data && data.data.items.length > 0 && (
          <>
            <Field label={tr("Template")}><select required value={templateId} onChange={(e) => choose(e.target.value)}><option value="">{tr("Choose…")}</option>{data.data.items.map((t) => <option key={t.id} value={t.id}>{t.name} ({TEMPLATE_KIND[t.kind]})</option>)}</select></Field>
            <Field label={tr("Document title")}><input required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
            {preview && (
              <>
                {preview.missing.length > 0 && <p className="field-hint">{tr("Not filled (no data in this room or client):")} {preview.missing.join(', ')}</p>}
                <pre className="template-preview">{preview.text}</pre>
              </>
            )}
          </>
        )}
        <ErrorText error={error} />
        <FormActions busy={busy || !templateId} submitLabel={tr("Generate document")} onCancel={onClose} />
      </form>
    </Drawer>
  );
}

export { matchesClient };

type PriceField = 'sku' | 'name' | 'model' | 'suite' | 'unit' | 'billing' | 'price' | 'vat' | 'tier' | 'validFrom' | 'description';
const PRICE_FIELDS: Record<PriceField, string> = live(() => ({
  sku: tr("SKU"), name: tr("Product / Service Name"), model: tr("Commercial Model"), suite: tr("Target Suite"), unit: tr("Unit"), billing: tr("Billing Frequency"),
  price: tr("Unit Price Excl. VAT"), vat: tr("VAT %"), tier: tr("Min Qty"), validFrom: tr("Valid From"), description: tr("Description"),
}));
/** Template headers, in order; also the exact names the auto-mapper looks for first. */
const TEMPLATE_HEADERS: Record<PriceField, string> = {
  sku: 'SKU', name: 'Product / Service Name', model: 'Commercial Model', suite: 'Target Suite', unit: 'Unit', billing: 'Billing Frequency',
  price: 'Unit Price Excl. VAT', vat: 'VAT %', tier: 'Min Qty', validFrom: 'Valid From', description: 'Description',
};
/** Fuzzy fallbacks. Order matters: price before VAT (“Unit Price Excl. VAT” is the price), both before Unit, and Unit only takes a column without “price”/“prijs”. */
const GUESS: [PriceField, RegExp, RegExp?][] = [
  ['sku', /\b(sku|art(ikel)?(nr|nummer)?|ean|code)\b/i],
  ['price', /price|prijs|tarief|amount|bedrag/i, /^\W*(vat|btw|tax)\b|\b(vat|btw|tax)\s*(%|rate|amount|bedrag|tarief|percentage)/i],
  ['vat', /\b(vat|btw|tax)\b/i],
  ['tier', /\b(min\.?\s*qty|tier|staffel|volume|qty|aantal|vanaf)\b/i],
  ['model', /model|licen[cs]e type/i],
  ['suite', /suite/i],
  ['billing', /billing|frequen|factuur|interval/i],
  ['validFrom', /valid|geldig|from date|ingang/i],
  ['unit', /^(unit|eenheid|uom|per)\b/i, /price|prijs/i],
  ['description', /descr|omschr|toelichting/i],
  ['name', /name|naam|product|service|dienst/i],
];
const normal = (h: string) => h.trim().toLowerCase().replace(/\s+/g, ' ');
function guessColumns(headers: string[]): Record<PriceField, number> {
  const map = Object.fromEntries((Object.keys(TEMPLATE_HEADERS) as PriceField[]).map((f) => [f, -1])) as Record<PriceField, number>;
  const used = new Set<number>();
  for (const f of Object.keys(TEMPLATE_HEADERS) as PriceField[]) {
    const i = headers.findIndex((h, k) => !used.has(k) && [normal(TEMPLATE_HEADERS[f]), normal(PRICE_FIELDS[f])].includes(normal(h)));
    if (i >= 0) { map[f] = i; used.add(i); }
  }
  for (const [f, yes, no] of GUESS) {
    if (map[f] >= 0) continue;
    const i = headers.findIndex((h, k) => !used.has(k) && yes.test(h) && !(no && no.test(h)));
    if (i >= 0) { map[f] = i; used.add(i); }
  }
  return map;
}
const pickKey = <K extends string>(labels: Record<K, string>, raw: string): K | null => {
  const v = normal(raw);
  return (Object.keys(labels) as K[]).find((k) => k === v.replace(/[^a-z]+/g, '_') || normal(labels[k]) === v) ?? null;
};
/** Billing labels as price lists write them (“Monthly (Billed Annually)”, “One-Off Buyout”, “Annual Upfront”). */
const billingOf = (raw: string): BillingFrequency | null => {
  const exact = pickKey(TEMPLATE_HEADERS_BILLING, raw) ?? pickKey(BILLING_FREQUENCY, raw);
  if (exact) return exact;
  const v = raw.toLowerCase();
  if (/month|maand/.test(v)) return 'monthly';
  if (/quarter|kwartaal/.test(v)) return 'quarterly';
  if (/annual|year|jaar/.test(v)) return 'yearly';
  if (/one[\s-]?off|once|eenmalig|buyout|milestone|per (execution|visit|agreed)|ad[\s-]?hoc/.test(v)) return 'one_off';
  return null;
};
/** Suite names as price lists write them (“Agera Nexus”, “Cross-Suite”); other text is kept as is. */
const suiteOf = (raw: string): string => {
  const v = raw.toLowerCase().replace(/^agera\s+/, '').trim();
  if (/^(cross[\s-]?suite|all( suites)?)$/.test(v)) return 'All suites';
  if (v === 'vanguard') return 'Vanguard edition';
  return TARGET_SUITES.find((s) => s.toLowerCase() === v) ?? raw;
};
const isoDate = (v: string): string | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v) ?? /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(v);
  if (!m) return /^\d{5}$/.test(v) ? new Date(Date.UTC(1899, 11, 30) + Number(v) * 86400000).toISOString().slice(0, 10) : null;
  return m[1].length === 4 ? `${m[1]}-${m[2]}-${m[3]}` : `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
};
/** The example row uses a catalogue product when there is one, so the untouched template imports as is. */
export function downloadPriceTemplate(list?: PriceList, sample?: Product): void {
  const order = Object.keys(TEMPLATE_HEADERS) as PriceField[];
  const rows: (string | number)[][] = [order.map((f) => TEMPLATE_HEADERS[f])];
  for (const i of list?.items ?? []) {
    rows.push([i.sku, i.productName, i.commercialModel ? TEMPLATE_HEADERS_MODEL[i.commercialModel] : '', i.targetSuite ?? '', i.unit ?? '', i.billingFrequency ? TEMPLATE_HEADERS_BILLING[i.billingFrequency] : '',
      Number(i.unitPrice), i.vatRate ? Number(i.vatRate) : '', i.minQuantity, i.validFrom ?? '', i.description ?? '']);
  }
  if (rows.length === 1 && sample) rows.push([sample.sku, sample.name, '', '', '', '', Number(sample.unitPrice), 21, 1, new Date().toISOString().slice(0, 10), 'Example row: replace or delete']);
  if (rows.length === 1) rows.push(['SKU-001', 'Agera Symphony seat', 'SaaS Subscription', 'Symphony', 'user', 'Monthly', 49.5, 21, 1, new Date().toISOString().slice(0, 10), 'Example row: replace or delete']);
  downloadXlsx(`${(list?.name ?? 'price-list-template').replace(/[^\w.-]+/g, '-')}.xlsx`, 'Prices', rows);
}
const TEMPLATE_HEADERS_MODEL: Record<CommercialModel, string> = { saas_subscription: 'SaaS Subscription', on_premise_perpetual: 'On-Premise Perpetual', sla_maintenance: 'SLA & Maintenance', pre_install_setup: 'Pre-Install & Setup', consultancy_field: 'Consultancy & Field' };
const TEMPLATE_HEADERS_BILLING: Record<BillingFrequency, string> = { one_off: 'One-off', monthly: 'Monthly', quarterly: 'Quarterly', yearly: 'Yearly' };
const num = (v: string) => Number(v.replace(/[€\s]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));

/** Price import: CSV, Excel (.xlsx) or an Agera.calc JSON export → map columns → preview → add to this price list. */
function PriceImport({ list, onClose, onDone }: { list: PriceList; onClose: () => void; onDone: (count: number) => void }) {
  const action = useAction();
  const products = useLoad(() => api.products(true), []);
  const [table, setTable] = useState<{ headers: string[]; rows: string[][] } | null>(null);
  const [map, setMap] = useState<Record<PriceField, number>>(() => guessColumns([]));
  const pick = (file: File | undefined) => {
    if (!file) return;
    void action.run(() => api.parsePriceFile(file)).then((r) => {
      if (!r) return;
      setTable(r);
      setMap(guessColumns(r.headers));
    });
  };
  const bySku = new Map((products.data ?? []).map((p: Product) => [p.sku.toLowerCase(), p]));
  const lines = (table?.rows ?? []).map((r) => {
    const cell = (f: PriceField) => (map[f] >= 0 ? (r[map[f]] ?? '').trim() : '');
    const product = bySku.get(cell('sku').toLowerCase());
    const price = num(cell('price'));
    const tier = cell('tier') ? num(cell('tier')) : 1;
    const problem = !cell('sku') ? tr("No SKU") : !product && !cell('name') ? tr("SKU not in the catalogue and no product name") : !(price >= 0) || cell('price') === '' ? tr("Price is not a number") : !Number.isInteger(tier) || tier < 1 ? tr("Tier must be a whole number of at least 1") : null;
    const vatNum = cell('vat') ? num(cell('vat').replace('%', '')) : null;
    const model = cell('model') ? pickKey(TEMPLATE_HEADERS_MODEL, cell('model')) ?? pickKey(COMMERCIAL_MODEL, cell('model')) : null;
    const billing = cell('billing') ? billingOf(cell('billing')) : null;
    const validFrom = cell('validFrom') ? isoDate(cell('validFrom')) : null;
    const extraProblem = vatNum !== null && !(vatNum >= 0 && vatNum <= 100) ? tr("VAT % must be between 0 and 100")
      : cell('model') && !model ? tr("Unknown commercial model") : cell('billing') && !billing ? tr("Unknown billing frequency")
      : cell('validFrom') && !validFrom ? tr("Valid from is not a date") : null;
    const extra: PriceLineExtra = { commercialModel: model, targetSuite: cell('suite') ? suiteOf(cell('suite')) : null, unit: cell('unit') || null, billingFrequency: billing, vatRate: vatNum === null ? null : String(vatNum), validFrom, description: cell('description') || null };
    return { sku: cell('sku'), name: product?.name ?? cell('name'), price, tier, vat: cell('vat'), unit: cell('unit'), product, extra, problem: problem ?? extraProblem };
  });
  const ok = lines.filter((x) => !x.problem);
  const newSkus = new Set(ok.filter((x) => !x.product).map((x) => x.sku.toLowerCase()));
  const save = () => {
    const key = (p: string, q: number) => `${p}:${q}`;
    const incoming = new Map(ok.map((x) => [key(x.product?.id ?? `sku:${x.sku.toLowerCase()}`, x.tier), { ...(x.product ? { productId: x.product.id } : { sku: x.sku, productName: x.name }), unitPrice: x.price.toFixed(2), minQuantity: x.tier, ...x.extra }]));
    const kept = (list.items ?? []).filter((i) => !incoming.has(key(i.productId, i.minQuantity))).map((i) => ({ productId: i.productId, unitPrice: i.unitPrice, minQuantity: i.minQuantity, ...extraOf(i) }));
    void action.run(() => api.updatePriceList(list.id, { items: [...kept, ...incoming.values()] })).then((r) => r && onDone(incoming.size));
  };
  return (
    <Drawer title={tr("Import prices")} onClose={onClose}>
      <p className="muted">{tr("Upload a CSV, an Excel file (.xlsx) or an Agera.calc export (.json). Old .xls files: save them as .xlsx first. Imported prices are added; a price for the same product and tier is replaced.")}</p>
      <p><button type="button" className="secondary small" onClick={() => downloadPriceTemplate(undefined, products.data?.find((p) => p.active))}>{tr("Download template (.xlsx)")}</button></p>
      <Field label={tr("File")}><input type="file" accept=".csv,.xlsx,.xls,.json,text/csv,application/json" onChange={(e) => pick(e.target.files?.[0])} /></Field>
      <ErrorText error={action.error ?? products.error} />
      {table && (
        <>
          <h3>{tr("Match the columns")}</h3>
          <div className="mapping-grid">
            {(Object.keys(PRICE_FIELDS) as PriceField[]).map((f) => (
              <Field key={f} label={PRICE_FIELDS[f]}>
                <select value={map[f]} onChange={(e) => setMap((m) => ({ ...m, [f]: Number(e.target.value) }))}>
                  <option value={-1}>{f === 'sku' || f === 'price' ? tr("Choose a column…") : tr("Not in the file")}</option>
                  {table.headers.map((h, i) => <option key={i} value={i}>{h || tf("Column {n}", { n: i + 1 })}</option>)}
                </select>
              </Field>
            ))}
          </div>
          <h3>{tf("Preview: {ok} of {total} rows can be imported", { ok: ok.length, total: lines.length })}</h3>
          {newSkus.size > 0 && <p className="muted">{tf("{count} new products will be added to the catalogue with the imported price.", { count: newSkus.size })}</p>}
          <TableWrap>
          <table className="grid">
            <thead><tr><th>{tr("SKU")}</th><th>{tr("Product")}</th><th className="num">{tr("From quantity")}</th><th>{tr("Unit")}</th><th className="num">{tr("Price")}</th><th className="num">{tr("VAT %")}</th><th>{tr("Check")}</th></tr></thead>
            <tbody>
              {lines.slice(0, 50).map((x, i) => (
                <tr key={i} className={x.problem ? 'row-error' : undefined}>
                  <td className="mono">{x.sku}</td><td>{x.name}</td><td className="num">{x.tier}</td><td>{x.unit || '—'}</td><td className="num">{Number.isFinite(x.price) ? money(x.price.toFixed(2)) : '—'}</td><td className="num">{x.vat || '—'}</td>
                  <td>{x.problem ?? (x.product ? tr("OK") : tr("New product: added to the catalogue"))}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </TableWrap>
          {lines.length > 50 && <p className="muted">{tf("And {count} more rows", { count: lines.length - 50 })}</p>}
          <div className="form-actions">
            <button type="button" className="primary" disabled={action.busy || ok.length === 0} onClick={save}>{tf("Import {count} prices", { count: ok.length })}</button>
            <button type="button" className="secondary" onClick={onClose}>{tr("Cancel")}</button>
          </div>
        </>
      )}
    </Drawer>
  );
}
