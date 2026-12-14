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

export async function executeMcpTool(
  ctx: VerifiedMcpContext,
  toolName: string,
  args: Record<string, unknown>,
): Promise<unknown> {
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

      return {
        course_id: courseId,
        activity_id: activityId,
        title: detail.title,
        type: detail.type,
        instructions: assign?.instructions || detail.text || '',
        dates: assign?.dates || [],
        submission: assign?.submission || [],
        feedback: assign?.feedback || [],
        guide_files: files.filter((f: any) => !f.kind || f.kind === 'instruction'),
        submitted_files: files.filter((f: any) => f.kind === 'submission'),
        feedback_files: files.filter((f: any) => f.kind === 'feedback'),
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

    default:
      throw new Error(`Herramienta MCP desconocida: "${toolName}"`);
  }
}
