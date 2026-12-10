import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { env } from '../config/env.ts';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const PREFIX = 'enc:v1:';

let cachedKey: Buffer | null = null;

function getKeyBuffer(): Buffer {
  if (cachedKey) return cachedKey;
  const buf = Buffer.from(env.VAULT_ENCRYPTION_KEY, 'hex');
  if (buf.length !== 32) {
    throw new Error(`VAULT_ENCRYPTION_KEY inválida (${buf.length} bytes, esperados 32).`);
  }
  cachedKey = buf;
  return cachedKey;
}

/** Cifra una cadena en AES-256-GCM con formato enc:v1:<ivHex>:<tagHex>:<cipherHex>. */
export function encryptText(plainText: string): string {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, getKeyBuffer(), iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

/** Descifra enc:v1:... o formato legado de 3 partes <ivHex>:<tagHex>:<cipherHex>. */
export function decryptText(payload: string): string {
  const clean = payload.startsWith(PREFIX) ? payload.slice(PREFIX.length) : payload;
  const parts = clean.split(':');
  if (parts.length !== 3) {
    throw new Error('Formato de secreto cifrado inválido');
  }
  const [ivHex, authTagHex, cipherHex] = parts;
  if (!ivHex || !authTagHex || !cipherHex) {
    throw new Error('Componentes de secreto cifrado incompletos');
  }

  const decipher = createDecipheriv(ALGORITHM, getKeyBuffer(), Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));

  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(cipherHex, 'hex')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export const encryptSecret = encryptText;
export const decryptSecret = decryptText;

export function encryptJson(obj: unknown): string {
  return encryptText(JSON.stringify(obj));
}

export function decryptJson<T = Record<string, unknown>>(payload: string): T {
  return JSON.parse(decryptText(payload)) as T;
}
