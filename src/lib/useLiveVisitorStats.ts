import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { useBackend } from "./data";
import type { LiveVisitorStats } from "./presence";

export interface UseLiveVisitorStatsResult {
  stats: LiveVisitorStats | null;
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

/**
 * Admin-only hook providing real-time aggregate website visitor counts
 * (logged-in members + anonymous/logged-out guests across all pages).
 * Exposes zero personal information or visitor identities.
 */
export function useLiveVisitorStats(presenceTick: number): UseLiveVisitorStatsResult {
  const db = useBackend();
  const { session } = useAuth();
  const isAdmin = session?.role === "admin";
  const adminId = isAdmin ? session?.userId : undefined;

  const [stats, setStats] = useState<LiveVisitorStats | null>(null);
  const [loading, setLoading] = useState<boolean>(Boolean(isAdmin));
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const refresh = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  // Fetch authoritative aggregate counts on mount, explicit refresh, and each presence clock tick
  // so expired/crashed sessions (>55s) drop off cleanly even when traffic is quiet.
  useEffect(() => {
    if (!isAdmin || !adminId) return;
    let cancelled = false;
    db.getLiveVisitorStats(adminId)
      .then((res) => {
        if (cancelled) return;
        setStats(res);
        setError(null);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Unable to load live visitor count.");
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [db, isAdmin, adminId, presenceTick, reloadNonce]);

  // Subscribe to real-time updates (admin-only RLS table in Supabase; cross-tab events in demo mode).
  useEffect(() => {
    if (!isAdmin || !adminId) return;
    const unsub = db.subscribeLiveVisitors((incoming) => {
      if (incoming) {
        setStats(incoming);
        setError(null);
        setLoading(false);
        return;
      }
      db.getLiveVisitorStats(adminId)
        .then((res) => {
          setStats(res);
          setError(null);
          setLoading(false);
        })
        .catch(() => undefined);
    });
    return () => {
      unsub();
    };
  }, [db, isAdmin, adminId]);

  if (!isAdmin) {
    return { stats: null, loading: false, error: null, refresh };
  }

  return { stats, loading, error, refresh };
}
