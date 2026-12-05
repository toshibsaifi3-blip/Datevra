import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

(globalThis as unknown as { React: typeof React }).React = React;

import { AuthProvider } from "./src/context/AuthContext";
import Login from "./src/pages/public/Login";
import Register from "./src/pages/public/Register";
import { validateRegistrationContact } from "./src/lib/phone";
import { MEMBER_PROFILE_COLUMNS } from "./src/lib/supabase/mappers";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTsFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe("DATEVRA — REMOVE APPLE LOGIN REGRESSION SUITE", () => {
  it("1. Rendered Login screen has zero Apple login UI while keeping Google login & Email/Password login", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        { initialEntries: ["/login"] },
        React.createElement(AuthProvider, null, React.createElement(Login)),
      ),
    );

    assert.equal(/apple|/i.test(html), false, "Rendered Login page must not contain Apple login UI");
    assert.ok(html.includes("Continue with Google"), "Rendered Login page must keep Google login button");
    assert.ok(html.includes("Email address"), "Rendered Login page must keep Email address field");
    assert.ok(html.includes("Password"), "Rendered Login page must keep Password field");
    assert.ok(html.includes("Sign in"), "Rendered Login page must keep Sign in submit button");
    assert.ok(html.includes("Forgot password?"), "Rendered Login page must keep password recovery link");
  });

  it("2. Rendered Register screen has zero Apple login UI while keeping Google signup, Email OTP & mandatory Phone capture", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        { initialEntries: ["/register"] },
        React.createElement(AuthProvider, null, React.createElement(Register)),
      ),
    );

    assert.equal(/apple|/i.test(html), false, "Rendered Register page must not contain Apple login UI");
    assert.ok(html.includes("Continue with Google"), "Rendered Register page must keep Google sign-up button");
    assert.ok(html.includes("Email address"), "Rendered Register page must keep mandatory Email address field");
    assert.ok(html.includes("Phone number"), "Rendered Register page must keep mandatory Phone number field");
    assert.ok(
      html.includes("Send Email Verification Code"),
      "Rendered Register page must keep Email OTP registration flow",
    );
  });

  it("3. Codebase-wide audit confirms zero Apple login UI or Apple OAuth calls anywhere in src/", () => {
    const srcFiles = walkTsFiles(path.join(ROOT, "src"));
    const forbiddenAppleAuthPattern =
      /Sign in with Apple|Continue with Apple|handleOAuth\(["']apple["']\)|provider:\s*["']apple["']|"google"\s*\|\s*"apple"|/;

    for (const file of srcFiles) {
      const content = fs.readFileSync(file, "utf8");
      assert.equal(
        forbiddenAppleAuthPattern.test(content),
        false,
        `Unexpected Apple login reference found in ${path.relative(ROOT, file)}`,
      );
    }

    // Explicitly verify Google OAuth and Email OTP utilities remain intact
    const authTs = read("src/lib/supabase/auth.ts");
    const authCtx = read("src/context/AuthContext.tsx");
    assert.match(authTs, /export async function supaSignInWithOAuth\(\s*provider: "google"/);
    assert.match(authTs, /c\.auth\.signInWithOAuth\(/);
    assert.match(authTs, /prompt:\s*"select_account"/);
    assert.match(authTs, /c\.auth\.signUp\(/);
    assert.match(authTs, /c\.auth\.verifyOtp\(/);
    assert.match(authTs, /supaResendSignupOtp/);
    assert.match(authTs, /supaSendPasswordReset/);
    assert.match(authCtx, /loginWithOAuth:\s*\(provider:\s*"google"\)\s*=>\s*Promise<AuthResult>/);
  });

  it("4. Mandatory phone validation and phone number privacy remain untouched", () => {
    assert.equal(validateRegistrationContact("member@datevra.test", "+91", "9876543210").ok, true);
    assert.equal(validateRegistrationContact("member@datevra.test", "+91", "").ok, false);
    assert.equal(validateRegistrationContact("", "+91", "9876543210").ok, false);
    assert.equal(
      /\bphone\b/.test(MEMBER_PROFILE_COLUMNS),
      false,
      "Public/member profile column projection must never expose phone",
    );
  });
});
