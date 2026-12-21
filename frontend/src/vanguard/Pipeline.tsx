import { matchesClient, useClientFilter } from '../clientFilter';
import { EmailHistory, OutboxBadge, useMyMailbox } from '../mail/Mail';
import { type DragEvent, type FormEvent, useState } from 'react';
import { api, type Deal, type DealPriority, type DealProposal, type DealRecord, type DealStage, type OutboxStatus } from '../api';
import { userContext } from '../context';
import { readOnlySuite, suiteCrumb } from '../suites';
import { WorkflowStepper } from '../WorkflowStepper';
import { useUsers } from '../directory';
import { CLIENT_LIFECYCLE, formatDate, formatDateTime, workingDaysFromToday } from '../labels';
import { EmptyState, ViewFrame } from '../Layout';
import { money } from '../nexus/Clients';
import { navigate, type Route, withParams } from '../router';
import { useShell } from '../shell';
import { DetailList, Drawer, ErrorText, Field, FilterChips, FormActions, includesText, Loading, SearchInput, useAction, useLoad, TableWrap } from '../ui';
import { t, tf, live } from '../i18n';

/** Board order: the five-step offer flow, handover, and Lost at the end. */
export const STAGES: DealStage[] = ['lead_ingest', 'proposal', 'proposal_sent', 'contract_negotiation', 'won', 'ops_handoff', 'lost'];
const FLOW: DealStage[] = ['lead_ingest', 'proposal', 'proposal_sent', 'contract_negotiation', 'won', 'ops_handoff'];
export const OPEN_STAGES: DealStage[] = ['lead_ingest', 'proposal', 'proposal_sent', 'contract_negotiation'];
export const DEAL_STAGE: Record<DealStage, string> = live(() => ({
  lead_ingest: t("Lead"),
  proposal: t("Proposal"),
  proposal_sent: t("Sent & follow-up"),
  contract_negotiation: t("Negotiation"),
  won: t("Won"),
  lost: t("Lost"),
  ops_handoff: t("Handed to operations"),
}));
const today = () => new Date().toISOString().slice(0, 10);

/** Won and Lost ask for confirmation (Won makes the prospect a client and drafts the agreement). */
function changeStage(deal: Pick<Deal, 'id' | 'title' | 'clientName' | 'clientLifecycle'>, stage: DealStage): Promise<DealRecord> | null {
  if (stage === 'won') {
    const msg = deal.clientLifecycle === 'prospect'
      ? tf("Mark “{title}” as won & signed? {client} becomes a client and an agreement is drafted for approval.", { title: deal.title, client: deal.clientName })
      : tf("Mark “{title}” as won & signed? An agreement is drafted for approval.", { title: deal.title });
    return window.confirm(msg) ? api.dealWon(deal.id) : null;
  }
  if (stage === 'lost') {
    const reason = window.prompt(tf("Why was “{title}” lost? (optional)", { title: deal.title }), '');
    return reason === null ? null : api.dealLost(deal.id, reason.trim() || null);
  }
  return api.setDealStage(deal.id, stage);
}

function FollowUp({ date }: { date: string | null }) {
  if (!date) return null;
  const late = date < today();
  return <span className={late ? 'danger-text' : undefined}>{late ? tf("follow-up overdue since {date}", { date: formatDate(date) }) : tf("follow up {date}", { date: formatDate(date) })}</span>;
}
const PRIORITY: Record<DealPriority, string> = { low: 'Low', medium: 'Medium', high: 'High' };
const SUITE = live(() => ({ label: t("Nexus"), href: '#/nexus' }));

function Priority({ value }: { value: DealPriority }) {
  return <span className={`prio prio-${value}`}>{PRIORITY[value]}</span>;
}

export function PipelineBoard() {
  const { openNew, notify } = useShell();
  const { data, error, reload } = useLoad(() => api.deals());
  const [over, setOver] = useState<DealStage | null>(null);
  const action = useAction();
  const move = (deal: Deal, stage: DealStage) => {
    if (deal.stage === stage) return;
    const call = changeStage(deal, stage);
    if (!call) return;
    void action.run(() => call).then((r) => r && (notify(tf("“{title}” moved to {stage}", { title: deal.title, stage: DEAL_STAGE[stage] })), reload()));
  };
  const onDrop = (stage: DealStage) => (e: DragEvent) => {
    e.preventDefault();
    setOver(null);
    const deal = data?.find((d) => d.id === e.dataTransfer.getData('text/deal'));
    if (deal) move(deal, stage);
  };
  const deals = data ?? [];
  const total = deals.filter((d) => OPEN_STAGES.includes(d.stage)).reduce((sum, d) => sum + Number(d.value), 0);
  return (
    <ViewFrame
      title={t("Deal pipeline")}
      subtitle={data ? tf("{n} deals · {value} open pipeline value", { n: deals.length, value: money(total) }) : undefined}
      crumbs={[suiteCrumb(), { label: t("Deal pipeline") }]}
      actions={<button className="primary" onClick={() => openNew('deal')}>{t("+ New deal")}</button>}
    >
      <ErrorText error={action.error} />
      {!data && <Loading error={error} />}
      {data && deals.length === 0 && (
        <EmptyState title={t("No deals yet")} action={<button className="primary" onClick={() => openNew('deal')}>{t("+ New deal")}</button>}>
          {t("Add a deal for a prospect or client, then drag it (or use the arrows) through the stages.")}</EmptyState>
      )}
      {deals.length > 0 && (
        <div className="board">
          {STAGES.map((stage) => {
            const i = FLOW.indexOf(stage);
            const column = deals.filter((d) => d.stage === stage);
            return (
              <section
                key={stage}
                className={`board-column${over === stage ? ' drop' : ''}`}
                aria-label={DEAL_STAGE[stage]}
                onDragOver={(e) => (e.preventDefault(), setOver(stage))}
                onDragLeave={() => setOver((s) => (s === stage ? null : s))}
                onDrop={onDrop(stage)}
              >
                <div className="board-head">
                  {DEAL_STAGE[stage]} <span>{column.length} · {money(column.reduce((s, d) => s + Number(d.value), 0))}</span>
                </div>
                <div className="board-cards">
                {column.map((d) => (
                  <article key={d.id} className="deal-card" draggable onDragStart={(e) => e.dataTransfer.setData('text/deal', d.id)}>
                    <a href={`#/nexus/deals/${d.id}`}>{d.title}</a>
                    <span className="deal-meta">{d.clientName}{d.clientLifecycle === 'prospect' ? ` (${t("prospect")})` : ''}{d.ownerName ? ` · ${d.ownerName}` : ''}{d.dueDate ? ` · ${tf("close {date}", { date: formatDate(d.dueDate) })}` : ''}</span>
                    {OPEN_STAGES.includes(d.stage) && <span className="deal-meta"><FollowUp date={d.nextFollowUp} /></span>}
                    <div className="deal-foot">
                      <span className="deal-value">{money(d.value)}</span>
                      <Priority value={d.priority} />
                      <span className="deal-moves">
                        <button aria-label={tf("Move {title} back", { title: d.title })} disabled={i <= 0 || action.busy} onClick={() => move(d, FLOW[i - 1])}>←</button>
                        <button aria-label={tf("Move {title} forward", { title: d.title })} disabled={i < 0 || i === FLOW.length - 1 || action.busy} onClick={() => move(d, FLOW[i + 1])}>→</button>
                      </span>
                    </div>
                  </article>
                ))}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </ViewFrame>
  );
}

export function DealsView({ route }: { route: Route }) {
  const { openNew } = useShell();
  const stage = route.params.get('stage') ?? 'all';
  const q = route.params.get('q') ?? '';
  const { data, error } = useLoad(() => api.deals());
  const items = data ?? [];
  const clientFilter = useClientFilter();
  const filtered = items.filter((x) => matchesClient(clientFilter, x.clientId)).filter((d) => (stage === 'all' || d.stage === stage) && includesText([d.title, d.clientName, d.ownerName], q));
  return (
    <ViewFrame title={t("All deals")} crumbs={[SUITE, { label: t("All deals") }]} actions={<button className="primary" onClick={() => openNew('deal')}>{t("+ New deal")}</button>}>
      <div className="list-toolbar">
        <FilterChips
          value={stage}
          onChange={(v) => navigate(withParams(route, { stage: v === 'all' ? null : v }))}
          chips={[{ value: 'all', label: t("All"), count: items.filter((d) => matchesClient(clientFilter, d.clientId)).length }, ...STAGES.map((s) => ({ value: s, label: DEAL_STAGE[s], count: items.filter((d) => matchesClient(clientFilter, d.clientId) && d.stage === s).length }))]}
        />
        <SearchInput value={q} onChange={(v) => navigate(withParams(route, { q: v }))} placeholder={t("Filter by deal, client or owner")} />
      </div>
      {!data && <Loading error={error} />}
      {data && filtered.length === 0 && <EmptyState title={items.length === 0 ? t("No deals yet") : t("No deals match this filter")} />}
      {filtered.length > 0 && (
        <TableWrap><table className="grid clickable">
          <thead><tr><th>{t("Deal")}</th><th>{t("Client")}</th><th>{t("Stage")}</th><th>{t("Owner")}</th><th>{t("Next follow-up")}</th><th>{t("Priority")}</th><th>{t("Expected close")}</th><th className="num">{t("Value")}</th></tr></thead>
          <tbody>
            {filtered.map((d) => (
              <tr key={d.id} onClick={() => navigate(`/nexus/deals/${d.id}`)}>
                <td><a href={`#/nexus/deals/${d.id}`}>{d.title}</a></td>
                <td>{d.clientName}{d.clientLifecycle === 'prospect' && <span className="muted small"> · {t("prospect")}</span>}</td>
                <td>{DEAL_STAGE[d.stage]}</td>
                <td>{d.ownerName ?? <span className="muted">{t("Not assigned")}</span>}</td>
                <td>{OPEN_STAGES.includes(d.stage) ? <FollowUp date={d.nextFollowUp} /> : '—'}</td>
                <td><Priority value={d.priority} /></td>
                <td>{d.dueDate ? formatDate(d.dueDate) : '—'}</td>
                <td className="num">{money(d.value)}</td>
              </tr>
            ))}
          </tbody>
        </table></TableWrap>
      )}
    </ViewFrame>
  );
}

function EditDealDrawer({ deal, onClose, onSaved }: { deal: DealRecord; onClose: () => void; onSaved: () => void }) {
  const users = useUsers();
  const rooms = useLoad(() => api.rooms());
  const [form, setForm] = useState({
    title: deal.title,
    value: deal.value,
    priority: deal.priority,
    ownerId: deal.ownerId ?? '',
    dueDate: deal.dueDate ?? '',
    nextFollowUp: deal.nextFollowUp ?? '',
    clientRoomId: deal.clientRoomId ?? '',
    notes: deal.notes ?? '',
  });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() =>
      api.updateDeal(deal.id, {
        title: form.title.trim(),
        value: form.value || '0',
        priority: form.priority,
        ownerId: form.ownerId || null,
        dueDate: form.dueDate || null,
        nextFollowUp: form.nextFollowUp || null,
        clientRoomId: form.clientRoomId || null,
        notes: form.notes.trim() || null,
      }),
    ).then((r) => r && onSaved());
  };
  return (
    <Drawer title={t("Edit deal")} onClose={onClose}>
      <form onSubmit={submit}>
        <Field label={t("Deal name")}><input required maxLength={200} value={form.title} onChange={set('title')} autoFocus /></Field>
        <div className="field-row">
          <Field label={t("Value (EUR)")}><input type="number" min={0} step="0.01" value={form.value} onChange={set('value')} /></Field>
          <Field label={t("Priority")}>
            <select value={form.priority} onChange={set('priority')}>
              {(Object.keys(PRIORITY) as DealPriority[]).map((p) => <option key={p} value={p}>{PRIORITY[p]}</option>)}
            </select>
          </Field>
        </div>
        <Field label={t("Deal owner")}>
          <select required value={form.ownerId} onChange={set('ownerId')}>
            <option value="">{t("Choose the owner…")}</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </Field>
        <div className="field-row">
          <Field label={t("Next follow-up")}><input type="date" required={OPEN_STAGES.includes(deal.stage)} value={form.nextFollowUp} onChange={set('nextFollowUp')} /></Field>
          <Field label={t("Expected close date")}><input type="date" value={form.dueDate} onChange={set('dueDate')} /></Field>
        </div>
        <Field label={t("Client room")} hint={t("Link the room where the client follows this deal")}>
          <select value={form.clientRoomId} onChange={set('clientRoomId')}>
            <option value="">{t("None")}</option>
            {(rooms.data ?? []).filter((r) => r.clientId === deal.clientId).map((r) => <option key={r.id} value={r.id}>{r.roomName}</option>)}
          </select>
        </Field>
        <Field label={t("Notes")}><textarea rows={4} value={form.notes} onChange={set('notes')} /></Field>
        <ErrorText error={error} />
        <FormActions busy={busy} submitLabel={t("Save changes")} onCancel={onClose} />
      </form>
    </Drawer>
  );
}

export function DealDossier({ id }: { id: string }) {
  const { notify } = useShell();
  const { data, error, reload } = useLoad(() => api.deal(id), [id]);
  const [editing, setEditing] = useState(false);
  const action = useAction();
  if (!data) {
    return (
      <ViewFrame title={t("Deal")} crumbs={[SUITE, { label: t("All deals"), href: '#/nexus/deals' }, { label: t("Loading…") }]}>
        <Loading error={error} />
      </ViewFrame>
    );
  }
  const d = data;
  const canEditDeal = !readOnlySuite('nexus', userContext());
  const remove = () => {
    if (!window.confirm(tf("Delete the deal “{title}”? This cannot be undone.", { title: d.title }))) return;
    void action.run(() => api.deleteDeal(id)).then((r) => r !== undefined && (notify(t("Deal deleted")), navigate('/nexus/pipeline')));
  };
  return (
    <ViewFrame
      title={d.title}
      subtitle={`${d.clientName} · ${DEAL_STAGE[d.stage]}`}
      crumbs={[SUITE, { label: t("All deals"), href: '#/nexus/deals' }, { label: d.title }]}
      actions={
        <>
          <label className="inline-select">
            {t("Stage")}{' '}
            <select aria-label={t("Stage")} value={d.stage} disabled={action.busy || !canEditDeal} onChange={(e) => { const call = changeStage(d, e.target.value as DealStage); if (call) void action.run(() => call).then((r) => r && (notify(t("Stage updated")), reload())); }}>
              {STAGES.map((s) => <option key={s} value={s}>{DEAL_STAGE[s]}</option>)}
            </select>
          </label>
          {canEditDeal && OPEN_STAGES.includes(d.stage) && <button className="primary" disabled={action.busy} onClick={() => { const call = changeStage(d, 'won'); if (call) void action.run(() => call).then((r) => r && (notify(t("Deal won")), reload())); }}>{t("Won & signed")}</button>}
          {canEditDeal && d.stage !== 'lost' && d.stage !== 'ops_handoff' && <button className="secondary" disabled={action.busy} onClick={() => { const call = changeStage(d, 'lost'); if (call) void action.run(() => call).then((r) => r && (notify(t("Deal marked as lost")), reload())); }}>{t("Lost")}</button>}
          <button className="secondary" onClick={() => setEditing(true)}>{t("Edit")}</button>
          <button className="secondary danger" disabled={action.busy} onClick={remove}>{t("Delete")}</button>
        </>
      }
    >
      <ErrorText error={action.error} />
      {OPEN_STAGES.includes(d.stage) && (!d.nextFollowUp || d.nextFollowUp < today()) && (
        <p className="callout warn">{d.nextFollowUp ? tf("The follow-up of {date} is overdue.", { date: formatDate(d.nextFollowUp) }) : t("This deal has no next follow-up.")} <button className="link" onClick={() => setEditing(true)}>{t("Set the next follow-up")}</button></p>
      )}
      {(d.stage === 'won' || d.stage === 'ops_handoff') && d.wonAt && (
        <p className="callout good">
          {tf("Won on {date}. {client} is a client.", { date: formatDate(d.wonAt), client: d.clientName })}{' '}
          {d.agreementId && <>{t("Agreement")}: <a href={`#/nexus/agreements/${d.agreementId}`}>{d.agreementTitle}</a> ({d.agreementStatus === 'pending_approval' ? t("waits for approval") : d.agreementStatus}). </>}
          {d.stage === 'won' && t("Next: hand the deal over to operations below.")}
        </p>
      )}
      {d.stage === 'lost' && <p className="callout">{tf("Lost on {date}.", { date: d.lostAt ? formatDate(d.lostAt) : '—' })}{d.lostReason ? ` ${d.lostReason}` : ''}</p>}
      <WorkflowStepper
        current={d.stage}
        record={d.title}
        link={`/nexus/deals/${id}`}
        onChanged={reload}
        steps={FLOW.map((s, i) => {
          const h = d.history.find((x) => x.toStage === s);
          return {
            key: s,
            label: DEAL_STAGE[s],
            owner: d.ownerName ?? t("the deal owner"),
            nudgeUserId: d.ownerId,
            nudgeRole: 'ACCOUNT_MANAGER',
            advance: canEditDeal && FLOW.indexOf(d.stage) === i - 1 && s !== 'won' ? () => api.setDealStage(id, s) : undefined,
            done: h ? { by: h.changedByName, at: h.changedAt } : undefined,
          };
        })}
      />
      <DetailList
        items={[
          ['Client', <span key="c"><a href={`#/nexus/clients/${d.clientId}`}>{d.clientName}</a> <span className="muted">· {CLIENT_LIFECYCLE[d.clientLifecycle]}</span></span>],
          ['Value', money(d.value)],
          ['Priority', <Priority key="p" value={d.priority} />],
          ['Owner', d.ownerName ?? 'Not assigned'],
          ['Next follow-up', d.nextFollowUp ? formatDate(d.nextFollowUp) : '—'],
          ['Expected close', d.dueDate ? formatDate(d.dueDate) : '—'],
          ['Client room', d.clientRoomId ? <a key="r" href={`#/nexus/client-rooms/${d.clientRoomId}`}>{d.clientRoomName}</a> : 'None linked'],
          ['Notes', d.notes ?? '—'],
          ['Created', formatDate(d.createdAt)],
        ]}
      />
      <DealProposalPanel deal={d} onSaved={reload} />
      <DealNegotiation deal={d} onSaved={reload} />
      <DealHandover deal={d} onSaved={reload} />
      <div className="card-panel">
        <h2>{t("E-mail")}</h2>
        <EmailHistory clientId={d.clientId} dealId={d.id} />
      </div>
      <div className="card-panel">
        <h2>{t("Stage history")}</h2>
        <ul className="timeline">
          {d.history.map((h) => (
            <li key={h.id}>
              <strong>{h.fromStage ? `${DEAL_STAGE[h.fromStage]} → ${DEAL_STAGE[h.toStage]}` : tf("Created in {stage}", { stage: DEAL_STAGE[h.toStage] })}</strong>
              <span className="muted"> · {h.changedByName ?? t("Unknown")} · {formatDateTime(h.changedAt)}</span>
            </li>
          ))}
        </ul>
      </div>
      {editing && <EditDealDrawer deal={d} onClose={() => setEditing(false)} onSaved={() => (setEditing(false), notify(t("Deal updated")), reload())} />}
    </ViewFrame>
  );
}

const PROPOSAL_STATUS: Record<DealProposal['status'], string> = live(() => ({ draft: t("Draft"), sent: t("Sent"), superseded: t("Replaced by a newer version"), accepted: t("Accepted"), declined: t("Declined") }));

function DealProposalPanel({ deal, onSaved }: { deal: DealRecord; onSaved: () => void }) {
  const { notify } = useShell();
  const action = useAction();
  const canEdit = !readOnlySuite('nexus', userContext());
  const open = OPEN_STAGES.includes(deal.stage);
  const [creating, setCreating] = useState(false);
  const [sendResult, setSendResult] = useState<{ followUpDate: string; emailedTo: string | null; emailError: string | null; outboxId: string | null; outboxStatus: OutboxStatus | null } | null>(null);
  const mail = useLoad(() => api.mailStatus().catch(() => null), []);
  const mailbox = useMyMailbox();
  const canEmail = mailbox.connected || !!mail.data?.configured;
  const [email, setEmail] = useState(true);
  const send = (p: DealProposal) => void action.run(() => api.sendProposal(deal.id, p.id, email && canEmail)).then((r) => {
    if (!r) return;
    setSendResult(r.sendResult);
    notify(tf("Proposal v{n} sent. Follow-up planned on {date}.", { n: p.version, date: formatDate(r.sendResult.followUpDate) }));
    onSaved();
  });
  return (
    <div className="card-panel">
      <h2>{t("Proposal")}</h2>
      <p className="muted">{t("1. Create proposal: choose a price list and an offer template; the products with their explanation go into a fixed document in the client room. 2. Send proposal: the version is shared, the deal moves to Sent & follow-up and a follow-up is planned 3 working days later. A new version keeps the earlier ones in the history.")}</p>
      {canEdit && open && <button type="button" className="primary" onClick={() => setCreating(true)}>{deal.proposals.length ? tf("Create proposal v{n}", { n: deal.proposals[0].version + 1 }) : t("Create proposal")}</button>}
      {mailbox.connected && <p className="muted small">{tf("Send proposal e-mails the client from your mailbox {address}; the client's reply moves the deal to Negotiation.", { address: mailbox.address ?? '' })}</p>}
      {mail.data && !canEmail && <p className="callout warn">{t("E-mail is not connected (SMTP), so Send proposal shares the version in the client room and plans the follow-up, but does not e-mail the client. Share the room link yourself, or ask the administrator to connect e-mail.")}</p>}
      {sendResult && (sendResult.emailError ? <p className="callout warn">{tf("Not e-mailed: {error}", { error: sendResult.emailError })}</p> : sendResult.emailedTo ? <p className="callout good">{tf("E-mailed to {email}.", { email: sendResult.emailedTo })}</p> : null)}
      {sendResult?.outboxId && sendResult.outboxStatus && sendResult.outboxStatus !== 'sent' && (
        <p className="callout warn"><OutboxBadge status={sendResult.outboxStatus} /> {t("The proposal e-mail was not sent yet.")} <a href={`#/nexus/mail?box=outbox&outbox=${sendResult.outboxId}`}>{t("Open it in Mail › Outbox")}</a></p>
      )}
      {deal.proposals.length === 0 ? <p className="muted">{t("No proposal yet.")}</p> : (
        <TableWrap><table className="grid">
          <thead><tr><th>{t("Version")}</th><th>{t("Status")}</th><th>{t("Document")}</th><th>{t("Price list")}</th><th>{t("Template")}</th><th className="num">{t("Products")}</th><th className="num">{t("Offer value")}</th><th>{t("Sent")}</th><th>{t("Follow-up")}</th><th /></tr></thead>
          <tbody>
            {deal.proposals.map((p) => (
              <tr key={p.id}>
                <td>v{p.version}</td>
                <td>{PROPOSAL_STATUS[p.status]}</td>
                <td>{p.clientRoomId ? <a href={`#/nexus/client-rooms/${p.clientRoomId}?tab=documents`}>{p.documentTitle ?? t("Removed")}</a> : '—'}<div className="muted small">{p.createdByName ?? ''} · {formatDateTime(p.createdAt)}</div></td>
                <td>{p.priceListName ?? '—'}</td>
                <td>{p.templateName ?? '—'}</td>
                <td className="num">{p.lineCount}</td>
                <td className="num">{money(p.offerValue)}</td>
                <td>{p.sentAt ? <>{formatDateTime(p.sentAt)}<div className="muted small">{p.sentByName ?? ''}{p.emailedTo ? ` · ${tf("e-mailed to {email}", { email: p.emailedTo })}` : ` · ${t("in client room")}`}</div></> : '—'}</td>
                <td>{p.followUpDate ? formatDate(p.followUpDate) : '—'}</td>
                <td>{canEdit && open && p.status === 'draft' && <button type="button" className="primary" disabled={action.busy} onClick={() => send(p)}>{tf("Send v{n}", { n: p.version })}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table></TableWrap>
      )}
      {canEdit && open && deal.proposals.some((p) => p.status === 'draft') && canEmail && (
        <label className="inline-label"><input type="checkbox" checked={email} onChange={(e) => setEmail(e.target.checked)} /> {t("Also e-mail the client contact a link to the client room")}</label>
      )}
      <ErrorText error={action.error} />
      {creating && <CreateProposalDrawer deal={deal} onClose={() => setCreating(false)} onSaved={() => (setCreating(false), notify(t("Proposal created in the client room")), onSaved())} />}
    </div>
  );
}

function CreateProposalDrawer({ deal, onClose, onSaved }: { deal: DealRecord; onClose: () => void; onSaved: () => void }) {
  const rooms = useLoad(() => api.rooms(), []);
  const lists = useLoad(() => api.priceLists(), []);
  const templates = useLoad(() => api.documentTemplates(), []);
  const clientRooms = (rooms.data ?? []).filter((r) => r.clientId === deal.clientId);
  const priceLists = (lists.data ?? []).filter((l) => l.active && (!l.clientId || l.clientId === deal.clientId));
  const offerTemplates = (templates.data?.items ?? []).filter((x) => x.active && x.kind === 'proposal');
  const [roomId, setRoomId] = useState(deal.clientRoomId ?? '');
  const [priceListId, setPriceListId] = useState('');
  const [templateId, setTemplateId] = useState('');
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.createProposal(deal.id, { clientRoomId: roomId || null, priceListId: priceListId || null, templateId: templateId || null })).then((r) => r && onSaved());
  };
  return (
    <Drawer title={t("Create proposal")} onClose={onClose}>
      <form onSubmit={submit}>
        <Field label={t("Client room")} hint={clientRooms.length === 0 ? t("This client has no client room yet. Create one with + New › Client room; a prospect can have a pre-sale room.") : t("The proposal document is stored here, for the client to open")}>
          <select required value={roomId} onChange={(e) => setRoomId(e.target.value)}>
            <option value="">{t("Choose a client room…")}</option>
            {clientRooms.map((r) => <option key={r.id} value={r.id}>{r.roomName}</option>)}
          </select>
        </Field>
        <Field label={t("Price list")} hint={t("Its products, prices and 3-point explanations go into the proposal. General price lists and this client's own lists are offered.")}>
          <select value={priceListId} onChange={(e) => setPriceListId(e.target.value)}>
            <option value="">{t("No price list")}</option>
            {priceLists.map((l) => <option key={l.id} value={l.id}>{l.name}{l.clientName ? ` (${l.clientName})` : ` (${t("general")})`} · {tf("{n} prices", { n: l.itemCount })}</option>)}
          </select>
        </Field>
        <Field label={t("Offer template")} hint={offerTemplates.length === 0 ? t("No proposal templates yet: add one in Documents & templates (type Proposal).") : t("Introduction text, filled with the client's details")}>
          <select value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
            <option value="">{t("No template")}</option>
            {offerTemplates.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </Field>
        <p className="muted">{tf("Offer value: {value} (the deal value). Change it with Edit before creating the proposal.", { value: money(deal.value) })}</p>
        <ErrorText error={error} />
        <FormActions busy={busy} submitLabel={deal.proposals.length ? tf("Create v{n}", { n: deal.proposals[0].version + 1 }) : t("Create proposal")} onCancel={onClose} />
      </form>
    </Drawer>
  );
}

const NOTE_KIND: Record<DealRecord['negotiation'][number]['kind'], string> = live(() => ({ note: t("Note"), counter_offer: t("Counter-offer from client"), our_offer: t("Our offer") }));

function DealNegotiation({ deal, onSaved }: { deal: DealRecord; onSaved: () => void }) {
  const action = useAction();
  const [kind, setKind] = useState<DealRecord['negotiation'][number]['kind']>('note');
  const [body, setBody] = useState('');
  const [amountText, setAmount] = useState('');
  const [followUp, setFollowUp] = useState(workingDaysFromToday(3));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void action.run(() => api.addDealNote(deal.id, { kind, body, amount: kind === 'note' ? null : amountText || null, nextFollowUp: kind === 'note' ? null : followUp || null })).then((r) => r && (setBody(''), setAmount(''), onSaved()));
  };
  return (
    <div className="card-panel">
      <h2>{t("Negotiation")}</h2>
      <p>{t("Contract value (annual)")}: <strong>{money(deal.value)}</strong></p>
      <p className="muted">{t("A counter-offer from the client moves the deal to Negotiation; so does the client opening the sent proposal or commenting in the client room. Each offer needs a next follow-up. For a changed offer, create a new proposal version above: earlier versions stay in the history.")}</p>
      <form className="deal-form" onSubmit={submit}>
        <select aria-label={t("Type")} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
          {(Object.keys(NOTE_KIND) as (typeof kind)[]).map((k) => <option key={k} value={k}>{NOTE_KIND[k]}</option>)}
        </select>
        {kind !== 'note' && <input aria-label={t("Amount (excl. VAT)")} placeholder={t("Amount (excl. VAT)")} inputMode="decimal" value={amountText} onChange={(e) => setAmount(e.target.value)} />}
        <input aria-label={t("Note")} placeholder={t("What was discussed or offered?")} required value={body} onChange={(e) => setBody(e.target.value)} />
        {kind !== 'note' && <label>{t("Next follow-up")} <input type="date" required value={followUp} onChange={(e) => setFollowUp(e.target.value)} /></label>}
        <button type="submit" className="primary" disabled={action.busy}>{t("Add to log")}</button>
      </form>
      <ErrorText error={action.error} />
      {deal.negotiation.length === 0 ? <p className="muted">{t("No negotiation notes yet.")}</p> : (
        <ul className="timeline">
          {deal.negotiation.map((n) => (
            <li key={n.id}>
              <strong>{NOTE_KIND[n.kind]}{n.amount ? ` · ${money(n.amount)}` : ''}</strong> {n.body}
              <span className="muted"> · {n.createdByName ?? t("Unknown")} · {formatDateTime(n.createdAt)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const DEFAULT_STEPS = live(() => [t("Confirm scope and store list with the client"), t("Plan the first store visits"), t("Brief the field team"), t("Set up price list and invoicing"), t("Kick-off meeting with the client")]);

function DealHandover({ deal, onSaved }: { deal: DealRecord; onSaved: () => void }) {
  const { notify } = useShell();
  const action = useAction();
  const [open, setOpen] = useState(false);
  const users = useUsers();
  const client = useLoad(() => (open ? api.client(deal.clientId) : Promise.resolve(null)), [open, deal.clientId]);
  const [coordinatorId, setCoordinatorId] = useState('');
  const [steps, setSteps] = useState('');
  const coordinators = users.filter((u) => u.jobRole === 'HQ_ADMIN');
  const start = () => (setSteps(DEFAULT_STEPS.join('\n')), setOpen(true));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const items = steps.split('\n').map((s) => s.trim()).filter(Boolean);
    void action.run(() => api.dealHandover(deal.id, { coordinatorId, items })).then((r) => r && (setOpen(false), notify(t("Handed over to operations")), onSaved()));
  };
  const c = client.data;
  return (
    <div className="card-panel">
      <h2>{t("Handover to operations")}</h2>
      {deal.handedOverAt ? (
        <p>{tf("Handed over on {date} to {name}", { date: formatDateTime(deal.handedOverAt), name: deal.opsCoordinatorName ?? '—' })}</p>
      ) : <p className="muted">{deal.stage === 'won' ? t("The deal is won: hand it to an operations coordinator with the signed agreement, the approved financial plan and the stores. The mutual action plan in the client room continues from here.") : t("When the deal is won (Won & signed), hand it to an operations coordinator with the signed agreement, the approved financial plan and the stores.")}</p>}
      {deal.onboarding.length > 0 && (
        <ul className="checklist">
          {deal.onboarding.map((i) => (
            <li key={i.id}>
              <label className="inline-label">
                <input type="checkbox" checked={!!i.doneAt} disabled={action.busy} onChange={(e) => void action.run(() => api.dealOnboarding(deal.id, i.id, e.target.checked)).then((r) => r && onSaved())} /> {i.title}
              </label>
              {i.doneAt && <span className="muted"> · {i.doneByName ?? ''} · {formatDateTime(i.doneAt)}</span>}
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="secondary" onClick={start}>{deal.handedOverAt ? t("Hand over again") : t("Hand over to operations")}</button>
      {open && (
        <Drawer title={t("Handover to operations")} onClose={() => setOpen(false)}>
          <form onSubmit={submit}>
            {!c ? <Loading error={client.error} /> : (
              <>
                <h3>{t("Signed agreements")}</h3>
                {c.agreements.length === 0 ? <p className="muted">{t("None")}</p> : <ul>{c.agreements.map((a) => <li key={a.id}><a href={`#/nexus/agreements/${a.id}`}>{a.title}</a> <span className="muted">· {a.status}</span></li>)}</ul>}
                <h3>{t("Financial plans")}</h3>
                {c.plans.length === 0 ? <p className="muted">{t("None")}</p> : <ul>{c.plans.map((p) => <li key={p.id}>{p.modelName} {p.fiscalYear} <span className="muted">· {p.status}</span></li>)}</ul>}
                <h3>{tf("Stores ({count})", { count: c.stores.length })}</h3>
                {c.stores.length === 0 ? <p className="muted">{t("None")}</p> : <ul>{c.stores.slice(0, 20).map((s) => <li key={s.id}>{s.storeCode} · {s.name}{s.city ? `, ${s.city}` : ''}</li>)}</ul>}
              </>
            )}
            <Field label={t("Operations coordinator")}>
              <select required value={coordinatorId} onChange={(e) => setCoordinatorId(e.target.value)}>
                <option value="">{t("Choose a coordinator…")}</option>
                {coordinators.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </Field>
            <Field label={t("Onboarding checklist (one step per line)")}>
              <textarea rows={6} value={steps} onChange={(e) => setSteps(e.target.value)} />
            </Field>
            <ErrorText error={action.error} />
            <FormActions busy={action.busy} submitLabel={t("Hand over")} onCancel={() => setOpen(false)} />
          </form>
        </Drawer>
      )}
    </div>
  );
}
