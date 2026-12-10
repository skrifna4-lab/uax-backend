# UAX Backend (Bun + TypeScript + Hono)

Backend de la aplicación **UAX** construido con **Bun** y **TypeScript**, conectado a PostgreSQL (Supavisor, schema `uax`) y Supabase Storage (`https://storage-sp.skrifna.uk`, bucket público `uax`).

## Requisitos

- [Bun](https://bun.sh/) v1.1+ (`C:\Users\<usuario>\.bun\bin\bun.exe`)

## Configuración

Las variables de entorno viven en `.env` (usa `.env.example` como referencia):

- `DATABASE_URL` / `DATABASE_POOLER_URL`: conexión a PostgreSQL con tenant `postgres.skrifna-local-tenant`
- `DB_SCHEMA=uax`: schema dedicado en PostgreSQL
- `SUPABASE_URL=https://storage-sp.skrifna.uk`: endpoint API/Storage
- `SUPABASE_STORAGE_BUCKET=uax`: bucket público principal para archivos de UAX
- `VAULT_ENCRYPTION_KEY`: clave hexadecimal de 32 bytes (64 chars) para cifrado AES-256-GCM de sesiones

## Comandos principales

```bash
# Instalar dependencias
bun install

# Verificar tipos TypeScript
bun run typecheck

# Crear/verificar schema 'uax' (6 tablas) y bucket 'uax' en Storage
bun run infra:setup

# Verificar conectividad de DB y Storage
bun run infra:check

# Desarrollo con recarga automática
bun run dev

# Producción
bun run start
```

## Schema PostgreSQL (`uax`)

Definido en `sql/001_init_uax_schema.sql`:

- `uax.estudiantes`: perfil, preferencias de voz/asistente y banderas de onboarding
- `uax.sesiones_plataforma`: sesiones vinculadas de `moodle` y `erp` (cookies cifradas con AES-256-GCM)
- `uax.cursos`: cursos matriculados, horarios, asistencia y notas
- `uax.tareas_actividades`: tareas, informes, exámenes y alertas urgentes
- `uax.apuntes_portafolio`: apuntes locales/sincronizados y adjuntos
- `uax.archivos_storage`: registro de objetos subidos a Supabase Storage

## Endpoints REST

- `GET /` — información del servicio y mapa de rutas
- `GET /health` y `GET /api/v1/health` — estado de PostgreSQL (`uax`) y Storage (`uax`)
- `GET /api/v1/storage/buckets` — lista todos los buckets del Storage
- `POST /api/v1/storage/buckets` — crea un nuevo bucket (`{ name, public, fileSizeLimit, allowedMimeTypes }`)
- `GET /api/v1/storage/files?bucket=uax&folder=&limit=100` — lista archivos del Storage (o `?source=db`)
- `POST /api/v1/storage/upload` — sube `multipart/form-data` (`file`, `bucket`, `folder`, `estudianteId`, `customPath`)
- `DELETE /api/v1/storage/files` — elimina objetos en `{ bucket, paths }`
- `POST /api/v1/storage/signed-url` — genera URL firmada para buckets privados
- `GET / POST / PATCH / DELETE /api/v1/estudiantes` — CRUD/upsert de estudiantes
- `GET / POST / DELETE /api/v1/estudiantes/:estudianteId/sesiones` — gestión segura de sesiones Moodle/ERP
- `GET / POST /api/v1/estudiantes/:estudianteId/cursos` — cursos del estudiante
- `GET / POST / PATCH /api/v1/estudiantes/:estudianteId/tareas` — tareas y actividades
- `GET / POST / DELETE /api/v1/estudiantes/:estudianteId/apuntes` — apuntes del portafolio
