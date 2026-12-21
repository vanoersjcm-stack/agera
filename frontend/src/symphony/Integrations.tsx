import { api } from '../api';
import { ViewFrame } from '../Layout';
import { useLoad } from '../ui';
import { t, tf, live } from '../i18n';

const SUITE = live(() => ({ label: t("Symphony"), href: '#/symphony' }));

interface Integration { name: string; what: string; today: string; needs: string }

/** Outside systems that are planned but not connected. Nothing here pretends to be live. */
const INTEGRATIONS: Integration[] = live(() => ([
  { name: 'ERP (SAP / Exact / AFAS)', what: t("Sync clients, credit limits, invoices and payments with your ERP as the single source of truth."), today: t("Clients, credit limits and invoices are kept in Agera itself; the ERP ID field on a client is stored for later matching."), needs: t("ERP type, API endpoint and a service account.") },
  { name: 'Receipt scanner (OCR)', what: t("Photograph receipts in the field and turn them into expense lines automatically."), today: t("Visit photos can be uploaded; there is no expense module yet."), needs: t("An EU-hosted OCR service and the expense rules.") },
  { name: 'Voice commands', what: t("Speak a visit report or a command in the field app."), today: t("Voice events can be queued through the Nexus command API but are not processed."), needs: t("An EU-hosted speech-to-text service.") },
  { name: 'Qualified e-signature (eIDAS)', what: t("Advanced or qualified signatures with a trust service provider."), today: t("Clients sign with a simple electronic signature (drawn signature, login e-mail, time and document fingerprint)."), needs: t("A trust service provider contract (e.g. a Dutch/EU QTSP) and API keys.") },
]));

/** Business e-mail: every person's own mailbox, set up per Workspace in Workspace setup › E-mail. */
function BusinessMailCard() {
  const { data, error } = useLoad(() => api.mailSettings());
  const connected = data?.mailboxes.filter((m) => m.status === 'connected').length ?? 0;
  const failing = data?.mailboxes.filter((m) => m.status === 'error').length ?? 0;
  const active = !!data && data.keyConfigured && data.domains.length > 0;
  return (
    <div className="card-panel integration">
      <div className="panel-head">
        <h2>{t("Business e-mail (IMAP/SMTP)")}</h2>
        {active ? <span className="connected">{t("Active")}</span> : <span className="not-connected">{t("Not set up")}</span>}
      </div>
      <p>{t("Everyone sends and receives from their company address, or a shared one such as finance@, inside Agera. HQ manages all mailboxes centrally; passwords are stored encrypted in this Workspace's data and are never shown again.")}</p>
      {error && <p className="muted">{t("Only HQ admins can see the e-mail setup.")}</p>}
      {data && !data.keyConfigured && <p className="callout warn">{t("Connecting mailboxes is switched off on this server: set MAIL_SECRET_KEY in .env.production.")}</p>}
      {data && (
        <>
          <p className="muted"><strong>{t("Domains:")}</strong> {data.domains.length ? data.domains.map((d) => `${d.domain} (${d.imapHost} / ${d.smtpHost})`).join(', ') : t("none yet")}</p>
          <p className="muted"><strong>{t("Mailboxes:")}</strong> {tf("{n} connected", { n: connected })}{failing > 0 && <span className="error"> · {tf("{n} with an error", { n: failing })}</span>}</p>
        </>
      )}
      <p className="muted"><strong>{t("Add or change:")}</strong> {t("HQ adds each mail domain and its servers, connects each person's mailbox and the shared mailboxes in Governance & admin › E-mail accounts, with Test. People cannot connect or change a mailbox themselves.")}</p>
      <a className="button-link secondary" href="#/symphony/email-accounts">{t("Open e-mail setup")}</a>
    </div>
  );
}

function MailRelayCard() {
  const { data, error } = useLoad(() => api.mailStatus());
  const state = !data ? null : data.connected ? 'connected' : data.configured ? 'unreachable' : 'off';
  return (
    <div className="card-panel integration">
      <div className="panel-head">
        <h2>{t("System mail (SMTP relay)")}</h2>
        {state === 'connected' ? <span className="connected">{t("Connected")}</span> : <span className="not-connected">{state === 'unreachable' ? t("Not reachable") : t("Not connected")}</span>}
      </div>
      <p>{t("A shared sender for people who have not connected their own mailbox (Agera.email, proposals, documents, mail merge). It is set once per server, not per Workspace; people with a connected mailbox always send from their own address.")}</p>
      {error && <p className="muted">{error}</p>}
      {state === 'connected' && <p className="muted"><strong>{t("Server:")}</strong> {data?.host}:{data?.port} · <strong>{t("Sender:")}</strong> {data?.from}</p>}
      {state === 'unreachable' && <p className="muted"><strong>{t("Server:")}</strong> {data?.host}:{data?.port} — {t("the server did not accept the connection or login.")} {data?.error}</p>}
      {state === 'off' && (
        <>
          <p className="muted"><strong>{t("Today:")}</strong> {t("Without it, people without a connected mailbox get their own e-mail program with the message filled in.")}</p>
          <p className="muted"><strong>{t("Needed to connect:")}</strong> {t("Your administrator fills in SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and SMTP_FROM in .env.production on the server and runs ./deploy.sh.")}</p>
        </>
      )}
    </div>
  );
}

const BUILT_IN = live(() => ([
  { name: 'Agera.email', what: t("Write and file e-mails per client inside Agera; they are sent from your own connected mailbox.") },
  { name: 'Agera.memo', what: t("Internal memos and notes, stored in Agera.") },
  { name: t("Agenda"), what: t("Agenda items, rooms, equipment and leave, fully inside Agera.") },
]));

export function IntegrationsView() {
  return (
    <ViewFrame title={t("External systems")} subtitle={t("Outside systems Agera can connect to, and whether they are connected.")} crumbs={[SUITE, { label: t("External systems") }]}>
      <h2 className="section-title">{t("Active inside Agera")}</h2>
      <div className="integration-grid">
        <BusinessMailCard />
        {BUILT_IN.map((b) => (
          <div key={b.name} className="card-panel integration">
            <div className="panel-head">
              <h2>{b.name}</h2>
              <span className="connected">{t("Active")}</span>
            </div>
            <p>{b.what}</p>
            <p className="muted">{t("Built into Agera; no outside account needed.")}</p>
          </div>
        ))}
      </div>
      <h2 className="section-title">{t("Waiting for credentials")}</h2>
      <div className="integration-grid">
        <MailRelayCard />
        {INTEGRATIONS.map((i) => (
          <div key={i.name} className="card-panel integration">
            <div className="panel-head">
              <h2>{i.name}</h2>
              <span className="not-connected">{t("Not connected")}</span>
            </div>
            <p>{i.what}</p>
            <p className="muted"><strong>{t("Today:")}</strong> {i.today}</p>
            <p className="muted"><strong>{t("Needed to connect:")}</strong> {i.needs}</p>
            <button className="secondary" disabled title={t("Ask your Agera administrator to set up this connection")}>{t("Connect (not available yet)")}</button>
          </div>
        ))}
      </div>
    </ViewFrame>
  );
}
