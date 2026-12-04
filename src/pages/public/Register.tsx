import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import { Field, Logo, inputCls } from "../../components/ui";
import { IndiaLocationPicker } from "../../components/IndiaLocationPicker";
import { CITIES } from "../../data/seed";
import { hasStoredAuthHint, useAuth } from "../../context/AuthContext";
import {
  COUNTRY_CODES,
  DEFAULT_COUNTRY_CODE,
  validatePhoneNumber,
} from "../../lib/phone";
import type { Gender, InterestedIn } from "../../lib/types";

export default function Register() {
  const {
    register,
    loginWithOAuth,
    sendPhoneOtp,
    verifyPhoneOtp,
    verifySignupOtp,
    resendSignupOtp,
    isDesignatedAdminOnly,
    ready,
  } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (ready && isDesignatedAdminOnly) {
      navigate("/admin", { replace: true });
    }
  }, [ready, isDesignatedAdminOnly, navigate]);

  const [authMethod, setAuthMethod] = useState<"email" | "phone">("email");
  const [step, setStep] = useState<"details" | "otp" | "phone_otp">("details");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [countryCode, setCountryCode] = useState(DEFAULT_COUNTRY_CODE);
  const [phoneDigits, setPhoneDigits] = useState("");
  const [verifiedPhoneE164, setVerifiedPhoneE164] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [age, setAge] = useState("");
  const [gender, setGender] = useState<Gender>("woman");
  const [interestedIn, setInterestedIn] = useState<InterestedIn>("everyone");
  const [city, setCity] = useState(CITIES[0]);
  const [terms, setTerms] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [oauthBusy, setOauthBusy] = useState<"google" | "apple" | null>(null);

  // OTP step state (Email & Phone)
  const [code, setCode] = useState("");
  const [otpError, setOtpError] = useState("");
  const [otpBusy, setOtpBusy] = useState(false);
  const [resendBusy, setResendBusy] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [resendNotice, setResendNotice] = useState("");

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = setTimeout(() => setResendCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [resendCooldown]);

  if ((!ready && hasStoredAuthHint()) || (ready && isDesignatedAdminOnly)) {
    return null;
  }

  const handleOAuth = async (provider: "google" | "apple") => {
    setError("");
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

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firstName.trim()) return setError("Please tell us your first name.");
    if (!lastName.trim()) return setError("Please tell us your last name.");

    const phoneCheck = validatePhoneNumber(countryCode, phoneDigits);
    if (!phoneCheck.ok) return setError(phoneCheck.error);

    const ageNum = Number(age);
    if (!age || Number.isNaN(ageNum)) return setError("Please enter your age.");
    if (ageNum < 18 || ageNum > 100) return setError("You must be between 18 and 100 to join Datevra.");
    if (!terms) return setError("Please accept the Terms of Service to continue.");

    if (authMethod === "phone") {
      setBusy(true);
      setError("");
      try {
        const r = await sendPhoneOtp(phoneCheck.e164);
        if (!r.ok) {
          setError(r.error);
          return;
        }
        setVerifiedPhoneE164(phoneCheck.e164);
        setCode("");
        setOtpError("");
        setResendNotice("");
        setResendCooldown(30);
        setStep("phone_otp");
      } finally {
        setBusy(false);
      }
      return;
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))
      return setError("Please enter a valid email address.");
    if (password.length < 8)
      return setError("Your password needs at least 8 characters.");

    setBusy(true);
    setError("");
    const normalizedEmail = email.trim().toLowerCase();
    try {
      const r = await register({
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        phone: phoneCheck.e164,
        email: normalizedEmail,
        password,
        age: ageNum,
        gender,
        interestedIn,
        city,
      });
      if (!r.ok) {
        setError(r.error);
        return;
      }
      if (r.notice) {
        // Email OTP required — move to the verification step.
        setVerifiedPhoneE164(phoneCheck.e164);
        setStep("otp");
        setCode("");
        setOtpError("");
        setResendNotice("");
        setResendCooldown(30);
        return;
      }
      navigate("/onboarding", { replace: true });
    } finally {
      setBusy(false);
    }
  };

  const submitOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = code.replace(/\D/g, "");
    if (token.length !== 6) {
      setOtpError(
        step === "phone_otp"
          ? "Please enter the 6-digit SMS code sent to your phone."
          : "Please enter the 6-digit code from your email.",
      );
      return;
    }
    setOtpBusy(true);
    setOtpError("");
    try {
      const profilePayload = {
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        phone: verifiedPhoneE164 || undefined,
        age: Number(age),
        gender,
        interestedIn,
        city,
      };
      const r =
        step === "phone_otp"
          ? await verifyPhoneOtp(verifiedPhoneE164, token, profilePayload)
          : await verifySignupOtp(email.trim().toLowerCase(), token, profilePayload);
      if (!r.ok) {
        setOtpError(r.error);
        return;
      }
      navigate("/onboarding", { replace: true });
    } finally {
      setOtpBusy(false);
    }
  };

  const resend = async () => {
    if (resendCooldown > 0 || resendBusy) return;
    setResendBusy(true);
    setOtpError("");
    setResendNotice("");
    try {
      const r =
        step === "phone_otp"
          ? await sendPhoneOtp(verifiedPhoneE164)
          : await resendSignupOtp(email.trim().toLowerCase());
      if (!r.ok) {
        setOtpError(r.error);
        return;
      }
      setResendNotice(
        step === "phone_otp"
          ? "A new SMS code is on its way."
          : "A new code is on its way — check your inbox.",
      );
      setResendCooldown(60);
    } finally {
      setResendBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center px-4 sm:px-5 py-12 sm:py-16 relative overflow-x-clip">
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(110,27,46,0.35),transparent_65%)]" />
      <motion.div
        initial={{ opacity: 0, y: 28 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}
        className="relative w-full max-w-lg"
      >
        <div className="text-center mb-8">
          <Logo size={52} />
          <h1 className="font-display text-3xl text-ivory mt-6">
            {step === "otp"
              ? "Check your inbox"
              : step === "phone_otp"
                ? "Verify your phone"
                : "Begin your story"}
          </h1>
          <p className="text-sm text-ivory-dim/80 mt-2 break-words">
            {step === "otp"
              ? `We sent a 6-digit code to ${email.trim()}. It expires soon.`
              : step === "phone_otp"
                ? `We sent a 6-digit SMS code to ${verifiedPhoneE164}.`
                : "Free to join · 18+ only · takes two minutes"}
          </p>
        </div>

        {step === "otp" || step === "phone_otp" ? (
          <form onSubmit={submitOtp} className="glass-strong rounded-[1.75rem] p-5 sm:p-8 space-y-5">
            <Field label="Verification code" hint="6 digits">
              <input
                className={`${inputCls} text-center text-xl sm:text-2xl tracking-[0.28em] sm:tracking-[0.5em] font-mono`}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                placeholder="••••••"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
              />
            </Field>

            {otpError && (
              <p className="text-sm text-rosegold bg-burgundy/25 border border-burgundy-soft/40 rounded-xl px-4 py-3">
                {otpError}
              </p>
            )}

            {resendNotice && (
              <p className="text-sm text-champagne bg-champagne/10 border border-champagne/30 rounded-xl px-4 py-3">
                {resendNotice}
              </p>
            )}

            <button
              type="submit"
              disabled={otpBusy}
              className="btn-gold rounded-full px-8 py-3.5 text-sm font-semibold w-full disabled:opacity-60"
            >
              {otpBusy ? "Verifying…" : "Verify & continue"}
            </button>

            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <button
                type="button"
                onClick={() => setStep("details")}
                className="text-mist hover:text-ivory transition-colors py-1"
              >
                ← {step === "phone_otp" ? "Wrong phone? Go back" : "Wrong email? Go back"}
              </button>
              <button
                type="button"
                onClick={resend}
                disabled={resendCooldown > 0 || resendBusy}
                className="text-champagne hover:text-rosegold transition-colors disabled:opacity-50 py-1"
              >
                {resendBusy
                  ? "Sending…"
                  : resendCooldown > 0
                    ? `Resend code in ${resendCooldown}s`
                    : "Resend code"}
              </button>
            </div>
          </form>
        ) : (
        <form onSubmit={submit} className="glass-strong rounded-[1.75rem] p-5 sm:p-8 space-y-5">
          {/* Quick Social Sign-Up (Google & Apple via Supabase Auth) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              disabled={busy || oauthBusy !== null}
              onClick={() => handleOAuth("google")}
              className="btn-ghost rounded-full px-4 py-3 min-h-[44px] text-sm font-medium text-ivory hover:text-champagne flex items-center justify-center gap-2.5 disabled:opacity-60 touch-manipulation"
            >
              <span aria-hidden className="text-base font-bold text-champagne">G</span>
              <span>{oauthBusy === "google" ? "Redirecting…" : "Continue with Google"}</span>
            </button>
            <button
              type="button"
              disabled={busy || oauthBusy !== null}
              onClick={() => handleOAuth("apple")}
              className="btn-ghost rounded-full px-4 py-3 min-h-[44px] text-sm font-medium text-ivory hover:text-champagne flex items-center justify-center gap-2.5 disabled:opacity-60 touch-manipulation"
            >
              <span aria-hidden className="text-base"></span>
              <span>{oauthBusy === "apple" ? "Redirecting…" : "Continue with Apple"}</span>
            </button>
          </div>

          <div className="flex items-center gap-3 text-xs text-mist/70">
            <div className="h-px flex-1 bg-white/10" />
            <span className="uppercase tracking-[0.22em]">or register with</span>
            <div className="h-px flex-1 bg-white/10" />
          </div>

          {/* Method switcher: Email vs Phone OTP */}
          <div className="grid grid-cols-2 gap-2 p-1 rounded-2xl bg-white/[0.04] border border-white/10">
            <button
              type="button"
              onClick={() => {
                setAuthMethod("email");
                setError("");
              }}
              className={`rounded-xl py-2.5 px-3 text-xs sm:text-sm font-semibold transition-all ${
                authMethod === "email"
                  ? "bg-gradient-to-r from-rosegold/30 to-champagne/25 text-ivory border border-champagne/40"
                  : "text-mist hover:text-ivory"
              }`}
            >
              Email & Password
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMethod("phone");
                setError("");
              }}
              className={`rounded-xl py-2.5 px-3 text-xs sm:text-sm font-semibold transition-all ${
                authMethod === "phone"
                  ? "bg-gradient-to-r from-rosegold/30 to-champagne/25 text-ivory border border-champagne/40"
                  : "text-mist hover:text-ivory"
              }`}
            >
              Phone Number OTP
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <Field label="First name">
              <input
                className={inputCls}
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                placeholder="Aarav"
                maxLength={40}
                autoComplete="given-name"
              />
            </Field>
            <Field label="Last name">
              <input
                className={inputCls}
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                placeholder="Sharma"
                maxLength={40}
                autoComplete="family-name"
              />
            </Field>
          </div>

          <Field
            label="Phone number"
            hint={
              authMethod === "phone"
                ? "We'll send a 6-digit SMS code to verify your account"
                : "Used for account security & reservation updates"
            }
          >
            <div className="grid grid-cols-[minmax(125px,150px)_1fr] gap-2.5">
              <select
                aria-label="Country dial code"
                className={inputCls}
                value={countryCode}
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
                value={phoneDigits}
                onChange={(e) => setPhoneDigits(e.target.value.replace(/[^\d\s-]/g, "").slice(0, 15))}
                placeholder="98765 43210"
                autoComplete="tel-national"
              />
            </div>
          </Field>

          {authMethod === "email" && (
            <>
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

              <Field label="Password" hint="Minimum 8 characters">
                <input
                  className={inputCls}
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Create a strong password"
                  autoComplete="new-password"
                />
              </Field>
            </>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="Age" hint="18+ only">
              <input
                className={inputCls}
                type="number"
                min={18}
                max={100}
                value={age}
                onChange={(e) => setAge(e.target.value)}
                placeholder="25"
              />
            </Field>
            <Field label="I am">
              <select
                className={inputCls}
                value={gender}
                onChange={(e) => setGender(e.target.value as Gender)}
              >
                <option value="woman">Woman</option>
                <option value="man">Man</option>
                <option value="nonbinary">Non-binary</option>
              </select>
            </Field>
            <Field label="Interested in">
              <select
                className={inputCls}
                value={interestedIn}
                onChange={(e) => setInterestedIn(e.target.value as InterestedIn)}
              >
                <option value="women">Women</option>
                <option value="men">Men</option>
                <option value="everyone">Everyone</option>
              </select>
            </Field>
          </div>

          <Field label="City or town" hint="Any city or town across 244 countries & territories">
            <IndiaLocationPicker
              value={city}
              onChange={(nextCity) => setCity(nextCity)}
            />
          </Field>

          <label className="flex items-start gap-3 text-sm text-ivory-dim/85 cursor-pointer">
            <input
              type="checkbox"
              checked={terms}
              onChange={(e) => setTerms(e.target.checked)}
              className="mt-0.5 h-5 w-5 shrink-0 accent-[#c97e5f]"
            />
            <span>
              I confirm I am 18 or older and I accept the{" "}
              <Link to="/terms" className="text-champagne hover:text-rosegold">
                Terms of Service
              </Link>{" "}
              and{" "}
              <Link to="/privacy" className="text-champagne hover:text-rosegold">
                Privacy Policy
              </Link>
              .
            </span>
          </label>

          {error && (
            <div className="text-sm text-rosegold bg-burgundy/25 border border-burgundy-soft/40 rounded-xl p-4 space-y-3">
              <p className="leading-relaxed">{error}</p>
              {error.includes("already exists") && (
                <div className="flex flex-wrap items-center gap-3 pt-1 border-t border-burgundy-soft/20 text-xs">
                  <Link
                    to="/login"
                    className="btn-gold rounded-full px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm"
                  >
                    Go to Log In →
                  </Link>
                  <Link
                    to="/forgot"
                    className="btn-ghost rounded-full px-4 py-2 text-xs hover:text-champagne transition-colors"
                  >
                    Reset Password
                  </Link>
                </div>
              )}
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="btn-gold rounded-full px-8 py-3.5 text-sm font-semibold w-full disabled:opacity-60"
          >
            {busy
              ? authMethod === "phone"
                ? "Sending SMS code…"
                : "Creating your profile…"
              : authMethod === "phone"
                ? "Send SMS verification code"
                : "Create my profile"}
          </button>

          <p className="text-center text-sm text-mist">
            Already a member?{" "}
            <Link to="/login" className="text-champagne hover:text-rosegold transition-colors">
              Sign in →
            </Link>
          </p>
        </form>
        )}

        <p className="text-center mt-6">
          <Link to="/" className="text-xs text-mist hover:text-ivory transition-colors">
            ← Back to home
          </Link>
        </p>
      </motion.div>
    </div>
  );
}
