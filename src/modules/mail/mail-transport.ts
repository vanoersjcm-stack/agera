import { resolveMx, resolveSrv } from 'node:dns/promises';
import { connect as netConnect, type Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { ImapFlow } from 'imapflow';
import nodemailer, { type Transporter } from 'nodemailer';

export type Security = 'tls' | 'starttls';

export interface ServerSettings {
  imapHost: string;
  imapPort: number;
  imapSecurity: Security;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: Security;
  allowSelfSigned: boolean;
}

export interface Login {
  username: string;
  password: string;
}

export function imapClient(s: ServerSettings, login: Login): ImapFlow {
  return new ImapFlow({
    host: s.imapHost,
    port: s.imapPort,
    secure: s.imapSecurity === 'tls',
    doSTARTTLS: s.imapSecurity === 'starttls' ? true : undefined,
    auth: { user: login.username, pass: login.password },
    tls: { rejectUnauthorized: !s.allowSelfSigned },
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 10 * 60_000,
    clientInfo: { name: 'Agera Symphony' },
  });
}

export function smtpTransport(s: ServerSettings, login: Login): Transporter {
  return nodemailer.createTransport({
    host: s.smtpHost,
    port: s.smtpPort,
    secure: s.smtpSecurity === 'tls',
    requireTLS: s.smtpSecurity === 'starttls',
    auth: { user: login.username, pass: login.password },
    tls: { rejectUnauthorized: !s.allowSelfSigned },
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 60_000,
  });
}

/** Human-readable reason for a failed connection, without passwords or stack traces. */
export function friendlyError(error: unknown): string {
  const e = error as { code?: string; responseCode?: number; response?: string; authenticationFailed?: boolean; message?: string; responseText?: string };
  if (e?.authenticationFailed || e?.code === 'EAUTH' || e?.responseCode === 535) return 'The mail server refused the user name or password.';
  if (e?.code === 'ENOTFOUND' || e?.code === 'EDNS') return 'The mail server name could not be found.';
  if (e?.code === 'ECONNREFUSED') return 'The mail server refused the connection on this port.';
  if (e?.code === 'ETIMEDOUT' || e?.code === 'ETIMEOUT' || e?.code === 'CONNECT_TIMEOUT' || e?.code === 'GREETING_TIMEOUT') return 'The mail server did not answer in time.';
  if (e?.code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || e?.code === 'SELF_SIGNED_CERT_IN_CHAIN' || e?.code === 'ERR_TLS_CERT_ALTNAME_INVALID' || e?.code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE') {
    return 'The mail server certificate is not trusted (self-signed or wrong name).';
  }
  const raw = e?.response ?? e?.responseText ?? e?.message ?? error;
  const text = typeof raw === 'string' ? raw : raw instanceof Error ? raw.message : JSON.stringify(raw) ?? String(raw);
  return (text || 'Unknown mail server error').replace(/\s+/g, ' ').slice(0, 300);
}

/** Logs in over IMAP and SMTP; returns the error per side, or null when it works. */
export async function testLogin(s: ServerSettings, login: Login): Promise<{ imap: string | null; smtp: string | null }> {
  const imap = (async () => {
    const client = imapClient(s, login);
    client.on('error', () => undefined);
    try {
      await client.connect();
      await client.logout();
      return null;
    } catch (error) {
      client.close();
      return friendlyError(error);
    }
  })();
  const smtp = (async () => {
    const transport = smtpTransport(s, login);
    try {
      await transport.verify();
      return null;
    } catch (error) {
      return friendlyError(error);
    } finally {
      transport.close();
    }
  })();
  const [i, sm] = await Promise.all([imap, smtp]);
  return { imap: i, smtp: sm };
}

/** Opens the port and reads the greeting (no login), to check a server before anyone connects a mailbox. */
export function probe(host: string, port: number, security: Security, allowSelfSigned: boolean, expect: 'imap' | 'smtp'): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false;
    let socket: Socket;
    const finish = (error: string | null) => {
      if (done) return;
      done = true;
      socket?.destroy();
      resolve(error);
    };
    const onData = (chunk: Buffer) => {
      const line = chunk.toString('utf8');
      finish((expect === 'imap' ? /^\* (OK|PREAUTH)/i : /^220/).test(line) ? null : `Unexpected greeting: ${line.slice(0, 80).trim()}`);
    };
    try {
      socket = security === 'tls'
        ? tlsConnect({ host, port, servername: host, rejectUnauthorized: !allowSelfSigned }, () => undefined)
        : netConnect({ host, port });
    } catch (error) {
      finish(friendlyError(error));
      return;
    }
    socket.setTimeout(10_000, () => finish('The mail server did not answer in time.'));
    socket.on('data', onData);
    socket.on('error', (error) => finish(friendlyError(error)));
  });
}

/** Suggests server settings for a domain from its SRV records (RFC 6186), falling back to mail.<domain>. */
type Discovered = Omit<ServerSettings, 'allowSelfSigned'> & { found: boolean; provider?: string };

/** Hosting providers recognised by their MX records, for domains that publish no SRV records. */
const PROVIDERS: { name: string; mx: RegExp; settings: Omit<ServerSettings, 'allowSelfSigned'> }[] = [
  { name: 'one.com', mx: /\.one\.com$/, settings: { imapHost: 'imap.one.com', imapPort: 993, imapSecurity: 'tls', smtpHost: 'send.one.com', smtpPort: 465, smtpSecurity: 'tls' } },
  { name: 'Google Workspace', mx: /(^|\.)google(mail)?\.com$/, settings: { imapHost: 'imap.gmail.com', imapPort: 993, imapSecurity: 'tls', smtpHost: 'smtp.gmail.com', smtpPort: 465, smtpSecurity: 'tls' } },
  { name: 'Microsoft 365', mx: /\.mail\.protection\.outlook\.com$/, settings: { imapHost: 'outlook.office365.com', imapPort: 993, imapSecurity: 'tls', smtpHost: 'smtp.office365.com', smtpPort: 587, smtpSecurity: 'starttls' } },
  { name: 'TransIP', mx: /\.transip\.email$/, settings: { imapHost: 'imap.transip.email', imapPort: 993, imapSecurity: 'tls', smtpHost: 'smtp.transip.email', smtpPort: 465, smtpSecurity: 'tls' } },
  { name: 'Strato', mx: /\.strato\.de$/, settings: { imapHost: 'imap.strato.de', imapPort: 993, imapSecurity: 'tls', smtpHost: 'smtp.strato.de', smtpPort: 465, smtpSecurity: 'tls' } },
];

export async function discover(domain: string): Promise<Discovered> {
  const srv = async (name: string) => {
    try {
      const records = await resolveSrv(`${name}.${domain}`);
      const best = records.filter((r) => r.name && r.name !== '.').sort((a, b) => a.priority - b.priority)[0];
      return best ? { host: best.name, port: best.port } : null;
    } catch {
      return null;
    }
  };
  const [imaps, imap, submissions, submission] = await Promise.all([srv('_imaps._tcp'), srv('_imap._tcp'), srv('_submissions._tcp'), srv('_submission._tcp')]);
  const imapPick = imaps ? { ...imaps, security: 'tls' as const } : imap ? { ...imap, security: 'starttls' as const } : null;
  const smtpPick = submissions ? { ...submissions, security: 'tls' as const } : submission ? { ...submission, security: 'starttls' as const } : null;
  if (!imapPick && !smtpPick) {
    const mx = await resolveMx(domain).catch(() => []);
    const preset = PROVIDERS.find((p) => mx.some((r) => p.mx.test(r.exchange.toLowerCase())));
    if (preset) return { found: true, provider: preset.name, ...preset.settings };
  }
  return {
    found: !!(imapPick || smtpPick),
    imapHost: imapPick?.host ?? `mail.${domain}`,
    imapPort: imapPick?.port ?? 993,
    imapSecurity: imapPick?.security ?? 'tls',
    smtpHost: smtpPick?.host ?? `mail.${domain}`,
    smtpPort: smtpPick?.port ?? 587,
    smtpSecurity: smtpPick?.security ?? 'starttls',
  };
}
