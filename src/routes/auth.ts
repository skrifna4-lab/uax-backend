import { Hono } from 'hono';
import { z } from 'zod';
import { type AuthEnv, requireUserAuth, signUserToken } from '../lib/auth-token.ts';
import { globalCache } from '../lib/cache.ts';
import {
  buildCustomIdentityId,
  extractCodigoFromUsername,
  normalizeNameKey,
} from '../lib/identity.ts';
import { optimizeAvatarImage } from '../lib/optimizer.ts';
import { DEFAULT_BUCKET, uploadFile } from '../lib/storage.ts';
import {
  extractAulaFromCookie,
  prewarmUserAula,
} from '../services/aula.service.ts';
import {
  connectErpWithCookie,
  fetchErpDatosGenerales,
  invalidateErpCache,
  loginErp,
  prewarmUserErp,
} from '../services/erp.service.ts';
import { registerSessionLease } from '../services/keepalive.service.ts';
import {
  findUserByCodigo,
  findUserById,
  getUserWithConnections,
  recomputeUserStageAndIdentity,
  updateUserPreferences,
  upsertConnection,
  upsertUser,
  upsertUserInfo,
  verifyUserPassword,
} from '../services/uax-db.service.ts';

const registerSchema = z.object({
  codigo: z.string().trim().min(3).max(40),
  pass: z.string().min(4).max(200),
  voice_model_id: z.string().trim().optional(),
  thinking_style: z.string().trim().max(40).optional(),
  voice_enabled: z.boolean().optional(),
  voice_notifications_enabled: z.boolean().optional(),
  theme_id: z.string().trim().max(64).optional(),
  theme_mode: z.enum(['light', 'dark']).optional(),
});

const loginSchema = z.object({
  codigo: z.string().trim().min(3).max(40),
  pass: z.string().min(1).max(200),
});

const preferenciasSchema = z.object({
  voice_model_id: z.string().trim().min(1).optional(),
  thinking_style: z.string().trim().min(1).max(40).optional(),
  voice_enabled: z.boolean().optional(),
  voice_notifications_enabled: z.boolean().optional(),
  theme_id: z.string().trim().min(1).max(64).optional(),
  theme_mode: z.enum(['light', 'dark']).optional(),
});

const connectErpSchema = z.object({
  cookie: z.string().trim().optional(),
  user: z.string().trim().optional(),
  pass: z.string().optional(),
});

const connectAulaSchema = z.object({
  cookie: z.string().trim().min(8),
  mode: z.enum(['unlimited', 'keep']).optional().default('unlimited'),
});

const onboardingSchema = z.object({
  erp_cookie: z.string().trim().optional(),
  erp_user: z.string().trim().optional(),
  erp_pass: z.string().optional(),
  aula_cookie: z.string().trim().optional(),
  aula_mode: z.enum(['unlimited', 'keep']).optional().default('unlimited'),
  voice_model_id: z.string().trim().optional(),
  thinking_style: z.string().trim().max(40).optional(),
  voice_enabled: z.boolean().optional(),
  voice_notifications_enabled: z.boolean().optional(),
  theme_id: z.string().trim().max(64).optional(),
  theme_mode: z.enum(['light', 'dark']).optional(),
});

async function linkErpForUser(
  idUser: string,
  codigoCuenta: string,
  input: { cookie?: string; user?: string; pass?: string },
) {
  let erpRes;
  let platformUser = codigoCuenta;
  let platformPassPlain: string | null = null;
  let authVia = 'cookie';

  if (input.cookie) {
    erpRes = await connectErpWithCookie(input.cookie);
    platformUser = input.user?.trim().toLowerCase() || codigoCuenta;
    platformPassPlain = input.pass || null;
  } else if (input.user && input.pass) {
    platformUser = input.user.trim().toLowerCase();
    platformPassPlain = input.pass;
    authVia = 'credentials';
    erpRes = await loginErp(platformUser, input.pass);
  } else {
    throw new Error('Debes enviar cookie ERP (PHPSESSID) o user + pass.');
  }

  const datosRes = await fetchErpDatosGenerales(platformUser, erpRes.cookies);
  const d = datosRes.datos;
  const erpCodigo = (d.codigo || platformUser).trim().toLowerCase();

  if (erpCodigo && erpCodigo !== codigoCuenta.toLowerCase()) {
    throw Object.assign(
      new Error(`Conflicto de identidad: la sesión ERP pertenece a ${erpCodigo}, no a ${codigoCuenta}.`),
      { status: 409 },
    );
  }

  let imagenUrl: string | null = null;
  let imagenPath: string | null = null;
  if (datosRes.fotoBuffer) {
    try {
      const opt = await optimizeAvatarImage(datosRes.fotoBuffer);
      const uploaded = await uploadFile({
        buffer: opt.buffer,
        storagePath: `avatars/${codigoCuenta.toLowerCase()}.webp`,
        contentType: 'image/webp',
        bucket: DEFAULT_BUCKET,
        upsert: true,
        cacheControl: '86400',
      });
      imagenUrl = uploaded.publicUrl;
      imagenPath = uploaded.path;
    } catch {
      // No bloquear vinculación por fallo de avatar
    }
  }

  const nombreKey = d.nombre_key || normalizeNameKey(`${d.nombres} ${d.apellidos}` || d.alumno);
  const customId = buildCustomIdentityId(codigoCuenta, d.apellidos, d.nombres);

  await upsertConnection({
    idUser,
    plataforma: 'erp',
    platformUser: erpCodigo || platformUser,
    platformPassPlain,
    nombrePlataforma: d.alumno || `${d.apellidos} ${d.nombres}`.trim(),
    nombresPlataforma: d.nombres,
    apellidosPlataforma: d.apellidos,
    nombreKey,
    coincideIdentidad: true,
    coincidenciaTipo: 'codigo',
    tokenPlain: erpRes.phpsessid,
    conexionObj: {
      cookies: erpRes.cookies,
      cookie_header: erpRes.cookieHeader,
    },
    metadata: {
      auth_via: authVia,
      needs_reauth: false,
      last_validated_at: new Date().toISOString(),
    },
    estado: 'activo',
  });
  invalidateErpCache(idUser);

  await upsertUserInfo(idUser, {
    source: 'erp',
    nombres: d.nombres,
    apellidos: d.apellidos,
    nombre_completo: d.alumno,
    nombre_key: nombreKey,
    identidad_custom_id: customId,
    dni: d.dni_foto,
    edad: d.edad,
    fecha_nacimiento: d.fecha_nacimiento,
    correo: d.correo,
    telefono: d.telefono,
    direccion: d.direccion,
    imagen_url: imagenUrl,
    imagen_path: imagenPath,
    sede: d.sede,
    escuela: d.escuela,
    plan_estudio: d.plan_estudio,
    condicion: d.condicion,
    ultimo_semestre: d.ultimo_semestre,
    creditos: d.creditos,
    grupo_version: d.grupo_version,
    ciclo: d.ciclo,
    modalidad: d.modalidad,
    promedio_ppae: d.promedio_ppae,
    promedio_psa: d.promedio_psa,
    semestre_seleccionado: d.semestre_seleccionado,
  });

  const stage = await recomputeUserStageAndIdentity(idUser);
  prewarmUserErp(idUser);
  return { erpCodigo, datos: d, imagenUrl, stage };
}

async function linkAulaForUser(
  idUser: string,
  codigoCuenta: string,
  input: { cookie: string; mode: 'unlimited' | 'keep' },
) {
  const extracted = await extractAulaFromCookie(input.cookie, input.mode);
  const p = extracted.profile;
  const aulaCodigo = extractCodigoFromUsername(p.username);

  if (aulaCodigo && aulaCodigo !== codigoCuenta.toLowerCase()) {
    throw Object.assign(
      new Error(
        `Conflicto de identidad: el Aula Virtual pertenece a ${aulaCodigo}, no a ${codigoCuenta}.`,
      ),
      { status: 409 },
    );
  }

  await upsertConnection({
    idUser,
    plataforma: 'aula',
    platformUser: p.username || aulaCodigo || codigoCuenta,
    nombrePlataforma: p.nombre_completo,
    nombresPlataforma: p.nombres,
    apellidosPlataforma: p.apellidos,
    nombreKey: p.nombre_key,
    coincideIdentidad: true,
    coincidenciaTipo: 'codigo',
    tokenPlain: extracted.wstoken,
    conexionObj: {
      wstoken: extracted.wstoken,
      privatetoken: extracted.privatetoken,
      moodle_userid: extracted.moodleUserId,
      web_session: extracted.webSession,
    },
    metadata: {
      token_name: extracted.tokenName,
      valid_until: extracted.validUntil,
      is_unlimited: extracted.isUnlimited,
      moodle_userid: extracted.moodleUserId,
      last_validated_at: new Date().toISOString(),
    },
    estado: 'activo',
  });

  const customId = buildCustomIdentityId(codigoCuenta, p.apellidos, p.nombres);
  await upsertUserInfo(idUser, {
    source: 'aula',
    moodle_user_id: extracted.moodleUserId,
    nombres: p.nombres,
    apellidos: p.apellidos,
    nombre_completo: p.nombre_completo,
    nombre_key: p.nombre_key,
    identidad_custom_id: customId,
    correo: p.correo,
    imagen_url: p.imagen_url,
    ciudad: p.ciudad,
    pais: p.pais,
    sede: p.sede,
    escuela: p.escuela,
    datos_extra: p.datos_extra,
  });

  const stage = await recomputeUserStageAndIdentity(idUser);
  prewarmUserAula(idUser);

  return {
    moodle_userid: extracted.moodleUserId,
    token_name: extracted.tokenName,
    valid_until: extracted.validUntil,
    is_unlimited: extracted.isUnlimited,
    profile: p,
    stage,
  };
}

export const authRoutes = new Hono<AuthEnv>();

authRoutes.post('/register', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = registerSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }

  const user = await upsertUser(parsed.data.codigo, parsed.data.pass, {
    voiceModelId: parsed.data.voice_model_id,
    thinkingStyle: parsed.data.thinking_style,
    voiceEnabled: parsed.data.voice_enabled,
    voiceNotificationsEnabled: parsed.data.voice_notifications_enabled,
    themeId: parsed.data.theme_id,
    themeMode: parsed.data.theme_mode,
  });

  const issued = signUserToken({ idUser: user.id, codigo: user.codigo });
  const summary = await getUserWithConnections(user.id);
  registerSessionLease(user.id);
  if (summary?.aula_estado === 'activo') {
    prewarmUserAula(user.id);
  }
  if (summary?.erp_estado === 'activo') {
    prewarmUserErp(user.id);
  }

  return c.json(
    {
      ok: true,
      token: issued.token,
      expiresAt: issued.expiresAt,
      user: summary ?? user,
    },
    201,
  );
});

authRoutes.post('/login', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }

  const user = await verifyUserPassword(parsed.data.codigo, parsed.data.pass);
  if (!user) {
    return c.json({ ok: false, error: 'Código o contraseña incorrectos.' }, 401);
  }

  const issued = signUserToken({ idUser: user.id, codigo: user.codigo });
  const summary = await getUserWithConnections(user.id);
  registerSessionLease(user.id);
  if (summary?.aula_estado === 'activo') {
    prewarmUserAula(user.id);
  }
  if (summary?.erp_estado === 'activo') {
    prewarmUserErp(user.id);
  }

  return c.json({
    ok: true,
    token: issued.token,
    expiresAt: issued.expiresAt,
    user: summary ?? user,
  });
});

authRoutes.get('/me', requireUserAuth, async (c) => {
  const { idUser } = c.get('authUser');
  const summary = await getUserWithConnections(idUser);
  if (!summary) {
    return c.json({ ok: false, error: 'Usuario no encontrado.' }, 404);
  }
  if (summary.aula_estado === 'activo') prewarmUserAula(idUser);
  if (summary.erp_estado === 'activo') prewarmUserErp(idUser);
  return c.json({
    ok: true,
    user: summary,
    cache: globalCache.stats(),
  });
});

authRoutes.patch('/preferencias', requireUserAuth, async (c) => {
  const { idUser } = c.get('authUser');
  const body = await c.req.json().catch(() => null);
  const parsed = preferenciasSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }

  const updated = await updateUserPreferences(idUser, {
    voiceModelId: parsed.data.voice_model_id,
    thinkingStyle: parsed.data.thinking_style,
    voiceEnabled: parsed.data.voice_enabled,
    voiceNotificationsEnabled: parsed.data.voice_notifications_enabled,
    themeId: parsed.data.theme_id,
    themeMode: parsed.data.theme_mode,
  });
  return c.json({ ok: true, user: updated });
});

authRoutes.post('/connect/erp', requireUserAuth, async (c) => {
  const { idUser, codigo } = c.get('authUser');
  const body = await c.req.json().catch(() => null);
  const parsed = connectErpSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }

  try {
    const res = await linkErpForUser(idUser, codigo, parsed.data);
    registerSessionLease(idUser);
    const summary = await getUserWithConnections(idUser);
    return c.json({ ok: true, ...res, user: summary });
  } catch (err: any) {
    const status = Number(err?.status) || 400;
    return c.json({ ok: false, error: err?.message || 'Error conectando ERP.' }, status as 400);
  }
});

authRoutes.post('/connect/aula', requireUserAuth, async (c) => {
  const { idUser, codigo } = c.get('authUser');
  const body = await c.req.json().catch(() => null);
  const parsed = connectAulaSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }

  try {
    const res = await linkAulaForUser(idUser, codigo, parsed.data);
    registerSessionLease(idUser);
    const summary = await getUserWithConnections(idUser);
    return c.json({ ok: true, ...res, user: summary });
  } catch (err: any) {
    const status = Number(err?.status) || 400;
    return c.json(
      { ok: false, error: err?.message || 'Error conectando Aula Virtual.' },
      status as 400,
    );
  }
});

authRoutes.post('/onboarding', requireUserAuth, async (c) => {
  const { idUser, codigo } = c.get('authUser');
  const existing = await findUserById(idUser);
  if (!existing) {
    return c.json({ ok: false, error: 'Usuario no encontrado.' }, 404);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = onboardingSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;
  const results: Record<string, unknown> = {};

  if (d.erp_cookie || (d.erp_user && d.erp_pass)) {
    results.erp = await linkErpForUser(idUser, codigo, {
      cookie: d.erp_cookie,
      user: d.erp_user,
      pass: d.erp_pass,
    });
  }

  if (d.aula_cookie) {
    results.aula = await linkAulaForUser(idUser, codigo, {
      cookie: d.aula_cookie,
      mode: d.aula_mode,
    });
  }

  if (
    d.voice_model_id !== undefined ||
    d.thinking_style !== undefined ||
    d.voice_enabled !== undefined ||
    d.voice_notifications_enabled !== undefined ||
    d.theme_id !== undefined ||
    d.theme_mode !== undefined
  ) {
    results.preferencias = await updateUserPreferences(idUser, {
      voiceModelId: d.voice_model_id,
      thinkingStyle: d.thinking_style,
      voiceEnabled: d.voice_enabled,
      voiceNotificationsEnabled: d.voice_notifications_enabled,
      themeId: d.theme_id,
      themeMode: d.theme_mode,
    });
  }

  registerSessionLease(idUser);
  const summary = await getUserWithConnections(idUser);
  const userRow = await findUserByCodigo(codigo);
  return c.json({ ok: true, results, user: summary ?? userRow });
});
