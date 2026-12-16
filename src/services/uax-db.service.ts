import { timingSafeEqual } from 'node:crypto';
import { globalCache } from '../lib/cache.ts';
import { decryptJson, decryptText, encryptJson, encryptText } from '../lib/crypto.ts';
import { query } from '../lib/db.ts';
import {
  buildCustomIdentityId,
  evaluateIdentityMatch,
  normalizeNameKey,
  type IdentityMatchTipo,
} from '../lib/identity.ts';

export type Plataforma = 'erp' | 'aula';

export interface UaxUserRow {
  id: string;
  codigo: string;
  activo: boolean;
  etapa_registro: number;
  identidad_verificada: boolean;
  voice_model_id: string;
  thinking_style: string;
  voice_enabled: boolean;
  voice_notifications_enabled: boolean;
  theme_id: string;
  theme_mode: string;
  ultimo_acceso_at: string;
  created_at: string;
  updated_at: string;
}

export interface UpsertConnectionInput {
  idUser: string;
  plataforma: Plataforma;
  platformUser?: string | null;
  platformPassPlain?: string | null;
  nombrePlataforma?: string | null;
  nombresPlataforma?: string | null;
  apellidosPlataforma?: string | null;
  nombreKey?: string | null;
  coincideIdentidad?: boolean;
  coincidenciaTipo?: string | null;
  tokenPlain: string;
  conexionObj: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  estado?: 'activo' | 'expirado' | 'error';
  expiresAt?: Date | null;
}

export interface UpsertUserInfoInput {
  source: 'erp' | 'aula' | 'manual';
  moodle_user_id?: number | null;
  nombres?: string | null;
  apellidos?: string | null;
  nombre_completo?: string | null;
  nombre_key?: string | null;
  identidad_custom_id?: string | null;
  dni?: string | null;
  edad?: number | null;
  fecha_nacimiento?: string | null;
  correo?: string | null;
  telefono?: string | null;
  direccion?: string | null;
  imagen_url?: string | null;
  imagen_path?: string | null;
  sede?: string | null;
  escuela?: string | null;
  ciudad?: string | null;
  pais?: string | null;
  plan_estudio?: string | null;
  condicion?: string | null;
  ultimo_semestre?: string | null;
  creditos?: string | null;
  grupo_version?: string | null;
  ciclo?: string | null;
  modalidad?: string | null;
  promedio_ppae?: string | null;
  promedio_psa?: string | null;
  semestre_seleccionado?: string | null;
  datos_extra?: Record<string, unknown>;
}

const USER_SELECT = `id, codigo, activo, etapa_registro, identidad_verificada, voice_model_id, thinking_style, voice_enabled, voice_notifications_enabled, theme_id, theme_mode, ultimo_acceso_at, created_at, updated_at`;

let prefsSchemaEnsured = false;
export async function ensureUserPrefsSchema(): Promise<void> {
  if (prefsSchemaEnsured) return;
  try {
    await query(
      `ALTER TABLE uax.users
         ADD COLUMN IF NOT EXISTS voice_enabled BOOLEAN NOT NULL DEFAULT TRUE,
         ADD COLUMN IF NOT EXISTS voice_notifications_enabled BOOLEAN NOT NULL DEFAULT TRUE,
         ADD COLUMN IF NOT EXISTS theme_id TEXT NOT NULL DEFAULT 'default',
         ADD COLUMN IF NOT EXISTS theme_mode TEXT NOT NULL DEFAULT 'dark'`,
    );
    prefsSchemaEnsured = true;
  } catch {
    // Se reintenta en la siguiente invocación si DB aún no está lista
  }
}

const userIdToCodigo = new Map<string, string>();

export function invalidateUserSummaryCache(idUser?: string | null, codigo?: string | null): void {
  const knownCodigo = codigo ? normalizeCodigo(codigo) : idUser ? userIdToCodigo.get(idUser) : undefined;
  if (idUser) {
    globalCache.delete(`user:summary:${idUser}`);
  }
  if (knownCodigo) {
    globalCache.delete(`user:summary:${knownCodigo}`);
  }
}

function normalizeCodigo(codigo: string): string {
  return codigo.trim().toLowerCase();
}

function emptyToNull(val?: string | null): string | null {
  if (val === undefined || val === null) return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export async function upsertUser(
  codigo: string,
  passPlain: string,
  prefs?: {
    voiceModelId?: string;
    thinkingStyle?: string;
    voiceEnabled?: boolean;
    voiceNotificationsEnabled?: boolean;
    themeId?: string;
    themeMode?: string;
  },
): Promise<UaxUserRow> {
  await ensureUserPrefsSchema();
  const normCodigo = normalizeCodigo(codigo);
  const encryptedPass = encryptText(passPlain);
  const rawVoice = prefs?.voiceModelId?.trim().toLowerCase();
  const isDisabledVoiceAlias = rawVoice === 'none' || rawVoice === 'off' || rawVoice === 'disabled';
  const voice = !isDisabledVoiceAlias && rawVoice ? rawVoice : 'kumanta';
  const style = prefs?.thinkingStyle?.trim() || 'analitico';
  const voiceEnabled = prefs?.voiceEnabled ?? (isDisabledVoiceAlias ? false : true);
  const voiceNotificationsEnabled = prefs?.voiceNotificationsEnabled ?? true;
  const themeId = prefs?.themeId?.trim() || 'default';
  const themeMode = prefs?.themeMode?.trim() === 'light' ? 'light' : 'dark';

  const { rows } = await query<UaxUserRow>(
    `INSERT INTO uax.users (codigo, pass, voice_model_id, thinking_style, voice_enabled, voice_notifications_enabled, theme_id, theme_mode, ultimo_acceso_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
     ON CONFLICT (codigo) DO UPDATE
       SET pass = EXCLUDED.pass,
           activo = TRUE,
           voice_model_id = COALESCE($9, uax.users.voice_model_id),
           thinking_style = COALESCE($10, uax.users.thinking_style),
           voice_enabled = COALESCE($11, uax.users.voice_enabled),
           voice_notifications_enabled = COALESCE($12, uax.users.voice_notifications_enabled),
           theme_id = COALESCE($13, uax.users.theme_id),
           theme_mode = COALESCE($14, uax.users.theme_mode),
           ultimo_acceso_at = NOW(),
           updated_at = NOW()
     RETURNING ${USER_SELECT}`,
    [
      normCodigo,
      encryptedPass,
      voice,
      style,
      voiceEnabled,
      voiceNotificationsEnabled,
      themeId,
      themeMode,
      !isDisabledVoiceAlias && rawVoice ? rawVoice : null,
      prefs?.thinkingStyle?.trim() || null,
      prefs?.voiceEnabled !== undefined ? prefs.voiceEnabled : isDisabledVoiceAlias ? false : null,
      prefs?.voiceNotificationsEnabled ?? null,
      prefs?.themeId?.trim() || null,
      prefs?.themeMode?.trim() ? (prefs.themeMode.trim() === 'light' ? 'light' : 'dark') : null,
    ],
  );
  const created = rows[0]!;
  userIdToCodigo.set(created.id, created.codigo);
  invalidateUserSummaryCache(created.id, created.codigo);
  return created;
}

export async function findUserById(idUser: string): Promise<UaxUserRow | null> {
  const { rows } = await query<UaxUserRow>(
    `SELECT ${USER_SELECT} FROM uax.users WHERE id = $1 LIMIT 1`,
    [idUser],
  );
  return rows[0] ?? null;
}

export async function findUserByCodigo(codigo: string): Promise<UaxUserRow | null> {
  const { rows } = await query<UaxUserRow>(
    `SELECT ${USER_SELECT} FROM uax.users WHERE codigo = $1 LIMIT 1`,
    [normalizeCodigo(codigo)],
  );
  return rows[0] ?? null;
}

export async function verifyUserPassword(
  codigo: string,
  passPlain: string,
): Promise<UaxUserRow | null> {
  const { rows } = await query<UaxUserRow & { pass: string }>(
    `SELECT ${USER_SELECT}, pass FROM uax.users WHERE codigo = $1 LIMIT 1`,
    [normalizeCodigo(codigo)],
  );
  const row = rows[0];
  if (!row || !row.activo) return null;

  const stored = decryptText(row.pass);
  const bufA = Buffer.from(stored, 'utf8');
  const bufB = Buffer.from(passPlain, 'utf8');
  if (bufA.length !== bufB.length || !timingSafeEqual(bufA, bufB)) return null;

  const { pass: _ignored, ...user } = row;
  return user;
}

export async function findUserByCodigoOrName(params: {
  codigo?: string;
  nombreKey?: string;
}): Promise<{ user: UaxUserRow; matchedBy: 'codigo' | 'nombre' } | null> {
  if (params.codigo) {
    const byCode = await findUserByCodigo(params.codigo);
    if (byCode) return { user: byCode, matchedBy: 'codigo' };
  }
  if (params.nombreKey) {
    const { rows } = await query<UaxUserRow>(
      `SELECT u.id, u.codigo, u.activo, u.etapa_registro, u.identidad_verificada,
              u.voice_model_id, u.thinking_style, u.ultimo_acceso_at, u.created_at, u.updated_at
       FROM uax.users u
       LEFT JOIN uax.user_info ui ON ui.id_user = u.id
       LEFT JOIN uax.plataforma_conexiones pc ON pc.id_user = u.id
       WHERE ui.nombre_key = $1 OR pc.nombre_key = $1
       ORDER BY u.updated_at DESC
       LIMIT 1`,
      [params.nombreKey],
    );
    if (rows[0]) return { user: rows[0], matchedBy: 'nombre' };
  }
  return null;
}

export async function updateUserPreferences(
  idUser: string,
  prefs: {
    voiceModelId?: string;
    thinkingStyle?: string;
    voiceEnabled?: boolean;
    voiceNotificationsEnabled?: boolean;
    themeId?: string;
    themeMode?: string;
  },
): Promise<UaxUserRow> {
  await ensureUserPrefsSchema();
  const rawVoice = prefs.voiceModelId?.trim().toLowerCase();
  const isDisabledVoiceAlias = rawVoice === 'none' || rawVoice === 'off' || rawVoice === 'disabled';
  const validVoiceId = !isDisabledVoiceAlias && rawVoice ? rawVoice : undefined;
  const effectiveVoiceEnabled =
    prefs.voiceEnabled !== undefined
      ? prefs.voiceEnabled
      : isDisabledVoiceAlias
        ? false
        : validVoiceId
          ? true
          : undefined;
  const cleanThemeId = prefs.themeId?.trim() || undefined;
  const cleanThemeMode =
    prefs.themeMode?.trim() === 'light'
      ? 'light'
      : prefs.themeMode?.trim() === 'dark'
        ? 'dark'
        : undefined;

  if (validVoiceId) {
    const check = await query<{ id: string }>(
      `SELECT id FROM uax.modelos_voz WHERE id = $1 AND activo = TRUE LIMIT 1`,
      [validVoiceId],
    );
    if (!check.rows[0]) {
      throw new Error(`Modelo de voz "${validVoiceId}" no existe o está inactivo.`);
    }
  }

  const { rows } = await query<UaxUserRow>(
    `UPDATE uax.users
     SET voice_model_id = COALESCE($2, voice_model_id),
         thinking_style = COALESCE($3, thinking_style),
         voice_enabled = COALESCE($4, voice_enabled),
         voice_notifications_enabled = COALESCE($5, voice_notifications_enabled),
         theme_id = COALESCE($6, theme_id),
         theme_mode = COALESCE($7, theme_mode),
         etapa_registro = CASE WHEN etapa_registro = 3 THEN 4 ELSE etapa_registro END,
         updated_at = NOW()
     WHERE id = $1
     RETURNING ${USER_SELECT}`,
    [
      idUser,
      validVoiceId ?? null,
      prefs.thinkingStyle ?? null,
      effectiveVoiceEnabled ?? null,
      prefs.voiceNotificationsEnabled ?? null,
      cleanThemeId ?? null,
      cleanThemeMode ?? null,
    ],
  );
  if (!rows[0]) throw new Error('Usuario no encontrado.');
  globalCache.invalidatePrefix(`user:voice:${idUser}`);
  invalidateUserSummaryCache(idUser, rows[0].codigo);
  return rows[0];
}

export async function getUserDecryptedPass(idOrCodigo: string): Promise<string | null> {
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    idOrCodigo,
  );
  const { rows } = await query<{ pass: string }>(
    isUuid
      ? `SELECT pass FROM uax.users WHERE id = $1 LIMIT 1`
      : `SELECT pass FROM uax.users WHERE codigo = $1 LIMIT 1`,
    [isUuid ? idOrCodigo : normalizeCodigo(idOrCodigo)],
  );
  if (!rows[0]?.pass) return null;
  return decryptText(rows[0].pass);
}

export async function upsertConnection(input: UpsertConnectionInput): Promise<void> {
  const encPlatformPass = input.platformPassPlain
    ? encryptText(input.platformPassPlain)
    : null;
  const encToken = encryptText(input.tokenPlain);
  const encConexion = encryptJson(input.conexionObj);

  await query(
    `INSERT INTO uax.plataforma_conexiones (
       id_user, plataforma, platform_user, platform_pass,
       nombre_plataforma, nombres_plataforma, apellidos_plataforma, nombre_key,
       coincide_identidad, coincidencia_tipo,
       token, conexion, metadata, estado, expires_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14, $15)
     ON CONFLICT (id_user, plataforma) DO UPDATE
       SET platform_user        = COALESCE(EXCLUDED.platform_user, uax.plataforma_conexiones.platform_user),
           platform_pass        = COALESCE(EXCLUDED.platform_pass, uax.plataforma_conexiones.platform_pass),
           nombre_plataforma    = COALESCE(EXCLUDED.nombre_plataforma, uax.plataforma_conexiones.nombre_plataforma),
           nombres_plataforma   = COALESCE(EXCLUDED.nombres_plataforma, uax.plataforma_conexiones.nombres_plataforma),
           apellidos_plataforma = COALESCE(EXCLUDED.apellidos_plataforma, uax.plataforma_conexiones.apellidos_plataforma),
           nombre_key           = COALESCE(EXCLUDED.nombre_key, uax.plataforma_conexiones.nombre_key),
           coincide_identidad   = EXCLUDED.coincide_identidad,
           coincidencia_tipo    = COALESCE(EXCLUDED.coincidencia_tipo, uax.plataforma_conexiones.coincidencia_tipo),
           token                = EXCLUDED.token,
           conexion             = EXCLUDED.conexion,
           metadata             = uax.plataforma_conexiones.metadata || EXCLUDED.metadata,
           estado               = EXCLUDED.estado,
           expires_at           = EXCLUDED.expires_at,
           updated_at           = NOW()`,
    [
      input.idUser,
      input.plataforma,
      emptyToNull(input.platformUser),
      encPlatformPass,
      emptyToNull(input.nombrePlataforma),
      emptyToNull(input.nombresPlataforma),
      emptyToNull(input.apellidosPlataforma),
      emptyToNull(input.nombreKey),
      Boolean(input.coincideIdentidad),
      emptyToNull(input.coincidenciaTipo),
      encToken,
      encConexion,
      JSON.stringify(input.metadata || {}),
      input.estado || 'activo',
      input.expiresAt || null,
    ],
  );
  globalCache.invalidatePrefix(`conn:${input.idUser}:${input.plataforma}`);
  globalCache.invalidatePrefix(`conn:${input.plataforma}:`);
  invalidateUserSummaryCache(input.idUser);
}

export async function updateConnectionPayload(params: {
  idUser: string;
  plataforma: Plataforma;
  tokenPlain?: string;
  conexionObj: Record<string, unknown>;
  metadataPatch?: Record<string, unknown>;
  estado?: 'activo' | 'expirado' | 'error';
}): Promise<void> {
  const encConexion = encryptJson(params.conexionObj);
  const encToken = params.tokenPlain !== undefined ? encryptText(params.tokenPlain) : null;
  await query(
    `UPDATE uax.plataforma_conexiones
     SET token = COALESCE($3, token),
         conexion = $4,
         metadata = metadata || $5::jsonb,
         estado = COALESCE($6, estado),
         updated_at = NOW()
     WHERE id_user = $1 AND plataforma = $2`,
    [
      params.idUser,
      params.plataforma,
      encToken,
      encConexion,
      JSON.stringify(params.metadataPatch || {}),
      params.estado ?? null,
    ],
  );
  globalCache.invalidatePrefix(`conn:${params.idUser}:${params.plataforma}`);
  globalCache.invalidatePrefix(`conn:${params.plataforma}:`);
  invalidateUserSummaryCache(params.idUser);
}

export async function upsertUserInfo(
  idUser: string,
  info: UpsertUserInfoInput,
): Promise<void> {
  const isErpOrManual = info.source === 'erp' || info.source === 'manual';

  await query(
    `INSERT INTO uax.user_info (
       id_user, moodle_user_id, nombres, apellidos, nombre_completo, nombre_key, identidad_custom_id,
       dni, edad, fecha_nacimiento, correo, telefono, direccion,
       imagen_url, imagen_path, sede, escuela, ciudad, pais,
       plan_estudio, condicion, ultimo_semestre, creditos, grupo_version,
       ciclo, modalidad, promedio_ppae, promedio_psa, semestre_seleccionado,
       datos_extra
     )
     VALUES (
       $1, $2, $3, $4, $5, $6, $7,
       $8, $9, $10, $11, $12, $13,
       $14, $15, $16, $17, $18, $19,
       $20, $21, $22, $23, $24,
       $25, $26, $27, $28, $29,
       $30::jsonb
     )
     ON CONFLICT (id_user) DO UPDATE SET
       moodle_user_id        = COALESCE(EXCLUDED.moodle_user_id, uax.user_info.moodle_user_id),
       nombres               = COALESCE(EXCLUDED.nombres, uax.user_info.nombres),
       apellidos             = COALESCE(EXCLUDED.apellidos, uax.user_info.apellidos),
       nombre_completo       = COALESCE(EXCLUDED.nombre_completo, uax.user_info.nombre_completo),
       nombre_key            = COALESCE(EXCLUDED.nombre_key, uax.user_info.nombre_key),
       identidad_custom_id   = COALESCE(EXCLUDED.identidad_custom_id, uax.user_info.identidad_custom_id),
       dni                   = COALESCE(EXCLUDED.dni, uax.user_info.dni),
       edad                  = COALESCE(EXCLUDED.edad, uax.user_info.edad),
       fecha_nacimiento      = COALESCE(EXCLUDED.fecha_nacimiento, uax.user_info.fecha_nacimiento),
       correo                = COALESCE(EXCLUDED.correo, uax.user_info.correo),
       telefono              = COALESCE(EXCLUDED.telefono, uax.user_info.telefono),
       direccion             = COALESCE(EXCLUDED.direccion, uax.user_info.direccion),
       imagen_url            = CASE
                                 WHEN $31::boolean THEN COALESCE(EXCLUDED.imagen_url, uax.user_info.imagen_url)
                                 ELSE COALESCE(uax.user_info.imagen_url, EXCLUDED.imagen_url)
                               END,
       imagen_path           = CASE
                                 WHEN $31::boolean THEN COALESCE(EXCLUDED.imagen_path, uax.user_info.imagen_path)
                                 ELSE COALESCE(uax.user_info.imagen_path, EXCLUDED.imagen_path)
                               END,
       sede                  = COALESCE(EXCLUDED.sede, uax.user_info.sede),
       escuela               = COALESCE(EXCLUDED.escuela, uax.user_info.escuela),
       ciudad                = COALESCE(EXCLUDED.ciudad, uax.user_info.ciudad),
       pais                  = COALESCE(EXCLUDED.pais, uax.user_info.pais),
       plan_estudio          = COALESCE(EXCLUDED.plan_estudio, uax.user_info.plan_estudio),
       condicion             = COALESCE(EXCLUDED.condicion, uax.user_info.condicion),
       ultimo_semestre       = COALESCE(EXCLUDED.ultimo_semestre, uax.user_info.ultimo_semestre),
       creditos              = COALESCE(EXCLUDED.creditos, uax.user_info.creditos),
       grupo_version         = COALESCE(EXCLUDED.grupo_version, uax.user_info.grupo_version),
       ciclo                 = COALESCE(EXCLUDED.ciclo, uax.user_info.ciclo),
       modalidad             = COALESCE(EXCLUDED.modalidad, uax.user_info.modalidad),
       promedio_ppae         = COALESCE(EXCLUDED.promedio_ppae, uax.user_info.promedio_ppae),
       promedio_psa          = COALESCE(EXCLUDED.promedio_psa, uax.user_info.promedio_psa),
       semestre_seleccionado = COALESCE(EXCLUDED.semestre_seleccionado, uax.user_info.semestre_seleccionado),
       datos_extra           = uax.user_info.datos_extra || EXCLUDED.datos_extra,
       updated_at            = NOW()`,
    [
      idUser,
      info.moodle_user_id ?? null,
      emptyToNull(info.nombres),
      emptyToNull(info.apellidos),
      emptyToNull(info.nombre_completo),
      emptyToNull(info.nombre_key),
      emptyToNull(info.identidad_custom_id),
      emptyToNull(info.dni),
      info.edad ?? null,
      emptyToNull(info.fecha_nacimiento),
      emptyToNull(info.correo),
      emptyToNull(info.telefono),
      emptyToNull(info.direccion),
      emptyToNull(info.imagen_url),
      emptyToNull(info.imagen_path),
      emptyToNull(info.sede),
      emptyToNull(info.escuela),
      emptyToNull(info.ciudad),
      emptyToNull(info.pais),
      emptyToNull(info.plan_estudio),
      emptyToNull(info.condicion),
      emptyToNull(info.ultimo_semestre),
      emptyToNull(info.creditos),
      emptyToNull(info.grupo_version),
      emptyToNull(info.ciclo),
      emptyToNull(info.modalidad),
      emptyToNull(info.promedio_ppae),
      emptyToNull(info.promedio_psa),
      emptyToNull(info.semestre_seleccionado),
      JSON.stringify(info.datos_extra || {}),
      isErpOrManual,
    ],
  );
}

export async function recomputeUserStageAndIdentity(idUser: string): Promise<{
  etapa_registro: 1 | 2 | 3 | 4;
  identidad_verificada: boolean;
  coincidencia_tipo: IdentityMatchTipo;
  identidad_custom_id: string | null;
}> {
  const { rows: userRows } = await query<{ codigo: string; etapa_registro: number }>(
    `SELECT codigo, etapa_registro FROM uax.users WHERE id = $1`,
    [idUser],
  );
  const codigo = userRows[0]?.codigo || '';
  const prevStage = Number(userRows[0]?.etapa_registro || 1);

  const { rows: connRows } = await query<{
    plataforma: Plataforma;
    estado: string;
    platform_user: string | null;
    nombre_key: string | null;
  }>(
    `SELECT plataforma, estado, platform_user, nombre_key
     FROM uax.plataforma_conexiones
     WHERE id_user = $1`,
    [idUser],
  );

  const erp = connRows.find((r) => r.plataforma === 'erp');
  const aula = connRows.find((r) => r.plataforma === 'aula');

  const activeCount = [erp, aula].filter((c) => c?.estado === 'activo').length;
  const etapa_registro: 1 | 2 | 3 | 4 =
    activeCount >= 2 ? (prevStage === 4 ? 4 : 3) : activeCount === 1 ? 2 : 1;

  const match = evaluateIdentityMatch({
    erpCodigo: erp?.platform_user,
    aulaCodigo: aula?.platform_user,
    erpNameKey: erp?.nombre_key,
    aulaNameKey: aula?.nombre_key,
  });

  await query(
    `UPDATE uax.users
     SET etapa_registro = $2,
         identidad_verificada = $3,
         updated_at = NOW()
     WHERE id = $1`,
    [idUser, etapa_registro, match.verified],
  );

  await query(
    `UPDATE uax.plataforma_conexiones
     SET coincide_identidad = $2,
         coincidencia_tipo = $3,
         updated_at = NOW()
     WHERE id_user = $1`,
    [idUser, match.verified, match.tipo],
  );

  const { rows: infoRows } = await query<{
    nombres: string | null;
    apellidos: string | null;
    nombre_completo: string | null;
    nombre_key: string | null;
    identidad_custom_id: string | null;
  }>(
    `SELECT nombres, apellidos, nombre_completo, nombre_key, identidad_custom_id
     FROM uax.user_info WHERE id_user = $1`,
    [idUser],
  );

  let customId: string | null = infoRows[0]?.identidad_custom_id || null;
  if (infoRows[0]) {
    const infoRow = infoRows[0];
    const computedKey =
      infoRow.nombre_key ||
      normalizeNameKey(
        `${infoRow.nombres || ''} ${infoRow.apellidos || ''}`.trim() || infoRow.nombre_completo,
      ) ||
      erp?.nombre_key ||
      aula?.nombre_key ||
      null;

    if (!customId && codigo) {
      customId = buildCustomIdentityId(codigo, infoRow.apellidos, infoRow.nombres);
    }

    await query(
      `UPDATE uax.user_info
       SET nombre_key = COALESCE(nombre_key, $2),
           identidad_custom_id = COALESCE(identidad_custom_id, $3),
           updated_at = NOW()
       WHERE id_user = $1`,
      [idUser, computedKey, customId],
    );
  }

  invalidateUserSummaryCache(idUser, codigo);

  return {
    etapa_registro,
    identidad_verificada: match.verified,
    coincidencia_tipo: match.tipo,
    identidad_custom_id: customId,
  };
}

export async function getUserWithConnections(
  codigoOrId: string,
): Promise<Record<string, unknown> | null> {
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    codigoOrId,
  );
  const norm = isUuid ? codigoOrId : normalizeCodigo(codigoOrId);
  const cacheKey = `user:summary:${norm}`;

  const { value } = await globalCache.getOrFetch(
    cacheKey,
    3 * 60 * 1000,
    async () => {
      const { rows } = await query<Record<string, unknown>>(
        `SELECT v.*, u.voice_enabled, u.voice_notifications_enabled, u.theme_id, u.theme_mode,
                ui.plan_estudio, ui.condicion, ui.ultimo_semestre, ui.creditos,
                ui.grupo_version, ui.modalidad, ui.semestre_seleccionado, ui.datos_extra
         FROM uax.v_usuarios_resumen v
         JOIN uax.users u ON u.id = v.id_user
         LEFT JOIN uax.user_info ui ON ui.id_user = v.id_user
         WHERE ${isUuid ? 'v.id_user = $1' : 'v.codigo = $1'}
         LIMIT 1`,
        [norm],
      );
      const row = rows[0] ?? null;
      if (row && typeof row.id_user === 'string' && typeof row.codigo === 'string') {
        userIdToCodigo.set(row.id_user, row.codigo);
      }
      return row;
    },
    { staleWhileRevalidateMs: 15 * 60 * 1000 },
  );

  return value;
}

export async function getDecryptedConnection<T = Record<string, unknown>>(
  idUserOrCodigo: string,
  plataforma: Plataforma,
): Promise<{
  idUser: string;
  codigo: string;
  estado: string;
  platformUser: string | null;
  platformPass: string | null;
  token: string;
  conexion: T;
  metadata: Record<string, unknown>;
} | null> {
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    idUserOrCodigo,
  );
  const norm = isUuid ? idUserOrCodigo : normalizeCodigo(idUserOrCodigo);
  const cacheKey = isUuid ? `conn:${norm}:${plataforma}` : `conn:${plataforma}:${norm}`;

  const { value } = await globalCache.getOrFetch(
    cacheKey,
    5 * 60 * 1000,
    async () => {
      const { rows } = await query<{
        id_user: string;
        codigo: string;
        estado: string;
        platform_user: string | null;
        platform_pass: string | null;
        token: string | null;
        conexion: string | null;
        metadata: Record<string, unknown>;
      }>(
        `SELECT pc.id_user, u.codigo, pc.estado, pc.platform_user, pc.platform_pass, pc.token, pc.conexion, pc.metadata
         FROM uax.plataforma_conexiones pc
         JOIN uax.users u ON u.id = pc.id_user
         WHERE ${isUuid ? 'u.id = $1' : 'u.codigo = $1'} AND pc.plataforma = $2
         LIMIT 1`,
        [norm, plataforma],
      );

      const row = rows[0];
      if (!row || !row.token || !row.conexion) return null;

      return {
        idUser: row.id_user,
        codigo: row.codigo,
        estado: row.estado,
        platformUser: row.platform_user,
        platformPass: row.platform_pass ? decryptText(row.platform_pass) : null,
        token: decryptText(row.token),
        conexion: decryptJson<T>(row.conexion),
        metadata: row.metadata || {},
      };
    },
  );
  return value;
}

export async function listUsersForKeepAlive(activeWindowMs: number): Promise<
  Array<{ idUser: string; codigo: string; ultimoAccesoAt: string }>
> {
  const cutoffIso = new Date(Date.now() - activeWindowMs).toISOString();
  const { rows } = await query<{
    id_user: string;
    codigo: string;
    ultimo_acceso_at: string;
  }>(
    `SELECT u.id AS id_user, u.codigo, u.ultimo_acceso_at::text AS ultimo_acceso_at
     FROM uax.users u
     WHERE u.activo = TRUE
       AND u.ultimo_acceso_at >= $1::timestamptz
       AND EXISTS (
         SELECT 1 FROM uax.plataforma_conexiones pc
         WHERE pc.id_user = u.id
           AND pc.estado = 'activo'
           AND pc.plataforma IN ('aula', 'erp')
       )
     ORDER BY u.ultimo_acceso_at DESC
     LIMIT 100`,
    [cutoffIso],
  );
  return rows.map((r) => ({
    idUser: r.id_user,
    codigo: r.codigo,
    ultimoAccesoAt: r.ultimo_acceso_at,
  }));
}

export async function listActiveErpUsersForKeepAlive(
  activeWindowMs = 24 * 60 * 60 * 1000,
): Promise<Array<{ idUser: string; codigo: string; ultimoAccesoAt: string }>> {
  const cutoffIso = new Date(Date.now() - activeWindowMs).toISOString();
  const { rows } = await query<{
    id_user: string;
    codigo: string;
    ultimo_acceso_at: string;
  }>(
    `SELECT u.id AS id_user, u.codigo, u.ultimo_acceso_at::text AS ultimo_acceso_at
     FROM uax.users u
     WHERE u.activo = TRUE
       AND u.ultimo_acceso_at >= $1::timestamptz
       AND EXISTS (
         SELECT 1 FROM uax.plataforma_conexiones pc
         WHERE pc.id_user = u.id
           AND pc.estado = 'activo'
           AND pc.plataforma = 'erp'
       )
     ORDER BY u.ultimo_acceso_at DESC
     LIMIT 150`,
    [cutoffIso],
  );
  return rows.map((r) => ({
    idUser: r.id_user,
    codigo: r.codigo,
    ultimoAccesoAt: r.ultimo_acceso_at,
  }));
}
