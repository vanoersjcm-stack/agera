/** E-mail in Agera: own mailbox (Inbox, Sent), the outbox with its check status, approvals of held mail, compose, and mail history per client or deal. */
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import {
  api, type MailDomain, type MailDomainInput, type MailRule, type MailRuleInput, type MailSecurity, type MailSummary, type MailThread,
  type MailThreadMessage, type MyMailbox, type OutboxItem, type OutboxStatus, type OutgoingMail,
} from '../api';
import { formatDateTime } from '../labels';
import { ViewFrame } from '../Layout';
import { navigate, suiteBase, withParams, type Route } from '../router';
import { useShell } from '../shell';
import { suiteCrumb } from '../suites';
import { Drawer, ErrorText, Field, Loading, SearchInput, TableWrap, Tabs, useAction, useLoad } from '../ui';
import { live, t, tf } from '../i18n';

/* ---------- Status colours ---------- */

const STATUS: Record<OutboxStatus, { tone: string; label: () => string; help: () => string }> = {
  sent: { tone: 'good', label: () => t("Sent"), help: () => t("Delivered to the mail server.") },
  review: { tone: 'warn', label: () => t("Check before sending"), help: () => t("A Workspace rule found a risk. Read the findings, then send anyway, edit or withdraw.") },
  held: { tone: 'bad', label: () => t("Waiting for approval"), help: () => t("Blocked until a manager above you approves it.") },
  checking: { tone: 'muted', label: () => t("Checking"), help: () => t("Being checked against the Workspace rules.") },
  approved: { tone: 'muted', label: () => t("Queued"), help: () => t("Approved and waiting to be sent.") },
  sending: { tone: 'muted', label: () => t("Sending"), help: () => t("Being handed to your mail server.") },
  failed: { tone: 'bad', label: () => t("Not sent"), help: () => t("Your mail server refused it or could not be reached. Agera retries automatically; you can also retry now.") },
  rejected: { tone: 'bad', label: () => t("Rejected"), help: () => t("A manager rejected it; see the comment.") },
  cancelled: { tone: 'muted', label: () => t("Withdrawn"), help: () => t("You withdrew it; it was not sent.") },
};

export function OutboxBadge({ status }: { status: OutboxStatus }) {
  const s = STATUS[status];
  return <span className={`badge tone-${s.tone}`} title={s.help()}>{s.label()}</span>;
}

const mailPath = (params = '') => `${suiteBase()}/mail${params}`;

/** Whether the signed-in person has connected their own mailbox (then Agera sends from it, through the outbox). */
export function useMyMailbox(): { connected: boolean; address: string | null } {
  const m = useLoad(() => api.myMailbox().catch(() => null), []);
  const mb = m.data?.mailbox;
  return { connected: !!mb && mb.status !== 'disconnected', address: mb?.address ?? null };
}

/** One line for the sender about what happened to their e-mail. */
export function outboxOutcome(o: OutboxItem): string {
  if (o.status === 'sent') return tf("E-mail sent to {to}", { to: o.to.join(', ') });
  if (o.status === 'review') return t("Check before sending: open Mail › Outbox to send it anyway, edit or withdraw it.");
  if (o.status === 'held') return tf("Waiting for approval by {names}. You are told when it is decided.", { names: o.approverNames.join(', ') || t("a manager") });
  if (o.status === 'failed') return tf("Not sent: {error} Agera retries automatically.", { error: o.lastError ?? '' });
  return STATUS[o.status].label();
}

/* ---------- Top bar ---------- */

/** Envelope in the top bar: unread mail plus outgoing mail and approvals that need you. */
export function MailButton() {
  const [s, setS] = useState<MailSummary | null>(null);
  useEffect(() => {
    const load = () => void api.mailSummary().then(setS, () => setS(null));
    load();
    const timer = window.setInterval(load, 60000);
    window.addEventListener('agera:mail', load);
    return () => (window.clearInterval(timer), window.removeEventListener('agera:mail', load));
  }, []);
  const count = s ? s.unread + s.review + s.failed + s.approvals : 0;
  const label = s
    ? tf("E-mail: {unread} unread, {action} need your action", { unread: s.unread, action: s.review + s.failed + s.approvals })
    : t("E-mail");
  return (
    <div className="bell">
      <button className={`bell-button${s && s.status === 'error' ? ' mail-error' : ''}`} aria-label={label} title={label} onClick={() => navigate(mailPath(s && s.approvals > 0 && s.unread === 0 ? '?box=approvals' : ''))}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 7 9 6 9-6" /></svg>
        {count > 0 && <span className="bell-count">{count > 99 ? '99+' : count}</span>}
      </button>
    </div>
  );
}

const refreshBadge = () => window.dispatchEvent(new Event('agera:mail'));

/* ---------- Mail page ---------- */

type Box = 'inbox' | 'sent' | 'outbox' | 'approvals';

export function MailView({ route }: { route: Route }) {
  const box = (['inbox', 'sent', 'outbox', 'approvals'].includes(route.params.get('box') ?? '') ? route.params.get('box') : 'inbox') as Box;
  const threadId = route.params.get('thread');
  const outboxId = route.params.get('outbox');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [compose, setCompose] = useState<Partial<OutgoingMail> | null>(null);
  const summary = useLoad(() => api.mailSummary(), [box, threadId, outboxId]);
  const mine = useLoad(() => api.myMailbox(), []);
  const go = (changes: Record<string, string | null>) => navigate(withParams(route, changes));
  const s = summary.data;
  const tabs = [
    { id: 'inbox', label: s?.unread ? tf("Inbox ({n})", { n: s.unread }) : t("Inbox") },
    { id: 'sent', label: t("Sent") },
    { id: 'outbox', label: s && s.review + s.failed + s.held ? tf("Outbox ({n})", { n: s.review + s.failed + s.held }) : t("Outbox") },
    { id: 'approvals', label: s?.approvals ? tf("To approve ({n})", { n: s.approvals }) : t("To approve") },
  ];
  const connected = !!mine.data?.mailbox && mine.data.mailbox.status !== 'disconnected';
  return (
    <ViewFrame
      title={t("Mail")}
      subtitle={t("Your own mailbox inside Agera: mail to and from clients is kept with the client and deal")}
      crumbs={[suiteCrumb(), { label: t("Mail") }]}
      actions={connected ? <button className="primary" onClick={() => setCompose({})}>{t("+ New e-mail")}</button> : undefined}
    >
      {!mine.data && <Loading error={mine.error} />}
      {mine.data && !connected && <MailboxPanel data={mine.data} onChange={mine.reload} intro />}
      {mine.data && connected && (
        <>
          {mine.data.mailbox?.status === 'error' && <p className="callout warn">{tf("Your mailbox cannot be reached: {error}", { error: mine.data.mailbox.lastError ?? '' })} {t("Check My mailbox below.")}</p>}
          <Tabs tabs={tabs} active={box} onChange={(id) => (setPage(1), go({ box: id, thread: null, outbox: null }))} />
          <div className="mail-layout">
            <div className="mail-list">
              {(box === 'inbox' || box === 'sent') && <MessageList folder={box} q={q} setQ={(v) => (setQ(v), setPage(1))} page={page} setPage={setPage} active={threadId} onOpen={(id) => go({ thread: id })} />}
              {box === 'outbox' && <OutboxList active={outboxId} onOpen={(id) => go({ outbox: id })} />}
              {box === 'approvals' && <ApprovalList active={outboxId} onOpen={(id) => go({ outbox: id })} />}
            </div>
            <div className="mail-pane">
              {(box === 'inbox' || box === 'sent') && (threadId
                ? <ThreadPane key={threadId} id={threadId} onCompose={setCompose} />
                : <p className="muted">{t("Choose a conversation to read it.")}</p>)}
              {(box === 'outbox' || box === 'approvals') && (outboxId
                ? <OutboxPane key={outboxId} id={outboxId} onEdit={(o) => setCompose({ to: o.to, cc: o.cc, subject: o.subject, text: o.text, clientId: o.clientId, dealId: o.dealId })} />
                : <p className="muted">{box === 'approvals' ? t("Held e-mails from people below you appear here. Choose one to approve or reject it.") : t("Every e-mail you send from Agera is listed here with its status.")}</p>)}
            </div>
          </div>
          <details className="card-panel mail-settings-details">
            <summary>{tf("My mailbox: {address}", { address: mine.data.mailbox!.address })}</summary>
            <MailboxPanel data={mine.data} onChange={mine.reload} />
          </details>
        </>
      )}
      {compose && <ComposeDrawer initial={compose} onClose={() => setCompose(null)} onDone={(o) => (setCompose(null), go({ box: 'outbox', outbox: o.id, thread: null }))} />}
    </ViewFrame>
  );
}

function MessageList({ folder, q, setQ, page, setPage, active, onOpen }: { folder: 'inbox' | 'sent'; q: string; setQ: (v: string) => void; page: number; setPage: (p: number) => void; active: string | null; onOpen: (threadId: string) => void }) {
  const list = useLoad(() => api.mailMessages(folder, q, page), [folder, q, page, active]);
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / 50)) : 1;
  return (
    <>
      <SearchInput value={q} onChange={setQ} placeholder={t("Search subject, sender, text or client…")} />
      {!list.data && <Loading error={list.error} />}
      {list.data && list.data.items.length === 0 && <p className="muted">{q ? t("No e-mail matches this search.") : folder === 'inbox' ? t("No e-mail yet. New mail arrives within a minute.") : t("Nothing sent yet.")}</p>}
      <ul className="mail-items">
        {list.data?.items.map((m) => (
          <li key={m.id}>
            <button className={`${m.threadId === active ? 'active' : ''} ${m.seen ? '' : 'unread'}`} onClick={() => onOpen(m.threadId)}>
              <span className="mail-row-top">
                <strong>{folder === 'sent' ? m.to.map((x) => x.name || x.address).join(', ') : m.fromName || m.fromAddress}</strong>
                <small>{formatDateTime(m.sentAt)}</small>
              </span>
              <span className="mail-subject">{m.hasAttachments && <span aria-label={t("Has attachments")}>📎 </span>}{m.subject || t("(no subject)")}</span>
              <span className="mail-snippet">{m.snippet}</span>
              {(m.clientName || m.dealTitle) && <span className="mail-link-tag">{[m.clientName, m.dealTitle].filter(Boolean).join(' · ')}</span>}
            </button>
          </li>
        ))}
      </ul>
      {pages > 1 && (
        <div className="form-actions start">
          <button className="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t("Previous")}</button>
          <span className="muted">{tf("Page {page} of {pages}", { page, pages })}</span>
          <button className="secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>{t("Next")}</button>
        </div>
      )}
    </>
  );
}

function OutboxRows({ items, active, onOpen, empty, showSender }: { items: OutboxItem[]; active: string | null; onOpen: (id: string) => void; empty: string; showSender?: boolean }) {
  if (!items.length) return <p className="muted">{empty}</p>;
  return (
    <ul className="mail-items">
      {items.map((o) => (
        <li key={o.id}>
          <button className={o.id === active ? 'active' : ''} onClick={() => onOpen(o.id)}>
            <span className="mail-row-top"><strong>{showSender ? o.senderName ?? o.fromAddress : o.to.join(', ')}</strong><OutboxBadge status={o.status} /></span>
            <span className="mail-subject">{o.subject}</span>
            <small>{formatDateTime(o.createdAt)}</small>
          </button>
        </li>
      ))}
    </ul>
  );
}

function OutboxList({ active, onOpen }: { active: string | null; onOpen: (id: string) => void }) {
  const list = useLoad(() => api.outbox(), [active]);
  return list.data ? <OutboxRows items={list.data} active={active} onOpen={onOpen} empty={t("Nothing sent from Agera yet.")} /> : <Loading error={list.error} />;
}

function ApprovalList({ active, onOpen }: { active: string | null; onOpen: (id: string) => void }) {
  const list = useLoad(() => api.mailApprovals(), [active]);
  return list.data ? <OutboxRows items={list.data} active={active} onOpen={onOpen} showSender empty={t("No e-mails waiting for your approval.")} /> : <Loading error={list.error} />;
}

/* ---------- Reading ---------- */

/** HTML mail in a sandboxed frame: no scripts, and remote images only after the reader allows them. */
function HtmlBody({ html }: { html: string }) {
  const [images, setImages] = useState(false);
  const hasRemote = /<img[^>]+src=["']?https?:/i.test(html);
  const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src data: cid:${images ? ' https: http:' : ''}; font-src data:`;
  const doc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>body{font:14px/1.5 system-ui,sans-serif;margin:0;word-wrap:break-word}img{max-width:100%}</style></head><body>${html}</body></html>`;
  return (
    <>
      {hasRemote && !images && <p className="callout">{t("Remote images are blocked to protect your privacy.")} <button className="link-button" onClick={() => setImages(true)}>{t("Show images")}</button></p>}
      <iframe className="mail-html" title={t("E-mail")} sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={doc} />
    </>
  );
}

function quote(m: MailThreadMessage): string {
  const body = (m.text ?? m.snippet ?? '').split('\n').map((l) => `> ${l}`).join('\n');
  return `\n\n${tf("On {date}, {from} wrote:", { date: formatDateTime(m.sentAt), from: m.fromName || m.fromAddress || '' })}\n${body}`;
}

export function ThreadPane({ id, onCompose }: { id: string; onCompose: (initial: Partial<OutgoingMail>) => void }) {
  const thread = useLoad(() => api.mailThread(id), [id]);
  useEffect(() => { if (thread.data) refreshBadge(); }, [thread.data]);
  if (!thread.data) return <Loading error={thread.error} />;
  const th = thread.data;
  const last = th.messages[th.messages.length - 1];
  const reply = (m: MailThreadMessage, all: boolean) => {
    const to = m.direction === 'in' ? [m.fromAddress ?? ''] : m.to.map((x) => x.address);
    const cc = all ? [...m.to, ...m.cc].map((x) => x.address).filter((a) => !to.includes(a) && !th.messages.some((x) => x.mine && x.direction === 'out' && x.fromAddress === a)) : [];
    onCompose({ to: to.filter(Boolean), cc, subject: /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`, text: quote(m), replyToMessageId: m.id, clientId: th.clientId, dealId: th.dealId, source: 'reply' });
  };
  const forward = (m: MailThreadMessage) =>
    onCompose({ to: [], subject: /^fwd?:/i.test(m.subject) ? m.subject : `Fwd: ${m.subject}`, text: quote(m), forwardMessageId: m.id, clientId: th.clientId, dealId: th.dealId, source: 'forward' });
  return (
    <div className="mail-thread">
      <h2>{th.subject || t("(no subject)")}</h2>
      <LinkEditor thread={th} onChange={(nt) => thread.setData(nt)} />
      {th.messages.map((m) => (
        <article key={m.id} className={`mail-message ${m.direction}`}>
          <header>
            <strong>{m.fromName || m.fromAddress}</strong> {m.fromName && <span className="muted">&lt;{m.fromAddress}&gt;</span>}
            <small className="muted">{formatDateTime(m.sentAt)}</small>
            <div className="muted small">{t("To")}: {m.to.map((x) => x.address).join(', ')}{m.cc.length > 0 && ` · ${t("Cc")}: ${m.cc.map((x) => x.address).join(', ')}`}</div>
          </header>
          {m.html ? <HtmlBody html={m.html} /> : <pre className="mail-text">{m.text ?? ''}</pre>}
          {m.attachments.length > 0 && (
            <div className="mail-attachments">
              {m.attachments.map((a) => <button key={a.id} className="secondary small" onClick={() => void api.downloadMailAttachment(a)}>📎 {a.fileName} ({Math.max(1, Math.round(a.sizeBytes / 1024))} KB)</button>)}
            </div>
          )}
          {m === last && (
            <div className="form-actions start">
              <button className="primary" onClick={() => reply(m, false)}>{t("Reply")}</button>
              <button className="secondary" onClick={() => reply(m, true)}>{t("Reply all")}</button>
              <button className="secondary" onClick={() => forward(m)}>{t("Forward")}</button>
            </div>
          )}
        </article>
      ))}
    </div>
  );
}

function LinkEditor({ thread, onChange }: { thread: MailThread; onChange: (t: MailThread) => void }) {
  const [open, setOpen] = useState(false);
  const [clientId, setClientId] = useState(thread.clientId ?? '');
  const [dealId, setDealId] = useState(thread.dealId ?? '');
  const clients = useLoad(() => (open ? api.clients() : Promise.resolve([])), [open]);
  const deals = useLoad(() => (open && clientId ? api.deals({ clientId }) : Promise.resolve(null)), [open, clientId]);
  const { busy, error, run } = useAction();
  const save = async (c: string | null, d: string | null) => {
    const r = await run(() => api.linkMailThread(thread.id, { clientId: c, dealId: d }));
    if (r) (onChange(r), setOpen(false));
  };
  const dealList = deals.data ?? [];
  return (
    <div className="mail-linkbar">
      {thread.clientId ? (
        <span>{t("Linked to")} {thread.clientName ? <a href={`#${suiteBase()}/clients/${thread.clientId}`}>{thread.clientName}</a> : t("a client outside your portfolio")}{thread.dealTitle && <> · <a href={`#/nexus/deals/${thread.dealId}`}>{thread.dealTitle}</a></>}</span>
      ) : <span className="muted">{t("Not linked to a client: only you can see this conversation.")}</span>}
      {' '}<button className="link-button" onClick={() => setOpen(!open)}>{thread.clientId ? t("Change link") : t("Link to a client")}</button>
      {open && (
        <div className="mail-link-form">
          <Field label={t("Client or prospect")}>
            <select value={clientId} onChange={(e) => (setClientId(e.target.value), setDealId(''))}>
              <option value="">{t("Choose…")}</option>
              {(clients.data ?? []).slice().sort((a, b) => a.name.localeCompare(b.name)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
          {clientId && (
            <Field label={t("Deal (optional)")}>
              <select value={dealId} onChange={(e) => setDealId(e.target.value)}>
                <option value="">{t("No deal")}</option>
                {dealList.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
              </select>
            </Field>
          )}
          <ErrorText error={error} />
          <div className="form-actions start">
            <button className="primary" disabled={busy || !clientId} onClick={() => void save(clientId, dealId || null)}>{t("Save link")}</button>
            {thread.clientId && <button className="secondary" disabled={busy} onClick={() => void save(null, null)}>{t("Unlink")}</button>}
          </div>
          <p className="muted small">{t("Linked mail becomes part of the client's history and is visible to everyone who may see that client.")}</p>
        </div>
      )}
    </div>
  );
}

/* ---------- Outbox item ---------- */

function OutboxPane({ id, onEdit }: { id: string; onEdit: (o: OutboxItem) => void }) {
  const item = useLoad(() => api.outboxItem(id), [id]);
  const { notify } = useShell();
  const { busy, error, run } = useAction();
  const [comment, setComment] = useState('');
  if (!item.data) return <Loading error={item.error} />;
  const o = item.data;
  const act = async (action: () => Promise<OutboxItem>, done: string) => {
    const r = await run(action);
    if (r) (item.setData(r), notify(done), refreshBadge());
  };
  return (
    <div className="mail-thread">
      <h2>{o.subject}</h2>
      <p><OutboxBadge status={o.status} /> <span className="muted">{STATUS[o.status].help()}</span></p>
      <dl className="detail-list">
        <dt>{t("From")}</dt><dd>{o.senderName ? `${o.senderName} <${o.fromAddress}>` : o.fromAddress}</dd>
        <dt>{t("To")}</dt><dd>{o.to.join(', ')}</dd>
        {o.cc.length > 0 && <><dt>{t("Cc")}</dt><dd>{o.cc.join(', ')}</dd></>}
        {o.clientName && <><dt>{t("Client")}</dt><dd>{o.clientName}{o.dealTitle && ` · ${o.dealTitle}`}</dd></>}
        <dt>{t("Created")}</dt><dd>{formatDateTime(o.createdAt)}</dd>
        {o.sentAt && <><dt>{t("Sent")}</dt><dd>{formatDateTime(o.sentAt)}</dd></>}
        {o.status === 'held' && <><dt>{t("Can approve")}</dt><dd>{o.approverNames.join(', ') || '—'}</dd></>}
        {o.decidedByName && <><dt>{o.status === 'rejected' ? t("Rejected by") : t("Approved by")}</dt><dd>{o.decidedByName}{o.decidedAt && `, ${formatDateTime(o.decidedAt)}`}</dd></>}
        {o.decisionComment && <><dt>{t("Comment")}</dt><dd>{o.decisionComment}</dd></>}
        {o.lastError && <><dt>{t("Mail server")}</dt><dd>{o.lastError}{o.nextAttemptAt && ` · ${tf("next try {date}", { date: formatDateTime(o.nextAttemptAt) })}`}</dd></>}
      </dl>
      {o.findings.length > 0 && (
        <div className={`callout ${o.findings.some((f) => f.action === 'hold') ? 'bad' : 'warn'}`}>
          <strong>{t("Findings")}</strong>
          <ul>{o.findings.map((f, i) => <li key={i}><strong>{f.rule}</strong>: {f.detail} ({f.action === 'hold' ? t("needs approval") : t("warning")})</li>)}</ul>
        </div>
      )}
      <pre className="mail-text">{o.text}</pre>
      {o.attachments.length > 0 && <div className="mail-attachments">{o.attachments.map((a) => <button key={a.id} className="secondary small" onClick={() => void api.downloadMailAttachment(a)}>📎 {a.fileName}</button>)}</div>}
      <ErrorText error={error} />
      {o.canApprove && (
        <div className="card-panel">
          <Field label={t("Comment for the sender")} hint={t("Required when you reject")}>
            <textarea rows={2} value={comment} onChange={(e) => setComment(e.target.value)} />
          </Field>
          <div className="form-actions start">
            <button className="primary" disabled={busy} onClick={() => void act(() => api.approveOutgoing(o.id, comment || null), t("Approved; the e-mail is being sent"))}>{t("Approve and send")}</button>
            <button className="danger" disabled={busy || !comment.trim()} onClick={() => void act(() => api.rejectOutgoing(o.id, comment.trim()), t("Rejected; the sender is told"))}>{t("Reject")}</button>
          </div>
        </div>
      )}
      {!o.canApprove && (
        <div className="form-actions start">
          {o.status === 'review' && <button className="primary" disabled={busy} onClick={() => void act(() => api.confirmOutgoing(o.id), t("Sent"))}>{t("Send anyway")}</button>}
          {o.status === 'failed' && <button className="primary" disabled={busy} onClick={() => void act(() => api.retryOutgoing(o.id), t("Sent again"))}>{t("Retry now")}</button>}
          {['review', 'held', 'failed', 'rejected'].includes(o.status) && <button className="secondary" disabled={busy} onClick={() => void (async () => { if (o.status !== 'rejected') await act(() => api.cancelOutgoing(o.id), t("Withdrawn")); onEdit(o); })()}>{t("Edit as new e-mail")}</button>}
          {['review', 'held', 'failed'].includes(o.status) && <button className="danger" disabled={busy} onClick={() => void act(() => api.cancelOutgoing(o.id), t("Withdrawn"))}>{t("Withdraw")}</button>}
        </div>
      )}
    </div>
  );
}

/* ---------- Compose ---------- */

const splitAddresses = (v: string) => v.split(/[,;\s]+/).map((a) => a.trim()).filter(Boolean);

/** Compose drawer used everywhere mail is sent from Agera; it always goes through the outbox and its checks. */
export function ComposeDrawer({ initial, onClose, onDone }: { initial: Partial<OutgoingMail>; onClose: () => void; onDone?: (o: OutboxItem) => void }) {
  const [to, setTo] = useState((initial.to ?? []).join(', '));
  const [cc, setCc] = useState((initial.cc ?? []).join(', '));
  const [subject, setSubject] = useState(initial.subject ?? '');
  const [text, setText] = useState(initial.text ?? '');
  const [files, setFiles] = useState<File[]>([]);
  const [result, setResult] = useState<OutboxItem | null>(null);
  const mine = useLoad(() => api.myMailbox(), []);
  const { notify } = useShell();
  const { busy, error, run } = useAction();
  const connected = !!mine.data?.mailbox && mine.data.mailbox.status !== 'disconnected';
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const o = await run(() => api.sendOutgoing({ ...initial, to: splitAddresses(to), cc: splitAddresses(cc), subject, text, files }));
    if (!o) return;
    refreshBadge();
    if (o.status === 'sent') {
      notify(tf("E-mail sent to {to}", { to: o.to.join(', ') }));
      (onDone ?? onClose)(o);
    } else setResult(o);
  };
  if (result) {
    return (
      <Drawer title={STATUS[result.status].label()} onClose={() => (onDone ?? onClose)(result)}>
        <p><OutboxBadge status={result.status} /> {STATUS[result.status].help()}</p>
        {result.findings.length > 0 && <ul>{result.findings.map((f, i) => <li key={i}><strong>{f.rule}</strong>: {f.detail}</li>)}</ul>}
        {result.status === 'held' && <p className="muted">{tf("Can approve: {names}", { names: result.approverNames.join(', ') || '—' })}</p>}
        {result.lastError && <p className="error">{result.lastError}</p>}
        <div className="form-actions">
          {result.status === 'review' && <button className="secondary" onClick={() => void run(() => api.cancelOutgoing(result.id)).then((r) => r && setResult(null))}>{t("Edit")}</button>}
          {result.status === 'review' && <button className="primary" disabled={busy} onClick={() => void run(() => api.confirmOutgoing(result.id)).then((r) => r && (notify(t("Sent")), refreshBadge(), (onDone ?? onClose)(r)))}>{t("Send anyway")}</button>}
          {result.status !== 'review' && <button className="primary" onClick={() => (onDone ?? onClose)(result)}>{t("Close")}</button>}
        </div>
        <ErrorText error={error} />
      </Drawer>
    );
  }
  return (
    <Drawer title={initial.replyToMessageId ? t("Reply") : initial.forwardMessageId ? t("Forward") : t("New e-mail")} onClose={onClose}>
      {!mine.data && <Loading error={mine.error} />}
      {mine.data && !connected && <MailboxPanel data={mine.data} onChange={mine.reload} intro />}
      {mine.data && connected && (
        <form onSubmit={submit}>
          <p className="muted small">{tf("From {address}. Outgoing mail is checked against the Workspace rules before it is sent.", { address: mine.data.mailbox!.address })}</p>
          <Field label={t("To")} hint={t("Separate addresses with a comma")}><input required value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label={t("Cc")}><input value={cc} onChange={(e) => setCc(e.target.value)} /></Field>
          <Field label={t("Subject")}><input required maxLength={500} value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
          <Field label={t("Message")}><textarea required rows={12} value={text} onChange={(e) => setText(e.target.value)} /></Field>
          <Field label={t("Attachments")} hint={t("Up to 10 files of 15 MB each")}>
            <input type="file" multiple onChange={(e) => setFiles(Array.from(e.target.files ?? []))} />
          </Field>
          {initial.forwardMessageId && <p className="muted small">{t("The attachments of the forwarded e-mail are included.")}</p>}
          <ErrorText error={error} />
          <div className="form-actions">
            <button type="button" className="secondary" onClick={onClose}>{t("Cancel")}</button>
            <button className="primary" disabled={busy}>{busy ? t("Sending…") : t("Send")}</button>
          </div>
        </form>
      )}
    </Drawer>
  );
}

/* ---------- My mailbox ---------- */

export function MailboxPanel({ data, onChange, intro }: { data: MyMailbox; onChange: () => void; intro?: boolean }) {
  const mb = data.mailbox && data.mailbox.status !== 'disconnected' ? data.mailbox : null;
  const [address, setAddress] = useState(data.mailbox?.address ?? '');
  const [displayName, setDisplayName] = useState(data.mailbox?.displayName ?? '');
  const [username, setUsername] = useState(data.mailbox && data.mailbox.username !== data.mailbox.address ? data.mailbox.username : '');
  const [password, setPassword] = useState('');
  const [editing, setEditing] = useState(!mb);
  const [test, setTest] = useState<{ imap: string | null; smtp: string | null } | null>(null);
  const { notify } = useShell();
  const { busy, error, run } = useAction();
  const body = () => ({ address: address.trim(), displayName: displayName.trim() || null, username: username.trim() || null, password: password || null });
  const connect = async (e: FormEvent) => {
    e.preventDefault();
    const r = await run(() => api.connectMailbox(body()));
    if (r) (notify(t("Mailbox connected")), setPassword(''), setEditing(false), onChange(), refreshBadge());
  };
  const disconnect = async () => {
    if (!window.confirm(t("Disconnect your mailbox? Agera forgets your password and stops syncing. Mail already linked to clients stays."))) return;
    if ((await run(() => api.disconnectMailbox())) !== undefined) (notify(t("Mailbox disconnected")), onChange(), refreshBadge());
  };
  const notice = <p className="muted small">{t("Outgoing mail sent from Agera is checked against the Workspace rules and may need a manager's approval. Mail linked to a client becomes part of that client's history.")}</p>;
  if (!data.keyConfigured) return <p className="callout warn">{t("Connecting mailboxes is switched off on this server: the administrator has to set MAIL_SECRET_KEY.")}</p>;
  return (
    <section className={intro ? 'card-panel' : undefined}>
      {intro && <h2>{t("Connect your mailbox")}</h2>}
      {intro && <p>{t("Send and receive your business e-mail inside Agera. Your mail server stays the master copy, so Outlook, Thunderbird or your phone keep working.")}</p>}
      {mb && (
        <p>
          <span className={`badge tone-${mb.status === 'connected' ? 'good' : 'bad'}`}>{mb.status === 'connected' ? t("Connected") : t("Error")}</span>{' '}
          <strong>{mb.address}</strong>{' '}
          <span className="muted">{mb.lastSyncAt ? tf("last sync {date}", { date: formatDateTime(mb.lastSyncAt) }) : t("first sync starts within a minute")}</span>
          {mb.lastError && <span className="error"> · {mb.lastError}</span>}
        </p>
      )}
      {!editing && mb && (
        <div className="form-actions start">
          <button className="secondary" onClick={() => setEditing(true)}>{t("Change password or settings")}</button>
          <button className="danger" disabled={busy} onClick={() => void disconnect()}>{t("Disconnect")}</button>
        </div>
      )}
      {editing && (
        <form onSubmit={connect}>
          {data.domains.length === 0 && <p className="callout warn">{t("No mail server is set up for this Workspace yet. Ask HQ to add your domain under Symphony › Workspace setup › E-mail.")}</p>}
          {data.domains.length > 0 && <p className="muted small">{tf("Domains set up for this Workspace: {domains}", { domains: data.domains.join(', ') })}</p>}
          <Field label={t("E-mail address")}><input type="email" required autoComplete="email" value={address} onChange={(e) => setAddress(e.target.value)} /></Field>
          <Field label={t("Name shown to recipients")}><input value={displayName} onChange={(e) => setDisplayName(e.target.value)} /></Field>
          <Field label={t("User name")} hint={t("Leave empty when it is your e-mail address")}><input autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} /></Field>
          <Field label={t("Password")} hint={mb ? t("Leave empty to keep the stored password") : t("Stored encrypted; never shown again")}>
            <input type="password" autoComplete="current-password" required={!mb} value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          {test && (
            <ul className="plain-list">
              <li>{test.imap ? `✗ ${t("Receiving (IMAP)")}: ${test.imap}` : `✓ ${t("Receiving (IMAP) works")}`}</li>
              <li>{test.smtp ? `✗ ${t("Sending (SMTP)")}: ${test.smtp}` : `✓ ${t("Sending (SMTP) works")}`}</li>
            </ul>
          )}
          {notice}
          <ErrorText error={error} />
          <div className="form-actions start">
            {mb && <button type="button" className="secondary" onClick={() => setEditing(false)}>{t("Cancel")}</button>}
            <button type="button" className="secondary" disabled={busy || !address || (!password && !mb)} onClick={() => void run(() => api.testMailbox(body())).then((r) => r && setTest(r))}>{t("Test connection")}</button>
            <button className="primary" disabled={busy || data.domains.length === 0}>{t("Connect")}</button>
          </div>
        </form>
      )}
      {!editing && notice}
    </section>
  );
}

/** Preferences › My mailbox. */
export function MyMailboxSection() {
  const mine = useLoad(() => api.myMailbox(), []);
  return (
    <fieldset className="prefs-mailbox">
      <legend>{t("My mailbox")}</legend>
      {mine.data ? <MailboxPanel data={mine.data} onChange={mine.reload} /> : <Loading error={mine.error} />}
    </fieldset>
  );
}

/* ---------- Mail history on client and deal ---------- */

export function EmailHistory({ clientId, dealId, defaultTo }: { clientId?: string; dealId?: string; defaultTo?: string | null }) {
  const list = useLoad(() => api.mailHistory({ clientId, dealId }), [clientId, dealId]);
  const [open, setOpen] = useState<string | null>(null);
  const [compose, setCompose] = useState<Partial<OutgoingMail> | null>(null);
  return (
    <section>
      <div className="form-actions start">
        <button className="primary" onClick={() => setCompose({ to: defaultTo ? [defaultTo] : [], clientId: clientId ?? null, dealId: dealId ?? null })}>{t("Send e-mail")}</button>
        <a className="link-button" href={`#${mailPath()}`}>{t("Open Mail")}</a>
      </div>
      <p className="muted small">{t("Conversations linked to this record, from everyone's mailbox. Replies and new mail from known contacts are linked automatically; link others from Mail.")}</p>
      {!list.data && <Loading error={list.error} />}
      {list.data && list.data.length === 0 && <p className="muted">{t("No e-mail linked yet.")}</p>}
      {list.data && list.data.length > 0 && (
        <TableWrap><table className="grid">
          <thead><tr><th>{t("Subject")}</th><th>{t("Last from")}</th>{!dealId && <th>{t("Deal")}</th>}<th>{t("Messages")}</th><th>{t("Last message")}</th></tr></thead>
          <tbody>
            {list.data.map((th) => (
              <tr key={th.id} className="clickable" onClick={() => setOpen(th.id)}>
                <td><button className="link-button" onClick={() => setOpen(th.id)}>{th.subject || t("(no subject)")}</button><div className="muted small">{th.snippet}</div></td>
                <td>{th.lastFrom}</td>
                {!dealId && <td>{th.dealTitle ?? '—'}</td>}
                <td>{th.messageCount}</td>
                <td>{formatDateTime(th.lastMessageAt)}</td>
              </tr>
            ))}
          </tbody>
        </table></TableWrap>
      )}
      {open && <Drawer title={t("Conversation")} onClose={() => (setOpen(null), list.reload())}><ThreadPane id={open} onCompose={(c) => (setOpen(null), setCompose(c))} /></Drawer>}
      {compose && <ComposeDrawer initial={compose} onClose={() => setCompose(null)} onDone={() => (setCompose(null), list.reload())} />}
    </section>
  );
}

/* ---------- Symphony › Workspace setup › E-mail ---------- */

const RULE_KIND: Record<MailRule['kind'], () => string> = {
  phrase: () => t("Words or phrases"),
  amount: () => t("Amount above"),
  attachment: () => t("Has attachments"),
  unknown_recipient: () => t("Recipient outside known clients and contacts"),
};
const ROLES = live(() => [
  { id: 'ACCOUNT_MANAGER', label: t("Account manager") },
  { id: 'SALES_TEAM_LEAD', label: t("Sales team lead") },
  { id: 'FIELD_REPRESENTATIVE', label: t("Field representative") },
  { id: 'HQ_ADMIN', label: t("HQ admin") },
]);

const EMPTY_DOMAIN: MailDomainInput = { domain: '', imapHost: '', imapPort: 993, imapSecurity: 'tls', smtpHost: '', smtpPort: 587, smtpSecurity: 'starttls', allowSelfSigned: false };

export function WorkspaceEmailSettings() {
  const s = useLoad(() => api.mailSettings(), []);
  const [domain, setDomain] = useState<MailDomain | MailDomainInput | null>(null);
  const [rule, setRule] = useState<MailRule | MailRuleInput | null>(null);
  const [days, setDays] = useState<number | null>(null);
  const [tests, setTests] = useState<Record<string, { imap: string | null; smtp: string | null } | 'busy'>>({});
  const { notify } = useShell();
  const { busy, error, run } = useAction();
  if (!s.data) return <section className="card-panel" id="email"><h2>{t("E-mail")}</h2><Loading error={s.error} /></section>;
  const d = s.data;
  const testDomain = async (id: string) => {
    setTests({ ...tests, [id]: 'busy' });
    const r = await api.testMailDomain(id).catch((e: Error) => ({ imap: e.message, smtp: e.message }));
    setTests((x) => ({ ...x, [id]: r }));
  };
  return (
    <section className="card-panel" id="email">
      <h2>{t("E-mail")}</h2>
      <p className="muted">{t("Users connect their own mailbox (IMAP/SMTP) under Preferences › My mailbox. Add the mail servers of every domain your people use; one Workspace can have several domains.")}</p>
      {!d.keyConfigured && <p className="callout warn">{t("Connecting mailboxes is switched off on this server: set MAIL_SECRET_KEY in .env.production.")}</p>}
      <h3>{t("Mail servers per domain")}</h3>
      {d.domains.length === 0 && <p className="muted">{t("No domain yet.")}</p>}
      {d.domains.length > 0 && (
        <TableWrap><table className="grid">
          <thead><tr><th>{t("Domain")}</th><th>{t("Incoming (IMAP)")}</th><th>{t("Outgoing (SMTP)")}</th><th>{t("Mailboxes")}</th><th>{t("Connection")}</th><th /></tr></thead>
          <tbody>
            {d.domains.map((x) => {
              const r = tests[x.id];
              return (
                <tr key={x.id}>
                  <td><strong>{x.domain}</strong></td>
                  <td>{x.imapHost}:{x.imapPort} · {x.imapSecurity.toUpperCase()}</td>
                  <td>{x.smtpHost}:{x.smtpPort} · {x.smtpSecurity.toUpperCase()}</td>
                  <td>{x.mailboxCount}</td>
                  <td>{r === 'busy' ? t("Testing…") : r ? (r.imap || r.smtp ? <span className="error">{[r.imap && `IMAP: ${r.imap}`, r.smtp && `SMTP: ${r.smtp}`].filter(Boolean).join(' · ')}</span> : <span className="badge tone-good">{t("Both servers answer")}</span>) : <button className="link-button" onClick={() => void testDomain(x.id)}>{t("Test")}</button>}</td>
                  <td>
                    <button className="link-button" onClick={() => setDomain(x)}>{t("Edit")}</button>{' '}
                    {x.mailboxCount === 0 && <button className="link-button danger" onClick={() => window.confirm(tf("Remove {domain}?", { domain: x.domain })) && void run(() => api.removeMailDomain(x.id)).then(() => s.reload())}>{t("Remove")}</button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table></TableWrap>
      )}
      <div className="form-actions start"><button type="button" className="secondary" onClick={() => setDomain({ ...EMPTY_DOMAIN })}>{t("+ Add domain")}</button></div>

      <h3>{t("Connected mailboxes")}</h3>
      {d.mailboxes.length === 0 ? <p className="muted">{t("Nobody has connected a mailbox yet.")}</p> : (
        <TableWrap><table className="grid">
          <thead><tr><th>{t("Person")}</th><th>{t("Address")}</th><th>{t("Status")}</th><th>{t("Last sync")}</th></tr></thead>
          <tbody>
            {d.mailboxes.map((m) => (
              <tr key={m.id}>
                <td>{m.ownerName ?? '—'}</td><td>{m.address}</td>
                <td><span className={`badge tone-${m.status === 'connected' ? 'good' : m.status === 'error' ? 'bad' : 'muted'}`}>{m.status === 'connected' ? t("Connected") : m.status === 'error' ? t("Error") : t("Disconnected")}</span>{m.lastError && <div className="error small">{m.lastError}</div>}</td>
                <td>{m.lastSyncAt ? formatDateTime(m.lastSyncAt) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table></TableWrap>
      )}

      <h3>{t("Checks on outgoing mail")}</h3>
      <p className="muted">{t("Every e-mail sent from Agera is checked against these rules first. Warn: the sender sees an orange notice and decides. Hold: red, the e-mail waits until the sender's team lead, a manager above them or HQ approves it. Mail sent directly from Outlook or a phone is not checked.")}</p>
      {d.rules.length === 0 && <p className="muted">{t("No rules yet: all mail is sent at once.")}</p>}
      {d.rules.length > 0 && (
        <TableWrap><table className="grid">
          <thead><tr><th>{t("Rule")}</th><th>{t("Checks for")}</th><th>{t("Action")}</th><th>{t("Applies to")}</th><th /></tr></thead>
          <tbody>
            {d.rules.map((r) => (
              <tr key={r.id} className={r.active ? undefined : 'muted'}>
                <td><strong>{r.name}</strong>{!r.active && ` (${t("off")})`}</td>
                <td>{RULE_KIND[r.kind]()}{r.kind === 'phrase' && `: ${r.phrases.join(', ')}`}{r.kind === 'amount' && ` € ${r.amountOver?.toLocaleString()}`}</td>
                <td><span className={`badge tone-${r.action === 'hold' ? 'bad' : 'warn'}`}>{r.action === 'hold' ? t("Hold for approval") : t("Warn the sender")}</span></td>
                <td>{r.jobRoles.length ? r.jobRoles.map((j) => ROLES.find((x) => x.id === j)?.label ?? j).join(', ') : t("Everyone")}</td>
                <td><button className="link-button" onClick={() => setRule(r)}>{t("Edit")}</button>{' '}<button className="link-button danger" onClick={() => window.confirm(tf("Remove rule “{name}”?", { name: r.name })) && void run(() => api.removeMailRule(r.id)).then(() => s.reload())}>{t("Remove")}</button></td>
              </tr>
            ))}
          </tbody>
        </table></TableWrap>
      )}
      <div className="form-actions start"><button type="button" className="secondary" onClick={() => setRule({ name: '', kind: 'phrase', phrases: [], amountOver: null, action: 'warn', jobRoles: [], active: true })}>{t("+ Add rule")}</button></div>

      <h3>{t("History")}</h3>
      <Field label={t("Days of existing mail a newly connected mailbox brings in")}>
        <input type="number" min={1} max={3650} value={days ?? d.syncDays} onChange={(e) => setDays(Number(e.target.value))} />
      </Field>
      {days !== null && days !== d.syncDays && <button type="button" className="secondary" disabled={busy} onClick={() => void run(() => api.saveMailSyncDays(days)).then((r) => r !== undefined && (notify(t("Saved")), s.reload(), setDays(null)))}>{t("Save")}</button>}
      <ErrorText error={error} />
      {domain && <DomainDrawer initial={domain} onClose={() => setDomain(null)} onSaved={() => (setDomain(null), s.reload())} />}
      {rule && <RuleDrawer initial={rule} onClose={() => setRule(null)} onSaved={() => (setRule(null), s.reload())} />}
    </section>
  );
}

function Security({ value, onChange }: { value: MailSecurity; onChange: (v: MailSecurity) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as MailSecurity)}>
      <option value="tls">{t("SSL/TLS")}</option>
      <option value="starttls">{t("STARTTLS")}</option>
    </select>
  );
}

function DomainDrawer({ initial, onClose, onSaved }: { initial: MailDomain | MailDomainInput; onClose: () => void; onSaved: () => void }) {
  const id = 'id' in initial ? initial.id : null;
  const [v, setV] = useState<MailDomainInput>({ domain: initial.domain, imapHost: initial.imapHost, imapPort: initial.imapPort, imapSecurity: initial.imapSecurity, smtpHost: initial.smtpHost, smtpPort: initial.smtpPort, smtpSecurity: initial.smtpSecurity, allowSelfSigned: initial.allowSelfSigned });
  const [found, setFound] = useState<string | null>(null);
  const { notify } = useShell();
  const { busy, error, run } = useAction();
  const set = <K extends keyof MailDomainInput>(k: K, value: MailDomainInput[K]) => setV({ ...v, [k]: value });
  const discover = async () => {
    const r = await run(() => api.discoverMailDomain(v.domain.trim()));
    if (r) (setV({ ...v, ...r, domain: v.domain }), setFound(r.provider ? t("Mail is hosted at {provider}: filled in their servers.").replace("{provider}", r.provider) : r.found ? t("Found in the domain's DNS records.") : t("Not published in DNS: filled in the usual mail.<domain> servers; check them with your provider.")));
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = await run(() => (id ? api.updateMailDomain(id, v) : api.addMailDomain(v)));
    if (r) (notify(t("Mail servers saved")), onSaved());
  };
  return (
    <Drawer title={id ? tf("Mail servers for {domain}", { domain: initial.domain }) : t("Add domain")} onClose={onClose}>
      <form onSubmit={submit}>
        <Field label={t("Domain")} hint={t("The part after @, e.g. agerasystems.eu")}>
          <div className="inline-field"><input required value={v.domain} onChange={(e) => set('domain', e.target.value)} /><button type="button" className="secondary" disabled={busy || !v.domain.includes('.')} onClick={() => void discover()}>{t("Find servers")}</button></div>
        </Field>
        {found && <p className="muted small">{found}</p>}
        <Field label={t("Incoming server (IMAP)")}><input required value={v.imapHost} onChange={(e) => set('imapHost', e.target.value)} /></Field>
        <div className="form-row">
          <Field label={t("Port")}><input type="number" required min={1} max={65535} value={v.imapPort} onChange={(e) => set('imapPort', Number(e.target.value))} /></Field>
          <Field label={t("Security")}><Security value={v.imapSecurity} onChange={(x) => set('imapSecurity', x)} /></Field>
        </div>
        <Field label={t("Outgoing server (SMTP)")}><input required value={v.smtpHost} onChange={(e) => set('smtpHost', e.target.value)} /></Field>
        <div className="form-row">
          <Field label={t("Port")}><input type="number" required min={1} max={65535} value={v.smtpPort} onChange={(e) => set('smtpPort', Number(e.target.value))} /></Field>
          <Field label={t("Security")}><Security value={v.smtpSecurity} onChange={(x) => set('smtpSecurity', x)} /></Field>
        </div>
        <label className="check-row"><input type="checkbox" checked={v.allowSelfSigned} onChange={(e) => set('allowSelfSigned', e.target.checked)} /> {t("Accept a self-signed certificate (own or test server only)")}</label>
        <ErrorText error={error} />
        <div className="form-actions">
          <button type="button" className="secondary" onClick={onClose}>{t("Cancel")}</button>
          <button className="primary" disabled={busy}>{t("Save")}</button>
        </div>
      </form>
    </Drawer>
  );
}

function RuleDrawer({ initial, onClose, onSaved }: { initial: MailRule | MailRuleInput; onClose: () => void; onSaved: () => void }) {
  const id = 'id' in initial ? initial.id : null;
  const [v, setV] = useState<MailRuleInput>({ name: initial.name, kind: initial.kind, phrases: initial.phrases, amountOver: initial.amountOver, action: initial.action, jobRoles: initial.jobRoles, active: initial.active });
  const [phrases, setPhrases] = useState(initial.phrases.join('\n'));
  const { notify } = useShell();
  const { busy, error, run } = useAction();
  const set = <K extends keyof MailRuleInput>(k: K, value: MailRuleInput[K]) => setV({ ...v, [k]: value });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = { ...v, phrases: phrases.split('\n').map((p) => p.trim()).filter(Boolean) };
    const r = await run(() => (id ? api.updateMailRule(id, body) : api.addMailRule(body)));
    if (r) (notify(t("Rule saved")), onSaved());
  };
  return (
    <Drawer title={id ? t("Edit rule") : t("Add rule")} onClose={onClose}>
      <form onSubmit={submit}>
        <Field label={t("Name")} hint={t("Shown to the sender, e.g. “Discounts above € 10.000”")}><input required maxLength={150} value={v.name} onChange={(e) => set('name', e.target.value)} /></Field>
        <Field label={t("Checks for")}>
          <select value={v.kind} onChange={(e) => set('kind', e.target.value as MailRule['kind'])}>
            {(Object.keys(RULE_KIND) as MailRule['kind'][]).map((k) => <option key={k} value={k}>{RULE_KIND[k]()}</option>)}
          </select>
        </Field>
        {v.kind === 'phrase' && <Field label={t("Words or phrases, one per line")} hint={t("Not case-sensitive, e.g. guarantee, free of charge, exclusive")}><textarea required rows={5} value={phrases} onChange={(e) => setPhrases(e.target.value)} /></Field>}
        {v.kind === 'amount' && <Field label={t("Amount above (€)")} hint={t("Any amount in the subject or text above this, e.g. € 12.500 or 12500 EUR")}><input type="number" required min={0} value={v.amountOver ?? ''} onChange={(e) => set('amountOver', e.target.value === '' ? null : Number(e.target.value))} /></Field>}
        <Field label={t("Action")}>
          <select value={v.action} onChange={(e) => set('action', e.target.value as MailRule['action'])}>
            <option value="warn">{t("Warn the sender (orange)")}</option>
            <option value="hold">{t("Hold for approval by a manager (red)")}</option>
          </select>
        </Field>
        <fieldset>
          <legend>{t("Applies to")}</legend>
          <p className="muted small">{t("None ticked = everyone")}</p>
          {ROLES.map((r) => (
            <label key={r.id} className="check-row"><input type="checkbox" checked={v.jobRoles.includes(r.id)} onChange={(e) => set('jobRoles', e.target.checked ? [...v.jobRoles, r.id] : v.jobRoles.filter((x) => x !== r.id))} /> {r.label}</label>
          ))}
        </fieldset>
        <label className="check-row"><input type="checkbox" checked={v.active} onChange={(e) => set('active', e.target.checked)} /> {t("Rule is on")}</label>
        <ErrorText error={error} />
        <div className="form-actions">
          <button type="button" className="secondary" onClick={onClose}>{t("Cancel")}</button>
          <button className="primary" disabled={busy}>{t("Save")}</button>
        </div>
      </form>
    </Drawer>
  );
}


/** A mail action: with a connected mailbox it opens Agera's compose (through the outbox); otherwise the e-mail program. */
export function MailAction({ initial, mailto, className, children }: { initial: Partial<OutgoingMail>; mailto: string; className?: string; children: ReactNode }) {
  const box = useMyMailbox();
  const [open, setOpen] = useState(false);
  if (!box.connected) return <a className={className ?? 'button-link'} href={mailto} title={t("Opens your e-mail program. Connect your mailbox under Preferences › My mailbox to send from Agera.")}>{children}</a>;
  return (
    <>
      <button type="button" className={className ?? 'link-button'} onClick={() => setOpen(true)}>{children}</button>
      {open && <ComposeDrawer initial={initial} onClose={() => setOpen(false)} onDone={() => setOpen(false)} />}
    </>
  );
}
