import { useEffect, useState } from "react";
import type { UserProfile } from "./types";

/**
 * Heartbeat interval while the member has an active, visible, focused,
 * online Datevra tab (18 seconds).
 */
export const PRESENCE_HEARTBEAT_INTERVAL_MS = 18_000;

/**
 * Server-side & client-side presence expiry window (55 seconds).
 * A member is considered ONLINE only when they have enabled online visibility
 * (profile.online !== false) AND their verifiable activity timestamp (lastActive)
 * was recorded within this 55-second window.
 */
export const ONLINE_PRESENCE_THRESHOLD_MS = 55_000;

/**
 * Amount to backdate lastActive when a member's last active session leaves
 * (tab hidden, blurred, closed, or signed out) so presence flips OFFLINE immediately.
 */
export const PRESENCE_OFFLINE_BACKDATE_MS = 120_000;

/**
 * Client re-evaluation interval so expired presence flips offline cleanly even
 * if a remote member drops off the network without sending a leave event.
 */
export const PRESENCE_CLOCK_TICK_MS = 10_000;

/** Allow minor client/server clock skew without falsely expiring fresh heartbeats. */
export const PRESENCE_FUTURE_SKEW_MS = 60_000;

/**
 * Anonymous website visitor heartbeat interval and expiry window.
 * Kept aligned with logged-in member presence so crashed or abandoned tabs expire reliably.
 */
export const VISITOR_HEARTBEAT_INTERVAL_MS = PRESENCE_HEARTBEAT_INTERVAL_MS;
export const VISITOR_PRESENCE_THRESHOLD_MS = ONLINE_PRESENCE_THRESHOLD_MS;

/** Anonymous, aggregate-only live visitor snapshot returned exclusively to authorized admins. */
export interface LiveVisitorStats {
  total: number;
  members: number;
  guests: number;
  windowSeconds: number;
  updatedAt: string;
}

/**
 * Returns true ONLY when the current browser tab is visible, focused, and online.
 */
export function isPagePresenceActive(): boolean {
  if (typeof document === "undefined") return false;
  if (document.visibilityState !== "visible") return false;
  if (typeof document.hasFocus === "function" && !document.hasFocus()) return false;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
  return true;
}

/**
 * Returns true when a website visitor tab is actively visible and online.
 * Does not require window focus so visitors reading Datevra with another window
 * or browser toolbar focused stay counted, while hidden/minimized/closed tabs leave.
 */
export function isPageVisitorActive(): boolean {
  if (typeof document === "undefined") return false;
  if (document.visibilityState !== "visible") return false;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
  return true;
}

/**
 * Checks whether a user profile is currently considered ONLINE based on
 * privacy preference (user.online) and verifiable recent activity within 55s.
 */
export function isUserOnline(
  user: Pick<UserProfile, "online" | "lastActive"> | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!user || !user.online) return false;
  if (!user.lastActive) return false;

  const lastActiveMs = Date.parse(user.lastActive);
  if (Number.isNaN(lastActiveMs)) return false;

  const ageMs = nowMs - lastActiveMs;
  if (ageMs < -PRESENCE_FUTURE_SKEW_MS) return false;

  return ageMs <= ONLINE_PRESENCE_THRESHOLD_MS;
}

/**
 * Calculates the count of verifiable active online members across an array of profiles.
 * Shared across Admin Overview, Admin Analytics, and real-time UI indicators.
 */
export function countActiveOnlineUsers(users: UserProfile[], nowMs: number = Date.now()): number {
  return users.filter((u) => isUserOnline(u, nowMs)).length;
}

/**
 * Lightweight clock hook that periodically triggers re-evaluation of
 * isUserOnline() while the viewing tab is visible.
 */
export function usePresenceClock(intervalMs: number = PRESENCE_CLOCK_TICK_MS): number {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const syncNow = () => setNowMs(Date.now());
    const id = window.setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        syncNow();
      }
    }, intervalMs);

    const onVisibilityOrFocus = () => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        syncNow();
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityOrFocus);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("focus", onVisibilityOrFocus);
    }

    return () => {
      window.clearInterval(id);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityOrFocus);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", onVisibilityOrFocus);
      }
    };
  }, [intervalMs]);

  return nowMs;
}
