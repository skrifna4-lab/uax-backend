import { randomBytes } from 'node:crypto';
import * as cheerio from 'cheerio';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import { globalCache } from '../lib/cache.ts';
import { decryptJson, encryptJson } from '../lib/crypto.ts';
import { query } from '../lib/db.ts';
import { CookieJar, mapConcurrent } from '../lib/http-pool.ts';
import { normalizeNameKey } from '../lib/identity.ts';
import {
  formatTimestamp12hLima,
  purifyCourseName,
  purifyTeacherName,
} from '../lib/purify.ts';
import { sendPushToUser } from './notifications.service.ts';
import {
  getDecryptedConnection,
  getUserWithConnections,
  updateConnectionPayload,
} from './uax-db.service.ts';
import { getCachedCoverSync, warmCoversInBackground } from './pinterest.service.ts';
import { captureCoursesIntoVoiceBank } from '../lib/voz.ts';

export const AULA_BASE_URL = 'https://campus.uandina.edu.pe';
const AULA_HOST = 'campus.uandina.edu.pe';
const COOKIE_NAME = 'MoodleSessionAVPregrado';
const LBS_COOKIE_NAME = 'X-Oracle-BMC-LBS-Route';
const MOODLE_MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 MoodleMobile 4.4.0 (44000)';
const WEB_UA = 'AulaAgilUAX/2.2';

const COURSE_LABELS: Record<string, string> = {
  assign: 'Tarea',
  forum: 'Foro',
  resource: 'Archivo',
  url: 'Enlace',
  quiz: 'Cuestionario',
  googlemeet: 'Videoconferencia',
  folder: 'Carpeta',
  page: 'Página',
  book: 'Libro',
};

const MAX_SUBMISSION_FILE = 10 * 1024 * 1024;
const MAX_SUBMISSION_FILES = 5;
const WATCH_INTERVAL_MS = 12_000;
const WATCH_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_WATCHES_PER_USER = 3;

export class AulaError extends Error {
  status: number;
  code?: string;
  waitSeconds?: number;
  constructor(
    message: string,
    status = 400,
    extra?: { code?: string; waitSeconds?: number },
  ) {
    super(message);
    this.status = status;
    this.code = extra?.code;
    this.waitSeconds = extra?.waitSeconds;
  }
}

export interface AulaTokenTableInfo {
  name: string;
  service: string;
  valid_until: string;
  is_unlimited: boolean;
  last_access: string;
  creator: string;
  tokenid: string | null;
}

export interface AulaUserProfile {
  moodle_user_id: number;
  username: string;
  nombres: string;
  apellidos: string;
  nombre_completo: string;
  nombre_key: string;
  correo: string;
  imagen_url: string;
  ciudad: string;
  pais: string;
  sede: string;
  escuela: string;
  datos_extra: Record<string, unknown>;
}

export interface AulaWebSessionStored {
  moodle_cookie: string;
  lbs_route?: string | null;
  sesskey: string;
  moodle_userid: number;
  last_ping_at: string;
  minted_at?: string;
}

export interface AulaConnectionPayload {
  wstoken: string;
  privatetoken: string;
  moodle_userid: number;
  web_session?: AulaWebSessionStored;
}

export interface AulaExtractionResult {
  moodleUserId: number;
  wstoken: string;
  privatetoken: string;
  tokenName: string;
  validUntil: string;
  isUnlimited: boolean;
  qrLoginKeyUsed: string;
  profile: AulaUserProfile;
  webSession: AulaWebSessionStored;
}

export interface AulaCourse {
  id: number;
  name: string;
  raw_name?: string;
  shortname?: string;
  moodle_shortname?: string;
  course_code?: string;
  section?: string;
  cycle?: string;
  campus?: string;
  period?: string;
  teacher: string;
  teacher_raw?: string;
  teacher_email?: string;
  participants_count?: number;
  url: string;
  progress: number | null;
  progress_source?: 'moodle' | 'assignments' | 'calendar' | 'none';
  assignments_total?: number;
  assignments_graded?: number;
  classification: 'inprogress' | 'past' | 'future' | 'unknown';
  startdate?: number | null;
  enddate?: number | null;
  image?: string | null;
}

interface HotAulaWebSession {
  moodleCookie: string;
  lbsRoute: string | null;
  sesskey: string;
  moodleUserId: number;
  lastPingMs: number;
  mintedAt: string;
}

const hotWebSessions = new Map<string, HotAulaWebSession>();
const mintingInflight = new Map<string, Promise<HotAulaWebSession>>();
const autologinLockoutUntilByUser = new Map<string, number>();

export interface WsExistingFile {
  name: string;
  size: number;
  mimetype: string;
  fileurl: string;
  timemodified: number | null;
  date: string | null;
}

interface SubmissionTicket {
  mode: 'ws' | 'web';
  expiresAt: number;
  idUser: string;
  courseId: number;
  cmid: number;
  maxbytes: number;
  maxfiles: number;
  filetypes: string;
  existingFiles: WsExistingFile[];
  assignId?: number;
  moodleUserId?: number;
  submissiondrafts?: number;
  onlinetextEnabled?: boolean;
  existingOnlineText?: { text: string; format: number };
  options?: ReturnType<typeof parseAssignmentFormHtml>;
}

interface RemoveTicket {
  mode: 'ws' | 'web';
  expiresAt: number;
  idUser: string;
  courseId: number;
  cmid: number;
  files: string[];
  assignId?: number;
  moodleUserId?: number;
  form?: Record<string, string>;
}

export interface WatchQueuedFile {
  name: string;
  data: string;
  mime?: string;
  size_bytes?: number;
}

export interface WatchEntry {
  id: string;
  idUser: string;
  course_id: number;
  activity_id: number;
  course: string;
  title: string;
  url: string;
  source: 'app' | 'mcp';
  file_names: string[];
  files: WatchQueuedFile[];
  state:
    | 'watching'
    | 'submitting'
    | 'sent'
    | 'review'
    | 'already_submitted'
    | 'cancelled'
    | 'expired'
    | 'session_expired';
  message: string;
  created_at: number;
  expires_at: number;
  last_checked_at: number;
  checks: number;
  timer?: ReturnType<typeof setTimeout>;
}

const submissionTickets = new Map<string, SubmissionTicket>();
const removeTickets = new Map<string, RemoveTicket>();
const watchStore = new Map<string, WatchEntry>();
const lastRadarByUser = new Map<string, { checkedAt: number; itemsByCmid: Map<number, Record<string, unknown>> }>();
const participantPagesByUser = new Map<string, Map<number, Set<number>>>();

function cleanText(raw?: string | null): string {
  return (raw || '').replace(/\s+/g, ' ').trim();
}

function parsePositiveInt(value: unknown, label = 'Identificador'): number {
  const str = String(value ?? '').trim();
  if (!/^[1-9]\d{0,11}$/.test(str)) {
    throw new AulaError(`${label} no válido.`, 400);
  }
  return Number.parseInt(str, 10);
}

export function normalizeCampusLink(value?: string | null): string | null {
  if (!value) return null;
  let parsed: URL;
  try {
    parsed = new URL(value.trim(), AULA_BASE_URL);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== AULA_HOST) return null;
  const sp = parsed.searchParams;
  for (const forbidden of ['sesskey', 'action', 'delete', 'edit', 'attempt', 'confirm']) {
    if (sp.has(forbidden)) return null;
  }
  const allowedExact = new Set([
    '/course/view.php',
    '/course/section.php',
    '/mod/assign/view.php',
    '/mod/resource/view.php',
    '/mod/url/view.php',
    '/mod/forum/view.php',
    '/mod/quiz/view.php',
    '/mod/googlemeet/view.php',
    '/mod/folder/view.php',
    '/mod/page/view.php',
    '/mod/book/view.php',
    '/pluginfile.php',
    '/webservice/pluginfile.php',
  ]);
  if (
    !allowedExact.has(parsed.pathname) &&
    !parsed.pathname.startsWith('/pluginfile.php/') &&
    !parsed.pathname.startsWith('/webservice/pluginfile.php/')
  ) {
    return null;
  }
  return parsed.toString();
}

export function extractMoodleSessionCookie(raw: string): string {
  let clean = raw.trim();
  if (clean.toLowerCase().startsWith('cookie:')) {
    clean = clean.slice(7).trim();
  }
  if (clean.includes('=')) {
    const jar = CookieJar.fromHeader(clean);
    const val = jar.get(COOKIE_NAME);
    if (!val) {
      throw new AulaError(`Falta la cookie ${COOKIE_NAME} en la cabecera.`, 400);
    }
    clean = val;
  }
  if (!/^[A-Za-z0-9_,.-]{8,512}$/.test(clean)) {
    throw new AulaError('La cookie MoodleSessionAVPregrado está incompleta o inválida.', 400);
  }
  return clean;
}

function buildAulaCookieHeader(moodleCookie: string, lbsRoute?: string | null): string {
  return lbsRoute
    ? `${COOKIE_NAME}=${moodleCookie}; ${LBS_COOKIE_NAME}=${lbsRoute}`
    : `${COOKIE_NAME}=${moodleCookie}`;
}

function extractMoodleCfg(html: string): { sesskey?: string; userid?: number } {
  const mSess = html.match(/"sesskey"\s*:\s*"([A-Za-z0-9]+)"/);
  const mUid = html.match(/"(?:userId|userid)"\s*:\s*(\d+)/);
  return {
    sesskey: mSess?.[1],
    userid: mUid?.[1] ? Number.parseInt(mUid[1], 10) : undefined,
  };
}

// ============================================================
// QR + Extracción de Credenciales Permanentes (uax-server)
// ============================================================
export function decodeQrBase64(dataUriOrBase64: string): string {
  const cleanB64 = dataUriOrBase64.includes(',')
    ? dataUriOrBase64.split(',', 2)[1]!
    : dataUriOrBase64;
  const pngBuffer = Buffer.from(cleanB64, 'base64');
  const png = PNG.sync.read(pngBuffer);

  const pad = 20;
  const paddedWidth = png.width + pad * 2;
  const paddedHeight = png.height + pad * 2;
  const rgba = new Uint8ClampedArray(paddedWidth * paddedHeight * 4);
  rgba.fill(255);

  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const srcIdx = (y * png.width + x) * 4;
      const dstIdx = ((y + pad) * paddedWidth + (x + pad)) * 4;
      rgba[dstIdx] = png.data[srcIdx]!;
      rgba[dstIdx + 1] = png.data[srcIdx + 1]!;
      rgba[dstIdx + 2] = png.data[srcIdx + 2]!;
      rgba[dstIdx + 3] = png.data[srcIdx + 3]!;
    }
  }

  const decoded = jsQR(rgba, paddedWidth, paddedHeight);
  if (!decoded?.data) {
    throw new AulaError('No se pudo decodificar el código QR de Moodle.', 400);
  }
  return decoded.data;
}

function extractRouteCookieFromHeaders(headers: Headers): string | null {
  const list =
    typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  for (const entry of list) {
    const first = entry.split(';', 1)[0] ?? '';
    if (first.startsWith(`${LBS_COOKIE_NAME}=`)) {
      return first.slice(`${LBS_COOKIE_NAME}=`.length).trim() || null;
    }
  }
  return null;
}

export async function findLoadBalancerNode(
  cookieValue: string,
  maxAttempts = 12,
): Promise<{
  html: string;
  cookieHeader: string;
  moodleCookie: string;
  lbsRoute: string | null;
}> {
  const cleanCookie = extractMoodleSessionCookie(cookieValue);
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const baseHeader = `${COOKIE_NAME}=${cleanCookie}`;
    const res = await fetch(`${AULA_BASE_URL}/user/profile.php`, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        Cookie: baseHeader,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0',
      },
      signal: AbortSignal.timeout(12_000),
    });

    if (res.status === 200) {
      const html = await res.text();
      if (html.includes('"userId":') && html.includes('id="qrcode"')) {
        const lbsRoute = extractRouteCookieFromHeaders(res.headers);
        return {
          html,
          moodleCookie: cleanCookie,
          lbsRoute,
          cookieHeader: buildAulaCookieHeader(cleanCookie, lbsRoute),
        };
      }
    }
  }

  throw new AulaError(
    'No se encontró la sesión en el balanceador Oracle o la cookie MoodleSessionAVPregrado expiró.',
    401,
  );
}

async function checkTokenTable(
  cookieHeader: string,
  sesskey: string,
): Promise<AulaTokenTableInfo | null> {
  const res = await fetch(
    `${AULA_BASE_URL}/user/managetoken.php?sesskey=${encodeURIComponent(sesskey)}`,
    {
      headers: { Cookie: cookieHeader },
      signal: AbortSignal.timeout(12_000),
    },
  );
  const html = await res.text();
  const $ = cheerio.load(html);

  let found: AulaTokenTableInfo | null = null;
  $('table.generaltable tbody tr').each((_, tr) => {
    const tds = $(tr)
      .find('td')
      .map((__, td) => $(td).text().trim())
      .get();
    if (tds.length >= 6 && tds[1]!.includes('Moodle mobile web service')) {
      const resetHref = $(tr).find('a[href*="resetwstoken"]').attr('href') || '';
      const mId = resetHref.match(/tokenid=(\d+)/);
      found = {
        name: tds[0] || '',
        service: tds[1] || '',
        valid_until: tds[2] || 'ILIMITADO (Sin fecha de expiración)',
        is_unlimited: !tds[2],
        last_access: tds[3] || '',
        creator: tds[4] || '',
        tokenid: mId?.[1] || null,
      };
    }
  });

  return found;
}

async function resetMobileToken(
  cookieHeader: string,
  sesskey: string,
  tokenid: string,
): Promise<void> {
  const body = new URLSearchParams({
    tokenid,
    action: 'resetwstoken',
    confirm: '1',
    sesskey,
  });
  await fetch(`${AULA_BASE_URL}/user/managetoken.php`, {
    method: 'POST',
    headers: {
      Cookie: cookieHeader,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
    signal: AbortSignal.timeout(12_000),
  });
}

// ============================================================
// Moodle Mobile Web Service (REST rápido)
// ============================================================
function encodeWsParams(
  params: Record<string, unknown>,
  form = new URLSearchParams(),
  prefix = '',
): URLSearchParams {
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) {
      v.forEach((item, idx) => {
        if (item !== null && typeof item === 'object') {
          encodeWsParams(item as Record<string, unknown>, form, `${key}[${idx}]`);
        } else {
          form.append(`${key}[${idx}]`, String(item));
        }
      });
    } else if (typeof v === 'object') {
      encodeWsParams(v as Record<string, unknown>, form, key);
    } else if (typeof v === 'boolean') {
      form.append(key, v ? '1' : '0');
    } else {
      form.append(key, String(v));
    }
  }
  return form;
}

export async function callMoodleWs<T = unknown>(
  wstoken: string,
  wsfunction: string,
  params: Record<string, unknown> = {},
  timeoutMs = 15_000,
): Promise<T> {
  const form = encodeWsParams({
    wstoken,
    wsfunction,
    moodlewsrestformat: 'json',
    ...params,
  });

  const res = await fetch(`${AULA_BASE_URL}/webservice/rest/server.php`, {
    method: 'POST',
    headers: {
      'User-Agent': MOODLE_MOBILE_UA,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    throw new AulaError(`Moodle WS respondió HTTP ${res.status}`, 502);
  }

  const data = (await res.json()) as T & {
    exception?: string;
    errorcode?: string;
    message?: string;
  };
  if (data && typeof data === 'object' && !Array.isArray(data) && (data.exception || data.errorcode)) {
    throw new AulaError(
      data.message || `Error WS ${data.errorcode || data.exception}`,
      data.errorcode === 'invalidtoken' ? 401 : 502,
      { code: data.errorcode },
    );
  }
  return data;
}

export async function fetchAulaUserProfile(wstoken: string): Promise<AulaUserProfile> {
  const siteInfo = await callMoodleWs<Record<string, unknown>>(
    wstoken,
    'core_webservice_get_site_info',
  );
  const moodleUserId = Number(siteInfo.userid);
  if (!moodleUserId) {
    throw new AulaError('wstoken inválido en Moodle (sin userid).', 401);
  }

  const users = await callMoodleWs<Array<Record<string, unknown>>>(
    wstoken,
    'core_user_get_users_by_field',
    { field: 'id', values: [moodleUserId] },
  );
  const u = Array.isArray(users) && users[0] ? users[0] : {};
  const customFields = Array.isArray(u.customfields)
    ? (u.customfields as Array<{ shortname?: string; value?: string }>)
    : [];

  const sede = customFields.find((f) => f.shortname === 'sede')?.value?.trim() || '';
  const escuela = customFields.find((f) => f.shortname === 'escuela')?.value?.trim() || '';
  const nombres = String(u.firstname || siteInfo.firstname || '').trim();
  const apellidos = String(u.lastname || siteInfo.lastname || '').trim();
  const nombreCompleto = String(u.fullname || siteInfo.fullname || '').trim();

  return {
    moodle_user_id: moodleUserId,
    username: String(u.username || siteInfo.username || ''),
    nombres,
    apellidos,
    nombre_completo: nombreCompleto,
    nombre_key: normalizeNameKey(`${nombres} ${apellidos}`.trim() || nombreCompleto),
    correo: String(u.email || ''),
    imagen_url: String(u.profileimageurl || siteInfo.userpictureurl || ''),
    ciudad: String(u.city || ''),
    pais: String(u.country || ''),
    sede,
    escuela,
    datos_extra: {
      auth: u.auth,
      lang: u.lang,
      customfields: customFields,
      sitename: siteInfo.sitename,
    },
  };
}

export async function extractAulaFromCookie(
  cookieValue: string,
  mode: 'unlimited' | 'keep' = 'unlimited',
): Promise<AulaExtractionResult> {
  const found = await findLoadBalancerNode(cookieValue);
  let { html, cookieHeader, moodleCookie, lbsRoute } = found;

  const cfg = extractMoodleCfg(html);
  if (!cfg.sesskey || !cfg.userid) {
    throw new AulaError('No se pudo extraer sesskey o userId del perfil Moodle.', 401);
  }

  const currentTokenInfo = await checkTokenTable(cookieHeader, cfg.sesskey);
  if (
    mode === 'unlimited' &&
    currentTokenInfo &&
    !currentTokenInfo.is_unlimited &&
    currentTokenInfo.tokenid
  ) {
    await resetMobileToken(cookieHeader, cfg.sesskey, currentTokenInfo.tokenid);
    const rProf = await fetch(`${AULA_BASE_URL}/user/profile.php`, {
      headers: { Cookie: cookieHeader },
      signal: AbortSignal.timeout(12_000),
    });
    html = await rProf.text();
  }

  const mQr = html.match(
    /id="qrcode"[^>]*>\s*<img[^>]+src="(data:image\/png;base64,[^"]+)"/,
  );
  if (!mQr?.[1]) {
    throw new AulaError('No se encontró #qrcode en /user/profile.php.', 502);
  }

  const qrUrl = decodeQrBase64(mQr[1]);
  const mKey = qrUrl.match(/qrlogin=([a-f0-9]+)/);
  if (!mKey?.[1]) {
    throw new AulaError(`QR decodificado no contiene qrlogin: ${qrUrl}`, 502);
  }
  const qrLoginKeyUsed = mKey[1];

  const rExchange = await fetch(
    `${AULA_BASE_URL}/lib/ajax/service-nologin.php?info=tool_mobile_get_tokens_for_qr_login`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': MOODLE_MOBILE_UA,
      },
      body: JSON.stringify([
        {
          index: 0,
          methodname: 'tool_mobile_get_tokens_for_qr_login',
          args: { qrloginkey: qrLoginKeyUsed, userid: cfg.userid },
        },
      ]),
      signal: AbortSignal.timeout(12_000),
    },
  );
  const exchangeArr = (await rExchange.json()) as Array<{
    error?: boolean;
    exception?: { message?: string };
    data?: { token: string; privatetoken: string };
  }>;
  const ex = exchangeArr[0];
  if (!ex || ex.error || !ex.data?.token || !ex.data?.privatetoken) {
    throw new AulaError(
      `Error canjeando QR en Moodle: ${ex?.exception?.message || JSON.stringify(exchangeArr)}`,
      502,
    );
  }

  const [finalTokenInfo, profile] = await Promise.all([
    checkTokenTable(cookieHeader, cfg.sesskey),
    fetchAulaUserProfile(ex.data.token),
  ]);

  const nowIso = new Date().toISOString();
  return {
    moodleUserId: cfg.userid,
    wstoken: ex.data.token,
    privatetoken: ex.data.privatetoken,
    tokenName: finalTokenInfo?.name || 'Moodle mobile web service',
    validUntil: finalTokenInfo?.valid_until || 'ILIMITADO (Sin fecha de expiración)',
    isUnlimited: finalTokenInfo ? finalTokenInfo.is_unlimited : true,
    qrLoginKeyUsed,
    profile,
    webSession: {
      moodle_cookie: moodleCookie,
      lbs_route: lbsRoute,
      sesskey: cfg.sesskey,
      moodle_userid: cfg.userid,
      last_ping_at: nowIso,
      minted_at: nowIso,
    },
  };
}

export async function getAulaAutologinUrl(params: {
  moodleUserId: number;
  wstoken: string;
  privatetoken: string;
  urltogo?: string;
}): Promise<{
  ok: boolean;
  autologinUrl?: string;
  key?: string;
  waitSeconds?: number;
  error?: string;
}> {
  const urltogo = params.urltogo || `${AULA_BASE_URL}/my/courses.php`;
  const body = new URLSearchParams({
    wstoken: params.wstoken,
    wsfunction: 'tool_mobile_get_autologin_key',
    moodlewsrestformat: 'json',
    privatetoken: params.privatetoken,
  });

  const res = await fetch(`${AULA_BASE_URL}/webservice/rest/server.php`, {
    method: 'POST',
    headers: { 'User-Agent': MOODLE_MOBILE_UA },
    body,
    signal: AbortSignal.timeout(12_000),
  });
  const data = (await res.json()) as {
    key?: string;
    autologinurl?: string;
    errorcode?: string;
    message?: string;
  };

  if (data.key) {
    const base = data.autologinurl || `${AULA_BASE_URL}/admin/tool/mobile/autologin.php`;
    const autologinUrl = `${base}?userid=${params.moodleUserId}&key=${data.key}&urltogo=${encodeURIComponent(urltogo)}`;
    return { ok: true, autologinUrl, key: data.key };
  }

  if (data.errorcode === 'autologinkeygenerationlockout') {
    let waitSeconds = 60;
    try {
      const prefJson = await callMoodleWs<{ preferences?: Array<{ value: string }> }>(
        params.wstoken,
        'core_user_get_user_preferences',
        { name: 'tool_mobile_autologin_request_last' },
      );
      const lastVal = prefJson.preferences?.[0]?.value;
      if (lastVal) {
        const lastReq = Number.parseInt(lastVal, 10);
        const nowSec = Math.floor(Date.now() / 1000);
        waitSeconds = Math.max(3, 362 - (nowSec - lastReq));
      }
    } catch {
      // keep fallback 60s
    }
    return {
      ok: false,
      waitSeconds,
      error: data.message || 'Enfriamiento de 6 minutos activo en Moodle.',
    };
  }

  return {
    ok: false,
    error: data.message || JSON.stringify(data),
  };
}

// ============================================================
// Keep-Alive ("Ping de Vida") y Autorenovación de Web Session
// ============================================================
async function getAulaConnection(idUser: string) {
  const conn = await getDecryptedConnection<AulaConnectionPayload>(idUser, 'aula');
  if (!conn || !conn.conexion?.wstoken) {
    throw new AulaError('El estudiante no tiene conectado el Aula Virtual todavía.', 401);
  }
  return conn;
}

async function persistWebSession(
  idUser: string,
  basePayload: AulaConnectionPayload,
  session: HotAulaWebSession,
) {
  const webSession: AulaWebSessionStored = {
    moodle_cookie: session.moodleCookie,
    lbs_route: session.lbsRoute,
    sesskey: session.sesskey,
    moodle_userid: session.moodleUserId,
    last_ping_at: new Date(session.lastPingMs).toISOString(),
    minted_at: session.mintedAt,
  };
  await updateConnectionPayload({
    idUser,
    plataforma: 'aula',
    conexionObj: { ...basePayload, web_session: webSession },
    metadataPatch: {
      last_web_ping_at: webSession.last_ping_at,
    },
    estado: 'activo',
  });
}

async function touchSessionCandidate(session: HotAulaWebSession): Promise<{
  alive: boolean;
  updated: HotAulaWebSession;
}> {
  const jar = new CookieJar({
    [COOKIE_NAME]: session.moodleCookie,
    ...(session.lbsRoute ? { [LBS_COOKIE_NAME]: session.lbsRoute } : {}),
  });

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(
        `${AULA_BASE_URL}/lib/ajax/service.php?sesskey=${encodeURIComponent(session.sesskey)}`,
        {
          method: 'POST',
          headers: {
            'User-Agent': WEB_UA,
            'Content-Type': 'application/json',
            Cookie: jar.toHeader(),
          },
          body: JSON.stringify([{ index: 0, methodname: 'core_session_touch', args: {} }]),
          signal: AbortSignal.timeout(10_000),
        },
      );
      jar.absorbResponse(res);
      if (!res.ok) return { alive: false, updated: session };
      const json = (await res.json().catch(() => null)) as Array<{ error?: boolean }> | null;
      if (!Array.isArray(json) || json[0]?.error) {
        return { alive: false, updated: session };
      }
      const updated: HotAulaWebSession = {
        ...session,
        moodleCookie: jar.get(COOKIE_NAME) || session.moodleCookie,
        lbsRoute: jar.get(LBS_COOKIE_NAME) || session.lbsRoute,
        lastPingMs: Date.now(),
      };
      return { alive: true, updated };
    } catch {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      return { alive: false, updated: session };
    }
  }
  return { alive: false, updated: session };
}

async function mintWebSessionFromPrivateToken(
  idUser: string,
  payload: AulaConnectionPayload,
): Promise<HotAulaWebSession> {
  const lockoutUntil = autologinLockoutUntilByUser.get(idUser) ?? 0;
  if (lockoutUntil > Date.now()) {
    const waitSeconds = Math.max(1, Math.ceil((lockoutUntil - Date.now()) / 1000));
    throw new AulaError(
      `Enfriamiento de inicio de sesión automático activo en Moodle. Espera ${waitSeconds}s antes de reintentar.`,
      429,
      { code: 'AUTOLOGIN_LOCKOUT', waitSeconds },
    );
  }

  const existingFlight = mintingInflight.get(idUser);
  if (existingFlight) return existingFlight;

  const promise = (async (): Promise<HotAulaWebSession> => {
    if (!payload.privatetoken) {
      throw new AulaError(
        'Falta privatetoken de Moodle para regenerar la sesión web automáticamente.',
        401,
      );
    }

    const auto = await getAulaAutologinUrl({
      moodleUserId: payload.moodle_userid,
      wstoken: payload.wstoken,
      privatetoken: payload.privatetoken,
      urltogo: `${AULA_BASE_URL}/my/courses.php`,
    });

    if (!auto.ok || !auto.autologinUrl) {
      if (auto.waitSeconds) {
        autologinLockoutUntilByUser.set(idUser, Date.now() + auto.waitSeconds * 1000);
      }
      throw new AulaError(
        auto.error || 'Moodle rechazó el autologin automático.',
        auto.waitSeconds ? 429 : 401,
        {
          code: auto.waitSeconds ? 'AUTOLOGIN_LOCKOUT' : 'AUTOLOGIN_FAILED',
          waitSeconds: auto.waitSeconds,
        },
      );
    }
    autologinLockoutUntilByUser.delete(idUser);

    const jar = new CookieJar();
    let target = auto.autologinUrl;
    let finalHtml = '';

    for (let hop = 0; hop < 6; hop++) {
      const u = new URL(target);
      if (u.protocol !== 'https:' || u.hostname !== AULA_HOST) {
        throw new AulaError('Moodle redirigió fuera del campus durante autologin.', 502);
      }
      const res = await fetch(target, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': WEB_UA,
          ...(jar.toHeader() ? { Cookie: jar.toHeader() } : {}),
        },
        signal: AbortSignal.timeout(15_000),
      });
      jar.absorbResponse(res);

      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const loc = res.headers.get('location');
        if (!loc) break;
        target = new URL(loc, target).toString();
        continue;
      }

      finalHtml = await res.text();
      break;
    }

    let moodleCookie = jar.get(COOKIE_NAME) || '';
    let lbsRoute = jar.get(LBS_COOKIE_NAME) || null;
    let cfg = extractMoodleCfg(finalHtml);

    if (!cfg.sesskey && moodleCookie) {
      const resCourses = await fetch(`${AULA_BASE_URL}/my/courses.php`, {
        headers: {
          'User-Agent': WEB_UA,
          Cookie: buildAulaCookieHeader(moodleCookie, lbsRoute),
        },
        signal: AbortSignal.timeout(12_000),
      });
      jar.absorbResponse(resCourses);
      moodleCookie = jar.get(COOKIE_NAME) || moodleCookie;
      lbsRoute = jar.get(LBS_COOKIE_NAME) || lbsRoute;
      cfg = extractMoodleCfg(await resCourses.text());
    }

    if (!moodleCookie || !cfg.sesskey) {
      throw new AulaError('autologin.php no entregó una sesión web Moodle válida.', 401);
    }

    const nowIso = new Date().toISOString();
    const session: HotAulaWebSession = {
      moodleCookie,
      lbsRoute,
      sesskey: cfg.sesskey,
      moodleUserId: cfg.userid || payload.moodle_userid,
      lastPingMs: Date.now(),
      mintedAt: nowIso,
    };
    hotWebSessions.set(idUser, session);
    await persistWebSession(idUser, payload, session);
    return session;
  })().finally(() => {
    mintingInflight.delete(idUser);
  });

  mintingInflight.set(idUser, promise);
  return promise;
}

export async function pingAulaWebSession(
  idUser: string,
  options?: { allowAutoMint?: boolean },
): Promise<{
  ok: boolean;
  mode: 'touch' | 'minted' | 'ws-only' | 'lockout';
  lastPingAt: string;
  waitSeconds?: number;
}> {
  const conn = await getAulaConnection(idUser);
  const payload = conn.conexion;

  const candidate: HotAulaWebSession | null =
    hotWebSessions.get(idUser) ||
    (payload.web_session?.moodle_cookie && payload.web_session?.sesskey
      ? {
          moodleCookie: payload.web_session.moodle_cookie,
          lbsRoute: payload.web_session.lbs_route ?? null,
          sesskey: payload.web_session.sesskey,
          moodleUserId: payload.web_session.moodle_userid || payload.moodle_userid,
          lastPingMs: Date.parse(payload.web_session.last_ping_at || '0') || 0,
          mintedAt: payload.web_session.minted_at || new Date().toISOString(),
        }
      : null);

  if (candidate) {
    const check = await touchSessionCandidate(candidate);
    if (check.alive) {
      hotWebSessions.set(idUser, check.updated);
      await persistWebSession(idUser, payload, check.updated);
      return {
        ok: true,
        mode: 'touch',
        lastPingAt: new Date(check.updated.lastPingMs).toISOString(),
      };
    }
  }

  if (options?.allowAutoMint === false) {
    return {
      ok: false,
      mode: 'ws-only',
      lastPingAt: new Date().toISOString(),
    };
  }

  try {
    const minted = await mintWebSessionFromPrivateToken(idUser, payload);
    return {
      ok: true,
      mode: 'minted',
      lastPingAt: new Date(minted.lastPingMs).toISOString(),
    };
  } catch (err) {
    if (err instanceof AulaError && err.code === 'AUTOLOGIN_LOCKOUT') {
      return {
        ok: false,
        mode: 'lockout',
        waitSeconds: err.waitSeconds,
        lastPingAt: new Date().toISOString(),
      };
    }
    throw err;
  }
}

export async function ensureActiveAulaWebSession(
  idUser: string,
  options?: { forceCheck?: boolean },
): Promise<HotAulaWebSession> {
  const hot = hotWebSessions.get(idUser);
  if (!options?.forceCheck && hot && Date.now() - hot.lastPingMs < 10 * 60 * 1000) {
    return hot;
  }

  const conn = await getAulaConnection(idUser);
  const payload = conn.conexion;

  const candidate: HotAulaWebSession | null =
    hot ||
    (payload.web_session?.moodle_cookie && payload.web_session?.sesskey
      ? {
          moodleCookie: payload.web_session.moodle_cookie,
          lbsRoute: payload.web_session.lbs_route ?? null,
          sesskey: payload.web_session.sesskey,
          moodleUserId: payload.web_session.moodle_userid || payload.moodle_userid,
          lastPingMs: Date.parse(payload.web_session.last_ping_at || '0') || 0,
          mintedAt: payload.web_session.minted_at || new Date().toISOString(),
        }
      : null);

  if (candidate) {
    const check = await touchSessionCandidate(candidate);
    if (check.alive) {
      hotWebSessions.set(idUser, check.updated);
      return check.updated;
    }
  }

  return mintWebSessionFromPrivateToken(idUser, payload);
}

// Cliente Web seguro con autorenovación ante HTTP 401 / redirección a /login/
async function aulaWebRequest(
  idUser: string,
  method: 'GET' | 'POST',
  pathOrUrl: string,
  opts?: {
    body?: BodyInit;
    headers?: Record<string, string>;
    timeoutMs?: number;
    retryOnExpired?: boolean;
  },
): Promise<{ status: number; url: string; contentType: string; html: string; bytes: Uint8Array }> {
  const retryOnExpired = opts?.retryOnExpired ?? true;

  const runOnce = async (session: HotAulaWebSession) => {
    let target = pathOrUrl.startsWith('http')
      ? pathOrUrl
      : `${AULA_BASE_URL}/${pathOrUrl.replace(/^\/+/, '')}`;
    const jar = new CookieJar({
      [COOKIE_NAME]: session.moodleCookie,
      ...(session.lbsRoute ? { [LBS_COOKIE_NAME]: session.lbsRoute } : {}),
    });

    let curMethod = method;
    let curBody = opts?.body;

    for (let hop = 0; hop < 5; hop++) {
      const u = new URL(target);
      if (u.protocol !== 'https:' || u.hostname !== AULA_HOST) {
        throw new AulaError('Moodle redirigió fuera del campus.', 502);
      }
      if (u.pathname.startsWith('/login/')) {
        throw new AulaError('La sesión web Moodle expiró.', 401);
      }

      const res = await fetch(target, {
        method: curMethod,
        redirect: 'manual',
        headers: {
          'User-Agent': WEB_UA,
          Accept: 'text/html,application/json,*/*;q=0.8',
          ...(opts?.headers || {}),
          Cookie: jar.toHeader(),
        },
        body: curMethod === 'POST' ? curBody : undefined,
        signal: AbortSignal.timeout(opts?.timeoutMs ?? 15_000),
      });
      jar.absorbResponse(res);

      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const loc = res.headers.get('location');
        if (!loc) break;
        target = new URL(loc, target).toString();
        if (res.status === 303 || (curMethod === 'POST' && (res.status === 301 || res.status === 302))) {
          curMethod = 'GET';
          curBody = undefined;
        }
        continue;
      }

      if (res.status === 401 || res.status === 403) {
        throw new AulaError('Sesión vencida o permiso insuficiente en Moodle.', 401);
      }
      if (res.status >= 400) {
        throw new AulaError(`Moodle respondió HTTP ${res.status}.`, 502);
      }

      const contentType = res.headers.get('content-type') || 'text/html';
      const bytes = new Uint8Array(await res.arrayBuffer());
      const html = contentType.toLowerCase().includes('text') || contentType.toLowerCase().includes('json')
        ? Buffer.from(bytes).toString('utf8')
        : '';

      if (html && (html.includes('name="logintoken"') || html.includes('id="loginbtn"'))) {
        throw new AulaError('Moodle solicita iniciar sesión de nuevo.', 401);
      }

      const nextCookie = jar.get(COOKIE_NAME);
      const nextLbs = jar.get(LBS_COOKIE_NAME);
      if (nextCookie || nextLbs) {
        hotWebSessions.set(idUser, {
          ...session,
          moodleCookie: nextCookie || session.moodleCookie,
          lbsRoute: nextLbs || session.lbsRoute,
          lastPingMs: Date.now(),
        });
      }

      return { status: res.status, url: res.url || target, contentType, html, bytes };
    }

    throw new AulaError('Demasiadas redirecciones en Moodle.', 502);
  };

  let session = await ensureActiveAulaWebSession(idUser);
  try {
    return await runOnce(session);
  } catch (err) {
    if (retryOnExpired && err instanceof AulaError && err.status === 401) {
      hotWebSessions.delete(idUser);
      const conn = await getAulaConnection(idUser);
      session = await mintWebSessionFromPrivateToken(idUser, conn.conexion);
      return await runOnce(session);
    }
    throw err;
  }
}

async function aulaWebAjax<T = Record<string, unknown>>(
  idUser: string,
  methodname: string,
  args: Record<string, unknown>,
): Promise<T> {
  const session = await ensureActiveAulaWebSession(idUser);
  const res = await aulaWebRequest(
    idUser,
    'POST',
    `/lib/ajax/service.php?sesskey=${encodeURIComponent(session.sesskey)}`,
    {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([{ index: 0, methodname, args }]),
    },
  );
  const arr = JSON.parse(res.html) as Array<{ error?: boolean; exception?: { message?: string }; data?: T }>;
  const item = arr[0];
  if (!item || item.error) {
    throw new AulaError(
      item?.exception?.message || `Error AJAX ${methodname}`,
      502,
    );
  }
  return (item.data ?? {}) as T;
}

// ============================================================
// Parsers HTML puros (Moodle 4.x + RemUI)
// ============================================================
export function parseCoursesHtml(html: string): AulaCourse[] {
  const $ = cheerio.load(html);
  const found = new Map<number, AulaCourse>();
  $('a[href*="/course/view.php?id="]').each((_, a) => {
    const href = normalizeCampusLink($(a).attr('href'));
    let name = cleanText($(a).text());
    if (!href || !name || ['ver curso', 'view course'].includes(name.toLowerCase())) return;
    const idStr = new URL(href).searchParams.get('id') || '';
    if (!/^\d+$/.test(idStr)) return;
    const id = Number.parseInt(idStr, 10);
    name = name.replace(/^(Nombre del curso|Course name)\s*/i, '');
    const prev = found.get(id);
    if (!prev || name.length > prev.name.length) {
      found.set(id, {
        id,
        name,
        teacher: '',
        url: href,
        progress: null,
        classification: 'unknown',
      });
    }
  });
  return Array.from(found.values());
}

export function parseCourseStructureHtml(html: string) {
  const $ = cheerio.load(html);
  const sections: Array<{
    id: string;
    name: string;
    activities: Array<{
      id: number;
      type: string;
      name: string;
      url: string;
      dates: string[];
      subsection: string | null;
      due: string | null;
      status: string | null;
      grade: string | null;
    }>;
    modules: Array<{
      id: number;
      type: string;
      name: string;
      url: string;
      dates: string[];
      subsection: string | null;
      due: string | null;
      status: string | null;
      grade: string | null;
    }>;
  }> = [];
  const seen = new Set<string>();

  $('li.section').each((_, section) => {
    if ($(section).parents('li.section').length > 0) return;
    const heading = $(section).find('h2, h3, h4').first();
    const title = cleanText(heading.text()) || $(section).attr('id') || 'Sección';
    const activities: Array<{
      id: number;
      type: string;
      name: string;
      url: string;
      dates: string[];
      subsection: string | null;
      due: string | null;
      status: string | null;
      grade: string | null;
    }> = [];

    $(section)
      .find('li.activity')
      .each((__, act) => {
        const classes = $(act).attr('class') || '';
        const typMatch = classes.match(/modtype_(\w+)/);
        const typ = typMatch?.[1] || 'other';
        if (typ === 'label' || typ === 'subsection') return;

        const link = $(act).find('a.aalink[href], a[href*="/mod/"]').first();
        const href = link.length ? normalizeCampusLink(link.attr('href')) : null;
        const modMatch = ($(act).attr('id') || '').match(/module-(\d+)/);
        const cmid =
          modMatch?.[1] || (href ? new URL(href).searchParams.get('id') || '' : '');
        if (!href || !cmid || seen.has(cmid)) return;
        seen.add(cmid);

        const nameNode = link.find('.instancename').first();
        let name = '';
        if (nameNode.length) {
          const clone = nameNode.clone();
          clone.find('.accesshide, .visually-hidden').remove();
          name = cleanText(clone.text());
        } else {
          name = cleanText(link.text());
        }
        name = name.replace(
          /\s+(Archivo|Tarea|Foro|URL|Cuestionario|Google Meet™ para Moodle)$/i,
          '',
        );

        let dates = $(act)
          .find("[data-region='activity-dates'] .description-inner > div, .date-item")
          .map((___, dEl) => cleanText($(dEl).text()))
          .get()
          .filter(Boolean);
        if (dates.length === 0) {
          dates = cleanText($(act).text())
            .split('\n')
            .map((s) => s.trim())
            .filter((s) => /^(Apertura:|Cierre:|Abrió:|Cerró:|Entrega al)/i.test(s));
        }
        dates = Array.from(new Set(dates));

        let subsection: string | null = null;
        const sub = $(act).closest('li.modtype_subsection');
        const parentSection = $(act).closest('li.section');
        if (sub.length || (parentSection.length && parentSection[0] !== section)) {
          const subHeading = sub.length ? sub.find('h2, h3, h4, h5').first() : null;
          subsection =
            cleanText(subHeading?.text()) ||
            cleanText(parentSection.find('.sectionname').first().text()) ||
            null;
        }

        activities.push({
          id: Number.parseInt(cmid, 10),
          type: typ,
          name,
          url: href,
          dates,
          subsection,
          due: null,
          status: null,
          grade: null,
        });
      });

    const modsWithMirror = activities;
    sections.push({
      id: $(section).attr('id') || '',
      name: title,
      activities: modsWithMirror,
      modules: modsWithMirror,
    });
  });

  const rawHeading = cleanText($('h1').first().text());
  return {
    name: rawHeading ? purifyCourseName(rawHeading).name : '',
    raw_name: rawHeading,
    sections,
    activity_count: seen.size,
  };
}

export function parseOverviewHtml(html: string) {
  const $ = cheerio.load(html);
  const result: Record<
    string,
    {
      due: string | null;
      due_timestamp: number | null;
      status: string | null;
      grade: string | null;
    }
  > = {};

  $('tr[data-mdl-overview-cmid]').each((_, row) => {
    const cmid = $(row).attr('data-mdl-overview-cmid');
    if (!cmid) return;
    const items: Record<string, string> = {};
    let dueTimestamp: number | null = null;

    $(row)
      .find('[data-mdl-overview-item]')
      .each((__, td) => {
        const key = $(td).attr('data-mdl-overview-item') || '';
        if (!key) return;
        items[key] = cleanText($(td).text());
        if (key === 'duedate') {
          const stamp = $(td).attr('data-mdl-overview-value') || '';
          if (/^\d+$/.test(stamp) && Number(stamp) > 0) {
            dueTimestamp = Number(stamp);
          }
        }
      });

    result[cmid] = {
      due: items.duedate || null,
      due_timestamp: dueTimestamp,
      status: items.submissionstatus || null,
      grade: items['Calificación'] || items.grade || null,
    };
  });

  return result;
}

export function parseTablesHtml(html: string) {
  const $ = cheerio.load(html);
  const main = $('[role="main"], main, #region-main').first();
  const root: cheerio.Cheerio<any> = main.length ? main : $('body').length ? $('body') : $.root();
  const tables: Array<{ headers: string[]; rows: string[][] }> = [];

  root.find('table').each((_, tbl) => {
    const headers = $(tbl)
      .find('thead th')
      .map((__, th) => cleanText($(th).text()))
      .get();
    const rows: string[][] = [];
    $(tbl)
      .find('tbody tr')
      .each((__, tr) => {
        const vals = $(tr)
          .children('th, td')
          .map((___, c) => cleanText($(c).text()))
          .get();
        if (vals.some(Boolean)) rows.push(vals);
      });
    tables.push({ headers, rows });
  });

  return tables;
}

export interface AulaRubricLevel {
  definition: string;
  score: string;
  checked: boolean;
}

export interface AulaRubricCriterion {
  criterion: string;
  remark?: string;
  max_points?: number;
  levels: AulaRubricLevel[];
}

export function parseRubricFromHtml($: cheerio.CheerioAPI): AulaRubricCriterion[] {
  const criteria: AulaRubricCriterion[] = [];

  $('table.criteria tr.criterion').each((_, tr) => {
    const descCell = $(tr).find('td.description').first();
    const criterion = cleanText(descCell.text());
    if (!criterion) return;

    const levels: AulaRubricLevel[] = [];
    let maxPts = 0;

    $(tr)
      .find('td.level')
      .each((__, td) => {
        const definition = cleanText($(td).find('.definition').text() || $(td).text());
        const scoreRaw = cleanText($(td).find('.scorevalue').text());
        const checked =
          $(td).hasClass('checked') ||
          $(td).attr('aria-checked') === 'true' ||
          $(td).find('.checked').length > 0;
        const num = Number.parseFloat(scoreRaw.replace(',', '.'));
        if (Number.isFinite(num) && num > maxPts) maxPts = num;
        if (definition || scoreRaw) {
          levels.push({
            definition: definition || `${scoreRaw} pts`,
            score: scoreRaw,
            checked,
          });
        }
      });

    const remark = cleanText($(tr).find('td.remark').first().text()) || undefined;
    if (levels.length > 0 || remark) {
      criteria.push({
        criterion,
        ...(remark ? { remark } : {}),
        ...(maxPts > 0 ? { max_points: maxPts } : {}),
        levels,
      });
    }
  });

  if (criteria.length === 0) {
    $('.gradingform_guide .criterion').each((_, el) => {
      const criterion = cleanText($(el).find('.description, .name').first().text());
      if (!criterion) return;
      const remark = cleanText($(el).find('.remark').first().text()) || undefined;
      const scoreRaw = cleanText($(el).find('.score, .maxscore').first().text());
      const num = Number.parseFloat(scoreRaw.replace(',', '.'));
      criteria.push({
        criterion,
        ...(remark ? { remark } : {}),
        ...(Number.isFinite(num) && num > 0 ? { max_points: num } : {}),
        levels: scoreRaw ? [{ definition: 'Puntaje asignado', score: scoreRaw, checked: Boolean(remark) }] : [],
      });
    });
  }

  return criteria;
}

export function parseAssignmentHtml(html: string) {
  const $ = cheerio.load(html);
  const main = $('#region-main, [role="main"], main').first();
  const root: cheerio.Cheerio<any> = main.length ? main : $('body').length ? $('body') : $.root();
  const intro = root.find('#intro, .activity-description').first();
  const introClone = intro.length ? intro.clone() : null;
  if (introClone) {
    introClone
      .find('.ygtvitem, .fileuploadsubmission, .fileuploadsubmissiontime, a[href*="/pluginfile.php/"]')
      .remove();
  }
  const instructions = introClone ? cleanText(introClone.text()) : '';
  const dates = $('.date-item')
    .map((_, d) => cleanText($(d).text()))
    .get()
    .filter(Boolean);

  const files: Array<{ name: string; url: string; kind: string; date: string | null }> = [];
  const areas: Array<[cheerio.Cheerio<any>, string]> = [
    [intro, 'instruction'],
    [root.find('.submissionstatustable').first(), 'submission'],
    [root.find('.feedback').first(), 'feedback'],
  ];

  for (const [area, kind] of areas) {
    if (!area.length) continue;
    area.find('a[href*="/pluginfile.php/"]').each((_, a) => {
      const href = normalizeCampusLink($(a).attr('href'));
      if (!href || files.some((f) => f.url === href)) return;
      const container = $(a).closest('.fileuploadsubmission');
      const stamp = container.length ? container.next('.fileuploadsubmissiontime') : null;
      const nameFromPath = decodeURIComponent(new URL(href).pathname.split('/').pop() || 'archivo');
      files.push({
        name: cleanText($(a).text()) || nameFromPath,
        url: href,
        kind,
        date: cleanText(stamp?.text()) || null,
      });
    });
  }

  const readRows = (selector: string) => {
    const area = root.find(selector).first();
    const tbody = area.find('table.generaltable tbody').first();
    const rows: Array<{ label: string; value: string }> = [];
    if (!tbody.length) return rows;
    tbody.children('tr').each((_, tr) => {
      const key = cleanText($(tr).children('th').first().text());
      const cell = $(tr).children('td').first();
      if (
        !key ||
        !cell.length ||
        key === 'Archivos enviados' ||
        key === 'Anotar PDF' ||
        /criterios de calificaci|r[uú]brica|gu[ií]a de evaluaci|grading criteria/i.test(key)
      ) {
        return;
      }
      if (key === 'Comentarios de la entrega') {
        const cnt = cleanText(cell.find('.comment-link-count').text());
        rows.push({ label: key, value: cnt ? `${cnt} comentario(s)` : '' });
      } else {
        rows.push({ label: key, value: cleanText(cell.text()) });
      }
    });
    return rows;
  };

  const actions = root
    .find('.singlebutton button')
    .map((_, b) => cleanText($(b).text()))
    .get()
    .filter((txt) => ['Agregar entrega', 'Editar entrega', 'Borrar entrega'].includes(txt));

  const rubric = parseRubricFromHtml($);

  return {
    instructions,
    dates,
    submission: readRows('.submissionstatustable'),
    feedback: readRows('.feedback'),
    rubric,
    files,
    moodle_action: actions[0] ?? null,
    moodle_actions: actions,
  };
}

export function classifyAssignmentState(
  detail: ReturnType<typeof parseAssignmentHtml>,
  overview?: { status?: string | null; due?: string | null; due_timestamp?: number | null },
  nowSec = Math.floor(Date.now() / 1000),
) {
  const facts = new Map(detail.submission.map((r) => [r.label.toLowerCase(), r.value]));
  const status = facts.get('estado de la entrega') || overview?.status || '';
  const remaining = facts.get('tiempo restante') || '';
  const lowStatus = status.toLowerCase();
  const sent =
    lowStatus.includes('enviado para calificar') || lowStatus.includes('submitted for grading');
  const draft = lowStatus.includes('borrador') || lowStatus.includes('draft');
  const dueTs = overview?.due_timestamp ?? null;
  const overdue =
    (typeof dueTs === 'number' && dueTs > 0 && dueTs < nowSec) ||
    /retrasad|vencid|overdue/i.test(remaining);

  let state: 'submitted' | 'draft' | 'ready' | 'closed_overdue' | 'closed_other' | 'unknown';
  if (sent) state = 'submitted';
  else if (draft) state = 'draft';
  else if (detail.moodle_action === 'Agregar entrega' || detail.moodle_action === 'Editar entrega') {
    state = 'ready';
  } else if (
    overdue &&
    (lowStatus.includes('no se han realizado envíos') ||
      lowStatus.includes('no submissions') ||
      lowStatus.includes('no attempts'))
  ) {
    state = 'closed_overdue';
  } else if (!status) {
    state = 'unknown';
  } else {
    state = 'closed_other';
  }

  return {
    state,
    status: status || 'Sin estado visible',
    remaining,
    due:
      overview?.due ||
      detail.dates.find((d) => d.toLowerCase().includes('cierre')) ||
      '',
    due_timestamp: dueTs,
  };
}

export function computeUrgency(
  state: string,
  dueTimestamp: number | null | undefined,
  nowSec = Math.floor(Date.now() / 1000),
): { urgency: 'entregada' | 'critica' | 'alta' | 'media' | 'normal' | 'cerrada'; remaining_seconds: number | null } {
  if (state === 'submitted') return { urgency: 'entregada', remaining_seconds: null };
  if (state === 'closed_overdue' || state === 'closed_other') {
    return {
      urgency: 'cerrada',
      remaining_seconds: dueTimestamp ? dueTimestamp - nowSec : null,
    };
  }
  if (!dueTimestamp || dueTimestamp <= 0) {
    return { urgency: 'normal', remaining_seconds: null };
  }
  const diff = dueTimestamp - nowSec;
  if (diff <= 0) return { urgency: 'critica', remaining_seconds: diff };
  if (diff <= 24 * 3600) return { urgency: 'critica', remaining_seconds: diff };
  if (diff <= 72 * 3600) return { urgency: 'alta', remaining_seconds: diff };
  if (diff <= 7 * 86400) return { urgency: 'media', remaining_seconds: diff };
  return { urgency: 'normal', remaining_seconds: diff };
}

export function parseParticipantsHtml(html: string, courseId: number) {
  const $ = cheerio.load(html);
  const table = $('#participants, table').first();
  const rows: string[][] = [];
  const seen = new Set<string>();
  const pages = new Set<number>([0]);
  const meta = $('[data-region="core_table/dynamic"][data-table-handler="participants"]').first();
  const totalRaw = meta.attr('data-table-total-rows') || '';
  const total = /^\d+$/.test(totalRaw) ? Number.parseInt(totalRaw, 10) : null;
  const sizeRaw = meta.attr('data-table-page-size') || '50';
  const size = /^\d+$/.test(sizeRaw) && Number(sizeRaw) > 0 ? Number(sizeRaw) : 50;

  if (total !== null) {
    const numPages = Math.min(10001, Math.max(1, Math.ceil(total / size)));
    for (let i = 0; i < numPages; i++) pages.add(i);
  }

  if (table.length) {
    table.find('tbody tr').each((_, tr) => {
      const link = $(tr)
        .find('a[href*="/user/view.php"], a[href*="/user/profile.php"]')
        .filter((__, a) => Boolean(cleanText($(a).text())))
        .first();
      const name = cleanText(link.text());
      const href = link.attr('href') || '';
      const userKey = href ? new URL(href, AULA_BASE_URL).searchParams.get('id') || name : '';
      if (!name || seen.has(userKey)) return;
      seen.add(userKey);
      rows.push([
        name,
        cleanText($(tr).find('.c2').text()),
        cleanText($(tr).find('.c3').text()),
        cleanText($(tr).find('.c4').text()),
      ]);
    });
  }

  $('a[href*="page="]').each((_, a) => {
    try {
      const u = new URL($(a).attr('href') || '', AULA_BASE_URL);
      if (
        u.hostname === AULA_HOST &&
        u.pathname === '/user/index.php' &&
        u.searchParams.get('id') === String(courseId)
      ) {
        const p = u.searchParams.get('page') || '';
        if (/^\d+$/.test(p) && Number(p) <= 10000) pages.add(Number(p));
      }
    } catch {
      // ignore invalid url
    }
  });

  return {
    tables: [
      {
        headers: ['Apellido(s) / Nombre', 'Roles', 'Grupos', 'Último acceso al curso'],
        rows,
      },
    ],
    total,
    pages: Array.from(pages).sort((a, b) => a - b),
    warnings: table.length ? [] : ['La tabla de participantes todavía no está en este HTML.'],
  };
}

function parseAssignmentFormHtml(html: string, cmid: number, userid: number) {
  const $ = cheerio.load(html);
  const form = $('form[id^="mform"]').first();
  if (!form.length || (form.attr('method') || '').toLowerCase() !== 'post') {
    throw new AulaError('Moodle no mostró un formulario de entrega compatible.', 502);
  }
  const hidden: Record<string, string> = {};
  form.find('input[type="hidden"][name]').each((_, inp) => {
    const n = $(inp).attr('name');
    if (n) hidden[n] = $(inp).attr('value') || '';
  });

  if (hidden.id !== String(cmid) || hidden.action !== 'savesubmission') {
    throw new AulaError('La entrega abierta no corresponde a esta actividad.', 502);
  }
  if (!['0', String(userid)].includes(hidden.userid || '')) {
    throw new AulaError('Moodle mostró una entrega de otro usuario.', 403);
  }

  const foundOptions: Array<Record<string, any>> = [];
  const marker = 'M.form_filemanager.init(Y,';
  $('script').each((_, sc) => {
    if (foundOptions.length > 0) return;
    const src = $(sc).html() || $(sc).text() || '';
    const at = src.indexOf(marker);
    if (at < 0) return;
    const braceStart = src.indexOf('{', at + marker.length);
    if (braceStart < 0) return;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = braceStart; i < src.length; i++) {
      const ch = src[i]!;
      if (esc) {
        esc = false;
        continue;
      }
      if (ch === '\\') {
        esc = true;
        continue;
      }
      if (ch === '"') {
        inStr = !inStr;
        continue;
      }
      if (inStr) continue;
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            const candidate = JSON.parse(src.slice(braceStart, i + 1)) as Record<string, any>;
            if (candidate.target === 'id_files_filemanager') foundOptions.push(candidate);
          } catch {
            // ignore
          }
          break;
        }
      }
    }
  });

  const options = foundOptions[0];
  if (!options) {
    throw new AulaError('Moodle no publicó los límites del gestor de archivos.', 502);
  }

  const repos = (options.filepicker?.repositories ?? {}) as Record<string, any>;
  const uploadRepo = Object.values(repos).find((r) => r?.type === 'upload');
  if (!uploadRepo || String(options.context?.instanceid) !== String(cmid)) {
    throw new AulaError('La configuración de archivos de Moodle no corresponde a esta tarea.', 502);
  }

  return {
    itemid: parsePositiveInt(options.itemid, 'itemid'),
    contextid: parsePositiveInt(options.context?.id, 'contextid'),
    repo_id: parsePositiveInt(uploadRepo.id, 'repo_id'),
    client_id: String(options.client_id || ''),
    maxbytes: Number(options.maxbytes || 0),
    maxfiles: Number(options.maxfiles || -1),
    filecount: Number(options.filecount || 0),
    areamaxbytes: Number(options.areamaxbytes ?? -1),
    author: String(options.author || '').slice(0, 200),
    lastmodified: hidden.lastmodified || '',
    userid: hidden.userid || '0',
    form_marker: hidden._qf__mod_assign_submission_form || '1',
    expanded: hidden.mform_isexpanded_id_submissionheader || '1',
    form_sesskey: hidden.sesskey || '',
  };
}

function parseRemoveFormHtml(html: string, cmid: number, userid: number) {
  const $ = cheerio.load(html);
  const form = $('#region-main form[method="post"]')
    .filter((_, f) =>
      $(f)
        .find('input[type="hidden"]')
        .toArray()
        .some((x) => $(x).attr('name') === 'action' && $(x).attr('value') === 'removesubmission'),
    )
    .first();

  if (!form.length) {
    throw new AulaError('Moodle no mostró confirmación para borrar esta entrega.', 502);
  }

  const hidden: Record<string, string> = {};
  form.find('input[type="hidden"][name]').each((_, inp) => {
    const n = $(inp).attr('name');
    if (n) hidden[n] = $(inp).attr('value') || '';
  });

  if (
    hidden.id !== String(cmid) ||
    hidden.action !== 'removesubmission' ||
    !['0', String(userid)].includes(hidden.userid || '') ||
    !hidden.sesskey
  ) {
    throw new AulaError('La confirmación de eliminación no corresponde a esta entrega.', 403);
  }

  return {
    id: hidden.id!,
    action: hidden.action!,
    sesskey: hidden.sesskey!,
    userid: hidden.userid!,
  };
}

function parseDraftListingPayload(payload: any) {
  if (!payload || typeof payload !== 'object' || payload.error || payload.e) {
    throw new AulaError('Moodle no pudo mostrar los archivos del borrador.', 502);
  }
  const count = payload.filecount;
  if (typeof count !== 'number' || count < 0 || count > 10000) {
    throw new AulaError('Moodle no informó cantidad válida de archivos en borrador.', 502);
  }
  const entries = Array.isArray(payload.list) ? payload.list : [];
  const names = Array.from(
    new Set(
      entries
        .filter((e: any) => e && e.filename && e.type !== 'folder')
        .map((e: any) => String(e.filename)),
    ),
  ).sort();
  return { filecount: count, names };
}

// ============================================================
// Helper compartido: Participantes / Docentes cacheados vía WS
// ============================================================
export interface PurifiedParticipant {
  id: number;
  name: string;
  raw_name: string;
  email: string;
  avatar_url: string | null;
  roles: string[];
  is_teacher: boolean;
  groups: string[];
  last_access: string | null;
  last_access_timestamp: number | null;
}

async function getEnrolledUsersCached(
  idUser: string,
  wstoken: string,
  courseId: number,
  forceRefresh = false,
): Promise<{
  teachers: PurifiedParticipant[];
  students: PurifiedParticipant[];
  participants: PurifiedParticipant[];
  total: number;
}> {
  const { value } = await globalCache.getOrFetch(
    `aula:enrolled:${idUser}:${courseId}`,
    10 * 60 * 1000,
    async () => {
      const rawUsers = await callMoodleWs<Array<Record<string, any>>>(
        wstoken,
        'core_enrol_get_enrolled_users',
        { courseid: courseId },
      );

      const list: PurifiedParticipant[] = (Array.isArray(rawUsers) ? rawUsers : []).map((u) => {
        const roles = Array.isArray(u.roles)
          ? u.roles.map((r: any) => String(r.shortname || r.name || '').toLowerCase()).filter(Boolean)
          : [];
        const isTeacher = roles.some((r) => /teacher|profesor|docente|manager/.test(r));
        const rawName = String(u.fullname || `${u.firstname || ''} ${u.lastname || ''}`).trim();
        const lastTs = Number(u.lastcourseaccess || u.lastaccess || 0) || null;
        return {
          id: Number(u.id),
          name: purifyTeacherName(rawName),
          raw_name: rawName,
          email: String(u.email || ''),
          avatar_url: String(u.profileimageurl || u.profileimageurlsmall || '') || null,
          roles,
          is_teacher: isTeacher,
          groups: Array.isArray(u.groups)
            ? u.groups.map((g: any) => String(g.name || '')).filter(Boolean)
            : [],
          last_access: lastTs ? formatTimestamp12hLima(lastTs).due_12h : null,
          last_access_timestamp: lastTs,
        };
      });

      const teachers = list
        .filter((p) => p.is_teacher)
        .sort((a, b) => a.name.localeCompare(b.name));
      const students = list
        .filter((p) => !p.is_teacher)
        .sort((a, b) => a.name.localeCompare(b.name));
      const participants = [...teachers, ...students];

      return {
        teachers,
        students,
        participants,
        total: participants.length,
      };
    },
    { forceRefresh, staleWhileRevalidateMs: 15 * 60 * 1000 },
  );

  return value;
}

// ============================================================
// CURSOS (WS-First + Docentes + Progreso real + Nombres purificados)
// ============================================================
export async function getAulaCourses(
  idUser: string,
  options?: { forceRefresh?: boolean },
): Promise<{ courses: AulaCourse[]; source: 'ws-fast' | 'web'; warnings: string[]; cacheHit: boolean }> {
  const { value, cacheHit } = await globalCache.getOrFetch(
    `aula:courses:v2:${idUser}`,
    120_000,
    async () => {
      const conn = await getAulaConnection(idUser);
      const { wstoken, moodle_userid } = conn.conexion;
      const warnings: string[] = [];

      // Fast Path A: WS Mobile en paralelo (todos los cursos + en progreso)
      try {
        const [allCoursesRes, inProgressRes] = await Promise.allSettled([
          callMoodleWs<Array<Record<string, any>>>(
            wstoken,
            'core_enrol_get_users_courses',
            { userid: moodle_userid },
          ),
          callMoodleWs<{ courses?: Array<Record<string, any>> }>(
            wstoken,
            'core_course_get_enrolled_courses_by_timeline_classification',
            { classification: 'inprogress', limit: 100, offset: 0, sort: 'fullname' },
          ),
        ]);

        const inProgressIds = new Set<number>();
        const inProgressMap = new Map<number, Record<string, any>>();
        if (inProgressRes.status === 'fulfilled' && Array.isArray(inProgressRes.value?.courses)) {
          for (const c of inProgressRes.value.courses) {
            const id = Number(c.id);
            if (id) {
              inProgressIds.add(id);
              inProgressMap.set(id, c);
            }
          }
        }

        const rawList =
          allCoursesRes.status === 'fulfilled' && Array.isArray(allCoursesRes.value)
            ? allCoursesRes.value
            : Array.from(inProgressMap.values());

        if (rawList.length > 0) {
          const nowSec = Math.floor(Date.now() / 1000);
          const baseCourses: AulaCourse[] = rawList.map((c): AulaCourse => {
            const id = Number(c.id);
            const meta = inProgressMap.get(id);
            const rawFull = String(c.fullname || c.displayname || meta?.fullname || id).trim();
            const rawShort = String(c.shortname || meta?.shortname || '').trim();
            const pure = purifyCourseName(rawFull, rawShort);

            const start = Number(c.startdate || meta?.startdate || 0) || null;
            const end = Number(c.enddate || meta?.enddate || 0) || null;
            let classification: AulaCourse['classification'] = 'unknown';
            if (inProgressIds.size > 0) {
              if (inProgressIds.has(id)) classification = 'inprogress';
              else if (start && start > nowSec) classification = 'future';
              else if (end && end > 0 && end < nowSec) classification = 'past';
              else classification = 'past';
            } else {
              if (end && end > 0 && end < nowSec) classification = 'past';
              else if (start && start > nowSec) classification = 'future';
              else classification = 'inprogress';
            }

            const rawProgress =
              typeof c.progress === 'number'
                ? c.progress
                : typeof meta?.progress === 'number'
                  ? meta.progress
                  : null;

            return {
              id,
              name: pure.name,
              raw_name: rawFull,
              shortname: pure.courseCode || rawShort,
              moodle_shortname: rawShort,
              course_code: pure.courseCode,
              section: pure.section,
              cycle: pure.cycle,
              campus: pure.campus,
              period: pure.period,
              teacher: '',
              url: `${AULA_BASE_URL}/course/view.php?id=${id}`,
              progress: rawProgress,
              progress_source: rawProgress !== null && rawProgress > 0 ? 'moodle' : 'none',
              classification,
              startdate: start,
              enddate: end,
              image: String(c.overviewfiles?.[0]?.fileurl || meta?.courseimage || '') || null,
            };
          });

          // Enriquecer cursos activos en paralelo: docentes + total tareas + ítems calificados
          const activeTarget = baseCourses.filter((c) => c.classification === 'inprogress');
          const targets = activeTarget.length > 0 ? activeTarget : baseCourses.slice(0, 8);
          const targetIds = targets.map((c) => c.id);

          const [assignStatsMap] = await Promise.all([
            (async () => {
              const map = new Map<number, number>();
              if (targetIds.length === 0) return map;
              try {
                const aRes = await callMoodleWs<{
                  courses?: Array<{ id: number; assignments?: Array<Record<string, any>> }>;
                }>(wstoken, 'mod_assign_get_assignments', {
                  courseids: targetIds,
                  includenotenrolledcourses: 0,
                });
                for (const rc of aRes.courses || []) {
                  map.set(Number(rc.id), Array.isArray(rc.assignments) ? rc.assignments.length : 0);
                }
              } catch {
                // Opcional
              }
              return map;
            })(),
            mapConcurrent(targets, 6, async (course) => {
              const [enrolledRes, gradesRes] = await Promise.allSettled([
                getEnrolledUsersCached(idUser, wstoken, course.id, options?.forceRefresh),
                course.progress === null || course.progress === 0
                  ? callMoodleWs<{ usergrades?: Array<{ gradeitems?: Array<Record<string, any>> }> }>(
                      wstoken,
                      'gradereport_user_get_grade_items',
                      { courseid: course.id, userid: moodle_userid },
                    )
                  : Promise.resolve(null),
              ]);

              if (enrolledRes.status === 'fulfilled') {
                const firstTeacher = enrolledRes.value.teachers[0];
                if (firstTeacher) {
                  course.teacher = firstTeacher.name;
                  course.teacher_raw = firstTeacher.raw_name;
                  course.teacher_email = firstTeacher.email;
                }
                course.participants_count = enrolledRes.value.total;
              }

              if (gradesRes.status === 'fulfilled' && gradesRes.value) {
                const rawItems = gradesRes.value.usergrades?.[0]?.gradeitems || [];
                const activityItems = rawItems.filter((it) => it.itemtype === 'mod');
                const gradedCount = activityItems.filter(
                  (it) => it.graderaw !== null && it.graderaw !== undefined,
                ).length;
                course.assignments_graded = gradedCount;
                course.assignments_total = activityItems.length;
              }
            }),
          ]);

          // Reconciliar assignments_total + calcular progreso y fallback temporal cuando Promise.all ya resolvió
          for (const course of baseCourses) {
            const wsAssignTotal = assignStatsMap.get(course.id);
            const totalAssign = Math.max(wsAssignTotal ?? 0, course.assignments_total ?? 0);
            if (wsAssignTotal !== undefined || course.assignments_total !== undefined) {
              course.assignments_total = totalAssign;
            }
            if (
              (course.progress === null || course.progress === 0) &&
              totalAssign > 0 &&
              course.assignments_graded !== undefined
            ) {
              course.progress = Math.min(100, Math.round((course.assignments_graded / totalAssign) * 100));
              course.progress_source = 'assignments';
            }
            if (course.progress === null && course.startdate && course.enddate && course.enddate > course.startdate) {
              const ratio = (nowSec - course.startdate) / (course.enddate - course.startdate);
              course.progress = Math.max(0, Math.min(100, Math.round(ratio * 100)));
              course.progress_source = 'calendar';
            }
          }

          baseCourses.sort((a, b) => {
            if (a.classification === 'inprogress' && b.classification !== 'inprogress') return -1;
            if (b.classification === 'inprogress' && a.classification !== 'inprogress') return 1;
            return a.name.localeCompare(b.name);
          });

          return { courses: baseCourses, source: 'ws-fast' as const, warnings };
        }
      } catch (err) {
        warnings.push(
          `WS cursos no disponible (${err instanceof Error ? err.message : String(err)}); usando sesión web.`,
        );
      }

      // Path B: Sesión web RemUI AJAX + HTML fallback
      const page = await aulaWebRequest(idUser, 'GET', '/my/courses.php');
      let courses: AulaCourse[] = parseCoursesHtml(page.html).map((c) => {
        const pure = purifyCourseName(c.name, c.shortname);
        return { ...c, name: pure.name, raw_name: c.name, shortname: pure.courseCode || c.shortname };
      });
      try {
        const remuiCourses: AulaCourse[] = [];
        const seen = new Set<number>();
        for (let offset = 0; offset < 500; offset += 50) {
          const batchData = await aulaWebAjax<{ courses?: Array<Record<string, any>> }>(
            idUser,
            'theme_remui_get_myoverviewcourses',
            {
              offset,
              limit: 50,
              classification: 'all',
              sort: 'fullname',
              customfieldname: '',
              customfieldvalue: '',
            },
          );
          const batch = Array.isArray(batchData.courses) ? batchData.courses : [];
          for (const c of batch) {
            const cid = Number(c.id);
            if (!cid || seen.has(cid)) continue;
            seen.add(cid);
            let instructor: Record<string, unknown> = {};
            if (typeof c.instructor === 'string') {
              try {
                instructor = JSON.parse(c.instructor);
              } catch {
                instructor = {};
              }
            } else if (c.instructor && typeof c.instructor === 'object') {
              instructor = c.instructor as Record<string, unknown>;
            }
            const rawFull = String(c.fullname || cid).trim();
            const rawShort = String(c.shortname || '').trim();
            const pure = purifyCourseName(rawFull, rawShort);
            remuiCourses.push({
              id: cid,
              name: pure.name,
              raw_name: rawFull,
              shortname: pure.courseCode || rawShort,
              moodle_shortname: rawShort,
              course_code: pure.courseCode,
              section: pure.section,
              teacher: purifyTeacherName(String(instructor.name || '')),
              teacher_raw: String(instructor.name || ''),
              url: `${AULA_BASE_URL}/course/view.php?id=${cid}`,
              progress: typeof c.progress === 'number' ? c.progress : null,
              classification: c.enddate && Number(c.enddate) < Date.now() / 1000 ? 'past' : 'inprogress',
              image: String(c.courseimage || '') || null,
            });
          }
          if (batch.length < 50) break;
        }
        if (remuiCourses.length > 0) courses = remuiCourses;
      } catch {
        warnings.push('Se usó el listado HTML de /my/courses.php.');
      }

      return { courses, source: 'web' as const, warnings };
    },
    { forceRefresh: options?.forceRefresh, staleWhileRevalidateMs: 300_000 },
  );

  if (!cacheHit && value.courses.length > 0) {
    captureCoursesIntoVoiceBank(
      value.courses.map((c) => ({
        nombre: c.name,
        moodleCourseId: String(c.id),
        docente: c.teacher || undefined,
      })),
    );
  }

  return { ...value, cacheHit };
}

// ============================================================
// RADAR ULTRA-RÁPIDO DE TAREAS Y ENTREGAS (WS-Fast + Web Fallback)
// ============================================================
export async function scanAulaRadar(
  idUser: string,
  options?: { forceRefresh?: boolean; includePast?: boolean; concurrency?: number; courseId?: number },
) {
  const includePast = options?.includePast === true;
  const concurrency = Math.max(8, Math.min(options?.concurrency ?? 24, 28));
  const targetCourseId =
    options?.courseId && Number(options.courseId) > 0 ? Math.trunc(Number(options.courseId)) : null;
  const cacheKey = `aula:radar:v2:${idUser}:${includePast ? 'all' : 'active'}:${targetCourseId ?? 'all'}`;

  const { value, cacheHit } = await globalCache.getOrFetch(
    cacheKey,
    120_000,
    async () => {
      const started = performance.now();
      const conn = await getAulaConnection(idUser);
      const { wstoken } = conn.conexion;
      const nowSec = Math.floor(Date.now() / 1000);

      // Reutilizar caché de cursos al refrescar el radar (evita ~1s extra de recarga de cursos)
      const { courses } = await getAulaCourses(idUser, { forceRefresh: false });
      const activeCourses = includePast
        ? courses
        : courses.filter((c) => c.classification === 'inprogress' || c.classification === 'unknown');
      const baseCourses = activeCourses.length > 0 ? activeCourses : courses.slice(0, 15);
      const scopedCourses = targetCourseId
        ? courses.filter((c) => c.id === targetCourseId)
        : baseCourses;
      const targetCourses = scopedCourses.length > 0 ? scopedCourses : baseCourses;
      const courseIds = targetCourses.map((c) => c.id);
      const courseMap = new Map(targetCourses.map((c) => [c.id, c]));

      const errors: string[] = [];

      // Fast Path A: mod_assign_get_assignments (1 sola llamada para TODOS los cursos!) + calendar events en paralelo
      try {
        const [assignResp, calendarRes] = await Promise.all([
          callMoodleWs<{
            courses?: Array<{
              id: number;
              fullname?: string;
              assignments?: Array<Record<string, any>>;
            }>;
            warnings?: Array<{ message?: string }>;
          }>(wstoken, 'mod_assign_get_assignments', {
            courseids: courseIds,
            includenotenrolledcourses: 0,
          }),
          callMoodleWs<{ events?: Array<Record<string, any>> }>(
            wstoken,
            'core_calendar_get_action_events_by_timesort',
            { timesortfrom: nowSec - 7 * 86400, limitnum: 40 },
          ).catch(() => ({ events: [] })),
        ]);

        const rawCourses = Array.isArray(assignResp.courses) ? assignResp.courses : [];
        const allAssignments: Array<{
          assignId: number;
          cmid: number;
          courseId: number;
          courseName: string;
          title: string;
          dueTimestamp: number | null;
          cutoffDate: number | null;
          allowFrom: number | null;
          intro: string;
          nosubmissions: boolean;
        }> = [];

        for (const rc of rawCourses) {
          const cid = Number(rc.id);
          const courseObj = courseMap.get(cid);
          const rawName = String(rc.fullname || cid).trim();
          const courseName = courseObj?.name || purifyCourseName(rawName).name;
          for (const a of rc.assignments || []) {
            allAssignments.push({
              assignId: Number(a.id),
              cmid: Number(a.cmid),
              courseId: cid,
              courseName,
              title: String(a.name || '').trim(),
              dueTimestamp: Number(a.duedate) > 0 ? Number(a.duedate) : null,
              cutoffDate: Number(a.cutoffdate) > 0 ? Number(a.cutoffdate) : null,
              allowFrom:
                Number(a.allowsubmissionsfromdate) > 0
                  ? Number(a.allowsubmissionsfromdate)
                  : null,
              intro: cleanText(cheerio.load(String(a.intro || '')).text()).slice(0, 300),
              nosubmissions: Number(a.nosubmissions || 0) === 1,
            });
          }
        }

        // Skip detailed status query for tasks closed over 30 days ago unless includePast=true or scoped to a course
        // Tareas sin fecha límite (dueTimestamp === null) siempre se verifican
        const cutoffWindow = nowSec - 30 * 86400;
        const needStatus = allAssignments.filter((a) => {
          if (a.nosubmissions) return false;
          if (includePast || Boolean(targetCourseId)) return true;
          const hardEnd = a.cutoffDate || a.dueTimestamp;
          return !hardEnd || hardEnd >= cutoffWindow;
        });

        let apiCalls = 3; // courses + get_assignments + calendar
        const statusByAssignId = new Map<number, Record<string, any>>();
        const batchSubByAssignId = new Map<
          number,
          { status: string; files: string[]; timemodified?: number }
        >();

        const collectSubmissionFiles = (subObj: any): string[] => {
          if (!Array.isArray(subObj?.plugins)) return [];
          return subObj.plugins
            .flatMap((p: any) => p.fileareas || [])
            .flatMap((fa: any) => fa.files || [])
            .map((f: any) => String(f.filename || '').trim())
            .filter(Boolean);
        };

        const batchSubIds = allAssignments.filter((a) => !a.nosubmissions).map((a) => a.assignId);
        const batchPromise =
          batchSubIds.length > 0
            ? callMoodleWs<{
                assignments?: Array<{
                  assignmentid: number;
                  submissions?: Array<Record<string, any>>;
                }>;
              }>(wstoken, 'mod_assign_get_submissions', { assignmentids: batchSubIds }, 12_000)
                .then((res) => {
                  apiCalls++;
                  for (const item of res?.assignments || []) {
                    const subs = Array.isArray(item.submissions) ? item.submissions : [];
                    if (subs.length === 0) continue;
                    const chosen =
                      subs.find((s) => String(s?.status || '').toLowerCase() === 'submitted') ||
                      subs[0];
                    if (chosen) {
                      batchSubByAssignId.set(Number(item.assignmentid), {
                        status: String(chosen.status || '').toLowerCase(),
                        files: collectSubmissionFiles(chosen),
                        timemodified: Number(chosen.timemodified || 0) || undefined,
                      });
                    }
                  }
                })
                .catch(() => {})
            : Promise.resolve();

        await Promise.all([
          batchPromise,
          mapConcurrent(needStatus, concurrency, async (item) => {
            apiCalls++;
            try {
              const st = await callMoodleWs<Record<string, any>>(
                wstoken,
                'mod_assign_get_submission_status',
                { assignid: item.assignId },
                12_000,
              );
              statusByAssignId.set(item.assignId, st);
            } catch (err) {
              errors.push(
                `${item.courseName} / ${item.title}: ${err instanceof Error ? err.message : String(err)}`,
              );
            }
          }),
        ]);

        const rows = allAssignments.map((a) => {
          const st = statusByAssignId.get(a.assignId);
          const batchSub = batchSubByAssignId.get(a.assignId);
          const sub = st?.lastattempt?.submission;
          const teamSub = st?.lastattempt?.teamsubmission;
          const subStatus = String(sub?.status || '').toLowerCase();
          const teamStatus = String(teamSub?.status || '').toLowerCase();
          const batchStatus = String(batchSub?.status || '').toLowerCase();
          const effectiveStatus =
            subStatus === 'submitted' || teamStatus === 'submitted' || batchStatus === 'submitted'
              ? 'submitted'
              : subStatus === 'draft' || teamStatus === 'draft' || batchStatus === 'draft'
                ? 'draft'
                : subStatus || teamStatus || batchStatus;

          const graded = Boolean(
            st?.feedback?.grade?.grade !== undefined && st?.feedback?.grade?.grade !== null,
          );
          const cansubmit = Boolean(st?.lastattempt?.cansubmit);
          const canedit = Boolean(st?.lastattempt?.canedit);
          const locked = Boolean(st?.lastattempt?.locked);

          const submittedFiles = Array.from(
            new Set([
              ...collectSubmissionFiles(sub),
              ...collectSubmissionFiles(teamSub),
              ...(batchSub?.files || []),
            ]),
          );

          let state: 'ready' | 'draft' | 'submitted' | 'closed_overdue' | 'closed_other' | 'unknown';
          let humanStatus = 'Sin entregas';
          let deliveryLabel = 'Sin verificar';

          if (effectiveStatus === 'submitted') {
            state = 'submitted';
            humanStatus = graded ? 'Calificado' : 'Enviado para calificar';
            deliveryLabel = graded ? 'Calificado' : 'Entregado';
          } else if (effectiveStatus === 'draft') {
            state = 'draft';
            humanStatus = 'Borrador (no enviado)';
            deliveryLabel = 'Borrador';
          } else if (a.nosubmissions) {
            state = 'closed_other';
            humanStatus = 'Actividad sin entrega en línea';
            deliveryLabel = 'Cerrado';
          } else if (cansubmit || canedit) {
            state = 'ready';
            humanStatus = 'Disponible para entregar';
            deliveryLabel = 'No entregado';
          } else if (a.dueTimestamp && a.dueTimestamp < nowSec) {
            state = 'closed_overdue';
            humanStatus = locked ? 'Bloqueada / vencida' : 'Vencida sin entrega';
            deliveryLabel = 'Vencido (sin entrega)';
          } else if (!st) {
            state = a.dueTimestamp && a.dueTimestamp < nowSec ? 'closed_overdue' : 'unknown';
            humanStatus =
              state === 'closed_overdue' ? 'Cerrada (histórico)' : 'Sin verificar';
            deliveryLabel = state === 'closed_overdue' ? 'Vencido (sin entrega)' : 'Por verificar';
          } else {
            state = 'closed_other';
            humanStatus = a.allowFrom && a.allowFrom > nowSec ? 'Aún no abre' : 'Cerrada';
            deliveryLabel = a.allowFrom && a.allowFrom > nowSec ? 'Aún no abre' : 'Cerrado';
          }

          const { urgency, remaining_seconds } = computeUrgency(state, a.dueTimestamp, nowSec);
          const dueIso = a.dueTimestamp
            ? new Date(a.dueTimestamp * 1000).toISOString()
            : '';
          const { due_12h, due_time_12h } = formatTimestamp12hLima(a.dueTimestamp);
          const courseMeta = courseMap.get(a.courseId);

          return {
            course_id: a.courseId,
            course: a.courseName,
            course_raw: courseMeta?.raw_name || a.courseName,
            course_code: courseMeta?.course_code || '',
            teacher: courseMeta?.teacher || '',
            activity_id: a.cmid,
            assign_id: a.assignId,
            title: a.title,
            intro: a.intro,
            url: `${AULA_BASE_URL}/mod/assign/view.php?id=${a.cmid}`,
            state,
            urgency,
            status: humanStatus,
            delivery_label: deliveryLabel,
            due: due_12h || dueIso,
            due_iso: dueIso,
            due_12h,
            due_time_12h,
            due_timestamp: a.dueTimestamp,
            cutoff_timestamp: a.cutoffDate,
            remaining_seconds,
            can_submit: state === 'ready' || state === 'draft',
            can_edit_submission: Boolean(canedit || cansubmit),
            grade: st?.feedback?.grade?.grade ?? null,
            files_submitted: submittedFiles,
            cover_image: null as string | null,
            source: st ? 'ws-fast' : 'ws-metadata-skip',
          };
        });

        const stateOrder: Record<string, number> = {
          ready: 0,
          draft: 1,
          closed_overdue: 2,
          unknown: 3,
          closed_other: 4,
          submitted: 5,
        };
        rows.sort((a, b) => {
          const sa = stateOrder[a.state] ?? 9;
          const sb = stateOrder[b.state] ?? 9;
          if (sa !== sb) return sa - sb;
          if (a.state === 'ready' || a.state === 'draft') {
            return (a.due_timestamp || 9e12) - (b.due_timestamp || 9e12);
          }
          return (b.due_timestamp || 0) - (a.due_timestamp || 0);
        });

        // Portadas Pinterest 0ms desde RAM (las faltantes se descargan en segundo plano sin bloquear)
        for (const r of rows) {
          r.cover_image = getCachedCoverSync(r.title, r.course);
        }
        const needCovers = rows
          .filter(
            (r) =>
              !r.cover_image &&
              (r.state === 'ready' || r.state === 'draft' || r.state === 'closed_overdue'),
          )
          .slice(0, 8);
        if (needCovers.length > 0) {
          warmCoversInBackground(needCovers, 8);
        }

        const counts = {
          ready: rows.filter((r) => r.state === 'ready').length,
          draft: rows.filter((r) => r.state === 'draft').length,
          closed_overdue: rows.filter((r) => r.state === 'closed_overdue').length,
          unknown: rows.filter((r) => r.state === 'unknown').length,
          closed_other: rows.filter((r) => r.state === 'closed_other').length,
          submitted: rows.filter((r) => r.state === 'submitted').length,
        };

        const checkedAt = Math.floor(Date.now() / 1000);
        lastRadarByUser.set(idUser, {
          checkedAt,
          itemsByCmid: new Map(rows.map((r) => [r.activity_id, r])),
        });

        const calendarActionEvents = (calendarRes.events || []).map((ev: any) => {
          const ts = Number(ev.timestart) || null;
          const t12 = formatTimestamp12hLima(ts);
          return {
            id: ev.id,
            name: ev.name,
            modulename: ev.modulename,
            course_id: ev.course?.id,
            course: purifyCourseName(String(ev.course?.fullname || '')).name,
            course_raw: String(ev.course?.fullname || ''),
            timestart: ts,
            due_12h: t12.due_12h,
            due_time_12h: t12.due_time_12h,
            url: ev.url,
          };
        });

        return {
          items: rows,
          counts,
          upcoming_events: calendarActionEvents,
          course_count: targetCourses.length,
          checked_at: checkedAt,
          duration_ms: Math.round(performance.now() - started),
          telemetry: {
            mode: 'ws-fast',
            api_calls: apiCalls,
            courses_scanned: targetCourses.length,
            assignments_total: rows.length,
            details_checked: needStatus.length,
            summary_confirmed: rows.length - needStatus.length,
          },
          errors,
        };
      } catch (err) {
        errors.push(
          `WS radar falló (${err instanceof Error ? err.message : String(err)}); usando modo Web paralelo.`,
        );
      }

      // Path B: Fallback Web paralelo estilo Aula Ágil 2.1.0 (estructura + fragmento assign + skip si ya enviado)
      const discovered: Array<{
        course: AulaCourse;
        activity: ReturnType<typeof parseCourseStructureHtml>['sections'][number]['activities'][number];
        overview: Record<string, any>;
        section: string;
        sectionIndex: number;
        sectionCount: number;
        recent: boolean;
      }> = [];

      await mapConcurrent(targetCourses, 6, async (course) => {
        try {
          const [structure, ovRes] = await Promise.all([
            getCourseStructure(idUser, course.id),
            getCourseOverview(idUser, course.id, ['assign']).catch(() => ({
              items: {} as Record<string, any>,
              warnings: [],
            })),
          ]);
          const sections = structure.sections;
          const assignedIdx = sections
            .map((s, idx) => (s.activities.some((a) => a.type === 'assign') ? idx : -1))
            .filter((idx) => idx >= 0);
          const recentSet = new Set(assignedIdx.slice(-2));

          sections.forEach((section, index) => {
            for (const activity of section.activities) {
              if (activity.type !== 'assign') continue;
              discovered.push({
                course,
                activity,
                overview: (ovRes.items as Record<string, any>)[String(activity.id)] || {},
                section: section.name,
                sectionIndex: index,
                sectionCount: sections.length,
                recent: recentSet.has(index),
              });
            }
          });
        } catch (err) {
          errors.push(`${course.name}: ${err instanceof Error ? err.message : String(err)}`);
        }
      });

      let summaryConfirmed = 0;
      let detailsChecked = 0;

      const rows = await mapConcurrent(discovered, 8, async (job) => {
        const base = {
          course_id: job.course.id,
          course: job.course.name,
          activity_id: job.activity.id,
          title: job.activity.name,
          url: job.activity.url,
          section: job.section,
          subsection: job.activity.subsection,
          recent: job.recent,
        };
        const ovStatus = String(job.overview.status || '');
        const low = ovStatus.toLowerCase();
        if (low.includes('enviado para calificar') || low.includes('submitted for grading')) {
          summaryConfirmed++;
          const { urgency, remaining_seconds } = computeUrgency(
            'submitted',
            job.overview.due_timestamp,
            nowSec,
          );
          return {
            ...base,
            state: 'submitted',
            urgency,
            status: ovStatus,
            remaining: '',
            remaining_seconds,
            due: job.overview.due || '',
            due_timestamp: job.overview.due_timestamp || null,
            source: 'resumen dinámico',
          };
        }

        try {
          detailsChecked++;
          const res = await aulaWebRequest(idUser, 'GET', job.activity.url);
          const detail = parseAssignmentHtml(res.html);
          const st = classifyAssignmentState(detail, job.overview, nowSec);
          const { urgency, remaining_seconds } = computeUrgency(
            st.state,
            st.due_timestamp,
            nowSec,
          );
          return {
            ...base,
            ...st,
            urgency,
            remaining_seconds,
            source: 'página de la tarea',
          };
        } catch (err) {
          return {
            ...base,
            state: 'unknown',
            urgency: 'normal',
            status: 'No se pudo verificar',
            remaining: '',
            remaining_seconds: null,
            due: job.overview.due || '',
            due_timestamp: job.overview.due_timestamp || null,
            source: 'error',
            error: err instanceof Error ? err.message : String(err),
          };
        }
      });

      const counts = {
        ready: rows.filter((r) => r.state === 'ready').length,
        draft: rows.filter((r) => r.state === 'draft').length,
        closed_overdue: rows.filter((r) => r.state === 'closed_overdue').length,
        unknown: rows.filter((r) => r.state === 'unknown').length,
        closed_other: rows.filter((r) => r.state === 'closed_other').length,
        submitted: rows.filter((r) => r.state === 'submitted').length,
      };
      const checkedAt = Math.floor(Date.now() / 1000);
      lastRadarByUser.set(idUser, {
        checkedAt,
        itemsByCmid: new Map(rows.map((r) => [r.activity_id, r])),
      });

      return {
        items: rows,
        counts,
        upcoming_events: [],
        course_count: targetCourses.length,
        checked_at: checkedAt,
        duration_ms: Math.round(performance.now() - started),
        telemetry: {
          mode: 'web-parallel',
          courses_scanned: targetCourses.length,
          assignments_total: rows.length,
          details_checked: detailsChecked,
          summary_confirmed: summaryConfirmed,
        },
        errors,
      };
    },
    { forceRefresh: options?.forceRefresh, staleWhileRevalidateMs: 15 * 60 * 1000 },
  );

  return { ...value, cacheHit };
}

export function prewarmUserAula(idUser: string): void {
  void (async () => {
    try {
      await Promise.allSettled([
        getUserWithConnections(idUser),
        getAulaCourses(idUser).then(() => scanAulaRadar(idUser)),
      ]);
    } catch {
      // Silencioso en background prewarm
    }
  })();
}

// ============================================================
// Detalles de Curso: Estructura, Overview, Participantes, Notas, Competencias
// ============================================================
export async function getCourseStructure(
  idUser: string,
  courseIdInput: string | number,
  forceRefresh = false,
) {
  const courseId = parsePositiveInt(courseIdInput, 'courseId');
  const { value, cacheHit } = await globalCache.getOrFetch(
    `aula:structure:v2:${idUser}:${courseId}`,
    120_000,
    async () => {
      const conn = await getAulaConnection(idUser);
      const { wstoken } = conn.conexion;

      // Fast Path A: WS core_course_get_contents (sin bloquear esperando getAulaCourses)
      try {
        const cachedCourses = globalCache.get<{ courses: AulaCourse[] }>(
          `aula:courses:v2:${idUser}`,
        )?.value;
        if (!cachedCourses) {
          void getAulaCourses(idUser).catch(() => {});
        }
        const rawSections = await callMoodleWs<Array<Record<string, any>>>(
          wstoken,
          'core_course_get_contents',
          { courseid: courseId },
        );

        if (Array.isArray(rawSections) && rawSections.length > 0) {
          const courseObj = cachedCourses?.courses?.find((c) => c.id === courseId);
          const mapWsModule = (m: any, subsectionName: string | null) => {
            const dates = (Array.isArray(m.dates) ? m.dates : []).map((d: any) => {
              const label = String(d.label || '').trim();
              const t12 = d.timestamp ? formatTimestamp12hLima(Number(d.timestamp)).due_12h : '';
              return `${label} ${t12}`.trim();
            });
            const dueItem = Array.isArray(m.dates)
              ? m.dates.find((d: any) => /cierre|entrega|due/i.test(String(d.label || d.dataid || '')))
              : null;
            const dueTs = dueItem?.timestamp ? Number(dueItem.timestamp) : null;
            const files = (Array.isArray(m.contents) ? m.contents : []).map((f: any) => ({
              name: String(f.filename || 'archivo'),
              url: String(f.fileurl || ''),
              mimetype: String(f.mimetype || ''),
              filesize: Number(f.filesize || 0),
            }));
            const desc = m.description
              ? cleanText(cheerio.load(String(m.description)).text()).slice(0, 400)
              : '';

            return {
              id: Number(m.id),
              instance: Number(m.instance || 0) || null,
              type: String(m.modname || 'other'),
              name: cleanText(String(m.name || '')),
              description: desc,
              url: String(m.url || `${AULA_BASE_URL}/mod/${m.modname}/view.php?id=${m.id}`),
              dates,
              subsection: subsectionName,
              due: dueTs ? formatTimestamp12hLima(dueTs).due_12h : null,
              due_timestamp: dueTs,
              status: null,
              grade: null,
              files,
            };
          };

          // Mapa de subsecciones Moodle 4.5 (component === 'mod_subsection')
          const subsectionById = new Map<string, { title: string; mods: any[] }>();
          for (const sec of rawSections) {
            if (sec.component === 'mod_subsection') {
              subsectionById.set(String(sec.itemid ?? sec.id), {
                title: cleanText(String(sec.name || 'Subsección')),
                mods: Array.isArray(sec.modules) ? sec.modules : [],
              });
            }
          }

          const sections: Array<{
            id: string;
            section: number;
            name: string;
            activities: any[];
            modules: any[];
          }> = [];
          const seenIds = new Set<number>();

          for (const sec of rawSections) {
            if (sec.component === 'mod_subsection') continue;

            const activities: any[] = [];
            for (const m of Array.isArray(sec.modules) ? sec.modules : []) {
              const modname = String(m.modname || 'other');
              if (modname === 'subsection') {
                const subData = subsectionById.get(String(m.instance ?? m.id));
                const subTitle = subData?.title || cleanText(String(m.name || ''));
                for (const subMod of subData?.mods || []) {
                  const subType = String(subMod.modname || 'other');
                  if (subType === 'label' || subType === 'subsection') continue;
                  const mapped = mapWsModule(subMod, subTitle || null);
                  if (!seenIds.has(mapped.id)) {
                    seenIds.add(mapped.id);
                    activities.push(mapped);
                  }
                }
                continue;
              }
              if (modname === 'label') continue;
              const mapped = mapWsModule(m, null);
              if (!seenIds.has(mapped.id)) {
                seenIds.add(mapped.id);
                activities.push(mapped);
              }
            }

            sections.push({
              id: `section-${sec.section ?? sec.id}`,
              section: Number(sec.section ?? 0),
              name: cleanText(String(sec.name || 'Sección')),
              activities,
              modules: activities,
            });
          }

          return {
            name: courseObj?.name || '',
            raw_name: courseObj?.raw_name || '',
            teacher: courseObj?.teacher || '',
            sections,
            activity_count: seenIds.size,
            source: 'ws-fast' as const,
          };
        }
      } catch {
        // Fallback Web HTML
      }

      const res = await aulaWebRequest(idUser, 'GET', `/course/view.php?id=${courseId}`);
      return { ...parseCourseStructureHtml(res.html), source: 'web' as const };
    },
    { forceRefresh, staleWhileRevalidateMs: 300_000 },
  );

  return { ...value, cacheHit };
}

export async function getCourseOverview(
  idUser: string,
  courseIdInput: string | number,
  modnames?: string[],
) {
  const courseId = parsePositiveInt(courseIdInput, 'courseId');
  const selected = new Set(modnames && modnames.length ? modnames : Object.keys(COURSE_LABELS));

  const loader = async () => {
    const res = await aulaWebRequest(idUser, 'GET', `/course/overview.php?id=${courseId}`);
    const data = parseOverviewHtml(res.html);
    const warnings: string[] = [];
    const $ = cheerio.load(res.html);

    const jobs: Array<{ modname: string; contextid: number }> = [];
    $('[data-region="loading-icon-container"][data-contextid][data-modname]').each((_, node) => {
      const modname = $(node).attr('data-modname') || '';
      const ctxStr = $(node).attr('data-contextid') || '';
      if (selected.has(modname) && /^\d+$/.test(ctxStr)) {
        jobs.push({ modname, contextid: Number.parseInt(ctxStr, 10) });
      }
    });

    await mapConcurrent(jobs, 4, async (job) => {
      try {
        const frag = await aulaWebAjax<{ html?: string }>(idUser, 'core_get_fragment', {
          component: 'core_course',
          callback: 'course_overview',
          contextid: job.contextid,
          args: [
            { name: 'courseid', value: String(courseId) },
            { name: 'modname', value: job.modname },
          ],
        });
        Object.assign(data, parseOverviewHtml(frag.html || ''));
      } catch {
        warnings.push(`Resumen parcial en módulo ${job.modname}.`);
      }
    });

    return { items: data, warnings };
  };

  if (modnames && modnames.length > 0) {
    return loader();
  }
  const { value } = await globalCache.getOrFetch(
    `aula:overview:${idUser}:${courseId}`,
    120_000,
    loader,
  );
  return value;
}

export async function getCourseGrades(
  idUser: string,
  courseIdInput: string | number,
  forceRefresh = false,
) {
  const courseId = parsePositiveInt(courseIdInput, 'courseId');
  const { value, cacheHit } = await globalCache.getOrFetch(
    `aula:grades:v2:${idUser}:${courseId}`,
    120_000,
    async () => {
      const conn = await getAulaConnection(idUser);
      try {
        const ws = await callMoodleWs<{
          usergrades?: Array<{ gradeitems?: Array<Record<string, any>> }>;
        }>(conn.conexion.wstoken, 'gradereport_user_get_grade_items', {
          courseid: courseId,
          userid: conn.conexion.moodle_userid,
        });
        const rawItems = ws.usergrades?.[0]?.gradeitems || [];
        if (rawItems.length > 0) {
          const items = rawItems.map((it) => {
            const rawName = String(
              it.itemname || (it.itemtype === 'course' ? 'Total del curso' : 'Actividad'),
            ).trim();
            const gradeText = cleanText(
              cheerio.load(String(it.gradeformatted ?? '-')).text(),
            );
            const pctText = cleanText(
              cheerio.load(String(it.percentageformatted ?? '-')).text(),
            );
            const feedbackText = cleanText(cheerio.load(String(it.feedback || '')).text());

            return {
              id: Number(it.id || 0),
              cmid: Number(it.cmid || 0) || null,
              name: rawName,
              raw_name: rawName,
              type: String(it.itemtype || ''),
              module: String(it.itemmodule || it.itemtype || ''),
              grade: gradeText || '-',
              grade_num: typeof it.graderaw === 'number' ? it.graderaw : null,
              grademin: Number(it.grademin ?? 0),
              grademax: Number(it.grademax ?? 20),
              range: `${it.grademin ?? 0}–${it.grademax ?? 20}`,
              percentage: pctText || '-',
              feedback: feedbackText,
            };
          });

          return {
            source: 'ws-fast',
            tables: [
              {
                headers: ['Ítem', 'Tipo', 'Nota', 'Rango', 'Porcentaje', 'Retroalimentación'],
                rows: items.map((it) => [
                  it.name,
                  it.module,
                  it.grade,
                  it.range,
                  it.percentage,
                  it.feedback,
                ]),
              },
            ],
            items,
          };
        }
      } catch {
        // Fallback Web HTML
      }
      const res = await aulaWebRequest(idUser, 'GET', `/grade/report/user/index.php?id=${courseId}`);
      return { source: 'web', tables: parseTablesHtml(res.html), items: [] };
    },
    { forceRefresh },
  );
  return { ...value, cacheHit };
}

export async function getCourseParticipants(
  idUser: string,
  courseIdInput: string | number,
  pageInput: string | number = 0,
  forceRefresh = false,
) {
  const courseId = parsePositiveInt(courseIdInput, 'courseId');
  const page = Math.max(0, Number.parseInt(String(pageInput || '0'), 10) || 0);

  const { value, cacheHit } = await globalCache.getOrFetch(
    `aula:participants:v2:${idUser}:${courseId}:${page}`,
    120_000,
    async () => {
      const conn = await getAulaConnection(idUser);

      // Fast Path A: WS core_enrol_get_enrolled_users (reutiliza caché de getAulaCourses)
      try {
        const enrolled = await getEnrolledUsersCached(
          idUser,
          conn.conexion.wstoken,
          courseId,
          forceRefresh,
        );
        const pageSize = 50;
        const total = enrolled.total;
        const pageCount = Math.max(1, Math.ceil(total / pageSize));
        const pages = Array.from({ length: pageCount }, (_, i) => i);
        const slice = enrolled.participants.slice(page * pageSize, (page + 1) * pageSize);

        return {
          source: 'ws-fast' as const,
          teachers: enrolled.teachers,
          students: enrolled.students,
          participants: slice,
          total,
          pages,
          page,
          tables: [
            {
              headers: ['Nombre completo', 'Roles', 'Grupos', 'Último acceso al curso'],
              rows: slice.map((p) => [
                p.name,
                p.roles.join(', ') || 'student',
                p.groups.join(', '),
                p.last_access || 'Nunca',
              ]),
            },
          ],
          warnings: [],
          original: `${AULA_BASE_URL}/user/index.php?id=${courseId}`,
        };
      } catch {
        // Fallback Web HTML + AJAX
      }

      const path = `/user/index.php?id=${courseId}${page ? `&page=${page}` : ''}`;
      const res = await aulaWebRequest(idUser, 'GET', path);
      let parsed = parseParticipantsHtml(res.html, courseId);
      const hasDynamic = cheerio.load(res.html)('[data-table-handler="participants"]').length > 0;

      if (hasDynamic || (parsed.tables[0]!.rows.length === 0 && parsed.total !== 0)) {
        try {
          const payload = await aulaWebAjax<{ html?: string }>(
            idUser,
            'core_table_get_dynamic_table_content',
            {
              component: 'core_user',
              handler: 'participants',
              uniqueid: `user-index-participants-${courseId}`,
              sortdata: [{ sortby: 'lastname', sortorder: 4 }],
              jointype: 2,
              filters: {
                courseid: { name: 'courseid', jointype: 1, values: [courseId] },
              },
              firstinitial: '',
              lastinitial: '',
              pagenumber: String(page + 1),
              pagesize: '50',
              hiddencolumns: [],
              resetpreferences: false,
            },
          );
          const dynamic = parseParticipantsHtml(payload.html || '', courseId);
          if (dynamic.total === null) dynamic.total = parsed.total;
          parsed = dynamic;
        } catch {
          parsed.warnings.push('No se pudo cargar la tabla dinámica; se muestra HTML disponible.');
        }
      }

      let userPages = participantPagesByUser.get(idUser);
      if (!userPages) {
        userPages = new Map();
        participantPagesByUser.set(idUser, userPages);
      }
      userPages.set(courseId, new Set(parsed.pages));

      return { ...parsed, page, source: 'web', original: `${AULA_BASE_URL}${path}` };
    },
    { forceRefresh },
  );
  return { ...value, cacheHit };
}

export async function getCourseCompetencies(idUser: string, courseIdInput: string | number) {
  const courseId = parsePositiveInt(courseIdInput, 'courseId');
  const { value, cacheHit } = await globalCache.getOrFetch(
    `aula:competencies:${idUser}:${courseId}`,
    180_000,
    async () => {
      const path = `/admin/tool/lp/coursecompetencies.php?courseid=${courseId}`;
      const res = await aulaWebRequest(idUser, 'GET', path);
      const $ = cheerio.load(res.html);
      const main = $('[role="main"], main, #region-main').first();
      const tables = parseTablesHtml(res.html);
      const clone = main.clone();
      clone.find('script, style, form, button, input, textarea, select, .singlebutton').remove();
      return {
        text: cleanText(clone.text()),
        tables,
        original: `${AULA_BASE_URL}${path}`,
      };
    },
  );
  return { ...value, cacheHit };
}

export async function getActivityPreview(
  idUser: string,
  courseIdInput: string | number,
  cmidInput: string | number,
  forceRefresh = false,
) {
  const courseId = parsePositiveInt(courseIdInput, 'courseId');
  const cmid = parsePositiveInt(cmidInput, 'activityId');
  let structure = await getCourseStructure(idUser, courseId, false);
  let item = structure.sections.flatMap((s) => s.activities).find((a) => a.id === cmid);
  if (!item) {
    structure = await getCourseStructure(idUser, courseId, true);
    item = structure.sections.flatMap((s) => s.activities).find((a) => a.id === cmid);
  }
  if (!item) {
    throw new AulaError('Actividad no encontrada en el curso.', 404);
  }
  if (item.type === 'quiz') {
    return {
      title: item.name,
      type: item.type,
      text: 'Los cuestionarios se abren directamente en el campus oficial.',
      files: [],
      original: item.url,
    };
  }
  if (item.type === 'url') {
    return {
      title: item.name,
      type: item.type,
      text: 'Enlace externo en Moodle.',
      files: [],
      original: item.url,
    };
  }

  const normalizeWsFileUrl = (rawUrl: string): string | null => {
    if (!rawUrl) return null;
    try {
      const u = new URL(rawUrl, AULA_BASE_URL);
      u.pathname = u.pathname.replace(/^\/webservice\/pluginfile\.php\//, '/pluginfile.php/');
      u.searchParams.delete('token');
      return normalizeCampusLink(u.toString());
    } catch {
      return null;
    }
  };

  const { value, cacheHit } = await globalCache.getOrFetch(
    `aula:activity:${idUser}:${cmid}`,
    120_000,
    async () => {
      // Fast Path WS-First: evita requerir sesión web/autologin para abrir cualquier tarea o recurso
      try {
        const { conexion } = await getAulaConnection(idUser);
        const wstoken = conexion.wstoken;

        if (item.type === 'assign') {
          const aRes = await callMoodleWs<{
            courses?: Array<{ id: number; assignments?: Array<Record<string, any>> }>;
          }>(wstoken, 'mod_assign_get_assignments', {
            courseids: [courseId],
            includenotenrolledcourses: 0,
          });
          const assignObj = (aRes.courses || [])
            .flatMap((c) => c.assignments || [])
            .find((a) => Number(a.cmid) === cmid || (item.instance && Number(a.id) === item.instance));

          if (assignObj) {
            const assignId = Number(assignObj.id);
            const [st, htmlPage] = await Promise.all([
              callMoodleWs<Record<string, any>>(
                wstoken,
                'mod_assign_get_submission_status',
                { assignid: assignId },
                12_000,
              ).catch(() => null),
              aulaWebRequest(idUser, 'GET', item.url, { timeoutMs: 8_000 }).catch(() => null),
            ]);
            if (!st || !st.lastattempt) {
              throw new Error('WS submission_status no disponible; usando fallback HTML');
            }
            const htmlAssign = htmlPage?.html ? parseAssignmentHtml(htmlPage.html) : null;

            const instructions = cleanText(cheerio.load(String(assignObj.intro || '')).text());
            const files: Array<{ name: string; url: string; kind: string; date: string | null }> = [];

            for (const att of Array.isArray(assignObj.introattachments) ? assignObj.introattachments : []) {
              const u = normalizeWsFileUrl(String(att.fileurl || ''));
              if (u && !files.some((f) => f.url === u)) {
                files.push({
                  name: String(att.filename || 'guia.pdf'),
                  url: u,
                  kind: 'instruction',
                  date: att.timemodified ? formatTimestamp12hLima(Number(att.timemodified)).due_12h : null,
                });
              }
            }

            const sub = st?.lastattempt?.submission;
            const teamSub = st?.lastattempt?.teamsubmission;
            const collectWsSubFiles = (subObj: any, kind: string) => {
              for (const p of Array.isArray(subObj?.plugins) ? subObj.plugins : []) {
                for (const fa of Array.isArray(p.fileareas) ? p.fileareas : []) {
                  for (const f of Array.isArray(fa.files) ? fa.files : []) {
                    const u = normalizeWsFileUrl(String(f.fileurl || ''));
                    if (u && !files.some((x) => x.url === u)) {
                      files.push({
                        name: String(f.filename || 'archivo.pdf'),
                        url: u,
                        kind,
                        date: f.timemodified
                          ? formatTimestamp12hLima(Number(f.timemodified)).due_12h
                          : null,
                      });
                    }
                  }
                }
              }
            };
            collectWsSubFiles(sub, 'submission');
            collectWsSubFiles(teamSub, 'submission');

            const dates: string[] = [];
            const allowTs = Number(assignObj.allowsubmissionsfromdate || 0);
            const dueTs = Number(assignObj.duedate || 0);
            if (allowTs > 0) dates.push(`Apertura: ${formatTimestamp12hLima(allowTs).due_12h}`);
            if (dueTs > 0) dates.push(`Cierre: ${formatTimestamp12hLima(dueTs).due_12h}`);
            if (dates.length === 0 && Array.isArray(item.dates)) {
              dates.push(...item.dates);
            }

            const subStatus = String(sub?.status || '').toLowerCase();
            const teamStatus = String(teamSub?.status || '').toLowerCase();
            const isSubmitted = subStatus === 'submitted' || teamStatus === 'submitted';
            const isDraft = !isSubmitted && (subStatus === 'draft' || teamStatus === 'draft');
            const rawGrade = st?.feedback?.grade?.grade;
            const graded = rawGrade !== undefined && rawGrade !== null && String(rawGrade).trim() !== '';
            const gradeFmt =
              st?.feedback?.gradefordisplay
                ? cleanText(cheerio.load(String(st.feedback.gradefordisplay)).text())
                : graded
                  ? String(rawGrade)
                  : '';

            const cansubmit = Boolean(st?.lastattempt?.cansubmit);
            const canedit = Boolean(st?.lastattempt?.canedit);
            const locked = Boolean(st?.lastattempt?.locked);
            const cfg = extractAssignConfigs(assignObj);
            const submittedFilesList = files.filter((f) => f.kind === 'submission');
            const statusText = isSubmitted
              ? 'Enviado para calificar'
              : isDraft
                ? 'Borrador (no enviado)'
                : 'No se han realizado envíos aún';
            const gradingText = graded
              ? 'Calificado'
              : isSubmitted
                ? 'Sin calificar'
                : 'Sin calificar';

            const submissionRows: Array<{ label: string; value: string }> = [
              { label: 'Estado de la entrega', value: statusText },
              { label: 'Estado de la calificación', value: gradingText },
            ];
            if (dueTs > 0) {
              submissionRows.push({ label: 'Fecha de entrega', value: formatTimestamp12hLima(dueTs).due_12h });
            }
            const subModTs = Number(sub?.timemodified || teamSub?.timemodified || 0);
            if (subModTs > 0) {
              submissionRows.push({
                label: 'Última modificación',
                value: formatTimestamp12hLima(subModTs).due_12h,
              });
            }

            const feedbackRows: Array<{ label: string; value: string }> = [];
            if (gradeFmt) feedbackRows.push({ label: 'Calificación', value: gradeFmt });
            const gradedTs = Number(st?.feedback?.gradeddate || 0);
            if (gradedTs > 0) {
              feedbackRows.push({
                label: 'Calificado el',
                value: formatTimestamp12hLima(gradedTs).due_12h,
              });
            }
            for (const fp of Array.isArray(st?.feedback?.plugins) ? st.feedback.plugins : []) {
              if (fp?.type === 'comments') {
                const rawTxt = fp.editorfields?.[0]?.text || '';
                const cleanComment = cleanText(cheerio.load(String(rawTxt)).text());
                if (cleanComment) {
                  feedbackRows.push({
                    label: 'Comentarios de retroalimentación',
                    value: cleanComment,
                  });
                }
              }
            }
            if (htmlAssign) {
              for (const hr of htmlAssign.feedback) {
                const exists = feedbackRows.some(
                  (r) => r.label.toLowerCase() === hr.label.toLowerCase(),
                );
                if (!exists && hr.value) {
                  feedbackRows.push(hr);
                }
              }
              for (const hf of htmlAssign.files) {
                if (hf.kind === 'feedback' && !files.some((f) => f.url === hf.url)) {
                  files.push(hf);
                }
              }
            }

            const moodleActions: string[] = [];
            const effectiveCanEdit = (canedit || cansubmit) && !locked;
            if (!isSubmitted && !isDraft && effectiveCanEdit) {
              moodleActions.push('Agregar entrega');
            } else if ((isSubmitted || isDraft) && effectiveCanEdit) {
              moodleActions.push('Editar entrega');
              if (submittedFilesList.length > 0 && !graded) {
                moodleActions.push('Borrar entrega');
              }
            }

            const maxBytesLimit = Math.min(
              20 * 1024 * 1024,
              cfg.maxbytes > 0 ? cfg.maxbytes : MAX_SUBMISSION_FILE,
            );

            return {
              title: cleanText(String(assignObj.name || item.name)),
              type: 'assign',
              text: instructions || item.description || '',
              files,
              assignment: {
                instructions: instructions || item.description || '',
                dates,
                submission: submissionRows,
                feedback: feedbackRows,
                rubric: htmlAssign?.rubric || [],
                files,
                moodle_action: moodleActions[0] ?? null,
                moodle_actions: moodleActions,
                maxfiles: cfg.maxfiles,
                maxbytes: maxBytesLimit,
                filetypes: cfg.filetypes,
                can_edit: effectiveCanEdit,
                can_remove:
                  (isSubmitted || isDraft) &&
                  effectiveCanEdit &&
                  submittedFilesList.length > 0 &&
                  !graded,
              },
              source: 'ws-fast',
              original: item.url,
            };
          }
        } else if (
          ['resource', 'folder', 'page', 'book'].includes(item.type) &&
          Array.isArray(item.files) &&
          item.files.length > 0
        ) {
          const cleanFiles = item.files
            .map((f: any) => {
              const u = normalizeWsFileUrl(String(f.url || ''));
              return u
                ? { name: String(f.name || 'archivo'), url: u }
                : null;
            })
            .filter((f: { name: string; url: string } | null): f is { name: string; url: string } =>
              Boolean(f),
            );

          if (cleanFiles.length > 0) {
            return {
              title: item.name,
              type: item.type,
              text: item.description || 'Material del curso disponible para vista previa y descarga.',
              files: cleanFiles,
              source: 'ws-fast',
              original: item.url,
            };
          }
        }
      } catch {
        // Si WS no basta, continuar con respaldo Web
      }

      const res = await aulaWebRequest(idUser, 'GET', item.url);
      if (!res.contentType.toLowerCase().includes('text/html')) {
        const fileUrl = normalizeCampusLink(res.url);
        return {
          title: item.name,
          type: item.type,
          text: 'Este recurso entrega un archivo directamente.',
          files: fileUrl ? [{ name: item.name, url: fileUrl }] : [],
          source: 'web',
          original: item.url,
        };
      }
      if (item.type === 'assign') {
        const assignment = parseAssignmentHtml(res.html);
        return {
          title: item.name,
          type: item.type,
          text: assignment.instructions,
          files: assignment.files,
          assignment,
          source: 'web',
          original: item.url,
        };
      }

      const $ = cheerio.load(res.html);
      const main = $('[role="main"], main, #region-main').first();
      const files: Array<{ name: string; url: string }> = [];
      main
        .find('a[href*="/pluginfile.php/"], iframe[src*="/pluginfile.php/"], object[data*="/pluginfile.php/"]')
        .each((_, node) => {
          const href = normalizeCampusLink(
            $(node).attr('href') || $(node).attr('src') || $(node).attr('data'),
          );
          if (href && !files.some((f) => f.url === href)) {
            const fallbackName = new URL(href).pathname.split('/').pop() || 'archivo';
            files.push({
              name: cleanText($(node).text()) || decodeURIComponent(fallbackName),
              url: href,
            });
          }
        });
      const clone = main.clone();
      clone.find('script, style, form, button, input, textarea, select, .singlebutton').remove();
      return {
        title: item.name,
        type: item.type,
        text: cleanText(clone.text()).slice(0, 50_000),
        files,
        source: 'web',
        original: item.url,
      };
    },
    { forceRefresh },
  );
  return { ...value, cacheHit };
}

export async function getAulaGeneral(
  idUser: string,
  kind: 'calendar' | 'grades' | 'notifications' | 'messages',
) {
  const paths: Record<typeof kind, string> = {
    calendar: '/calendar/view.php?view=month',
    notifications: '/message/output/popup/notifications.php',
    messages: '/message/index.php',
    grades: '/grade/report/overview/index.php',
  };

  const { value, cacheHit } = await globalCache.getOrFetch(
    `aula:general:${idUser}:${kind}`,
    60_000,
    async () => {
      const conn = await getAulaConnection(idUser);
      const { wstoken, moodle_userid } = conn.conexion;
      const nowSec = Math.floor(Date.now() / 1000);

      // WS-first por cada vista general
      try {
        if (kind === 'calendar') {
          const ws = await callMoodleWs<{ events?: Array<Record<string, any>> }>(
            wstoken,
            'core_calendar_get_action_events_by_timesort',
            { timesortfrom: nowSec - 14 * 86400, limitnum: 50 },
          );
          const events = (ws.events || []).map((e): Record<string, any> => {
            const ts = e.timestart ? Number(e.timestart) : null;
            const t12 = formatTimestamp12hLima(ts);
            const rawCourse = String(e.course?.fullname || '');
            return {
              ...e,
              course_name: purifyCourseName(rawCourse, e.course?.shortname).name,
              course_raw: rawCourse,
              due_12h: t12.due_12h,
              due_time_12h: t12.due_time_12h,
            };
          });
          return {
            source: 'ws-fast',
            events,
            tables: [
              {
                headers: ['Evento', 'Curso', 'Módulo', 'Fecha límite'],
                rows: events.map((e) => [
                  String(e.name || ''),
                  e.course_name,
                  String(e.modulename || ''),
                  e.due_12h || (e.timestart ? new Date(Number(e.timestart) * 1000).toISOString() : ''),
                ]),
              },
            ],
            original: `${AULA_BASE_URL}${paths.calendar}`,
          };
        }

        if (kind === 'grades') {
          const ws = await callMoodleWs<{ grades?: Array<Record<string, any>> }>(
            wstoken,
            'gradereport_overview_get_course_grades',
            { userid: moodle_userid },
          );
          const grades = ws.grades || [];
          return {
            source: 'ws-fast',
            grades,
            tables: [
              {
                headers: ['Curso ID', 'Nota'],
                rows: grades.map((g) => [String(g.courseid || ''), String(g.grade ?? '-')]),
              },
            ],
            original: `${AULA_BASE_URL}${paths.grades}`,
          };
        }

        if (kind === 'notifications') {
          const ws = await callMoodleWs<{
            notifications?: Array<Record<string, any>>;
            unreadcount?: number;
          }>(wstoken, 'message_popup_get_popup_notifications', {
            useridto: moodle_userid,
            newestfirst: 1,
            limit: 50,
            offset: 0,
          });
          const notes = ws.notifications || [];
          return {
            source: 'ws-fast',
            unreadcount: ws.unreadcount ?? 0,
            notifications: notes,
            tables: [
              {
                headers: ['Notificación', 'Fecha', 'Estado'],
                rows: notes.map((n) => [
                  cleanText(cheerio.load(String(n.subject || '')).text()),
                  String(n.timecreatedpretty || n.timecreated || ''),
                  n.read ? 'Leída' : 'Sin leer',
                ]),
              },
            ],
            original: `${AULA_BASE_URL}${paths.notifications}`,
          };
        }

        if (kind === 'messages') {
          const ws = await callMoodleWs<{ conversations?: Array<Record<string, any>> }>(
            wstoken,
            'core_message_get_conversations',
            { userid: moodle_userid, limitnum: 40, limitfrom: 0, mergeself: 1 },
          );
          const convs = ws.conversations || [];
          return {
            source: 'ws-fast',
            conversations: convs,
            tables: [
              {
                headers: ['Conversación', 'Último mensaje', 'Sin leer'],
                rows: convs.map((c) => {
                  const members = Array.isArray(c.members) ? c.members : [];
                  const msgs = Array.isArray(c.messages) ? c.messages : [];
                  const title = c.name || members[0]?.fullname || 'Conversación';
                  const preview = msgs[0]
                    ? cleanText(cheerio.load(String(msgs[0].smallmessage || msgs[0].text || '')).text())
                    : '';
                  return [String(title), preview, String(c.unreadcount ?? 0)];
                }),
              },
            ],
            original: `${AULA_BASE_URL}${paths.messages}`,
          };
        }
      } catch {
        // Fallback Web HTML
      }

      const res = await aulaWebRequest(idUser, 'GET', paths[kind]);
      const $ = cheerio.load(res.html);
      const main = $('[role="main"], main, #region-main').first();
      const tables = parseTablesHtml(res.html);
      main.find('script, style, form, button, input, textarea, select').remove();
      return {
        source: 'web',
        text: cleanText(main.text()).slice(0, 50_000),
        tables,
        original: `${AULA_BASE_URL}${paths[kind]}`,
      };
    },
  );
  return { ...value, cacheHit };
}

// ============================================================
// Entregas (WS-First + Respaldo Web), Anulación y Reopen Watch
// ============================================================
const BLOCKED_EXTENSIONS = new Set([
  '.exe',
  '.bat',
  '.cmd',
  '.com',
  '.msi',
  '.scr',
  '.vbs',
  '.ps1',
  '.sh',
  '.dll',
]);

const MIME_BY_EXT: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.jpe': 'image/jpeg',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.zip': 'application/zip',
  '.rar': 'application/vnd.rar',
  '.7z': 'application/x-7z-compressed',
  '.py': 'text/x-python',
  '.js': 'text/javascript',
  '.ts': 'text/typescript',
  '.java': 'text/x-java-source',
  '.c': 'text/x-c',
  '.cpp': 'text/x-c++',
  '.html': 'text/html',
  '.css': 'text/css',
  '.json': 'application/json',
  '.sql': 'application/sql',
};

const MOODLE_FILETYPE_GROUPS: Record<string, string[]> = {
  document: ['.pdf', '.doc', '.docx', '.odt', '.rtf', '.txt', '.ppt', '.pptx', '.xls', '.xlsx', '.csv'],
  image: ['.png', '.jpg', '.jpeg', '.jpe', '.gif', '.bmp', '.webp', '.svg'],
  archive: ['.zip', '.rar', '.7z', '.tar', '.gz'],
  spreadsheet: ['.xls', '.xlsx', '.ods', '.csv'],
  presentation: ['.ppt', '.pptx', '.odp'],
};

function getFileExtension(filename: string): string {
  const clean = filename.trim().toLowerCase();
  const idx = clean.lastIndexOf('.');
  return idx >= 0 ? clean.slice(idx) : '';
}

export function guessMimeType(filename: string): string {
  return MIME_BY_EXT[getFileExtension(filename)] || 'application/octet-stream';
}

export function isFilenameAllowedByMoodle(filename: string, filetypesList: string): boolean {
  const name = String(filename || '').trim();
  if (!name || name.length > 160 || /[\\/\x00-\x1f]/.test(name)) return false;
  const ext = getFileExtension(name);
  if (!ext || BLOCKED_EXTENSIONS.has(ext)) return false;

  const rawList = String(filetypesList || '').trim().toLowerCase();
  if (!rawList || rawList.split(/[\s,;]+/).includes('*')) {
    return true;
  }

  const allowed = new Set<string>();
  for (const rawTok of rawList.split(/[\s,;]+/)) {
    const tok = rawTok.trim();
    if (!tok) continue;
    if (MOODLE_FILETYPE_GROUPS[tok]) {
      for (const gExt of MOODLE_FILETYPE_GROUPS[tok]!) allowed.add(gExt);
    } else if (tok.startsWith('.')) {
      allowed.add(tok);
    } else {
      allowed.add(`.${tok}`);
    }
  }
  return allowed.has(ext);
}

function extractAssignConfigs(assignObj: Record<string, any>): {
  maxfiles: number;
  maxbytes: number;
  filetypes: string;
  onlinetextEnabled: boolean;
} {
  const configs = Array.isArray(assignObj?.configs) ? assignObj.configs : [];
  const fileCfg: Record<string, string> = {};
  let onlinetextEnabled = false;
  for (const c of configs) {
    if (c?.subtype !== 'assignsubmission') continue;
    if (c?.plugin === 'file' && c?.name) {
      fileCfg[String(c.name)] = String(c.value ?? '');
    } else if (c?.plugin === 'onlinetext' && c?.name === 'enabled') {
      onlinetextEnabled = String(c.value ?? '') === '1';
    }
  }
  const rawMaxFiles = Number(fileCfg.maxfilesubmissions);
  const rawMaxBytes = Number(fileCfg.maxsubmissionsizebytes);
  return {
    maxfiles: Number.isFinite(rawMaxFiles) && rawMaxFiles > 0 ? rawMaxFiles : -1,
    maxbytes: Number.isFinite(rawMaxBytes) && rawMaxBytes > 0 ? rawMaxBytes : MAX_SUBMISSION_FILE,
    filetypes: String(fileCfg.filetypeslist || '').trim(),
    onlinetextEnabled,
  };
}

function collectWsSubmissionFilesDetailed(subObj: any): WsExistingFile[] {
  const out: WsExistingFile[] = [];
  const seen = new Set<string>();
  for (const p of Array.isArray(subObj?.plugins) ? subObj.plugins : []) {
    for (const fa of Array.isArray(p.fileareas) ? p.fileareas : []) {
      for (const f of Array.isArray(fa.files) ? fa.files : []) {
        const name = String(f.filename || '').trim();
        const fileurl = String(f.fileurl || '').trim();
        if (!name || !fileurl || seen.has(name)) continue;
        seen.add(name);
        const ts = Number(f.timemodified || 0) || null;
        out.push({
          name,
          size: Number(f.filesize || 0),
          mimetype: String(f.mimetype || guessMimeType(name)),
          fileurl,
          timemodified: ts,
          date: ts ? formatTimestamp12hLima(ts).due_12h : null,
        });
      }
    }
  }
  return out;
}

async function uploadFileToMoodleDraftWs(
  wstoken: string,
  draftItemId: number,
  filename: string,
  content: Buffer | Uint8Array,
  mimeType: string,
) {
  const fd = new FormData();
  fd.append('token', wstoken);
  fd.append('filearea', 'draft');
  fd.append('itemid', String(draftItemId));
  fd.append('filepath', '/');
  fd.append(
    'file_1',
    new File([new Uint8Array(content)], filename, { type: mimeType || guessMimeType(filename) }),
  );

  const upRes = await fetch(`${AULA_BASE_URL}/webservice/upload.php`, {
    method: 'POST',
    headers: { 'User-Agent': MOODLE_MOBILE_UA },
    body: fd,
    signal: AbortSignal.timeout(60_000),
  });
  if (!upRes.ok) {
    throw new AulaError(`Moodle WS upload respondió HTTP ${upRes.status}.`, 502);
  }
  const json = (await upRes.json()) as any;
  if (!Array.isArray(json) || json.length === 0) {
    const errObj = json && typeof json === 'object' ? (json as Record<string, any>) : null;
    throw new AulaError(
      String(errObj?.error || errObj?.message || 'Moodle rechazó la carga temporal del archivo.'),
      502,
    );
  }
  return json[0];
}

async function getDraftListing(idUser: string, itemid: number, sesskey: string) {
  const form = new URLSearchParams({
    action: 'list',
    itemid: String(itemid),
    filepath: '/',
    sesskey,
  });
  const res = await aulaWebRequest(idUser, 'POST', '/repository/draftfiles_ajax.php', {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  return parseDraftListingPayload(JSON.parse(res.html));
}

async function findWsAssignAndStatus(idUser: string, courseId: number, cmid: number) {
  const conn = await getAulaConnection(idUser);
  const wstoken = conn.conexion.wstoken;
  const aRes = await callMoodleWs<{
    courses?: Array<{ id: number; assignments?: Array<Record<string, any>> }>;
  }>(wstoken, 'mod_assign_get_assignments', {
    courseids: [courseId],
    includenotenrolledcourses: 0,
  });
  const assignObj = (aRes.courses || [])
    .flatMap((c) => c.assignments || [])
    .find((a) => Number(a.cmid) === cmid);
  if (!assignObj) return null;

  const assignId = Number(assignObj.id);
  const st = await callMoodleWs<Record<string, any>>(
    wstoken,
    'mod_assign_get_submission_status',
    { assignid: assignId },
    15_000,
  );
  return { conn, wstoken, assignObj, assignId, st };
}

export async function prepareAssignment(
  idUser: string,
  courseIdInput: string | number,
  cmidInput: string | number,
) {
  const courseId = parsePositiveInt(courseIdInput, 'courseId');
  const cmid = parsePositiveInt(cmidInput, 'activityId');
  const original = `${AULA_BASE_URL}/mod/assign/view.php?id=${cmid}`;

  // Ruta rápida WS-First (sin requerir autologin web ni provocar bloqueo de 6 min)
  let wsFound: Awaited<ReturnType<typeof findWsAssignAndStatus>> = null;
  try {
    wsFound = await findWsAssignAndStatus(idUser, courseId, cmid);
  } catch (err) {
    if (err instanceof AulaError && err.status === 401) throw err;
    wsFound = null;
  }

  if (wsFound) {
    const { conn, assignObj, assignId, st } = wsFound;
    const lastattempt = st?.lastattempt || {};
    const locked = Boolean(lastattempt.locked);
    const canedit = Boolean(lastattempt.canedit);
    const cansubmit = Boolean(lastattempt.cansubmit);
    if (locked || (!canedit && !cansubmit)) {
      throw new AulaError('Moodle no permite editar esta entrega en este momento.', 403);
    }

    const cfg = extractAssignConfigs(assignObj);
    const subFiles = collectWsSubmissionFilesDetailed(lastattempt.submission);
    const teamFiles = collectWsSubmissionFilesDetailed(lastattempt.teamsubmission);
    const existingMap = new Map<string, WsExistingFile>();
    for (const f of [...subFiles, ...teamFiles]) {
      if (!existingMap.has(f.name)) existingMap.set(f.name, f);
    }
    const existingFiles = Array.from(existingMap.values());

    let existingOnlineText: { text: string; format: number } | undefined;
    if (cfg.onlinetextEnabled) {
      const subPlugins = Array.isArray(lastattempt.submission?.plugins)
        ? lastattempt.submission.plugins
        : [];
      const otPlugin = subPlugins.find((p: any) => p?.type === 'onlinetext');
      const editor = Array.isArray(otPlugin?.editorfields) ? otPlugin.editorfields[0] : null;
      if (editor) {
        existingOnlineText = {
          text: String(editor.text || ''),
          format: Number(editor.format ?? 1),
        };
      }
    }

    const limit = Math.min(
      20 * 1024 * 1024,
      cfg.maxbytes > 0 ? cfg.maxbytes : MAX_SUBMISSION_FILE,
    );
    const ticket = randomBytes(24).toString('base64url');
    submissionTickets.set(ticket, {
      mode: 'ws',
      expiresAt: Date.now() + 10 * 60 * 1000,
      idUser,
      courseId,
      cmid,
      maxbytes: limit,
      maxfiles: cfg.maxfiles,
      filetypes: cfg.filetypes,
      existingFiles,
      assignId,
      moodleUserId: conn.conexion.moodle_userid,
      submissiondrafts: Number(assignObj.submissiondrafts || 0),
      onlinetextEnabled: cfg.onlinetextEnabled,
      existingOnlineText,
    });

    return {
      ticket,
      mode: 'ws' as const,
      maxbytes: limit,
      maxfiles: cfg.maxfiles,
      batchmax: MAX_SUBMISSION_FILES,
      filecount: existingFiles.length,
      existing_names: existingFiles.map((f) => f.name),
      existing_files: existingFiles.map(({ name, size, mimetype, date }) => ({
        name,
        size,
        mimetype,
        date,
      })),
      filetypes: cfg.filetypes,
      original,
    };
  }

  // Fallback Web si el WS no devolvió la tarea
  const session = await ensureActiveAulaWebSession(idUser);
  const assignPage = await aulaWebRequest(idUser, 'GET', `/mod/assign/view.php?id=${cmid}`);
  const current = parseAssignmentHtml(assignPage.html);
  if (current.moodle_action !== 'Agregar entrega' && current.moodle_action !== 'Editar entrega') {
    throw new AulaError('Moodle no permite editar esta entrega en este momento.', 403);
  }

  const editRes = await aulaWebRequest(
    idUser,
    'GET',
    `/mod/assign/view.php?id=${cmid}&action=editsubmission`,
  );
  const options = parseAssignmentFormHtml(editRes.html, cmid, session.moodleUserId);
  const activeSesskey = options.form_sesskey || session.sesskey;
  const draft = await getDraftListing(idUser, options.itemid, activeSesskey);
  options.filecount = draft.filecount;

  const limit = Math.min(
    20 * 1024 * 1024,
    options.maxbytes > 0 ? options.maxbytes : MAX_SUBMISSION_FILE,
  );
  const existingFiles: WsExistingFile[] = draft.names.map((rawName) => {
    const name = String(rawName || '').trim();
    const match = current.files.find((f) => f.kind === 'submission' && f.name === name);
    return {
      name,
      size: 0,
      mimetype: guessMimeType(name),
      fileurl: match?.url || '',
      timemodified: null,
      date: match?.date || null,
    };
  });

  const ticket = randomBytes(24).toString('base64url');
  submissionTickets.set(ticket, {
    mode: 'web',
    expiresAt: Date.now() + 10 * 60 * 1000,
    idUser,
    courseId,
    cmid,
    maxbytes: limit,
    maxfiles: options.maxfiles > 0 ? options.maxfiles : -1,
    filetypes: '',
    existingFiles,
    options,
  });

  return {
    ticket,
    mode: 'web' as const,
    maxbytes: limit,
    maxfiles: options.maxfiles > 0 ? options.maxfiles : -1,
    batchmax: MAX_SUBMISSION_FILES,
    filecount: draft.filecount,
    existing_names: draft.names,
    existing_files: existingFiles.map(({ name, size, mimetype, date }) => ({
      name,
      size,
      mimetype,
      date,
    })),
    filetypes: '',
    original,
  };
}

export async function submitAssignment(
  idUser: string,
  courseIdInput: string | number,
  cmidInput: string | number,
  ticket: string,
  submittedFiles: Array<{ name: string; data: string; mime?: string }>,
  opts?: { removeFiles?: string[] },
) {
  const courseId = parsePositiveInt(courseIdInput, 'courseId');
  const cmid = parsePositiveInt(cmidInput, 'activityId');
  const saved = submissionTickets.get(ticket);
  submissionTickets.delete(ticket);

  if (
    !saved ||
    saved.expiresAt <= Date.now() ||
    saved.idUser !== idUser ||
    saved.courseId !== courseId ||
    saved.cmid !== cmid
  ) {
    throw new AulaError('Prepara de nuevo la entrega antes de enviarla.', 403);
  }

  const removeSet = new Set(
    (opts?.removeFiles || []).map((s) => String(s || '').trim()).filter(Boolean),
  );
  const incomingList = Array.isArray(submittedFiles) ? submittedFiles : [];
  if (incomingList.length > MAX_SUBMISSION_FILES * 2) {
    throw new AulaError('Demasiados archivos en una sola carga.', 400);
  }

  const limit = saved.maxbytes;
  const prepared: Array<{ name: string; content: Buffer; mime: string }> = [];
  const seenNames = new Set<string>();
  for (const entry of incomingList) {
    const name = String(entry.name || '').trim();
    if (!isFilenameAllowedByMoodle(name, saved.filetypes) || seenNames.has(name)) {
      throw new AulaError(
        `El archivo "${name || 'sin nombre'}" no está permitido por esta tarea o está repetido.`,
        400,
      );
    }
    const buf = Buffer.from(String(entry.data || ''), 'base64');
    if (buf.byteLength <= 0 || buf.byteLength > limit) {
      throw new AulaError(`El archivo ${name} está vacío o supera el tamaño máximo.`, 400);
    }
    if (getFileExtension(name) === '.pdf' && buf.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new AulaError(`El archivo ${name} no tiene una cabecera PDF válida.`, 400);
    }
    seenNames.add(name);
    prepared.push({
      name,
      content: buf,
      mime: String(entry.mime || '').trim() || guessMimeType(name),
    });
  }

  const keptExisting = saved.existingFiles.filter(
    (f) => !removeSet.has(f.name) && !seenNames.has(f.name),
  );
  const finalTotal = keptExisting.length + prepared.length;

  if (finalTotal < 1) {
    throw new AulaError(
      'Debes dejar al menos 1 archivo o usar "Borrar entrega" para eliminar toda la entrega.',
      400,
    );
  }
  if (saved.maxfiles > 0 && finalTotal > saved.maxfiles) {
    throw new AulaError(
      `Esta tarea permite máximo ${saved.maxfiles} archivo(s). Tienes ${keptExisting.length} guardado(s) y estás agregando ${prepared.length}; quita alguno o usa "Borrar entrega".`,
      400,
    );
  }

  const expectedNames = [...keptExisting.map((f) => f.name), ...prepared.map((f) => f.name)];
  const original = `${AULA_BASE_URL}/mod/assign/view.php?id=${cmid}`;

  let verified = false;
  let status = 'Enviado para calificar';
  let resultFiles: string[] = [];

  if (saved.mode === 'ws' && saved.assignId) {
    const conn = await getAulaConnection(idUser);
    const wstoken = conn.conexion.wstoken;

    const draftInfo = await callMoodleWs<{ itemid: number }>(
      wstoken,
      'core_files_get_unused_draft_itemid',
    );
    const draftItemId = Number(draftInfo?.itemid || 0);
    if (!draftItemId) {
      throw new AulaError('Moodle no asignó un área de borrador para los archivos.', 502);
    }

    // Re-cargar al draft los archivos existentes que el estudiante decidió conservar
    for (const existing of keptExisting) {
      if (!existing.fileurl) {
        throw new AulaError(`Falta la URL de respaldo para conservar "${existing.name}".`, 502);
      }
      const sep = existing.fileurl.includes('?') ? '&' : '?';
      const dlRes = await fetch(
        `${existing.fileurl}${sep}token=${encodeURIComponent(wstoken)}`,
        {
          headers: { 'User-Agent': MOODLE_MOBILE_UA },
          signal: AbortSignal.timeout(30_000),
        },
      );
      if (!dlRes.ok || dlRes.headers.get('content-type')?.includes('text/html')) {
        throw new AulaError(`No se pudo conservar el archivo existente "${existing.name}".`, 502);
      }
      const existingBytes = new Uint8Array(await dlRes.arrayBuffer());
      await uploadFileToMoodleDraftWs(
        wstoken,
        draftItemId,
        existing.name,
        existingBytes,
        existing.mimetype || guessMimeType(existing.name),
      );
    }

    // Subir los archivos nuevos al mismo borrador
    for (const file of prepared) {
      await uploadFileToMoodleDraftWs(wstoken, draftItemId, file.name, file.content, file.mime);
    }

    const plugindata: Record<string, unknown> = { files_filemanager: draftItemId };
    if (saved.onlinetextEnabled) {
      const textDraft = await callMoodleWs<{ itemid: number }>(
        wstoken,
        'core_files_get_unused_draft_itemid',
      );
      plugindata.onlinetext_editor = {
        text: saved.existingOnlineText?.text || '',
        format: saved.existingOnlineText?.format ?? 1,
        itemid: Number(textDraft?.itemid || draftItemId),
      };
    }

    await callMoodleWs(
      wstoken,
      'mod_assign_save_submission',
      { assignmentid: saved.assignId, plugindata },
      30_000,
    );

    const checkSt = await callMoodleWs<Record<string, any>>(
      wstoken,
      'mod_assign_get_submission_status',
      { assignid: saved.assignId },
      15_000,
    );
    const afterSub = checkSt?.lastattempt?.submission;
    const afterTeam = checkSt?.lastattempt?.teamsubmission;
    const afterFiles = [
      ...collectWsSubmissionFilesDetailed(afterSub),
      ...collectWsSubmissionFilesDetailed(afterTeam),
    ].map((f) => f.name);
    const visible = new Set(afterFiles);
    resultFiles = Array.from(visible);
    verified =
      expectedNames.every((n) => visible.has(n)) &&
      Array.from(removeSet).every((n) => !visible.has(n) || seenNames.has(n));

    const stLow = String(afterSub?.status || afterTeam?.status || '').toLowerCase();
    status =
      stLow === 'submitted'
        ? 'Enviado para calificar'
        : stLow === 'draft'
          ? 'Borrador (no enviado)'
          : 'Entrega actualizada';
  } else {
    const options = saved.options;
    if (!options) {
      throw new AulaError('Ticket web incompleto. Prepara de nuevo la entrega.', 403);
    }
    const sesskey = options.form_sesskey || (await ensureActiveAulaWebSession(idUser)).sesskey;

    // Eliminar del draft web los archivos marcados para quitar (o los que serán reemplazados por nombre)
    const toDeleteWeb = Array.from(
      new Set([
        ...Array.from(removeSet),
        ...saved.existingFiles.filter((f) => seenNames.has(f.name)).map((f) => f.name),
      ]),
    );
    for (const delName of toDeleteWeb) {
      const delForm = new URLSearchParams({
        action: 'delete',
        filename: delName,
        filepath: '/',
        itemid: String(options.itemid),
        sesskey,
      });
      await aulaWebRequest(idUser, 'POST', '/repository/draftfiles_ajax.php', {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: delForm.toString(),
      }).catch(() => {});
    }

    for (const file of prepared) {
      const fd = new FormData();
      fd.append('repo_id', String(options.repo_id));
      fd.append('ctx_id', String(options.contextid));
      fd.append('env', 'filemanager');
      fd.append('itemid', String(options.itemid));
      fd.append('client_id', options.client_id);
      fd.append('maxbytes', String(options.maxbytes));
      fd.append('areamaxbytes', String(options.areamaxbytes));
      fd.append('savepath', '/');
      fd.append('sesskey', sesskey);
      fd.append('author', options.author);
      fd.append('license', 'unknown');
      fd.append('title', file.name);
      fd.append(
        'repo_upload_file',
        new File([new Uint8Array(file.content)], file.name, { type: file.mime }),
      );

      const upRes = await aulaWebRequest(
        idUser,
        'POST',
        '/repository/repository_ajax.php?action=upload',
        { body: fd, timeoutMs: 60_000 },
      );
      const upJson = JSON.parse(upRes.html) as Record<string, any>;
      if (upJson.error || upJson.e || upJson.file !== file.name) {
        throw new AulaError('Moodle rechazó la carga temporal del archivo.', 502);
      }
    }

    const saveForm = new URLSearchParams({
      id: String(cmid),
      userid: options.userid,
      action: 'savesubmission',
      sesskey,
      _qf__mod_assign_submission_form: options.form_marker,
      mform_isexpanded_id_submissionheader: options.expanded,
      files_filemanager: String(options.itemid),
      submitbutton: 'Guardar cambios',
    });
    if (options.lastmodified) saveForm.append('lastmodified', options.lastmodified);

    const saveRes = await aulaWebRequest(idUser, 'POST', '/mod/assign/view.php', {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: saveForm.toString(),
      timeoutMs: 60_000,
    });

    const result = parseAssignmentHtml(saveRes.html);
    const visible = new Set(
      result.files.filter((f) => f.kind === 'submission').map((f) => f.name),
    );
    resultFiles = Array.from(visible);
    status =
      result.submission.find((r) => r.label === 'Estado de la entrega')?.value || status;
    verified =
      expectedNames.every((n) => visible.has(n)) &&
      Array.from(removeSet).every((n) => !visible.has(n) || seenNames.has(n));
  }

  globalCache.invalidatePrefix(`aula:activity:${idUser}:${cmid}`);
  globalCache.invalidatePrefix(`aula:overview:${idUser}:${courseId}`);
  globalCache.invalidatePrefix(`aula:radar:${idUser}:`);
  globalCache.invalidatePrefix(`aula:radar:v2:${idUser}:`);

  return {
    verified,
    status,
    files: resultFiles,
    added: prepared.map((f) => f.name),
    removed: Array.from(removeSet),
    kept: keptExisting.map((f) => f.name),
    original,
  };
}

export async function prepareRemoveAssignment(
  idUser: string,
  courseIdInput: string | number,
  cmidInput: string | number,
) {
  const courseId = parsePositiveInt(courseIdInput, 'courseId');
  const cmid = parsePositiveInt(cmidInput, 'activityId');
  const original = `${AULA_BASE_URL}/mod/assign/view.php?id=${cmid}`;

  let wsFound: Awaited<ReturnType<typeof findWsAssignAndStatus>> = null;
  try {
    wsFound = await findWsAssignAndStatus(idUser, courseId, cmid);
  } catch (err) {
    if (err instanceof AulaError && err.status === 401) throw err;
    wsFound = null;
  }

  if (wsFound) {
    const { conn, assignId, st } = wsFound;
    const lastattempt = st?.lastattempt || {};
    const locked = Boolean(lastattempt.locked);
    const canedit = Boolean(lastattempt.canedit);
    const subStatus = String(lastattempt.submission?.status || '').toLowerCase();
    const teamStatus = String(lastattempt.teamsubmission?.status || '').toLowerCase();
    const isSubmittedOrDraft =
      subStatus === 'submitted' ||
      subStatus === 'draft' ||
      teamStatus === 'submitted' ||
      teamStatus === 'draft';
    const files = Array.from(
      new Set([
        ...collectWsSubmissionFilesDetailed(lastattempt.submission).map((f) => f.name),
        ...collectWsSubmissionFilesDetailed(lastattempt.teamsubmission).map((f) => f.name),
      ]),
    ).sort();

    if (locked || !canedit || (!isSubmittedOrDraft && files.length === 0)) {
      throw new AulaError('Moodle no permite borrar esta entrega en este momento.', 403);
    }

    const ticket = randomBytes(24).toString('base64url');
    removeTickets.set(ticket, {
      mode: 'ws',
      expiresAt: Date.now() + 10 * 60 * 1000,
      idUser,
      courseId,
      cmid,
      assignId,
      moodleUserId: conn.conexion.moodle_userid,
      files,
    });

    return { ticket, files, original };
  }

  // Fallback Web si el WS no resolvió la tarea
  const session = await ensureActiveAulaWebSession(idUser);
  const currentRes = await aulaWebRequest(idUser, 'GET', `/mod/assign/view.php?id=${cmid}`);
  const current = parseAssignmentHtml(currentRes.html);
  const files = current.files
    .filter((f) => f.kind === 'submission')
    .map((f) => f.name)
    .sort();
  if (!current.moodle_actions.includes('Borrar entrega') || files.length === 0) {
    throw new AulaError('Moodle no permite borrar esta entrega en este momento.', 403);
  }

  const confirmRes = await aulaWebRequest(
    idUser,
    'GET',
    `/mod/assign/view.php?id=${cmid}&action=removesubmissionconfirm`,
  );
  const form = parseRemoveFormHtml(confirmRes.html, cmid, session.moodleUserId);
  const ticket = randomBytes(24).toString('base64url');
  removeTickets.set(ticket, {
    mode: 'web',
    expiresAt: Date.now() + 10 * 60 * 1000,
    idUser,
    courseId,
    cmid,
    form,
    files,
  });

  return {
    ticket,
    files,
    original,
  };
}

export async function removeAssignment(
  idUser: string,
  courseIdInput: string | number,
  cmidInput: string | number,
  ticket: string,
) {
  const courseId = parsePositiveInt(courseIdInput, 'courseId');
  const cmid = parsePositiveInt(cmidInput, 'activityId');
  const saved = removeTickets.get(ticket);
  removeTickets.delete(ticket);

  if (
    !saved ||
    saved.expiresAt <= Date.now() ||
    saved.idUser !== idUser ||
    saved.courseId !== courseId ||
    saved.cmid !== cmid
  ) {
    throw new AulaError('Prepara de nuevo la anulación antes de confirmarla.', 403);
  }

  const original = `${AULA_BASE_URL}/mod/assign/view.php?id=${cmid}`;
  let remaining: string[] = [];
  let status = '';
  let usedWebFallback = false;

  if (saved.mode === 'ws' && saved.assignId && saved.moodleUserId) {
    const conn = await getAulaConnection(idUser);
    const wstoken = conn.conexion.wstoken;
    try {
      await callMoodleWs(
        wstoken,
        'mod_assign_remove_submission',
        { assignid: saved.assignId, userid: saved.moodleUserId },
        20_000,
      );
      const checkSt = await callMoodleWs<Record<string, any>>(
        wstoken,
        'mod_assign_get_submission_status',
        { assignid: saved.assignId },
        15_000,
      );
      remaining = [
        ...collectWsSubmissionFilesDetailed(checkSt?.lastattempt?.submission).map((f) => f.name),
        ...collectWsSubmissionFilesDetailed(checkSt?.lastattempt?.teamsubmission).map((f) => f.name),
      ];
      status =
        remaining.length === 0 ? 'No se han realizado envíos aún' : 'Entrega actualizada';
    } catch {
      usedWebFallback = true;
    }
  }

  if (saved.mode === 'web' || usedWebFallback) {
    let removeForm = saved.form;
    if (!removeForm) {
      const session = await ensureActiveAulaWebSession(idUser);
      const confirmRes = await aulaWebRequest(
        idUser,
        'GET',
        `/mod/assign/view.php?id=${cmid}&action=removesubmissionconfirm`,
      );
      removeForm = parseRemoveFormHtml(confirmRes.html, cmid, session.moodleUserId);
    }

    const body = new URLSearchParams(removeForm).toString();
    const res = await aulaWebRequest(idUser, 'POST', '/mod/assign/view.php', {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      timeoutMs: 60_000,
    });

    const after = parseAssignmentHtml(res.html);
    remaining = after.files.filter((f) => f.kind === 'submission').map((f) => f.name);
    status =
      after.submission.find((r) => r.label === 'Estado de la entrega')?.value ||
      (remaining.length === 0 ? 'No se han realizado envíos aún' : 'Entrega actualizada');
  }

  globalCache.invalidatePrefix(`aula:activity:${idUser}:${cmid}`);
  globalCache.invalidatePrefix(`aula:overview:${idUser}:${courseId}`);
  globalCache.invalidatePrefix(`aula:radar:${idUser}:`);
  globalCache.invalidatePrefix(`aula:radar:v2:${idUser}:`);

  return {
    verified:
      remaining.length === 0 &&
      (status.toLowerCase().includes('no se han realizado envíos') || usedWebFallback === false),
    status,
    files: remaining,
    original,
  };
}

// ============================================================
// Reopen Watcher (monitoreo automático si reabren tarea cerrada)
// ============================================================
let watchTableReadyPromise: Promise<void> | null = null;

async function ensureReopenWatchesTable(): Promise<void> {
  if (!watchTableReadyPromise) {
    watchTableReadyPromise = (async () => {
      await query(
        `CREATE TABLE IF NOT EXISTS uax.reopen_watches (
          id TEXT PRIMARY KEY,
          id_user UUID NOT NULL REFERENCES uax.users(id) ON DELETE CASCADE,
          course_id INTEGER NOT NULL,
          activity_id INTEGER NOT NULL,
          course TEXT NOT NULL DEFAULT '',
          title TEXT NOT NULL DEFAULT '',
          url TEXT NOT NULL,
          source TEXT NOT NULL DEFAULT 'app',
          file_names JSONB NOT NULL DEFAULT '[]'::jsonb,
          files_enc TEXT NOT NULL DEFAULT '',
          state TEXT NOT NULL DEFAULT 'watching',
          message TEXT NOT NULL DEFAULT '',
          created_at BIGINT NOT NULL,
          expires_at BIGINT NOT NULL,
          last_checked_at BIGINT NOT NULL,
          checks INTEGER NOT NULL DEFAULT 0,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
      );
      await query(
        `CREATE INDEX IF NOT EXISTS idx_reopen_watches_user ON uax.reopen_watches (id_user, created_at DESC)`,
      );
    })().catch((err) => {
      watchTableReadyPromise = null;
      throw err;
    });
  }
  await watchTableReadyPromise;
}

async function saveWatchToDb(entry: WatchEntry): Promise<void> {
  try {
    await ensureReopenWatchesTable();
    const filesEnc = entry.files && entry.files.length > 0 ? encryptJson(entry.files) : '';
    await query(
      `INSERT INTO uax.reopen_watches (
        id, id_user, course_id, activity_id, course, title, url, source,
        file_names, files_enc, state, message, created_at, expires_at, last_checked_at, checks, updated_at
      ) VALUES (
        $1, $2::uuid, $3, $4, $5, $6, $7, $8,
        $9::jsonb, $10, $11, $12, $13, $14, $15, $16, NOW()
      )
      ON CONFLICT (id) DO UPDATE SET
        course = EXCLUDED.course,
        title = EXCLUDED.title,
        url = EXCLUDED.url,
        source = EXCLUDED.source,
        file_names = EXCLUDED.file_names,
        files_enc = EXCLUDED.files_enc,
        state = EXCLUDED.state,
        message = EXCLUDED.message,
        expires_at = EXCLUDED.expires_at,
        last_checked_at = EXCLUDED.last_checked_at,
        checks = EXCLUDED.checks,
        updated_at = NOW()`,
      [
        entry.id,
        entry.idUser,
        entry.course_id,
        entry.activity_id,
        entry.course,
        entry.title,
        entry.url,
        entry.source || 'app',
        JSON.stringify(entry.file_names || []),
        filesEnc,
        entry.state,
        entry.message,
        entry.created_at,
        entry.expires_at,
        entry.last_checked_at,
        entry.checks,
      ],
    );
  } catch (err) {
    console.warn('[watch-db]', err instanceof Error ? err.message : String(err));
  }
}

export async function hydrateWatchesFromDb(): Promise<number> {
  try {
    await ensureReopenWatchesTable();
    const nowSec = Math.floor(Date.now() / 1000);
    const cutoffSec = nowSec - 7 * 86_400;
    const { rows } = await query<{
      id: string;
      id_user: string;
      course_id: number;
      activity_id: number;
      course: string;
      title: string;
      url: string;
      source: string;
      file_names: string[] | string;
      files_enc: string;
      state: WatchEntry['state'];
      message: string;
      created_at: string | number;
      expires_at: string | number;
      last_checked_at: string | number;
      checks: number;
    }>(
      `SELECT id, id_user::text AS id_user, course_id, activity_id, course, title, url, source,
              file_names, files_enc, state, message, created_at, expires_at, last_checked_at, checks
       FROM uax.reopen_watches
       WHERE state IN ('watching', 'submitting') OR created_at >= $1
       ORDER BY created_at DESC`,
      [cutoffSec],
    );

    let resumed = 0;
    for (const r of rows) {
      const existing = watchStore.get(r.id);
      if (existing) {
        if (existing.state === 'watching' && !existing.timer) {
          scheduleNextWatchTick(existing);
          resumed++;
        }
        continue;
      }

      let parsedNames: string[] = [];
      if (Array.isArray(r.file_names)) {
        parsedNames = r.file_names.map(String);
      } else if (typeof r.file_names === 'string') {
        try {
          const arr = JSON.parse(r.file_names);
          if (Array.isArray(arr)) parsedNames = arr.map(String);
        } catch {}
      }

      let decryptedFiles: WatchQueuedFile[] = [];
      if (r.files_enc) {
        try {
          const dec = decryptJson<WatchQueuedFile[]>(r.files_enc);
          if (Array.isArray(dec)) decryptedFiles = dec;
        } catch {
          decryptedFiles = [];
        }
      }

      const expiresAt = Number(r.expires_at || 0);
      let state = r.state;
      let message = r.message || '';

      if ((state === 'watching' || state === 'submitting') && expiresAt <= nowSec) {
        state = 'expired';
        message = 'Vencieron las 12 horas de vigilancia.';
        decryptedFiles = [];
      } else if (state === 'submitting') {
        state = 'watching';
        message = 'Reanudando vigilancia tras reinicio del servidor.';
      }

      const entry: WatchEntry = {
        id: r.id,
        idUser: r.id_user,
        course_id: Number(r.course_id),
        activity_id: Number(r.activity_id),
        course: r.course || '',
        title: r.title || '',
        url: r.url,
        source: r.source === 'mcp' ? 'mcp' : 'app',
        file_names: parsedNames,
        files: decryptedFiles,
        state,
        message,
        created_at: Number(r.created_at || nowSec),
        expires_at: expiresAt,
        last_checked_at: Number(r.last_checked_at || nowSec),
        checks: Number(r.checks || 0),
      };

      watchStore.set(entry.id, entry);
      if (entry.state === 'expired' && r.state !== 'expired') {
        void saveWatchToDb(entry);
      } else if (entry.state === 'watching') {
        scheduleNextWatchTick(entry);
        resumed++;
      }
    }
    return resumed;
  } catch (err) {
    console.warn('[watch-db]', err instanceof Error ? err.message : String(err));
    return 0;
  }
}

function sanitizeWatchPublic(w: WatchEntry) {
  return {
    id: w.id,
    course_id: w.course_id,
    activity_id: w.activity_id,
    course: w.course,
    title: w.title,
    url: w.url,
    source: w.source || 'app',
    file_names: w.file_names,
    files: (w.files || []).map((f) => ({
      name: f.name,
      size_bytes:
        typeof f.size_bytes === 'number'
          ? f.size_bytes
          : Buffer.from(f.data || '', 'base64').byteLength,
      mime: f.mime || guessMimeType(f.name),
    })),
    can_download: (w.files || []).length > 0,
    state: w.state,
    message: w.message,
    created_at: w.created_at,
    expires_at: w.expires_at,
    last_checked_at: w.last_checked_at,
    checks: w.checks,
  };
}

export function listWatches(idUser: string) {
  const list = Array.from(watchStore.values())
    .filter((w) => w.idUser === idUser && w.state !== 'cancelled')
    .sort((a, b) => b.created_at - a.created_at)
    .map(sanitizeWatchPublic);
  return { watches: list, interval_seconds: WATCH_INTERVAL_MS / 1000 };
}

export function findWatchForActivity(
  idUser: string,
  courseId: number,
  activityId: number,
) {
  const matches = Array.from(watchStore.values())
    .filter(
      (w) =>
        w.idUser === idUser &&
        w.state !== 'cancelled' &&
        Number(w.course_id) === Number(courseId) &&
        Number(w.activity_id) === Number(activityId),
    )
    .sort((a, b) => b.created_at - a.created_at);
  const active = matches.find((w) => w.state === 'watching' || w.state === 'submitting');
  const chosen = active || matches[0];
  return chosen ? sanitizeWatchPublic(chosen) : null;
}

export async function getWatchFile(
  idUser: string,
  watchId: string,
  fileName?: string,
  fileIndex?: number,
): Promise<{ filename: string; contentType: string; bytes: Buffer }> {
  let entry = watchStore.get(watchId);
  if (!entry) {
    try {
      await ensureReopenWatchesTable();
      const { rows } = await query<{
        id: string;
        id_user: string;
        course_id: number;
        activity_id: number;
        course: string;
        title: string;
        url: string;
        source: string;
        file_names: string[] | string;
        files_enc: string;
        state: WatchEntry['state'];
        message: string;
        created_at: string | number;
        expires_at: string | number;
        last_checked_at: string | number;
        checks: number;
      }>(
        `SELECT id, id_user::text AS id_user, course_id, activity_id, course, title, url, source,
                file_names, files_enc, state, message, created_at, expires_at, last_checked_at, checks
         FROM uax.reopen_watches
         WHERE id = $1 AND id_user = $2::uuid
         LIMIT 1`,
        [watchId, idUser],
      );
      const r = rows[0];
      if (r && r.files_enc) {
        const dec = decryptJson<WatchQueuedFile[]>(r.files_enc);
        if (Array.isArray(dec) && dec.length > 0) {
          entry = {
            id: r.id,
            idUser: r.id_user,
            course_id: Number(r.course_id),
            activity_id: Number(r.activity_id),
            course: r.course || '',
            title: r.title || '',
            url: r.url,
            source: r.source === 'mcp' ? 'mcp' : 'app',
            file_names: Array.isArray(r.file_names) ? r.file_names.map(String) : dec.map((f) => f.name),
            files: dec,
            state: r.state,
            message: r.message || '',
            created_at: Number(r.created_at || 0),
            expires_at: Number(r.expires_at || 0),
            last_checked_at: Number(r.last_checked_at || 0),
            checks: Number(r.checks || 0),
          };
        }
      }
    } catch {
      // ignore
    }
  }

  if (!entry || entry.idUser !== idUser) {
    throw new AulaError('Vigilancia no encontrada.', 404);
  }
  if (!entry.files || entry.files.length === 0) {
    throw new AulaError('Los archivos de esta vigilancia ya fueron entregados o limpiados.', 404);
  }

  let target: WatchQueuedFile | undefined;
  const cleanName = (fileName || '').trim().toLowerCase();
  if (cleanName) {
    target = entry.files.find((f) => f.name.trim().toLowerCase() === cleanName);
  }
  if (!target) {
    const idx =
      typeof fileIndex === 'number' && Number.isFinite(fileIndex) && fileIndex >= 0
        ? Math.trunc(fileIndex)
        : 0;
    target = entry.files[idx] || entry.files[0];
  }
  if (!target) {
    throw new AulaError('Archivo en cola no encontrado.', 404);
  }

  const bytes = Buffer.from(target.data || '', 'base64');
  if (bytes.byteLength <= 0) {
    throw new AulaError('El archivo en cola está vacío.', 404);
  }

  return {
    filename: target.name,
    contentType: target.mime || guessMimeType(target.name),
    bytes,
  };
}

export function hasActiveWatchesForUser(idUser: string): boolean {
  const nowSec = Math.floor(Date.now() / 1000);
  for (const w of watchStore.values()) {
    if (
      w.idUser === idUser &&
      (w.state === 'watching' || w.state === 'submitting') &&
      w.expires_at > nowSec
    ) {
      return true;
    }
  }
  return false;
}

export function listActiveWatchUserIds(): string[] {
  const nowSec = Math.floor(Date.now() / 1000);
  const ids = new Set<string>();
  for (const w of watchStore.values()) {
    if (
      (w.state === 'watching' || w.state === 'submitting') &&
      w.expires_at > nowSec
    ) {
      ids.add(w.idUser);
    }
  }
  return Array.from(ids);
}

export async function stageWatch(
  idUser: string,
  params: {
    course_id: number;
    activity_id: number;
    files: Array<{ name: string; data: string; mime?: string }>;
    keep_file_names?: string[];
    confirmed: boolean;
    source?: 'app' | 'mcp';
    skipStatusCheck?: boolean;
  },
) {
  if (params.confirmed !== true) {
    throw new AulaError('Debes autorizar expresamente el envío automático del archivo.', 403);
  }

  const sameActivityActives = Array.from(watchStore.values()).filter(
    (w) =>
      w.idUser === idUser &&
      Number(w.course_id) === Number(params.course_id) &&
      Number(w.activity_id) === Number(params.activity_id) &&
      (w.state === 'watching' || w.state === 'submitting'),
  );

  for (const prevWatch of sameActivityActives) {
    if (prevWatch.state === 'submitting') {
      throw new AulaError('Entrega automática en curso; espera unos segundos.', 409);
    }
  }

  const otherActiveCount = Array.from(watchStore.values()).filter(
    (w) =>
      w.idUser === idUser &&
      (w.state === 'watching' || w.state === 'submitting') &&
      !(
        Number(w.course_id) === Number(params.course_id) &&
        Number(w.activity_id) === Number(params.activity_id)
      ),
  ).length;
  if (otherActiveCount >= MAX_WATCHES_PER_USER) {
    throw new AulaError('Máximo 3 tareas vigiladas simultáneamente.', 429);
  }

  const lastScan = lastRadarByUser.get(idUser);
  const cachedRow = lastScan?.itemsByCmid.get(params.activity_id);
  let courseTitle = String(cachedRow?.course || '');
  let activityTitle = String(cachedRow?.title || '');
  let activityUrl = String(
    cachedRow?.url || `${AULA_BASE_URL}/mod/assign/view.php?id=${params.activity_id}`,
  );
  let allowedFiletypes = '';
  let maxFilesAllowed = MAX_SUBMISSION_FILES;

  if (!params.skipStatusCheck) {
    if (cachedRow && Number(cachedRow.course_id) === params.course_id) {
      if (cachedRow.state === 'submitted') {
        throw new AulaError('Esta tarea ya figura como enviada en Moodle.', 409);
      }
      if (cachedRow.state === 'ready') {
        throw new AulaError(
          'La entrega está habilitada ahora mismo; puedes subir el archivo directamente sin usar vigilancia.',
          409,
        );
      }
    }

    let wsFound: Awaited<ReturnType<typeof findWsAssignAndStatus>> = null;
    try {
      wsFound = await findWsAssignAndStatus(idUser, params.course_id, params.activity_id);
    } catch (err) {
      if (err instanceof AulaError && err.status === 401) throw err;
      wsFound = null;
    }

    if (wsFound) {
      const lastattempt = wsFound.st?.lastattempt || {};
      const locked = Boolean(lastattempt.locked);
      const canedit = Boolean(lastattempt.canedit);
      const cansubmit = Boolean(lastattempt.cansubmit);
      const subStatus = String(
        lastattempt.submission?.status || lastattempt.teamsubmission?.status || '',
      ).toLowerCase();

      if (subStatus === 'submitted') {
        throw new AulaError('Esta tarea ya fue entregada para calificar en Moodle.', 409);
      }
      if (!locked && (canedit || cansubmit)) {
        throw new AulaError(
          'Moodle tiene la entrega habilitada en este momento; súbela directamente.',
          409,
        );
      }

      const cfg = extractAssignConfigs(wsFound.assignObj);
      allowedFiletypes = cfg.filetypes;
      if (cfg.maxfiles > 0) {
        maxFilesAllowed = Math.min(MAX_SUBMISSION_FILES, cfg.maxfiles);
      }
      if (!activityTitle && wsFound.assignObj?.name) {
        activityTitle = cleanText(String(wsFound.assignObj.name));
      }
      if (!courseTitle) {
        const coursesRes = await getAulaCourses(idUser).catch(() => null);
        const cMatch = coursesRes?.courses?.find((c) => Number(c.id) === params.course_id);
        if (cMatch?.name) courseTitle = cMatch.name;
      }
    } else if (!cachedRow || Number(cachedRow.course_id) !== params.course_id) {
      const preview = await getActivityPreview(idUser, params.course_id, params.activity_id, true);
      if (preview.type !== 'assign') {
        throw new AulaError('Solo se puede activar vigilancia sobre actividades de tipo Tarea.', 400);
      }
      activityTitle = activityTitle || preview.title;
      activityUrl = preview.original || activityUrl;
      const assign = (preview as any).assignment;
      const statusText = String(
        assign?.submission?.find((r: any) => /estado de la entrega|submission status/i.test(r.label))?.value || '',
      ).toLowerCase();
      if (statusText.includes('enviado para calificar') || statusText.includes('submitted for grading')) {
        throw new AulaError('Esta tarea ya fue entregada para calificar en Moodle.', 409);
      }
      if (assign?.can_edit) {
        throw new AulaError(
          'Moodle tiene la entrega habilitada en este momento; súbela directamente.',
          409,
        );
      }
      allowedFiletypes = String(assign?.filetypes || '');
      if (typeof assign?.maxfiles === 'number' && assign.maxfiles > 0) {
        maxFilesAllowed = Math.min(MAX_SUBMISSION_FILES, assign.maxfiles);
      }
    }
  }

  const incomingFiles = Array.isArray(params.files) ? params.files : [];
  const keepNames = Array.isArray(params.keep_file_names)
    ? params.keep_file_names.map((n) => String(n || '').trim().toLowerCase()).filter(Boolean)
    : [];
  const preservedFiles: WatchQueuedFile[] = [];
  if (keepNames.length > 0 && sameActivityActives.length > 0) {
    for (const prev of sameActivityActives) {
      for (const pf of prev.files) {
        if (
          keepNames.includes(pf.name.trim().toLowerCase()) &&
          !preservedFiles.some((x) => x.name.toLowerCase() === pf.name.toLowerCase())
        ) {
          preservedFiles.push({ ...pf });
        }
      }
    }
  }

  if (
    preservedFiles.length + incomingFiles.length < 1 ||
    preservedFiles.length + incomingFiles.length > maxFilesAllowed
  ) {
    throw new AulaError(`Selecciona entre 1 y ${maxFilesAllowed} archivo(s) válido(s).`, 400);
  }

  const normalizedFiles: WatchQueuedFile[] = [...preservedFiles];
  for (const f of incomingFiles) {
    const cleanName = String(f.name || '').trim();
    if (!isFilenameAllowedByMoodle(cleanName, allowedFiletypes)) {
      throw new AulaError(
        `El archivo "${cleanName}" no está permitido por Moodle (${allowedFiletypes || 'extensión restringida'}).`,
        400,
      );
    }
    const cleanB64 = String(f.data || '').replace(/^data:[^;]+;base64,/, '').trim();
    const buf = Buffer.from(cleanB64, 'base64');
    if (buf.byteLength <= 0 || buf.byteLength > MAX_SUBMISSION_FILE) {
      throw new AulaError(`El archivo "${cleanName}" debe pesar entre 1 byte y 10 MB.`, 400);
    }
    if (cleanName.toLowerCase().endsWith('.pdf') && buf.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new AulaError(`Archivo ${cleanName} no tiene cabecera PDF válida (%PDF-).`, 400);
    }
    const existingIdx = normalizedFiles.findIndex(
      (x) => x.name.toLowerCase() === cleanName.toLowerCase(),
    );
    const queuedObj: WatchQueuedFile = {
      name: cleanName,
      data: cleanB64,
      mime: f.mime || guessMimeType(cleanName),
      size_bytes: buf.byteLength,
    };
    if (existingIdx >= 0) {
      normalizedFiles[existingIdx] = queuedObj;
    } else {
      normalizedFiles.push(queuedObj);
    }
  }

  for (const prevWatch of sameActivityActives) {
    if (prevWatch.timer) clearTimeout(prevWatch.timer);
    prevWatch.state = 'cancelled';
    prevWatch.files = [];
    prevWatch.message = 'Reemplazada por un archivo nuevo en cola.';
    watchStore.delete(prevWatch.id);
    void saveWatchToDb(prevWatch);
  }

  const id = randomBytes(16).toString('base64url');
  const nowSec = Math.floor(Date.now() / 1000);
  const entry: WatchEntry = {
    id,
    idUser,
    course_id: params.course_id,
    activity_id: params.activity_id,
    course: courseTitle,
    title: activityTitle || `Tarea #${params.activity_id}`,
    url: activityUrl,
    source: params.source === 'mcp' ? 'mcp' : 'app',
    file_names: normalizedFiles.map((f) => f.name),
    files: normalizedFiles,
    state: 'watching',
    message: 'Vigilancia activa · Esperando que Moodle habilite Agregar entrega.',
    created_at: nowSec,
    expires_at: nowSec + WATCH_TTL_MS / 1000,
    last_checked_at: nowSec,
    checks: 0,
  };

  watchStore.set(id, entry);
  await saveWatchToDb(entry);
  scheduleNextWatchTick(entry);
  return sanitizeWatchPublic(entry);
}

async function executeWatchAutoSubmit(entry: WatchEntry): Promise<void> {
  entry.state = 'submitting';
  entry.message = 'Moodle habilitó la entrega; subiendo archivo...';
  void saveWatchToDb(entry);

  const prepared = await prepareAssignment(entry.idUser, entry.course_id, entry.activity_id);
  if (prepared.filecount > 0) {
    entry.state = 'review';
    entry.message = 'El borrador ya contenía archivos; revisa manualmente.';
    entry.files = [];
    void saveWatchToDb(entry);
    return;
  }

  const submitted = await submitAssignment(
    entry.idUser,
    entry.course_id,
    entry.activity_id,
    prepared.ticket,
    entry.files,
  );
  entry.state = submitted.verified ? 'sent' : 'review';
  entry.message = submitted.verified
    ? 'Moodle confirmó la entrega automática del archivo.'
    : 'Se guardó la entrega, pero requiere verificación visual.';
  entry.files = [];
  invalidateAulaCache(entry.idUser);
  void saveWatchToDb(entry);

  if (submitted.verified) {
    void sendPushToUser(entry.idUser, {
      tipo: 'task_update',
      title: 'Entrega automática enviada ✓',
      body: `${entry.title || 'Tu tarea'} fue subida automáticamente al reabrirse.`,
      courseId: entry.course_id,
      cmid: entry.activity_id,
      route: `/actividad?courseId=${entry.course_id}&cmid=${entry.activity_id}`,
      urgent: true,
    }).catch(() => {});
  }
}

function scheduleNextWatchTick(entry: WatchEntry) {
  entry.timer = setTimeout(async () => {
    if (entry.state !== 'watching') return;
    if (Date.now() / 1000 >= entry.expires_at) {
      entry.state = 'expired';
      entry.message = 'Vencieron las 12 horas de vigilancia.';
      entry.files = [];
      void saveWatchToDb(entry);
      return;
    }

    try {
      let wsFound: Awaited<ReturnType<typeof findWsAssignAndStatus>> = null;
      try {
        wsFound = await findWsAssignAndStatus(entry.idUser, entry.course_id, entry.activity_id);
      } catch {
        wsFound = null;
      }

      if (wsFound) {
        const lastattempt = wsFound.st?.lastattempt || {};
        const locked = Boolean(lastattempt.locked);
        const canedit = Boolean(lastattempt.canedit);
        const cansubmit = Boolean(lastattempt.cansubmit);
        const subStatus = String(
          lastattempt.submission?.status || lastattempt.teamsubmission?.status || '',
        ).toLowerCase();

        entry.checks++;
        entry.last_checked_at = Math.floor(Date.now() / 1000);

        if (subStatus === 'submitted') {
          entry.state = 'already_submitted';
          entry.message = 'Moodle ya muestra una entrega.';
          entry.files = [];
          void saveWatchToDb(entry);
          return;
        }

        if (!locked && (canedit || cansubmit)) {
          await executeWatchAutoSubmit(entry);
          return;
        }
      } else {
        const page = await aulaWebRequest(entry.idUser, 'GET', entry.url);
        const detail = parseAssignmentHtml(page.html);
        const st = classifyAssignmentState(detail);
        entry.checks++;
        entry.last_checked_at = Math.floor(Date.now() / 1000);

        if (st.state === 'submitted') {
          entry.state = 'already_submitted';
          entry.message = 'Moodle ya muestra una entrega.';
          entry.files = [];
          void saveWatchToDb(entry);
          return;
        }
        if (st.state === 'draft') {
          entry.state = 'review';
          entry.message = 'Moodle muestra un borrador pendiente de confirmación.';
          entry.files = [];
          void saveWatchToDb(entry);
          return;
        }
        if (st.state === 'ready') {
          await executeWatchAutoSubmit(entry);
          return;
        }
      }

      entry.message = 'Vigilando en tiempo real · Entrega aún cerrada en Moodle.';
      if (entry.checks % 5 === 0) {
        void saveWatchToDb(entry);
      }
    } catch (err) {
      entry.checks++;
      entry.last_checked_at = Math.floor(Date.now() / 1000);
      entry.message = `Reintentando (${err instanceof Error ? err.message : 'error de red'})...`;
    }

    if (entry.state === 'watching') {
      scheduleNextWatchTick(entry);
    }
  }, WATCH_INTERVAL_MS);
}

export function cancelWatch(idUser: string, watchId: string) {
  const entry = watchStore.get(watchId);
  if (!entry || entry.idUser !== idUser) {
    throw new AulaError('Vigilancia no encontrada.', 404);
  }
  if (entry.state === 'submitting') {
    throw new AulaError('Entrega en curso; espera a que finalice.', 409);
  }
  if (entry.timer) clearTimeout(entry.timer);
  entry.state = 'cancelled';
  entry.files = [];
  entry.message = 'Vigilancia cancelada por el estudiante.';
  watchStore.delete(watchId);
  void saveWatchToDb(entry);
  return { ok: true };
}

export function clearAllWatches(): void {
  for (const w of watchStore.values()) {
    if (w.timer) clearTimeout(w.timer);
  }
  watchStore.clear();
}

// ============================================================
// Descarga Segura de Archivos (/pluginfile.php/)
// ============================================================
export async function openAulaFileStream(
  idUser: string,
  rawUrl: string,
  opts?: { headOnly?: boolean; timeoutMs?: number },
): Promise<{
  stream: ReadableStream<Uint8Array> | null;
  contentType: string;
  contentLength: number | null;
  filename: string;
}> {
  const href = normalizeCampusLink(rawUrl);
  if (
    !href ||
    (!new URL(href).pathname.startsWith('/pluginfile.php/') &&
      !new URL(href).pathname.startsWith('/webservice/pluginfile.php/'))
  ) {
    throw new AulaError('Solo se permiten descargas de archivos del campus oficial.', 400);
  }

  const conn = await getAulaConnection(idUser);
  const parsed = new URL(href);
  const fallbackName = decodeURIComponent(parsed.pathname.split('/').pop() || 'archivo');
  const timeoutMs = opts?.timeoutMs ?? 25_000;

  if (parsed.pathname.startsWith('/pluginfile.php/')) {
    const wsUrl = new URL(
      `/webservice${parsed.pathname}${parsed.search}`,
      AULA_BASE_URL,
    );
    wsUrl.searchParams.set('token', conn.conexion.wstoken);

    const wsRes = await fetch(wsUrl.toString(), {
      method: opts?.headOnly ? 'HEAD' : 'GET',
      headers: { 'User-Agent': MOODLE_MOBILE_UA },
      signal: AbortSignal.timeout(timeoutMs),
    });

    const ct = wsRes.headers.get('content-type') || 'application/octet-stream';
    if (wsRes.ok && !ct.toLowerCase().includes('text/html')) {
      const lenHeader = wsRes.headers.get('content-length');
      const lenNum = lenHeader ? Number.parseInt(lenHeader, 10) : NaN;
      const disp = wsRes.headers.get('content-disposition') || '';
      const utf8Match = disp.match(/filename\*=UTF-8''([^;\r\n]+)/i);
      const plainMatch = disp.match(/filename="?([^";\r\n]+)"?/i);
      const filename = utf8Match?.[1]
        ? decodeURIComponent(utf8Match[1])
        : plainMatch?.[1]
          ? plainMatch[1].trim()
          : fallbackName;

      if (opts?.headOnly) {
        try {
          await wsRes.body?.cancel();
        } catch {}
        return {
          stream: null,
          contentType: ct,
          contentLength: Number.isFinite(lenNum) && lenNum >= 0 ? lenNum : null,
          filename,
        };
      }

      if (wsRes.body) {
        return {
          stream: wsRes.body,
          contentType: ct,
          contentLength: Number.isFinite(lenNum) && lenNum >= 0 ? lenNum : null,
          filename,
        };
      }
    } else if (wsRes.body) {
      try {
        await wsRes.body.cancel();
      } catch {}
    }
  }

  // Fallback web autenticado (cookie Moodle) cuando wstoken no cubre el recurso
  const res = await aulaWebRequest(idUser, 'GET', href, { timeoutMs });
  const bytes = res.bytes;
  return {
    stream: opts?.headOnly
      ? null
      : new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(bytes));
            controller.close();
          },
        }),
    contentType: res.contentType || 'application/octet-stream',
    contentLength: bytes.byteLength,
    filename: fallbackName,
  };
}

export async function downloadAulaFile(idUser: string, rawUrl: string) {
  const href = normalizeCampusLink(rawUrl);
  if (
    !href ||
    (!new URL(href).pathname.startsWith('/pluginfile.php/') &&
      !new URL(href).pathname.startsWith('/webservice/pluginfile.php/'))
  ) {
    throw new AulaError('Solo se permiten descargas de archivos del campus oficial.', 400);
  }

  // Intentar descarga directa ultrarrápida vía wstoken si viene como webservice/pluginfile o convertirlo
  const conn = await getAulaConnection(idUser);
  const parsed = new URL(href);
  if (parsed.pathname.startsWith('/pluginfile.php/')) {
    const wsUrl = new URL(
      `/webservice${parsed.pathname}${parsed.search}`,
      AULA_BASE_URL,
    );
    wsUrl.searchParams.set('token', conn.conexion.wstoken);
    const wsRes = await fetch(wsUrl.toString(), {
      headers: { 'User-Agent': MOODLE_MOBILE_UA },
      signal: AbortSignal.timeout(30_000),
    });
    if (wsRes.ok && !wsRes.headers.get('content-type')?.includes('text/html')) {
      const bytes = new Uint8Array(await wsRes.arrayBuffer());
      if (bytes.byteLength <= 50 * 1024 * 1024) {
        return {
          bytes,
          contentType: wsRes.headers.get('content-type') || 'application/octet-stream',
          filename: decodeURIComponent(parsed.pathname.split('/').pop() || 'archivo'),
        };
      }
    }
  }

  const res = await aulaWebRequest(idUser, 'GET', href, { timeoutMs: 30_000 });
  return {
    bytes: res.bytes,
    contentType: res.contentType,
    filename: decodeURIComponent(parsed.pathname.split('/').pop() || 'archivo'),
  };
}

export function invalidateAulaCache(idUser: string): void {
  globalCache.invalidatePrefix(`aula:courses:${idUser}`);
  globalCache.invalidatePrefix(`aula:courses:v2:${idUser}`);
  globalCache.invalidatePrefix(`aula:radar:${idUser}:`);
  globalCache.invalidatePrefix(`aula:radar:v2:${idUser}:`);
  globalCache.invalidatePrefix(`aula:structure:${idUser}:`);
  globalCache.invalidatePrefix(`aula:structure:v2:${idUser}:`);
  globalCache.invalidatePrefix(`aula:overview:${idUser}:`);
  globalCache.invalidatePrefix(`aula:grades:${idUser}:`);
  globalCache.invalidatePrefix(`aula:grades:v2:${idUser}:`);
  globalCache.invalidatePrefix(`aula:participants:${idUser}:`);
  globalCache.invalidatePrefix(`aula:participants:v2:${idUser}:`);
  globalCache.invalidatePrefix(`aula:enrolled:${idUser}:`);
  globalCache.invalidatePrefix(`aula:competencies:${idUser}:`);
  globalCache.invalidatePrefix(`aula:activity:${idUser}:`);
  globalCache.invalidatePrefix(`aula:general:${idUser}:`);
}
