import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Logo } from "../../components/ui";
import { useAuth } from "../../context/AuthContext";
import { isSupabaseConfigured } from "../../lib/supabase";
import { supaCompleteOAuthCallback } from "../../lib/supabase/auth";

/**
 * Dedicated OAuth redirect handler (`/auth/callback`).
 * Exchanges the PKCE authorization code (or ingests hash session tokens),
 * keeps new users at photo setup until their member profile is saved,
 * refreshes AuthContext, and navigates straight to `/app` (or `/admin` for admins).
 */
export default function AuthCallback() {
  const { refresh, session, ready, pendingProfileId, profileUnavailable } = useAuth();
  const navigate = useNavigate();
  const callbackRef = useRef<ReturnType<typeof supaCompleteOAuthCallback> | null>(null);
  const [completed, setCompleted] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {

    let active = true;
    (async () => {
      if (!isSupabaseConfigured) {
        if (!active) return;
        navigate("/login", {
          replace: true,
          state: { oauthError: "Google sign-in requires a live Supabase connection." },
        });
        return;
      }

      callbackRef.current ??= supaCompleteOAuthCallback();
      const result = await callbackRef.current;
      if (!active) return;

      if (!result.ok) {
        const msg = result.error ?? "Google sign-in failed. Please try again.";
        setError(msg);
        navigate("/login", { replace: true, state: { oauthError: msg } });
        return;
      }

      await refresh();
      if (!active) return;
      setCompleted(true);
    })();

    return () => {
      active = false;
    };
  }, [navigate, refresh]);

  // Once AuthContext has synced the authenticated session, redirect to the right destination.
  useEffect(() => {
    if (!completed || !ready) return;
    if (pendingProfileId || profileUnavailable) {
      navigate("/app", { replace: true });
    } else if (session) {
      navigate(session.role === "admin" ? "/admin" : "/app", { replace: true });
    } else {
      navigate("/login", {
        replace: true,
        state: { oauthError: "Google sign-in could not establish a session. Please try again." },
      });
    }
  }, [completed, ready, session, pendingProfileId, profileUnavailable, navigate]);

  return (
    <div className="min-h-screen flex items-center justify-center px-4 sm:px-5 py-12 relative overflow-x-clip">
      <div className="absolute inset-0 auth-ambient-glow pointer-events-none" />
      <div className="relative w-full max-w-md text-center space-y-5">
        <Logo size={52} />
        {error ? (
          <div className="glass-strong glow-border rounded-[1.75rem] p-6 space-y-4">
            <p className="text-sm text-rosegold bg-burgundy/25 border border-burgundy-soft/40 rounded-xl px-4 py-3">
              {error}
            </p>
            <Link to="/login" className="btn-gold rounded-full px-6 py-3 text-sm font-semibold inline-block">
              Back to sign in
            </Link>
          </div>
        ) : (
          <div className="space-y-3">
            <h1 className="font-display text-2xl text-ivory">Completing Google sign-in…</h1>
            <p className="text-xs font-mono uppercase tracking-widest text-champagne/75 animate-pulse">
              Verifying your account
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
