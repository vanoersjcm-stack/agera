import { useEffect, useState } from 'react';
import type { UserContext } from './context';
import { t, live } from './i18n';
import { useRoute } from './router';

const KEY = 'agera.guided';
const EVENT = 'agera-guided';

export function guidedOn(): boolean {
  return localStorage.getItem(KEY) === '1';
}

export function useGuided(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(guidedOn);
  useEffect(() => {
    const sync = () => setOn(guidedOn());
    window.addEventListener(EVENT, sync);
    return () => window.removeEventListener(EVENT, sync);
  }, []);
  return [on, (next) => { localStorage.setItem(KEY, next ? '1' : '0'); window.dispatchEvent(new Event(EVENT)); }];
}

type Tip = { all?: string; [role: string]: string | undefined };

/** Static help per screen (max three lines), optionally different per job role. No AI, nothing leaves the browser. */
const TIPS: Record<string, Tip> = live(() => ({
  '/symphony': { all: t("Overview of your organisation: open items, approvals and alerts. Use the left menu for each area; + New (top right) creates any record.") },
  '/symphony/agenda': { all: t("Double-click a day to plan an agenda item (not in the past). Use “Find a time” to see when invitees and rooms are free. Leave and rooms have their own tabs.") },
  '/symphony/approvals': { all: t("Everything waiting for a decision. Open an item to approve or reject it; rejecting needs a reason. Approved items move on automatically.") },
  '/symphony/activity': { all: t("Every change, newest first, sealed so it can't be altered. Click the record name to open it. “Check chain” proves nothing was changed afterwards.") },
  '/symphony/retention': { all: t("How long each kind of record is kept and how personal data is erased afterwards. Changes apply to records archived from now on.") },
  '/symphony/integrations': { all: t("Green: built into Agera and working. Grey “Not connected”: needs credentials from your administrator before it can work.") },
  '/nexus': { all: t("Nexus is where you work with clients: client rooms, deals, agreements, plans and documents. Pick a client in the top bar to filter every list.") },
  '/nexus/clients': { all: t("All clients. Open one for its master data, contacts, rooms and deals. Use + New › Client to add one."), HQ_ADMIN: t("You can read all clients here; account managers maintain them.") },
  '/nexus/client-rooms': { all: t("A client room is the shared space with one client: documents, action plan and activity. The client sees only rooms you share with them.") },
  '/nexus/deals': { all: t("All deals with their stage. Click a stage in a deal’s workflow bar to move it forward, or open the board view to drag deals.") },
  '/nexus/pipeline': { all: t("Drag deals between stages or use the arrows. The header of each column shows the number of deals and their total value.") },
  '/symphony/pipeline': { all: t("Drag deals between stages or use the arrows. The header of each column shows the number of deals and their total value.") },
  '/nexus/price-lists': { all: t("Client price lists on top of the catalogue. Import a list from Excel with “Import”; download the template first so the columns match.") },
  '/symphony/price-lists': { all: t("Client price lists on top of the catalogue. Import a list from Excel with “Import”; download the template first so the columns match.") },
  '/symphony/issues': { all: t("Issues with an owner and a severity. Assign each issue to a person; they get a notification and see it in their workflow.") },
  '/retailpower': { all: t("RetailPower: store visits, field work and operations. Start with Store visits to plan or record work in a store.") },
  '/retailpower/store-visits': { all: t("Plan a visit with + New, start it in the store, save the report with a compliance result, then complete it."), FIELD_REPRESENTATIVE: t("Your visits for today are on top. Open one, press “Start visit”, fill in the report and complete it.") },
  '/retailpower/stores': { all: t("All stores per client. Open a store for its visits; in a store, click its name in the breadcrumb to jump to another store of the same chain.") },
  '/retailpower/hours': { all: t("Clocked hours waiting for sign-off. Approve or reject each one; rejected hours need a reason and go back to the person.") },
  '/retailpower/rackjobbing': { all: t("Rackjobbing checklists, returns (RMA) and stock claims. Each row shows its workflow; click the next step to move it on.") },
}));

export function GuidedToggle() {
  const [on, set] = useGuided();
  return (
    <button type="button" className={`topbar-tool guided-toggle has-tip${on ? ' on' : ''}`} aria-pressed={on} data-tip={t("Show short help on every screen")} onClick={() => set(!on)}>
      {on ? t("Guided Mode: ON") : t("Guided Mode: OFF")}
    </button>
  );
}

export function GuidedCallout({ user }: { user: UserContext }) {
  const [on] = useGuided();
  const route = useRoute();
  if (!on) return null;
  const parts = route.segments.slice(0, 2);
  const tip = TIPS[`/${parts.join('/')}`] ?? (route.segments.length > 2 ? undefined : TIPS[`/${parts[0] ?? ''}`]);
  const text = tip && ((user.jobRole && tip[user.jobRole]) || tip.all);
  if (!text) return null;
  return <p className="guided-callout" role="note"><strong>{t("Guided Mode")}</strong> {text}</p>;
}
