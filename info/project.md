---
ficha_version: 2
slug: uax-backend
title: uax-backend
version: 1.0.0
owner: SKRIFNA
category: Software
status: activo
visibility: public
featured: true
source: github
repo: skrifna4-lab/uax-backend
branch: main
license: MIT / Open-Source
build: passing
icon: server
images:
  cover: cover.webp
  og: og.jpg
  card: card.webp
diagram:
  title: INFRAESTRUCTURA UAX BACKEND (BUN + HONO)
  footer: PostgreSQL Schema uax · Supabase Storage · AES-256-GCM
  nodes:
    - id: app
      name: UAX App / Web
      role: Cliente Móvil
      tip: Consume endpoints REST seguros
    - id: hono
      name: Bun + Hono API
      role: Backend TS
      tip: Rutas rápidas, typecheck y sincronización
      accent: true
    - id: pg
      name: PostgreSQL (uax)
      role: 6 Tablas
      tip: Cursos, horario, notas y sesiones cifradas
    - id: stg
      name: Supabase Storage
      role: Bucket uax
      tip: Material académico y entregas WebP/PDF
  edges:
    - from: app
      to: hono
      label: HTTPS JSON + Token
    - from: hono
      to: pg
      label: Supavisor Pooler
      accent: true
    - from: hono
      to: stg
      label: S3 / Storage API
specs:
  platform: Bun / TypeScript / Hono
  delivery: Repositorio vivo
  rating: 5
deliverables:
  - API TypeScript/Hono optimizada con Bun para UAX
  - Scripts automáticos infra:setup e infra:check (DB + Storage)
  - Portal web ligero embebido y capturas de interfaz móvil
stack:
  - name: Bun
    ext: .TS
    role: Runtime HTTP ultrarrápido
    version: v1.1+
    icon: typescript
  - name: Hono
    ext: .TS
    role: Router REST & Middleware
    version: v4
    icon: node
  - name: PostgreSQL
    ext: .SQL
    role: Schema uax con 6 tablas
    version: PG15
    icon: postgres
  - name: Docker
    ext: DKR
    role: Contenedor de producción
    version: Alpine
    icon: docker
ecosystem:
  - Bun Runtime
  - Hono API
  - PostgreSQL + Storage
cta:
  title: Iniciar implementación
  badge: Disponible
  text: ¿Necesitas adaptar o desplegar este proyecto en tu propia infraestructura? Solicita soporte directo.
  guarantees:
    - icon: shield
      label: Soporte 1-a-1
    - icon: refresh-cw
      label: Updates incluidos
request_options:
  - Instalación y configuración asistida
  - Despliegue dedicado en VPS / Docker
  - Adaptación personalizada a tu flujo
card:
  summary: Backend de la plataforma académica UAX construido con Bun, TypeScript y Hono, conectado a PostgreSQL (schema uax) y Supabase Storage.
  tag: Software
  icon: server
---
