import { randomUUID } from 'node:crypto';
import * as cheerio from 'cheerio';
import { globalCache } from '../lib/cache.ts';
import { CookieJar, mapConcurrent } from '../lib/http-pool.ts';
import { normalizeNameKey, splitErpFullName } from '../lib/identity.ts';
import { optimizePhotoToWebp } from '../lib/optimizer.ts';
import {
  formatTime12h,
  purifyCourseName,
  purifyRoom,
  purifyTeacherName,
} from '../lib/purify.ts';
import {
  getDecryptedConnection,
  updateConnectionPayload,
} from './uax-db.service.ts';

export const ERP_BASE_URL = 'https://erp.uandina.edu.pe';
export const ERP_INDEX_URL = `${ERP_BASE_URL}/index.php`;
const ERP_SURVEY_BASE_DIR = `${ERP_BASE_URL}/modules/calidad/enkuesta/procesos`;
const INDICADOR_SESION_ACTIVA = 'id="alogout2"';

const COOKIES_PRE_LOGIN: Record<string, string> = {
  cok_usuario: '348484s234r2t2w2p2p5',
  cok_perfil: '44',
  cok_rol: '346454s2',
};

const HEADERS_BASE: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: '*/*',
  'Accept-Language': 'es-US,es-419;q=0.9,es;q=0.8',
  Origin: ERP_BASE_URL,
  Referer: `${ERP_BASE_URL}/`,
  Connection: 'keep-alive',
};

export const ERP_REPORTS = {
  enrolled: ['Asignaturas Matriculadas', '_imprimirFicha'],
  grade_sheet: ['Boleta de Notas', '_imprimirFicha'],
  grades: ['Reporte de Notas Detalladas', '_mostrarNotaDetalladaAlumno'],
  convalidations: ['Convalidaciones', '_imprimirReporteConvalidaciones'],
  history_dsa: ['Historial de Notas DSA', '_imprimirReporteHistorialNotas'],
  history_plan: ['Historial de Notas del Plan Actual', '_imprimirReporteHistorialNotas'],
  study_plan: ['Plan de Estudio', '_imprimirPlan'],
  missing: ['Asignaturas Faltantes', '_imprimirReporteCursosFaltantes'],
  offered: ['Cursos Ofertados', '_imprimirReporteCursosDisponibles'],
  schedule: ['Reporte de Horario', '_mostrarHorarioAlumno'],
  attendance: ['Reporte de Asistencia', '_imprimirReporteAsistenciasAlumno'],
  class_sessions: ['Sesiones de Clase', '_imprimirReporteSesionClase'],
  homologated: ['Cursos Homologados', '_imprimirCursosHomologadosPorAlumno'],
  schedule_horizontal: ['Reporte de Horario Horizontal', '_imprimirReporteHorarioHorizontal'],
  general_schedules: ['Horarios Generales', '_imprimirHorarioGeneral'],
} as const;

export type ErpReportKind = keyof typeof ERP_REPORTS;

const DAYS = ['', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];

export class ERPError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status = 400, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface ErpLoginResult {
  phpsessid: string;
  cookies: Record<string, string>;
  cookieHeader: string;
  active: boolean;
}

export interface ErpDatosAlumno {
  alumno: string;
  nombres: string;
  apellidos: string;
  nombre_key: string;
  codigo: string;
  correo: string;
  telefono: string;
  direccion: string;
  dni_foto: string;
  fecha_nacimiento: string | null;
  edad: number | null;
  sede: string;
  escuela: string;
  plan_estudio: string;
  condicion: string;
  ultimo_semestre: string;
  creditos: string;
  grupo_version: string;
  ciclo: string;
  modalidad: string;
  promedio_ppae: string;
  promedio_psa: string;
  semestre_seleccionado: string;
}

export interface ErpDatosResult {
  datos: ErpDatosAlumno;
  imgPath: string | null;
  fotoBuffer: Buffer | null;
  fotoContentType: string | null;
}

export interface ErpDiscoveredProfile {
  data: Record<string, string>;
  semesters: string[];
  selected_semester: string;
  reports: Record<string, string>;
  image_path: string;
}

// ============================================================
// Caché caliente de sesión ERP y salas de encuestas (TTL 10m)
// ============================================================
interface HotErpSession {
  cookies: Record<string, string>;
  cookieHeader: string;
  codigo: string;
  validatedAt: number;
}

const hotErpSessions = new Map<string, HotErpSession>();
const erpSessionInflight = new Map<string, Promise<HotErpSession>>();
const erpPrewarmLastAt = new Map<string, number>();

export interface SurveyQuestionOption {
  id_opcion: string;
  texto: string;
  valor: number;
}

export interface SurveyQuestion {
  id_pregunta: string;
  texto: string;
  opciones: SurveyQuestionOption[];
}

export interface SurveySection {
  id_seccion: string;
  nombre: string;
  preguntas: SurveyQuestion[];
}

interface SurveyWorkroom {
  id: string;
  idUser: string;
  id_poblacion: string;
  link_real: string;
  total_preguntas: number;
  informacion_general: {
    encuestado: string;
    titulo: string;
    descripcion: string;
    semestre: string;
    imagen_base64: string | null;
  };
  secciones: SurveySection[];
  cookieHeader: string;
  expiresAt: number;
}

const surveyWorkrooms = new Map<string, SurveyWorkroom>();

function cleanupExpiredWorkrooms() {
  const now = Date.now();
  for (const [id, room] of surveyWorkrooms.entries()) {
    if (room.expiresAt <= now) surveyWorkrooms.delete(id);
  }
}

// ============================================================
// Utilidades de fechas y cookies
// ============================================================
function calcAgeFromDate(isoDate: string): number | null {
  const parts = isoDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
  const [year, month, day] = parts as [number, number, number];
  const now = new Date();
  let age = now.getFullYear() - year;
  const mDiff = now.getMonth() + 1 - month;
  if (mDiff < 0 || (mDiff === 0 && now.getDate() < day)) age--;
  return age >= 0 && age <= 120 ? age : null;
}

function parseSpanishOrIsoDate(raw: string): string | null {
  const clean = raw.trim();
  const dmy = clean.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2]!.padStart(2, '0')}-${dmy[1]!.padStart(2, '0')}`;
  }
  const ymd = clean.match(/(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if (ymd) {
    return `${ymd[1]}-${ymd[2]!.padStart(2, '0')}-${ymd[3]!.padStart(2, '0')}`;
  }
  return null;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'");
}

function cleanText(raw?: string | null): string {
  if (!raw) return '';
  return raw.replace(/\s+/g, ' ').trim();
}

export function xajaxFragments(raw: string): string[] {
  const out: string[] = [];
  const regex = /<!\[CDATA\[([\s\S]*?)\]\]>/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(raw)) !== null) {
    if (m[1]) out.push(m[1]);
  }
  if (out.length > 0) return out;
  const $ = cheerio.load(raw, { xmlMode: true });
  $('cmd').each((_, el) => {
    const txt = $(el).text();
    if (txt) out.push(txt);
  });
  return out;
}

export function parseErpCookieInput(rawCookie: string): Record<string, string> {
  const clean = rawCookie.trim().replace(/^cookie:\s*/i, '');
  const cookies: Record<string, string> = {
    cok_perfil: COOKIES_PRE_LOGIN.cok_perfil!,
    cok_rol: COOKIES_PRE_LOGIN.cok_rol!,
    cok_usuario: COOKIES_PRE_LOGIN.cok_usuario!,
  };

  if (!clean.includes('=')) {
    cookies.PHPSESSID = clean;
    return cookies;
  }

  for (const part of clean.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx > 0) {
      const k = part.slice(0, eqIdx).trim();
      const v = part.slice(eqIdx + 1).trim();
      if (k && v) cookies[k] = v;
    }
  }
  return cookies;
}

function buildErpCookieHeader(cookies: Record<string, string>): string {
  const merged = {
    cok_usuario: COOKIES_PRE_LOGIN.cok_usuario!,
    cok_perfil: COOKIES_PRE_LOGIN.cok_perfil!,
    cok_rol: COOKIES_PRE_LOGIN.cok_rol!,
    ...cookies,
  };
  return new CookieJar(merged).toHeader();
}

// ============================================================
// Autenticación y Auto-Relogin ERP
// ============================================================
export async function validateErpSession(cookies: Record<string, string>): Promise<boolean> {
  if (!cookies.PHPSESSID) return false;
  const cookieHeader = buildErpCookieHeader(cookies);
  try {
    const res = await fetch(ERP_INDEX_URL, {
      headers: { ...HEADERS_BASE, Cookie: cookieHeader },
      signal: AbortSignal.timeout(12_000),
    });
    const html = (await res.text()).toLowerCase();
    return html.includes(INDICADOR_SESION_ACTIVA);
  } catch {
    return false;
  }
}

export async function loginErp(codigo: string, password: string): Promise<ErpLoginResult> {
  const jar = new CookieJar();

  const rInit = await fetch(ERP_INDEX_URL, {
    headers: HEADERS_BASE,
    signal: AbortSignal.timeout(12_000),
  });
  jar.absorbResponse(rInit);

  for (const [k, v] of Object.entries(COOKIES_PRE_LOGIN)) {
    jar.set(k, v);
  }

  const payload =
    `xajax=_interfazDesSeguridadAjaxLoadSession` +
    `&xajaxr=${Date.now()}` +
    `&xajaxargs[]=${encodeURIComponent(codigo)}` +
    `&xajaxargs[]=${encodeURIComponent(password)}`;

  const rLogin = await fetch(ERP_INDEX_URL, {
    method: 'POST',
    headers: {
      ...HEADERS_BASE,
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: jar.toHeader(),
    },
    body: payload,
    signal: AbortSignal.timeout(12_000),
  });
  jar.absorbResponse(rLogin);
  const loginBody = await rLogin.text();

  if (!loginBody.includes("modal('hide')")) {
    throw new ERPError(`Login ERP rechazado: ${loginBody.slice(0, 240)}`, 401);
  }

  const cookiesRecord = jar.toRecord();
  const active = await validateErpSession(cookiesRecord);
  if (!active) {
    throw new ERPError(
      'ERP aceptó el login pero no devolvió menú de sesión activa (id="aLogout2").',
      401,
    );
  }

  return {
    phpsessid: cookiesRecord.PHPSESSID || '',
    cookies: cookiesRecord,
    cookieHeader: jar.toHeader(),
    active: true,
  };
}

export async function connectErpWithCookie(rawCookie: string): Promise<ErpLoginResult> {
  const cookies = parseErpCookieInput(rawCookie);
  if (!cookies.PHPSESSID) {
    throw new ERPError('Falta PHPSESSID en la cookie ERP.', 400);
  }
  const active = await validateErpSession(cookies);
  if (!active) {
    throw new ERPError('La cookie ERP (PHPSESSID) expiró o no tiene sesión activa.', 401);
  }
  return {
    phpsessid: cookies.PHPSESSID || '',
    cookies,
    cookieHeader: buildErpCookieHeader(cookies),
    active: true,
  };
}

export async function pingErpSession(
  idUser: string,
  options?: { allowRelogin?: boolean },
): Promise<{ ok: boolean; mode: 'touch' | 'relogin' | 'expired'; lastPingAt: string }> {
  const now = Date.now();
  const hot = hotErpSessions.get(idUser);

  if (hot?.cookies?.PHPSESSID) {
    const alive = await validateErpSession(hot.cookies);
    if (alive) {
      hot.validatedAt = now;
      return { ok: true, mode: 'touch', lastPingAt: new Date(now).toISOString() };
    }
    hotErpSessions.delete(idUser);
  }

  const conn = await getDecryptedConnection<{
    cookies?: Record<string, string>;
    cookie_header?: string;
  }>(idUser, 'erp');

  if (!conn) {
    return { ok: false, mode: 'expired', lastPingAt: new Date(now).toISOString() };
  }

  const storedCookies = conn.conexion?.cookies || (conn.token ? { PHPSESSID: conn.token } : {});
  const codigo = conn.platformUser || conn.codigo;

  if (storedCookies.PHPSESSID) {
    const ok = await validateErpSession(storedCookies);
    if (ok) {
      const session: HotErpSession = {
        cookies: { ...COOKIES_PRE_LOGIN, ...storedCookies },
        cookieHeader: buildErpCookieHeader(storedCookies),
        codigo,
        validatedAt: now,
      };
      hotErpSessions.set(idUser, session);
      return { ok: true, mode: 'touch', lastPingAt: new Date(now).toISOString() };
    }
  }

  if (options?.allowRelogin === false || !conn.platformPass || !codigo) {
    return { ok: false, mode: 'expired', lastPingAt: new Date(now).toISOString() };
  }

  const fresh = await loginErp(codigo, conn.platformPass);
  const session: HotErpSession = {
    cookies: fresh.cookies,
    cookieHeader: fresh.cookieHeader,
    codigo,
    validatedAt: Date.now(),
  };
  hotErpSessions.set(idUser, session);

  await updateConnectionPayload({
    idUser,
    plataforma: 'erp',
    tokenPlain: fresh.phpsessid,
    conexionObj: { cookies: fresh.cookies, cookie_header: fresh.cookieHeader },
    metadataPatch: {
      auth_via: 'auto_relogin',
      last_validated_at: new Date().toISOString(),
    },
    estado: 'activo',
  });

  return { ok: true, mode: 'relogin', lastPingAt: new Date().toISOString() };
}

export async function ensureActiveErpSession(
  idUser: string,
  options?: { forceRelogin?: boolean; verifyRemote?: boolean },
): Promise<HotErpSession> {
  const now = Date.now();
  const hot = hotErpSessions.get(idUser);
  if (!options?.forceRelogin && hot && now - hot.validatedAt < 15 * 60 * 1000) {
    return hot;
  }

  if (!options?.forceRelogin) {
    const pending = erpSessionInflight.get(idUser);
    if (pending) return pending;
  }

  const work = (async (): Promise<HotErpSession> => {
    const conn = await getDecryptedConnection<{
      cookies?: Record<string, string>;
      cookie_header?: string;
    }>(idUser, 'erp');

    if (!conn) {
      throw new ERPError('El estudiante no tiene conectado el ERP todavía.', 401);
    }

    const storedCookies = conn.conexion?.cookies || (conn.token ? { PHPSESSID: conn.token } : {});
    const codigo = conn.platformUser || conn.codigo;

    if (!options?.forceRelogin && storedCookies.PHPSESSID) {
      const ok = options?.verifyRemote ? await validateErpSession(storedCookies) : true;
      if (ok) {
        const session: HotErpSession = {
          cookies: { ...COOKIES_PRE_LOGIN, ...storedCookies },
          cookieHeader: buildErpCookieHeader(storedCookies),
          codigo,
          validatedAt: Date.now(),
        };
        hotErpSessions.set(idUser, session);
        return session;
      }
    }

    // Relogin automático silencioso con credenciales cifradas
    if (!conn.platformPass || !codigo) {
      hotErpSessions.delete(idUser);
      void updateConnectionPayload({
        idUser,
        plataforma: 'erp',
        conexionObj: conn.conexion || {},
        metadataPatch: { needs_reauth: true, last_error_at: new Date().toISOString() },
      }).catch(() => {});
      throw new ERPError(
        'Tu sesión de ERP UAC venció. Toca "Reconectar ERP" para actualizar tus notas al instante.',
        401,
        'ERP_SESSION_EXPIRED',
      );
    }

    let fresh: ErpLoginResult;
    try {
      fresh = await loginErp(codigo, conn.platformPass);
    } catch (err) {
      hotErpSessions.delete(idUser);
      void updateConnectionPayload({
        idUser,
        plataforma: 'erp',
        conexionObj: conn.conexion || {},
        metadataPatch: { needs_reauth: true, last_error_at: new Date().toISOString() },
      }).catch(() => {});
      if (err instanceof ERPError && err.status === 401) {
        throw new ERPError(
          'Tu sesión de ERP UAC venció. Toca "Reconectar ERP" para actualizar tus notas al instante.',
          401,
          'ERP_SESSION_EXPIRED',
        );
      }
      throw err;
    }

    const session: HotErpSession = {
      cookies: fresh.cookies,
      cookieHeader: fresh.cookieHeader,
      codigo,
      validatedAt: Date.now(),
    };
    hotErpSessions.set(idUser, session);

    void updateConnectionPayload({
      idUser,
      plataforma: 'erp',
      tokenPlain: fresh.phpsessid,
      conexionObj: { cookies: fresh.cookies, cookie_header: fresh.cookieHeader },
      metadataPatch: {
        auth_via: 'auto_relogin',
        needs_reauth: false,
        last_validated_at: new Date().toISOString(),
      },
      estado: 'activo',
    }).catch(() => {});

    return session;
  })();

  if (!options?.forceRelogin) {
    erpSessionInflight.set(idUser, work);
  }
  try {
    return await work;
  } finally {
    if (erpSessionInflight.get(idUser) === work) {
      erpSessionInflight.delete(idUser);
    }
  }
}

async function erpPostXajax(
  session: HotErpSession,
  fnName: string,
  args: Array<string | number> = [],
): Promise<string> {
  const params = new URLSearchParams();
  params.append('xajax', fnName);
  params.append('xajaxr', String(Date.now()));
  for (const val of args) {
    params.append('xajaxargs[]', String(val));
  }

  const res = await fetch(ERP_INDEX_URL, {
    method: 'POST',
    headers: {
      ...HEADERS_BASE,
      Cookie: session.cookieHeader,
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: params.toString(),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new ERPError(`ERP respondió HTTP ${res.status}`, res.status === 401 ? 401 : 502);
  }
  return res.text();
}

async function erpGetSafe(session: HotErpSession, pathOrUrl: string): Promise<string> {
  let target = pathOrUrl.startsWith('http')
    ? pathOrUrl
    : `${ERP_BASE_URL}/${pathOrUrl.replace(/^\/+/, '')}`;

  for (let hop = 0; hop < 4; hop++) {
    const parsed = new URL(target);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'erp.uandina.edu.pe') {
      throw new ERPError('El ERP redirigió fuera de su dominio permitido.', 502);
    }
    const res = await fetch(target, {
      headers: {
        ...HEADERS_BASE,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        Cookie: session.cookieHeader,
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(18_000),
    });

    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      if (!loc) break;
      target = new URL(loc, target).toString();
      continue;
    }

    if (res.status === 401 || res.status === 403) {
      throw new ERPError('El ERP rechazó la consulta o la sesión venció.', 401);
    }
    if (res.status >= 400) {
      throw new ERPError(`ERP respondió HTTP ${res.status}.`, 502);
    }
    return res.text();
  }

  throw new ERPError('El ERP redirigió demasiadas veces.', 502);
}

// ============================================================
// Parsers puros (reutilizados en vivo y en tests unitarios)
// ============================================================
function parseHtmlAlumnoDatos(xmlRaw: string): {
  datos: ErpDatosAlumno;
  imgPath: string | null;
} | null {
  const frags = xajaxFragments(xmlRaw);
  const htmlContent = frags.find((f) => f.includes('Alumno:') || f.includes('lst_semestre')) || frags[0];
  if (!htmlContent) return null;

  const $ = cheerio.load(htmlContent);
  const getVal = (label: string): string =>
    $(`strong:contains("${label}")`)
      .closest('div')
      .next('div')
      .text()
      .trim() || '';

  const imgElement = $('img[alt="Nombre alumno"]');
  const imgPath = imgElement.attr('src') || null;
  const numeroFoto = imgElement.siblings('h4').text().trim();

  let ppaes = '0.000';
  const ppeNode = $('#ppe')
    .contents()
    .filter((_, el) => el.type === 'text')
    .text()
    .trim();
  if (ppeNode) ppaes = ppeNode;

  const rawFechaNac =
    getVal('Fecha de Nacimiento:') ||
    getVal('Fecha Nacimiento:') ||
    getVal('Fec. Nac.:');
  const fechaNacimiento = rawFechaNac ? parseSpanishOrIsoDate(rawFechaNac) : null;

  const rawEdad = getVal('Edad:');
  let edad: number | null = null;
  if (rawEdad && /^\d+$/.test(rawEdad.trim())) {
    edad = Number(rawEdad.trim());
  } else if (fechaNacimiento) {
    edad = calcAgeFromDate(fechaNacimiento);
  }

  const alumnoRaw = getVal('Alumno:');
  const split = splitErpFullName(alumnoRaw);
  const nombreKey = normalizeNameKey(alumnoRaw);

  return {
    datos: {
      alumno: alumnoRaw,
      nombres: split.nombres,
      apellidos: split.apellidos,
      nombre_key: nombreKey,
      codigo: getVal('Código:'),
      correo: getVal('Correo:'),
      telefono: getVal('Teléfono:').replace(/^[\s-]+/, ''),
      direccion: getVal('Dirección:'),
      dni_foto: numeroFoto,
      fecha_nacimiento: fechaNacimiento,
      edad,
      sede: getVal('Sede:'),
      escuela: getVal('Escuela Profesional:'),
      plan_estudio: getVal('Plan de Estudio:'),
      condicion: getVal('Condición:'),
      ultimo_semestre: getVal('Último Semestre Estudiado:'),
      creditos: getVal('Créditos:'),
      grupo_version: getVal('Grupo / Version:'),
      ciclo: getVal('Ciclo:'),
      modalidad: getVal('Modalidad:'),
      promedio_ppae: ppaes,
      promedio_psa: $('#psa').text().trim() || '0.000',
      semestre_seleccionado: $('select#lst_semestre option:selected').text().trim(),
    },
    imgPath,
  };
}

export function parseProfileFromXajax(rawXml: string): ErpDiscoveredProfile | null {
  const frags = xajaxFragments(rawXml);
  const rawHtml =
    frags.find((p) => p.includes('lst_semestre') && p.includes('REPORTES POR ALUMNO')) ||
    frags.find((p) => p.includes('lst_semestre')) ||
    '';
  if (!rawHtml) return null;

  const $ = cheerio.load(rawHtml);
  const root: cheerio.Cheerio<any> = $('#alumnoflotantecontenido').length
    ? $('#alumnoflotantecontenido')
    : $('body').length
      ? $('body')
      : $.root();
  const fields: Record<string, string> = {};

  root.find('strong').each((_, el) => {
    const label = cleanText($(el).text()).replace(/:+$/, '').trim();
    const parent = $(el).closest('div');
    const sibling = parent.next('div');
    if (label && sibling.length && !(label in fields)) {
      fields[label] = cleanText(sibling.text()).replace(/^[-\s]+/, '');
    }
  });

  const labelMap: Record<string, string> = {
    Alumno: 'student',
    'Código': 'code',
    Sede: 'campus',
    'Escuela Profesional': 'school',
    'Plan de Estudio': 'study_plan',
    Correo: 'email',
    'Teléfono': 'phone',
    'Dirección': 'address',
    'Condición': 'condition',
    'Último Semestre Estudiado': 'last_semester',
    'Créditos': 'credits',
    'Grupo / Version': 'group_version',
    Ciclo: 'cycle',
    Modalidad: 'modality',
  };

  const data: Record<string, string> = {};
  for (const [label, key] of Object.entries(labelMap)) {
    data[key] = fields[label] || '';
  }

  const ppeEl = root.find('#ppe');
  data.average_ppaes = ppeEl.length
    ? ppeEl
        .contents()
        .filter((_, node) => node.type === 'text')
        .text()
        .trim()
    : '';
  data.average_psa = cleanText(root.find('#psa').text());

  const selector = root.find('#lst_semestre');
  const semesters: string[] = [];
  selector.find('option').each((_, opt) => {
    const v = $(opt).attr('value') || cleanText($(opt).text());
    if (v) semesters.push(v);
  });
  const selOpt = selector.find('option[selected]').first();
  const selectedSemester = selOpt.length
    ? selOpt.attr('value') || cleanText(selOpt.text())
    : semesters[0] || '';

  const reports: Record<string, string> = {};
  const anchors = root.find('a[onclick]').toArray();
  for (const [key, [label, fnName]] of Object.entries(ERP_REPORTS)) {
    const link = anchors.find((a) => cleanText($(a).text()) === label);
    const onclick = link ? $(link).attr('onclick') || '' : '';
    if (onclick.includes(`xajax_${fnName}(`)) {
      reports[key] = onclick;
    }
  }

  const imagePath = root.find('img[alt="Nombre alumno"]').attr('src') || '';

  return {
    data,
    semesters,
    selected_semester: selectedSemester,
    reports,
    image_path: imagePath,
  };
}

export function extractReportArgs(onclick: string, fnName: string, semester: string): string[] {
  const re = new RegExp(`xajax_${fnName}\\s*\\(`);
  const m = onclick.match(re);
  if (!m || m.index === undefined) {
    throw new ERPError('El ERP cambió el enlace de este reporte.', 502);
  }
  const start = m.index + m[0].length;
  const tokens: string[] = [];
  let quote: string | null = null;
  let depth = 0;
  let token = '';

  for (let i = start; i < onclick.length; i++) {
    const ch = onclick[i]!;
    if (quote) {
      token += ch;
      if (ch === quote && !token.endsWith(`\\${quote}`)) quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      token += ch;
    } else if (ch === '(') {
      depth++;
      token += ch;
    } else if (ch === ')') {
      if (depth === 0) {
        tokens.push(token.trim());
        break;
      }
      depth--;
      token += ch;
    } else if (ch === ',' && depth === 0) {
      tokens.push(token.trim());
      token = '';
    } else {
      token += ch;
    }
  }

  return tokens.map((item) => {
    if (/^(['"])[^'"\\]*\1$/.test(item)) {
      return item.slice(1, -1);
    }
    if (
      /^document\.getElementById\(['"]lst_semestre['"]\)\.value$/.test(item) ||
      /^\$\(['"]#lst_semestre['"]\)\.val\(\)$/.test(item)
    ) {
      return semester;
    }
    if (/^\d{1,8}$/.test(item)) {
      return item;
    }
    throw new ERPError(`Parámetro inesperado en reporte ERP: ${item}`, 502);
  });
}

export function extractReportUrl(raw: string): string {
  const frags = [...xajaxFragments(raw), raw];
  for (const frag of frags) {
    const $ = cheerio.load(frag);
    const iframe = $('iframe[src]').first();
    if (iframe.length) {
      const src = iframe.attr('src');
      if (src) return decodeHtmlEntities(src);
    }
    for (const pattern of [/gAbrirVentana2\(['"]([^'"]+)/, /window\.open\(['"]([^'"]+)/]) {
      const m = frag.match(pattern);
      if (m?.[1]) return decodeHtmlEntities(m[1]);
    }
  }
  throw new ERPError('El ERP no devolvió el enlace del reporte.', 502);
}

export function parseReportTables(rawHtml: string | cheerio.CheerioAPI): {
  tables: Array<{ rows: string[][] }>;
  text: string;
} {
  const $ = typeof rawHtml === 'string' ? cheerio.load(rawHtml) : rawHtml;
  const tables: Array<{ rows: string[][] }> = [];

  $('table').each((_, tbl) => {
    if (tables.length >= 12) return;
    const rows: string[][] = [];
    $(tbl)
      .find('tr')
      .slice(0, 150)
      .each((__, tr) => {
        const values = $(tr)
          .children('th, td')
          .slice(0, 30)
          .map((___, cell) => cleanText($(cell).text()).slice(0, 300))
          .get();
        if (values.length > 1) rows.push(values);
      });
    if (rows.length >= 2) tables.push({ rows });
  });

  const text = $('body').length ? cleanText($('body').text()).slice(0, 18000) : cleanText($.text()).slice(0, 18000);
  return { tables, text };
}

function parsePercentValue(raw?: string | null): number {
  if (!raw) return 0;
  const normalized = String(raw).replace(',', '.');
  const match = normalized.match(/-?\d+(?:\.\d+)?/);
  if (!match) return 0;
  const num = Number.parseFloat(match[0]);
  return Number.isFinite(num) ? num : 0;
}

function computeNeededAp3(
  ap1Raw: string,
  ap2Raw: string,
  ap3PaRaw: string,
  ap3PromRaw: string,
  formulaRaw: string,
): { ap3Pending: boolean; neededAp3: number | null } {
  const ap3Pending = !ap3PromRaw.trim() && !ap3PaRaw.trim();
  if (!ap3Pending) {
    return { ap3Pending: false, neededAp3: null };
  }

  const ap1 = Number.parseFloat(ap1Raw.replace(',', '.'));
  const ap2 = Number.parseFloat(ap2Raw.replace(',', '.'));
  if (!Number.isFinite(ap1) || !Number.isFinite(ap2)) {
    return { ap3Pending: true, neededAp3: null };
  }

  const f = formulaRaw.toUpperCase();
  const w1Match = f.match(/AP0?1\s*\*\s*(\d+(?:\.\d+)?)/);
  const w2Match = f.match(/AP0?2\s*\*\s*(\d+(?:\.\d+)?)/);
  const w3Match = f.match(/AP0?3\s*\*\s*(\d+(?:\.\d+)?)/);
  const divMatch = f.match(/\/\s*(\d+(?:\.\d+)?)\s*$/);

  if (!f.includes('AP03') && !f.includes('AP3')) {
    return { ap3Pending: true, neededAp3: null };
  }

  const w1 = w1Match?.[1] ? Number.parseFloat(w1Match[1]) : 1;
  const w2 = w2Match?.[1] ? Number.parseFloat(w2Match[1]) : 1;
  const w3 = w3Match?.[1] ? Number.parseFloat(w3Match[1]) : 1;
  const div = divMatch?.[1] ? Number.parseFloat(divMatch[1]) : w1 + w2 + w3;

  if (!Number.isFinite(w3) || w3 <= 0 || !Number.isFinite(div) || div <= 0) {
    return { ap3Pending: true, neededAp3: null };
  }

  const needed = Math.ceil((13.5 * div - ap1 * w1 - ap2 * w2) / w3);
  return {
    ap3Pending: true,
    neededAp3: Math.max(0, needed),
  };
}

export function parseGrades(rawHtml: string | cheerio.CheerioAPI) {
  const $ = typeof rawHtml === 'string' ? cheerio.load(rawHtml) : rawHtml;
  const seen = new Set<string>();
  const courses: Array<{
    code: string;
    name: string;
    name_raw: string;
    credits: string;
    contributions: Array<{ pa: string; average: string }>;
    notas_por_aporte: {
      ap1: { pa: string; prom: string };
      ap2: { pa: string; prom: string };
      ap3: { pa: string; prom: string };
    };
    formula: string;
    final: string;
    ap3_pending: boolean;
    needed_ap3: number | null;
    shift: string;
    section: string;
    teacher: string;
    teacher_raw: string;
  }> = [];

  const scanRows = (selector: string) => {
    $(selector).each((_, tr) => {
      const cells = $(tr)
        .children('th, td')
        .map((__, cell) => cleanText($(cell).text()))
        .get();
      if (cells.length < 11 || !cells[0] || !cells[1]) return;
      const head = cells[0].toLowerCase();
      if (['asignatura', 'sigla', 'código', 'codigo', 'total'].includes(head)) return;
      if (!/^[A-Z]{2,6}\d{2,5}[A-Z]?$/i.test(cells[0])) return;
      const code = cells[0].toUpperCase();
      if (seen.has(code)) return;
      seen.add(code);

      const pureCourse = purifyCourseName(cells[1]);
      const teacherRaw = cells[13] || '';
      const ap1 = { pa: cells[3] || '', prom: cells[4] || '' };
      const ap2 = { pa: cells[5] || '', prom: cells[6] || '' };
      const ap3 = { pa: cells[7] || '', prom: cells[8] || '' };
      const formula = cells[9] || '';
      const apTarget = computeNeededAp3(
        ap1.prom || ap1.pa,
        ap2.prom || ap2.pa,
        ap3.pa,
        ap3.prom,
        formula,
      );

      courses.push({
        code,
        name: pureCourse.name,
        name_raw: cells[1],
        credits: cells[2] || '',
        contributions: [
          { pa: ap1.pa, average: ap1.prom },
          { pa: ap2.pa, average: ap2.prom },
          { pa: ap3.pa, average: ap3.prom },
        ],
        notas_por_aporte: { ap1, ap2, ap3 },
        formula,
        final: cells[10] || '',
        ap3_pending: apTarget.ap3Pending,
        needed_ap3: apTarget.neededAp3,
        shift: cells[11] || '',
        section: cells[12] || '',
        teacher: purifyTeacherName(teacherRaw),
        teacher_raw: teacherRaw,
      });
    });
  };

  scanRows('.data-tbl-simple tr');
  if (courses.length === 0) {
    scanRows('table tr');
  }

  return courses;
}

export function parseAttendance(rawHtml: string | cheerio.CheerioAPI) {
  const $ = typeof rawHtml === 'string' ? cheerio.load(rawHtml) : rawHtml;
  const seen = new Set<string>();
  const courses: Array<{
    code: string;
    name: string;
    name_raw: string;
    section: string;
    teacher: string;
    teacher_raw: string;
    classes: string;
    classes_count: number;
    absences: string | null;
    justified: string | null;
    present: string | null;
    late: string | null;
    absences_pct: number;
    justified_pct: number;
    present_pct: number;
    late_pct: number;
    attended_pct: number;
    absences_count: number;
    justified_count: number;
    present_count: number;
    late_count: number;
    risk_level: 'ok' | 'warn' | 'danger';
  }> = [];

  const scanRows = (selector: string) => {
    $(selector).each((_, tr) => {
      const tds = $(tr).children('th, td');
      if (tds.length < 6) return;
      const values = tds.map((__, cell) => cleanText($(cell).text())).get();
      if (!values[0] || !values[1]) return;
      const head = values[0].toLowerCase();
      if (['asig.', 'asig', 'asignatura', 'sigla', 'código', 'codigo', 'total'].includes(head)) {
        return;
      }
      if (!/^[A-Z]{2,6}\d{2,5}[A-Z]?$/i.test(values[0])) return;
      const code = values[0].toUpperCase();
      if (seen.has(code)) return;
      seen.add(code);

      const bars: Array<string | null> = tds
        .eq(5)
        .find('.barnew')
        .slice(0, 4)
        .map((__, b) => cleanText($(b).text()) || null)
        .get();
      while (bars.length < 4) bars.push(null);

      const pureCourse = purifyCourseName(values[1]);
      const teacherRaw = values[3] || '';
      const classesStr = values[4] || '';
      const classesCount = Math.max(0, Math.round(parsePercentValue(classesStr)));
      const absencesPct = parsePercentValue(bars[0]);
      const justifiedPct = parsePercentValue(bars[1]);
      const presentPct = parsePercentValue(bars[2]);
      const latePct = parsePercentValue(bars[3]);

      const rawAttended = presentPct + justifiedPct + latePct;
      const attendedPct = Math.max(
        0,
        Math.min(100, Math.round(rawAttended > 0 ? rawAttended : 100 - absencesPct)),
      );
      const riskLevel: 'ok' | 'warn' | 'danger' =
        absencesPct >= 30 || attendedPct < 70
          ? 'danger'
          : absencesPct >= 20 || attendedPct < 80
            ? 'warn'
            : 'ok';

      courses.push({
        code,
        name: pureCourse.name,
        name_raw: values[1],
        section: values[2] || '',
        teacher: purifyTeacherName(teacherRaw),
        teacher_raw: teacherRaw,
        classes: classesStr,
        classes_count: classesCount,
        absences: bars[0] ?? null,
        justified: bars[1] ?? null,
        present: bars[2] ?? null,
        late: bars[3] ?? null,
        absences_pct: absencesPct,
        justified_pct: justifiedPct,
        present_pct: presentPct,
        late_pct: latePct,
        attended_pct: attendedPct,
        absences_count: classesCount > 0 ? Math.round((absencesPct / 100) * classesCount) : 0,
        justified_count: classesCount > 0 ? Math.round((justifiedPct / 100) * classesCount) : 0,
        present_count: classesCount > 0 ? Math.round((presentPct / 100) * classesCount) : 0,
        late_count: classesCount > 0 ? Math.round((latePct / 100) * classesCount) : 0,
        risk_level: riskLevel,
      });
    });
  };

  scanRows('.data-tbl-simple tr');
  if (courses.length === 0) {
    scanRows('table tr');
  }

  return courses;
}

export function parseSchedule(rawHtml: string | cheerio.CheerioAPI) {
  const $ = typeof rawHtml === 'string' ? cheerio.load(rawHtml) : rawHtml;
  const table = $('table.rptdetails_horz').first();
  if (!table.length) return [];

  const classes: Array<{
    day: string;
    start: string;
    end: string;
    start_24: string;
    end_24: string;
    time_range: string;
    type: 'Laboratorio' | 'Clase';
    course: string;
    course_raw: string;
    course_code: string;
    section: string;
    teacher: string;
    teacher_raw: string;
    room: string;
    room_raw: string;
    pabellon: string;
    salon_key: string;
    school: string;
  }> = [];

  const extractField = (content: string, label: string): string => {
    const re = new RegExp(
      `\\b${label}\\s*:\\s*(.*?)(?=\\s*(?:Escuela Profesional|Asignatura|Laboratorio|Secci[oó]n|Docente|Ambiente)\\s*:|$)`,
      'i',
    );
    return content.match(re)?.[1]?.trim() || '';
  };

  table.find('tr').each((_, tr) => {
    const cells = $(tr).children('td');
    if (cells.length < 8) return;
    const times = cleanText(cells.eq(0).text()).match(/\d{2}:\d{2}/g);
    if (!times || times.length < 2) return;

    const start24 = times[0]!;
    const end24 = times[1]!;
    const start12 = formatTime12h(start24);
    const end12 = formatTime12h(end24);

    for (let day = 1; day <= 7; day++) {
      const content = cleanText(cells.eq(day).text());
      if (!/\b(?:Asignatura|Laboratorio)\s*:/i.test(content)) continue;
      const isLab = /\bLaboratorio\s*:/i.test(content);
      const rawCourse = isLab
        ? extractField(content, 'Laboratorio')
        : extractField(content, 'Asignatura');
      const rawTeacher = extractField(content, 'Docente');
      const rawRoom = extractField(content, 'Ambiente');
      const rawSection = extractField(content, 'Secci[oó]n');

      const pureCourse = purifyCourseName(rawCourse);
      const pureRoom = purifyRoom(rawRoom);

      classes.push({
        day: DAYS[day] || '',
        start: start12,
        end: end12,
        start_24: start24,
        end_24: end24,
        time_range: `${start12} - ${end12}`,
        type: isLab ? 'Laboratorio' : 'Clase',
        course: pureCourse.name,
        course_raw: rawCourse,
        course_code: pureCourse.courseCode,
        section: rawSection || pureCourse.section,
        teacher: purifyTeacherName(rawTeacher),
        teacher_raw: rawTeacher,
        room: pureRoom.room,
        room_raw: pureRoom.roomRaw,
        pabellon: pureRoom.pabellon,
        salon_key: pureRoom.salonKey,
        school: extractField(content, 'Escuela Profesional'),
      });
    }
  });

  return classes;
}

export function parseStudyPlan(rawHtml: string | cheerio.CheerioAPI) {
  const $ = typeof rawHtml === 'string' ? cheerio.load(rawHtml) : rawHtml;
  const cycles: Array<{
    cycle: string;
    courses: Array<Record<string, string>>;
  }> = [];

  $('tr').each((_, heading) => {
    if ($(heading).find('tr').length > 0) return;
    const txt = cleanText($(heading).text());
    if (!/^Ciclo:\s*\d{1,2}$/i.test(txt)) return;

    const container = $(heading).next('tr');
    const table = container.find('table.rptdetails').first();
    if (!table.length) return;

    const courses: Array<Record<string, string>> = [];
    table.find('tr').each((__, row) => {
      const cells = $(row).children('td, th');
      if (cells.length < 12) return;
      const values = cells
        .slice(0, 12)
        .map((___, c) => cleanText($(c).text()))
        .get();
      if (!/^\d+$/.test(values[0] || '') || !values[1] || !values[2]) return;
      courses.push({
        number: values[0]!,
        code: values[1]!,
        name: values[2]!,
        category: values[3] || '',
        credits: values[4] || '',
        theory_hours: values[5] || '',
        practice_hours: values[6] || '',
        lab_hours: values[7] || '',
        total_hours: values[8] || '',
        type: values[9] || '',
        mode: values[10] || '',
        prerequisite: values[11] || '',
      });
    });

    if (courses.length > 0) {
      cycles.push({
        cycle: txt.split(':', 2)[1]?.trim() || txt,
        courses,
      });
    }
  });

  return cycles;
}

function assertReportNotExpired(raw: string) {
  if (!raw || !raw.trim()) {
    throw new ERPError('El ERP devolvió un reporte vacío o expirado.', 401);
  }
  const visible = cleanText(cheerio.load(raw).text());
  if (/\bAccess denied\b|su sesi[oó]n ha caducado|sesi[oó]n expirada|sesion expirada/i.test(`${visible} ${raw}`)) {
    throw new ERPError('El ERP negó el reporte o la sesión expiró.', 401);
  }
}

// ============================================================
// Datos Generales + Descarga de Avatar (compatibilidad con Auth/Connect)
// ============================================================
export async function fetchErpDatosGenerales(
  codigo: string,
  cookies: Record<string, string>,
): Promise<ErpDatosResult> {
  const session: HotErpSession = {
    cookies: { ...COOKIES_PRE_LOGIN, ...cookies },
    cookieHeader: buildErpCookieHeader(cookies),
    codigo,
    validatedAt: Date.now(),
  };

  const text1 = await erpPostXajax(session, '_ReportesporAlumno', [codigo]);
  const matchArgs = text1.match(/xajax__InterfazReportexAlumno\((.*?)\)/);
  if (!matchArgs?.[1]) {
    throw new ERPError(
      'No se encontraron datos en ERP (_ReportesporAlumno). Verifica sesión o código.',
      401,
    );
  }

  const args = matchArgs[1].split(',').map((a) => a.replace(/'/g, '').trim());
  const text2 = await erpPostXajax(session, '_InterfazReportexAlumno', args);
  if (!text2.includes('xjx')) {
    throw new ERPError('Sesión ERP inválida en _InterfazReportexAlumno.', 401);
  }

  const parsed = parseHtmlAlumnoDatos(text2);
  if (!parsed || !parsed.datos.alumno) {
    throw new ERPError('El HTML del alumno en ERP retornó vacío.', 502);
  }

  let fotoBuffer: Buffer | null = null;
  let fotoContentType: string | null = null;

  if (parsed.imgPath) {
    try {
      const fullImgUrl = parsed.imgPath.startsWith('http')
        ? parsed.imgPath
        : `${ERP_BASE_URL}/${parsed.imgPath.replace(/^\/+/, '')}`;
      const imgRes = await fetch(fullImgUrl, {
        headers: {
          'User-Agent': HEADERS_BASE['User-Agent']!,
          Cookie: session.cookieHeader,
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
          Referer: ERP_INDEX_URL,
        },
        signal: AbortSignal.timeout(12_000),
      });
      if (imgRes.ok) {
        const arrBuf = await imgRes.arrayBuffer();
        if (arrBuf.byteLength > 100) {
          fotoBuffer = Buffer.from(arrBuf);
          fotoContentType = imgRes.headers.get('content-type') || 'image/jpeg';
        }
      }
    } catch {
      // Foto no bloquea conexión
    }
  }

  return {
    datos: parsed.datos,
    imgPath: parsed.imgPath,
    fotoBuffer,
    fotoContentType,
  };
}

// ============================================================
// Reportes dinámicos + Complete paralelo (con auto-relogin)
// ============================================================
export async function discoverErpProfile(
  idUser: string,
  forceRefresh = false,
): Promise<{ session: HotErpSession; profile: ErpDiscoveredProfile }> {
  const { value } = await globalCache.getOrFetch(
    `erp:profile:${idUser}`,
    30 * 60 * 1000,
    async () => {
      let session = await ensureActiveErpSession(idUser);

      const loadOnce = async (sess: HotErpSession): Promise<ErpDiscoveredProfile | null> => {
        const initial = await erpPostXajax(sess, '_ReportesporAlumno', [sess.codigo]);
        const match = initial.match(/xajax__InterfazReportexAlumno\(([^)]*)\)/);
        if (!match?.[1]) return null;
        const args = Array.from(match[1].matchAll(/'([^']*)'/g)).map((m) => m[1] || '');
        if (args.length < 4) return null;
        const xml2 = await erpPostXajax(sess, '_InterfazReportexAlumno', args);
        return parseProfileFromXajax(xml2);
      };

      let profile = await loadOnce(session);
      if (!profile || !profile.data.student || !profile.data.code) {
        session = await ensureActiveErpSession(idUser, { forceRelogin: true });
        profile = await loadOnce(session);
      }
      if (!profile || !profile.data.student || !profile.data.code) {
        throw new ERPError('El ERP no devolvió el perfil del alumno.', 502);
      }

      return { session, profile };
    },
    { forceRefresh, staleWhileRevalidateMs: 60 * 60 * 1000 },
  );

  const hot = hotErpSessions.get(idUser);
  const session = hot || (await ensureActiveErpSession(idUser));
  return { session, profile: value.profile };
}

export async function getErpProfilePublic(idUser: string, forceRefresh = false) {
  const { profile } = await discoverErpProfile(idUser, forceRefresh);
  const catalog = Object.entries(ERP_REPORTS).map(([key, [label]]) => ({
    key,
    label,
    available: key in profile.reports,
  }));
  return {
    data: profile.data,
    semesters: profile.semesters,
    selected_semester: profile.selected_semester,
    reports: catalog,
    original: `${ERP_BASE_URL}/`,
  };
}

export async function fetchErpReport(
  idUser: string,
  kind: ErpReportKind,
  semester?: string,
  forceRefresh = false,
  preloadedProfile?: ErpDiscoveredProfile,
) {
  if (!(kind in ERP_REPORTS)) {
    throw new ERPError(`Reporte "${kind}" no soportado.`, 400);
  }

  let profile = preloadedProfile || (await discoverErpProfile(idUser, false)).profile;
  const requestedSem = semester?.trim();
  if (
    !profile.reports[kind] ||
    (requestedSem && profile.semesters.length > 0 && !profile.semesters.includes(requestedSem))
  ) {
    ({ profile } = await discoverErpProfile(idUser, true));
  }
  const targetSemester = requestedSem || profile.selected_semester || profile.semesters[0] || '';
  if (!targetSemester || (profile.semesters.length > 0 && !profile.semesters.includes(targetSemester))) {
    throw new ERPError(
      `Semestre "${targetSemester}" no está disponible en ERP (${profile.semesters.join(', ')}).`,
      400,
    );
  }

  const freshTtlMs =
    kind === 'grades'
      ? 2 * 60 * 1000
      : kind === 'attendance'
        ? 3 * 60 * 1000
        : 15 * 60 * 1000;
  const swrTtlMs =
    kind === 'grades' || kind === 'attendance' ? 30 * 60 * 1000 : 60 * 60 * 1000;

  const cacheKey = `erp:report:${idUser}:${kind}:${targetSemester}`;
  const { value, cacheHit } = await globalCache.getOrFetch(
    cacheKey,
    freshTtlMs,
    async () => {
      const [label, fnName] = ERP_REPORTS[kind];
      const onclick = profile.reports[kind];
      if (!onclick) {
        throw new ERPError(`El reporte "${label}" no está habilitado para esta cuenta.`, 404);
      }
      const args = extractReportArgs(onclick, fnName, targetSemester);
      let session = await ensureActiveErpSession(idUser);

      const fetchInner = async (sess: HotErpSession) => {
        const xml = await erpPostXajax(sess, fnName, args);
        assertReportNotExpired(xml);
        const url = extractReportUrl(xml);
        let html = await erpGetSafe(sess, url);
        assertReportNotExpired(html);
        let $ = cheerio.load(html);
        $('script, style, noscript').remove();
        let { tables, text } = parseReportTables($);
        if (tables.length === 0) {
          const nestedSrc = $('iframe[src]').first().attr('src');
          if (nestedSrc) {
            html = await erpGetSafe(sess, decodeHtmlEntities(nestedSrc));
            assertReportNotExpired(html);
            $ = cheerio.load(html);
            $('script, style, noscript').remove();
            ({ tables, text } = parseReportTables($));
          }
        }
        return { $, tables, text };
      };

      let fetched: { $: cheerio.CheerioAPI; tables: Array<{ rows: string[][] }>; text: string };
      try {
        fetched = await fetchInner(session);
      } catch (err) {
        if (err instanceof ERPError && err.status === 401) {
          session = await ensureActiveErpSession(idUser, { forceRelogin: true });
          fetched = await fetchInner(session);
        } else {
          throw err;
        }
      }

      const result: Record<string, unknown> = {
        kind,
        title: label,
        semester: targetSemester,
        semesters: profile.semesters,
        selected_semester: profile.selected_semester,
        tables: fetched.tables,
        text: fetched.text,
        original: `${ERP_BASE_URL}/`,
      };

      if (kind === 'grades') result.courses = parseGrades(fetched.$);
      else if (kind === 'attendance') result.courses = parseAttendance(fetched.$);
      else if (kind === 'schedule') result.classes = parseSchedule(fetched.$);
      else if (kind === 'study_plan') result.cycles = parseStudyPlan(fetched.$);

      return result;
    },
    { forceRefresh, staleWhileRevalidateMs: swrTtlMs },
  );

  return { ...value, cacheHit };
}

export async function fetchCompleteErp(
  idUser: string,
  semester?: string,
  options?: { kinds?: ErpReportKind[]; forceRefresh?: boolean },
) {
  const started = performance.now();
  const forceRefresh = options?.forceRefresh === true;
  const { profile: rawProfile } = await discoverErpProfile(idUser, forceRefresh);
  const catalog = Object.entries(ERP_REPORTS).map(([key, [label]]) => ({
    key,
    label,
    available: key in rawProfile.reports,
  }));
  const profileInfo = {
    data: rawProfile.data,
    semesters: rawProfile.semesters,
    selected_semester: rawProfile.selected_semester,
    reports: catalog,
    original: `${ERP_BASE_URL}/`,
  };
  const targetSemester =
    semester?.trim() ||
    profileInfo.selected_semester ||
    profileInfo.semesters[0] ||
    '';

  const defaultKinds: ErpReportKind[] = [
    'schedule',
    'grades',
    'attendance',
    'study_plan',
    'enrolled',
  ];
  const requestedKinds = options?.kinds?.length ? options.kinds : defaultKinds;
  const availableSet = new Set(
    profileInfo.reports.filter((r) => r.available).map((r) => r.key),
  );
  const kindsToFetch = requestedKinds.filter((k) => availableSet.has(k));

  const reports: Record<string, unknown> = {};
  const errors: Record<string, string> = {};

  await mapConcurrent(kindsToFetch, 6, async (kind) => {
    try {
      reports[kind] = await fetchErpReport(idUser, kind, targetSemester, forceRefresh, rawProfile);
    } catch (err) {
      errors[kind] = err instanceof Error ? err.message : String(err);
    }
  });

  return {
    semester: targetSemester,
    profile: profileInfo,
    reports,
    errors,
    complete: Object.keys(errors).length === 0,
    duration_ms: Math.round(performance.now() - started),
  };
}

export function prewarmUserErp(idUser: string): void {
  const now = Date.now();
  const prev = erpPrewarmLastAt.get(idUser) ?? 0;
  if (now - prev < 3 * 60 * 1000) return;
  erpPrewarmLastAt.set(idUser, now);

  void (async () => {
    try {
      const { profile } = await discoverErpProfile(idUser, false);
      const sem = profile.selected_semester || profile.semesters[0] || '';
      const warmKinds: ErpReportKind[] = ['schedule', 'grades', 'attendance', 'study_plan'];
      await Promise.allSettled(
        warmKinds
          .filter((k) => k in profile.reports)
          .map((k) => fetchErpReport(idUser, k, sem, false, profile)),
      );
    } catch {
      // No propagar errores de precarga en segundo plano
    }
  })();
}

export function invalidateErpCache(idUser: string): void {
  hotErpSessions.delete(idUser);
  globalCache.invalidatePrefix(`erp:profile:${idUser}`);
  globalCache.invalidatePrefix(`erp:report:${idUser}:`);
}

// ============================================================
// Encuestas Automatizadas del ERP (encuestas.js -> Bun TS)
// ============================================================
export function parseSurveyListFromXml(rawXml: string) {
  const frags = xajaxFragments(rawXml);
  const rows: Array<{
    nro: string;
    semestre: string;
    evaluado: string;
    nombre: string;
    estado: string;
    id_encuesta: string;
    param2: string;
    id_poblacion: string;
    modo: string;
  }> = [];

  for (const part of frags) {
    const $ = cheerio.load(part);
    $('tbody#tab_Body tr').each((_, el) => {
      const tds = $(el).children('th, td');
      if (tds.length < 7) return;

      const onclick = $(el).find('a').attr('onclick') || '';
      let id_enc = '';
      let param2 = '';
      let id_pob = '';
      let modo = '';
      const m = onclick.match(
        /xajax__interfazEcsMisEncuestasView\('([^']*)','([^']*)','([^']*)','([^']*)'\)/,
      );
      if (m) {
        [, id_enc = '', param2 = '', id_pob = '', modo = ''] = m;
      }

      rows.push({
        nro: cleanText(tds.eq(0).text()),
        semestre: cleanText(tds.eq(2).text()),
        evaluado: cleanText(tds.eq(3).text()),
        nombre: cleanText(tds.eq(5).text()),
        estado: cleanText(tds.eq(6).text()),
        id_encuesta: id_enc,
        param2,
        id_poblacion: id_pob,
        modo,
      });
    });
  }

  return rows;
}

export function extractSurveyDataJson(htmlContent: string): Array<Record<string, unknown>> {
  const m = htmlContent.match(/data:\s*(\[[\s\S]+)/);
  if (!m?.[1]) return [];
  const raw = m[1];
  let depth = 0;
  let inString = false;
  let quoteChar = '';
  let escaped = false;
  let end = 0;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (inString) {
      if (ch === quoteChar) inString = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = true;
      quoteChar = ch;
      continue;
    }
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  if (end <= 0) return [];
  try {
    return JSON.parse(raw.slice(0, end)) as Array<Record<string, unknown>>;
  } catch {
    return [];
  }
}

async function fetchEvaluatedPersonPhotoWebp(
  session: HotErpSession,
  primerRegistro: Record<string, unknown>,
): Promise<string | null> {
  try {
    const codigoAlumno = String(
      primerRegistro.codigo_alumno ??
        primerRegistro.codigoAlumno ??
        primerRegistro.cod_alumno ??
        primerRegistro.alumno ??
        '',
    );
    const codigoTrabajador = String(
      primerRegistro.codigo_trabajador ??
        primerRegistro.codigoTrabajador ??
        primerRegistro.cod_trabajador ??
        primerRegistro.trabajador ??
        '',
    );
    if (!codigoAlumno && !codigoTrabajador) return null;

    const params = new URLSearchParams({
      _codigoAlumno: codigoAlumno,
      _codigoTrabajador: codigoTrabajador,
      _tipoEvaluado: String(
        primerRegistro.tipo_evaluado ??
          primerRegistro.tipoEvaluado ??
          primerRegistro.tip_evaluado ??
          primerRegistro.evaluado ??
          '',
      ),
      _codigoUni: String(
        primerRegistro.codigo_uni ??
          primerRegistro.codigoUni ??
          primerRegistro.cod_uni ??
          primerRegistro.uni ??
          '',
      ),
      _flag: String(primerRegistro.flag ?? '12'),
    });

    const respMeta = await fetch(`${ERP_SURVEY_BASE_DIR}/poblacionGrid.php?${params.toString()}`, {
      headers: { ...HEADERS_BASE, Cookie: session.cookieHeader },
      signal: AbortSignal.timeout(10_000),
    });
    const metaText = await respMeta.text();
    let imgFileName = 'image.php';
    try {
      const parsed = JSON.parse(metaText) as { imagen?: string };
      imgFileName = parsed.imagen || 'image.php';
    } catch {
      const m = metaText.match(/"imagen"\s*:\s*"([^"]+)"/);
      imgFileName = m?.[1] || 'image.php';
    }

    const imgUrl = imgFileName.startsWith('http')
      ? imgFileName
      : `${ERP_BASE_URL}/${imgFileName.replace(/^\/+/, '')}`;
    const imgRes = await fetch(imgUrl, {
      headers: {
        ...HEADERS_BASE,
        Cookie: session.cookieHeader,
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!imgRes.ok) return null;

    const rawBuf = Buffer.from(await imgRes.arrayBuffer());
    if (rawBuf.byteLength < 100) return null;

    const opt = await optimizePhotoToWebp(rawBuf, 256, 80);
    return `data:image/webp;base64,${opt.buffer.toString('base64')}`;
  } catch {
    return null;
  }
}

export async function listErpSurveys(idUser: string) {
  let session = await ensureActiveErpSession(idUser);
  let xml = await erpPostXajax(session, '_interfazEcsMisEncuestasMain');
  let frags = xajaxFragments(xml);

  if (frags.length === 0) {
    session = await ensureActiveErpSession(idUser, { forceRelogin: true });
    xml = await erpPostXajax(session, '_interfazEcsMisEncuestasMain');
    frags = xajaxFragments(xml);
  }

  if (frags.length === 0) {
    throw new ERPError('El ERP no devolvió el listado de encuestas.', 502);
  }

  const encuestas = parseSurveyListFromXml(xml);
  return {
    total_encuestas: encuestas.length,
    encuestas,
  };
}

export async function openSurveyWorkroom(idUser: string, nroOrIndex: string | number) {
  cleanupExpiredWorkrooms();
  const session = await ensureActiveErpSession(idUser);
  const { encuestas } = await listErpSurveys(idUser);

  const idx = Number.parseInt(String(nroOrIndex), 10) - 1;
  const elegida =
    encuestas.find((e) => e.nro === String(nroOrIndex)) ||
    (idx >= 0 && idx < encuestas.length ? encuestas[idx] : undefined);

  if (!elegida) {
    throw new ERPError(
      `No existe la encuesta #${nroOrIndex}. Total disponibles: ${encuestas.length}.`,
      404,
    );
  }
  if (!elegida.id_encuesta || !elegida.id_poblacion) {
    throw new ERPError(
      `La encuesta #${elegida.nro} (${elegida.evaluado}) no tiene botón habilitado en el ERP.`,
      409,
    );
  }

  const respView = await erpPostXajax(session, '_interfazEcsMisEncuestasView', [
    elegida.id_encuesta,
    elegida.param2,
    elegida.id_poblacion,
    elegida.modo,
  ]);
  const matchUrl = respView.match(/window\.open\('([^']+)'/);
  if (!matchUrl?.[1]) {
    throw new ERPError('El ERP no devolvió el enlace de la encuesta.', 502);
  }

  let linkReal = decodeHtmlEntities(matchUrl[1]);
  if (linkReal.startsWith('?')) linkReal = `${ERP_BASE_URL}/${linkReal}`;
  else if (!linkReal.startsWith('http')) {
    linkReal = `${ERP_BASE_URL}/${linkReal.replace(/^\/+/, '')}`;
  }

  const htmlContent = await erpGetSafe(session, linkReal);
  const registros = extractSurveyDataJson(htmlContent);
  if (registros.length === 0) {
    throw new ERPError('No se encontraron preguntas en la encuesta.', 502);
  }

  const primerRegistro = registros[0] ?? {};
  const imagenBase64 = await fetchEvaluatedPersonPhotoWebp(session, primerRegistro);

  const stripHtml = (s: unknown) =>
    cleanText(cheerio.load(String(s ?? '')).text());

  const seccionesMap = new Map<
    string,
    { id_seccion: string; nombre: string; preguntas: Map<string, SurveyQuestion> }
  >();
  let totalPreguntas = 0;

  for (const reg of registros) {
    const idSec = String(reg.id_seccion ?? '');
    const idPreg = String(reg.id_pregunta ?? '');
    if (!idSec || !idPreg) continue;

    let sec = seccionesMap.get(idSec);
    if (!sec) {
      sec = {
        id_seccion: idSec,
        nombre: stripHtml(reg.nseccion),
        preguntas: new Map(),
      };
      seccionesMap.set(idSec, sec);
    }

    let preg = sec.preguntas.get(idPreg);
    if (!preg) {
      preg = {
        id_pregunta: idPreg,
        texto: stripHtml(reg.npregunta),
        opciones: [],
      };
      sec.preguntas.set(idPreg, preg);
      totalPreguntas++;
    }

    preg.opciones.push({
      id_opcion: String(reg.id_opcion ?? ''),
      texto: stripHtml(reg.nopcion),
      valor: Number.parseInt(String(reg.valor ?? '0'), 10) || 0,
    });
  }

  const secciones: SurveySection[] = Array.from(seccionesMap.values()).map((s) => ({
    id_seccion: s.id_seccion,
    nombre: s.nombre,
    preguntas: Array.from(s.preguntas.values()),
  }));

  const salaId = `sala_${randomUUID().slice(0, 12)}`;
  const ttlMinutes = 10;
  const infoGeneral = {
    encuestado: stripHtml(primerRegistro.persona_evaluada) || elegida.evaluado,
    titulo: stripHtml(primerRegistro.titulo) || elegida.nombre,
    descripcion:
      String(primerRegistro.descripcion ?? primerRegistro.alcance ?? '') ||
      'Encuesta de percepción y desempeño',
    semestre: String(primerRegistro.semestre ?? elegida.semestre),
    imagen_base64: imagenBase64,
  };

  surveyWorkrooms.set(salaId, {
    id: salaId,
    idUser,
    id_poblacion: elegida.id_poblacion,
    link_real: linkReal,
    total_preguntas: totalPreguntas,
    informacion_general: infoGeneral,
    secciones,
    cookieHeader: session.cookieHeader,
    expiresAt: Date.now() + ttlMinutes * 60 * 1000,
  });

  return {
    mensaje: `Sala de trabajo generada. Tienes ${ttlMinutes} minutos para resolverla.`,
    sala_id: salaId,
    total_preguntas: totalPreguntas,
    informacion_general: infoGeneral,
  };
}

export function getSurveyWorkroomQuestions(
  idUser: string,
  salaId: string,
  version: '1' | '2' | '3',
) {
  cleanupExpiredWorkrooms();
  const sala = surveyWorkrooms.get(salaId);
  if (!sala || sala.idUser !== idUser) {
    throw new ERPError('La sala de trabajo no existe o ya expiró.', 404);
  }

  const base = {
    sala_id: salaId,
    informacion_general: sala.informacion_general,
    total_preguntas: sala.total_preguntas,
  };

  if (version === '1') {
    return {
      ...base,
      version_usada: 'Manual',
      secciones: sala.secciones,
    };
  }

  const resueltas = structuredClone(sala.secciones);
  const respuestas_sugeridas: Array<{ idOpt: string; value: number; comm: string }> = [];

  for (const sec of resueltas) {
    for (const preg of sec.preguntas) {
      if (preg.opciones.length === 0) continue;
      const chosen =
        version === '2'
          ? preg.opciones[Math.floor(Math.random() * preg.opciones.length)]!
          : preg.opciones.reduce((best, cur) => (cur.valor > best.valor ? cur : best));
      (preg as SurveyQuestion & { respuesta_seleccionada?: SurveyQuestionOption }).respuesta_seleccionada =
        chosen;
      respuestas_sugeridas.push({
        idOpt: chosen.id_opcion,
        value: chosen.valor,
        comm: '',
      });
    }
  }

  return {
    ...base,
    version_usada: version === '2' ? 'Aleatoria' : 'Máxima Nota',
    secciones: resueltas,
    respuestas_sugeridas,
  };
}

export async function submitSurveyWorkroom(
  idUser: string,
  salaId: string,
  respuestas: Array<{ idOpt: string | number; value: string | number; comm?: string }>,
) {
  cleanupExpiredWorkrooms();
  const sala = surveyWorkrooms.get(salaId);
  if (!sala || sala.idUser !== idUser) {
    throw new ERPError('La sala de trabajo ya caducó o no existe.', 404);
  }

  let cadenaFinal = '';
  for (const r of respuestas) {
    cadenaFinal += `${r.idOpt}^${r.value}^${r.comm || ''}~`;
  }

  const payload =
    `xajax=_interfazEcsMisEncuestasGrabar` +
    `&xajaxr=${Date.now()}` +
    `&xajaxargs[]=1` +
    `&xajaxargs[]=${encodeURIComponent(sala.id_poblacion)}` +
    `&xajaxargs[]=${encodeURIComponent(cadenaFinal)}` +
    `&xajaxargs[]=${sala.total_preguntas}` +
    `&xajaxargs[]=0`;

  const res = await fetch(sala.link_real, {
    method: 'POST',
    headers: {
      ...HEADERS_BASE,
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Cookie: sala.cookieHeader,
    },
    body: payload,
    signal: AbortSignal.timeout(15_000),
  });
  const body = await res.text();
  surveyWorkrooms.delete(salaId);

  const matchAlert = body.match(/alert\('([^']+)'\)/);
  return {
    mensaje: '¡Encuesta enviada y grabada con éxito en la Universidad!',
    respuesta_universidad: matchAlert?.[1] || 'Petición procesada en el ERP',
  };
}
