---
tab: 2) Instalación
title: Setup Local con Bun
badge: Bun v1.1+
icon: terminal-square
---

### Paso 1: Instalar dependencias y verificar tipos

Clona el repositorio e instala los paquetes con Bun.

```bash
git clone https://github.com/skrifna4-lab/uax-backend.git
cd uax-backend
bun install
bun run typecheck
```

### Paso 2: Inicializar infraestructura DB & Storage

Crea el schema `uax` y verifica el bucket con los scripts incluidos.

```bash
bun run infra:setup
bun run infra:check
```

### Paso 3: Levantar servidor en desarrollo

```bash
bun run dev
```
