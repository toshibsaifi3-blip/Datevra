import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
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
  updateUser as mockUpdateUser,
} from "../lib/mockDb";
import {
  hasPendingOAuthCallback,
  supaGetProfile,
  supaGetUserId,
  supaOnAuthChange,
  supaResendSignupOtp,
  supaSendPasswordReset,
  supaSignIn,
  supaSignInWithOAuth,
  supaSignOut,
  supaSignUp,
  supaUpdatePassword,
  supaVerifySignupOtp,
  type SupaSignUpInput,
} from "../lib/supabase/auth";
import { getSupabase, isSupabaseConfigured } from "../lib/supabase";
import { validSignupPhotoCount, validatePhotoFile, SIGNUP_PHOTO_REQUIRED_MESSAGE } from "../lib/photos";
import { backendMode, type Session } from "../lib/data";
import { runLogoutPresenceCleanup } from "../lib/presenceSession";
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
  loginWithOAuth: (provider: "google") => Promise<AuthResult>;
  pendingProfileId: string | null;
  profileUnavailable: boolean;
  signupFiles: File[];
  register: (input: SupaSignUpInput, files: File[]) => Promise<AuthResult>;
  verifySignupOtp: (
    email: string,
    token: string,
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
  const [pendingProfileId, setPendingProfileId] = useState<string | null>(null);
  const [profileUnavailable, setProfileUnavailable] = useState(false);
  const [draft, setDraft] = useState<{ uid: string; files: File[] } | null>(null);
  const refreshSeqRef = useRef(0);
  const mode = backendMode();

  const refresh = useCallback(async () => {
    const seq = ++refreshSeqRef.current;
    if (!isSupabaseConfigured) {
      const s = mockGetSession();
      if (seq !== refreshSeqRef.current) return;
      setSession(s);
      setUser(s ? (mockGetUser(s.userId) ?? null) : null);
      setReady(true);
      return;
    }
    const uid = await supaGetUserId();
    if (seq !== refreshSeqRef.current) return;
    if (!uid) {
      setPendingProfileId(null);
      setProfileUnavailable(false);
      setSession(null);
      setUser(null);
      // If an OAuth PKCE/hash callback is still being exchanged in the URL, wait for the
      // callback handler or auth state event instead of bouncing ProtectedRoute prematurely.
      if (!hasPendingOAuthCallback()) {
        setReady(true);
      }
      return;
    }
    const [result, role] = await Promise.all([
      supaGetProfile(uid).then(profile => ({ profile, failed: false }), () => ({ profile: null, failed: true })),
      supaRole(uid),
    ]);
    if (seq !== refreshSeqRef.current) return;
    const { profile, failed } = result;
    setProfileUnavailable(failed);
    setPendingProfileId(!profile && !failed ? uid : null);
    if (!profile) {
      setUser(null);
      setSession(null);
      setReady(true);
      return;
    }
    setDraft(null);
    const finalRole: "user" | "admin" = role === "admin" || Boolean(profile?.isAdmin) ? "admin" : "user";
    setSession({ userId: uid, role: finalRole });
    setUser(profile);
    setReady(true);
  }, []);

  useEffect(() => {
    void refresh();
    if (isSupabaseConfigured) {
      // Safety net: if the user landed on a URL with OAuth params that never produce a session
      // (e.g., stale or invalid `?code=`), ensure `ready` still settles cleanly.
      const fallbackTimer = hasPendingOAuthCallback()
        ? window.setTimeout(() => setReady(true), 4500)
        : null;
      const unsub = supaOnAuthChange(() => void refresh());
      return () => {
        if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
        unsub();
      };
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
    let debounceTimer: number | null = null;
    const scheduleRefresh = () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        void refresh();
      }, 150);
    };
    const ch = c
      .channel(`dv-auth-sync-${uid}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "profiles", filter: `id=eq.${uid}` },
        scheduleRefresh,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "subscriptions", filter: `user_id=eq.${uid}` },
        scheduleRefresh,
      )
      .subscribe();
    return () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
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
    async (provider: "google"): Promise<AuthResult> => {
      if (!isSupabaseConfigured) {
        return {
          ok: false,
          error: "Google sign-in requires a live Supabase connection.",
        };
      }
      const r = await supaSignInWithOAuth(provider);
      return r.ok ? { ok: true } : { ok: false, error: r.error ?? "Social sign-in failed." };
    },
    [],
  );

  const register = useCallback(
    async (input: SupaSignUpInput, files: File[]): Promise<AuthResult> => {
      if (!validSignupPhotoCount(files.length) || files.some(validatePhotoFile)) {
        return { ok: false, error: SIGNUP_PHOTO_REQUIRED_MESSAGE };
      }
      if (!isSupabaseConfigured) {
        const r = mockRegister(input);
        if (r.ok) {
          mockUpdateUser(r.session.userId, { photos: files.map(f => URL.createObjectURL(f)) });
          await refresh();
        }
        return r.ok ? { ok: true } : { ok: false, error: r.error };
      }
      const r = await supaSignUp(input);
      if (!r.ok) return { ok: false, error: r.error ?? "Sign-up failed." };
      if (r.userId) setDraft({ uid: r.userId, files });
      if (r.needsVerification) {
        return {
          ok: true,
          notice:
            "Please check your email for the 6-digit verification code.",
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
    ): Promise<AuthResult> => {
      if (!isSupabaseConfigured) {
        return { ok: false, error: "Email verification needs a live connection." };
      }
      const r = await supaVerifySignupOtp(email, token);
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
    try {
      await runLogoutPresenceCleanup();
    } catch {
      /* never block sign-out if presence cleanup fails */
    }
    ++refreshSeqRef.current;
    setDraft(null);
    setPendingProfileId(null);
    setProfileUnavailable(false);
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
      pendingProfileId,
      profileUnavailable,
      signupFiles: draft && draft.uid === pendingProfileId ? draft.files : [],
      isAdmin: session?.role === "admin",
      isDesignatedAdminOnly: isDesignatedAdminSession(session),
      ready,
      mode,
      login,
      loginWithOAuth,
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
      pendingProfileId,
      profileUnavailable,
      draft,
      ready,
      mode,
      login,
      loginWithOAuth,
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