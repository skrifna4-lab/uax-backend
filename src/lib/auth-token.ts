import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { env } from '../config/env.ts';
import { query } from './db.ts';
import { extendSessionLease } from '../services/keepalive.service.ts';

const TOKEN_PREFIX = 'uax1';
const DEFAULT_TTL_SECONDS = 90 * 24 * 60 * 60; // 90 días para app móvil offline

export interface AuthTokenPayload {
  sub: string;
  codigo: string;
  iat: number;
  exp: number;
}

export interface AuthUserContext {
  idUser: string;
  codigo: string;
}

export type AuthEnv = {
  Variables: {
    authUser: AuthUserContext;
  };
};

function getSigningKey(): Buffer {
  return Buffer.from(env.VAULT_ENCRYPTION_KEY, 'hex');
}

function hmacSign(data: string): string {
  return createHmac('sha256', getSigningKey()).update(data).digest('base64url');
}

export function signUserToken(
  user: { idUser: string; codigo: string },
  ttlSeconds = DEFAULT_TTL_SECONDS,
): { token: string; expiresAt: string } {
  const now = Math.floor(Date.now() / 1000);
  const payload: AuthTokenPayload = {
    sub: user.idUser,
    codigo: user.codigo.trim().toLowerCase(),
    iat: now,
    exp: now + ttlSeconds,
  };
  const bodyB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = hmacSign(`${TOKEN_PREFIX}.${bodyB64}`);
  return {
    token: `${TOKEN_PREFIX}.${bodyB64}.${sig}`,
    expiresAt: new Date(payload.exp * 1000).toISOString(),
  };
}

export function verifyUserToken(token: string): AuthTokenPayload | null {
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) return null;
  const [, bodyB64, sigB64] = parts;
  if (!bodyB64 || !sigB64) return null;

  const expectedSig = hmacSign(`${TOKEN_PREFIX}.${bodyB64}`);
  const a = Buffer.from(sigB64, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(bodyB64, 'base64url').toString('utf8'),
    ) as Partial<AuthTokenPayload>;
    if (!parsed.sub || !parsed.codigo || typeof parsed.exp !== 'number') return null;
    if (Math.floor(Date.now() / 1000) >= parsed.exp) return null;
    return parsed as AuthTokenPayload;
  } catch {
    return null;
  }
}

// Throttle de último acceso para no saturar PostgreSQL en ráfagas rápidas
const lastTouchMap = new Map<string, number>();

function touchAccessAsync(idUser: string): void {
  extendSessionLease(idUser);
  const now = Date.now();
  const prev = lastTouchMap.get(idUser) ?? 0;
  if (now - prev < 2 * 60 * 1000) return;
  lastTouchMap.set(idUser, now);
  void query('UPDATE uax.users SET ultimo_acceso_at = NOW() WHERE id = $1', [idUser]).catch(
    () => {},
  );
}

export function extractBearerToken(c: Context): string | null {
  const auth = c.req.header('authorization') || '';
  if (!auth.toLowerCase().startsWith('bearer ')) return null;
  const tok = auth.slice(7).trim();
  return tok || null;
}

export const requireUserAuth: MiddlewareHandler<AuthEnv> = async (c, next) => {
  const token = extractBearerToken(c);
  if (!token) {
    return c.json(
      { ok: false, error: 'Se requiere token Bearer en Authorization.' },
      401,
    );
  }

  const verified = verifyUserToken(token);
  if (!verified) {
    return c.json({ ok: false, error: 'Token de usuario inválido o expirado.' }, 401);
  }

  c.set('authUser', {
    idUser: verified.sub,
    codigo: verified.codigo,
  });
  touchAccessAsync(verified.sub);
  await next();
};

export const requireAdminApiKey: MiddlewareHandler = async (c, next) => {
  if (!env.UAX_API_KEY) {
    await next();
    return;
  }
  const provided =
    c.req.header('x-uax-api-key')?.trim() ||
    extractBearerToken(c) ||
    '';
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(env.UAX_API_KEY, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return c.json({ ok: false, error: 'Clave API administrativa inválida.' }, 401);
  }
  await next();
};
