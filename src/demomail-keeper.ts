import { mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImapFlow } from 'imapflow';

/**
 * Keeps the test mail of the internal demo mail server (GreenMail, which holds mail in memory) across restarts.
 * Every minute it copies every mailbox over IMAP into DEMOMAIL_SNAPSHOT_DIR as <address>/<folder>/<n>.eml with the
 * read/answered flags and dates, swapped in atomically through a "current" link. A marker mailbox tells a restarted,
 * empty server from a running one: then the last snapshot is put back over IMAP first (the server accepts any password),
 * and only after that are new snapshots taken, so an empty server never overwrites the kept mail.
 */
const api = process.env.DEMOMAIL_API ?? 'http://demomail:8080';
const host = process.env.DEMOMAIL_HOST ?? 'demomail';
const port = Number(process.env.DEMOMAIL_IMAP_PORT ?? 3993);
const dir = process.env.DEMOMAIL_SNAPSHOT_DIR ?? '/snapshot';
const everyMs = Number(process.env.DEMOMAIL_SNAPSHOT_SECONDS ?? 60) * 1000;
const MARKER = 'snapshot-marker@demomail.internal';

const log = (msg: string) => console.log(`${new Date().toISOString()} demomail-keeper ${msg}`);

function connect(user: string): ImapFlow {
  // GreenMail runs with authentication disabled and a self-signed certificate on the internal network only.
  return new ImapFlow({ host, port, secure: true, auth: { user, pass: 'keeper' }, tls: { rejectUnauthorized: false }, logger: false });
}

async function users(): Promise<string[]> {
  const r = await fetch(`${api}/api/user`, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`GreenMail API ${r.status}`);
  return ((await r.json()) as { email: string }[]).map((u) => u.email).sort();
}

async function deliverMarker(): Promise<void> {
  const c = connect(MARKER);
  await c.connect();
  try {
    await c.append('INBOX', `From: ${MARKER}\r\nTo: ${MARKER}\r\nSubject: Snapshot marker\r\n\r\nKeeps track of restored test mail. Do not delete.\r\n`);
  } finally {
    await c.logout();
  }
}

interface Folder { path: string; status: string }

/** Folder paths with a cheap fingerprint (message count, next UID, UID validity) per folder. */
async function folders(c: ImapFlow): Promise<Folder[]> {
  const out: Folder[] = [];
  for (const f of await c.list()) {
    if (f.flags?.has('\\Noselect')) continue;
    const s = await c.status(f.path, { messages: true, uidNext: true, uidValidity: true });
    if (!s) continue;
    out.push({ path: f.path, status: `${s.messages}/${s.uidNext}/${s.uidValidity}` });
  }
  return out;
}

interface Meta { flags: string[]; date: string | null }
const META = 'flags.json';

/** Puts the last snapshot back into a restarted (empty) server: every mailbox, folder, message, flag and date. */
async function restore(): Promise<void> {
  const from = join(dir, 'current');
  let mailboxes: string[];
  try { mailboxes = (await readdir(from, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return; }
  let messages = 0;
  for (const user of mailboxes) {
    if (user === MARKER) continue;
    const c = connect(user);
    await c.connect();
    try {
      const existing = new Set((await c.list()).map((f) => f.path));
      for (const folder of (await readdir(join(from, user), { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name)) {
        if (!existing.has(folder)) await c.mailboxCreate(folder);
        let meta: Record<string, Meta> = {};
        try { meta = JSON.parse(await readFile(join(from, user, folder, META), 'utf8')) as Record<string, Meta>; } catch { /* older snapshot */ }
        for (const file of (await readdir(join(from, user, folder))).filter((f) => f.endsWith('.eml')).sort()) {
          const m = meta[file];
          await c.append(folder, await readFile(join(from, user, folder, file)), m?.flags ?? [], m?.date ? new Date(m.date) : undefined);
          messages++;
        }
      }
    } finally {
      await c.logout();
    }
  }
  if (messages) log(`restored ${mailboxes.length - 1} mailboxes, ${messages} messages after a restart`);
}

const safe = (name: string) => name.replace(/[/\\\0]/g, '_');

let lastFingerprint = '';

async function snapshot(): Promise<void> {
  const all = await users();
  if (!all.includes(MARKER)) {
    await restore();
    await deliverMarker();
    return;
  }

  const plan: { user: string; folders: Folder[] }[] = [];
  for (const user of all) {
    const c = connect(user);
    await c.connect();
    try { plan.push({ user, folders: await folders(c) }); } finally { await c.logout(); }
  }
  const fingerprint = JSON.stringify(plan);
  if (fingerprint === lastFingerprint) return;

  const name = `snap-${Date.now()}`;
  const target = join(dir, name);
  let messages = 0;
  for (const { user, folders: list } of plan) {
    await mkdir(join(target, safe(user)), { recursive: true });
    const c = connect(user);
    await c.connect();
    try {
      for (const f of list) {
        const folderDir = join(target, safe(user), safe(f.path));
        await mkdir(folderDir, { recursive: true });
        const lock = await c.getMailboxLock(f.path, { readOnly: true });
        try {
          if (!c.mailbox || !c.mailbox.exists) continue;
          const meta: Record<string, Meta> = {};
          for await (const m of c.fetch('1:*', { uid: true, source: true, flags: true, internalDate: true })) {
            if (!m.source) continue;
            const file = `${String(m.uid).padStart(8, '0')}.eml`;
            await writeFile(join(folderDir, file), m.source);
            meta[file] = { flags: [...(m.flags ?? [])].filter((x) => x !== '\\Recent'), date: m.internalDate ? new Date(m.internalDate).toISOString() : null };
            messages++;
          }
          await writeFile(join(folderDir, META), JSON.stringify(meta));
        } finally {
          lock.release();
        }
      }
    } finally {
      await c.logout();
    }
  }
  await writeFile(join(target, '.fingerprint'), fingerprint);
  const link = join(dir, 'current.next');
  await rm(link, { force: true });
  await symlink(name, link);
  await rename(link, join(dir, 'current'));
  for (const old of await readdir(dir)) if (old.startsWith('snap-') && old !== name) await rm(join(dir, old), { recursive: true, force: true });
  lastFingerprint = fingerprint;
  log(`snapshot ${name}: ${plan.length} mailboxes, ${messages} messages`);
}

async function loop(): Promise<void> {
  try {
    await snapshot();
  } catch (e) {
    log(`snapshot failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  setTimeout(() => void loop(), everyMs);
}

void (async () => {
  await mkdir(dir, { recursive: true });
  // GreenMail needs the preload directory to exist on its first start.
  try { await readdir(join(dir, 'current')); } catch {
    await mkdir(join(dir, 'snap-empty'), { recursive: true });
    await rm(join(dir, 'current'), { force: true });
    await symlink('snap-empty', join(dir, 'current'));
  }
  log(`keeping ${host}:${port} in ${dir} every ${everyMs / 1000}s`);
  await loop();
})();
