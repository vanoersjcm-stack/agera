import { api, type Visit } from './api';
import { cacheGet, cachePut } from './offlineDb';

/** What offline field mode shows: the user's upcoming visits with their store, saved on the device. */
export interface AssignedVisit {
  visit: Visit;
  storeName: string;
  storeCity: string | null;
}
const ASSIGNED = 'offline:assigned-visits';

/**
 * Saves a field rep's visits from yesterday to two weeks ahead (planned or in progress) on the device, with each
 * visit's summary and checklist, so they can be opened and reported on without a connection.
 */
export async function prefetchAssignedVisits(): Promise<number> {
  const from = Date.now() - 86400000;
  const to = Date.now() + 14 * 86400000;
  const me = await api.me();
  const [visits, stores] = await Promise.all([
    api.visits(undefined, undefined, { fieldRepId: me.id, from: new Date(from).toISOString(), to: new Date(to).toISOString() }),
    api.stores(),
  ]);
  const mine = visits.items
    .filter((v) => v.fieldRepId === me.id && (v.status === 'PLANNED' || v.status === 'IN_PROGRESS'))
    .filter((v) => {
      const at = new Date(v.visitDate).getTime();
      return at >= from && at <= to;
    })
    .sort((a, b) => a.visitDate.localeCompare(b.visitDate))
    .slice(0, 25);
  for (const v of mine) await Promise.all([api.visitSummary(v.id), api.visitContext(v.id)]).catch(() => undefined);
  const byId = new Map(stores.items.map((s) => [s.id, s]));
  await cachePut(ASSIGNED, mine.map((visit) => ({ visit, storeName: byId.get(visit.storeId)?.name ?? '—', storeCity: byId.get(visit.storeId)?.city ?? null })) satisfies AssignedVisit[]);
  return mine.length;
}

export async function assignedVisits(): Promise<{ visits: AssignedVisit[]; savedAt: number } | null> {
  const hit = await cacheGet<AssignedVisit[]>(ASSIGNED);
  return hit ? { visits: hit.data, savedAt: hit.savedAt } : null;
}
