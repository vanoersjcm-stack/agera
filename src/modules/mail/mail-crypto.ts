import { ServiceUnavailableException } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/** Mailbox passwords are encrypted with AES-256-GCM; the key lives in MAIL_SECRET_KEY (.env), never in the database. */
function key(): Buffer {
  const raw = process.env.MAIL_SECRET_KEY?.trim();
  if (!raw || raw.length < 32) {
    throw new ServiceUnavailableException('Connecting mailboxes is switched off: set MAIL_SECRET_KEY (at least 32 characters) in .env.production.');
  }
  return createHash('sha256').update(raw).digest();
}

export function mailKeyConfigured(): boolean {
  return (process.env.MAIL_SECRET_KEY?.trim().length ?? 0) >= 32;
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join('.');
}

export function decryptSecret(sealed: string): string {
  const [version, iv, tag, data] = sealed.split('.');
  if (version !== 'v1' || !iv || !tag || !data) throw new Error('Stored mailbox password is unreadable; reconnect the mailbox');
  const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}
