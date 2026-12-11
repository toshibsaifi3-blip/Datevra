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

