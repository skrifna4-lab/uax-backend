---
tab: 1) Información
title: API Académica UAX & Pantallas Reales
icon: file-text
callout:
  label: Rendimiento con Bun + Hono
  text: Centraliza cursos, asistencia, horarios, calificaciones y bóveda cifrada AES-256-GCM para sesiones académicas.
grid_title: Capacidades Clave
grid:
  - icon: lock
    title: Cifrado AES-256-GCM
    text: Protege credenciales y tokens de sesión con clave de 32 bytes.
  - icon: database
    title: Schema Dedicado uax
    text: 6 tablas normalizadas en PostgreSQL vía Supavisor.
  - icon: cloud
    title: Bucket uax en Storage
    text: Almacenamiento rápido de materiales, QR y capturas.
  - icon: check-circle
    title: Infra Check Automático
    text: Verifica conectividad BD y bucket antes de desplegar.
---

**uax-backend** provee toda la lógica de datos, autenticación cifrada y almacenamiento para el ecosistema móvil UAX.

### Carrusel de Pantallas Reales UAX

![Panel Principal](https://storage-sp.skrifna.uk/storage/v1/object/public/skrifna-bucket/projects/uax-backend/media/69059514d5c02da6b65ea30e.webp)
![Mis Cursos](https://storage-sp.skrifna.uk/storage/v1/object/public/skrifna-bucket/projects/uax-backend/media/1f035028aceef31b824ca509.webp)
![Horario Semanal](https://storage-sp.skrifna.uk/storage/v1/object/public/skrifna-bucket/projects/uax-backend/media/1627f9501d3882b3b5a3a240.webp)
![Notas y Promedios](https://storage-sp.skrifna.uk/storage/v1/object/public/skrifna-bucket/projects/uax-backend/media/9bfd6e2d35ba98008db7d707.webp)
![Asistencia](https://storage-sp.skrifna.uk/storage/v1/object/public/skrifna-bucket/projects/uax-backend/media/7c35125645ac637773e88979.webp)

### Infraestructura y Endpoints

| Recurso | Tecnología | Propósito |
| :--- | :--- | :--- |
| Motor API | Bun + Hono | Endpoints de cursos, horario, notas y asistencia |
| Base de Datos | PostgreSQL (`uax`) | Persistencia relacional con Supavisor |
| Almacenamiento | Supabase Storage (`uax`) | Archivos públicos y adjuntos académicos |
