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

/**
 * Ensures an authenticated Supabase user (Email, Google OAuth, or Apple OAuth)
 * has a corresponding `profiles` + `match_preferences` row.
 * Uses idempotent upserts (`ignoreDuplicates: true`) so existing accounts
 * are never overwritten or duplicated.
 */
export async function supaEnsureProfile(
  userId: string,
  overrides?: Partial<SupaSignUpInput>,
): Promise<UserProfile | null> {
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
  const phone =
    overrides?.phone?.trim() ||
    (typeof meta.phone === "string" && meta.phone.trim()) ||
    "";
  const email =
    overrides?.email?.trim().toLowerCase() ||
    authUser.email?.trim().toLowerCase() ||
    `${userId}@member.datevra.local`;
  const rawAge = Number(overrides?.age ?? meta.age);
  const safeAge = Number.isFinite(rawAge) && rawAge >= 18 && rawAge <= 100 ? rawAge : 18;
  const gender = (overrides?.gender ?? (meta.gender as UserProfile["gender"])) || "woman";
  const interestedIn =
    (overrides?.interestedIn ?? (meta.interested_in as UserProfile["interestedIn"])) || "everyone";
  const city =
    overrides?.city?.trim() ||
    (typeof meta.city === "string" && meta.city.trim()) ||
    "Mumbai";

  const { error: pErr } = await c.from("profiles").upsert(
    {
      id: userId,
      email,
      first_name: firstName,
      last_name: lastName,
      phone,
      age: safeAge,
      gender,
      interested_in: interestedIn,
      city,
      profile_complete: 35,
      last_active: new Date().toISOString(),
    },
    { onConflict: "id", ignoreDuplicates: true },
  );
  if (pErr) {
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

/**
 * Initiates Google or Apple OAuth sign-in via Supabase Auth.
 * Always redirects back to `window.location.origin` (never a hardcoded legacy domain).
 */
export async function supaSignInWithOAuth(
  provider: "google" | "apple",
): Promise<AuthResult> {
  const c = client();
  const redirectTo = `${window.location.origin}/app`;
  const { error } = await c.auth.signInWithOAuth({
    provider,
    options: {
      redirectTo,
      queryParams: provider === "google" ? { prompt: "select_account" } : undefined,
    },
  });
  if (error) return { ok: false, error: friendlyAuthError(error.message) };
  return { ok: true };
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
    return "This sign-in provider is not enabled in Supabase Auth yet. Please use email sign-in or contact support.";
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