/**
 * Demo e-mail for Agera Demo: connects the mailboxes of a few personas to the internal demo mail server
 * (GreenMail, compose profile demo-mail), adds two example checks on outgoing mail, and lets client contacts
 * write in, so Mail, the client E-mail tab and the outbox statuses can be shown. Additive: a persona that
 * already has a mailbox is left alone, and running it again adds nothing.
 *
 * Usage: node dist/seed/demo-mail.js   (via ./deploy.sh seed-demo-mail)
 */
import { createHash, randomBytes } from 'node:crypto';
import nodemailer from 'nodemailer';
import pg from 'pg';
import { encryptSecret } from '../modules/mail/mail-crypto.js';

function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

/** Same scheme as demo-extend.ts (not imported: importing it runs that seed). */
function demoUuid(key: string): string {
  const hash = createHash('sha1').update(`agera-demo:${key}`).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const HOST = env('DEMO_MAIL_HOST', 'demomail');
const IMAP_PORT = Number(env('DEMO_MAIL_IMAP_PORT', '3993'));
const SMTP_PORT = Number(env('DEMO_MAIL_SMTP_PORT', '3465'));
const DOMAIN = 'agera-demo.nl';
const PERSONAS = ['iris.bakker@agera-demo.nl', 'lotte.deboer@agera-demo.nl', 'noah.jansen@agera-demo.nl'];

interface Person { id: string; email: string; first_name: string; last_name: string; team_lead_id: string | null }

async function main(): Promise<void> {
  const db = new pg.Client({
    host: env('DB_HOST', 'postgres'),
    port: Number(env('DB_PORT', '5432')),
    user: env('SEED_DB_USER', process.env.POSTGRES_USER),
    password: env('SEED_DB_PASSWORD', process.env.POSTGRES_PASSWORD),
    database: env('DB_NAME', process.env.POSTGRES_DB),
  });
  await db.connect();
  const created: Person[] = [];
  let tenantId = '';
  try {
    const tenant = (await db.query(`SELECT id FROM tenants WHERE name = 'Agera Demo' LIMIT 1`)).rows[0] as { id: string } | undefined;
    if (!tenant) throw new Error('Agera Demo does not exist; run ./deploy.sh seed-demo first');
    tenantId = tenant.id;
    await db.query('BEGIN');
    await db.query('SELECT set_config($1, $2, true)', ['app.current_tenant', tenantId]);

    await db.query(
      `INSERT INTO mail_domains (id, tenant_id, domain, imap_host, imap_port, imap_security, smtp_host, smtp_port, smtp_security, allow_self_signed)
       VALUES ($1, $2, $3, $4, $5, 'tls', $4, $6, 'tls', true) ON CONFLICT (tenant_id, domain) DO NOTHING`,
      [demoUuid('mail:domain'), tenantId, DOMAIN, HOST, IMAP_PORT, SMTP_PORT],
    );
    const domainId = (await db.query('SELECT id FROM mail_domains WHERE tenant_id = $1 AND domain = $2', [tenantId, DOMAIN])).rows[0].id as string;

    const people = (await db.query(
      `SELECT id, email, first_name, last_name, team_lead_id FROM users WHERE tenant_id = $1 AND is_active AND email = ANY($2)`,
      [tenantId, PERSONAS],
    )).rows as Person[];
    const lotte = people.find((p) => p.email.startsWith('lotte.'));
    if (lotte?.team_lead_id) {
      const lead = (await db.query('SELECT id, email, first_name, last_name, team_lead_id FROM users WHERE tenant_id = $1 AND id = $2 AND is_active', [tenantId, lotte.team_lead_id])).rows[0] as Person | undefined;
      if (lead && lead.email.endsWith(`@${DOMAIN}`) && !people.some((p) => p.id === lead.id)) people.push(lead);
    }
    for (const p of people) {
      const r = await db.query(
        `INSERT INTO mailboxes (tenant_id, owner_id, domain_id, address, display_name, username, secret, status)
         VALUES ($1, $2, $3, $4, $5, $4, $6, 'connected') ON CONFLICT DO NOTHING RETURNING id`,
        [tenantId, p.id, domainId, p.email.toLowerCase(), `${p.first_name} ${p.last_name}`, encryptSecret(randomBytes(18).toString('base64url'))],
      );
      if (r.rowCount) created.push(p);
    }

    await db.query(
      `INSERT INTO mail_rules (id, tenant_id, name, kind, phrases, amount_over, action, job_roles) VALUES
         ($1, $3, 'Promises and guarantees', 'phrase', $4, NULL, 'warn', '{}'),
         ($2, $3, 'Amounts above € 25.000', 'amount', '{}', 25000, 'hold', '{ACCOUNT_MANAGER,FIELD_REPRESENTATIVE}')
       ON CONFLICT (id) DO NOTHING`,
      [demoUuid('mail:rule:phrase'), demoUuid('mail:rule:amount'), tenantId,
        ['garantie', 'gegarandeerd', 'kosteloos', 'gratis', 'exclusief', 'guarantee', 'guaranteed', 'free of charge', 'exclusive']],
    );
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined);
    throw error;
  }

  // Inbound mail from client contacts, only for mailboxes connected just now (so a rerun sends nothing).
  const mails: { from: string; fromName: string; to: string; subject: string; text: string }[] = [];
  for (const p of created) {
    const contacts = (await db.query(
      `SELECT k.email, k.first_name, k.last_name, c.name AS client FROM contacts k JOIN clients c ON c.id = k.client_id
        WHERE c.tenant_id = $1 AND k.email IS NOT NULL AND c.status = 'active'
        ORDER BY (EXISTS (SELECT 1 FROM client_account_managers a WHERE a.client_id = c.id AND a.user_id = $2)) DESC, (c.entity_category = 'client') DESC, c.name
        LIMIT 3`,
      [tenantId, p.id],
    )).rows as { email: string; first_name: string | null; last_name: string | null; client: string }[];
    const texts = [
      ['Vraag over jullie voorstel', `Hallo ${p.first_name},\n\nDank voor het voorstel. Kunnen jullie bij een looptijd van twee jaar iets met de prijs doen? Graag hoor ik wat mogelijk is.\n\nMet vriendelijke groet,`],
      ['Planning winkelbezoeken januari', `Beste ${p.first_name},\n\nKun je de planning van de winkelbezoeken in januari met ons delen? Wij willen de filiaalmanagers op tijd informeren.\n\nGroet,`],
      ['Factuur december', `Hoi ${p.first_name},\n\nWe hebben de factuur van december ontvangen. Klopt het dat de reiskosten daar al in zitten?\n\nGroeten,`],
    ];
    contacts.forEach((k, i) => {
      const name = [k.first_name, k.last_name].filter(Boolean).join(' ') || k.client;
      mails.push({ from: k.email, fromName: `${name} (${k.client})`, to: p.email, subject: texts[i][0], text: `${texts[i][1]}\n${name}\n${k.client}` });
    });
  }
  await db.end();

  if (mails.length) {
    const smtp = nodemailer.createTransport({ host: HOST, port: SMTP_PORT, secure: true, tls: { rejectUnauthorized: false } });
    for (const m of mails) await smtp.sendMail({ from: { name: m.fromName, address: m.from }, to: m.to, subject: m.subject, text: m.text });
    smtp.close();
  }
  console.log(`demo mail: ${created.length} mailbox(es) connected (${created.map((p) => p.email).join(', ') || 'none new'}), ${mails.length} incoming e-mail(s) sent`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
