import { env } from '../config/env.ts';
import { mapConcurrent } from '../lib/http-pool.ts';
import { sanitizeZipEntryPath } from '../lib/zip.ts';
import {
  AulaError,
  cancelWatch,
  findWatchForActivity,
  getActivityPreview,
  getAulaCourses,
  getCourseGrades,
  getCourseParticipants,
  getCourseStructure,
  listWatches,
  openAulaFileStream,
  prepareAssignment,
  prepareRemoveAssignment,
  removeAssignment,
  scanAulaRadar,
  stageWatch,
  submitAssignment,
} from '../services/aula.service.ts';
import { fetchErpReport, getErpProfilePublic } from '../services/erp.service.ts';
import { getUserWithConnections } from '../services/uax-db.service.ts';
import type { VerifiedMcpContext } from './mcp-auth.service.ts';
import {
  buildSignedFileLinks,
  canonicalizeMoodleFilePath,
  encodeFilenameForUrl,
  extractFileTokenFromInput,
  MAX_ZIP_FILES,
  signZipBundleToken,
} from './mcp-file-proxy.service.ts';

export interface McpToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
  annotations?: McpToolAnnotations;
}

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'get_student_profile',
    description:
      'Obtiene los datos personales y académicos completos del estudiante (nombre completo, código, DNI, escuela profesional, sede, ciclo, plan de estudio, correo, promedio) para rellenar carátulas, informes y trabajos.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    annotations: {
      title: 'Obtener perfil del estudiante UAX',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'get_pending_tasks',
    description:
      'Consulta EN VIVO las tareas recientes y pendientes por entregar (incluyendo borradores, las que vencen hoy y próximas fechas límite) junto al curso, docente, estado y urgencia.',
    inputSchema: {
      type: 'object',
      properties: {
        course_id: {
          type: 'number',
          description: 'Opcional: ID numérico de un curso Moodle para filtrar solo sus tareas.',
        },
        include_overdue_days: {
          type: 'number',
          description:
            'Opcional: incluir tareas vencidas recientemente dentro de N días (por defecto 0, solo abiertas/borrador).',
        },
        include_submitted_recent: {
          type: 'boolean',
          description: 'Opcional: incluir también entregas recientes ya enviadas.',
        },
      },
    },
    annotations: {
      title: 'Listar tareas recientes y pendientes',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'get_courses',
    description:
      'Lista todos los cursos matriculados del estudiante con ID de curso, nombre limpio, código, sección, docente, email del docente, cantidad de participantes y progreso.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    annotations: {
      title: 'Listar cursos matriculados',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'get_course_details',
    description:
      'Devuelve la información completa de un curso: datos del curso, nombre del docente, unidades/secciones con actividades EN VIVO, lista de compañeros (para armar grupos con nombres completos) y opcionalmente calificaciones.',
    inputSchema: {
      type: 'object',
      properties: {
        course_id: {
          type: 'number',
          description: 'ID numérico del curso en Moodle (obtenido de get_courses o get_pending_tasks).',
        },
        include_participants: {
          type: 'boolean',
          description: 'Incluir docente(s) y lista de estudiantes del curso (por defecto true).',
        },
        include_grades: {
          type: 'boolean',
          description: 'Incluir libreta de calificaciones del curso (por defecto false).',
        },
      },
      required: ['course_id'],
    },
    annotations: {
      title: 'Detalle completo del curso',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'get_course_classmates',
    description:
      'Obtiene los nombres completos oficiales, correos y grupos del docente y compañeros inscritos en un curso. Útil para buscar integrantes de grupo y rellenar portadas con nombres exactos.',
    inputSchema: {
      type: 'object',
      properties: {
        course_id: {
          type: 'number',
          description: 'ID numérico del curso en Moodle.',
        },
        search: {
          type: 'string',
          description: 'Opcional: filtro por nombre, apellido, correo o grupo (insensible a tildes).',
        },
      },
      required: ['course_id'],
    },
    annotations: {
      title: 'Listar docente y compañeros del curso',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'get_task_details',
    description:
      'Obtiene el detalle EN VIVO de una tarea específica: instrucciones completas del docente, fechas de apertura/cierre, archivos guía adjuntos, archivos ya enviados por el alumno, límites (maxfiles, filetypes) y acciones permitidas.',
    inputSchema: {
      type: 'object',
      properties: {
        course_id: {
          type: 'number',
          description: 'ID numérico del curso en Moodle.',
        },
        activity_id: {
          type: 'number',
          description: 'ID de actividad / CMID de la tarea en Moodle.',
        },
      },
      required: ['course_id', 'activity_id'],
    },
    annotations: {
      title: 'Detalle en vivo de una tarea',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'get_schedule',
    description:
      'Obtiene el horario académico semanal del estudiante en formato 12 horas con cursos, docentes, pabellón y salón.',
    inputSchema: {
      type: 'object',
      properties: {
        day: {
          type: 'string',
          description: 'Opcional: filtrar por día (ej. "Lunes", "Martes", "Miércoles").',
        },
      },
    },
    annotations: {
      title: 'Consultar horario semanal',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'submit_or_update_task',
    description:
      'Sube archivos nuevos a una tarea en Moodle o actualiza una entrega existente (conservando archivos previos salvo los listados en remove_files o cuando replace_all=true). Si la tarea ya está vencida/cerrada en Moodle, activa automáticamente el modo de vigilancia Reopen Watcher por 12 horas para enviarlo apenas el docente la reabra, devolviendo mode="reopen_watcher" y un aviso obligatorio para informar al estudiante que podrá ver y descargar el archivo desde la app UAX. Acepta base64 o text_content UTF-8.',
    inputSchema: {
      type: 'object',
      properties: {
        course_id: {
          type: 'number',
          description: 'ID numérico del curso en Moodle.',
        },
        activity_id: {
          type: 'number',
          description: 'ID de actividad / CMID de la tarea en Moodle.',
        },
        files: {
          type: 'array',
          description: 'Archivos nuevos a subir o agregar a la entrega.',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Nombre del archivo con extensión (ej. informe.pdf, codigo.py).' },
              base64: { type: 'string', description: 'Contenido del archivo codificado en base64.' },
              text_content: { type: 'string', description: 'Alternativa a base64 para archivos de texto/código UTF-8.' },
              mime: { type: 'string', description: 'Opcional: MIME type del archivo.' },
            },
            required: ['name'],
          },
        },
        remove_files: {
          type: 'array',
          description: 'Opcional: nombres exactos de archivos existentes que se desean quitar al editar.',
          items: { type: 'string' },
        },
        replace_all: {
          type: 'boolean',
          description: 'Si es true, reemplaza todos los archivos ya subidos anteriormente con los nuevos en files[].',
        },
      },
      required: ['course_id', 'activity_id'],
    },
    annotations: {
      title: 'Subir o actualizar entrega en Moodle',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: 'delete_task_submission',
    description:
      'Borra completamente la entrega actual de una tarea en Moodle para dejarla en blanco y permitir subir desde cero. Requiere confirm=true explícito.',
    inputSchema: {
      type: 'object',
      properties: {
        course_id: {
          type: 'number',
          description: 'ID numérico del curso en Moodle.',
        },
        activity_id: {
          type: 'number',
          description: 'ID de actividad / CMID de la tarea en Moodle.',
        },
        confirm: {
          type: 'boolean',
          description: 'Debe ser true para confirmar el borrado total de la entrega en Moodle.',
        },
      },
      required: ['course_id', 'activity_id', 'confirm'],
    },
    annotations: {
      title: 'Borrar entrega completa en Moodle',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: 'get_course_files',
    description:
      'Lista TODOS los archivos descargables de un curso (PDFs, sílabos, diapositivas, guías, DOCX, etc.) devolviendo enlaces directos firmados por proxy inverso (download_url y preview_url que NO requieren login en Moodle) y un enlace zip_download_url para descargar todos los archivos encontrados en un solo .zip.',
    inputSchema: {
      type: 'object',
      properties: {
        course_id: {
          type: 'number',
          description: 'ID numérico del curso en Moodle.',
        },
        query: {
          type: 'string',
          description: 'Opcional: palabra clave para filtrar (ej. "silabo", "practica", "unidad 3", "examen").',
        },
        extension: {
          type: 'string',
          description: 'Opcional: filtrar por extensión (ej. "pdf", "docx", "pptx", "xlsx").',
        },
        section: {
          type: 'string',
          description: 'Opcional: filtrar por nombre de unidad/sección.',
        },
        include_zip: {
          type: 'boolean',
          description: 'Generar también enlace zip_download_url con todos los resultados (por defecto true).',
        },
      },
      required: ['course_id'],
    },
    annotations: {
      title: 'Listar archivos y ZIP de un curso',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'find_files_across_courses',
    description:
      'Busca archivos en TODOS los cursos matriculados al mismo tiempo en paralelo (por ejemplo todos los SÍLABOS, guías, prácticas o PDFs de un tema). Devuelve cada archivo con enlace directo firmado (download_url y preview_url, SIN necesidad de iniciar sesión en Moodle) y genera automáticamente un zip_download_url para descargar todos los archivos juntos en un solo archivo .zip.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Opcional: texto a buscar en el nombre del archivo o actividad (ej. "silabo", "laboratorio", "rubrica").',
        },
        category: {
          type: 'string',
          enum: ['all', 'silabo', 'guia', 'practica', 'diapositiva', 'evaluacion'],
          description: 'Opcional: categoría rápida (usa "silabo" para obtener automáticamente los sílabos de todos los cursos).',
        },
        extension: {
          type: 'string',
          description: 'Opcional: filtrar por extensión (ej. "pdf", "pptx", "docx").',
        },
        max_files: {
          type: 'number',
          description: 'Opcional: máximo de archivos a empaquetar en el ZIP (por defecto 25, máximo 25).',
        },
        zip_name: {
          type: 'string',
          description: 'Opcional: nombre personalizado del .zip (ej. "silabos_uac_2026.zip").',
        },
      },
    },
    annotations: {
      title: 'Buscar archivos/sílabos en todos los cursos + ZIP',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'create_files_zip',
    description:
      'Empaqueta una lista personalizada de archivos de Moodle (usando su file_token, download_url o url original) en un único enlace directo zip_download_url que se genera en streaming al descargarlo (sin consumir memoria ni requerir login en Moodle). Máximo 25 archivos por ZIP.',
    inputSchema: {
      type: 'object',
      properties: {
        zip_name: {
          type: 'string',
          description: 'Nombre del archivo ZIP final (ej. "material_examen.zip").',
        },
        files: {
          type: 'array',
          description: 'Lista de archivos a incluir en el ZIP.',
          items: {
            type: 'object',
            properties: {
              file_token: { type: 'string', description: 'Token uaxf1... devuelto por otra herramienta MCP.' },
              download_url: { type: 'string', description: 'Enlace /dl/f/... devuelto por otra herramienta MCP.' },
              url: { type: 'string', description: 'URL de pluginfile.php de Moodle (si no hay file_token).' },
              name: { type: 'string', description: 'Opcional: nombre del archivo dentro del ZIP.' },
              folder: { type: 'string', description: 'Opcional: subcarpeta dentro del ZIP (ej. nombre del curso).' },
            },
          },
        },
      },
      required: ['files'],
    },
    annotations: {
      title: 'Crear enlace ZIP directo de archivos',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'read_file_content',
    description:
      'Lee el contenido de un archivo del campus virtual directamente a través de MCP (UTF-8 para texto/código/CSV/JSON/HTML hasta 100 KB, o base64 opcional para binarios pequeños hasta 1.5 MB). Para PDFs o archivos grandes devuelve los metadatos y su download_url directo firmado sin login.',
    inputSchema: {
      type: 'object',
      properties: {
        file_token: { type: 'string', description: 'Token uaxf1... devuelto por MCP.' },
        download_url: { type: 'string', description: 'Enlace /dl/f/... devuelto por MCP.' },
        url: { type: 'string', description: 'URL de pluginfile.php de Moodle.' },
        as_base64: { type: 'boolean', description: 'Si es true, devuelve base64 (solo archivos <= 1.5 MB).' },
      },
    },
    annotations: {
      title: 'Leer contenido de un archivo Moodle',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'get_grades_erp',
    description:
      'Consulta EN VIVO las notas oficiales del ERP UAC (Aporte 1, Aporte 2, Aporte 3, fórmula, promedio final y Meta AP3) de todos los cursos del semestre.',
    inputSchema: {
      type: 'object',
      properties: {
        semester: {
          type: 'string',
          description: 'Opcional: semestre específico (ej. "2026-2").',
        },
      },
    },
    annotations: {
      title: 'Consultar notas oficiales ERP UAC',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'get_attendance_erp',
    description:
      'Consulta EN VIVO el reporte oficial de asistencia del ERP UAC (porcentaje asistido, faltas, justificadas, tardanzas y nivel de riesgo por curso).',
    inputSchema: {
      type: 'object',
      properties: {
        semester: {
          type: 'string',
          description: 'Opcional: semestre específico (ej. "2026-2").',
        },
      },
    },
    annotations: {
      title: 'Consultar asistencia oficial ERP UAC',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
];

function normalizeText(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function toLimaDateStr(unixSec: number): string {
  return new Date(unixSec * 1000 - 5 * 3600 * 1000).toISOString().slice(0, 10);
}

function asPositiveInt(val: unknown, label: string): number {
  const n = Number(val);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`Parámetro "${label}" debe ser un entero positivo.`);
  }
  return n;
}

function resolveProxyBaseUrl(explicitBaseUrl?: string): string {
  const configured = env.MCP_PUBLIC_URL?.trim() || env.RELEASES_PUBLIC_URL?.trim() || '';
  return (configured || explicitBaseUrl || 'https://uax.skrifna.uk').replace(/\/+$/, '');
}

function buildFileEntry(
  ctx: VerifiedMcpContext,
  baseUrl: string,
  file: { name?: string; url?: string; mimetype?: string; filesize?: number; kind?: string },
) {
  const rawUrl = String(file.url || '');
  const rawName = String(file.name || '').trim() || 'archivo';
  const links = buildSignedFileLinks({
    baseUrl,
    idUser: ctx.idUser,
    moodleUrl: rawUrl,
    filename: rawName,
    mcpVersionTag: ctx.mcpVersionTag,
  });
  return {
    name: links?.name || rawName,
    ...(file.mimetype ? { mimetype: file.mimetype } : {}),
    ...(typeof file.filesize === 'number' && file.filesize > 0 ? { filesize: file.filesize } : {}),
    ...(file.kind ? { kind: file.kind } : {}),
    ...(links
      ? {
          download_url: links.download_url,
          preview_url: links.preview_url,
          file_token: links.file_token,
          expires_at: links.expires_at,
          requires_moodle_login: false,
        }
      : { url: rawUrl, requires_moodle_login: true }),
  };
}

function buildZipUrl(
  ctx: VerifiedMcpContext,
  baseUrl: string,
  zipName: string,
  files: Array<{ moodleUrl: string; entryName: string }>,
) {
  const signed = signZipBundleToken({
    idUser: ctx.idUser,
    zipName,
    files,
    mcpVersionTag: ctx.mcpVersionTag,
  });
  if (!signed) return null;
  const cleanBase = baseUrl.replace(/\/+$/, '');
  return {
    zip_download_url: `${cleanBase}/dl/zip/${signed.token}/${encodeFilenameForUrl(signed.zipFilename)}`,
    zip_filename: signed.zipFilename,
    zip_files_count: signed.includedCount,
    zip_truncated: signed.truncated,
    zip_expires_at: signed.expiresAt,
  };
}

const CATEGORY_REGEX: Record<string, RegExp> = {
  silabo: /silab|syllab|s\.i\.l\.a\.b/i,
  guia: /\bguia\b|\bmanual\b|\binstructivo\b|\brubrica\b/i,
  practica: /practica|\blab\b|laboratorio|\btaller\b|ejercicio/i,
  diapositiva: /diapositiva|slide|\bppt\b|\bsesion\b|\bsemana\b|\btema\b/i,
  evaluacion: /examen|parcial|evaluacion|prueba|aporte|rubrica/i,
};

function matchesFileFilter(
  haystack: string,
  filename: string,
  opts: { query?: string; category?: string; extension?: string },
): boolean {
  const normHay = normalizeText(haystack);
  const normFile = normalizeText(filename);
  if (opts.extension) {
    const ext = opts.extension.trim().toLowerCase().replace(/^\./, '');
    if (ext && !normFile.endsWith(`.${ext}`)) return false;
  }
  if (opts.category && opts.category !== 'all') {
    const rx = CATEGORY_REGEX[opts.category];
    if (rx && !rx.test(normHay)) return false;
  }
  if (opts.query) {
    const q = normalizeText(opts.query);
    if (q) {
      const tokens = q.split(/\s+/).filter(Boolean);
      for (const tok of tokens) {
        if (tok === 'silabo' || tok === 'silaba' || tok === 'silabos' || tok === 'silabas') {
          if (!CATEGORY_REGEX.silabo!.test(normHay)) return false;
        } else if (!normHay.includes(tok)) {
          return false;
        }
      }
    }
  }
  return true;
}

function resolveFileRef(input: { file_token?: unknown; download_url?: unknown; url?: unknown }, ctx: VerifiedMcpContext): {
  moodlePath: string;
  defaultName: string;
} {
  const fromToken = extractFileTokenFromInput(String(input.file_token || input.download_url || ''));
  if (fromToken) {
    if (fromToken.u !== ctx.idUser) {
      throw new Error('Ese enlace o token de archivo no pertenece a tu cuenta.');
    }
    return { moodlePath: fromToken.p, defaultName: fromToken.n };
  }
  const rawUrl = String(input.url || '').trim();
  const path = canonicalizeMoodleFilePath(rawUrl);
  if (!path) {
    throw new Error('Debes indicar un file_token, download_url (/dl/f/...) o url válida de pluginfile.php.');
  }
  const fallback = decodeURIComponent(path.split('?')[0]?.split('/').pop() || 'archivo');
  return { moodlePath: path, defaultName: fallback };
}

export async function executeMcpTool(
  ctx: VerifiedMcpContext,
  toolName: string,
  args: Record<string, unknown>,
  options?: { baseUrl?: string },
): Promise<unknown> {
  const baseUrl = resolveProxyBaseUrl(options?.baseUrl);
  switch (toolName) {
    case 'get_student_profile': {
      const summary = (await getUserWithConnections(ctx.idUser)) || {};
      let erpExtra: Record<string, string> = {};
      if ((!summary.escuela || !summary.dni) && summary.erp_estado === 'activo') {
        const erpProf = await getErpProfilePublic(ctx.idUser, false).catch(() => null);
        if (erpProf?.data) erpExtra = erpProf.data;
      }
      return {
        codigo: summary.codigo || ctx.codigo,
        nombre_completo: summary.nombre_completo || null,
        nombres: summary.nombres || null,
        apellidos: summary.apellidos || null,
        dni: summary.dni || erpExtra.dni || null,
        correo: summary.correo || erpExtra.correo || null,
        telefono: summary.telefono || erpExtra.telefono || null,
        sede: summary.sede || erpExtra.sede || null,
        escuela: summary.escuela || erpExtra.escuela || null,
        plan_estudio: summary.plan_estudio || erpExtra.plan_estudio || null,
        ciclo: summary.ciclo || erpExtra.ciclo || null,
        modalidad: summary.modalidad || erpExtra.modalidad || null,
        condicion: summary.condicion || erpExtra.condicion || null,
        ultimo_semestre: summary.ultimo_semestre || erpExtra.ultimo_semestre || null,
        creditos: summary.creditos || erpExtra.creditos || null,
        promedio_ppae: summary.promedio_ppae || erpExtra.promedio_ppae || null,
        promedio_psa: summary.promedio_psa || erpExtra.promedio_psa || null,
        aula_estado: summary.aula_estado || 'pendiente',
        erp_estado: summary.erp_estado || 'pendiente',
      };
    }

    case 'get_pending_tasks': {
      const courseId =
        args.course_id !== undefined && args.course_id !== null
          ? asPositiveInt(args.course_id, 'course_id')
          : undefined;
      const includeOverdueDays = Math.max(0, Number(args.include_overdue_days || 0) || 0);
      const includeSubmittedRecent = args.include_submitted_recent === true;

      const radar = await scanAulaRadar(ctx.idUser, {
        forceRefresh: true,
        ...(courseId ? { courseId } : {}),
      });

      const nowSec = Math.floor(Date.now() / 1000);
      const limaToday = toLimaDateStr(nowSec);
      const overdueCutoffSec = nowSec - includeOverdueDays * 86400;
      const recentSubmittedCutoffSec = nowSec - 14 * 86400;

      const filtered = (radar.items || []).filter((item: any) => {
        if (item.state === 'ready' || item.state === 'draft') return true;
        if (
          includeOverdueDays > 0 &&
          item.state === 'closed_overdue' &&
          (!item.due_timestamp || item.due_timestamp >= overdueCutoffSec)
        ) {
          return true;
        }
        if (
          includeSubmittedRecent &&
          item.state === 'submitted' &&
          (!item.due_timestamp || item.due_timestamp >= recentSubmittedCutoffSec)
        ) {
          return true;
        }
        return false;
      });

      const tasks = filtered.map((item: any) => {
        const dueTs = Number(item.due_timestamp || 0);
        const dueToday = dueTs > 0 && toLimaDateStr(dueTs) === limaToday;
        return {
          course_id: item.course_id,
          course: item.course,
          course_code: item.course_code,
          teacher: item.teacher,
          activity_id: item.activity_id,
          title: item.title,
          intro: item.intro,
          state: item.state,
          delivery_label: item.delivery_label,
          urgency: dueToday && item.state !== 'submitted' ? 'vence_hoy' : item.urgency,
          due_today: dueToday,
          due_12h: item.due_12h || item.due,
          remaining_seconds: item.remaining_seconds,
          can_submit: item.can_submit,
          can_edit_submission: item.can_edit_submission,
          files_submitted: item.files_submitted || [],
          url: item.url,
        };
      });

      return {
        checked_at: radar.checked_at,
        today_lima: limaToday,
        total_pending_and_selected: tasks.length,
        counts: radar.counts,
        tasks,
        active_watches: listWatches(ctx.idUser).watches.filter(
          (w) => w.state === 'watching' || w.state === 'submitting',
        ),
      };
    }

    case 'get_courses': {
      const res = await getAulaCourses(ctx.idUser);
      return {
        source: res.source,
        count: res.courses.length,
        courses: res.courses.map((c) => ({
          course_id: c.id,
          name: c.name,
          course_code: c.course_code || c.shortname,
          section: c.section || '',
          teacher: c.teacher || '',
          teacher_email: c.teacher_email || '',
          participants_count: c.participants_count ?? null,
          progress: c.progress ?? 0,
          classification: c.classification,
        })),
      };
    }

    case 'get_course_details': {
      const courseId = asPositiveInt(args.course_id, 'course_id');
      const includeParticipants = args.include_participants !== false;
      const includeGrades = args.include_grades === true;

      const [coursesRes, structRes, partRes, gradesRes] = await Promise.all([
        getAulaCourses(ctx.idUser).catch(() => null),
        getCourseStructure(ctx.idUser, courseId, true),
        includeParticipants
          ? getCourseParticipants(ctx.idUser, courseId, 0).catch(() => null)
          : Promise.resolve(null),
        includeGrades ? getCourseGrades(ctx.idUser, courseId, true).catch(() => null) : Promise.resolve(null),
      ]);

      const meta = coursesRes?.courses?.find((c) => c.id === courseId);
      const teachers =
        partRes?.teachers?.map((t) => ({
          id: t.id,
          name: t.name,
          email: t.email,
          roles: t.roles,
        })) || [];
      const students =
        partRes?.students?.map((s) => ({
          id: s.id,
          name: s.name,
          email: s.email,
          groups: s.groups,
        })) || [];

      return {
        course: {
          course_id: courseId,
          name: meta?.name || structRes.name || `Curso ${courseId}`,
          course_code: meta?.course_code || meta?.shortname || '',
          section: meta?.section || '',
          teacher: meta?.teacher || structRes.teacher || teachers[0]?.name || '',
          teacher_email: meta?.teacher_email || teachers[0]?.email || '',
          progress: meta?.progress ?? null,
        },
        sections_count: structRes.sections.length,
        sections: structRes.sections.map((s) => ({
          id: s.id,
          name: s.name,
          activities: s.activities.map((a) => ({
            activity_id: a.id,
            type: a.type,
            name: a.name,
            due: a.due,
            subsection: a.subsection,
            url: a.url,
            ...(Array.isArray(a.files) && a.files.length > 0
              ? {
                  files: a.files.map((f: any) =>
                    buildFileEntry(ctx, baseUrl, {
                      name: f.name,
                      url: f.url,
                      mimetype: f.mimetype,
                      filesize: f.filesize,
                    }),
                  ),
                }
              : {}),
          })),
        })),
        ...(includeParticipants
          ? {
              teachers,
              students_count: students.length,
              students,
            }
          : {}),
        ...(includeGrades ? { grades: gradesRes?.items || [] } : {}),
      };
    }

    case 'get_course_classmates': {
      const courseId = asPositiveInt(args.course_id, 'course_id');
      const searchNorm = normalizeText(String(args.search || ''));
      const part = await getCourseParticipants(ctx.idUser, courseId, 0);

      const matchesSearch = (p: { name: string; email: string; groups: string[] }) => {
        if (!searchNorm) return true;
        const hay = normalizeText(`${p.name} ${p.email} ${(p.groups || []).join(' ')}`);
        return hay.includes(searchNorm);
      };

      const teachers = (part.teachers || []).filter(matchesSearch).map((t) => ({
        id: t.id,
        name: t.name,
        email: t.email,
        roles: t.roles,
        groups: t.groups,
      }));
      const students = (part.students || []).filter(matchesSearch).map((s) => ({
        id: s.id,
        name: s.name,
        email: s.email,
        groups: s.groups,
      }));

      return {
        course_id: courseId,
        total_in_course: part.total,
        teachers,
        students_count: students.length,
        students,
      };
    }

    case 'get_task_details': {
      const courseId = asPositiveInt(args.course_id, 'course_id');
      const activityId = asPositiveInt(args.activity_id, 'activity_id');
      const detail = await getActivityPreview(ctx.idUser, courseId, activityId, true);
      const files = Array.isArray(detail.files) ? detail.files : [];
      const assign = (detail as any).assignment || null;

      const mapTaskFile = (f: any) => buildFileEntry(ctx, baseUrl, f);
      return {
        course_id: courseId,
        activity_id: activityId,
        title: detail.title,
        type: detail.type,
        instructions: assign?.instructions || detail.text || '',
        dates: assign?.dates || [],
        submission: assign?.submission || [],
        feedback: assign?.feedback || [],
        rubric: assign?.rubric || [],
        guide_files: files.filter((f: any) => !f.kind || f.kind === 'instruction').map(mapTaskFile),
        submitted_files: files.filter((f: any) => f.kind === 'submission').map(mapTaskFile),
        feedback_files: files.filter((f: any) => f.kind === 'feedback').map(mapTaskFile),
        maxfiles: assign?.maxfiles ?? null,
        maxbytes: assign?.maxbytes ?? null,
        filetypes: assign?.filetypes ?? null,
        can_edit: Boolean(assign?.can_edit),
        can_remove: Boolean(assign?.can_remove),
        moodle_actions: assign?.moodle_actions || [],
        active_watch: findWatchForActivity(ctx.idUser, courseId, activityId),
        original: detail.original,
      };
    }

    case 'get_schedule': {
      const dayFilter = normalizeText(String(args.day || ''));
      const sched = (await fetchErpReport(ctx.idUser, 'schedule')) as {
        semester?: string;
        classes?: Array<Record<string, any>>;
      };
      const classes = Array.isArray(sched.classes) ? sched.classes : [];
      const filtered = dayFilter
        ? classes.filter((c: any) => normalizeText(c.day || '').includes(dayFilter))
        : classes;
      return {
        semester: sched.semester ?? null,
        count: filtered.length,
        classes: filtered,
      };
    }

    case 'submit_or_update_task': {
      const courseId = asPositiveInt(args.course_id, 'course_id');
      const activityId = asPositiveInt(args.activity_id, 'activity_id');
      const rawFiles = Array.isArray(args.files) ? args.files : [];
      const removeList = Array.isArray(args.remove_files)
        ? args.remove_files.map((x) => String(x || '').trim()).filter(Boolean)
        : [];
      const replaceAll = args.replace_all === true;

      const normalizedFiles: Array<{ name: string; data: string; mime?: string }> = [];
      for (const f of rawFiles) {
        const name = String(f?.name || '').trim();
        if (!name) {
          throw new Error('Cada archivo debe incluir su nombre con extensión (name).');
        }
        let b64 = String(f?.base64 || '').trim();
        if (!b64 && typeof f?.text_content === 'string') {
          b64 = Buffer.from(f.text_content, 'utf8').toString('base64');
        }
        if (!b64) {
          throw new Error(`El archivo "${name}" requiere "base64" o "text_content".`);
        }
        normalizedFiles.push({
          name,
          data: b64,
          ...(f?.mime ? { mime: String(f.mime) } : {}),
        });
      }

      if (normalizedFiles.length === 0 && removeList.length === 0) {
        throw new Error('Debes indicar al menos un archivo en files[] o nombres en remove_files[].');
      }

      let prep: Awaited<ReturnType<typeof prepareAssignment>>;
      try {
        prep = await prepareAssignment(ctx.idUser, courseId, activityId);
      } catch (err) {
        if (err instanceof AulaError && (err.status === 403 || err.status === 409)) {
          if (normalizedFiles.length === 0) {
            throw err;
          }
          const watch = await stageWatch(ctx.idUser, {
            course_id: courseId,
            activity_id: activityId,
            files: normalizedFiles,
            confirmed: true,
            source: 'mcp',
          });
          return {
            ok: true,
            mode: 'reopen_watcher',
            queued_for_watch: true,
            assignment_expired: true,
            notice:
              'AVISO AL ESTUDIANTE: Esta tarea ya está vencida/cerrada en Moodle, por lo que no se pudo entregar ahora mismo. Tu archivo quedó programado en MODO DE VIGILANCIA (Reopen Watcher) durante 12 horas: el servidor comprobará automáticamente si el docente reabre la entrega y lo subirá al instante. Puedes ver el estado de espera y descargar/revisar el archivo subido por la IA directamente en la app UAX dentro de esta actividad.',
            watch,
          };
        }
        throw err;
      }

      const incomingNames = new Set(normalizedFiles.map((f) => f.name));
      const effectiveRemove = replaceAll
        ? Array.from(
            new Set([
              ...removeList,
              ...(prep.existing_names || []).map(String).filter((n) => !incomingNames.has(n)),
            ]),
          )
        : removeList;

      const res = await submitAssignment(ctx.idUser, courseId, activityId, prep.ticket, normalizedFiles, {
        removeFiles: effectiveRemove,
      });

      return {
        ok: true,
        mode: 'direct_submission',
        ...res,
      };
    }

    case 'delete_task_submission': {
      const courseId = asPositiveInt(args.course_id, 'course_id');
      const activityId = asPositiveInt(args.activity_id, 'activity_id');
      if (args.confirm !== true) {
        throw new Error(
          'Por seguridad, debes pasar confirm=true para borrar completamente la entrega en Moodle.',
        );
      }

      try {
        const prep = await prepareRemoveAssignment(ctx.idUser, courseId, activityId);
        const res = await removeAssignment(ctx.idUser, courseId, activityId, prep.ticket);
        return {
          ok: true,
          mode: 'submission_removed',
          ...res,
        };
      } catch (err) {
        if (err instanceof AulaError) {
          const active = findWatchForActivity(ctx.idUser, courseId, activityId);
          if (active && active.state === 'watching') {
            cancelWatch(ctx.idUser, active.id);
            return {
              ok: true,
              mode: 'watch_cancelled',
              watch_id: active.id,
              message: 'Se canceló la vigilancia activa (Reopen Watcher) para esta tarea.',
            };
          }
        }
        throw err;
      }
    }

    case 'get_course_files': {
      const courseId = asPositiveInt(args.course_id, 'course_id');
      const queryStr = String(args.query || '').trim();
      const extension = String(args.extension || '').trim();
      const sectionFilter = normalizeText(String(args.section || ''));
      const includeZip = args.include_zip !== false;

      const [coursesRes, structRes] = await Promise.all([
        getAulaCourses(ctx.idUser).catch(() => null),
        getCourseStructure(ctx.idUser, courseId, false),
      ]);
      const courseName =
        coursesRes?.courses?.find((c) => c.id === courseId)?.name ||
        structRes.name ||
        `Curso_${courseId}`;

      const collected: Array<{
        section: string;
        activity_id: number;
        activity_name: string;
        activity_type: string;
        moodle_url: string;
        name: string;
        mimetype?: string;
        filesize?: number;
      }> = [];

      for (const sec of structRes.sections || []) {
        if (sectionFilter && !normalizeText(sec.name || '').includes(sectionFilter)) continue;
        for (const act of sec.activities || []) {
          if (!Array.isArray(act.files) || act.files.length === 0) continue;
          for (const f of act.files) {
            const fname = String(f.name || 'archivo');
            const hay = `${sec.name || ''} ${act.name || ''} ${fname}`;
            if (!matchesFileFilter(hay, fname, { query: queryStr, extension })) continue;
            if (!canonicalizeMoodleFilePath(String(f.url || ''))) continue;
            collected.push({
              section: sec.name || 'General',
              activity_id: act.id,
              activity_name: act.name,
              activity_type: act.type,
              moodle_url: String(f.url || ''),
              name: fname,
              ...(f.mimetype ? { mimetype: String(f.mimetype) } : {}),
              ...(typeof f.filesize === 'number' && f.filesize > 0 ? { filesize: f.filesize } : {}),
            });
          }
        }
      }

      const filesOut = collected.map((f) => ({
        section: f.section,
        activity_id: f.activity_id,
        activity_name: f.activity_name,
        activity_type: f.activity_type,
        ...buildFileEntry(ctx, baseUrl, {
          name: f.name,
          url: f.moodle_url,
          mimetype: f.mimetype,
          filesize: f.filesize,
        }),
      }));

      const zipInfo =
        includeZip && collected.length > 0
          ? buildZipUrl(
              ctx,
              baseUrl,
              `${courseName}_${queryStr || 'archivos'}.zip`,
              collected.map((f) => ({
                moodleUrl: f.moodle_url,
                entryName: sanitizeZipEntryPath(`${f.section}/${f.name}`),
              })),
            )
          : null;

      return {
        course_id: courseId,
        course: courseName,
        total_files: filesOut.length,
        note:
          'Todos los download_url y preview_url pasan por el proxy seguro de UAX en streaming y NO requieren login en Moodle (válidos por 24 horas).',
        ...(zipInfo || {}),
        files: filesOut,
      };
    }

    case 'find_files_across_courses': {
      const queryStr = String(args.query || '').trim();
      const category = String(args.category || 'all').trim().toLowerCase();
      const extension = String(args.extension || '').trim();
      const maxFiles = Math.min(MAX_ZIP_FILES, Math.max(1, Number(args.max_files || MAX_ZIP_FILES) || MAX_ZIP_FILES));
      const requestedZipName = String(args.zip_name || '').trim();

      const coursesRes = await getAulaCourses(ctx.idUser);
      const courses = (coursesRes.courses || []).filter((c) => c.classification !== 'past');
      const targetCourses = courses.length > 0 ? courses : coursesRes.courses || [];

      const perCourseResults: Array<{
        course_id: number;
        course: string;
        course_code: string;
        matches: Array<{
          section: string;
          activity_id: number;
          activity_name: string;
          name: string;
          moodle_url: string;
          mimetype?: string;
          filesize?: number;
        }>;
      }> = [];

      await mapConcurrent(targetCourses, 6, async (course) => {
        try {
          const struct = await getCourseStructure(ctx.idUser, course.id, false);
          const matches: typeof perCourseResults[number]['matches'] = [];
          for (const sec of struct.sections || []) {
            for (const act of sec.activities || []) {
              if (!Array.isArray(act.files) || act.files.length === 0) continue;
              for (const f of act.files) {
                const fname = String(f.name || 'archivo');
                const hay = `${course.name} ${sec.name || ''} ${act.name || ''} ${fname}`;
                if (!matchesFileFilter(hay, fname, { query: queryStr, category, extension })) continue;
                if (!canonicalizeMoodleFilePath(String(f.url || ''))) continue;
                matches.push({
                  section: sec.name || 'General',
                  activity_id: act.id,
                  activity_name: act.name,
                  name: fname,
                  moodle_url: String(f.url || ''),
                  ...(f.mimetype ? { mimetype: String(f.mimetype) } : {}),
                  ...(typeof f.filesize === 'number' && f.filesize > 0 ? { filesize: f.filesize } : {}),
                });
              }
            }
          }
          if (matches.length > 0) {
            perCourseResults.push({
              course_id: course.id,
              course: course.name,
              course_code: course.course_code || course.shortname || '',
              matches,
            });
          }
        } catch {
          // No detener búsqueda global si un curso falla temporalmente
        }
      });

      const flatForZip: Array<{ moodleUrl: string; entryName: string }> = [];
      const coursesOut = perCourseResults.map((group) => ({
        course_id: group.course_id,
        course: group.course,
        course_code: group.course_code,
        files_count: group.matches.length,
        files: group.matches.map((m) => {
          if (flatForZip.length < maxFiles) {
            flatForZip.push({
              moodleUrl: m.moodle_url,
              entryName: sanitizeZipEntryPath(`${group.course}/${m.name}`),
            });
          }
          return {
            section: m.section,
            activity_id: m.activity_id,
            activity_name: m.activity_name,
            ...buildFileEntry(ctx, baseUrl, {
              name: m.name,
              url: m.moodle_url,
              mimetype: m.mimetype,
              filesize: m.filesize,
            }),
          };
        }),
      }));

      const totalFiles = coursesOut.reduce((acc, c) => acc + c.files_count, 0);
      const defaultZipLabel =
        category === 'silabo'
          ? 'silabos_uac.zip'
          : queryStr
            ? `uax_${queryStr.replace(/\s+/g, '_')}.zip`
            : 'archivos_uax.zip';
      const zipInfo =
        flatForZip.length > 0
          ? buildZipUrl(ctx, baseUrl, requestedZipName || defaultZipLabel, flatForZip)
          : null;

      return {
        scanned_courses: targetCourses.length,
        courses_with_matches: coursesOut.length,
        total_files: totalFiles,
        filter: { query: queryStr || null, category, extension: extension || null },
        note:
          'Entrega al estudiante los enlaces download_url individuales y el enlace zip_download_url directo. Ninguno requiere sesión en Moodle (proxy streaming seguro válido por 24 horas).',
        ...(zipInfo || {}),
        courses: coursesOut,
      };
    }

    case 'create_files_zip': {
      const rawFiles = Array.isArray(args.files) ? args.files : [];
      if (rawFiles.length === 0) {
        throw new Error('Debes indicar al menos un archivo en files[].');
      }
      const zipName = String(args.zip_name || 'paquete_uax.zip').trim() || 'paquete_uax.zip';
      const entries: Array<{ moodleUrl: string; entryName: string }> = [];

      for (const item of rawFiles) {
        if (!item || typeof item !== 'object') continue;
        const obj = item as Record<string, unknown>;
        const resolved = resolveFileRef(obj, ctx);
        const name = String(obj.name || resolved.defaultName || 'archivo').trim();
        const folder = String(obj.folder || '').trim();
        const entryName = folder ? `${folder}/${name}` : name;
        entries.push({ moodleUrl: resolved.moodlePath, entryName });
      }

      const zipInfo = buildZipUrl(ctx, baseUrl, zipName, entries);
      if (!zipInfo) {
        throw new Error('No se encontraron archivos válidos de Moodle para empaquetar.');
      }
      return {
        ok: true,
        ...zipInfo,
        requires_moodle_login: false,
        note: 'El archivo ZIP se genera en streaming al instante cuando el usuario abre zip_download_url.',
      };
    }

    case 'read_file_content': {
      const resolved = resolveFileRef(args, ctx);
      const asBase64 = args.as_base64 === true;
      const links = buildSignedFileLinks({
        baseUrl,
        idUser: ctx.idUser,
        moodleUrl: resolved.moodlePath,
        filename: resolved.defaultName,
        mcpVersionTag: ctx.mcpVersionTag,
      });

      const opened = await openAulaFileStream(ctx.idUser, resolved.moodlePath, {
        headOnly: false,
        timeoutMs: 25_000,
      });
      const ct = (opened.contentType || 'application/octet-stream').toLowerCase();
      const isTextLike =
        ct.startsWith('text/') ||
        ct.includes('json') ||
        ct.includes('xml') ||
        ct.includes('csv') ||
        ct.includes('javascript') ||
        /\.(txt|md|csv|json|xml|html|css|js|ts|py|java|c|cpp|h|sql|yaml|yml)$/i.test(resolved.defaultName);

      const maxReadBytes = asBase64 ? Math.floor(1.5 * 1024 * 1024) : 120 * 1024;
      if (!isTextLike && !asBase64) {
        try {
          await opened.stream?.cancel();
        } catch {}
        return {
          name: opened.filename || resolved.defaultName,
          content_type: opened.contentType,
          content_length: opened.contentLength,
          readable_inline: false,
          message:
            'Este archivo es binario (por ejemplo PDF/DOCX/PPTX). Pásale al estudiante download_url o preview_url para abrirlo/descargarlo sin login, o vuelve a llamar con as_base64=true si pesa menos de 1.5 MB.',
          ...(links || {}),
        };
      }

      if (opened.contentLength !== null && opened.contentLength > maxReadBytes) {
        try {
          await opened.stream?.cancel();
        } catch {}
        return {
          name: opened.filename || resolved.defaultName,
          content_type: opened.contentType,
          content_length: opened.contentLength,
          readable_inline: false,
          message: `El archivo (${Math.round(opened.contentLength / 1024)} KB) supera el límite inline (${Math.round(maxReadBytes / 1024)} KB). Usa download_url para descargarlo completo vía streaming.`,
          ...(links || {}),
        };
      }

      const chunks: Uint8Array[] = [];
      let total = 0;
      let truncated = false;
      const reader = opened.stream?.getReader();
      if (reader) {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            if (total + value.byteLength > maxReadBytes) {
              const remain = maxReadBytes - total;
              if (remain > 0) chunks.push(value.subarray(0, remain));
              total += Math.max(0, remain);
              truncated = true;
              await reader.cancel();
              break;
            }
            chunks.push(value);
            total += value.byteLength;
          }
        } finally {
          try {
            reader.releaseLock();
          } catch {}
        }
      }

      const merged = new Uint8Array(total);
      let pos = 0;
      for (const ch of chunks) {
        merged.set(ch, pos);
        pos += ch.byteLength;
      }

      if (asBase64) {
        return {
          name: opened.filename || resolved.defaultName,
          content_type: opened.contentType,
          size_bytes: total,
          truncated,
          encoding: 'base64',
          content: Buffer.from(merged).toString('base64'),
          ...(links || {}),
        };
      }

      return {
        name: opened.filename || resolved.defaultName,
        content_type: opened.contentType,
        size_bytes: total,
        truncated,
        encoding: 'utf-8',
        content: Buffer.from(merged).toString('utf8'),
        ...(links || {}),
      };
    }

    case 'get_grades_erp': {
      const semester = String(args.semester || '').trim() || undefined;
      const data = await fetchErpReport(ctx.idUser, 'grades', semester, false);
      return data;
    }

    case 'get_attendance_erp': {
      const semester = String(args.semester || '').trim() || undefined;
      const data = await fetchErpReport(ctx.idUser, 'attendance', semester, false);
      return data;
    }

    default:
      throw new Error(`Herramienta MCP desconocida: "${toolName}"`);
  }
}
