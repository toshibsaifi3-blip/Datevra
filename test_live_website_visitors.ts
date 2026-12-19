import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it, beforeEach, afterEach } from "node:test";
import {
  VISITOR_HEARTBEAT_INTERVAL_MS,
  VISITOR_PRESENCE_THRESHOLD_MS,
  isPageVisitorActive,
} from "./src/lib/presence";
import {
  createTabSessionId,
  createVisitorId,
  getActiveVisitorTabCount,
  getOrCreateVisitorId,
  registerActiveVisitorTab,
  unregisterActiveVisitorTab,
} from "./src/lib/presenceSession";
import { createVisitorPresenceLifecycle } from "./src/components/PresenceController";
import * as mockDb from "./src/lib/mockDb";

function makeStorageMock(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    key(i: number) {
      return Array.from(map.keys())[i] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
  };
}

describe("Live Website Visitor Count (Admin-Only, Real-Time, Privacy-Safe)", () => {
  const originalLocalStorage = globalThis.localStorage;
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;

  let storage: Storage;

  beforeEach(() => {
    storage = makeStorageMock();
    Object.defineProperty(globalThis, "localStorage", {
      value: storage,
      configurable: true,
      writable: true,
    });
    mockDb.resetDemo();
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "document", {
      value: originalDocument,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
  });

  it("1. Generates stable opaque visitor IDs (zero PII, 16..128 URL-safe chars) and deduplicates multiple tabs", () => {
    const id1 = createVisitorId();
    assert.match(id1, /^[A-Za-z0-9_-]{16,128}$/);

    const first = getOrCreateVisitorId(storage);
    const second = getOrCreateVisitorId(storage);
    assert.equal(first, second, "Same browser must reuse the same opaque visitorId");

    const t0 = 1_700_000_000_000;
    const tab1 = createTabSessionId();
    const tab2 = createTabSessionId();
    registerActiveVisitorTab(first, tab1, t0, storage);
    registerActiveVisitorTab(first, tab2, t0 + 5_000, storage);
    assert.equal(getActiveVisitorTabCount(first, t0 + 10_000, storage), 2);

    assert.equal(unregisterActiveVisitorTab(first, tab1, t0 + 10_000, storage), 1);
    assert.equal(unregisterActiveVisitorTab(first, tab2, t0 + 10_000, storage), 0);

    // Crashed/expired tab drops out after 55s threshold
    registerActiveVisitorTab(first, "tab-crashed-old", t0, storage);
    assert.equal(
      getActiveVisitorTabCount(first, t0 + VISITOR_PRESENCE_THRESHOLD_MS + 1_000, storage),
      0,
    );
    assert.equal(VISITOR_HEARTBEAT_INTERVAL_MS, 18_000);
    assert.equal(VISITOR_PRESENCE_THRESHOLD_MS, 55_000);
  });

  it("2. Tracks anonymous arrival, logged-in member, multi-tab dedup, auth flip, departure, and real-time admin updates", () => {
    const events: number[] = [];
    const unsub = mockDb.subscribeLiveVisitors(() => {
      events.push(mockDb.getLiveVisitorStats("admin-1").total);
    });

    // Initially zero visitors
    const initial = mockDb.getLiveVisitorStats("admin-1");
    assert.equal(initial.total, 0);
    assert.equal(initial.members, 0);
    assert.equal(initial.guests, 0);

    // Anonymous Visitor A opens Tab 1
    mockDb.heartbeatVisitor("vis-anon-visitor-11111", "tab-a1111111");
    let stats = mockDb.getLiveVisitorStats("admin-1");
    assert.equal(stats.total, 1);
    assert.equal(stats.guests, 1);
    assert.equal(stats.members, 0);

    // Anonymous Visitor A opens Tab 2 (same browser visitorId -> MUST stay 1 total!)
    mockDb.heartbeatVisitor("vis-anon-visitor-11111", "tab-a2222222");
    stats = mockDb.getLiveVisitorStats("admin-1");
    assert.equal(stats.total, 1);
    assert.equal(stats.guests, 1);

    // Separate Visitor B arrives while signed in
    storage.setItem("datevra-session-v1", JSON.stringify({ userId: "you-1", role: "user" }));
    mockDb.heartbeatVisitor("vis-member-visitor-2222", "tab-b1111111");
    stats = mockDb.getLiveVisitorStats("admin-1");
    assert.equal(stats.total, 2);
    assert.equal(stats.members, 1);
    assert.equal(stats.guests, 1);

    // Visitor A logs in on Tab 2 -> stays 2 total, flips to 2 members / 0 guests!
    mockDb.heartbeatVisitor("vis-anon-visitor-11111", "tab-a2222222");
    stats = mockDb.getLiveVisitorStats("admin-1");
    assert.equal(stats.total, 2);
    assert.equal(stats.members, 2);
    assert.equal(stats.guests, 0);

    // Visitor A closes Tab 1 -> Tab 2 still open -> MUST stay 2 total!
    mockDb.leaveVisitor("vis-anon-visitor-11111", "tab-a1111111");
    stats = mockDb.getLiveVisitorStats("admin-1");
    assert.equal(stats.total, 2);

    // Visitor A closes Tab 2 -> drops to 1 total immediately!
    mockDb.leaveVisitor("vis-anon-visitor-11111", "tab-a2222222");
    stats = mockDb.getLiveVisitorStats("admin-1");
    assert.equal(stats.total, 1);
    assert.equal(stats.members, 1);

    // Visitor B leaves -> drops to 0 total immediately!
    mockDb.leaveVisitor("vis-member-visitor-2222", "tab-b1111111");
    stats = mockDb.getLiveVisitorStats("admin-1");
    assert.equal(stats.total, 0);

    unsub();
    assert.deepEqual(events, [1, 2, 2, 1, 0]);
  });

  it("3. Automatically excludes expired / inactive visitor sessions (>55s) without counting crashed tabs", () => {
    const now = Date.now();
    const expiredRows = [
      {
        visitorId: "vis-crashed-visitor-9999",
        sessionId: "tab-crashed-1",
        isAuthenticated: false,
        lastSeenAt: now - (VISITOR_PRESENCE_THRESHOLD_MS + 5_000),
      },
      {
        visitorId: "vis-active-visitor-8888",
        sessionId: "tab-active-1",
        isAuthenticated: true,
        lastSeenAt: now - 10_000,
      },
    ];
    storage.setItem("dv_live_visitor_sessions", JSON.stringify(expiredRows));

    const stats = mockDb.getLiveVisitorStats("admin-1");
    assert.equal(stats.total, 1);
    assert.equal(stats.members, 1);
    assert.equal(stats.guests, 0);
  });

  it("4. Restricts live visitor counts strictly to authorized admins in mockDb", () => {
    mockDb.heartbeatVisitor("vis-guest-visitor-33333", "tab-g1111111");

    assert.throws(() => mockDb.getLiveVisitorStats(undefined), /ADMIN_REQUIRED/);
    assert.throws(() => mockDb.getLiveVisitorStats(""), /ADMIN_REQUIRED/);
    assert.throws(() => mockDb.getLiveVisitorStats("you-1"), /ADMIN_REQUIRED/);

    const nonMember = mockDb.listProfiles().find((u) => !u.isAdmin && u.id !== "admin-1");
    assert.ok(nonMember);
    assert.throws(() => mockDb.getLiveVisitorStats(nonMember.id), /ADMIN_REQUIRED/);

    const adminStats = mockDb.getLiveVisitorStats("admin-1");
    assert.equal(adminStats.total, 1);
    assert.deepEqual(Object.keys(adminStats).sort(), [
      "guests",
      "members",
      "total",
      "updatedAt",
      "windowSeconds",
    ]);
  });

  it("5. Visitor lifecycle controller heartbeats while visible/online (without requiring focus) and sends keepalive leave on close", () => {
    let pageState = { visible: true, online: true };
    const docListeners = new Map<string, Set<() => void>>();
    const winListeners = new Map<string, Set<() => void>>();

    Object.defineProperty(globalThis, "document", {
      value: {
        get visibilityState() {
          return pageState.visible ? "visible" : "hidden";
        },
        hasFocus() {
          // Intentionally unfocused to prove visitor tracking still counts visible reading tabs.
          return false;
        },
        addEventListener(type: string, fn: () => void) {
          if (!docListeners.has(type)) docListeners.set(type, new Set());
          docListeners.get(type)!.add(fn);
        },
        removeEventListener(type: string, fn: () => void) {
          docListeners.get(type)?.delete(fn);
        },
      },
      configurable: true,
    });

    Object.defineProperty(globalThis, "window", {
      value: {
        addEventListener(type: string, fn: () => void) {
          if (!winListeners.has(type)) winListeners.set(type, new Set());
          winListeners.get(type)!.add(fn);
        },
        removeEventListener(type: string, fn: () => void) {
          winListeners.get(type)?.delete(fn);
        },
      },
      configurable: true,
    });

    assert.equal(isPageVisitorActive(), true);

    const heartbeats: Array<{ visitorId: string; sessionId: string }> = [];
    const leaves: Array<{ visitorId: string; sessionId: string; keepalive?: boolean }> = [];

    const lifecycle = createVisitorPresenceLifecycle({
      visitorId: "vis-lifecycle-test-1234",
      sessionId: "tab-life-1234",
      backend: {
        async heartbeatVisitor(visitorId, sessionId) {
          heartbeats.push({ visitorId, sessionId });
        },
        async leaveVisitor(visitorId, sessionId, opts) {
          leaves.push({ visitorId, sessionId, keepalive: opts?.keepalive });
        },
      },
    });

    lifecycle.start();
    assert.equal(heartbeats.length, 1);
    assert.equal(lifecycle.isActive(), true);

    // Auth state flips -> sends single refresh heartbeat with same IDs
    lifecycle.refreshAuthState();
    assert.equal(heartbeats.length, 2);
    assert.equal(heartbeats[1].visitorId, "vis-lifecycle-test-1234");
    assert.equal(heartbeats[1].sessionId, "tab-life-1234");

    // Tab hidden -> leaves immediately
    pageState.visible = false;
    docListeners.get("visibilitychange")?.forEach((fn) => fn());
    assert.equal(lifecycle.isActive(), false);
    assert.equal(leaves.length, 1);
    assert.equal(leaves[0].keepalive, false);

    // Tab returns visible -> re-heartbeats immediately
    pageState.visible = true;
    docListeners.get("visibilitychange")?.forEach((fn) => fn());
    assert.equal(lifecycle.isActive(), true);
    assert.equal(heartbeats.length, 3);

    // Offline -> leaves; online -> rejoins
    pageState.online = false;
    Object.defineProperty(globalThis, "navigator", {
      value: { onLine: false },
      configurable: true,
    });
    winListeners.get("offline")?.forEach((fn) => fn());
    assert.equal(lifecycle.isActive(), false);
    assert.equal(leaves.length, 2);

    pageState.online = true;
    Object.defineProperty(globalThis, "navigator", {
      value: { onLine: true },
      configurable: true,
    });
    winListeners.get("online")?.forEach((fn) => fn());
    assert.equal(lifecycle.isActive(), true);
    assert.equal(heartbeats.length, 4);

    // Tab close -> keepalive leave sent once (deduplicated across pagehide + beforeunload)
    winListeners.get("pagehide")?.forEach((fn) => fn());
    winListeners.get("beforeunload")?.forEach((fn) => fn());
    assert.equal(lifecycle.isActive(), false);
    assert.equal(leaves.length, 3);
    assert.equal(leaves[2].keepalive, true);

    lifecycle.stop({ leaveOnUnmount: false });
  });

  it("6. Verifies Migration 054 security, zero-PII, admin-only RLS, and Admin Panel wiring", () => {
    const sql = fs.readFileSync("db/migrations/054_live_website_visitors.sql", "utf-8");
    const overviewSrc = fs.readFileSync("src/pages/admin/Overview.tsx", "utf-8");
    const analyticsSrc = fs.readFileSync("src/pages/admin/Analytics.tsx", "utf-8");
    const hookSrc = fs.readFileSync("src/lib/useLiveVisitorStats.ts", "utf-8");

    // Table, RLS, zero direct access to raw visitor sessions
    assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.visitor_presence_sessions/i);
    assert.match(sql, /REVOKE ALL ON TABLE public\.visitor_presence_sessions FROM PUBLIC, anon, authenticated/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.live_visitor_counter_state/i);
    assert.match(sql, /USING \(public\.is_admin\(\)\)/i);
    assert.match(sql, /ALTER PUBLICATION supabase_realtime ADD TABLE public\.live_visitor_counter_state/i);

    // Zero PII columns in visitor_presence_sessions table definition
    const tableBlock = sql.slice(
      sql.indexOf("CREATE TABLE IF NOT EXISTS public.visitor_presence_sessions"),
      sql.indexOf("CREATE INDEX IF NOT EXISTS idx_visitor_presence_sessions_last_seen"),
    );
    assert.doesNotMatch(tableBlock, /\b(ip_address|user_id|email|phone|user_agent|page_url|referrer)\b/i);

    // Strict server-side auth & minimal responses
    assert.match(sql, /v_is_auth\s+boolean\s*:=\s*\(auth\.uid\(\) IS NOT NULL\)/i);
    assert.match(sql, /SET search_path = pg_catalog, public, pg_temp/i);
    assert.match(sql, /IF auth\.uid\(\) IS NULL OR NOT public\.is_admin\(\) THEN/i);
    assert.match(sql, /REVOKE ALL ON FUNCTION public\.admin_get_live_visitor_stats\(\) FROM PUBLIC, anon/i);
    assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.visitor_presence_heartbeat\(text, text\) TO anon, authenticated/i);
    assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.visitor_presence_leave\(text, text\) TO anon, authenticated/i);
    assert.match(sql, /RETURN jsonb_build_object\('ok', true\)/i);
    assert.match(sql, /interval '55 seconds'/i);

    // Admin UI & hook wiring
    assert.match(hookSrc, /session\?\.role === "admin"/);
    assert.match(overviewSrc, /useLiveVisitorStats\(presenceTick\)/);
    assert.match(overviewSrc, /Live Website Visitors/);
    assert.match(analyticsSrc, /useLiveVisitorStats\(presenceTick\)/);
    assert.match(analyticsSrc, /Live Website Visitors/);
  });
});
