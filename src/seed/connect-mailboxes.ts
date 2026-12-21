/**
 * Connects real mailboxes to a Workspace from a JSON file on stdin, the same way HQ does in E-mail accounts:
 * each login is tested against the servers first, the password is stored encrypted (MAIL_SECRET_KEY) and never printed.
 * Mailboxes with an `owner` (sign-in e-mail of a colleague) are personal; others are shared with `members`.
 *
 * Usage: node dist/seed/connect-mailboxes.js < mailboxes.json
 * { "workspace": "agera",
 *   "domain": { "domain": "example.eu", "imapHost": "imap.example.eu", "imapPort": 993, "imapSecurity": "tls",
 *               "smtpHost": "smtp.example.eu", "smtpPort": 465, "smtpSecurity": "tls" },
 *   "mailboxes": [ { "address": "a@example.eu", "password": "…", "displayName": "A", "owner": "a@example.eu" },
 *                  { "address": "finance@example.eu", "password": "…", "members": ["a@example.eu"] } ] }
 */
import pg from 'pg';
import { encryptSecret } from '../modules/mail/mail-crypto.js';
import { testLogin, type ServerSettings } from '../modules/mail/mail-transport.js';

interface Config {
  workspace: string;
  domain: { domain: string; imapHost: string; imapPort: number; imapSecurity: 'tls' | 'starttls'; smtpHost: string; smtpPort: number; smtpSecurity: 'tls' | 'starttls' };
  mailboxes: { address: string; password: string; displayName?: string; owner?: string; members?: string[] }[];
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function main(): Promise<void> {
  const cfg = JSON.parse(await readStdin()) as Config;
  const d = cfg.domain;
  const settings: ServerSettings = { ...d, allowSelfSigned: false };
  const db = new pg.Client({
    host: process.env.DB_HOST ?? 'postgres', port: Number(process.env.DB_PORT ?? 5432),
    user: process.env.SEED_DB_USER ?? process.env.POSTGRES_USER, password: process.env.SEED_DB_PASSWORD ?? process.env.POSTGRES_PASSWORD,
    database: process.env.DB_NAME ?? process.env.POSTGRES_DB,
  });
  await db.connect();
  try {
    const tenant = (await db.query('SELECT id FROM tenants WHERE name = $1', [cfg.workspace])).rows[0] as { id: string } | undefined;
    if (!tenant) throw new Error(`Workspace ${cfg.workspace} does not exist`);
    const t = tenant.id;
    const userId = async (email: string): Promise<string> => {
      const u = (await db.query('SELECT id FROM users WHERE tenant_id = $1 AND lower(email) = lower($2) AND is_active', [t, email])).rows[0];
      if (!u) throw new Error(`No active colleague ${email} in ${cfg.workspace}`);
      return u.id as string;
    };
    const domain = (await db.query(
      `INSERT INTO mail_domains (tenant_id, domain, imap_host, imap_port, imap_security, smtp_host, smtp_port, smtp_security, allow_self_signed)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, false)
       ON CONFLICT (tenant_id, domain) DO UPDATE SET imap_host = EXCLUDED.imap_host, imap_port = EXCLUDED.imap_port, imap_security = EXCLUDED.imap_security,
         smtp_host = EXCLUDED.smtp_host, smtp_port = EXCLUDED.smtp_port, smtp_security = EXCLUDED.smtp_security
       RETURNING id`,
      [t, d.domain.toLowerCase(), d.imapHost, d.imapPort, d.imapSecurity, d.smtpHost, d.smtpPort, d.smtpSecurity],
    )).rows[0].id as string;
    const days = ((await db.query('SELECT mail_sync_days FROM tenant_settings WHERE tenant_id = $1', [t])).rows[0]?.mail_sync_days as number | undefined) ?? 90;
    let failed = 0;
    for (const mb of cfg.mailboxes) {
      const address = mb.address.toLowerCase();
      const result = await testLogin(settings, { username: address, password: mb.password });
      if (result.imap || result.smtp) {
        failed++;
        console.log(`${address}: NOT connected (${[result.imap && `IMAP: ${result.imap}`, result.smtp && `SMTP: ${result.smtp}`].filter(Boolean).join('; ')})`);
        continue;
      }
      const owner = mb.owner ? await userId(mb.owner) : null;
      const members = owner ? [] : await Promise.all((mb.members ?? []).map(userId));
      await db.query('BEGIN');
      const id = (await db.query(
        `INSERT INTO mailboxes (tenant_id, kind, owner_id, domain_id, address, display_name, username, secret, sync_days, status)
         VALUES ($1, $2, $3, $4, $5, $6, $5, $7, $8, 'connected')
         ON CONFLICT (tenant_id, address) DO UPDATE SET kind = EXCLUDED.kind, owner_id = EXCLUDED.owner_id, domain_id = EXCLUDED.domain_id,
           display_name = EXCLUDED.display_name, username = EXCLUDED.username, secret = EXCLUDED.secret, status = 'connected', last_error = NULL
         RETURNING id`,
        [t, owner ? 'personal' : 'shared', owner, domain, address, mb.displayName ?? null, encryptSecret(mb.password), days],
      )).rows[0].id as string;
      await db.query('DELETE FROM mailbox_members WHERE mailbox_id = $1', [id]);
      if (members.length) await db.query('INSERT INTO mailbox_members (tenant_id, mailbox_id, user_id) SELECT $1, $2, unnest($3::uuid[])', [t, id, members]);
      await db.query('COMMIT');
      console.log(`${address}: connected (${owner ? `personal, ${mb.owner}` : `shared with ${(mb.members ?? []).join(', ') || 'nobody yet'}`})`);
    }
    if (failed) process.exitCode = 1;
  } finally {
    await db.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
