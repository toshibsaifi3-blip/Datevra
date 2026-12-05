import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabase } from "../supabase";
import { isValidE164Phone, isValidEmail } from "../phone";
import {
  MEMBER_PROFILE_COLUMNS,
  MEMBER_PROFILE_COLUMNS_BASE,
  mapProfile,
  unmapPrefs,
} from "./mappers";
import type { UserProfile } from "../types";

export interface AuthResult {
  ok: boolean;
  error?: string;
  /** Set when sign-up succeeded and 6-digit email OTP verification is still pending. */
  needsVerification?: boolean;
  userId?: string;
}

function client(): SupabaseClient {
  const c = getSupabase();
  if (!c) throw new Error("Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.");
  return c;
}

export async function supaGetUserId(): Promise<string | null> {
  const { data } = await client().auth.getSession();
  return data.session?.user.id ?? null;
}

function isMissingColumnError(err: { code?: string } | null | undefined): boolean {
  return err?.code === "42703" || err?.code === "PGRST204";
}

export async function supaGetProfile(userId: string): Promise<UserProfile | null> {
  const c = client();
  let res = await c
    .from("profiles")
    .select(MEMBER_PROFILE_COLUMNS)
    .eq("id", userId)
    .maybeSingle();
  if (res.error && isMissingColumnError(res.error)) {
    res = await c
      .from("profiles")
      .select(MEMBER_PROFILE_COLUMNS_BASE)
      .eq("id", userId)
      .maybeSingle();
  }
  if (res.error || !res.data) return null;
  return mapProfile(res.data as Record<string, unknown>);
}

const ensureProfileInFlight = new Map<string, Promise<UserProfile | null>>();

/**
 * Ensures an authenticated Supabase user (Email or Google OAuth, plus any pre-existing accounts)
 * has a corresponding `profiles` + `match_preferences` row.
 * Uses in-flight deduplication and idempotent upserts (`ignoreDuplicates: true`) so existing
 * accounts are never overwritten or duplicated, even across concurrent auth events.
 */
export async function supaEnsureProfile(
  userId: string,
  overrides?: Partial<SupaSignUpInput>,
): Promise<UserProfile | null> {
  const existingPromise = ensureProfileInFlight.get(userId);
  if (existingPromise && !overrides?.phone) {
    return existingPromise;
  }

  const run = (async (): Promise<UserProfile | null> => {
    const c = client();
    const existing = await supaGetProfile(userId);
    if (existing) {
      const cleanOverridePhone = overrides?.phone?.trim() || "";
      if (cleanOverridePhone) {
        // Backfill phone server-side only when null/empty so phone is never fetched to the client.
        await c
          .from("profiles")
          .update({ phone: cleanOverridePhone, last_active: new Date().toISOString() })
          .eq("id", userId)
          .or("phone.is.null,phone.eq.");
      }
      return existing;
    }

    const { data: userRes } = await c.auth.getUser();
    const authUser = userRes.user;
    if (!authUser || authUser.id !== userId) return null;

    const meta = (authUser.user_metadata ?? {}) as Record<string, unknown>;
    const fullName =
      (typeof meta.full_name === "string" && meta.full_name.trim()) ||
      (typeof meta.name === "string" && meta.name.trim()) ||
      "";
    const nameParts = fullName ? fullName.split(/\s+/) : [];
    const firstName =
      overrides?.firstName?.trim() ||
      (typeof meta.first_name === "string" && meta.first_name.trim()) ||
      (typeof meta.given_name === "string" && meta.given_name.trim()) ||
      nameParts[0] ||
      "Member";
    const lastName =
      overrides?.lastName?.trim() ||
      (typeof meta.last_name === "string" && meta.last_name.trim()) ||
      (typeof meta.family_name === "string" && meta.family_name.trim()) ||
      (nameParts.length > 1 ? nameParts.slice(1).join(" ") : "");
    const rawPhone =
      overrides?.phone?.trim() ||
      (typeof meta.phone === "string" && meta.phone.trim()) ||
      "";
    const phone: string | null = rawPhone || null;
    const email =
      overrides?.email?.trim().toLowerCase() ||
      authUser.email?.trim().toLowerCase() ||
      `${userId}@member.datevra.local`;
    const rawAge = Number(overrides?.age ?? meta.age);
    const safeAge = Number.isFinite(rawAge) && rawAge >= 18 && rawAge <= 100 ? rawAge : 18;
    const rawGender = overrides?.gender ?? (meta.gender as UserProfile["gender"]);
    const gender: UserProfile["gender"] =
      rawGender === "woman" || rawGender === "man" || rawGender === "nonbinary"
        ? rawGender
        : "woman";
    const rawInterestedIn =
      overrides?.interestedIn ?? (meta.interested_in as UserProfile["interestedIn"]);
    const interestedIn: UserProfile["interestedIn"] =
      rawInterestedIn === "women" || rawInterestedIn === "men" || rawInterestedIn === "everyone"
        ? rawInterestedIn
        : "everyone";
    const city =
      overrides?.city?.trim() ||
      (typeof meta.city === "string" && meta.city.trim()) ||
      "Mumbai";

    const baseRow = {
      id: userId,
      email,
      first_name: firstName,
      age: safeAge,
      gender,
      interested_in: interestedIn,
      city,
      profile_complete: 35,
      last_active: new Date().toISOString(),
    };

    let { error: pErr } = await c.from("profiles").upsert(
      {
        ...baseRow,
        last_name: lastName,
        phone,
      },
      { onConflict: "id", ignoreDuplicates: true },
    );
    if (pErr && isMissingColumnError(pErr)) {
      ({ error: pErr } = await c
        .from("profiles")
        .upsert(baseRow, { onConflict: "id", ignoreDuplicates: true }));
    }
    if (pErr) {
      // If a concurrent request or pre-existing row already created the profile, retrieve it.
      const fallbackExisting = await supaGetProfile(userId);
      if (fallbackExisting) return fallbackExisting;
      console.warn("[auth] Could not provision profile row:", pErr.message);
      return null;
    }

    await c.from("match_preferences").upsert(
      {
        user_id: userId,
        ...unmapPrefs({
          ageMin: 18,
          ageMax: 60,
          interestedIn,
          cities: [city],
          maxDistanceKm: 50,
          relationshipIntents: [],
          minSharedInterests: 1,
        }),
      },
      { onConflict: "user_id", ignoreDuplicates: true },
    );

    return supaGetProfile(userId);
  })();

  ensureProfileInFlight.set(userId, run);
  try {
    return await run;
  } finally {
    if (ensureProfileInFlight.get(userId) === run) {
      ensureProfileInFlight.delete(userId);
    }
  }
}

export async function supaSignIn(
  email: string,
  password: string,
): Promise<AuthResult> {
  const c = client();
  const cleanEmail = email.trim().toLowerCase();
  const { data, error } = await c.auth.signInWithPassword({
    email: cleanEmail,
    password,
  });
  if (error) return { ok: false, error: friendlyAuthError(error.message) };
  const uid = data.user?.id;
  if (!uid) return { ok: false, error: "Sign-in failed. Please try again." };

  const profile = await supaEnsureProfile(uid, { email: cleanEmail });
  if (!profile) {
    return { ok: false, error: "Signed in, but your profile could not be loaded. Contact support." };
  }
  return { ok: true, userId: uid };
}

export interface SupaSignUpInput {
  firstName: string;
  lastName?: string;
  /** Mandatory E.164 phone number stored on `profiles.phone` as profile contact info only (never triggers SMS). */
  phone: string;
  email: string;
  password: string;
  age: number;
  gender: UserProfile["gender"];
  interestedIn: UserProfile["interestedIn"];
  city: string;
}

/**
 * Registers a member using Supabase Email Auth (sends email OTP via configured Resend SMTP).
 * Both email and phone number are mandatory; phone is stored in profile metadata/column only
 * and is never used as an SMS or phone authentication factor.
 */
export async function supaSignUp(input: SupaSignUpInput): Promise<AuthResult> {
  const email = input.email.trim().toLowerCase();
  const phone = input.phone.trim();
  const lastName = input.lastName?.trim() || "";

  if (!email) {
    return { ok: false, error: "Please enter your email address." };
  }
  if (!isValidEmail(email)) {
    return { ok: false, error: "Please enter a valid email address." };
  }
  if (!phone) {
    return { ok: false, error: "Please enter your phone number." };
  }
  if (!isValidE164Phone(phone)) {
    return { ok: false, error: "Please enter a valid phone number including country code." };
  }

  const c = client();
  const { data, error } = await c.auth.signUp({
    email,
    password: input.password,
    options: {
      data: {
        first_name: input.firstName.trim(),
        last_name: lastName,
        phone,
        age: input.age,
        gender: input.gender,
        interested_in: input.interestedIn,
        city: input.city,
      },
    },
  });
  if (error) return { ok: false, error: friendlyAuthError(error.message) };
  const uid = data.user?.id;
  if (!uid) return { ok: false, error: "Sign-up failed. Please try again." };

  // Supabase Auth with email confirmation enabled returns a user with empty identities
  // when an email is already registered (protecting account enumeration while preventing duplicate accounts).
  if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
    return {
      ok: false,
      error: "An account with this email address already exists. Please log in instead or reset your password if you've forgotten it.",
    };
  }

  // No session yet → email OTP confirmation via Resend SMTP is pending.
  // Profile row is created only after email OTP verification succeeds.
  if (!data.session) {
    return { ok: true, userId: uid, needsVerification: true };
  }

  const { error: pErr } = await c.from("profiles").insert({
    id: uid,
    email,
    first_name: input.firstName.trim(),
    last_name: lastName,
    phone,
    age: input.age,
    gender: input.gender,
    interested_in: input.interestedIn,
    city: input.city,
    profile_complete: 35,
    last_active: new Date().toISOString(),
  });
  if (pErr) {
    await c.auth.signOut();
    return { ok: false, error: "Account created, but the profile could not be saved. Please contact support." };
  }
  await c.from("match_preferences").insert({
    user_id: uid,
    ...unmapPrefs({
      ageMin: 18,
      ageMax: 60,
      interestedIn: input.interestedIn,
      cities: [input.city],
      maxDistanceKm: 50,
      relationshipIntents: [],
      minSharedInterests: 1,
    }),
  });
  return { ok: true, userId: uid };
}

export interface OAuthCallbackParams {
  code: string | null;
  hasAccessToken: boolean;
  isRecovery: boolean;
  error: string | null;
  errorDescription: string | null;
}

/**
 * Builds the canonical OAuth callback URL on the active origin.
 * Never hardcodes a legacy or preview domain.
 */
export function getOAuthRedirectUrl(origin?: string): string {
  const base = (origin ?? (typeof window !== "undefined" ? window.location.origin : "")).replace(
    /\/+$/,
    "",
  );
  return `${base}/auth/callback`;
}

/**
 * Parses OAuth callback parameters from both query string (`?code=...`, `?error=...`)
 * and URL hash (`#access_token=...`, `#error=...`).
 */
export function parseOAuthCallbackParams(
  search?: string,
  hash?: string,
): OAuthCallbackParams {
  const rawSearch = search ?? (typeof window !== "undefined" ? window.location.search : "");
  const rawHash = hash ?? (typeof window !== "undefined" ? window.location.hash : "");
  const queryParams = new URLSearchParams(rawSearch.startsWith("?") ? rawSearch.slice(1) : rawSearch);
  const hashParams = new URLSearchParams(rawHash.startsWith("#") ? rawHash.slice(1) : rawHash);

  const code = queryParams.get("code")?.trim() || null;
  const hasAccessToken = Boolean(
    hashParams.get("access_token") || hashParams.get("refresh_token"),
  );
  const type = (queryParams.get("type") || hashParams.get("type") || "").toLowerCase();
  const isRecovery = type === "recovery";
  const error = (queryParams.get("error") || hashParams.get("error") || "").trim() || null;
  const rawDesc =
    (queryParams.get("error_description") || hashParams.get("error_description") || "").trim();
  const errorDescription = rawDesc ? rawDesc.replace(/\+/g, " ").slice(0, 240) : null;

  return { code, hasAccessToken, isRecovery, error, errorDescription };
}

/**
 * Returns true when the current browser URL contains a pending non-recovery OAuth callback
 * so route guards wait for the PKCE/token handshake instead of bouncing to `/login`.
 */
export function hasPendingOAuthCallback(
  search?: string,
  hash?: string,
  pathname?: string,
): boolean {
  const p = parseOAuthCallbackParams(search, hash);
  if (p.isRecovery) return false;
  if (p.code || p.hasAccessToken) return true;
  const currentPath =
    pathname ?? (typeof window !== "undefined" ? window.location.pathname : "");
  return currentPath === "/auth/callback";
}

/** Validates that a Supabase-returned OAuth URL uses https: (or localhost http: in local dev). */
export function isSafeOAuthRedirectUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:") return true;
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Initiates Google OAuth sign-in via Supabase Auth.
 * Always redirects back to `${window.location.origin}/auth/callback` (never a hardcoded legacy domain).
 */
export async function supaSignInWithOAuth(
  provider: "google",
): Promise<AuthResult> {
  const c = client();
  const redirectTo = getOAuthRedirectUrl();
  const { data, error } = await c.auth.signInWithOAuth({
    provider,
    options: {
      redirectTo,
      skipBrowserRedirect: true,
      queryParams: { prompt: "select_account" },
    },
  });
  if (error) return { ok: false, error: friendlyAuthError(error.message) };
  if (!data?.url || !isSafeOAuthRedirectUrl(data.url)) {
    return {
      ok: false,
      error: "Could not start Google sign-in. Please verify Google OAuth is enabled in Supabase.",
    };
  }
  if (typeof window !== "undefined") {
    try {
      if (window.self !== window.top && window.top) {
        window.top.location.href = data.url;
      } else {
        window.location.assign(data.url);
      }
    } catch {
      window.location.assign(data.url);
    }
  }
  return { ok: true };
}

/**
 * Completes the Google OAuth redirect callback on `/auth/callback`.
 * Handles both PKCE (`?code=...`) and implicit hash tokens (`#access_token=...`),
 * ensures the member's `profiles` and `match_preferences` rows exist without duplicates,
 * and strips sensitive callback parameters from browser history.
 */
export async function supaCompleteOAuthCallback(): Promise<AuthResult> {
  const params = parseOAuthCallbackParams();
  if (params.error || params.errorDescription) {
    return {
      ok: false,
      error: friendlyAuthError(params.errorDescription || params.error || "Google sign-in failed."),
    };
  }

  const c = client();

  // First check if Supabase's `detectSessionInUrl` already completed the session exchange.
  let sessionRes = await c.auth.getSession();
  let userId = sessionRes.data.session?.user?.id ?? null;

  if (!userId && params.code) {
    const { data, error } = await c.auth.exchangeCodeForSession(params.code);
    if (error) {
      // If `detectSessionInUrl` finished exchanging the same code concurrently, recover the session.
      sessionRes = await c.auth.getSession();
      userId = sessionRes.data.session?.user?.id ?? null;
      if (!userId) {
        return { ok: false, error: friendlyAuthError(error.message) };
      }
    } else {
      userId = data.session?.user?.id ?? data.user?.id ?? null;
    }
  }

  if (!userId && params.hasAccessToken) {
    userId = await new Promise<string | null>((resolve) => {
      let settled = false;
      const done = (uid: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        sub.data.subscription.unsubscribe();
        resolve(uid);
      };
      const sub = c.auth.onAuthStateChange((_event, nextSession) => {
        if (nextSession?.user?.id) done(nextSession.user.id);
      });
      const timer = setTimeout(async () => {
        const latest = await c.auth.getSession();
        done(latest.data.session?.user?.id ?? null);
      }, 4000);
      void c.auth.getSession().then((latest) => {
        if (latest.data.session?.user?.id) done(latest.data.session.user.id);
      });
    });
  }

  // Strip sensitive OAuth query/hash tokens from the address bar before redirecting.
  if (typeof window !== "undefined" && (window.location.search || window.location.hash)) {
    try {
      window.history.replaceState({}, document.title, window.location.pathname);
    } catch {
      /* ignore history restriction */
    }
  }

  if (!userId) {
    return {
      ok: false,
      error: "Google sign-in did not complete. Please try again.",
    };
  }

  const profile = await supaEnsureProfile(userId);
  if (!profile) {
    return {
      ok: false,
      error: "Signed in with Google, but your profile could not be loaded. Please try again or contact support.",
    };
  }

  return { ok: true, userId };
}

export async function supaSignOut(): Promise<void> {
  await client().auth.signOut();
}

export async function supaSendPasswordReset(email: string): Promise<AuthResult> {
  const { error } = await client().auth.resetPasswordForEmail(
    email.trim().toLowerCase(),
    // Land on the in-app recovery page on whichever domain served the app.
    { redirectTo: `${window.location.origin}/reset-password` },
  );
  if (error) return { ok: false, error: friendlyAuthError(error.message) };
  return { ok: true };
}

/**
 * Verify the 6-digit email OTP sent at signup via Resend SMTP. On success Supabase creates
 * a session; we then create the profile (including the mandatory phone contact field) +
 * match preferences so the user lands authenticated without creating duplicates.
 */
export async function supaVerifySignupOtp(
  email: string,
  token: string,
  profile: Omit<SupaSignUpInput, "email" | "password">,
): Promise<AuthResult> {
  const c = client();
  const cleanEmail = email.trim().toLowerCase();
  const cleanPhone = profile.phone.trim();
  const { data, error } = await c.auth.verifyOtp({
    email: cleanEmail,
    token: token.trim(),
    type: "signup",
  });
  if (error) return { ok: false, error: friendlyOtpError(error.message) };
  const uid = data.user?.id;
  if (!uid) return { ok: false, error: "Verification failed. Please try again." };

  // Create profile if missing (idempotent — safe on double-verify).
  const existing = await supaGetProfile(uid);
  if (!existing) {
    const { error: pErr } = await c.from("profiles").insert({
      id: uid,
      email: cleanEmail,
      first_name: profile.firstName.trim(),
      last_name: profile.lastName?.trim() || "",
      phone: cleanPhone,
      age: profile.age,
      gender: profile.gender,
      interested_in: profile.interestedIn,
      city: profile.city,
      profile_complete: 35,
      last_active: new Date().toISOString(),
    });
    if (pErr) {
      await c.auth.signOut();
      return { ok: false, error: "Verified, but your profile could not be saved. Please contact support." };
    }
    await c.from("match_preferences").insert({
      user_id: uid,
      ...unmapPrefs({
        ageMin: 18,
        ageMax: 60,
        interestedIn: profile.interestedIn,
        cities: [profile.city],
        maxDistanceKm: 50,
        relationshipIntents: [],
        minSharedInterests: 1,
      }),
    });
  } else if (cleanPhone) {
    // Backfill phone server-side only when null/empty without exposing phone to the client.
    await c
      .from("profiles")
      .update({ phone: cleanPhone, last_active: new Date().toISOString() })
      .eq("id", uid)
      .or("phone.is.null,phone.eq.");
  }
  return { ok: true, userId: uid };
}

export async function supaResendSignupOtp(email: string): Promise<AuthResult> {
  const { error } = await client().auth.resend({
    type: "signup",
    email: email.trim().toLowerCase(),
  });
  if (error) return { ok: false, error: friendlyAuthError(error.message) };
  return { ok: true };
}

/** Set a new password for the currently authenticated (recovery) session. */
export async function supaUpdatePassword(password: string): Promise<AuthResult> {
  const { error } = await client().auth.updateUser({ password });
  if (error) return { ok: false, error: friendlyAuthError(error.message) };
  return { ok: true };
}

export function supaOnAuthChange(cb: () => void): () => void {
  const { data } = client().auth.onAuthStateChange(() => cb());
  return () => data.subscription.unsubscribe();
}

function friendlyOtpError(message: string): string {
  const m = message.toLowerCase();
  if (m.includes("expired") || m.includes("invalid") || m.includes("token"))
    return "That code is invalid or has expired. Please request a new one.";
  if (m.includes("rate limit") || m.includes("too many"))
    return "Too many attempts. Please wait a moment and try again.";
  return message;
}

export function friendlyAuthError(message: string): string {
  const m = message.toLowerCase();
  if (m.includes("invalid login credentials")) return "Invalid email or password.";
  if (m.includes("email not confirmed")) return "Please verify your email first — check your inbox for the 6-digit code.";
  if (
    m.includes("unsupported provider") ||
    m.includes("provider is not enabled")
  ) {
    return "Google sign-in is not enabled in Supabase Auth yet. Please enable the Google provider in Supabase or use email sign-in.";
  }
  if (m.includes("access_denied") || m.includes("access denied")) {
    return "Google sign-in was cancelled. You can try again whenever you're ready.";
  }
  if (m.includes("redirect_uri_mismatch") || m.includes("redirect url") || m.includes("not allowed")) {
    return "Google sign-in redirect URL is not authorized yet. Please verify Supabase Redirect URLs and Google OAuth settings.";
  }
  if (
    m.includes("bad_oauth_state") ||
    m.includes("flow_state_not_found") ||
    m.includes("invalid flow state") ||
    m.includes("code verifier")
  ) {
    return "Your Google sign-in session expired before completing. Please click Continue with Google again.";
  }
  if (
    m.includes("already registered") ||
    m.includes("already exists") ||
    m.includes("user_already_exists") ||
    m.includes("user already registered") ||
    m.includes("email address already exists") ||
    m.includes("duplicate")
  ) {
    return "An account with this email address already exists. Please log in instead or reset your password if you've forgotten it.";
  }
  if (m.includes("password")) return "Password does not meet the requirements.";
  if (m.includes("rate limit")) return "Too many attempts. Please wait a moment and try again.";
  return message;
}