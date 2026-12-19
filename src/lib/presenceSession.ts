import { ONLINE_PRESENCE_THRESHOLD_MS } from "./presence";

const TAB_STORAGE_PREFIX = "dv_presence_tabs:";
export const PRESENCE_BROADCAST_CHANNEL = "dv_presence_channel";

type TabRegistry = Record<string, number>;

function getDefaultStorage(): Storage | undefined {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    /* ignore restricted storage */
  }
  return undefined;
}

function readRegistry(userId: string, nowMs: number, storage?: Storage): TabRegistry {
  const store = storage ?? getDefaultStorage();
  if (!store || !userId) return {};
  try {
    const raw = store.getItem(`${TAB_STORAGE_PREFIX}${userId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return {};
    const fresh: TabRegistry = {};
    for (const [sid, ts] of Object.entries(parsed)) {
      if (typeof ts === "number" && Number.isFinite(ts) && nowMs - ts <= ONLINE_PRESENCE_THRESHOLD_MS) {
        fresh[sid] = ts;
      }
    }
    return fresh;
  } catch {
    return {};
  }
}

function writeRegistry(userId: string, registry: TabRegistry, storage?: Storage): void {
  const store = storage ?? getDefaultStorage();
  if (!store || !userId) return;
  try {
    if (Object.keys(registry).length === 0) {
      store.removeItem(`${TAB_STORAGE_PREFIX}${userId}`);
    } else {
      store.setItem(`${TAB_STORAGE_PREFIX}${userId}`, JSON.stringify(registry));
    }
  } catch {
    /* ignore storage quota/privacy restrictions */
  }
}

/** Generate a tab/instance session identifier satisfying 8..128 char constraint. */
export function createTabSessionId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `tab-${crypto.randomUUID()}`;
    }
  } catch {
    /* fallback below */
  }
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Register or refresh this tab as actively viewing/focused for userId. */
export function registerActiveTab(
  userId: string,
  sessionId: string,
  nowMs: number = Date.now(),
  storage?: Storage,
): number {
  if (!userId || !sessionId) return 0;
  const reg = readRegistry(userId, nowMs, storage);
  reg[sessionId] = nowMs;
  writeRegistry(userId, reg, storage);
  return Object.keys(reg).length;
}

/** Remove this tab from the active tab registry and return count of remaining active tabs. */
export function unregisterActiveTab(
  userId: string,
  sessionId: string,
  nowMs: number = Date.now(),
  storage?: Storage,
): number {
  if (!userId || !sessionId) return 0;
  const reg = readRegistry(userId, nowMs, storage);
  delete reg[sessionId];
  writeRegistry(userId, reg, storage);
  return Object.keys(reg).length;
}

/** Check whether at least one other tab in the same browser is actively focused & visible. */
export function hasOtherActiveTabs(
  userId: string,
  sessionId: string,
  nowMs: number = Date.now(),
  storage?: Storage,
): boolean {
  if (!userId || !sessionId) return false;
  const reg = readRegistry(userId, nowMs, storage);
  return Object.keys(reg).some((sid) => sid !== sessionId);
}

/** Count all non-expired active tabs in this browser for userId. */
export function getActiveTabCount(
  userId: string,
  nowMs: number = Date.now(),
  storage?: Storage,
): number {
  if (!userId) return 0;
  return Object.keys(readRegistry(userId, nowMs, storage)).length;
}

type CleanupFn = () => Promise<void>;
const logoutCleanups = new Set<CleanupFn>();

export function registerLogoutPresenceCleanup(fn: CleanupFn): () => void {
  logoutCleanups.add(fn);
  return () => {
    logoutCleanups.delete(fn);
  };
}

export async function runLogoutPresenceCleanup(timeoutMs: number = 1500): Promise<void> {
  if (logoutCleanups.size === 0) return;
  const tasks = Array.from(logoutCleanups).map((fn) => fn().catch(() => undefined));
  await Promise.race([
    Promise.all(tasks).then(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}

/* ---------------- anonymous website visitor session helpers ---------------- */

const VISITOR_ID_STORAGE_KEY = "dv_visitor_id";
const VISITOR_TAB_STORAGE_PREFIX = "dv_visitor_tabs:";
export const VISITOR_BROADCAST_CHANNEL = "dv_visitor_channel";
const VISITOR_ID_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

let inMemoryVisitorId: string | null = null;

/** Generate an opaque random browser visitor ID (16..128 URL-safe chars, zero PII). */
export function createVisitorId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `vis-${crypto.randomUUID()}`;
    }
  } catch {
    /* fallback below */
  }
  const randA = Math.random().toString(36).slice(2, 12);
  const randB = Math.random().toString(36).slice(2, 12);
  return `vis-${Date.now().toString(36)}-${randA}${randB}`;
}

/**
 * Retrieve or initialize the stable opaque visitor ID for this browser profile so
 * multiple tabs in the same browser deduplicate cleanly as one visitor.
 */
export function getOrCreateVisitorId(storage?: Storage): string {
  const store = storage ?? getDefaultStorage();
  if (store) {
    try {
      const existing = store.getItem(VISITOR_ID_STORAGE_KEY);
      if (existing && VISITOR_ID_PATTERN.test(existing)) {
        inMemoryVisitorId = existing;
        return existing;
      }
      const fresh = createVisitorId();
      store.setItem(VISITOR_ID_STORAGE_KEY, fresh);
      inMemoryVisitorId = fresh;
      return fresh;
    } catch {
      /* restricted storage fallback below */
    }
  }
  if (!inMemoryVisitorId) {
    inMemoryVisitorId = createVisitorId();
  }
  return inMemoryVisitorId;
}

function readVisitorTabRegistry(visitorId: string, nowMs: number, storage?: Storage): TabRegistry {
  const store = storage ?? getDefaultStorage();
  if (!store || !visitorId) return {};
  try {
    const raw = store.getItem(`${VISITOR_TAB_STORAGE_PREFIX}${visitorId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return {};
    const fresh: TabRegistry = {};
    for (const [sid, ts] of Object.entries(parsed)) {
      if (typeof ts === "number" && Number.isFinite(ts) && nowMs - ts <= ONLINE_PRESENCE_THRESHOLD_MS) {
        fresh[sid] = ts;
      }
    }
    return fresh;
  } catch {
    return {};
  }
}

function writeVisitorTabRegistry(visitorId: string, registry: TabRegistry, storage?: Storage): void {
  const store = storage ?? getDefaultStorage();
  if (!store || !visitorId) return;
  try {
    if (Object.keys(registry).length === 0) {
      store.removeItem(`${VISITOR_TAB_STORAGE_PREFIX}${visitorId}`);
    } else {
      store.setItem(`${VISITOR_TAB_STORAGE_PREFIX}${visitorId}`, JSON.stringify(registry));
    }
  } catch {
    /* ignore storage restrictions */
  }
}

/** Register or refresh an active browser tab under visitorId; returns non-expired tab count. */
export function registerActiveVisitorTab(
  visitorId: string,
  sessionId: string,
  nowMs: number = Date.now(),
  storage?: Storage,
): number {
  if (!visitorId || !sessionId) return 0;
  const reg = readVisitorTabRegistry(visitorId, nowMs, storage);
  reg[sessionId] = nowMs;
  writeVisitorTabRegistry(visitorId, reg, storage);
  return Object.keys(reg).length;
}

/** Remove a tab from visitorId's active tab registry; returns remaining non-expired tab count. */
export function unregisterActiveVisitorTab(
  visitorId: string,
  sessionId: string,
  nowMs: number = Date.now(),
  storage?: Storage,
): number {
  if (!visitorId || !sessionId) return 0;
  const reg = readVisitorTabRegistry(visitorId, nowMs, storage);
  delete reg[sessionId];
  writeVisitorTabRegistry(visitorId, reg, storage);
  return Object.keys(reg).length;
}

/** Count non-expired active tabs for visitorId in this browser. */
export function getActiveVisitorTabCount(
  visitorId: string,
  nowMs: number = Date.now(),
  storage?: Storage,
): number {
  if (!visitorId) return 0;
  return Object.keys(readVisitorTabRegistry(visitorId, nowMs, storage)).length;
}
