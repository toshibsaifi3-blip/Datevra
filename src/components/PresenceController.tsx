import { useEffect, useRef } from "react";
import { useAuth } from "../context/AuthContext";
import { useBackend, type Backend } from "../lib/data";
import {
  isPagePresenceActive,
  isPageVisitorActive,
  PRESENCE_HEARTBEAT_INTERVAL_MS,
  VISITOR_HEARTBEAT_INTERVAL_MS,
} from "../lib/presence";
import {
  createTabSessionId,
  getOrCreateVisitorId,
  PRESENCE_BROADCAST_CHANNEL,
  registerActiveTab,
  registerActiveVisitorTab,
  registerLogoutPresenceCleanup,
  unregisterActiveTab,
  unregisterActiveVisitorTab,
  VISITOR_BROADCAST_CHANNEL,
} from "../lib/presenceSession";

const BLUR_GRACE_MS = 200;
const MIN_RESEND_GAP_MS = 2_000;

export interface PresenceLifecycleDeps {
  userId: string;
  trackOnline: boolean;
  sessionId?: string;
  backend: Pick<Backend, "heartbeatPresence" | "leavePresence">;
  isActivePage?: () => boolean;
  heartbeatIntervalMs?: number;
  blurGraceMs?: number;
}

/**
 * Pure, testable presence lifecycle controller managing active tab registration,
 * interval heartbeats, blur/visibility/network transitions, keepalive close, and logout cleanup.
 */
export function createPresenceLifecycle(deps: PresenceLifecycleDeps) {
  const {
    userId,
    trackOnline,
    backend,
    sessionId = createTabSessionId(),
    isActivePage = isPagePresenceActive,
    heartbeatIntervalMs = PRESENCE_HEARTBEAT_INTERVAL_MS,
    blurGraceMs = BLUR_GRACE_MS,
  } = deps;

  let active = false;
  let leaveSent = false;
  let destroyed = false;
  let lastHeartbeatAt = 0;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let blurTimer: ReturnType<typeof setTimeout> | null = null;

  let channel: BroadcastChannel | null = null;
  try {
    if (typeof BroadcastChannel !== "undefined") {
      channel = new BroadcastChannel(PRESENCE_BROADCAST_CHANNEL);
    }
  } catch {
    channel = null;
  }

  const clearHeartbeatTimer = () => {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const clearBlurTimer = () => {
    if (blurTimer !== null) {
      clearTimeout(blurTimer);
      blurTimer = null;
    }
  };

  const sendHeartbeat = (force = false) => {
    if (destroyed || !trackOnline || !isActivePage()) return;
    const now = Date.now();
    if (!force && now - lastHeartbeatAt < MIN_RESEND_GAP_MS) return;
    lastHeartbeatAt = now;
    registerActiveTab(userId, sessionId, now);
    leaveSent = false;
    void backend.heartbeatPresence(userId, sessionId, { trackOnline }).catch(() => undefined);
  };

  const goActive = () => {
    if (destroyed) return;
    clearBlurTimer();
    if (!trackOnline) {
      goInactive({ keepalive: false });
      return;
    }
    if (!isActivePage()) return;

    const wasInactive = !active;
    active = true;
    sendHeartbeat(wasInactive);

    if (heartbeatTimer === null) {
      heartbeatTimer = setInterval(() => {
        if (!isActivePage()) {
          goInactive({ keepalive: false });
          return;
        }
        sendHeartbeat(true);
      }, heartbeatIntervalMs);
    }
  };

  const goInactive = (options: { keepalive: boolean; force?: boolean }) => {
    clearBlurTimer();
    clearHeartbeatTimer();
    const wasActive = active;
    active = false;

    const remainingTabs = unregisterActiveTab(userId, sessionId);
    if (!wasActive && leaveSent && !options.force) return;
    leaveSent = true;

    try {
      channel?.postMessage({ type: "tab-left", userId, sessionId });
    } catch {
      /* ignore channel errors */
    }

    return backend
      .leavePresence(userId, sessionId, {
        keepalive: options.keepalive,
        hasOtherActiveSessions: remainingTabs > 0,
      })
      .catch(() => undefined);
  };

  const onVisibilityChange = () => {
    if (destroyed) return;
    if (typeof document !== "undefined" && document.visibilityState === "visible") {
      if (isActivePage()) goActive();
    } else {
      void goInactive({ keepalive: false });
    }
  };

  const onFocus = () => {
    if (destroyed) return;
    if (isActivePage()) goActive();
  };

  const onBlur = () => {
    if (destroyed) return;
    clearBlurTimer();
    blurTimer = setTimeout(() => {
      blurTimer = null;
      if (!isActivePage()) {
        void goInactive({ keepalive: false });
      }
    }, blurGraceMs);
  };

  const onOnline = () => {
    if (destroyed) return;
    if (isActivePage()) goActive();
  };

  const onOffline = () => {
    if (destroyed) return;
    void goInactive({ keepalive: false });
  };

  const onPageHideOrUnload = () => {
    if (destroyed) return;
    void goInactive({ keepalive: true });
  };

  const onChannelMessage = (evt: MessageEvent) => {
    if (destroyed) return;
    const data = evt.data as { type?: string; userId?: string; sessionId?: string } | null;
    if (data?.type === "tab-left" && data.userId === userId && data.sessionId !== sessionId && active && isActivePage()) {
      registerActiveTab(userId, sessionId);
    }
  };

  const start = () => {
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("focus", onFocus);
      window.addEventListener("blur", onBlur);
      window.addEventListener("online", onOnline);
      window.addEventListener("offline", onOffline);
      window.addEventListener("pagehide", onPageHideOrUnload);
      window.addEventListener("beforeunload", onPageHideOrUnload);
    }
    if (channel) {
      channel.addEventListener("message", onChannelMessage);
    }

    if (trackOnline && isActivePage()) {
      goActive();
    } else {
      void goInactive({ keepalive: false, force: !trackOnline });
    }
  };

  const logoutCleanup = async () => {
    await goInactive({ keepalive: false, force: true });
  };

  const stop = (options?: { leaveOnUnmount?: boolean }) => {
    destroyed = true;
    clearBlurTimer();
    clearHeartbeatTimer();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("pagehide", onPageHideOrUnload);
      window.removeEventListener("beforeunload", onPageHideOrUnload);
    }
    if (channel) {
      channel.removeEventListener("message", onChannelMessage);
      try {
        channel.close();
      } catch {
        /* ignore */
      }
      channel = null;
    }
    const remainingTabs = unregisterActiveTab(userId, sessionId);
    if (options?.leaveOnUnmount && active) {
      active = false;
      void backend
        .leavePresence(userId, sessionId, {
          keepalive: true,
          hasOtherActiveSessions: remainingTabs > 0,
        })
        .catch(() => undefined);
    }
  };

  return {
    sessionId,
    start,
    stop,
    logoutCleanup,
    onVisibilityChange,
    onFocus,
    onBlur,
    onOnline,
    onOffline,
    onPageHideOrUnload,
    isActive: () => active,
  };
}

export interface VisitorPresenceLifecycleDeps {
  visitorId?: string;
  sessionId?: string;
  backend: Pick<Backend, "heartbeatVisitor" | "leaveVisitor">;
  isActivePage?: () => boolean;
  heartbeatIntervalMs?: number;
}

/**
 * Pure, testable website visitor presence controller mounted globally across all pages.
 * Tracks both logged-out/anonymous visitors and logged-in members using an opaque
 * browser visitor ID + per-tab session ID so multiple tabs deduplicate accurately.
 */
export function createVisitorPresenceLifecycle(deps: VisitorPresenceLifecycleDeps) {
  const {
    backend,
    visitorId = getOrCreateVisitorId(),
    sessionId = createTabSessionId(),
    isActivePage = isPageVisitorActive,
    heartbeatIntervalMs = VISITOR_HEARTBEAT_INTERVAL_MS,
  } = deps;

  let active = false;
  let leaveSent = false;
  let destroyed = false;
  let lastHeartbeatAt = 0;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  let channel: BroadcastChannel | null = null;
  try {
    if (typeof BroadcastChannel !== "undefined") {
      channel = new BroadcastChannel(VISITOR_BROADCAST_CHANNEL);
    }
  } catch {
    channel = null;
  }

  const clearHeartbeatTimer = () => {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const sendHeartbeat = (force = false) => {
    if (destroyed || !isActivePage()) return;
    if (typeof backend.heartbeatVisitor !== "function") return;
    const now = Date.now();
    if (!force && now - lastHeartbeatAt < MIN_RESEND_GAP_MS) return;
    lastHeartbeatAt = now;
    registerActiveVisitorTab(visitorId, sessionId, now);
    leaveSent = false;
    void backend.heartbeatVisitor(visitorId, sessionId).catch(() => undefined);
  };

  const goActive = (forceHeartbeat = false) => {
    if (destroyed) return;
    if (!isActivePage()) return;

    const wasInactive = !active;
    active = true;
    sendHeartbeat(wasInactive || forceHeartbeat);

    if (heartbeatTimer === null) {
      heartbeatTimer = setInterval(() => {
        if (!isActivePage()) {
          void goInactive({ keepalive: false });
          return;
        }
        sendHeartbeat(true);
      }, heartbeatIntervalMs);
    }
  };

  const goInactive = (options: { keepalive: boolean; force?: boolean }) => {
    clearHeartbeatTimer();
    const wasActive = active;
    active = false;

    unregisterActiveVisitorTab(visitorId, sessionId);
    if (!wasActive && leaveSent && !options.force) return;
    leaveSent = true;

    try {
      channel?.postMessage({ type: "visitor-tab-left", visitorId, sessionId });
    } catch {
      /* ignore channel errors */
    }

    if (typeof backend.leaveVisitor !== "function") return;
    return backend
      .leaveVisitor(visitorId, sessionId, { keepalive: options.keepalive })
      .catch(() => undefined);
  };

  const onVisibilityChange = () => {
    if (destroyed) return;
    if (typeof document !== "undefined" && document.visibilityState === "visible") {
      if (isActivePage()) goActive();
    } else {
      void goInactive({ keepalive: false });
    }
  };

  const onOnline = () => {
    if (destroyed) return;
    if (isActivePage()) goActive();
  };

  const onOffline = () => {
    if (destroyed) return;
    void goInactive({ keepalive: false });
  };

  const onPageShow = () => {
    if (destroyed) return;
    if (isActivePage()) goActive(true);
  };

  const onPageHideOrUnload = () => {
    if (destroyed) return;
    void goInactive({ keepalive: true });
  };

  const onChannelMessage = (evt: MessageEvent) => {
    if (destroyed) return;
    const data = evt.data as { type?: string; visitorId?: string; sessionId?: string } | null;
    if (
      data?.type === "visitor-tab-left" &&
      data.visitorId === visitorId &&
      data.sessionId !== sessionId &&
      active &&
      isActivePage()
    ) {
      registerActiveVisitorTab(visitorId, sessionId);
    }
  };

  const start = () => {
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("online", onOnline);
      window.addEventListener("offline", onOffline);
      window.addEventListener("pageshow", onPageShow);
      window.addEventListener("pagehide", onPageHideOrUnload);
      window.addEventListener("beforeunload", onPageHideOrUnload);
    }
    if (channel) {
      channel.addEventListener("message", onChannelMessage);
    }

    if (isActivePage()) {
      goActive(true);
    }
  };

  const refreshAuthState = () => {
    if (destroyed || !active || !isActivePage()) return;
    sendHeartbeat(true);
  };

  const stop = (options?: { leaveOnUnmount?: boolean }) => {
    destroyed = true;
    clearHeartbeatTimer();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("pagehide", onPageHideOrUnload);
      window.removeEventListener("beforeunload", onPageHideOrUnload);
    }
    if (channel) {
      channel.removeEventListener("message", onChannelMessage);
      try {
        channel.close();
      } catch {
        /* ignore */
      }
      channel = null;
    }
    unregisterActiveVisitorTab(visitorId, sessionId);
    if (options?.leaveOnUnmount && active) {
      active = false;
      if (typeof backend.leaveVisitor === "function") {
        void backend.leaveVisitor(visitorId, sessionId, { keepalive: true }).catch(() => undefined);
      }
    }
  };

  return {
    visitorId,
    sessionId,
    start,
    stop,
    refreshAuthState,
    onVisibilityChange,
    onOnline,
    onOffline,
    onPageHideOrUnload,
    isActive: () => active,
  };
}

let activeVisitorRefreshFn: (() => void) | null = null;

/**
 * Global presence controller mounted once inside AuthProvider.
 * - Authenticated member presence runs whenever signed in (unchanged).
 * - Live website visitor tracking runs across all pages for both guests and members.
 */
export default function PresenceController() {
  const { session, user } = useAuth();
  const db = useBackend();
  const userId = session?.userId ?? null;
  const isAuthenticated = Boolean(userId);
  const trackOnline = user ? Boolean(user.online) : true;
  const prevAuthRef = useRef(isAuthenticated);

  // Existing authenticated member presence (preserved intact)
  useEffect(() => {
    if (!userId) return;
    const lifecycle = createPresenceLifecycle({
      userId,
      trackOnline,
      backend: db,
    });
    lifecycle.start();
    const unregisterLogout = registerLogoutPresenceCleanup(() => lifecycle.logoutCleanup());
    return () => {
      unregisterLogout();
      lifecycle.stop({ leaveOnUnmount: true });
    };
  }, [userId, trackOnline, db]);

  // Global live website visitor tracking (anonymous + logged-in, deduplicated per browser)
  useEffect(() => {
    const lifecycle = createVisitorPresenceLifecycle({ backend: db });
    lifecycle.start();
    activeVisitorRefreshFn = () => lifecycle.refreshAuthState();
    return () => {
      activeVisitorRefreshFn = null;
      lifecycle.stop({ leaveOnUnmount: true });
    };
  }, [db]);

  // Re-send a single visitor heartbeat immediately when auth state flips (guest <-> member)
  // without resetting tab identity or causing double-counts.
  useEffect(() => {
    if (prevAuthRef.current === isAuthenticated) return;
    prevAuthRef.current = isAuthenticated;
    activeVisitorRefreshFn?.();
  }, [isAuthenticated]);

  return null;
}
