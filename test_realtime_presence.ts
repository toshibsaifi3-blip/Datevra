import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it, beforeEach, afterEach } from "node:test";
import {
  ONLINE_PRESENCE_THRESHOLD_MS,
  PRESENCE_HEARTBEAT_INTERVAL_MS,
  PRESENCE_OFFLINE_BACKDATE_MS,
  countActiveOnlineUsers,
  isUserOnline,
} from "./src/lib/presence";
import {
  createTabSessionId,
  getActiveTabCount,
  hasOtherActiveTabs,
  registerActiveTab,
  registerLogoutPresenceCleanup,
  runLogoutPresenceCleanup,
  unregisterActiveTab,
} from "./src/lib/presenceSession";
import { createPresenceLifecycle } from "./src/components/PresenceController";
import type { UserProfile } from "./src/lib/types";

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

function makeProfile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: "u-test",
    email: "test@datevra.in",
    firstName: "Aarav",
    age: 26,
    gender: "man",
    interestedIn: "women",
    city: "Delhi",
    bio: "Hello",
    interests: [],
    hobbies: [],
    relationshipIntent: "Serious Relationship",
    lifestyle: [],
    photos: [],
    verified: true,
    online: true,
    lastActive: new Date().toISOString(),
    profileComplete: 90,
    plan: "connect",
    planExpiresAt: null,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("Real-Time Online/Offline Presence System", () => {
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

  it("1. Uses 15-20s heartbeat cadence and 45-60s presence expiry threshold", () => {
    assert.ok(PRESENCE_HEARTBEAT_INTERVAL_MS >= 15_000 && PRESENCE_HEARTBEAT_INTERVAL_MS <= 20_000);
    assert.ok(ONLINE_PRESENCE_THRESHOLD_MS >= 45_000 && ONLINE_PRESENCE_THRESHOLD_MS <= 60_000);
    assert.ok(PRESENCE_OFFLINE_BACKDATE_MS > ONLINE_PRESENCE_THRESHOLD_MS);
  });

  it("2. Evaluates online strictly by privacy flag AND <=55s verifiable heartbeat", () => {
    const now = Date.now();
    const fresh = makeProfile({ online: true, lastActive: new Date(now - 10_000).toISOString() });
    const borderline = makeProfile({ online: true, lastActive: new Date(now - 55_000).toISOString() });
    const expired = makeProfile({ online: true, lastActive: new Date(now - 56_000).toISOString() });
    const hiddenPrivacy = makeProfile({ online: false, lastActive: new Date(now - 1_000).toISOString() });
    const absurdFuture = makeProfile({ online: true, lastActive: new Date(now + 180_000).toISOString() });

    assert.equal(isUserOnline(fresh, now), true);
    assert.equal(isUserOnline(borderline, now), true);
    assert.equal(isUserOnline(expired, now), false);
    assert.equal(isUserOnline(hiddenPrivacy, now), false);
    assert.equal(isUserOnline(absurdFuture, now), false);
    assert.equal(countActiveOnlineUsers([fresh, borderline, expired, hiddenPrivacy], now), 2);
  });

  it("3. Tracks multi-tab active sessions cleanly and prunes stale tabs", () => {
    const t0 = 1_700_000_000_000;
    const s1 = createTabSessionId();
    const s2 = createTabSessionId();
    assert.notEqual(s1, s2);
    assert.ok(s1.length >= 8 && s1.length <= 128);

    registerActiveTab("user-1", s1, t0, storage);
    registerActiveTab("user-1", s2, t0 + 5_000, storage);
    assert.equal(getActiveTabCount("user-1", t0 + 10_000, storage), 2);
    assert.equal(hasOtherActiveTabs("user-1", s1, t0 + 10_000, storage), true);

    const remainingAfterTab1Close = unregisterActiveTab("user-1", s1, t0 + 10_000, storage);
    assert.equal(remainingAfterTab1Close, 1);

    const remainingAfterTab2Close = unregisterActiveTab("user-1", s2, t0 + 10_000, storage);
    assert.equal(remainingAfterTab2Close, 0);

    // Expired crashed tab should not block going offline
    registerActiveTab("user-1", "tab-crashed-old", t0, storage);
    assert.equal(hasOtherActiveTabs("user-1", "tab-live", t0 + ONLINE_PRESENCE_THRESHOLD_MS + 5_000, storage), false);
  });

  it("4. Lifecycle controller heartbeats only while active and triggers leave on tab switch, blur, offline, unload, and logout", async () => {
    let pageState = { visible: true, focused: true, online: true };
    const docListeners = new Map<string, Set<() => void>>();
    const winListeners = new Map<string, Set<() => void>>();

    Object.defineProperty(globalThis, "document", {
      value: {
        get visibilityState() {
          return pageState.visible ? "visible" : "hidden";
        },
        hasFocus() {
          return pageState.focused;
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

    const heartbeats: Array<{ userId: string; sessionId: string }> = [];
    const leaves: Array<{ userId: string; sessionId: string; keepalive?: boolean; hasOther?: boolean }> = [];

    const lifecycle = createPresenceLifecycle({
      userId: "member-42",
      trackOnline: true,
      sessionId: "tab-primary-1234",
      isActivePage: () => pageState.visible && pageState.focused && pageState.online,
      heartbeatIntervalMs: 18_000,
      blurGraceMs: 10,
      backend: {
        async heartbeatPresence(userId, sessionId) {
          heartbeats.push({ userId, sessionId });
        },
        async leavePresence(userId, sessionId, opts) {
          leaves.push({
            userId,
            sessionId,
            keepalive: opts?.keepalive,
            hasOther: opts?.hasOtherActiveSessions,
          });
        },
      },
    });

    // Scenario A: Open tab -> immediate heartbeat, ONLINE
    lifecycle.start();
    assert.equal(heartbeats.length, 1);
    assert.equal(lifecycle.isActive(), true);

    // Scenario B: Switch to another browser tab -> hidden -> OFFLINE
    pageState.visible = false;
    docListeners.get("visibilitychange")?.forEach((fn) => fn());
    assert.equal(lifecycle.isActive(), false);
    assert.equal(leaves.length, 1);
    assert.equal(leaves[0].keepalive, false);

    // Scenario C: Return to Datevra tab -> visible + focused -> immediate heartbeat, ONLINE
    pageState.visible = true;
    pageState.focused = true;
    docListeners.get("visibilitychange")?.forEach((fn) => fn());
    assert.equal(lifecycle.isActive(), true);
    assert.equal(heartbeats.length, 2);

    // Scenario D: Window loses focus / minimized -> blur grace expires -> OFFLINE
    pageState.focused = false;
    winListeners.get("blur")?.forEach((fn) => fn());
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(lifecycle.isActive(), false);
    assert.equal(leaves.length, 2);

    // Scenario E: Window regains focus -> ONLINE
    pageState.focused = true;
    winListeners.get("focus")?.forEach((fn) => fn());
    assert.equal(lifecycle.isActive(), true);
    assert.equal(heartbeats.length, 3);

    // Scenario F: Lose internet -> OFFLINE; reconnect -> ONLINE
    pageState.online = false;
    winListeners.get("offline")?.forEach((fn) => fn());
    assert.equal(lifecycle.isActive(), false);
    assert.equal(leaves.length, 3);

    pageState.online = true;
    winListeners.get("online")?.forEach((fn) => fn());
    assert.equal(lifecycle.isActive(), true);
    assert.equal(heartbeats.length, 4);

    // Scenario G: Close tab/browser -> pagehide sends keepalive leave (and deduplicates beforeunload)
    winListeners.get("pagehide")?.forEach((fn) => fn());
    winListeners.get("beforeunload")?.forEach((fn) => fn());
    assert.equal(lifecycle.isActive(), false);
    assert.equal(leaves.length, 4);
    assert.equal(leaves[3].keepalive, true);

    // Scenario H: Logout cleanup runs cleanly before sign-out
    pageState = { visible: true, focused: true, online: true };
    winListeners.get("focus")?.forEach((fn) => fn());
    assert.equal(lifecycle.isActive(), true);
    const unreg = registerLogoutPresenceCleanup(() => lifecycle.logoutCleanup());
    await runLogoutPresenceCleanup();
    unreg();
    assert.equal(lifecycle.isActive(), false);
    assert.equal(leaves.length, 5);

    lifecycle.stop({ leaveOnUnmount: false });
  });

  it("5. Respects multi-tab coordination inside controller: closing tab 1 keeps member online when tab 2 is active", async () => {
    const leaves: Array<{ sessionId: string; hasOther?: boolean }> = [];
    const fakeBackend = {
      async heartbeatPresence() {},
      async leavePresence(_u: string, sessionId: string, opts?: { hasOtherActiveSessions?: boolean }) {
        leaves.push({ sessionId, hasOther: opts?.hasOtherActiveSessions });
      },
    };

    const tab1 = createPresenceLifecycle({
      userId: "multi-user",
      trackOnline: true,
      sessionId: "tab-one-11111111",
      isActivePage: () => true,
      backend: fakeBackend,
    });
    const tab2 = createPresenceLifecycle({
      userId: "multi-user",
      trackOnline: true,
      sessionId: "tab-two-22222222",
      isActivePage: () => true,
      backend: fakeBackend,
    });

    tab1.start();
    tab2.start();
    assert.equal(getActiveTabCount("multi-user", Date.now(), storage), 2);

    // Tab 1 closes -> hasOtherActiveSessions MUST be true!
    tab1.onPageHideOrUnload();
    assert.equal(leaves.length, 1);
    assert.equal(leaves[0].hasOther, true);

    // Tab 2 closes -> hasOtherActiveSessions MUST be false -> marks offline!
    tab2.onPageHideOrUnload();
    assert.equal(leaves.length, 2);
    assert.equal(leaves[1].hasOther, false);

    tab1.stop({ leaveOnUnmount: false });
    tab2.stop({ leaveOnUnmount: false });
  });

  it("6. Verifies all UI screens use isUserOnline / countActiveOnlineUsers instead of raw profile.online", () => {
    const chatSrc = fs.readFileSync("src/pages/user/Chat.tsx", "utf-8");
    const homeSrc = fs.readFileSync("src/pages/public/Home.tsx", "utf-8");
    const discoverSrc = fs.readFileSync("src/pages/user/Discover.tsx", "utf-8");
    const matchesSrc = fs.readFileSync("src/pages/user/Matches.tsx", "utf-8");
    const overviewSrc = fs.readFileSync("src/pages/admin/Overview.tsx", "utf-8");
    const analyticsSrc = fs.readFileSync("src/pages/admin/Analytics.tsx", "utf-8");
    const usersSrc = fs.readFileSync("src/pages/admin/Users.tsx", "utf-8");
    const appSrc = fs.readFileSync("src/App.tsx", "utf-8");
    const authSrc = fs.readFileSync("src/context/AuthContext.tsx", "utf-8");

    assert.match(chatSrc, /isUserOnline\(p,\s*nowMs\)/);
    assert.match(chatSrc, /isUserOnline\(partner,\s*nowMs\)/);
    assert.doesNotMatch(chatSrc, /partner\.online\s*\?/);
    assert.doesNotMatch(chatSrc, /p\?\.online\s*\?/);

    assert.match(homeSrc, /isUserOnline\(profile,\s*nowMs\)/);
    assert.doesNotMatch(homeSrc, /\{profile\.online\s*&&/);

    assert.match(discoverSrc, /isUserOnline\(viewing,\s*nowMs\)/);
    assert.match(matchesSrc, /isUserOnline\(viewing\.profile,\s*nowMs\)/);

    assert.match(overviewSrc, /countActiveOnlineUsers\(users\)/);
    assert.match(overviewSrc, /usePresenceClock\(\)/);
    assert.match(analyticsSrc, /countActiveOnlineUsers\(users\)/);
    assert.match(analyticsSrc, /usePresenceClock\(\)/);

    assert.match(usersSrc, /isUserOnline\(liveDetailUser \?\? detailUser,\s*nowMs\)/);
    assert.doesNotMatch(usersSrc, /\{detailUser\.online\s*\?/);

    assert.match(appSrc, /<PresenceController\s*\/>/);
    assert.match(authSrc, /runLogoutPresenceCleanup\(\)/);
  });

  it("7. Verifies migration 051 security invariants (auth.uid(), RLS, indexes, 55s expiry, no client user_id trust)", () => {
    const sql = fs.readFileSync("db/migrations/051_realtime_presence_sessions.sql", "utf-8");
    assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.user_presence_sessions/i);
    assert.match(sql, /ENABLE ROW LEVEL SECURITY/i);
    assert.match(sql, /presence_heartbeat\(p_session_id text\)/i);
    assert.match(sql, /presence_leave\(p_session_id text\)/i);
    assert.match(sql, /v_uid\s+uuid\s*:=\s*auth\.uid\(\)/i);
    assert.match(sql, /SET search_path = pg_catalog, public, pg_temp/i);
    assert.match(sql, /interval '55 seconds'/i);
    assert.match(sql, /interval '2 minutes'/i);
    assert.match(sql, /REVOKE ALL ON FUNCTION public\.presence_heartbeat\(text\) FROM PUBLIC, anon/i);
    assert.match(sql, /REVOKE ALL ON FUNCTION public\.presence_leave\(text\) FROM PUBLIC, anon/i);
    assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.presence_heartbeat\(text\) TO authenticated/i);
    assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.presence_leave\(text\) TO authenticated/i);
  });
});
