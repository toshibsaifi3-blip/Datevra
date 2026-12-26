import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import { Field, Logo, inputCls } from "../../components/ui";
import { SignupPhotoPicker } from "../../components/SignupPhotos";
import { hasRequiredSignupPhotos, signupPhotoFiles, SIGNUP_PHOTO_REQUIRED_MESSAGE, type SignupPhotoSelection } from "../../lib/photos";
import { IndiaLocationPicker } from "../../components/IndiaLocationPicker";
import { CITIES } from "../../data/seed";
import { hasStoredAuthHint, useAuth } from "../../context/AuthContext";
import {
  COUNTRY_CODES,
  DEFAULT_COUNTRY_CODE,
  validateRegistrationContact,
} from "../../lib/phone";
import type { Gender, InterestedIn } from "../../lib/types";

export default function Register() {
  const {
    register,
    loginWithOAuth,
    verifySignupOtp,
    resendSignupOtp,
    isDesignatedAdminOnly,
    ready,
  } = useAuth();
  const navigate = useNavigate();
  const oauthInFlightRef = useRef(false);

  useEffect(() => {
    if (ready && isDesignatedAdminOnly) {
      navigate("/admin", { replace: true });
    }
  }, [ready, isDesignatedAdminOnly, navigate]);

  const [step, setStep] = useState<"details" | "otp">("details");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [countryCode, setCountryCode] = useState(DEFAULT_COUNTRY_CODE);
  const [phoneDigits, setPhoneDigits] = useState("");
  const [selection, setSelection] = useState<SignupPhotoSelection>({ main: null, gallery: [] });
  const [password, setPassword] = useState("");
  const [age, setAge] = useState("");
  const [gender, setGender] = useState<Gender>("woman");
  const [interestedIn, setInterestedIn] = useState<InterestedIn>("everyone");
  const [city, setCity] = useState(CITIES[0]);
  const [terms, setTerms] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [oauthBusy, setOauthBusy] = useState<"google" | null>(null);

  // Email OTP verification step state (sent via existing Resend SMTP configuration)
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

  if ((!ready && hasStoredAuthHint()) || (ready && isDesignatedAdminOnly)) {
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

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firstName.trim()) return setError("Please tell us your first name.");
    if (!lastName.trim()) return setError("Please tell us your last name.");

    const contactCheck = validateRegistrationContact(email, countryCode, phoneDigits);
    if (!contactCheck.ok) return setError(contactCheck.error);

    if (password.length < 8) {
      return setError("Your password needs at least 8 characters.");
    }

    const ageNum = Number(age);
    if (!age || Number.isNaN(ageNum)) return setError("Please enter your age.");
    if (ageNum < 18 || ageNum > 100) {
      return setError("You must be between 18 and 100 to join Datevra.");
    }
    if (!hasRequiredSignupPhotos(selection)) return setError(SIGNUP_PHOTO_REQUIRED_MESSAGE);
    if (!terms) return setError("Please accept the Terms of Service to continue.");

    setBusy(true);
    setError("");
    try {
      const r = await register({
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        email: contactCheck.email,
        phone: contactCheck.phoneE164,
        password,
        age: ageNum,
        gender,
        interestedIn,
        city,
      }, signupPhotoFiles(selection));
      if (!r.ok) {
        setError(r.error);
        return;
      }
      if (r.notice) {
        // Email OTP sent via Supabase Auth + Resend SMTP — verify before completing registration.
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
      setOtpError("Please enter the 6-digit verification code from your email.");
      return;
    }
    setOtpBusy(true);
    setOtpError("");
    try {
      const r = await verifySignupOtp(email.trim().toLowerCase(), token);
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
      const r = await resendSignupOtp(email.trim().toLowerCase());
      if (!r.ok) {
        setOtpError(r.error);
        return;
      }
      setResendNotice("A new 6-digit verification code is on its way — check your inbox.");
      setResendCooldown(60);
    } finally {
      setResendBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center px-4 sm:px-5 py-12 sm:py-16 relative overflow-x-clip">
      <div className="absolute inset-0 auth-ambient-glow pointer-events-none" />
      <motion.div
        initial={{ opacity: 0, y: 28 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}
        className="relative w-full max-w-lg"
      >
        <div className="text-center mb-8">
          <Logo size={52} />
          <h1 className="font-display text-3xl text-ivory mt-6">
            {step === "otp" ? "Check your inbox" : "Begin your story"}
          </h1>
          <p className="text-sm text-ivory-dim/80 mt-2 break-words">
            {step === "otp"
              ? `We sent a 6-digit email verification code to ${email.trim()}.`
              : "Free to join · 18+ only · 3 photos required"}
          </p>
        </div>

        {step === "otp" ? (
          <form onSubmit={submitOtp} className="glass-strong glow-border rounded-[1.75rem] p-5 sm:p-8 space-y-5">
            <Field label="Email verification code" hint="6 digits sent to your email inbox">
              <input
                className={`${inputCls} text-center text-xl sm:text-2xl tracking-[0.28em] sm:tracking-[0.5em] font-mono min-h-[48px]`}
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
              className="btn-gold rounded-full px-8 py-3.5 min-h-[48px] text-sm font-semibold w-full disabled:opacity-60"
            >
              {otpBusy ? "Verifying…" : "Verify & continue"}
            </button>

            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <button
                type="button"
                onClick={() => {
                  setStep("details");
                  setOtpError("");
                  setResendNotice("");
                }}
                className="text-mist hover:text-ivory transition-colors py-1"
              >
                ← Wrong email? Go back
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
          <form onSubmit={submit} className="glass-strong glow-border rounded-[1.75rem] p-5 sm:p-8 space-y-5">
            {/* Quick Social Sign-Up (Google via Supabase Auth) */}
            <div>
              <button
                type="button"
                disabled={busy || oauthBusy !== null}
                onClick={() => handleOAuth("google")}
                className="btn-ghost rounded-full px-4 py-3 min-h-[44px] w-full text-sm font-medium text-ivory hover:text-champagne flex items-center justify-center gap-2.5 disabled:opacity-60 touch-manipulation"
              >
                <span aria-hidden className="text-base font-bold text-champagne">G</span>
                <span>{oauthBusy === "google" ? "Redirecting…" : "Continue with Google"}</span>
              </button>
            </div>

            <div className="flex items-center gap-3 text-xs text-mist/70">
              <div className="h-px flex-1 bg-white/10" />
              <span className="uppercase tracking-[0.22em]">or register with email</span>
              <div className="h-px flex-1 bg-white/10" />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <Field label="First name *">
                <input
                  className={inputCls}
                  required
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                  placeholder="Aarav"
                  maxLength={40}
                  autoComplete="given-name"
                />
              </Field>
              <Field label="Last name *">
                <input
                  className={inputCls}
                  required
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                  placeholder="Sharma"
                  maxLength={40}
                  autoComplete="family-name"
                />
              </Field>
            </div>

            {/* Mandatory Email Address — receives the verification OTP */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="register-email"
                  className="text-xs font-semibold uppercase tracking-[0.18em] text-ivory"
                >
                  Email address <span className="text-rosegold">*</span>
                </label>
                <span className="text-[0.65rem] font-semibold uppercase tracking-[0.18em] text-champagne bg-rosegold/20 border border-rosegold/40 px-2 py-0.5 rounded-md">
                  Required
                </span>
              </div>
              <input
                id="register-email"
                className={`${inputCls} min-h-[46px]`}
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
              />
              <p className="text-xs text-mist/80">
                We&apos;ll send your 6-digit verification code to this email address.
              </p>
            </div>

            {/* Mandatory Phone Number — saved for profile & contact info only (never triggers SMS) */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="register-phone"
                  className="text-xs font-semibold uppercase tracking-[0.18em] text-ivory"
                >
                  Phone number <span className="text-rosegold">*</span>
                </label>
                <span className="text-[0.65rem] font-semibold uppercase tracking-[0.18em] text-champagne bg-rosegold/20 border border-rosegold/40 px-2 py-0.5 rounded-md">
                  Required
                </span>
              </div>
              <div className="grid grid-cols-[minmax(125px,150px)_1fr] gap-2.5">
                <select
                  aria-label="Country dial code"
                  className={`${inputCls} min-h-[46px]`}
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
                  id="register-phone"
                  className={`${inputCls} min-h-[46px]`}
                  type="tel"
                  inputMode="numeric"
                  required
                  value={phoneDigits}
                  onChange={(e) => setPhoneDigits(e.target.value.replace(/[^\d\s-]/g, "").slice(0, 15))}
                  placeholder="98765 43210"
                  autoComplete="tel-national"
                />
              </div>
              <p className="text-xs text-mist/80">
                Saved to your profile for contact purposes only — verification code is sent by email.
              </p>
            </div>

            <Field label="Password *" hint="Minimum 8 characters">
              <input
                className={inputCls}
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Create a strong password"
                autoComplete="new-password"
              />
            </Field>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <Field label="Age *" hint="18+ only">
                <input
                  className={inputCls}
                  type="number"
                  required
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

            <SignupPhotoPicker selection={selection} onChange={setSelection} disabled={busy || oauthBusy !== null} />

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
              disabled={busy || oauthBusy !== null || !hasRequiredSignupPhotos(selection)}
              className="btn-gold rounded-full px-8 py-3.5 min-h-[48px] text-sm font-semibold w-full disabled:opacity-60"
            >
              {busy ? "Sending verification code…" : "Send Email Verification Code"}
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
