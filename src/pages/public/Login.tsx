import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import { Field, Logo, inputCls } from "../../components/ui";
import { hasStoredAuthHint, useAuth } from "../../context/AuthContext";
import { friendlyAuthError, parseOAuthCallbackParams } from "../../lib/supabase/auth";

export default function Login() {
  const { login, loginWithOAuth, session, ready } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const oauthInFlightRef = useRef(false);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(() => {
    const stateErr = (location.state as { oauthError?: string } | null)?.oauthError;
    if (typeof stateErr === "string" && stateErr.trim()) return stateErr.trim();
    const urlParams = parseOAuthCallbackParams();
    if (urlParams.error || urlParams.errorDescription) {
      return friendlyAuthError(urlParams.errorDescription || urlParams.error || "Google sign-in failed.");
    }
    return "";
  });
  const [busy, setBusy] = useState(false);
  const [oauthBusy, setOauthBusy] = useState<"google" | null>(null);

  useEffect(() => {
    const stateErr = (location.state as { oauthError?: string } | null)?.oauthError;
    if (typeof stateErr === "string" && stateErr.trim()) {
      setError(stateErr.trim());
    }
  }, [location.state]);

  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) {
        oauthInFlightRef.current = false;
        setOauthBusy(null);
      }
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  useEffect(() => {
    if (session) {
      navigate(session.role === "admin" ? "/admin" : "/app", { replace: true });
    }
  }, [session, navigate]);

  if ((!ready && hasStoredAuthHint()) || session) {
    return null;
  }

  const handleOAuth = async (provider: "google") => {
    if (oauthInFlightRef.current || busy || oauthBusy !== null) return;
    oauthInFlightRef.current = true;
    setError("");
    setOauthBusy(provider);
    try {
      const r = await loginWithOAuth(provider);
      if (!r.ok) {
        oauthInFlightRef.current = false;
        setOauthBusy(null);
        setError(r.error);
      }
      // On success, keep button locked while the browser navigates to Google.
    } catch {
      oauthInFlightRef.current = false;
      setOauthBusy(null);
      setError("Could not start Google sign-in. Please try again.");
    }
  };

  const submitEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError("Please enter your email and password.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const r = await login(email.trim(), password);
      if (!r.ok) {
        setError(r.error);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center px-4 sm:px-5 py-12 sm:py-16 relative overflow-x-clip">
      <div className="absolute inset-0 auth-ambient-glow pointer-events-none" />
      <motion.div
        initial={{ opacity: 0, y: 28 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}
        className="relative w-full max-w-md"
      >
        <div className="text-center mb-8">
          <Logo size={52} />
          <h1 className="font-display text-3xl text-ivory mt-6">Welcome back</h1>
          <p className="text-sm text-ivory-dim/80 mt-2">Your story was waiting for you.</p>
        </div>

        <div className="glass-strong glow-border rounded-[1.75rem] p-5 sm:p-8 space-y-5">
          <form onSubmit={submitEmail} className="space-y-5">
            <Field label="Email address">
              <input
                className={inputCls}
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
              />
            </Field>
            <Field label="Password">
              <input
                className={inputCls}
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                autoComplete="current-password"
              />
            </Field>

            {error && (
              <p className="text-sm text-rosegold bg-burgundy/25 border border-burgundy-soft/40 rounded-xl px-4 py-3">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={busy || oauthBusy !== null}
              className="btn-gold rounded-full px-8 py-3.5 min-h-[48px] text-sm font-semibold w-full disabled:opacity-60"
            >
              {busy ? "Signing in…" : "Sign in"}
            </button>
          </form>

          {/* Social sign-in */}
          <div className="flex items-center gap-3 text-xs text-mist/70">
            <div className="h-px flex-1 bg-white/10" />
            <span className="uppercase tracking-[0.22em]">or continue with</span>
            <div className="h-px flex-1 bg-white/10" />
          </div>

          <div>
            <button
              type="button"
              disabled={busy || oauthBusy !== null}
              onClick={() => handleOAuth("google")}
              className="btn-ghost rounded-full px-4 py-3 min-h-[44px] w-full text-sm font-medium text-ivory hover:text-champagne flex items-center justify-center gap-2 disabled:opacity-60 touch-manipulation"
            >
              <span aria-hidden className="text-base font-bold text-champagne">G</span>
              <span>{oauthBusy === "google" ? "Redirecting…" : "Continue with Google"}</span>
            </button>
            <p className="mt-2 text-xs text-mist">New to Datevra? Read our <Link to="/privacy" className="text-champagne underline">Privacy Policy</Link> before continuing.</p>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-sm pt-1">
            <Link to="/forgot" className="text-mist hover:text-champagne transition-colors">
              Forgot password?
            </Link>
            <Link to="/register" className="text-champagne hover:text-rosegold transition-colors">
              Create account →
            </Link>
          </div>
        </div>

        <p className="text-center mt-6">
          <Link to="/" className="text-xs text-mist hover:text-ivory transition-colors">
            ← Back to home
          </Link>
        </p>
      </motion.div>
    </div>
  );
}
