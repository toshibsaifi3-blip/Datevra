import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import { Field, Logo, inputCls } from "../../components/ui";
import { hasStoredAuthHint, useAuth } from "../../context/AuthContext";
import {
  COUNTRY_CODES,
  DEFAULT_COUNTRY_CODE,
  validatePhoneNumber,
} from "../../lib/phone";

export default function Login() {
  const { login, loginWithOAuth, sendPhoneOtp, verifyPhoneOtp, session, ready } = useAuth();
  const navigate = useNavigate();

  const [mode, setMode] = useState<"email" | "phone">("email");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [countryCode, setCountryCode] = useState(DEFAULT_COUNTRY_CODE);
  const [phoneDigits, setPhoneDigits] = useState("");
  const [phoneE164, setPhoneE164] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [oauthBusy, setOauthBusy] = useState<"google" | "apple" | null>(null);

  useEffect(() => {
    if (session) {
      navigate(session.role === "admin" ? "/admin" : "/app", { replace: true });
    }
  }, [session, navigate]);

  if ((!ready && hasStoredAuthHint()) || session) {
    return null;
  }

  const handleOAuth = async (provider: "google" | "apple") => {
    setError("");
    setNotice("");
    setOauthBusy(provider);
    try {
      const r = await loginWithOAuth(provider);
      if (!r.ok) {
        setError(r.error);
      }
    } finally {
      setOauthBusy(null);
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
    setNotice("");
    try {
      const r = await login(email.trim(), password);
      if (!r.ok) {
        setError(r.error);
      }
    } finally {
      setBusy(false);
    }
  };

  const submitPhone = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setNotice("");

    if (!otpSent) {
      const check = validatePhoneNumber(countryCode, phoneDigits);
      if (!check.ok) {
        setError(check.error);
        return;
      }
      setBusy(true);
      try {
        const r = await sendPhoneOtp(check.e164);
        if (!r.ok) {
          setError(r.error);
          return;
        }
        setPhoneE164(check.e164);
        setOtpSent(true);
        setOtpCode("");
        setNotice(r.notice || `We sent a 6-digit SMS code to ${check.e164}.`);
      } finally {
        setBusy(false);
      }
      return;
    }

    const token = otpCode.replace(/\D/g, "");
    if (token.length !== 6) {
      setError("Please enter the 6-digit SMS code.");
      return;
    }
    setBusy(true);
    try {
      const r = await verifyPhoneOtp(phoneE164, token);
      if (!r.ok) {
        setError(r.error);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center px-4 sm:px-5 py-12 sm:py-16 relative overflow-x-clip">
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(110,27,46,0.35),transparent_65%)]" />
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

        <div className="glass-strong rounded-[1.75rem] p-5 sm:p-8 space-y-5">
          {/* Method toggle: Email vs Phone OTP */}
          <div className="grid grid-cols-2 gap-2 p-1 rounded-2xl bg-white/[0.04] border border-white/10">
            <button
              type="button"
              onClick={() => {
                setMode("email");
                setError("");
                setNotice("");
              }}
              className={`rounded-xl py-2.5 px-3 text-xs sm:text-sm font-semibold transition-all ${
                mode === "email"
                  ? "bg-gradient-to-r from-rosegold/30 to-champagne/25 text-ivory border border-champagne/40"
                  : "text-mist hover:text-ivory"
              }`}
            >
              Email
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("phone");
                setError("");
                setNotice("");
              }}
              className={`rounded-xl py-2.5 px-3 text-xs sm:text-sm font-semibold transition-all ${
                mode === "phone"
                  ? "bg-gradient-to-r from-rosegold/30 to-champagne/25 text-ivory border border-champagne/40"
                  : "text-mist hover:text-ivory"
              }`}
            >
              Phone OTP
            </button>
          </div>

          {mode === "email" ? (
            <form onSubmit={submitEmail} className="space-y-5">
              <Field label="Email address">
                <input
                  className={inputCls}
                  type="email"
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
                className="btn-gold rounded-full px-8 py-3.5 text-sm font-semibold w-full disabled:opacity-60"
              >
                {busy ? "Signing in…" : "Sign in"}
              </button>
            </form>
          ) : (
            <form onSubmit={submitPhone} className="space-y-5">
              <Field label="Phone number" hint="Select country code and enter your mobile number">
                <div className="grid grid-cols-[minmax(115px,138px)_1fr] gap-2">
                  <select
                    aria-label="Country dial code"
                    className={inputCls}
                    value={countryCode}
                    disabled={otpSent}
                    onChange={(e) => setCountryCode(e.target.value)}
                  >
                    {COUNTRY_CODES.map((c) => (
                      <option key={c.code} value={c.code} className="bg-onyx text-ivory">
                        {c.iso} {c.code}
                      </option>
                    ))}
                  </select>
                  <input
                    className={inputCls}
                    type="tel"
                    inputMode="numeric"
                    disabled={otpSent}
                    value={phoneDigits}
                    onChange={(e) => setPhoneDigits(e.target.value.replace(/[^\d\s-]/g, "").slice(0, 15))}
                    placeholder="98765 43210"
                    autoComplete="tel-national"
                  />
                </div>
              </Field>

              {otpSent && (
                <Field label="6-digit SMS code" hint={`Sent to ${phoneE164}`}>
                  <input
                    className={`${inputCls} text-center text-xl tracking-[0.35em] font-mono`}
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    placeholder="••••••"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                  />
                </Field>
              )}

              {notice && (
                <p className="text-sm text-champagne bg-champagne/10 border border-champagne/30 rounded-xl px-4 py-3">
                  {notice}
                </p>
              )}

              {error && (
                <p className="text-sm text-rosegold bg-burgundy/25 border border-burgundy-soft/40 rounded-xl px-4 py-3">
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={busy || oauthBusy !== null}
                className="btn-gold rounded-full px-8 py-3.5 text-sm font-semibold w-full disabled:opacity-60"
              >
                {busy
                  ? otpSent
                    ? "Verifying…"
                    : "Sending code…"
                  : otpSent
                    ? "Verify & sign in"
                    : "Send SMS code"}
              </button>

              {otpSent && (
                <button
                  type="button"
                  onClick={() => {
                    setOtpSent(false);
                    setOtpCode("");
                    setNotice("");
                    setError("");
                  }}
                  className="text-xs text-mist hover:text-ivory transition-colors block mx-auto"
                >
                  ← Change phone number
                </button>
              )}
            </form>
          )}

          {/* Social sign-in */}
          <div className="flex items-center gap-3 text-xs text-mist/70">
            <div className="h-px flex-1 bg-white/10" />
            <span className="uppercase tracking-[0.22em]">or continue with</span>
            <div className="h-px flex-1 bg-white/10" />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              disabled={busy || oauthBusy !== null}
              onClick={() => handleOAuth("google")}
              className="btn-ghost rounded-full px-4 py-3 min-h-[44px] text-sm font-medium text-ivory hover:text-champagne flex items-center justify-center gap-2 disabled:opacity-60 touch-manipulation"
            >
              <span aria-hidden className="text-base font-bold text-champagne">G</span>
              <span>{oauthBusy === "google" ? "Redirecting…" : "Google"}</span>
            </button>
            <button
              type="button"
              disabled={busy || oauthBusy !== null}
              onClick={() => handleOAuth("apple")}
              className="btn-ghost rounded-full px-4 py-3 min-h-[44px] text-sm font-medium text-ivory hover:text-champagne flex items-center justify-center gap-2 disabled:opacity-60 touch-manipulation"
            >
              <span aria-hidden className="text-base"></span>
              <span>{oauthBusy === "apple" ? "Redirecting…" : "Apple"}</span>
            </button>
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
