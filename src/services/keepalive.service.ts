import { env } from '../config/env.ts';
import { mapConcurrent } from '../lib/http-pool.ts';
import {
  listActiveWatchUserIds,
  pingAulaWebSession,
} from './aula.service.ts';
import { pingErpSession } from './erp.service.ts';
import {
  listActiveErpUsersForKeepAlive,
  listUsersForKeepAlive,
} from './uax-db.service.ts';

export const BASE_SESSION_LEASE_MS = env.KEEPALIVE_ACTIVE_WINDOW_MS; // 30 min por defecto
export const SLIDING_EXTEND_MS = 20 * 60 * 1000; // +20 min ventana deslizante ante actividad
const ERP_DAILY_KEEPALIVE_WINDOW_MS = 24 * 60 * 60 * 1000;
const ERP_TOUCH_MIN_INTERVAL_MS = 10 * 60 * 1000;

export interface SessionLeaseEntry {
  leaseUntilMs: number;
  lastActivityMs: number;
  extensions: number;
}

const sessionLeases = new Map<string, SessionLeaseEntry>();
const lastErpTouchMs = new Map<string, number>();

let timer: ReturnType<typeof setInterval> | null = null;
let startupTimer: ReturnType<typeof setTimeout> | null = null;
let lastRunAt: string | null = null;
let lastRunStats = {
  checked: 0,
  activeLeases: 0,
  touched: 0,
  aulaTouched: 0,
  erpTouched: 0,
  minted: 0,
  lockouts: 0,
  errors: 0,
};

/**
 * Registra o reinicia una ventana de vida inicial de 30 min al iniciar sesión / vincular plataformas.
 * Reutiliza las cookies existentes haciendo un ping suave en segundo plano sin generar nuevas cookies.
 */
export function registerSessionLease(
  idUser: string,
  durationMs = BASE_SESSION_LEASE_MS,
  warmPing = true,
): SessionLeaseEntry {
  const now = Date.now();
  const prev = sessionLeases.get(idUser);
  const entry: SessionLeaseEntry = {
    leaseUntilMs: Math.max(prev?.leaseUntilMs ?? 0, now + durationMs),
    lastActivityMs: now,
    extensions: (prev?.extensions ?? 0) + (prev ? 1 : 0),
  };
  sessionLeases.set(idUser, entry);

  if (warmPing) {
    void Promise.allSettled([
      pingAulaWebSession(idUser, { allowAutoMint: false }),
      pingErpSession(idUser, { allowRelogin: false }),
    ]).catch(() => {});
  }

  return entry;
}

/**
 * Extiende la ventana deslizante cuando el usuario hace peticiones (+20 min mínimo desde ahora,
 * sin recortar una ventana inicial de 30 min aún vigente).
 */
export function extendSessionLease(idUser: string): SessionLeaseEntry {
  const now = Date.now();
  const prev = sessionLeases.get(idUser);
  const nextUntil = prev
    ? Math.max(prev.leaseUntilMs, now + SLIDING_EXTEND_MS)
    : now + BASE_SESSION_LEASE_MS;

  const entry: SessionLeaseEntry = {
    leaseUntilMs: nextUntil,
    lastActivityMs: now,
    extensions: (prev?.extensions ?? 0) + 1,
  };
  sessionLeases.set(idUser, entry);
  return entry;
}

export function getSessionLeaseInfo(idUser: string): SessionLeaseEntry | null {
  const entry = sessionLeases.get(idUser);
  if (!entry) return null;
  if (entry.leaseUntilMs <= Date.now()) {
    sessionLeases.delete(idUser);
    return null;
  }
  return entry;
}

export function clearSessionLease(idUser: string): void {
  sessionLeases.delete(idUser);
}

export async function runKeepAliveCycle(): Promise<typeof lastRunStats> {
  const now = Date.now();

  // Purgar leases vencidos (el usuario superó los 30/20 min de inactividad -> se deja morir)
  for (const [idUser, lease] of sessionLeases.entries()) {
    if (lease.leaseUntilMs <= now) {
      sessionLeases.delete(idUser);
    }
  }

  const recentUsers = await listUsersForKeepAlive(env.KEEPALIVE_ACTIVE_WINDOW_MS).catch(() => []);
  const dailyErpUsers = await listActiveErpUsersForKeepAlive(ERP_DAILY_KEEPALIVE_WINDOW_MS).catch(
    () => [],
  );
  for (const u of recentUsers) {
    const accessMs = Date.parse(u.ultimoAccesoAt || '');
    const candidateUntil =
      Number.isFinite(accessMs) && accessMs > 0
        ? accessMs + BASE_SESSION_LEASE_MS
        : now + SLIDING_EXTEND_MS;
    if (candidateUntil > now && !sessionLeases.has(u.idUser)) {
      sessionLeases.set(u.idUser, {
        leaseUntilMs: candidateUntil,
        lastActivityMs: Number.isFinite(accessMs) && accessMs > 0 ? accessMs : now,
        extensions: 0,
      });
    }
  }

  const watchUserIds = listActiveWatchUserIds();
  const aulaTargetIds = Array.from(
    new Set([...sessionLeases.keys(), ...recentUsers.map((u) => u.idUser), ...watchUserIds]),
  );
  const erpTargetIds = Array.from(
    new Set([...aulaTargetIds, ...dailyErpUsers.map((u) => u.idUser)]),
  );

  let aulaTouched = 0;
  let erpTouched = 0;
  let minted = 0;
  let lockouts = 0;
  let errors = 0;

  await mapConcurrent(aulaTargetIds, 4, async (idUser) => {
    const watchOnly = watchUserIds.includes(idUser);
    try {
      const r = await pingAulaWebSession(idUser, {
        // Reutiliza cookie existente con core_session_touch; solo autologin si hay Watch activo
        allowAutoMint: watchOnly,
      });
      if (r.mode === 'touch') aulaTouched++;
      else if (r.mode === 'minted') minted++;
      else if (r.mode === 'lockout') lockouts++;
    } catch {
      errors++;
    }
  });

  await mapConcurrent(erpTargetIds, 4, async (idUser) => {
    const prevTouch = lastErpTouchMs.get(idUser) || 0;
    const isShortLease = aulaTargetIds.includes(idUser);
    if (!isShortLease && now - prevTouch < ERP_TOUCH_MIN_INTERVAL_MS) {
      return;
    }
    try {
      const erpRes = await pingErpSession(idUser, { allowRelogin: false });
      lastErpTouchMs.set(idUser, Date.now());
      if (erpRes.ok) erpTouched++;
    } catch {
      // Ignorar fallo individual de ping ERP
    }
  });

  lastRunAt = new Date().toISOString();
  lastRunStats = {
    checked: Math.max(aulaTargetIds.length, erpTargetIds.length),
    activeLeases: sessionLeases.size,
    touched: aulaTouched + erpTouched,
    aulaTouched,
    erpTouched,
    minted,
    lockouts,
    errors,
  };
  return lastRunStats;
}

export function startKeepAliveScheduler(): void {
  if (!env.KEEPALIVE_ENABLED || timer) return;
  timer = setInterval(() => {
    void runKeepAliveCycle().catch((err) => {
      console.warn('[keepalive]', err instanceof Error ? err.message : String(err));
    });
  }, env.KEEPALIVE_INTERVAL_MS);

  // Ciclo inicial 15s tras arrancar para reenganchar sesiones recientes sin quemar autologin
  startupTimer = setTimeout(() => {
    void runKeepAliveCycle().catch(() => {});
  }, 15_000);

  // Evitar que los timers mantengan vivo un script CLI o test
  if (typeof timer.unref === 'function') timer.unref();
  if (typeof startupTimer.unref === 'function') startupTimer.unref();
}

export function stopKeepAliveScheduler(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  if (startupTimer) {
    clearTimeout(startupTimer);
    startupTimer = null;
  }
}

export function getKeepAliveStats() {
  return {
    enabled: env.KEEPALIVE_ENABLED,
    running: timer !== null,
    intervalMs: env.KEEPALIVE_INTERVAL_MS,
    activeWindowMs: env.KEEPALIVE_ACTIVE_WINDOW_MS,
    slidingExtendMs: SLIDING_EXTEND_MS,
    activeLeases: sessionLeases.size,
    lastRunAt,
    lastRunStats,
  };
}
