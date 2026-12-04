import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  getSession as mockGetSession,
  getUser as mockGetUser,
  login as mockLogin,
  logout as mockLogout,
  onEvent as mockOnEvent,
  register as mockRegister,
} from "../lib/mockDb";
import {
  supaEnsureProfile,
  supaGetProfile,
  supaGetUserId,
  supaOnAuthChange,
  supaResendSignupOtp,
  supaSendPasswordReset,
  supaSendPhoneOtp,
  supaSignIn,
  supaSignInWithOAuth,
  supaSignOut,
  supaSignUp,
  supaUpdatePassword,
  supaVerifyPhoneOtp,
  supaVerifySignupOtp,
  type SupaSignUpInput,
} from "../lib/supabase/auth";
import { getSupabase, isSupabaseConfigured } from "../lib/supabase";
import { backendMode, type Session } from "../lib/data";
import type { UserProfile } from "../lib/types";

export const DESIGNATED_ADMIN_ONLY_USER_ID = "e0934a1e-cbf4-434d-93f1-56ead67e8df7";

export function isDesignatedAdminSession(session: Session | null): boolean {
  return Boolean(
    session &&
      session.role === "admin" &&
      session.userId === DESIGNATED_ADMIN_ONLY_USER_ID,
  );
}

export function hasStoredAuthHint(): boolean {
  try {
    if (typeof localStorage === "undefined") return false;
    if (!isSupabaseConfigured) {
      return Boolean(localStorage.getItem("datevra-session-v1"));
    }
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith("sb-") && k.endsWith("-auth-token")) {
        return Boolean(localStorage.getItem(k));
      }
    }
    return false;
  } catch {
    return false;
  }
}

export type AuthResult =
  | { ok: true; notice?: string }
  | { ok: false; error: string };

interface AuthContextValue {
  session: Session | null;
  user: UserProfile | null;
  isAdmin: boolean;
  isDesignatedAdminOnly: boolean;
  ready: boolean;
  mode: "demo" | "supabase";
  login: (email: string, password: string) => Promise<AuthResult>;
  loginWithOAuth: (provider: "google" | "apple") => Promise<AuthResult>;
  sendPhoneOtp: (phoneE164: string) => Promise<AuthResult>;
  verifyPhoneOtp: (
    phoneE164: string,
    token: string,
    profile?: Partial<SupaSignUpInput>,
  ) => Promise<AuthResult>;
  register: (input: SupaSignUpInput) => Promise<AuthResult>;
  verifySignupOtp: (
    email: string,
    token: string,
    profile: Omit<SupaSignUpInput, "email" | "password">,
  ) => Promise<AuthResult>;
  resendSignupOtp: (email: string) => Promise<AuthResult>;
  updatePassword: (password: string) => Promise<AuthResult>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  sendPasswordReset: (email: string) => Promise<AuthResult>;
}

const AUTH_CONTEXT_KEY = Symbol.for("__datevra_auth_context__");
const globalAuthStore = globalThis as Record<symbol, ReturnType<typeof createContext<AuthContextValue | null>> | undefined>;
const AuthContext =
  globalAuthStore[AUTH_CONTEXT_KEY] ??
  (globalAuthStore[AUTH_CONTEXT_KEY] = createContext<AuthContextValue | null>(null));

async function supaRole(userId: string): Promise<"user" | "admin"> {
  const c = getSupabase();
  if (!c) return "user";
  try {
    const { data: rpcIsAdmin, error: rpcErr } = await c.rpc("is_admin");
    if (!rpcErr && typeof rpcIsAdmin === "boolean") {
      return rpcIsAdmin ? "admin" : "user";
    }
  } catch {
    /* fallback to profile query */
  }
  const { data } = await c
    .from("profiles")
    .select("is_admin")
    .eq("id", userId)
    .maybeSingle();
  return (data as { is_admin?: boolean } | null)?.is_admin ? "admin" : "user";
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [ready, setReady] = useState(false);
  const mode = backendMode();

  const refresh = useCallback(async () => {
    if (!isSupabaseConfigured) {
      const s = mockGetSession();
      setSession(s);
      setUser(s ? (mockGetUser(s.userId) ?? null) : null);
      setReady(true);
      return;
    }
    const uid = await supaGetUserId();
    if (!uid) {
      setSession(null);
      setUser(null);
      setReady(true);
      return;
    }
    let [profile, role] = await Promise.all([supaGetProfile(uid), supaRole(uid)]);
    if (!profile) {
      profile = await supaEnsureProfile(uid);
    }
    const finalRole: "user" | "admin" = role === "admin" || Boolean(profile?.isAdmin) ? "admin" : "user";
    setSession({ userId: uid, role: finalRole });
    setUser(profile);
    setReady(true);
  }, []);

  useEffect(() => {
    void refresh();
    if (isSupabaseConfigured) {
      return supaOnAuthChange(() => void refresh());
    }
    const offs = [
      mockOnEvent("auth", () => void refresh()),
      mockOnEvent("profile", () => void refresh()),
      mockOnEvent("payments", () => void refresh()),
    ];
    return () => offs.forEach((off) => off());
  }, [refresh]);

  // Keep authenticated member's profile & membership tier immediately synced across pages
  useEffect(() => {
    if (!isSupabaseConfigured || !session?.userId) return;
    const c = getSupabase();
    if (!c) return;
    const uid = session.userId;
    const ch = c
      .channel(`dv-auth-sync-${uid}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "profiles", filter: `id=eq.${uid}` },
        () => void refresh(),
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "subscriptions", filter: `user_id=eq.${uid}` },
        () => void refresh(),
      )
      .subscribe();
    return () => {
      void c.removeChannel(ch);
    };
  }, [session?.userId, refresh]);

  const login = useCallback(
    async (email: string, password: string): Promise<AuthResult> => {
      if (!isSupabaseConfigured) {
        const r = mockLogin(email, password);
        if (r.ok) await refresh();
        return r.ok ? { ok: true } : { ok: false, error: r.error };
      }
      const r = await supaSignIn(email, password);
      if (r.ok) await refresh();
      return r.ok ? { ok: true } : { ok: false, error: r.error ?? "Sign-in failed." };
    },
    [refresh],
  );

  const loginWithOAuth = useCallback(
    async (provider: "google" | "apple"): Promise<AuthResult> => {
      if (!isSupabaseConfigured) {
        return {
          ok: false,
          error: `${provider === "google" ? "Google" : "Apple"} sign-in requires a live Supabase connection.`,
        };
      }
      const r = await supaSignInWithOAuth(provider);
      return r.ok ? { ok: true } : { ok: false, error: r.error ?? "Social sign-in failed." };
    },
    [],
  );

  const sendPhoneOtp = useCallback(async (phoneE164: string): Promise<AuthResult> => {
    if (!isSupabaseConfigured) {
      return {
        ok: false,
        error: "Phone OTP sign-in requires a live Supabase connection with SMS enabled.",
      };
    }
    const r = await supaSendPhoneOtp(phoneE164);
    return r.ok
      ? { ok: true, notice: "A 6-digit verification code has been sent via SMS." }
      : { ok: false, error: r.error ?? "Could not send SMS verification code." };
  }, []);

  const verifyPhoneOtp = useCallback(
    async (
      phoneE164: string,
      token: string,
      profile?: Partial<SupaSignUpInput>,
    ): Promise<AuthResult> => {
      if (!isSupabaseConfigured) {
        return {
          ok: false,
          error: "Phone OTP verification requires a live Supabase connection.",
        };
      }
      const r = await supaVerifyPhoneOtp(phoneE164, token, profile);
      if (!r.ok) return { ok: false, error: r.error ?? "Phone verification failed." };
      await refresh();
      return { ok: true };
    },
    [refresh],
  );

  const register = useCallback(
    async (input: SupaSignUpInput): Promise<AuthResult> => {
      if (!isSupabaseConfigured) {
        const r = mockRegister(input);
        if (r.ok) await refresh();
        return r.ok ? { ok: true } : { ok: false, error: r.error };
      }
      const r = await supaSignUp(input);
      if (!r.ok) return { ok: false, error: r.error ?? "Sign-up failed." };
      if (r.needsVerification) {
        return {
          ok: true,
          notice:
            "Account created — please check your email for the 6-digit verification code.",
        };
      }
      await refresh();
      return { ok: true };
    },
    [refresh],
  );

  const verifySignupOtp = useCallback(
    async (
      email: string,
      token: string,
      profile: Omit<SupaSignUpInput, "email" | "password">,
    ): Promise<AuthResult> => {
      if (!isSupabaseConfigured) {
        return { ok: false, error: "Email verification needs a live connection." };
      }
      const r = await supaVerifySignupOtp(email, token, profile);
      if (!r.ok) return { ok: false, error: r.error ?? "Verification failed." };
      await refresh();
      return { ok: true };
    },
    [refresh],
  );

  const resendSignupOtp = useCallback(
    async (email: string): Promise<AuthResult> => {
      if (!isSupabaseConfigured) {
        return { ok: false, error: "Email verification needs a live connection." };
      }
      const r = await supaResendSignupOtp(email);
      return r.ok ? { ok: true } : { ok: false, error: r.error ?? "Could not resend the code." };
    },
    [],
  );

  const updatePassword = useCallback(
    async (password: string): Promise<AuthResult> => {
      if (!isSupabaseConfigured) {
        return { ok: false, error: "Password update needs a live connection." };
      }
      const r = await supaUpdatePassword(password);
      if (!r.ok) return { ok: false, error: r.error ?? "Could not update password." };
      await refresh();
      return { ok: true };
    },
    [refresh],
  );

  const logout = useCallback(async () => {
    setSession(null);
    setUser(null);
    if (!isSupabaseConfigured) {
      mockLogout();
    } else {
      await supaSignOut();
    }
  }, []);

  const sendPasswordReset = useCallback(async (email: string): Promise<AuthResult> => {
    if (!isSupabaseConfigured) {
      // Demo mode has no email provider — honest no-op.
      return {
        ok: true,
        notice: "Password reset is unavailable in offline demo mode.",
      };
    }
    const r = await supaSendPasswordReset(email);
    return r.ok
      ? { ok: true, notice: "If an account exists for this email, a reset link is on its way." }
      : { ok: false, error: r.error ?? "Could not send reset email." };
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      user,
      isAdmin: session?.role === "admin",
      isDesignatedAdminOnly: isDesignatedAdminSession(session),
      ready,
      mode,
      login,
      loginWithOAuth,
      sendPhoneOtp,
      verifyPhoneOtp,
      register,
      verifySignupOtp,
      resendSignupOtp,
      updatePassword,
      logout,
      refresh,
      sendPasswordReset,
    }),
    [
      session,
      user,
      ready,
      mode,
      login,
      loginWithOAuth,
      sendPhoneOtp,
      verifyPhoneOtp,
      register,
      verifySignupOtp,
      resendSignupOtp,
      updatePassword,
      logout,
      refresh,
      sendPasswordReset,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}