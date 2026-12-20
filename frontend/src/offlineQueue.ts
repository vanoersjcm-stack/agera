import { useEffect, useState } from 'react';
import { api, ApiError } from './api';
import { owner, QUEUE, sameOwner, tx, type Owner } from './offlineDb';

/**
 * Offline queue for store visit reports and photos (RetailPower field work in low-connectivity stores).
 * Entries live in IndexedDB (photos as Blobs) with the user and organisation that saved them, and are sent to the
 * normal endpoints once the device is back online and that same user is signed in.
 * Nothing is ever dropped silently: an entry the server refuses is kept as "needs attention" until the user retries,
 * saves a copy or discards it.
 */
export type EntryStatus = 'queued' | 'needs_attention';
interface Meta extends Partial<Owner> {
  id?: number;
  visitId: string;
  storeId: string;
  /** Shown in the queue, e.g. store name and visit date. */
  label?: string;
  status?: EntryStatus;
  attempts?: number;
  lastError?: string | null;
  queuedAt?: number;
}
export type Entry =
  | (Meta & { kind: 'report'; body: { summary: string; auditData: Record<string, unknown> } })
  | (Meta & { kind: 'photo'; blob: Blob; name: string; type: string });

const EVENT = 'agera:offline-queue';
const changed = () => window.dispatchEvent(new Event(EVENT));
const all = async () => (await tx<Entry[]>(QUEUE, 'readonly', (s) => s.getAll() as IDBRequest<Entry[]>)) ?? [];
const put = (e: Entry) => tx(QUEUE, 'readwrite', (s) => void s.put(e));

/** True when a request failed because there is no connection (rather than a server-side refusal). */
export function isOffline(error?: unknown): boolean {
  return !navigator.onLine || error instanceof TypeError || (error instanceof ApiError && error.status === 0);
}

/** Temporary problems are retried automatically; anything else needs the user's decision. */
function temporary(error: unknown): boolean {
  if (isOffline(error)) return true;
  return error instanceof ApiError && (error.status >= 500 || error.status === 408 || error.status === 429);
}

function stamp(): Owner {
  const o = owner();
  if (!o) throw new Error('Agera does not know who is signed in on this device yet; try again in a moment.');
  return o;
}

/** Queues a report; a newer report for the same visit replaces the queued one. */
export async function queueReport(visitId: string, storeId: string, body: { summary: string; auditData: Record<string, unknown> }, label?: string) {
  const o = stamp();
  const stale = (await all()).filter((e) => e.kind === 'report' && e.visitId === visitId && sameOwner(e, o));
  await tx(QUEUE, 'readwrite', (s) => {
    for (const e of stale) s.delete(e.id!);
    s.add({ kind: 'report', visitId, storeId, body, label, ...o, status: 'queued', attempts: 0, lastError: null, queuedAt: Date.now() } satisfies Entry);
  });
  changed();
}

export async function queuePhoto(visitId: string, storeId: string, file: File, label?: string) {
  const o = stamp();
  await tx(QUEUE, 'readwrite', (s) => void s.add({ kind: 'photo', visitId, storeId, blob: file, name: file.name, type: file.type, label, ...o, status: 'queued', attempts: 0, lastError: null, queuedAt: Date.now() } satisfies Entry));
  changed();
}

/** The current user's entries (other users' entries on a shared device are never shown or sent). */
export async function myEntries(): Promise<Entry[]> {
  const o = owner();
  return (await all()).filter((e) => sameOwner(e, o));
}

/** Entries saved before entries carried an owner: shown to whoever is signed in, sent only when they confirm. */
export async function unclaimedEntries(): Promise<Entry[]> {
  return (await all()).filter((e) => !e.userId || !e.tenantId);
}

let flushing: Promise<number> | null = null;

/** Sends the signed-in user's queued entries in order. Returns the number sent. */
export function flushQueue(): Promise<number> {
  if (flushing) return flushing;
  flushing = (async () => {
    let sent = 0;
    if (!owner()) return 0;
    for (const e of await myEntries()) {
      if (!navigator.onLine) break;
      if ((e.status ?? 'queued') !== 'queued') continue;
      try {
        await send(e);
        sent++;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (temporary(error)) {
          await put({ ...e, attempts: (e.attempts ?? 0) + 1, lastError: message });
          changed();
          break;
        }
        // Refused (e.g. visit completed meanwhile, signed out, no longer assigned): keep it for the user to decide.
        await put({ ...e, status: 'needs_attention', attempts: (e.attempts ?? 0) + 1, lastError: error instanceof ApiError && error.status === 401 ? 'Your session expired: sign in again, then choose Try again.' : message });
        changed();
      }
    }
    if (sent) changed();
    return sent;
  })().finally(() => (flushing = null));
  return flushing;
}

async function send(e: Entry): Promise<void> {
  if (e.kind === 'report') await api.saveVisitReport(e.visitId, e.body);
  else await api.uploadVisitPhoto(e.visitId, new File([e.blob], e.name, { type: e.type }));
  await tx(QUEUE, 'readwrite', (s) => void s.delete(e.id!));
}

/** Sends one entry now, as the signed-in user (also used to claim an entry saved before owners were recorded). */
export async function retryEntry(e: Entry): Promise<void> {
  const o = stamp();
  try {
    await send({ ...e, ...o });
  } catch (error) {
    await put({ ...e, ...o, status: temporary(error) ? 'queued' : 'needs_attention', attempts: (e.attempts ?? 0) + 1, lastError: error instanceof Error ? error.message : String(error) });
    throw error;
  } finally {
    changed();
  }
}

export async function discardEntry(e: Entry): Promise<void> {
  await tx(QUEUE, 'readwrite', (s) => void s.delete(e.id!));
  changed();
}

/** Downloads the entry (report as a text file, photo as the image) so nothing is lost when it is discarded. */
export function saveCopy(e: Entry): void {
  const blob = e.kind === 'photo' ? e.blob : new Blob([JSON.stringify({ visitId: e.visitId, storeId: e.storeId, ...e.body }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = e.kind === 'photo' ? e.name : `visit-report-${e.visitId.slice(0, 8)}.json`;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Auto-sync: on reconnect, at start-up and every minute while online (temporary errors are retried). */
export function startOfflineSync(onSynced?: (sent: number) => void): () => void {
  const run = () => void flushQueue().then((n) => n > 0 && onSynced?.(n), () => undefined);
  window.addEventListener('online', run);
  const timer = window.setInterval(() => navigator.onLine && run(), 60000);
  if (navigator.onLine) run();
  return () => (window.removeEventListener('online', run), window.clearInterval(timer));
}

export interface QueueState {
  queued: number;
  attention: number;
  entries: Entry[];
  unclaimed: Entry[];
}

/** The signed-in user's queue, kept current. */
export function useOfflineQueue(): QueueState {
  const [state, setState] = useState<QueueState>({ queued: 0, attention: 0, entries: [], unclaimed: [] });
  useEffect(() => {
    const load = () =>
      void Promise.all([myEntries(), unclaimedEntries()]).then(
        ([entries, unclaimed]) => setState({ entries, unclaimed, queued: entries.filter((e) => (e.status ?? 'queued') === 'queued').length, attention: entries.filter((e) => e.status === 'needs_attention').length + unclaimed.length }),
        () => undefined,
      );
    load();
    window.addEventListener(EVENT, load);
    window.addEventListener('online', load);
    window.addEventListener('offline', load);
    return () => (window.removeEventListener(EVENT, load), window.removeEventListener('online', load), window.removeEventListener('offline', load));
  }, []);
  return state;
}
