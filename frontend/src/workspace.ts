/** Workspace setup: sector preset (names) and optional modules, cached so the menu is right before the settings load. */
import type { OptionalModule, SectorPreset, WorkspaceSettings } from './api';
import { setLabelPreset } from './i18n';

type Workspace = Pick<WorkspaceSettings, 'sectorPreset' | 'disabledModules'>;
const KEY = 'agera.workspace';

const B2B: Record<string, string> = {
  Stores: 'Locations', Store: 'Location', '+ New store': '+ New location', 'All stores': 'All locations', 'Store visits': 'Location visits',
  'Store visit': 'Location visit', 'Crew directory': 'Team directory', 'Store name': 'Location name', 'Store code': 'Location code', 'Choose a store…': 'Choose a location…',
};
const CLEANING: Record<string, string> = {
  Stores: 'Sites', Store: 'Site', '+ New store': '+ New site', 'All stores': 'All sites', 'Store visits': 'Cleaning visits', 'Store visit': 'Cleaning visit',
  'Crew directory': 'Cleaning crew', 'Store name': 'Site name', 'Store code': 'Site code', 'Choose a store…': 'Choose a site…', 'Field agenda': 'Cleaning schedule',
};
const LABELS: Record<SectorPreset, Record<string, string>> = { retail: {}, b2b: B2B, cleaning: CLEANING };

/** Menu pages of optional modules; a page is hidden when all of its modules are off. */
const PAGE_MODULES: Record<string, OptionalModule[]> = {
  '/retailpower/rackjobbing': ['rackjobbing', 'rma'],
  '/retailpower/fleet': ['fleet', 'apparel'],
  '/retailpower/planograms': ['planograms'],
};

function cached(): Workspace {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Workspace | null;
    if (v && LABELS[v.sectorPreset] && Array.isArray(v.disabledModules)) return v;
  } catch { /* no cached setup */ }
  return { sectorPreset: 'retail', disabledModules: [] };
}

let current = cached();
setLabelPreset(LABELS[current.sectorPreset]);

export function moduleOn(module: OptionalModule): boolean {
  return !current.disabledModules.includes(module);
}

export function pageOff(path: string): boolean {
  const modules = PAGE_MODULES[path];
  return !!modules && modules.every((m) => !moduleOn(m));
}

/** Applies the organisation's setup; true when it differs from what the screens were showing. */
export function applyWorkspace(settings: Workspace): boolean {
  const next: Workspace = { sectorPreset: settings.sectorPreset, disabledModules: [...settings.disabledModules] };
  const changed = JSON.stringify(next) !== JSON.stringify(current);
  current = next;
  setLabelPreset(LABELS[next.sectorPreset] ?? {});
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* private mode */ }
  return changed;
}
