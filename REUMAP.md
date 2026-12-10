# REUMAP — Mapa Completo de Rutas, Flujos y Contratos API de UAX Backend

> **Documento maestro para la integración de la App Móvil `[app uax]` (Astro + Capacitor Android)** con el backend unificado en **Bun + TypeScript + Hono** (`../BACKEND`).  
> Todo lo descrito aquí refleja **el código exacto implementado, tipado y probado** en el servidor.

---

## 1. Configuración Base, Red, Compresión y Seguridad

| Concepto | Valor / Detalle |
| --- | --- |
| **Puerto y Host por defecto** | `0.0.0.0:3001` (`http://localhost:3001` en PC) |
| **Base URL en Emulador Android** | `http://10.0.2.2:3001` |
| **Base URL en Celular Físico (LAN)** | `http://<IP_LOCAL_PC>:3001` (ej. `http://192.168.x.x:3001`) |
| **Base URL Producción (VPS HTTPS)** | Se configura vía `VITE_UAX_API_URL` / constante global al desplegar en Dokploy |
| **Runtime / Framework** | Bun `1.4.5` + Hono (`compress()` gzip/deflate activo en todas las respuestas) |
| **Base de Datos** | PostgreSQL schema `uax` (Supavisor) |
| **Storage Público** | Supabase Storage (`https://storage-sp.skrifna.uk`), bucket público **`uax`** |
| **Cifrado de Secretos en DB** | AES-256-GCM con formato `enc:v1:<ivHex>:<tagHex>:<cipherHex>` |

### Headers Globales Recomendados en cada Petición desde `[app uax]`
```ts
{
  'Content-Type': 'application/json',
  'Accept-Encoding': 'gzip',
  // Obligatorio en todas las rutas protegidas:
  'Authorization': `Bearer ${tokenUsuario}`
}
```
Todas las respuestas devuelven el header **`X-Response-Time-Ms`** con el tiempo exacto de ejecución del servidor en milisegundos.

### Formato del Token de Usuario (`Authorization: Bearer <token>`)
- Generado en `/api/v1/auth/register` y `/api/v1/auth/login`.
- Formato firmado HMAC-SHA256: `uax1.<base64urlPayload>.<base64urlSignature>`.
- Payload interno: `{ sub: "<uuid_id_user>", codigo: "<codigo_minusculas>", iat, exp }`.
- **Duración (TTL)**: **90 días** (ideal para apps móviles sin re-login constante).
- Cada petición autenticada refresca `ultimo_acceso_at` en `uax.users` (con throttle en memoria de 5 min), lo que mantiene activo el **Keep-Alive "Ping de Vida"** del Aula Virtual.

### Códigos de Error Estándar
Todas las respuestas tienen `"ok": boolean`:
- `400`: Payload inválido (Zod devuelve `{ ok: false, error, details }`) o parámetro requerido faltante.
- `401`: Falta token Bearer, token inválido/expirado, contraseña incorrecta, o cookie ERP/Moodle expirada sin credenciales de relogin.
- `403`: Operación no permitida o ticket de entrega inválido/expirado.
- `404`: Recurso no encontrado (curso, actividad, sala de encuesta o voz inactiva).
- `409`: **Conflicto de identidad** (la cookie conectada pertenece a otro código universitario distinto al usuario autenticado) o estado de tarea incompatible.
- `429`: Enfriamiento de 6 minutos de Moodle (`{ ok: false, code: "AUTOLOGIN_LOCKOUT", waitSeconds: <segundos> }`) o límite de vigilancias (`watch`) alcanzado.
- `502`: Error comunicándose con `campus.uandina.edu.pe` o `erp.uandina.edu.pe`.

---

## 2. Arquitectura del Sistema de Flujo (Paso a Paso End-to-End)

```text
[1] INGRESO / REGISTRO (ingresar.astro / login.astro)
    Usuario escribe código ("024120200k") + pass + opcional voice_model_id / thinking_style
        │
        ▼  POST /api/v1/auth/register  (o POST /api/v1/auth/login)
    Backend cifra contraseña (AES-256-GCM enc:v1:), crea/valida en uax.users
    y devuelve { token (uax1...), expiresAt, user (v_usuarios_resumen) }.
    Si ya tenía Aula conectada -> el backend precalienta cursos y radar en RAM.
        │
        ▼  App guarda token + user en Preferences / UAX_CacheDB

[2] CAPTURA DE COOKIES INICIAL EN SEGUNDO PLANO (erp-webview.ts & moodle-webview.ts)
    2A. WebView nativo de ERP entra con código+pass -> captura PHPSESSID (+ cookieHeader).
        App envía POST /api/v1/auth/connect/erp { cookie, user: codigo, pass } + Bearer token.
        Backend:
          - Valida sesión contra erp.uandina.edu.pe.
          - Extrae datos generales (_ReportesporAlumno -> _InterfazReportexAlumno).
          - Descarga foto del alumno, la convierte a WebP 512x512 (q82), sube a bucket uax/avatars/{codigo}.webp.
          - Cifra PHPSESSID + user + pass en uax.plataforma_conexiones (permite relogin silencioso futuro).
          - Verifica coincidencia de identidad (código + nombre_key) y calcula etapa_registro.

    2B. WebView nativo de Aula Virtual (Google OAuth) -> captura MoodleSessionAVPregrado.
        App envía POST /api/v1/auth/connect/aula { cookie: moodleSession, mode: "unlimited" } + Bearer token.
        Backend:
          - Localiza el nodo correcto en el balanceador Oracle (X-Oracle-BMC-LBS-Route).
          - Verifica tabla de tokens (/user/managetoken.php); si tiene caducidad, resetea a ILIMITADO.
          - Lee el QR de /user/profile.php (#qrcode) con pngjs+jsQR -> canjea en tool_mobile_get_tokens_for_qr_login.
          - Obtiene credenciales PERMANENTES: wstoken + privatetoken + web_session (cookie + LBS + sesskey).
          - Cifra y guarda todo en uax.plataforma_conexiones y fusiona perfil en uax.user_info.
          - Dispara precalentamiento de `/aula/cursos` y `/aula/radar` en RAM.
          - **Keep-Alive "Ping de Vida" deslizante** cada **5 min** (ventana base de **30 min** ampliable **+20 min** ante cada actividad del usuario) mantiene vivas las cookies vigentes tanto del **ERP** como del **Aula Virtual** (`core_session_touch`) sin generar nuevas cookies ni quemar el límite de 6 min de `autologin.php`.

    (Alternativa 1 sola llamada: POST /api/v1/auth/onboarding con erp + aula + voice_model_id + thinking_style)

[3] PRECARGA ULTRA-COMPRIMIDA DE VOCES EN 1 SOLA PETICIÓN (tts/index.ts)
    App llama POST /api/v1/voces/pack (con Bearer token, sin body o indicando cursos/voiceId).
    Backend:
      - Toma el voice_model_id del usuario (ej. "kumanta") y si no se pasan cursos,
        lee automáticamente sus cursos activos desde Aula Virtual.
      - Asegura todas las piezas en Ogg Opus mono 24kbps (9 piezas fijas + cursos).
      - Si aparece un curso nuevo sin audio, llama a https://voz.skrifna.uk/models/tts (modelo Eco),
        optimiza MP3 + recorta balbuceos con FFmpeg + convierte a Opus 24k y sube a Storage uax.
      - Devuelve TODAS las pistas codificadas en base64 dentro de 1 solo JSON gzip (`piezasFijas[]` + `cursos[]` + `salones[]` auto-detectados del horario, en caché caliente en milisegundos).
    App guarda cada pista en IndexedDB/Filesystem offline y ensambla frases al instante:
      [frase_sistema:en_15_min] o [horario_bloque:07_09] + [curso:<cursoKey>] + [salon:<salonKey>]

[4] CARGA DIARIA DE LA APP (panel.astro, horario.astro, notas.astro, asistencia.astro, cursos.astro, tareas.astro, encuestas.astro)
    Al abrir la app, en paralelo con Bearer token:
      - GET /api/v1/aula/radar              -> Tareas clasificadas por urgencia (1.1s frío / 0ms caché)
      - GET /api/v1/aula/cursos             -> Cursos activos con progreso (629ms frío / 0ms caché)
      - GET /api/v1/erp/schedule            -> Horario semanal (clases + laboratorios)
      - GET /api/v1/aula/general?kind=notifications -> Avisos no leídos (~105ms)
    La app nunca vuelve a necesitar relogueo manual del usuario en WebView salvo revocación extrema.
```

---

## 3. Mapa Detallado de Todas las Rutas

### A. Sistema y Salud (`/`, `/health`, `/api/v1/health`)

#### `GET /`
- **Auth**: Pública.
- **Para qué sirve**: Índice rápido del servicio, versión de runtime (`bun`), schema DB (`uax`), bucket (`uax`) y prefijos de endpoints.
- **Respuesta `200`**:
```json
{
  "ok": true,
  "service": "uax-backend",
  "runtime": "bun",
  "schema": "uax",
  "bucket": "uax",
  "endpoints": {
    "health": "/health",
    "apiHealth": "/api/v1/health",
    "auth": "/api/v1/auth",
    "erp": "/api/v1/erp",
    "aula": "/api/v1/aula",
    "voces": "/api/v1/voces",
    "vocesPack": "/api/v1/voces/pack",
    "storage": "/api/v1/storage"
  }
}
```

#### `GET /health` y `GET /api/v1/health`
- **Auth**: Pública.
- **Qué valida**: Prueba conexión activa a PostgreSQL (`SELECT NOW()` + tablas del schema `uax`), existencia del bucket `uax` en Supabase Storage, estado del scheduler Keep-Alive y estadísticas de caché (`FastCache`) y optimizador WebP (`sharp`).
- **Respuesta `200`** (`503` si DB o Storage fallan):
```json
{
  "ok": true,
  "service": "uax-backend",
  "schema": "uax",
  "bucket": "uax",
  "timestamp": "2026-12-08T16:00:00.000Z",
  "db": { "ok": true, "schema": "uax", "schemaExists": true, "tables": ["..."], "serverTime": "..." },
  "storage": { "ok": true, "defaultBucket": "uax", "bucketExists": true, "bucketsCount": 1 },
  "keepAlive": { "enabled": true, "running": true, "intervalMs": 1080000, "activeWindowMs": 5400000, "lastRunAt": null },
  "cache": { "entries": 0, "hits": 0, "staleHits": 0, "misses": 0, "inflightCoalesced": 0, "inflightActive": 0 },
  "optimizer": { "imagesProcessed": 0, "averageSavingsPercent": 0 }
}
```

---

### B. Autenticación, Identidad y Preferencias (`/api/v1/auth/*`)

#### `POST /api/v1/auth/register`
- **Auth**: Pública.
- **Para qué sirve**: Crea o actualiza la cuenta del estudiante en `uax.users` (Etapa 1) al completar el formulario inicial (`ingresar.astro`).
- **Body (JSON)** (validado con Zod):
  - `codigo`: `string` (3–40 chars, se normaliza a minúsculas, ej. `"024120200k"`)
  - `pass`: `string` (4–200 chars, se cifra con AES-256-GCM `enc:v1:...`)
  - `voice_model_id` *(opcional)*: `"kumanta" | "ultron" | "comic" | "rubi"` (default `"kumanta"`)
  - `thinking_style` *(opcional)*: `string` (max 40 chars, default `"analitico"`)
- **Qué hace**: `upsertUser()` en `uax.users`, firma token Bearer (`uax1...` TTL 90 días), consulta `uax.v_usuarios_resumen`, y si el usuario ya tenía Aula activa dispara `prewarmUserAula()` en segundo plano.
- **Respuesta `201`**: `{ ok: true, token: "uax1...", expiresAt: "...", user: { id_user, codigo, etapa_registro, identidad_verificada, voice_model_id, thinking_style, erp_estado, aula_estado, plataformas_completas, ... } }`.

#### `POST /api/v1/auth/login`
- **Auth**: Pública.
- **Para qué sirve**: Inicia sesión de una cuenta existente en otro dispositivo o tras cerrar sesión (`login.astro`).
- **Body (JSON)**: `{ codigo: string (min 3), pass: string (min 1) }`.
- **Qué hace**: Descifra contraseña guardada y compara en tiempo constante (`timingSafeEqual`). Emite nuevo `token` Bearer y precalienta Aula en background si está conectada.
- **Respuesta `200`**: `{ ok: true, token, expiresAt, user }`. **Error `401`**: Código/contraseña inválidos o usuario inactivo.

#### `GET /api/v1/auth/me`
- **Auth**: `Bearer Token`.
- **Para qué sirve**: Cargar perfil unificado completo al abrir la app (`perfil.astro`, `panel.astro`), ver estado de ERP/Aula (`activo`/`expirado`), avatar WebP, promedio PPAE/PSA e identidad verificada.
- **Respuesta `200`**: `{ ok: true, user: { ...v_usuarios_resumen, plan_estudio, condicion, ultimo_semestre, creditos, grupo_version, modalidad, semestre_seleccionado, datos_extra }, cache: { ... } }`.

#### `PATCH /api/v1/auth/preferencias`
- **Auth**: `Bearer Token`.
- **Para qué sirve**: Guardar elección de voz IA o estilo de razonamiento (`configuracion.astro`, `bienvenida.astro`, `asistente-ia.astro`).
- **Body (JSON)**: `{ voice_model_id?: string, thinking_style?: string }`.
- **Qué hace**: Valida que `voice_model_id` exista y esté `activo = TRUE` en `uax.modelos_voz`; actualiza `uax.users` y si `etapa_registro = 3` lo promueve a `4` (onboarding completo). Invalida caché `user:voice:<idUser>`.
- **Respuesta `200`**: `{ ok: true, user: { id, codigo, etapa_registro, voice_model_id, thinking_style, ... } }`.

#### `POST /api/v1/auth/connect/erp`
- **Auth**: `Bearer Token`.
- **Para qué sirve**: Vincular ERP UAC justo después de que `erp-webview.ts` termine el login y capture `PHPSESSID` (o enviando `user` + `pass` directo).
- **Body (JSON)** *(enviar `cookie`, o bien `user` + `pass`; recomendado enviar `cookie` + `user` + `pass` para habilitar auto-relogin)*:
  - `cookie?`: `string` (`"PHPSESSID=..."` o el valor puro de `PHPSESSID`)
  - `user?`: `string` (código universitario)
  - `pass?`: `string` (contraseña institucional — se cifra en `platform_pass` para relogin silencioso si caduca `PHPSESSID`)
- **Qué hace**:
  1. Valida o autentica contra `https://erp.uandina.edu.pe/index.php`.
  2. Extrae ficha completa de Datos Generales y descarga foto del estudiante.
  3. Convierte la foto a **WebP 512×512 (q82)** con `sharp` y la sube a `uax/avatars/{codigo}.webp`.
  4. Comprueba que `d.codigo` coincida con el usuario autenticado (si no -> **HTTP `409`**).
  5. Guarda en `uax.plataforma_conexiones` (`plataforma='erp'`) y `uax.user_info`, y recalcula `etapa_registro` + `identidad_verificada`.
- **Respuesta `200`**: `{ ok: true, erpCodigo, datos: { alumno, nombres, apellidos, codigo, correo, telefono, direccion, sede, escuela, ciclo, promedio_ppae, promedio_psa, ... }, imagenUrl, stage, user }`.

#### `POST /api/v1/auth/connect/aula`
- **Auth**: `Bearer Token`.
- **Para qué sirve**: Transformar la cookie temporal capturada por `moodle-webview.ts` (`MoodleSessionAVPregrado`) en **credenciales permanentes ilimitadas** (`wstoken` + `privatetoken`).
- **Body (JSON)**: `{ cookie: string (min 8), mode?: "unlimited" | "keep" (default "unlimited") }`.
- **Qué hace**:
  1. Encuentra el nodo exacto en el balanceador Oracle (`X-Oracle-BMC-LBS-Route`).
  2. Si `mode === "unlimited"` y el token actual de Moodle Mobile caduca, resetea el token en `/user/managetoken.php`.
  3. Lee el PNG base64 de `#qrcode` en `/user/profile.php`, lo decodifica con `pngjs` + `jsqr`, y lo canjea en `tool_mobile_get_tokens_for_qr_login`.
  4. Guarda `wstoken`, `privatetoken`, `moodle_userid` y `web_session` en `uax.plataforma_conexiones` (`plataforma='aula'`).
  5. Compara identidad con el usuario autenticado (`409` si pertenece a otro código) y dispara `prewarmUserAula(idUser)`.
- **Respuesta `200`**: `{ ok: true, moodle_userid, token_name, valid_until, is_unlimited, profile, stage, user }`.

#### `POST /api/v1/auth/onboarding`
- **Auth**: `Bearer Token`.
- **Para qué sirve**: Atajo todo-en-uno para enviar en un solo POST las cookies capturadas de ERP y Aula Virtual + preferencias de voz/estilo al terminar la pantalla de bienvenida.
- **Body (JSON)**: `{ erp_cookie?, erp_user?, erp_pass?, aula_cookie?, aula_mode?, voice_model_id?, thinking_style? }`.
- **Respuesta `200`**: `{ ok: true, results: { erp?, aula?, preferencias? }, user }`.

---

### C. Banco de Voces y Paquete Ultra-Comprimido (`/api/v1/voces/*`)

> **Regla de oro TTS**: La app debe consumir siempre el banco/paquete de este backend (`/api/v1/voces/pack`). Nunca usar Microsoft TTS ni `edge-tts`, ni el formato antiguo `{ u, m }`. El backend usa `POST https://voz.skrifna.uk/models/tts` con `{ v, msg }` (`Eco`), limpieza con FFmpeg y transcodificación **Ogg Opus mono 24 kbps**.

#### `POST /api/v1/voces/pack` *(Principal para la App)*
- **Auth**: `Bearer Token`.
- **Para qué sirve**: Descargar en **UNA sola petición HTTP gzip** todo el paquete de audios del usuario listo para cachear offline en el celular (~128 KB total para 15 clips en Opus).
- **Body (JSON)** *(todos opcionales; si mandas `{}` resuelve todo automáticamente según tu usuario)*:
  - `voiceId?`: `"kumanta" | "ultron" | "comic" | "rubi"` (si se omite, lee `voice_model_id` del usuario en DB)
  - `cursos?`: `Array<{ nombre: string, moodleCourseId?: string, docente?: string, textoLocucion?: string }>` (si se omite o está vacío, el servidor consulta automáticamente los cursos activos del Aula Virtual del estudiante)
  - `salones?`: `string[]` (si se omite, autodetecta automáticamente los salones del horario ERP del usuario, ej. `["A-201", "A-302", "A-303", "C-104", "C-109"]`)
  - `incluirPiezasFijas?`: `boolean` (default `true` -> incluye los 7 bloques `07_09..20_22` y 2 frases `siguiente_clase`, `en_15_min`)
  - `incluirSalones?`: `boolean` (default `true` -> incluye clips de salones de pabellones `A`, `B`, `C`)
  - `generarFaltantes?`: `boolean` (default `true` -> si un curso o salón nuevo no tiene voz todavía, la sintetiza con `voz.skrifna.uk`, recorta balbuceos, convierte a Opus y la guarda para todos)
  - `formato?`: `"opus" | "mp3"` (default `"opus"`)
  - `inline?`: `boolean` (default `true` -> incrusta `audioBase64` dentro del JSON para evitar 15 descargas HTTP extra; `false` devuelve solo URLs públicas)
- **Rendimiento real**: Frío ~3 s (descarga/ensambla), **Caché caliente: 4 ms**, peso en red ~**128.8 KB gzip**.
- **Respuesta `200`**:
```json
{
  "ok": true,
  "voiceId": "kumanta",
  "formato": "opus",
  "mimeType": "audio/ogg; codecs=opus",
  "inline": true,
  "totalClips": 20,
  "totalAudioBytes": 160000,
  "recienGenerados": 0,
  "cacheHit": true,
  "durationMs": 4,
  "piezasFijas": [
    {
      "categoria": "horario_bloque",
      "clave": "07_09",
      "texto": "Te recuerdo que tienes clases de siete a nueve de la mañana.",
      "durationMs": 3650,
      "url": "https://storage-sp.skrifna.uk/storage/v1/object/public/uax/voces/kumanta/opus/horarios/07_09.ogg",
      "sizeBytes": 11020,
      "audioBase64": "T2dnUwAC..."
    }
  ],
  "cursos": [
    {
      "cursoKey": "calculo_ii",
      "moodleCourseId": "12345",
      "nombreOficial": "Cálculo II",
      "texto": "La clase es de Cálculo dos.",
      "url": "https://storage-sp.skrifna.uk/storage/v1/object/public/uax/voces/kumanta/opus/cursos/calculo_ii.ogg",
      "durationMs": 1720,
      "sizeBytes": 5400,
      "generatedNow": false,
      "audioBase64": "T2dnUwAC..."
    }
  ],
  "salones": [
    {
      "salonKey": "a_303",
      "salonLabel": "A-303",
      "pabellon": "A",
      "numero": "303",
      "texto": "En el aula A, trescientos tres.",
      "url": "https://storage-sp.skrifna.uk/storage/v1/object/public/uax/voces/kumanta/opus/salones/a_303.ogg",
      "durationMs": 1886,
      "sizeBytes": 5951,
      "generatedNow": false,
      "audioBase64": "T2dnUwAC..."
    }
  ]
}
```

#### Rutas auxiliares de Voces (Públicas / Sin Bearer Token)
- `GET /api/v1/voces`: Lista los 4 modelos activos en `uax.modelos_voz` (`kumanta`, `ultron`, `comic`, `rubi`).
- `GET /api/v1/voces/:voiceId/piezas`: Lista las 9 piezas fijas de una voz (`audio_url` MP3 + `opus_url`).
- `GET /api/v1/voces/:voiceId/cursos`: Lista los cursos cacheados para esa voz (`uax.voz_audios_cursos` + `uax.catalogo_cursos`).
- `GET /api/v1/voces/:voiceId/salones`: Lista los salones cacheados para esa voz en `uax.voz_audios_salones` (`salon_key`, `salon_label`, `pabellon`, `numero`, `audio_url`, `opus_url`, `opus_size_bytes`).
- `POST /api/v1/voces/precargar`: Versión sin usuario para manifiestos por URL (`{ voiceId, cursos, incluirPiezasFijas, generarFaltantes }`).
- `GET /api/v1/voces/:voiceId/ensamblar?frase=en_15_min&bloque=07_09&curso=calculo_ii&salon=A-303`: Devuelve las partes ordenadas (`parts[]` con roles `frase | horario | curso | salon`) listas para reproducir secuencialmente sin lag.
- `POST /api/v1/voces/cursos/asegurar`: Crea/resuelve un curso en el catálogo y genera su audio MP3+Opus (`{ voiceId, nombreCurso, moodleCourseId?, docenteRef?, textoLocucion?, force? }`).

---

### D. Aula Virtual — Moodle Híbrido Ultra-Rápido (`/api/v1/aula/*`)

Todas las rutas `/api/v1/aula/*` requieren **`Authorization: Bearer <token>`**.  
El motor opera **WS-First** (Moodle Mobile REST con `wstoken` permanente) y cae transparentemente a **Web Paralelo** (sesión mantenida viva por Keep-Alive o re-emitida con `autologin.php` si expiró).

#### `GET /api/v1/aula/cursos`
- **Query**: `?refresh=1` *(fuerza saltar caché TTL 120s)*.
- **Qué hace**: Ejecuta en modo **WS-First** (`core_enrol_get_users_courses`, `core_course_get_enrolled_courses_by_timeline_classification`, `mod_assign_get_assignments`, `core_enrol_get_enrolled_users` y `gradereport_user_get_grade_items` en paralelo) para devolver datos purificados: nombre limpio del curso, sigla real (`MAT005`, `SIS088`), docente real del curso y progreso real calculado desde entregas calificadas (`assignments`) o calendario académico.
- **Respuesta `200`**: `{ ok: true, source: "ws-fast"|"web", cacheHit, warnings: [], courses: [{ id, name ("Cálculo II"), raw_name, shortname ("MAT005"), moodle_shortname, course_code, section, cycle, campus, period, teacher ("Wilber Sonco Candia"), teacher_raw, teacher_email, participants_count, url, progress (0..100), progress_source ("assignments"|"moodle"|"calendar"|"none"), assignments_total, assignments_graded, classification: "inprogress"|"past"|"future"|"unknown", startdate, enddate, image }] }`.

#### `GET /api/v1/aula/radar` *(Corazón de notificaciones y `tareas.astro` / `panel.astro`)*
- **Query**:
  - `refresh=1` *(opcional, salta caché TTL 120s / SWR 15m)*
  - `courseId=<id>` *(opcional, escanea únicamente las entregas del curso especificado en ~250ms)*
  - `includePast=1` *(opcional, por defecto `0`: escanea cursos `inprogress` y evita tareas vencidas >45 días para máxima velocidad)*
  - `concurrency=16` *(opcional, 6..24, default `16`)*
- **Qué hace**:
  1. En modo `ws-fast`: reutiliza cursos cacheados + pide `core_calendar_get_action_events_by_timesort` en paralelo, ejecuta **1 sola llamada** `mod_assign_get_assignments` con todos los `courseids` (o solo `courseId`), consulta `mod_assign_get_submission_status` en pool concurrente 16x, adjunta portadas Pinterest en **0 ms** desde RAM y calienta portadas faltantes en segundo plano sin bloquear la respuesta.
  2. Si Moodle Web Services está restringido, cambia automáticamente a modo `web-parallel`: carga `/course/view.php` + fragmentos AJAX `course_overview` en paralelo, omite tareas ya confirmadas como `"Enviado para calificar"`, y consulta solo las pendientes.
- **Rendimiento**: Frío ~1.12 s para 6 cursos / 46 tareas | Caché 0 ms.
- **Respuesta `200`**:
```json
{
  "ok": true,
  "cacheHit": false,
  "course_count": 6,
  "checked_at": 1796746300,
  "duration_ms": 1123,
  "counts": { "ready": 3, "draft": 0, "closed_overdue": 26, "unknown": 3, "closed_other": 0, "submitted": 14 },
  "telemetry": { "mode": "ws-fast", "api_calls": 42, "courses_scanned": 6, "assignments_total": 46 },
  "upcoming_events": [ ... ],
  "items": [
    {
      "course_id": 1234,
      "course": "Cálculo II",
      "activity_id": 9988,
      "assign_id": 442,
      "title": "Práctica 4",
      "url": "https://campus.uandina.edu.pe/mod/assign/view.php?id=9988",
      "state": "ready",
      "urgency": "critica",
      "status": "Disponible para entregar",
      "due": "11-dic, 9:00 a.m.",
      "due_12h": "11-dic, 9:00 a.m.",
      "due_timestamp": 1796878740,
      "remaining_seconds": 54000,
      "delivery_label": "No entregado",
      "can_submit": true,
      "can_edit_submission": true,
      "intro": "Resumen de instrucciones...",
      "cover_image": "https://storage-sp.skrifna.uk/storage/v1/object/public/uax/covers/...",
      "grade": null,
      "files_submitted": [],
      "source": "ws-fast"
    }
  ],
  "errors": []
}
```
  - `can_submit` es **`false`** cuando `state === "submitted"` (aunque Moodle permita editar entrega, nunca aparece como pendiente por entregar).
  - `delivery_label`: `"Calificado" | "Entregado" | "Borrador" | "No entregado" | "Vencido (sin entrega)" | "Cerrado" | "Por verificar"`.
  - `cover_image`: portada obtenida vía Pinterest (`BaseSearchResource`), optimizada a WebP y cacheada permanentemente en PostgreSQL (`uax.pinterest_covers`) y Storage `uax/covers/`. También disponible bajo demanda en `GET /api/v1/aula/cover?title=...&course=...`.
  - Valores de `state`: `ready` (abierta), `draft` (borrador), `submitted` (enviada/calificada), `closed_overdue` (vencida sin entrega), `closed_other`, `unknown`.
  - Valores de `urgency`: `critica` (<24h o venciendo hoy), `alta` (<72h), `media` (<7d), `normal`, `entregada`, `cerrada`.

#### Detalle por Curso (`/api/v1/aula/curso/:courseId/*`)
- **Política Estático vs Dinámico**: La app (`[app uax]`) consulta siempre **en vivo (`networkFirst: true` + `?refresh=1`)** los módulos dinámicos (`radar`, `structure`, `grades`, `activity`, `actividades`, notas y asistencia ERP) mientras haya red, recurriendo al respaldo IndexedDB únicamente sin conexión. Los datos estáticos (`cursos`, `schedule`, `profile`, `study-plan`, `participants`, packs de voz) permanecen cacheados (`24h` + SWR).
- `GET /api/v1/aula/curso/:courseId/structure?refresh=1`: **WS-First** (`core_course_get_contents` sin esperar `getAulaCourses`, con fallback web). Fusiona subsecciones (`mod_subsection` de Moodle 4.5), conserva `GENERALIDADES` y devuelve cada sección con `activities[]` y `modules[]`. Responde ~110–180 ms en vivo.
- `GET /api/v1/aula/curso/:courseId/overview?modnames=assign,quiz`: Fragmentos dinámicos `core_get_fragment` (`course_overview`) por tipo de módulo (`assign`, `quiz`, `forum`, `resource`, etc.).
- `GET /api/v1/aula/curso/:courseId/participants?page=0`: **WS-First** (`core_enrol_get_enrolled_users` con fallback HTML). Devuelve `{ ok, source, total, teachers[], students[], participants[], pages, tables }`.
- `GET /api/v1/aula/curso/:courseId/grades?refresh=1`: Libreta de calificaciones del curso en vivo (WS `gradereport_user_get_grade_items` primero, fallback HTML). Devuelve `items[]` normalizados.
- `GET /api/v1/aula/curso/:courseId/competencies`: Competencias del curso (`/admin/tool/lp/coursecompetencies.php`).
- `GET /api/v1/aula/curso/:courseId/activity?id=<CMID>&refresh=1`: **WS-First** (`mod_assign_get_assignments` + `mod_assign_get_submission_status` + `core_course_get_contents` con respaldo web). Devuelve instrucciones, adjuntos guía, archivos enviados, estado de entrega, `moodle_actions` (`Agregar entrega` | `Editar entrega` + `Borrar entrega`), límites (`maxfiles`, `maxbytes`, `filetypes`) y flags `can_edit` / `can_remove` sin consumir sesión web ni provocar lockouts de autologin. Nota: los `quiz` devuelven enlace oficial por seguridad.

#### Flujo de Entregas, Edición y Anulación en Moodle (WS-First + 2 Pasos con Ticket)
1. **`GET /api/v1/aula/curso/:courseId/assignment?id=<CMID>`**:
   - Opera **WS-First** (`mod_assign_get_assignments` + `mod_assign_get_submission_status`, con fallback web `action=editsubmission`), lee límites reales (`maxbytes`, `maxfiles`, `filetypes`), archivos actualmente subidos (`existing_files[]`, `existing_names[]`) y emite `{ ticket, mode: "ws"|"web", maxbytes, maxfiles, batchmax: 5, filecount, existing_names, existing_files, filetypes, original }` (expira en 10 min).
2. **`POST /api/v1/aula/curso/:courseId/assignment?id=<CMID>`**:
   - **Body**: `{ ticket: string, files?: [{ name: string, data: "<base64>", mime?: string }], remove_files?: string[] }` (requiere al menos un archivo nuevo o uno en `remove_files`; conserva automáticamente los archivos ya subidos que no estén en `remove_files`, valida tipos permitidos por `filetypes`, verifica firma `%PDF-` en `.pdf` y valida el total respecto a `maxfiles`).
   - **Qué hace**: En modo WS reserva `core_files_get_unused_draft_itemid`, re-carga los archivos existentes conservados, sube los archivos nuevos a `/webservice/upload.php`, guarda con `mod_assign_save_submission` y verifica con `mod_assign_get_submission_status` (con respaldo web `repository_ajax.php` + `savesubmission`); luego invalida cachés `activity`, `overview`, `radar` y `radar:v2`.
   - **Respuesta**: `{ ok: true, verified: true, status: "Enviado para calificar", files: [...], added: [...], removed: [...], kept: [...], original }`.
3. **Anular / borrar toda la entrega (`Borrar entrega`)**:
   - `GET /api/v1/aula/curso/:courseId/assignment/remove?id=<CMID>` -> **WS-First**, devuelve `{ ticket, files, original }`.
   - `POST /api/v1/aula/curso/:courseId/assignment/remove?id=<CMID>` con `{ ticket }` -> ejecuta `mod_assign_remove_submission` (con respaldo web `removesubmission`), verifica estado vacío e invalida cachés para subir desde cero.

#### Reopen Watcher (Vigilancia automática si reabren tarea vencida)
- `GET /api/v1/aula/watch`: Lista las vigilancias activas del usuario (intervalo `12s`, TTL `12h`, máximo `3` simultáneas).
- `POST /api/v1/aula/watch`: Programa envío automático cuando una tarea `closed_overdue` vuelva a habilitar botón de entrega.
  - **Body**: `{ course_id: number, activity_id: number, files: [{ name: string, data: string }], confirmed: true }`.
  - Requiere que `/api/v1/aula/radar` previo muestre la tarea como `closed_overdue`.
- `DELETE /api/v1/aula/watch/:watchId`: Cancela la vigilancia antes del envío.

#### Vistas Generales, Archivos, Autologin Web y Sesión
- `GET /api/v1/aula/general?kind=calendar|grades|notifications|messages`:
  - `calendar`: próximos eventos (`~152 ms`)
  - `notifications`: notificaciones con `unreadcount` (`~105 ms`)
  - `grades`: promedio general por cursos
  - `messages`: conversaciones y mensajes sin leer
- `GET /api/v1/aula/file?url=<URL_CAMPUS>`: Descarga segura **exclusivamente** desde `https://campus.uandina.edu.pe/pluginfile.php/...` (usa primero `webservice/pluginfile.php?token=wstoken` y cae a cookie web). Devuelve stream binario con `Content-Disposition: attachment`.
- `POST /api/v1/aula/autologin` *(body opcional `{ urltogo }`)*: Devuelve `{ ok: true, autologinUrl }` para abrir Moodle en navegador/WebView ya logueado, o **HTTP `429`** con `{ ok: false, waitSeconds }` si rige el enfriamiento de 6 minutos.
- `POST /api/v1/aula/session/ping` *(body opcional `{ allowAutoMint: true }`)*: Ejecuta el Ping de Vida (`core_session_touch`) bajo demanda; si caducó y `allowAutoMint=true`, renueva la cookie con `autologin.php`.
- `POST /api/v1/aula/refresh`: Borra toda la caché de Aula del usuario en RAM.

---

### E. ERP Universitario y Encuestas Automatizadas (`/api/v1/erp/*`)

Todas las rutas `/api/v1/erp/*` requieren **`Authorization: Bearer <token>`**.  
Si la `PHPSESSID` guardada expiró, `ensureActiveErpSession()` realiza **relogin automático transparente** usando las credenciales ERP cifradas en DB antes de fallar.

- `GET /api/v1/erp/profile?refresh=1`: Datos personales/académicos en vivo, lista de `semesters[]`, `selected_semester`, y catálogo `reports[]` disponibles.
- `GET /api/v1/erp/report?kind=<KIND>&semester=<SEM>&refresh=1`: Ejecuta cualquiera de los **15 reportes dinámicos** (caché 5 min / SWR 10 min):
  - **Estructurados (purificados, horas en 12h AM/PM y aulas cortas)**:
    - `schedule` -> añade `classes[]` (`day, start ("7:00 a.m."), end ("9:00 a.m."), start_24, end_24, time_range, type: "Clase"|"Laboratorio", course, course_raw, course_code, section, teacher, teacher_raw, room ("A-303"), room_raw, pabellon, salon_key, school`)
    - `grades` -> añade `courses[]` (`code, name, name_raw, credits, contributions: [{ pa, average } x3], formula, final, shift, section, teacher, teacher_raw`)
    - `attendance` -> añade `courses[]` (`code, name, name_raw, section, teacher, teacher_raw, classes, absences, justified, present, late`)
    - `study_plan` -> añade `cycles[]` (`cycle, courses[]`)
  - **Tablas + texto** (`enrolled`, `grade_sheet`, `missing`, `offered`, `history_dsa`, `history_plan`, `convalidations`, `homologated`, `class_sessions`, `schedule_horizontal`, `general_schedules`).
- **Atajos directos**:
  - `GET /api/v1/erp/schedule?semester=&refresh=1`
  - `GET /api/v1/erp/grades?semester=&refresh=1`
  - `GET /api/v1/erp/attendance?semester=&refresh=1`
  - `GET /api/v1/erp/study-plan?semester=&refresh=1`
- `GET /api/v1/erp/complete?semester=&kinds=&refresh=1`: Trae en **paralelo (pool 4x)** los reportes principales (`schedule, grades, attendance, study_plan, enrolled` o los indicados en `kinds=`). En pruebas reales obtuvo los 5 reportes de `2026-2` con `errors: {}` en ~4.0 s (0 ms en caché).
- `POST /api/v1/erp/refresh`: Limpia caché ERP del usuario.

#### Flujo Automatizado de Encuestas ERP (3 pasos con Sala Temporal TTL 10 min)
1. **`GET /api/v1/erp/encuestas`**: Lista encuestas pendientes (`nro, semestre, evaluado, nombre, estado, id_encuesta, id_poblacion, modo`). (~253 ms).
2. **`POST /api/v1/erp/encuestas/:nro/sala`**: Abre la encuesta seleccionada, obtiene las preguntas/secciones, optimiza la foto del docente evaluado a WebP base64 (`data:image/webp;base64,...`) y crea una sala privada en RAM vinculada al `idUser` (expira en 10 min).
   - **Respuesta `200`**: `{ ok: true, sala_id, total_preguntas, informacion_general: { encuestado, titulo, descripcion, semestre, imagen_base64 } }`.
3. **`GET /api/v1/erp/encuestas/sala/:salaId?version=1|2|3`**:
   - `version=1` (**Manual**): devuelve `secciones[]` con sus preguntas y `opciones[]`.
   - `version=2` (**Aleatoria**) o `version=3` (**Máxima Nota**): preselecciona respuestas y devuelve `respuestas_sugeridas: [{ idOpt, value, comm }]` listas para revisar antes de enviar.
4. **`POST /api/v1/erp/encuestas/sala/:salaId/enviar`**:
   - **Body**: `{ respuestas: [{ idOpt, value, comm?: string }] }`.
   - **Qué hace**: Formatea `idOpt^value^comm~`, envía `xajax=_interfazEcsMisEncuestasGrabar` al ERP, destruye `salaId` para evitar envíos duplicados y devuelve confirmación de la universidad.

---

### F. Actividades y Apuntes Sincronizados (`/api/v1/actividades/*`)

Todas las rutas requieren **`Authorization: Bearer <token>`**. Persisten actividades personales, recordatorios y apuntes del portafolio en `uax.user_activities` con clave idempotente opcional `client_id`.
- `GET /api/v1/actividades?kind=actividad|apunte|recordatorio&refresh=1`: Lista elementos sincronizados del usuario (`?refresh=1` salta caché RAM; SWR por defecto).
- `POST /api/v1/actividades`: `{ client_id?, course_id?, course_name?, kind?, title, description?, due_label?, time_range?, modality?, accent?, completed? }` -> upsert idempotente (`201`).
- `PATCH /api/v1/actividades/:id`: Actualiza `completed`, `title`, `description`, `due_label`, `time_range`.
- `DELETE /api/v1/actividades/:id`: Elimina elemento del usuario.

---

### G. Servidor MCP Personal (`/api/v1/mcp/*` & Puerto Dedicado `8654` -> `https://vozia.skrifna.uk`)

Convierte al backend UAX en un **Servidor MCP (Model Context Protocol — Streamable HTTP JSON-RPC 2.0)** aislado en `src/mcp/` con tokens persistidos en PostgreSQL (`uax.mcp_tokens`).

- **Despliegue en puerto dedicado (`MCP_PORT=8654`, `MCP_PUBLIC_URL=https://vozia.skrifna.uk`)**:
  - `BACKEND/src/index.ts` levanta un segundo servidor `Bun.serve` en `http://0.0.0.0:8654` (`mcpStandaloneApp`) compartiendo el mismo proceso, cachés en RAM, pool PostgreSQL y Keep-Alive.
  - Endpoints directos en `https://vozia.skrifna.uk`:
    - `GET /` y `GET /health`: Estado JSON del servidor MCP dedicado (`service: "uax-mcp"`, `port: 8654`).
    - `POST|GET|DELETE /mcp/:codigo/:token` (y trailing slash `/`): Endpoint principal Streamable HTTP para Claude / ChatGPT / Cursor.
    - `POST|GET|DELETE /:codigo/:token`: Alias directo en raíz por si se omite el prefijo `/mcp`.
  - Respaldo vía proxy en `https://mine-pc.skrifna.uk/mcp/:codigo/:token` (vía `[servidor de actualizacion]\server.mjs` en puerto `25565`).
- **Administración desde la app (`[app uax]` -> `Configuración -> Conexión MCP Personal`)** *(requiere `Authorization: Bearer <token>`)*:
  - `GET /api/v1/mcp/connection`: Consulta si existe una conexión activa, estadísticas (`calls_count`, `last_used_at`) y devuelve `{ ok, active, codigo, token, path: "/mcp/<user>/<token>", url: "https://vozia.skrifna.uk/mcp/<user>/<token>", fallback_url, mcpConfig }`.
  - `POST /api/v1/mcp/connection` *(body `{ rotate?: boolean, label?: string }`)*: Crea el token `uax_mcp_...` (o rota si `rotate: true`).
  - `DELETE /api/v1/mcp/connection`: Revoca inmediatamente el acceso MCP del usuario.
- **Endpoint MCP para clientes externos (Claude, ChatGPT, Cursor, Antigravity — seleccionar autenticación *"Sin inicio de sesión"*)**:
  - `POST /mcp/:codigo/:token` *(Streamable HTTP JSON-RPC 2.0)*: Soporta `initialize`, `notifications/initialized`, `ping`, `prompts/list`, `logging/setLevel`, `tools/list`, `tools/call`, `resources/list`, `resources/read` (`uax://profile`, `uax://tasks/pending`). Respuestas con cabeceras `Mcp-Session-Id` y `MCP-Protocol-Version` (JSON o SSE según cabecera `Accept`).
  - `GET /mcp/:codigo/:token`: Devuelve estado JSON o stream SSE (`Accept: text/event-stream`).
  - **9 Herramientas MCP expuestas** *(con `annotations` estándar MCP: `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`)*:
    1. `get_student_profile`: Nombre completo, código, DNI, escuela, sede, ciclo, promedios (ideal para carátulas e informes).
    2. `get_pending_tasks`: Tareas recientes y pendientes **en vivo** (vencen hoy, próximas y borradores, con curso/docente/urgencia).
    3. `get_courses`: Lista de cursos matriculados con docente, email y progreso.
    4. `get_course_details`: Secciones/actividades en vivo + docente + compañeros + notas opcionales de un curso.
    5. `get_course_classmates`: Busca compañeros por nombre/grupo con nombre completo oficial y correo (para trabajos grupales).
    6. `get_task_details`: Instrucciones completas, fechas, adjuntos guía, archivos ya enviados y límites de entrega.
    7. `get_schedule`: Horario semanal en 12h (filtrable por día).
    8. `submit_or_update_task`: Sube archivos nuevos (`base64` o `text_content`) y/o quita/reemplaza archivos existentes en Moodle (WS-First).
    9. `delete_task_submission`: Borra completamente la entrega actual en Moodle (`confirm: true`) para volver a subir desde cero.

---

### I. Notificaciones Push FCM con Voz Automática (`/api/v1/notificaciones/*`)

Sistema nativo de notificaciones push **Firebase Cloud Messaging (HTTP v1)** (`uax-app-69945`) + monitor automático de tareas en segundo plano (`TASK_MONITOR_INTERVAL_MS=10m`), diseñado para enviar notificaciones `data-only` con `audioUrl` y reproducirlas automáticamente en Android mediante `UaxMessagingService` incluso con la pantalla apagada o la app cerrada.

- **Reutilización inteligente de voz (sin gasto por título de tarea)**:
  - Usa 4 frases fijas almacenadas una sola vez en `uax.voz_piezas_fijas` (`tarea_habilitada`, `tarea_pendiente`, `tarea_urgente`, `tarea_subir_ahora`) + el audio del curso capturado automáticamente desde `getAulaCourses()` en `uax.catalogo_cursos` / `uax.voz_audios_cursos`.
  - Une intro + curso + cierre en un único MP3 con `ffmpeg` y lo cachea por `(voice_model_id, alert_kind, curso_key)` en `uax.voz_avisos_compuestos` y Supabase Storage.
- **Anti-spam (`uax.notificaciones_enviadas`)**:
  - Deduplicación única por `(id_user, dedupe_key)` para hitos `task:new:<cmid>`, `task:due_24h:<cmid>` y `task:due_3h:<cmid>`, enviando como máximo 1 aviso de voz por ciclo (priorizando la tarea pendiente más próxima).
- **Endpoints autenticados (`Authorization: Bearer <token>`)**:
  - `POST /api/v1/notificaciones/register`: Registra/actualiza `{ fcmToken, platform?, deviceLabel?, appVersion? }` en `uax.push_devices`.
  - `DELETE /api/v1/notificaciones/register`: Desactiva el token FCM del dispositivo (`{ fcmToken? }`).
  - `GET /api/v1/notificaciones/status`: Estado de Firebase FCM, estadísticas del monitor, dispositivos activos e historial reciente.
  - `POST /api/v1/notificaciones/test`: Dispara push de prueba (`{ title?, body?, audioUrl?, courseName?, alertKind? }`) componiendo el audio real desde la BD.
  - `POST /api/v1/notificaciones/scan`: Ejecuta un escaneo manual de tareas para el usuario (`{ dryRun?: boolean, forceRefresh?: boolean }`).

---

### H. Storage Supabase (`/api/v1/storage/*`)

- `GET /api/v1/storage/buckets`: Lista buckets en Supabase Storage (`defaultBucket: "uax"`).
- `POST /api/v1/storage/buckets`: Crea bucket (`{ name, public?, fileSizeLimit?, allowedMimeTypes? }`).
- `GET /api/v1/storage/files?bucket=uax&folder=&limit=100&source=storage|db`: Lista archivos en Storage o tabla `uax.archivos_storage`.
- `POST /api/v1/storage/upload` (`multipart/form-data`): Campo `file` obligatorio (`bucket`, `folder`, `customPath`, `estudianteId`, `upsert`). Sube y registra en `uax.archivos_storage`.
- `DELETE /api/v1/storage/files`: `{ bucket?, paths: string[] }` -> borra de Storage y DB.
- `POST /api/v1/storage/signed-url`: `{ bucket?, path, expiresIn? (10..604800) }` -> genera URL firmada temporal.

---

### G. Rutas Legacy de Prototipo (`/api/v1/estudiantes/*`)
Mantenidas por compatibilidad con pruebas iniciales CRUD sobre tablas `uax.estudiantes`, `uax.sesiones_plataforma`, `uax.cursos`, `uax.tareas_actividades`, `uax.apuntes_portafolio` (para la app móvil usar las rutas unificadas `/api/v1/auth/*`, `/api/v1/aula/*`, `/api/v1/erp/*`, `/api/v1/voces/pack`).
- `GET/POST /api/v1/estudiantes`, `GET/PATCH/DELETE /api/v1/estudiantes/:id`
- `GET/POST/DELETE /api/v1/estudiantes/:estudianteId/sesiones`
- `GET/POST /api/v1/estudiantes/:estudianteId/cursos`, `GET/POST /tareas`, `PATCH /tareas/:tareaId`, `GET/POST /apuntes`, `DELETE /apuntes/:apunteId`

---

## 4. Guía de Integración Exacta en `[app uax]`

| Archivo en `[app uax]` | Qué contiene hoy | Cómo integrarlo con el Backend |
| --- | --- | --- |
| `src/lib/api/index.ts` | Datos mock (`COURSES`, `RECENT_TASKS`, `URGENT_TASK`, `NEXT_CLASS`) | Reemplazar / hidratar con cliente `uaxApi` (`fetch` / `CapacitorHttp`) usando token Bearer + caché local `UAX_CacheDB` (`kv_cache`). |
| `src/pages/ingresar.astro` / `login.astro` | Inicio de sesión local | Llamar `POST /api/v1/auth/register` o `/login`; guardar `{ token, user }` en `@capacitor/preferences` y `UAX_CacheDB`. |
| `src/lib/auth/erp-webview.ts` | Captura cookies de ERP (`PHPSESSID` + `cookieHeader`) | Al invocar `onSuccess(session)`, enviar en background `POST /api/v1/auth/connect/erp` con `{ cookie: session.cookieHeader || session.PHPSESSID, user: session.codigo, pass: currentPassword }`. |
| `src/lib/auth/moodle-webview.ts` | Captura `MoodleSessionAVPregrado` | Al invocar `onSuccess(session)`, enviar en background `POST /api/v1/auth/connect/aula` con `{ cookie: session.MoodleSessionAVPregrado, mode: 'unlimited' }`. |
| `src/lib/tts/index.ts` | Llama directo a `voz.skrifna.uk` con `{ u, m, v, msg }` | Al iniciar/configurar voz, llamar **una vez** a `POST /api/v1/voces/pack` (formato `opus`, `inline: true`) y guardar los `audioBase64` en `UAX_CacheDB.blobs` / `Filesystem` para reproducir `data:audio/ogg;codecs=opus;base64,...` offline sin latencia. |
| `src/pages/panel.astro` | Dashboard principal | Paralelizar `GET /api/v1/aula/radar` (mostrar `counts.ready` y tareas `critica`/`alta`), `GET /api/v1/erp/schedule` (clase actual/próxima) y `GET /api/v1/aula/general?kind=notifications`. |
| `src/pages/tareas.astro` | Lista de tareas | Consumir `GET /api/v1/aula/radar`; para entregar PDF usar el flujo de 2 pasos `GET -> POST /api/v1/aula/curso/:id/assignment?id=cmid`; para tareas vencidas usar `/api/v1/aula/watch`. |
| `src/pages/cursos.astro` | Cursos del semestre | `GET /api/v1/aula/cursos` -> al tocar un curso llamar `/structure`, `/overview`, `/grades`, `/participants`, `/competencies` o `/activity?id=cmid`. |
| `src/pages/horario.astro` | Horario semanal | `GET /api/v1/erp/schedule` -> renderizar `classes[]` (distingue `Clase` y `Laboratorio`). |
| `src/pages/notas.astro` | Notas del semestre | `GET /api/v1/erp/grades` (notas detalladas con AP1/AP2/AP3 y fórmula) + `/api/v1/aula/curso/:id/grades` para progreso continuo en Moodle. |
| `src/pages/asistencia.astro` | Asistencias | `GET /api/v1/erp/attendance` -> usar `present`, `absences`, `justified`, `late`. |
| `src/pages/encuestas.astro` | Encuestas ERP | Flujo en 4 pasos: `GET /api/v1/erp/encuestas` -> `POST .../encuestas/:nro/sala` -> `GET .../sala/:salaId?version=3` -> `POST .../enviar`. |
| `src/pages/perfil.astro` | Perfil y preferencias | `GET /api/v1/auth/me` (foto WebP `imagen_url`, código, identidad custom, PPAE/PSA, estado ERP/Aula) y `PATCH /api/v1/auth/preferencias`. |

### Cliente Tipo Sugerido para `Capacitor` / Browser en `[app uax]`
```ts
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';

export const UAX_API_BASE = 'http://10.0.2.2:3001'; // o IP LAN / dominio HTTPS de producción
const TOKEN_KEY = 'uax_auth_token_v1';

export async function getAuthToken(): Promise<string | null> {
  const { value } = await Preferences.get({ key: TOKEN_KEY });
  return value || localStorage.getItem(TOKEN_KEY);
}

export async function uaxRequest<T = any>(
  path: string,
  options?: { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: unknown; auth?: boolean }
): Promise<T> {
  const method = options?.method ?? 'GET';
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };

  if (options?.auth !== false) {
    const token = await getAuthToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }

  const url = `${UAX_API_BASE}${path}`;
  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.request({
      url,
      method,
      headers,
      data: options?.body,
      connectTimeout: 15000,
      readTimeout: 30000,
    });
    const payload = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    if (res.status < 200 || res.status >= 300 || payload?.ok === false) {
      throw new Error(payload?.error || `HTTP ${res.status}`);
    }
    return payload as T;
  }

  const res = await fetch(url, {
    method,
    headers,
    body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const payload = await res.json();
  if (!res.ok || payload?.ok === false) {
    throw new Error(payload?.error || `HTTP ${res.status}`);
  }
  return payload as T;
}
```

---

## J. Portal Web Unificado, Interfaz Scrollytelling y Publicación Continua (`/`, `/publicar`, `/version.json`, `/apk/*`, `/api/v1/releases/*`)

Desde la unificación en un solo proceso `Bun`, el servidor `BACKEND` levanta **3 listeners simultáneos** sin procesos Node separados ni reinicios manuales:
- **Portal Web & API pública unificada (`PUBLIC_PORT=25565`)** → expuesto en `https://mine-pc.skrifna.uk/`
- **API Backend local (`PORT=3001`)** → accesible internamente o en LAN
- **Servidor MCP HTTP (`MCP_PORT=8654`)** → expuesto en `https://vozia.skrifna.uk/`

### 1. Rutas Web Públicas (sin header superior)
- `GET /` → Sirve `BACKEND/public/index.html` con paleta **Obsidian + Azul Eléctrico** (`#060913` / `#2563EB` / `#38BDF8`), emblema del **Halcón UAX** centrado, animaciones por scroll (`Lenis` + `GSAP ScrollTrigger` + `Canvas` + tarjetas `Spotlight` y `Tilt 3D`), catálogo de los 6 módulos/endpoints, botón de descarga directa y código QR (`/qr-download.svg`) más historial cronológico de versiones.
- `GET /publicar` → Consola administrativa protegida (`BACKEND/public/publish.html`) para publicar nuevas versiones `.apk` por drag-and-drop con barra de progreso en vivo, **sin reiniciar el servidor**.
- `GET /version.json` y `GET /releases/version.json` → Manifiesto activo con `version`, `versionCode`, `sha256`, `sizeBytes`, `downloadUrl`, `changelog[]` e `history[]`.
- `GET|HEAD /apk/:filename` → Descarga binaria directa del APK activo (`BACKEND/releases/uax-latest.apk`, `Content-Type: application/vnd.android.package-archive`, sin compresión HTTP sobre binarios).

### 2. Política de Disco Único y Cero Reinicios
- Al publicar un nuevo APK desde `POST /api/v1/releases/publish` (o `scripts/publish-apk.ps1`):
  1. Se valida firma ZIP (`PK\x03\x04`) y se escribe en temporal `.tmp` antes de renombrar atómicamente a `BACKEND/releases/uax-latest.apk`.
  2. Se eliminan automáticamente los binarios `.apk` anteriores (`uax-v*.apk`) para mantener **un único APK activo en disco**.
  3. Se preserva íntegramente `history[]` en `BACKEND/releases/version.json`.
  4. Si `notifyUsers !== "false"`, dispara un aviso push FCM (`app_update`) en segundo plano hacia los dispositivos activos en `uax.push_devices`.

### 3. Endpoints Administrativos de Releases (`/api/v1/releases/*`)
- `POST /api/v1/releases/auth/login` → Recibe `{ username, password }` validados contra `ADMIN_PUBLISH_USER` y `ADMIN_PUBLISH_PASS` (`BACKEND/.env`); devuelve token HMAC `uax_adm.*`.
- `GET /api/v1/releases/admin/status` (`Authorization: Bearer uax_adm.*`) → Estado en vivo: versión activa, archivos físicos en `BACKEND/releases/`, dispositivos FCM activos y uptime.
- `POST /api/v1/releases/publish` (`Authorization: Bearer uax_adm.*`, `multipart/form-data`) → Campos `apk`, `version`, `versionCode`, `packageId`, `changelog`, `notifyUsers`.
- `DELETE /api/v1/releases/history/:versionCode` (`Authorization: Bearer uax_adm.*`) → Elimina una entrada antigua del historial (impide borrar la versión activa).
