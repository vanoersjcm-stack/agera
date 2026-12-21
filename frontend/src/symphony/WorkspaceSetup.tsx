/** Symphony › Workspace setup: sector preset, optional modules, the billable hours & travel rule and e-mail (HQ). */
import { type FormEvent, useEffect, useState } from 'react';
import { api, type OpenDealStage, type OptionalModule, type SectorPreset, type WorkspaceSettings } from '../api';
import { formatDateTime } from '../labels';
import { DEAL_STAGE } from '../vanguard/Pipeline';
import { ViewFrame } from '../Layout';
import { useShell } from '../shell';
import { ErrorText, Field, Loading, useAction, useLoad } from '../ui';
import { live, t, tf } from '../i18n';
import { applyWorkspace } from '../workspace';

const RETAIL_MODULES: OptionalModule[] = ['rackjobbing', 'rma', 'apparel', 'fleet'];
const PRESET_OFF: Record<SectorPreset, OptionalModule[]> = { retail: [], b2b: RETAIL_MODULES, cleaning: [...RETAIL_MODULES, 'planograms'] };

const PRESETS: { id: SectorPreset; label: string; description: string }[] = live(() => [
  { id: 'retail', label: t("Retail"), description: t("Stores, merchandising, planograms, rackjobbing, RMA, apparel and fleet") },
  { id: 'b2b', label: t("B2B"), description: t("Business locations; rackjobbing, RMA, apparel and fleet are turned off") },
  { id: 'cleaning', label: t("Commercial cleaning"), description: t("Sites and cleaning visits; rackjobbing, RMA, apparel, fleet and planograms are turned off") },
]);

const MODULES: { id: OptionalModule; label: string }[] = live(() => [
  { id: 'rackjobbing', label: t("Rackjobbing") },
  { id: 'rma', label: t("Returns (RMA) and stock rotation") },
  { id: 'apparel', label: t("Apparel") },
  { id: 'fleet', label: t("Fleet") },
  { id: 'planograms', label: t("Planograms") },
]);

export const hoursMinutes = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;

/** Billable minutes of a sample day: 3 stops of 2 hours with 30 minutes of travel between them. */
function example(s: WorkspaceSettings): number {
  const onSite = 360;
  const travel = s.billInterStore ? 60 : 0;
  const home = (s.billHomeToFirst ? s.homeLegMinutes : 0) + (s.billLastToHome ? s.homeLegMinutes : 0);
  const lunch = s.paidLunch ? 0 : Math.min(s.lunchMinutes, onSite + travel);
  return onSite + travel + home - lunch;
}

export function WorkspaceSetupView() {
  useEffect(() => {
    const section = new URLSearchParams(location.hash.split('?')[1] ?? '').get('section');
    if (!section) return;
    let tries = 0;
    const timer = setInterval(() => {
      const el = document.getElementById(section);
      if (el || ++tries > 20) { clearInterval(timer); el?.scrollIntoView({ block: 'start' }); }
    }, 250);
    return () => clearInterval(timer);
  }, []);
  const settings = useLoad(() => api.workspaceSettings());
  return (
    <ViewFrame title={t("Workspace setup")} subtitle={t("One app for every sector: choose the preset, the modules and how billable hours are counted")}
      crumbs={[{ label: t("Symphony"), href: '#/symphony' }, { label: t("Workspace setup") }]}>
      {settings.data ? <SetupForm initial={settings.data} /> : <Loading error={settings.error} />}
      <section className="card-panel" id="email">
        <h2>{t("E-mail")}</h2>
        <p className="muted">{t("Mail servers, every person's mailbox, shared mailboxes and the checks on outgoing mail are managed by HQ in Governance & admin › E-mail accounts.")}</p>
        <a className="button-link secondary" href="#/symphony/email-accounts">{t("Open E-mail accounts")}</a>
      </section>
    </ViewFrame>
  );
}

const WIN_STAGES: OpenDealStage[] = ['lead_ingest', 'proposal', 'proposal_sent', 'contract_negotiation'];

function SetupForm({ initial }: { initial: WorkspaceSettings }) {
  const [s, setS] = useState(initial);
  const { notify } = useShell();
  const { busy, error, run } = useAction();
  const set = <K extends keyof WorkspaceSettings>(key: K, value: WorkspaceSettings[K]) => setS({ ...s, [key]: value });
  const preset = (id: SectorPreset) => setS({ ...s, sectorPreset: id, disabledModules: [...PRESET_OFF[id]] });
  const toggle = (m: OptionalModule, on: boolean) => set('disabledModules', on ? s.disabledModules.filter((x) => x !== m) : [...s.disabledModules, m]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const { updatedAt: _ignored, ...body } = s;
    const saved = await run(() => api.updateWorkspaceSettings(body));
    if (saved) {
      applyWorkspace(saved);
      notify(t("Workspace setup saved"));
      window.setTimeout(() => window.location.reload(), 700);
    }
  };
  return (
    <form onSubmit={submit}>
      <section className="card-panel">
        <h2>{t("Sector preset")}</h2>
        {PRESETS.map((p) => (
          <label key={p.id} className="check-row">
            <input type="radio" name="sectorPreset" checked={s.sectorPreset === p.id} onChange={() => preset(p.id)} /> <strong>{p.label}</strong> <span className="muted">{p.description}</span>
          </label>
        ))}
        <p className="muted">{t("The preset also changes names in the menus, e.g. “Sites” instead of “Stores” for commercial cleaning.")}</p>
      </section>
      <section className="card-panel">
        <h2>{t("Modules")}</h2>
        {MODULES.map((m) => (
          <label key={m.id} className="check-row">
            <input type="checkbox" checked={!s.disabledModules.includes(m.id)} onChange={(e) => toggle(m.id, e.target.checked)} /> {m.label}
          </label>
        ))}
        <p className="muted">{t("A module that is off disappears from the menu and refuses changes. Existing records stay readable.")}</p>
      </section>
      <section className="card-panel">
        <h2>{t("Billable hours & travel rule")}</h2>
        <label className="check-row"><input type="checkbox" checked={s.billHomeToFirst} onChange={(e) => set('billHomeToFirst', e.target.checked)} /> {t("Home → first store")}</label>
        <label className="check-row"><input type="checkbox" checked={s.billInterStore} onChange={(e) => set('billInterStore', e.target.checked)} /> {t("Travel between stores")}</label>
        <label className="check-row"><input type="checkbox" checked={s.billLastToHome} onChange={(e) => set('billLastToHome', e.target.checked)} /> {t("Last store → home")}</label>
        <Field label={t("Minutes per home leg")}>
          <input type="number" min={0} max={240} required value={s.homeLegMinutes} onChange={(e) => set('homeLegMinutes', Number(e.target.value))} />
        </Field>
        <label className="check-row"><input type="checkbox" checked={s.paidLunch} onChange={(e) => set('paidLunch', e.target.checked)} /> {t("Lunch hour is paid")}</label>
        {!s.paidLunch && (
          <Field label={t("Unpaid lunch break (minutes)")} hint={t("Deducted on working days of 5 hours or more")}>
            <input type="number" min={0} max={120} required value={s.lunchMinutes} onChange={(e) => set('lunchMinutes', Number(e.target.value))} />
          </Field>
        )}
        <p className="muted">{tf("Example: 3 stops of 2 hours with 30 minutes between them → {billable} billable.", { billable: hoursMinutes(example(s)) })}</p>
        <p className="muted">{t("Segregation of duties: nobody can sign off their own hours; another coordinator approves them under RetailPower › Validated hours.")}</p>
      </section>
      <section className="card-panel">
        <h2>{t("Agenda capacity")}</h2>
        <Field label={t("Round stops per rep per day (model A)")}>
          <input type="number" min={1} max={30} required value={s.roundCapacity} onChange={(e) => set('roundCapacity', Number(e.target.value))} />
        </Field>
        <Field label={t("Dedicated visits per rep per day (model B)")}>
          <input type="number" min={1} max={10} required value={s.dedicatedCapacity} onChange={(e) => set('dedicatedCapacity', Number(e.target.value))} />
        </Field>
        <p className="muted">{t("The Field agenda warns when a rep's day has more than this.")}</p>
      </section>
      <section className="card-panel">
        <h2>{t("Deal win chance per stage")}</h2>
        {WIN_STAGES.map((st) => (
          <Field key={st} label={`${DEAL_STAGE[st]} (%)`}>
            <input type="number" min={0} max={100} required value={s.winChances[st]} onChange={(e) => set('winChances', { ...s.winChances, [st]: Number(e.target.value) })} />
          </Field>
        ))}
        <p className="muted">{t("Used for the weighted pipeline in Symphony › Prognosis. Won deals count 100%; the weighted pipeline is never added to planned sales or actuals.")}</p>
      </section>
      {s.updatedAt && <p className="muted">{tf("Last changed {date}", { date: formatDateTime(s.updatedAt) })}</p>}
      <ErrorText error={error} />
      <div className="form-actions start"><button type="submit" className="primary" disabled={busy}>{t("Save")}</button></div>
    </form>
  );
}
