import { useEffect } from "react";
import { useAuth } from "../context/AuthContext";
import { useBackend, type Backend } from "../lib/data";
import { isPagePresenceActive, PRESENCE_HEARTBEAT_INTERVAL_MS } from "../lib/presence";
import {
  createTabSessionId,
  PRESENCE_BROADCAST_CHANNEL,
  registerActiveTab,
  registerLogoutPresenceCleanup,
  unregisterActiveTab,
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

/**
 * Global authenticated presence controller mounted once inside AuthProvider.
 * Keeps member online presence accurate across public, member, onboarding, and admin routes.
 */
export default function PresenceController() {
  const { session, user } = useAuth();
  const db = useBackend();
  const userId = session?.userId ?? null;
  const trackOnline = user ? Boolean(user.online) : true;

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

  return null;
}
