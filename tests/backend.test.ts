import { afterAll, describe, expect, test } from 'bun:test';
import { app } from '../src/app.ts';
import { env } from '../src/config/env.ts';
import { signUserToken, verifyUserToken } from '../src/lib/auth-token.ts';
import { FastCache } from '../src/lib/cache.ts';
import { decryptJson, decryptText, encryptJson, encryptText } from '../src/lib/crypto.ts';
import { query } from '../src/lib/db.ts';
import {
  evaluateIdentityMatch,
  normalizeNameKey,
  splitErpFullName,
} from '../src/lib/identity.ts';
import {
  formatRoomSpeechText,
  formatTime12h,
  purifyCourseName,
  purifyRoom,
  purifyTeacherName,
} from '../src/lib/purify.ts';
import { buildZipBufferFromEntries, deduplicateZipEntryName } from '../src/lib/zip.ts';
import {
  buildSignedFileLinks,
  canonicalizeMoodleFilePath,
  signZipBundleToken,
  verifyFileDownloadToken,
  verifyZipBundleToken,
} from '../src/mcp/mcp-file-proxy.service.ts';
import {
  cancelWatch,
  classifyAssignmentState,
  computeUrgency,
  hydrateWatchesFromDb,
  isFilenameAllowedByMoodle,
  listWatches,
  parseAssignmentHtml,
  parseCourseStructureHtml,
  parseOverviewHtml,
  stageWatch,
} from '../src/services/aula.service.ts';
import {
  ERPError,
  parseAttendance,
  parseGrades,
  parseSchedule,
  parseStudyPlan,
} from '../src/services/erp.service.ts';
import {
  buildJobPinterestQuery,
  extractTargetCareers,
} from '../src/services/bolsa-laboral.service.ts';
import {
  clearSessionLease,
  extendSessionLease,
  getSessionLeaseInfo,
  registerSessionLease,
} from '../src/services/keepalive.service.ts';
import { buildPinterestSearchQuery } from '../src/services/pinterest.service.ts';
import { getFcmStatus } from '../src/lib/fcm.ts';
import { FIXED_VOICE_PIECES } from '../src/lib/voz.ts';
import { getTaskMonitorStats, hasSentDedupeKey } from '../src/services/notifications.service.ts';

const TEST_USER_CODIGO = 'test_uax_999999z';

afterAll(async () => {
  await query('DELETE FROM uax.users WHERE codigo = $1', [TEST_USER_CODIGO]).catch(() => {});
});

describe('Crypto & Signed User Tokens', () => {
  test('enc:v1 AES-256-GCM roundtrip y compatibilidad JSON', () => {
    const cipher = encryptText('clave-secreta-uax');
    expect(cipher.startsWith('enc:v1:')).toBe(true);
    expect(decryptText(cipher)).toBe('clave-secreta-uax');

    const objCipher = encryptJson({ wstoken: 'abc123', moodle_userid: 42 });
    expect(decryptJson<{ wstoken: string; moodle_userid: number }>(objCipher)).toEqual({
      wstoken: 'abc123',
      moodle_userid: 42,
    });
  });

  test('Bearer token HMAC firma y rechaza manipulación', () => {
    const { token } = signUserToken({ idUser: '11111111-1111-1111-1111-111111111111', codigo: '024120200k' });
    const parsed = verifyUserToken(token);
    expect(parsed?.sub).toBe('11111111-1111-1111-1111-111111111111');
    expect(parsed?.codigo).toBe('024120200k');

    const tampered = `${token.slice(0, -3)}xxx`;
    expect(verifyUserToken(tampered)).toBeNull();
  });
});

describe('FastCache Single-Flight & SWR', () => {
  test('coalece llamadas concurrentes a 1 sola ejecución del loader', async () => {
    const cache = new FastCache(50);
    let loaderCalls = 0;

    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        cache.getOrFetch('hot-key', 5000, async () => {
          loaderCalls++;
          await new Promise((r) => setTimeout(r, 25));
          return { ok: true, count: loaderCalls };
        }),
      ),
    );

    expect(loaderCalls).toBe(1);
    expect(results.every((r) => r.value.count === 1)).toBe(true);
    expect(cache.stats().inflightCoalesced).toBe(5);
  });
});

describe('Identity Normalization', () => {
  test('normaliza apellidos/nombres sin importar orden ni tildes', () => {
    const k1 = normalizeNameKey('LAUCATA ZUÑIGA  JOSEPH ANTHONY');
    const k2 = normalizeNameKey('Joseph Anthony Laucata Zúñiga');
    expect(k1).toBe('anthony-joseph-laucata-zuniga');
    expect(k1).toBe(k2);

    const split = splitErpFullName('LAUCATA ZUÑIGA  JOSEPH ANTHONY');
    expect(split.apellidos).toBe('LAUCATA ZUÑIGA');
    expect(split.nombres).toBe('JOSEPH ANTHONY');

    const match = evaluateIdentityMatch({
      erpCodigo: '024120200k',
      aulaCodigo: '024120200k@uandina.edu.pe',
      erpNameKey: k1,
      aulaNameKey: k2,
    });
    expect(match).toEqual({ verified: true, tipo: 'codigo_y_nombre' });
  });
});

describe('Data Purifier (12h, Rooms, Courses, Teachers, Speech)', () => {
  test('formatTime12h convierte horas de 24h a 12h con a.m./p.m.', () => {
    expect(formatTime12h('07:00')).toBe('7:00 a.m.');
    expect(formatTime12h('12:00')).toBe('12:00 p.m.');
    expect(formatTime12h('13:30')).toBe('1:30 p.m.');
    expect(formatTime12h('18:00')).toBe('6:00 p.m.');
    expect(formatTime12h('00:15')).toBe('12:15 a.m.');
  });

  test('purifyRoom extrae código corto y formatRoomSpeechText genera texto natural', () => {
    const r1 = purifyRoom('A - 303, PABELLON ALOCAL FILIAL SICUANI');
    expect(r1.room).toBe('A-303');
    expect(r1.pabellon).toBe('A');
    expect(r1.numero).toBe('303');
    expect(r1.salonKey).toBe('a_303');
    expect(formatRoomSpeechText('A-302')).toBe('En el aula A, trescientos dos.');
    expect(formatRoomSpeechText('C-104')).toBe('En el aula C, ciento cuatro.');
  });

  test('purifyCourseName y purifyTeacherName limpian Moodle y ERP', () => {
    const c1 = purifyCourseName(
      'PRE-P-20262-SICUANI-INGENIERÍA DE SISTEMAS-GESTION DE PROCESOS DE NEGOCIO-4A',
      '012026203P28106SIS0884A00',
    );
    expect(c1.name).toBe('Gestión de Procesos de Negocio');
    expect(c1.courseCode).toBe('SIS088');
    expect(c1.section).toBe('4A');

    const c2 = purifyCourseName('CALCULO II MAT005');
    expect(c2.name).toBe('Cálculo II');
    expect(c2.courseCode).toBe('MAT005');

    expect(purifyTeacherName('CHOQUEHUANCA QUIÑONES, JHON DARWIN')).toBe(
      'Jhon Darwin Choquehuanca Quiñones',
    );
  });
});

describe('ERP Parsers (Grades, Attendance, Schedule + Lab, Study Plan)', () => {
  test('parseSchedule distingue Clase y Laboratorio en formato 12h y aula corta', () => {
    const html = `
      <table class="rptdetails_horz">
        <tr>
          <td>07:00 - 09:00</td>
          <td>Escuela Profesional: ING SISTEMAS Asignatura: CALCULO II MAT005 Sección: 3A Docente: QUISPE CHOQQUE DAVID SALOMON Ambiente: A - 303, PABELLON ALOCAL FILIAL SICUANI</td>
          <td></td>
          <td>Laboratorio: FIS004 - Laboratorio FISICA - A Docente: MAMANI ESQUIVEL GROVER Ambiente: C-104, PABELLON CLOCAL FILIAL SICUANI</td>
          <td></td><td></td><td></td><td></td>
        </tr>
      </table>`;
    const classes = parseSchedule(html);
    expect(classes.length).toBe(2);
    expect(classes[0]).toMatchObject({
      day: 'Lunes',
      start: '7:00 a.m.',
      end: '9:00 a.m.',
      type: 'Clase',
      course: 'Cálculo II',
      room: 'A-303',
    });
    expect(classes[1]).toMatchObject({
      day: 'Miércoles',
      type: 'Laboratorio',
      course: 'Física (Laboratorio)',
      room: 'C-104',
    });
  });

  test('parseGrades soporta tablas ERP sin clase .data-tbl-simple y parseAttendance extrae cursos', () => {
    const gradesHtml = `
      <table>
        <tr><td>Alumno</td><td>:</td><td>TEST</td></tr>
        <tr><td>MAT005</td><td>CALCULO II</td><td>4.00</td><td>12</td><td>12</td><td>12</td><td>12</td><td></td><td></td><td>(AP01 * 1 + AP02 * 1 + AP03 * 1)/3</td><td>8</td><td>N</td><td>3A</td><td>SONCO CANDIA WILBER</td></tr>
      </table>`;
    const g = parseGrades(gradesHtml);
    expect(g.length).toBe(1);
    expect(g[0]!.name).toBe('Cálculo II');
    expect(g[0]!.final).toBe('8');
    expect(g[0]!.notas_por_aporte.ap1).toEqual({ pa: '12', prom: '12' });
    expect(g[0]!.notas_por_aporte.ap2).toEqual({ pa: '12', prom: '12' });
    expect(g[0]!.notas_por_aporte.ap3).toEqual({ pa: '', prom: '' });
    expect(g[0]!.ap3_pending).toBe(true);
    expect(g[0]!.needed_ap3).toBe(17);

    const attHtml = `
      <table class="data-tbl-simple">
        <tr><td>MAT005</td><td>CALCULO II</td><td>3A</td><td>SONCO CANDIA WILBER</td><td>46</td><td><span class="barnew">35%</span><span class="barnew">0%</span><span class="barnew">59%</span><span class="barnew">6%</span></td></tr>
      </table>`;
    const a = parseAttendance(attHtml);
    expect(a.length).toBe(1);
    expect(a[0]!.present).toBe('59%');
    expect(a[0]!.classes_count).toBe(46);
    expect(a[0]!.present_pct).toBe(59);
    expect(a[0]!.absences_pct).toBe(35);
    expect(a[0]!.justified_pct).toBe(0);
    expect(a[0]!.late_pct).toBe(6);
    expect(a[0]!.attended_pct).toBe(65);
    expect(a[0]!.risk_level).toBe('danger');
  });

  test('parseStudyPlan agrupa por ciclo', () => {
    const planHtml = `
      <table>
        <tr><td>Ciclo: 03</td></tr>
        <tr><td><table class="rptdetails"><tr><td>1</td><td>IF01</td><td>Física</td><td>Obligatorio</td><td>4</td><td>2</td><td>2</td><td>0</td><td>4</td><td>G</td><td>P</td><td>MAT01</td></tr></table></td></tr>
      </table>`;
    const cycles = parseStudyPlan(planHtml);
    expect(cycles.length).toBe(1);
    expect(cycles[0]!.cycle).toBe('03');
    expect(cycles[0]!.courses[0]!.name).toBe('Física');
  });
});

describe('Aula Virtual Parsers & Radar Urgency', () => {
  test('parseCourseStructureHtml deduplica cmid y conserva subsecciones', () => {
    const html = `
      <h1>Cálculo II</h1>
      <ul>
        <li class="section" id="section-1">
          <h3>Unidad 1</h3>
          <ul>
            <li class="activity modtype_assign" id="module-101">
              <a class="aalink" href="https://campus.uandina.edu.pe/mod/assign/view.php?id=101">
                <span class="instancename">Práctica 1 <span class="accesshide">Tarea</span></span>
              </a>
            </li>
            <li class="activity modtype_subsection">
              <h4>Material Complementario</h4>
              <ul>
                <li class="activity modtype_assign" id="module-101">
                  <a class="aalink" href="https://campus.uandina.edu.pe/mod/assign/view.php?id=101">Duplicado</a>
                </li>
                <li class="activity modtype_resource" id="module-102">
                  <a class="aalink" href="https://campus.uandina.edu.pe/mod/resource/view.php?id=102">Guía PDF</a>
                </li>
              </ul>
            </li>
          </ul>
        </li>
      </ul>`;
    const structure = parseCourseStructureHtml(html);
    expect(structure.activity_count).toBe(2);
    expect(structure.sections[0]!.activities[0]!.name).toBe('Práctica 1');
    expect(structure.sections[0]!.activities[1]!.subsection).toBe('Material Complementario');
  });

  test('parseOverviewHtml, parseAssignmentHtml y computeUrgency', () => {
    const ov = parseOverviewHtml(`
      <table><tr data-mdl-overview-cmid="555">
        <td data-mdl-overview-item="duedate" data-mdl-overview-value="1800000000">16 Ene</td>
        <td data-mdl-overview-item="submissionstatus">Sin entregas</td>
      </tr></table>`);
    expect(ov['555']?.due_timestamp).toBe(1800000000);

    const detail = parseAssignmentHtml(`
      <div id="region-main">
        <div id="intro">Subir informe PDF</div>
        <div class="submissionstatustable"><table class="generaltable"><tbody>
          <tr><th>Estado de la entrega</th><td>No se han realizado envíos</td></tr>
          <tr><th>Tiempo restante</th><td>Quedan 12 horas</td></tr>
        </tbody></table></div>
        <div class="singlebutton"><button>Agregar entrega</button></div>
      </div>`);
    const st = classifyAssignmentState(detail, ov['555'], 1799956800);
    expect(st.state).toBe('ready');
    const urg = computeUrgency(st.state, st.due_timestamp, 1799956800);
    expect(urg.urgency).toBe('critica');
  });
});

describe('HTTP Auth & Ultra-Compressed Voice Pack API', () => {
  let token = '';

  test('POST /api/v1/auth/register + login + /me + POST /api/v1/voces/pack', async () => {
    // 1. Sin token debe responder 401
    const unauth = await app.request('/api/v1/voces/pack', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(unauth.status).toBe(401);

    // 2. Register usuario temporal
    const reg = await app.request('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codigo: TEST_USER_CODIGO, pass: 'PassTest123', voice_model_id: 'kumanta' }),
    });
    expect(reg.status).toBe(201);
    const regJson = (await reg.json()) as { ok: boolean; token: string };
    expect(regJson.ok).toBe(true);
    expect(regJson.token).toBeTruthy();
    token = regJson.token;

    // 3. Login correcto
    const login = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codigo: TEST_USER_CODIGO, pass: 'PassTest123' }),
    });
    expect(login.status).toBe(200);

    // 4. GET /api/v1/auth/me
    const me = await app.request('/api/v1/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(me.status).toBe(200);

    // 5. POST /api/v1/voces/pack autenticado (Opus 24k inline)
    const packRes = await app.request('/api/v1/voces/pack', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        voiceId: 'kumanta',
        cursos: [{ nombre: 'Física' }, { nombre: 'Cálculo II' }],
        generarFaltantes: false,
        incluirSalones: false,
        formato: 'opus',
        inline: true,
      }),
    });
    expect(packRes.status).toBe(200);
    const pack = (await packRes.json()) as {
      ok: boolean;
      totalClips: number;
      totalAudioBytes: number;
      piezasFijas: Array<{ audioBase64?: string }>;
      cursos: Array<{ audioBase64?: string }>;
    };
    expect(pack.ok).toBe(true);
    expect(pack.totalClips).toBe(FIXED_VOICE_PIECES.length + 2); // 13 fijas + 2 cursos
    expect(pack.totalAudioBytes).toBeLessThan(150_000);
    expect(pack.piezasFijas[0]?.audioBase64).toBeTruthy();
    expect(pack.cursos[0]?.audioBase64).toBeTruthy();

    // 6. CRUD sincronizado /api/v1/actividades con upsert idempotente por client_id
    const actCreate = await app.request('/api/v1/actividades', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        client_id: 'cli-test-1',
        kind: 'actividad',
        title: 'Repasar Integrales Dobles',
        description: 'Ejercicios de la guía 4',
        due_label: 'Hoy · 6:00 p.m.',
        modality: 'Personal',
      }),
    });
    expect(actCreate.status).toBe(201);
    const createdJson = (await actCreate.json()) as {
      ok: boolean;
      actividad: { id: string; title: string; completed: boolean };
    };
    expect(createdJson.ok).toBe(true);
    expect(createdJson.actividad.title).toBe('Repasar Integrales Dobles');

    const actPatch = await app.request(`/api/v1/actividades/${createdJson.actividad.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ completed: true }),
    });
    expect(actPatch.status).toBe(200);
    const patchedJson = (await actPatch.json()) as { actividad: { completed: boolean } };
    expect(patchedJson.actividad.completed).toBe(true);

    const actList = await app.request('/api/v1/actividades?kind=actividad', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(actList.status).toBe(200);
    const listJson = (await actList.json()) as { count: number };
    expect(listJson.count).toBeGreaterThanOrEqual(1);

    const actDel = await app.request(`/api/v1/actividades/${createdJson.actividad.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(actDel.status).toBe(200);
  }, 60_000);
});

describe('Sliding Keep-Alive Lease & Pinterest Query Builder', () => {
  test('registerSessionLease inicia ventana de 30m y extendSessionLease la mantiene viva', () => {
    const uid = 'lease-test-user-1';
    clearSessionLease(uid);
    const reg = registerSessionLease(uid, 30 * 60 * 1000, false);
    expect(reg.leaseUntilMs).toBeGreaterThan(Date.now() + 29 * 60 * 1000);
    const ext = extendSessionLease(uid);
    expect(ext.extensions).toBeGreaterThanOrEqual(1);
    expect(getSessionLeaseInfo(uid)?.leaseUntilMs).toBeGreaterThanOrEqual(reg.leaseUntilMs);
    clearSessionLease(uid);
    expect(getSessionLeaseInfo(uid)).toBeNull();
  });

  test('buildPinterestSearchQuery limpia prefijos académicos y genera clave estable', () => {
    const q1 = buildPinterestSearchQuery('EJERCICIOS DE TRABAJO ENERGIA Y POTENCIA', 'Física');
    const q2 = buildPinterestSearchQuery('TRABAJO INDIVIDUAL: Ejercicios de Trabajo Energia y Potencia', 'Física');
    expect(q1.queryKey).toBe(q2.queryKey);
    expect(q1.query).toContain('energia');
    expect(q1.query).not.toContain('ejercicios');
  });

  test('isFilenameAllowedByMoodle valida grupos Moodle y bloquea ejecutables', () => {
    expect(isFilenameAllowedByMoodle('tarea.pdf', '')).toBe(true);
    expect(isFilenameAllowedByMoodle('script.py', '')).toBe(true);
    expect(isFilenameAllowedByMoodle('informe.docx', '')).toBe(true);
    expect(isFilenameAllowedByMoodle('captura.png', '')).toBe(true);
    expect(isFilenameAllowedByMoodle('malware.exe', '')).toBe(false);

    expect(isFilenameAllowedByMoodle('informe.pdf', '.pdf')).toBe(true);
    expect(isFilenameAllowedByMoodle('script.py', '.pdf')).toBe(false);

    expect(isFilenameAllowedByMoodle('ensayo.docx', 'document,.pdf,image')).toBe(true);
    expect(isFilenameAllowedByMoodle('entrega.pdf', 'document,.pdf,image')).toBe(true);
    expect(isFilenameAllowedByMoodle('foto.jpg', 'document,.pdf,image')).toBe(true);
    expect(isFilenameAllowedByMoodle('codigo.py', 'document,.pdf,image')).toBe(false);
  });

  test('POST /api/v1/aula/curso/:id/assignment valida files + remove_files y rechaza vacío', async () => {
    const { token } = signUserToken({
      idUser: '11111111-1111-1111-1111-111111111111',
      codigo: TEST_USER_CODIGO,
    });
    const url = '/api/v1/aula/curso/27552/assignment?id=1106159';

    // Vacío (sin files ni remove_files) debe rechazar con 400
    const emptyRes = await app.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ticket: 'dummy-ticket', files: [], remove_files: [] }),
    });
    expect(emptyRes.status).toBe(400);

    // remove_files solo: pasa validación Zod y falla en ticket inexistente (403)
    const removeOnlyRes = await app.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        ticket: 'dummy-ticket',
        files: [],
        remove_files: ['archivo_anterior.pdf'],
      }),
    });
    expect(removeOnlyRes.status).toBe(403);

    // files + remove_files juntos: pasa validación Zod y falla en ticket inexistente (403)
    const editBothRes = await app.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        ticket: 'dummy-ticket',
        files: [{ name: 'nuevo.pdf', data: 'JVBERi0=', mime: 'application/pdf' }],
        remove_files: ['viejo.pdf'],
      }),
    });
    expect(editBothRes.status).toBe(403);
  });
});

describe('Streamable HTTP MCP Server (/mcp/:user/:token & /api/v1/mcp/connection)', () => {
  test('crea token MCP, autentica initialize/tools/list/resources y revoca acceso', async () => {
    const reg = await app.request('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codigo: TEST_USER_CODIGO, pass: 'ClavePrueba123!' }),
    });
    expect([200, 201]).toContain(reg.status);
    const { token: userBearer } = (await reg.json()) as { token: string };

    // Crear conexión MCP
    const createRes = await app.request('/api/v1/mcp/connection', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userBearer}`,
      },
      body: JSON.stringify({ rotate: false }),
    });
    expect([200, 201]).toContain(createRes.status);
    const created = (await createRes.json()) as {
      ok: boolean;
      active: boolean;
      codigo: string;
      token: string;
      path: string;
      tools_count: number;
    };
    expect(created.ok).toBe(true);
    expect(created.active).toBe(true);
    expect(created.codigo).toBe(TEST_USER_CODIGO);
    expect(created.token.startsWith('uax_mcp_')).toBe(true);
    expect(created.path).toBe(`/mcp/${TEST_USER_CODIGO}/${created.token}`);
    expect(created.tools_count).toBe(15);

    // Token inválido debe responder 401
    const badRes = await app.request(`/mcp/${TEST_USER_CODIGO}/uax_mcp_invalido_1234`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    expect(badRes.status).toBe(401);

    // Initialize MCP válido
    const initRes = await app.request(created.path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', clientInfo: { name: 'test-client', version: '1.0' } },
      }),
    });
    expect(initRes.status).toBe(200);
    expect(initRes.headers.get('Mcp-Session-Id')).toContain(`uax_${TEST_USER_CODIGO}_`);
    const initJson = (await initRes.json()) as {
      result: { serverInfo: { name: string }; protocolVersion: string };
    };
    expect(initJson.result.serverInfo.name).toBe('uax-mcp');

    // Notification sin id devuelve 202
    const notifRes = await app.request(created.path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
    expect(notifRes.status).toBe(202);

    // tools/list devuelve las 9 herramientas requeridas
    const listRes = await app.request(created.path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
    const toolNames = listJson.result.tools.map((t) => t.name);
    for (const expectedName of [
      'get_student_profile',
      'get_pending_tasks',
      'get_courses',
      'get_course_details',
      'get_course_classmates',
      'get_task_details',
      'get_schedule',
      'submit_or_update_task',
      'delete_task_submission',
      'get_course_files',
      'find_files_across_courses',
      'create_files_zip',
      'read_file_content',
      'get_grades_erp',
      'get_attendance_erp',
    ]) {
      expect(toolNames).toContain(expectedName);
    }

    // resources/list
    const resList = await app.request(created.path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'resources/list' }),
    });
    const resListJson = (await resList.json()) as { result: { resources: Array<{ uri: string }> } };
    expect(resListJson.result.resources.map((r) => r.uri)).toEqual([
      'uax://profile',
      'uax://tasks/pending',
    ]);

    // Guard de confirmación en delete_task_submission
    const guardCall = await app.request(created.path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'delete_task_submission',
          arguments: { course_id: 27552, activity_id: 1106159, confirm: false },
        },
      }),
    });
    const guardJson = (await guardCall.json()) as { result: { isError?: boolean } };
    expect(guardJson.result.isError).toBe(true);

    // Revocar token y verificar rechazo 401 posterior
    const delRes = await app.request('/api/v1/mcp/connection', {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userBearer}` },
    });
    expect(delRes.status).toBe(200);
    const afterRevoke = await app.request(created.path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'ping' }),
    });
    expect(afterRevoke.status).toBe(401);
  }, 30_000);
});

describe('Push Notifications FCM, Voz Compuesta y Anti-Spam (/api/v1/notificaciones/*)', () => {
  test('carga Service Account Firebase uax-app-69945, incluye las 4 piezas de aviso y registra/desactiva token con anti-spam', async () => {
    const fcm = getFcmStatus();
    expect(fcm.configured).toBe(true);
    expect(fcm.projectId).toBe('uax-app-69945');
    expect(fcm.clientEmail).toContain('uax-app-69945.iam.gserviceaccount.com');

    const keys = FIXED_VOICE_PIECES.map((p) => p.clave);
    for (const k of ['tarea_habilitada', 'tarea_pendiente', 'tarea_urgente', 'tarea_subir_ahora']) {
      expect(keys).toContain(k);
    }

    const stats = getTaskMonitorStats();
    expect(stats.enabled).toBe(true);
    expect(stats.fcm.configured).toBe(true);

    // Autenticar usuario de prueba
    const reg = await app.request('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codigo: TEST_USER_CODIGO, pass: 'ClavePrueba123!' }),
    });
    expect([200, 201]).toContain(reg.status);
    const { token: userBearer, user } = (await reg.json()) as {
      token: string;
      user: { id_user: string };
    };

    const fakeFcmToken = `fcm_test_token_${Date.now()}_abcdef123456`;

    const regDev = await app.request('/api/v1/notificaciones/register', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userBearer}`,
      },
      body: JSON.stringify({
        fcmToken: fakeFcmToken,
        platform: 'android',
        deviceLabel: 'Pixel Test',
        appVersion: '3.0.0',
      }),
    });
    expect(regDev.status).toBe(201);
    const regDevJson = (await regDev.json()) as { ok: boolean; device: { enabled: boolean } };
    expect(regDevJson.ok).toBe(true);
    expect(regDevJson.device.enabled).toBe(true);

    const statusRes = await app.request('/api/v1/notificaciones/status', {
      headers: { Authorization: `Bearer ${userBearer}` },
    });
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as {
      ok: boolean;
      devicesCount: number;
      fcm: { configured: boolean };
    };
    expect(statusJson.ok).toBe(true);
    expect(statusJson.devicesCount).toBeGreaterThanOrEqual(1);
    expect(statusJson.fcm.configured).toBe(true);

    // Verificar unicidad dedupe_key en PostgreSQL
    await query(
      `INSERT INTO uax.notificaciones_enviadas
        (id_user, dedupe_key, tipo, cmid, title, body, status)
       VALUES ($1, 'task:new:999001', 'task_new', 999001, 'Test', 'Curso · Entrega', 'sent')
       ON CONFLICT (id_user, dedupe_key) DO NOTHING`,
      [user.id_user],
    );
    expect(await hasSentDedupeKey(user.id_user, 'task:new:999001')).toBe(true);
    expect(await hasSentDedupeKey(user.id_user, 'task:new:999002')).toBe(false);

    // Desactivar dispositivo de prueba
    const delDev = await app.request('/api/v1/notificaciones/register', {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userBearer}`,
      },
      body: JSON.stringify({ fcmToken: fakeFcmToken }),
    });
    expect(delDev.status).toBe(200);
    const delDevJson = (await delDev.json()) as { ok: boolean; disabledCount: number };
    expect(delDevJson.ok).toBe(true);
    expect(delDevJson.disabledCount).toBe(1);
  }, 30_000);
});

describe('Portal Web Unificado, Interfaz Sin Header y Publicación APK', () => {
  test('GET / devuelve HTML Vista Final Integrada sin <header> superior', async () => {
    const res = await app.request('/');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type') || '').toContain('text/html');
    const html = await res.text();
    expect(html).toContain('hero-uax-box');
    expect(html).toContain('/styles.css?v=20261209-mobfix');
    expect(html).toContain('/app.js?v=20261209-final');
    expect(html).toContain('/version.json');
    expect(html.toLowerCase()).not.toContain('<header');
  });

  test('GET /publicar devuelve la consola protegida de releases sin <header>', async () => {
    const res = await app.request('/publicar');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type') || '').toContain('text/html');
    const html = await res.text();
    expect(html).toContain('/publish.js');
    expect(html.toLowerCase()).not.toContain('<header');
  });

  test('GET /version.json expone versión activa e historial cronológico', async () => {
    const res = await app.request('/version.json');
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      version: string;
      versionCode: number;
      history: Array<{ version: string; versionCode: number }>;
    };
    expect(data.version.length).toBeGreaterThan(0);
    expect(data.versionCode).toBeGreaterThan(0);
    expect(Array.isArray(data.history)).toBe(true);
    expect(data.history.length).toBeGreaterThanOrEqual(1);
  });

  test('POST /api/v1/releases/publish exige autenticación administrativa (401)', async () => {
    const res = await app.request('/api/v1/releases/publish', { method: 'POST' });
    expect(res.status).toBe(401);
  });

  test('Autenticación /api/v1/releases/auth/login + estado administrativo en disco', async () => {
    const badRes = await app.request('/api/v1/releases/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: env.ADMIN_PUBLISH_USER, password: 'wrong-password-123' }),
    });
    expect(badRes.status).toBe(401);

    const okRes = await app.request('/api/v1/releases/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: env.ADMIN_PUBLISH_USER, password: env.ADMIN_PUBLISH_PASS }),
    });
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as { ok: boolean; token: string; user: string };
    expect(okJson.ok).toBe(true);
    expect(okJson.token.startsWith('uax_adm.')).toBe(true);

    const statusRes = await app.request('/api/v1/releases/admin/status', {
      headers: { Authorization: `Bearer ${okJson.token}` },
    });
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as {
      ok: boolean;
      diskFiles: Array<{ name: string; sizeBytes: number }>;
      manifest: { version: string; versionCode: number };
    };
    expect(statusJson.ok).toBe(true);
    expect(Array.isArray(statusJson.diskFiles)).toBe(true);
    expect(statusJson.diskFiles.some((f) => f.name === 'version.json')).toBe(true);
    expect(typeof statusJson.manifest?.version).toBe('string');
    expect(statusJson.manifest.version.length).toBeGreaterThan(0);
  });

  test('Token permanente ADMIN_PUBLISH_TOKEN autentica por Bearer y X-Publish-Token', async () => {
    const permToken = env.ADMIN_PUBLISH_TOKEN.trim();
    expect(permToken.length).toBeGreaterThan(10);

    const resBearer = await app.request('/api/v1/releases/admin/status', {
      headers: { Authorization: `Bearer ${permToken}` },
    });
    expect(resBearer.status).toBe(200);
    const jsonBearer = (await resBearer.json()) as { ok: boolean; adminUser: string };
    expect(jsonBearer.ok).toBe(true);
    expect(jsonBearer.adminUser).toBe('cli-token');

    const resHeader = await app.request('/api/v1/releases/admin/status', {
      headers: { 'X-Publish-Token': permToken },
    });
    expect(resHeader.status).toBe(200);
  });
});

describe('Temas CSS Descargables y Preferencias Sin Voz / Solo Texto', () => {
  test('GET /api/v1/themes lista los 8 estilos y sirve el CSS de cada tema', async () => {
    const res = await app.request('/api/v1/themes');
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      count: number;
      themes: Array<{ id: string; supportsWallpaper: boolean; cssUrl: string | null; sizeBytes: number }>;
    };
    expect(json.ok).toBe(true);
    expect(json.count).toBe(8);
    expect(json.themes.find((t) => t.id === 'v3-glass-teto')?.supportsWallpaper).toBe(true);
    expect(json.themes.find((t) => t.id === 'v4-liquid-glass-teto')?.supportsWallpaper).toBe(true);
    expect(json.themes.find((t) => t.id === 'v5-linear-vercel')?.supportsWallpaper).toBe(false);

    const cssRes = await app.request('/api/v1/themes/v4-liquid-glass-teto.css');
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get('content-type') || '').toContain('text/css');
    const cssText = await cssRes.text();
    expect(cssText).toContain('--t-card');
    expect(cssText).toContain('blur(4px)');
    expect(cssText).toContain('.course-hero');
    expect(cssText).toContain('.act-hero');
    expect(cssText).toContain('.mp-stat-card');
  });

  test('PATCH /api/v1/auth/preferencias acepta voice_model_id=none, voice_notifications_enabled=false y theme_id', async () => {
    const reg = await app.request('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codigo: 'test_uax_999999z', pass: 'PassTest!2026' }),
    });
    const regJson = (await reg.json()) as { token: string };
    expect(reg.status).toBe(201);

    const prefRes = await app.request('/api/v1/auth/preferencias', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${regJson.token}`,
      },
      body: JSON.stringify({
        voice_model_id: 'none',
        voice_enabled: false,
        voice_notifications_enabled: false,
        theme_id: 'v3-glass-teto',
        theme_mode: 'light',
      }),
    });
    expect(prefRes.status).toBe(200);
    const prefJson = (await prefRes.json()) as {
      ok: boolean;
      user: { voice_enabled: boolean; voice_notifications_enabled: boolean; theme_id: string; theme_mode: string };
    };
    expect(prefJson.ok).toBe(true);
    expect(prefJson.user.voice_enabled).toBe(false);
    expect(prefJson.user.voice_notifications_enabled).toBe(false);
    expect(prefJson.user.theme_id).toBe('v3-glass-teto');
    expect(prefJson.user.theme_mode).toBe('light');
  });
});

describe('API Liberada de Fondos Pinterest (/api/v1/wallpapers/*)', () => {
  test('rechaza búsqueda vacía y bloquea URLs fuera de pinimg.com en /proxy', async () => {
    const emptySearch = await app.request('/api/v1/wallpapers/search?q=');
    expect(emptySearch.status).toBe(400);

    const badProxy = await app.request('/api/v1/wallpapers/proxy?url=https://example.com/evil.jpg');
    expect(badProxy.status).toBe(400);

    const httpProxy = await app.request('/api/v1/wallpapers/proxy?url=http://i.pinimg.com/736x/a.jpg');
    expect(httpProxy.status).toBe(400);
  });
});

describe('Reopen Watcher Persistente, Descarga de Cola y MCP Auto-Watch', () => {
  test('GET /api/v1/aula/watch y /watch/:id/file + hydrateWatchesFromDb + MCP description', async () => {
    const hydrated = await hydrateWatchesFromDb();
    expect(typeof hydrated).toBe('number');

    const reg = await app.request('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codigo: TEST_USER_CODIGO, pass: 'PassTest!2026' }),
    });
    const regJson = (await reg.json()) as { token: string };

    const watchRes = await app.request('/api/v1/aula/watch', {
      headers: { Authorization: `Bearer ${regJson.token}` },
    });
    expect(watchRes.status).toBe(200);
    const watchJson = (await watchRes.json()) as { ok: boolean; watches: unknown[] };
    expect(watchJson.ok).toBe(true);
    expect(Array.isArray(watchJson.watches)).toBe(true);

    const missingFileRes = await app.request('/api/v1/aula/watch/nonexistent-watch-id/file', {
      headers: { Authorization: `Bearer ${regJson.token}` },
    });
    expect(missingFileRes.status).toBe(404);

    const mcpCreate = await app.request('/api/v1/mcp/connection', {
      method: 'POST',
      headers: { Authorization: `Bearer ${regJson.token}` },
    });
    const mcpCreated = (await mcpCreate.json()) as { path: string; tools_count: number };
    expect(mcpCreated.tools_count).toBe(15);

    const listToolsRes = await app.request(mcpCreated.path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'tools/list' }),
    });
    expect(listToolsRes.status).toBe(200);
    const listToolsJson = (await listToolsRes.json()) as {
      result: { tools: Array<{ name: string; description: string }> };
    };
    expect(listToolsJson.result.tools.length).toBe(15);
    const submitTool = listToolsJson.result.tools.find((t) => t.name === 'submit_or_update_task');
    expect(submitTool?.description).toContain('Reopen Watcher');
  });
});

describe('Bolsa Laboral UAC (/api/v1/bolsa-laboral)', () => {
  test('extractTargetCareers detecta carreras o público general y buildJobPinterestQuery filtra relleno', () => {
    const kantu = extractTargetCareers(
      'Practicante profesional de producción - Cerámicas Kantu S.A.C.',
      'Empresa peruana dedicada a fabricación de listelos y cerámica en planta Cachimayo',
      'Requisitos: Egresado o bachiller de Ingeniería Industrial.',
    );
    expect(kantu.open_to_all).toBe(false);
    expect(kantu.careers).toContain('Ingeniería Industrial');

    const mibanco = extractTargetCareers(
      'Asistente de Negocios - Programa Escuela Mibanco',
      'Sector financiero',
      'Estudiantes de Administración, Contabilidad, Economía, Ingeniería Industrial o afines.',
    );
    expect(mibanco.open_to_all).toBe(false);
    expect(mibanco.careers).toContain('Administración');
    expect(mibanco.careers).toContain('Contabilidad');
    expect(mibanco.careers).toContain('Economía');
    expect(mibanco.careers).toContain('Ingeniería Industrial');

    const general = extractTargetCareers(
      'Ayudante general de turno mañana',
      'Apoyo operativo general para toda la comunidad',
      'Cualquier estudiante disponible en horarios flexibles.',
    );
    expect(general.open_to_all).toBe(true);
    expect(general.careers).toEqual(['Apto para todas las carreras']);

    const pinQuery = buildJobPinterestQuery(
      'Practicante profesional de producción - Cerámicas Kantu S.A.C.',
      'Cerámicas Kantu S.A.C.',
      'Fabricación de cerámica y porcelana',
    );
    expect(pinQuery.query.toLowerCase()).toContain('ceramica');
    expect(pinQuery.query.toLowerCase()).not.toContain('practicante');
  });

  test('GET /api/v1/bolsa-laboral exige autenticación (401 sin token)', async () => {
    const res = await app.request('/api/v1/bolsa-laboral');
    expect(res.status).toBe(401);
  });
});

describe('Rúbrica Moodle y Edición/Eliminación de Cola Reopen Watcher', () => {
  test('parseAssignmentHtml extrae rúbrica (criterios, niveles, checked, remark) sin ensuciar filas de entrega', () => {
    const html = `
      <main id="region-main">
        <div class="submissionstatustable">
          <table class="generaltable">
            <tbody>
              <tr><th>Estado de la entrega</th><td>Enviado para calificar</td></tr>
              <tr><th>Criterios de calificación</th><td>
                <table class="criteria" id="rubric-criteria">
                  <tbody>
                    <tr class="criterion">
                      <td class="description">Dominio del contenido</td>
                      <td class="levels">
                        <table><tbody><tr>
                          <td class="level"><div class="definition">Básico</div><div class="score"><span class="scorevalue">1</span> puntos</div></td>
                          <td class="level checked"><div class="definition">Excelente</div><div class="score"><span class="scorevalue">4</span> puntos</div></td>
                        </tr></tbody></table>
                      </td>
                      <td class="remark">Buen sustento teórico.</td>
                    </tr>
                  </tbody>
                </table>
              </td></tr>
            </tbody>
          </table>
        </div>
      </main>`;
    const parsed = parseAssignmentHtml(html);
    expect(parsed.submission.some((r) => /criterios/i.test(r.label))).toBe(false);
    expect(parsed.rubric.length).toBe(1);
    expect(parsed.rubric[0].criterion).toBe('Dominio del contenido');
    expect(parsed.rubric[0].max_points).toBe(4);
    expect(parsed.rubric[0].remark).toBe('Buen sustento teórico.');
    expect(parsed.rubric[0].levels[1].checked).toBe(true);
  });

  test('stageWatch con keep_file_names edita archivos en cola y cancelWatch elimina el registro de listWatches', async () => {
    const reg = await app.request('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codigo: TEST_USER_CODIGO, pass: 'PassTest!2026' }),
    });
    const regJson = (await reg.json()) as { token: string };
    const decoded = verifyUserToken(regJson.token)!;
    const pdfB64 = Buffer.from('%PDF-1.4\n%test\n').toString('base64');

    const w1 = await stageWatch(decoded.sub, {
      course_id: 27565,
      activity_id: 999111,
      files: [{ name: 'primero.pdf', data: pdfB64, mime: 'application/pdf' }],
      confirmed: true,
      skipStatusCheck: true,
    });
    expect(w1.file_names).toEqual(['primero.pdf']);

    const w2 = await stageWatch(decoded.sub, {
      course_id: 27565,
      activity_id: 999111,
      files: [{ name: 'segundo.pdf', data: pdfB64, mime: 'application/pdf' }],
      keep_file_names: ['primero.pdf'],
      confirmed: true,
      skipStatusCheck: true,
    });
    expect(w2.file_names).toEqual(['primero.pdf', 'segundo.pdf']);

    cancelWatch(decoded.sub, w2.id);
    const activeList = listWatches(decoded.sub).watches;
    expect(activeList.some((w) => w.id === w2.id)).toBe(false);
    await query('DELETE FROM uax.reopen_watches WHERE id = ANY($1::text[])', [[w1.id, w2.id]]).catch(() => {});
  });

  test('ERPError conserva el código ERP_SESSION_EXPIRED sin exponer XML crudo', () => {
    const err = new ERPError('Tu sesión de ERP UAC venció.', 401, 'ERP_SESSION_EXPIRED');
    expect(err.status).toBe(401);
    expect(err.code).toBe('ERP_SESSION_EXPIRED');
  });
});

describe('Proxy Inverso de Archivos MCP (/dl/f, /dl/zip) y Streaming ZIP', () => {
  test('canonicalizeMoodleFilePath limpia wstoken, convierte /webservice/ y bloquea SSRF', () => {
    const cleaned = canonicalizeMoodleFilePath(
      'https://campus.uandina.edu.pe/webservice/pluginfile.php/1234/mod_resource/content/1/Silabo.pdf?token=SECRET123&forcedownload=1',
    );
    expect(cleaned).toBe('/pluginfile.php/1234/mod_resource/content/1/Silabo.pdf?forcedownload=1');
    expect(canonicalizeMoodleFilePath('https://evil.example.com/pluginfile.php/1/a.pdf')).toBeNull();
    expect(canonicalizeMoodleFilePath('https://campus.uandina.edu.pe/login/index.php')).toBeNull();
  });

  test('buildSignedFileLinks firma URLs válidas y rechaza manipulación', () => {
    const links = buildSignedFileLinks({
      baseUrl: 'https://uax.skrifna.uk',
      idUser: '11111111-1111-1111-1111-111111111111',
      moodleUrl: 'https://campus.uandina.edu.pe/pluginfile.php/99/mod_resource/content/1/S%C3%ADlabo.pdf',
      filename: 'Sílabo Matemática.pdf',
      mcpVersionTag: 'abcd1234',
    });
    expect(links).not.toBeNull();
    expect(links!.download_url).toContain('https://uax.skrifna.uk/dl/f/uaxf1.');
    expect(links!.preview_url).toContain('?inline=1');

    const verified = verifyFileDownloadToken(links!.file_token);
    expect(verified).not.toBeNull();
    expect(verified!.u).toBe('11111111-1111-1111-1111-111111111111');
    expect(verified!.mv).toBe('abcd1234');
    expect(verifyFileDownloadToken(`${links!.file_token}x`)).toBeNull();
  });

  test('signZipBundleToken comprime y verifica lista multi-curso sin DB', () => {
    const bundle = signZipBundleToken({
      idUser: '11111111-1111-1111-1111-111111111111',
      zipName: 'silabos_uac',
      files: [
        {
          moodleUrl: 'https://campus.uandina.edu.pe/pluginfile.php/1/mod_resource/content/1/A.pdf',
          entryName: 'Curso A/Silabo.pdf',
        },
        {
          moodleUrl: 'https://campus.uandina.edu.pe/pluginfile.php/2/mod_resource/content/1/B.pdf',
          entryName: 'Curso B/Silabo.pdf',
        },
        {
          moodleUrl: 'https://evil.example.com/mal.pdf',
          entryName: 'bad.pdf',
        },
      ],
    });
    expect(bundle).not.toBeNull();
    expect(bundle!.zipFilename).toBe('silabos_uac.zip');
    expect(bundle!.includedCount).toBe(2);
    const verified = verifyZipBundleToken(bundle!.token);
    expect(verified).not.toBeNull();
    expect(verified!.f.length).toBe(2);
    expect(verifyZipBundleToken(`${bundle!.token}A`)).toBeNull();
  });

  test('buildZipBufferFromEntries genera un ZIP válido con UTF-8, CRC32 y deduplicación', async () => {
    const used = new Set<string>();
    expect(deduplicateZipEntryName('Matemática/Sílabo.pdf', used)).toBe('Matemática/Sílabo.pdf');
    expect(deduplicateZipEntryName('Matemática/Sílabo.pdf', used)).toBe('Matemática/Sílabo (2).pdf');

    const zipBytes = await buildZipBufferFromEntries([
      { name: 'Curso 1/Sílabo.pdf', data: new TextEncoder().encode('%PDF-1.4\nHola') },
      { name: 'Curso 1/Sílabo.pdf', data: new TextEncoder().encode('%PDF-1.4\nDuplicado') },
    ]);
    const dv = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
    // Firma local file header PK\x03\x04
    expect(dv.getUint32(0, true)).toBe(0x04034b50);
    // Firma End of Central Directory PK\x05\x06 en los últimos 22 bytes
    expect(dv.getUint32(zipBytes.byteLength - 22, true)).toBe(0x06054b50);
    // 2 entradas totales
    expect(dv.getUint16(zipBytes.byteLength - 12, true)).toBe(2);
  });

  test('endpoints públicos /dl/f y /dl/zip rechazan tokens inválidos con 401', async () => {
    const r1 = await app.request('/dl/f/uaxf1.invalido.firma/test.pdf');
    expect(r1.status).toBe(401);
    const r2 = await app.request('/dl/zip/uaxz1.invalido.firma/silabos.zip');
    expect(r2.status).toBe(401);
  });

  test('POST /api/v1/aula/file/share-link firma enlaces válidos y rechaza URLs externas', async () => {
    const reg = await app.request('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codigo: TEST_USER_CODIGO, pass: 'ClavePrueba123!' }),
    });
    expect([200, 201]).toContain(reg.status);
    const { token } = (await reg.json()) as { token: string };

    const okRes = await app.request('/api/v1/aula/file/share-link', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        url: 'https://campus.uandina.edu.pe/pluginfile.php/1234/mod_resource/content/1/Calculo_Integral.pptx',
        name: 'Calculo Integral.pptx',
      }),
    });
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as {
      ok: boolean;
      name: string;
      download_url: string;
      preview_url: string;
      expires_at: string;
    };
    expect(okJson.ok).toBe(true);
    expect(okJson.preview_url).toContain('/dl/f/uaxf1.');
    expect(okJson.preview_url).toContain('?inline=1');

    const badRes = await app.request('/api/v1/aula/file/share-link', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ url: 'https://evil.example.com/a.pdf' }),
    });
    expect(badRes.status).toBe(400);
  });
});
