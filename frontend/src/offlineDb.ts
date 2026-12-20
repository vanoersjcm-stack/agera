/**
 * The device's offline storage (IndexedDB): the queue of visit reports and photos waiting to be sent, and a cache of
 * the field data a user needs to work without a connection (their visits, each visit's summary and checklist).
 * Every record carries the user and organisation it belongs to, so a shared device never mixes users.
 */
const DB = 'agera-offline';
export const QUEUE = 'visit-queue';
export const CACHE = 'data-cache';

export interface Owner {
  userId: string;
  tenantId: string;
}

export interface OfflineProfile extends Owner {
  name: string;
  tenantName: string;
  savedAt: number;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(QUEUE)) db.createObjectStore(QUEUE, { keyPath: 'id', autoIncrement: true });
      if (!db.objectStoreNames.contains(CACHE)) db.createObjectStore(CACHE, { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function tx<T>(store: string, mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = work(t.objectStore(store));
    t.oncomplete = () => (db.close(), resolve(req ? req.result : undefined));
    t.onerror = () => (db.close(), reject(t.error));
  });
}

/* ---------- Who is working on this device ---------- */

const PROFILE_KEY = 'agera.offline.profile';
/** Offline field mode can be opened for this long after the last online sign-in. */
export const PROFILE_DAYS = 7;
let current: Owner | null = null;

export function setOwner(profile: OfflineProfile): void {
  current = { userId: profile.userId, tenantId: profile.tenantId };
  localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
}

/** Used by offline field mode, where there is no sign-in. */
export function adoptStoredOwner(profile: OfflineProfile): void {
  current = { userId: profile.userId, tenantId: profile.tenantId };
}

export function owner(): Owner | null {
  return current;
}

export function sameOwner(a: Partial<Owner>, b: Owner | null): boolean {
  return !!b && a.userId === b.userId && a.tenantId === b.tenantId;
}

/** The last signed-in user on this device, if it was within PROFILE_DAYS. */
export function storedProfile(): OfflineProfile | null {
  try {
    const p = JSON.parse(localStorage.getItem(PROFILE_KEY) ?? 'null') as OfflineProfile | null;
    return p && Date.now() - p.savedAt < PROFILE_DAYS * 86400000 ? p : null;
  } catch {
    return null;
  }
}

/* ---------- Cached field data ---------- */

/** Reads that are kept for offline use: visit lists, a visit's summary and its checklist/planogram context. */
const CACHEABLE = [/^\/visits(\?|$)/, /^\/visits\/[0-9a-f-]{36}\/summary$/, /^\/v1\/field\/visits\/[0-9a-f-]{36}\/context$/];

export function cacheable(path: string): boolean {
  return CACHEABLE.some((r) => r.test(path));
}

const cacheKey = (o: Owner, path: string) => `${o.tenantId}|${o.userId}|${path}`;

export async function cachePut(path: string, data: unknown): Promise<void> {
  const o = owner();
  if (!o) return;
  await tx(CACHE, 'readwrite', (s) => void s.put({ key: cacheKey(o, path), userId: o.userId, tenantId: o.tenantId, data, savedAt: Date.now() }));
}

export async function cacheGet<T>(path: string): Promise<{ data: T; savedAt: number } | null> {
  const o = owner();
  if (!o) return null;
  const hit = await tx<{ data: T; savedAt: number } | undefined>(CACHE, 'readonly', (s) => s.get(cacheKey(o, path)) as IDBRequest<{ data: T; savedAt: number } | undefined>);
  return hit ?? null;
}

/** Sign-out: forgets the profile and this user's cached data (queued reports stay until they are sent). */
export async function forgetUser(): Promise<void> {
  const o = current;
  localStorage.removeItem(PROFILE_KEY);
  current = null;
  if (!o) return;
  const rows = (await tx<{ key: string; userId: string; tenantId: string }[]>(CACHE, 'readonly', (s) => s.getAll() as IDBRequest<{ key: string; userId: string; tenantId: string }[]>)) ?? [];
  await tx(CACHE, 'readwrite', (s) => {
    for (const r of rows) if (r.userId === o.userId) s.delete(r.key);
  });
}
