FROM oven/bun:1-debian

WORKDIR /app

# ffmpeg requerido para compresión Ogg Opus 24kbps en voces personalizadas dinámicas
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY tsconfig.json ./
COPY src ./src
COPY sql ./sql
COPY scripts ./scripts
COPY public ./public
RUN mkdir -p ./releases
COPY releases/version.json ./releases/version.json

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3001
ENV PUBLIC_PORT=0
ENV MCP_PORT=0

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3001/health || exit 1

CMD ["bun", "run", "src/index.ts"]
