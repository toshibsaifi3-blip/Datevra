import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  friendlyAuthError,
  getOAuthRedirectUrl,
  hasPendingOAuthCallback,
  isSafeOAuthRedirectUrl,
  parseOAuthCallbackParams,
} from "./src/lib/supabase/auth";

const ROOT = process.cwd();

function read(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Google Sign-In End-to-End Verification", () => {
  it("1. Supabase client enables PKCE, URL session detection, persistence, and auto-refresh", () => {
    const supa = read("src/lib/supabase.ts");
    assert.match(supa, /persistSession:\s*true/);
    assert.match(supa, /autoRefreshToken:\s*true/);
    assert.match(supa, /detectSessionInUrl:\s*true/);
    assert.match(supa, /flowType:\s*["']pkce["']/);
  });

  it("2. OAuth redirect URL uses active origin + /auth/callback and rejects unsafe schemes", () => {
    assert.equal(getOAuthRedirectUrl("https://datevra.com"), "https://datevra.com/auth/callback");
    assert.equal(getOAuthRedirectUrl("https://datevra.com/"), "https://datevra.com/auth/callback");
    assert.equal(getOAuthRedirectUrl("http://localhost:3000"), "http://localhost:3000/auth/callback");

    assert.equal(
      isSafeOAuthRedirectUrl("https://buendstsgzdcmzaodurp.supabase.co/auth/v1/authorize?provider=google"),
      true,
    );
    assert.equal(isSafeOAuthRedirectUrl("http://localhost:54321/auth/v1/authorize"), true);
    assert.equal(isSafeOAuthRedirectUrl("javascript:alert(1)"), false);
    assert.equal(isSafeOAuthRedirectUrl("data:text/html,hi"), false);
    assert.equal(isSafeOAuthRedirectUrl("http://evil.example.com/auth"), false);
  });

  it("3. OAuth callback parser handles PKCE codes, implicit hash tokens, OAuth errors, and ignores password recovery", () => {
    const pkce = parseOAuthCallbackParams("?code=abc-123-pkce", "");
    assert.equal(pkce.code, "abc-123-pkce");
    assert.equal(pkce.hasAccessToken, false);
    assert.equal(pkce.error, null);
    assert.equal(hasPendingOAuthCallback("?code=abc-123-pkce", "", "/auth/callback"), true);
    assert.equal(hasPendingOAuthCallback("?code=abc-123-pkce", "", "/app"), true);

    const hashTok = parseOAuthCallbackParams("", "#access_token=tok&refresh_token=ref&token_type=bearer");
    assert.equal(hashTok.hasAccessToken, true);
    assert.equal(hashTok.code, null);
    assert.equal(hasPendingOAuthCallback("", "#access_token=tok", "/auth/callback"), true);

    const queryErr = parseOAuthCallbackParams(
      "?error=access_denied&error_description=User+cancelled+Google+login",
      "",
    );
    assert.equal(queryErr.error, "access_denied");
    assert.equal(queryErr.errorDescription, "User cancelled Google login");

    const hashErr = parseOAuthCallbackParams(
      "",
      "#error=server_error&error_description=Unsupported+provider%3A+provider+is+not+enabled",
    );
    assert.equal(hashErr.error, "server_error");
    assert.match(hashErr.errorDescription ?? "", /provider is not enabled/i);

    // Password recovery links must NOT be treated as Google OAuth callbacks
    const recovery = parseOAuthCallbackParams("?code=rec-1&type=recovery", "");
    assert.equal(recovery.isRecovery, true);
    assert.equal(hasPendingOAuthCallback("?code=rec-1&type=recovery", "", "/reset-password"), false);
  });

  it("4. Friendly auth errors clearly translate OAuth provider, cancellation, redirect, and state failures", () => {
    assert.match(
      friendlyAuthError("Unsupported provider: provider is not enabled"),
      /Google sign-in is not enabled in Supabase Auth/i,
    );
    assert.match(friendlyAuthError("access_denied"), /cancelled/i);
    assert.match(friendlyAuthError("redirect_uri_mismatch"), /redirect URL/i);
    assert.match(friendlyAuthError("flow_state_not_found"), /expired/i);
  });

  it("5. Login and Register buttons wire Google OAuth, guard against duplicate clicks, preserve Email+OTP/Phone, and keep Apple removed", () => {
    const login = read("src/pages/public/Login.tsx");
    const register = read("src/pages/public/Register.tsx");

    // Both pages render Continue with Google and call handleOAuth("google")
    assert.match(login, /Continue with Google/);
    assert.match(login, /handleOAuth\("google"\)/);
    assert.match(login, /oauthInFlightRef\.current/);
    assert.match(login, /pageshow/);
    assert.match(login, /oauthError/);
    assert.match(login, /session\.role === "admin" \? "\/admin" : "\/app"/);

    assert.match(register, /Continue with Google/);
    assert.match(register, /handleOAuth\("google"\)/);
    assert.match(register, /oauthInFlightRef\.current/);
    assert.match(register, /pageshow/);
    // Email + OTP + mandatory phone capture remain intact on Register
    assert.match(register, /verifySignupOtp/);
    assert.match(register, /resendSignupOtp/);
    assert.match(register, /validateRegistrationContact/);
    assert.match(register, /id="register-phone"/);

    // Apple login remains completely absent
    assert.doesNotMatch(login, /Continue with Apple|Sign in with Apple|handleOAuth\("apple"\)|/i);
    assert.doesNotMatch(register, /Continue with Apple|Sign in with Apple|handleOAuth\("apple"\)|/i);
  });

  it("6. Dedicated /auth/callback route completes PKCE/hash exchange, ensures profile without duplicates, and redirects to /app or /admin", () => {
    const app = read("src/App.tsx");
    const callback = read("src/pages/public/AuthCallback.tsx");
    const auth = read("src/lib/supabase/auth.ts");
    const authCtx = read("src/context/AuthContext.tsx");

    assert.match(app, /path="auth\/callback"/);
    assert.match(callback, /supaCompleteOAuthCallback/);
    assert.match(callback, /await refresh\(\)/);
    assert.match(callback, /session\.role === "admin" \? "\/admin" : "\/app"/);
    // Google callback never routes through email OTP or onboarding forced trap
    assert.doesNotMatch(callback, /verifySignupOtp|\/register/);

    // Callback handler exchanges PKCE code safely, strips URL params, and calls supaEnsureProfile
    assert.match(auth, /exchangeCodeForSession/);
    assert.match(auth, /window\.history\.replaceState/);
    assert.match(auth, /await supaEnsureProfile\(userId\)/);
    // Profile provisioning deduplicates concurrent calls, uses ignoreDuplicates, and falls back on missing columns
    assert.match(auth, /ensureProfileInFlight/);
    assert.match(auth, /onConflict:\s*"id",\s*ignoreDuplicates:\s*true/);
    assert.match(auth, /isMissingColumnError\(pErr\)/);

    // AuthContext guards against stale refresh overwrites and waits during OAuth callback exchange
    assert.match(authCtx, /refreshSeqRef/);
    assert.match(authCtx, /hasPendingOAuthCallback/);
  });

  it("7. AuthCallback, Login, and Register render cleanly via React SSR", async () => {
    const React = await import("react");
    (globalThis as Record<string, unknown>).React = React;
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { MemoryRouter } = await import("react-router-dom");
    const { AuthProvider } = await import("./src/context/AuthContext");
    const { default: Login } = await import("./src/pages/public/Login");
    const { default: Register } = await import("./src/pages/public/Register");
    const { default: AuthCallback } = await import("./src/pages/public/AuthCallback");

    const renderPage = (route: string, el: React.ReactElement) =>
      renderToStaticMarkup(
        React.createElement(
          MemoryRouter,
          { initialEntries: [route] },
          React.createElement(AuthProvider, null, el),
        ),
      );

    const loginHtml = renderPage("/login", React.createElement(Login));
    assert.match(loginHtml, /Continue with Google/);
    assert.doesNotMatch(loginHtml, /Continue with Apple|Sign in with Apple/i);

    const registerHtml = renderPage("/register", React.createElement(Register));
    assert.match(registerHtml, /Continue with Google/);
    assert.match(registerHtml, /Phone number/i);
    assert.doesNotMatch(registerHtml, /Continue with Apple|Sign in with Apple/i);

    const callbackHtml = renderPage("/auth/callback", React.createElement(AuthCallback));
    assert.match(callbackHtml, /Completing Google sign-in/i);
  });
});
