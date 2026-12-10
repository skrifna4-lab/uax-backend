import { createSign } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { env } from '../config/env.ts';

interface FirebaseServiceAccount {
  type?: string;
  project_id: string;
  private_key_id?: string;
  private_key: string;
  client_email: string;
  token_uri?: string;
}

export interface FcmStatusSnapshot {
  configured: boolean;
  projectId: string | null;
  clientEmail: string | null;
  serviceAccountPath: string;
  error?: string;
}

export interface FcmSendResult {
  ok: boolean;
  messageId?: string;
  statusCode?: number;
  errorCode?: string;
  error?: string;
  isUnregistered?: boolean;
}

const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

let cachedAccount: { path: string; account: FirebaseServiceAccount | null; error?: string } | null = null;
let cachedOAuthToken: { token: string; expiresAtMs: number; clientEmail: string } | null = null;
let inflightOAuthPromise: Promise<string> | null = null;

function resolveServiceAccountPath(): string {
  const raw = env.FIREBASE_SERVICE_ACCOUNT_PATH?.trim() || './credentials/firebase-service-account.json';
  if (isAbsolute(raw)) return raw;
  return resolve(import.meta.dir, '..', '..', raw);
}

function loadServiceAccount(): { account: FirebaseServiceAccount | null; path: string; error?: string } {
  const b64 = env.FIREBASE_SERVICE_ACCOUNT_BASE64?.trim();
  const inlineJson = env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (b64 || inlineJson) {
    const cacheKey = b64 ? `env:b64:${b64.length}` : `env:json:${inlineJson.length}`;
    if (cachedAccount && cachedAccount.path === cacheKey && cachedAccount.account) {
      return { account: cachedAccount.account, path: cacheKey };
    }
    try {
      const jsonText = b64 ? Buffer.from(b64, 'base64').toString('utf8') : inlineJson;
      const parsed = JSON.parse(jsonText) as Partial<FirebaseServiceAccount>;
      if (!parsed.project_id || !parsed.client_email || !parsed.private_key) {
        const err = 'Service Account env incompleto (faltan project_id, client_email o private_key)';
        cachedAccount = { path: cacheKey, account: null, error: err };
        return { account: null, path: cacheKey, error: err };
      }
      const account: FirebaseServiceAccount = {
        type: parsed.type,
        project_id: String(parsed.project_id).trim(),
        private_key_id: parsed.private_key_id ? String(parsed.private_key_id).trim() : undefined,
        private_key: String(parsed.private_key),
        client_email: String(parsed.client_email).trim(),
        token_uri: String(parsed.token_uri || 'https://oauth2.googleapis.com/token').trim(),
      };
      cachedAccount = { path: cacheKey, account };
      return { account, path: cacheKey };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      cachedAccount = { path: cacheKey, account: null, error: msg };
      return { account: null, path: cacheKey, error: msg };
    }
  }

  const fullPath = resolveServiceAccountPath();
  if (cachedAccount && cachedAccount.path === fullPath && cachedAccount.account) {
    return { account: cachedAccount.account, path: fullPath };
  }

  if (!existsSync(fullPath)) {
    const err = `No se encontró el archivo Service Account de Firebase en ${fullPath}`;
    cachedAccount = { path: fullPath, account: null, error: err };
    return { account: null, path: fullPath, error: err };
  }

  try {
    const parsed = JSON.parse(readFileSync(fullPath, 'utf8')) as Partial<FirebaseServiceAccount>;
    if (!parsed.project_id || !parsed.client_email || !parsed.private_key) {
      const err = 'Service Account JSON incompleto (faltan project_id, client_email o private_key)';
      cachedAccount = { path: fullPath, account: null, error: err };
      return { account: null, path: fullPath, error: err };
    }
    const account: FirebaseServiceAccount = {
      type: parsed.type,
      project_id: String(parsed.project_id).trim(),
      private_key_id: parsed.private_key_id ? String(parsed.private_key_id).trim() : undefined,
      private_key: String(parsed.private_key),
      client_email: String(parsed.client_email).trim(),
      token_uri: String(parsed.token_uri || 'https://oauth2.googleapis.com/token').trim(),
    };
    cachedAccount = { path: fullPath, account };
    return { account, path: fullPath };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    cachedAccount = { path: fullPath, account: null, error: msg };
    return { account: null, path: fullPath, error: msg };
  }
}

export function resetFcmCacheForTests(): void {
  cachedAccount = null;
  cachedOAuthToken = null;
  inflightOAuthPromise = null;
}

export function getFcmStatus(): FcmStatusSnapshot {
  const { account, path, error } = loadServiceAccount();
  if (!account) {
    return {
      configured: false,
      projectId: null,
      clientEmail: null,
      serviceAccountPath: path,
      error,
    };
  }
  return {
    configured: true,
    projectId: account.project_id,
    clientEmail: account.client_email,
    serviceAccountPath: path,
  };
}

function createSignedJwt(account: FirebaseServiceAccount): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const tokenUri = account.token_uri || 'https://oauth2.googleapis.com/token';

  const header: Record<string, string> = { alg: 'RS256', typ: 'JWT' };
  if (account.private_key_id) {
    header.kid = account.private_key_id;
  }

  const claims = {
    iss: account.client_email,
    sub: account.client_email,
    aud: tokenUri,
    scope: FCM_SCOPE,
    iat: nowSec,
    exp: nowSec + 3600,
  };

  const encHeader = Buffer.from(JSON.stringify(header), 'utf8').toString('base64url');
  const encClaims = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const signingInput = `${encHeader}.${encClaims}`;

  const signer = createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign(account.private_key).toString('base64url');
  return `${signingInput}.${signature}`;
}

async function getGoogleAccessToken(account: FirebaseServiceAccount): Promise<string> {
  const now = Date.now();
  if (
    cachedOAuthToken &&
    cachedOAuthToken.clientEmail === account.client_email &&
    cachedOAuthToken.expiresAtMs - 120_000 > now
  ) {
    return cachedOAuthToken.token;
  }

  if (inflightOAuthPromise) {
    return inflightOAuthPromise;
  }

  inflightOAuthPromise = (async () => {
    const assertion = createSignedJwt(account);
    const tokenUri = account.token_uri || 'https://oauth2.googleapis.com/token';
    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    });

    const res = await fetch(tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(15_000),
    });

    const json = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };

    if (!res.ok || !json.access_token) {
      throw new Error(
        `OAuth2 Firebase falló (${res.status}): ${json.error_description || json.error || 'sin access_token'}`,
      );
    }

    const ttlMs = Math.max(60, Math.min(Number(json.expires_in || 3600), 3600)) * 1000;
    cachedOAuthToken = {
      token: json.access_token,
      expiresAtMs: Date.now() + ttlMs,
      clientEmail: account.client_email,
    };
    return json.access_token;
  })();

  try {
    return await inflightOAuthPromise;
  } finally {
    inflightOAuthPromise = null;
  }
}

export async function sendFcmDataPush(
  fcmToken: string,
  data: Record<string, string>,
): Promise<FcmSendResult> {
  const cleanToken = fcmToken.trim();
  if (!cleanToken) {
    return { ok: false, error: 'FCM token vacío', isUnregistered: false };
  }

  const { account, error } = loadServiceAccount();
  if (!account) {
    return { ok: false, error: error || 'Firebase Service Account no configurado' };
  }

  try {
    const accessToken = await getGoogleAccessToken(account);
    const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`;

    const stringData: Record<string, string> = {};
    for (const [k, v] of Object.entries(data)) {
      if (v !== undefined && v !== null) {
        stringData[k] = String(v);
      }
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: {
          token: cleanToken,
          data: stringData,
          android: {
            priority: 'HIGH',
            ttl: '3600s',
          },
        },
      }),
      signal: AbortSignal.timeout(15_000),
    });

    const rawText = await res.text();
    let parsed: {
      name?: string;
      error?: {
        code?: number;
        message?: string;
        status?: string;
        details?: Array<{ errorCode?: string }>;
      };
    } = {};
    try {
      parsed = JSON.parse(rawText);
    } catch {
      // ignorar
    }

    if (res.ok && parsed.name) {
      return {
        ok: true,
        statusCode: res.status,
        messageId: parsed.name,
      };
    }

    const fcmDetailCode = parsed.error?.details?.find((d) => Boolean(d.errorCode))?.errorCode;
    const statusText = fcmDetailCode || parsed.error?.status || `HTTP_${res.status}`;
    const errMsg = parsed.error?.message || rawText.slice(0, 300) || `HTTP ${res.status}`;
    const isUnregistered =
      fcmDetailCode === 'UNREGISTERED' ||
      parsed.error?.status === 'NOT_FOUND' ||
      (res.status === 400 && /registration token is not a valid/i.test(errMsg));

    return {
      ok: false,
      statusCode: res.status,
      errorCode: statusText,
      error: errMsg,
      isUnregistered,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
