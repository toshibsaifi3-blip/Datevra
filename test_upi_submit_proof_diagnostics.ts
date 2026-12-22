import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const read = (relPath: string) => fs.readFileSync(path.join(process.cwd(), relPath), "utf8");

test("upi-submit-proof defaults to active Gemini vision model and normalizes models/ prefix", () => {
  const edge = read("supabase/functions/upi-submit-proof/index.ts");
  assert.match(edge, /DEFAULT_GEMINI_MODEL\s*=\s*"gemini-3\.5-flash-lite"/);
  assert.match(edge, /replace\(\/\^models\\\/\/i,\s*""\)/);
  assert.match(edge, /encodeURIComponent\(GEMINI_MODEL\)/);
  assert.doesNotMatch(edge, /models\/\$\{GEMINI_MODEL\}:generateContent/);
});

test("upi-submit-proof configures structured JSON schema, adequate tokens, and gemini-2.5-only thinkingConfig", () => {
  const edge = read("supabase/functions/upi-submit-proof/index.ts");
  assert.match(edge, /SCREENSHOT_ANALYSIS_SCHEMA/);
  assert.match(edge, /responseSchema:\s*SCREENSHOT_ANALYSIS_SCHEMA/);
  assert.match(edge, /maxOutputTokens:\s*2048/);
  assert.match(edge, /model\.startsWith\("gemini-2\.5-"\)/);
  assert.match(edge, /thinkingConfig\s*=\s*\{\s*thinkingBudget:\s*0\s*\}/);
  assert.match(edge, /part\.thought\s*!==\s*true/);
  assert.match(edge, /stripJsonCodeFence/);
  assert.match(edge, /blockReason/);
  assert.match(edge, /finishReason/);
});

test("upi-submit-proof exposes distinct safe error codes and preserves 422 payment validation codes", () => {
  const edge = read("supabase/functions/upi-submit-proof/index.ts");
  const requiredCodes = [
    "SCREENSHOT_ANALYSIS_NOT_CONFIGURED",
    "SCREENSHOT_ANALYSIS_AUTH_FAILED",
    "SCREENSHOT_ANALYSIS_MODEL_UNAVAILABLE",
    "SCREENSHOT_ANALYSIS_RATE_LIMITED",
    "SCREENSHOT_ANALYSIS_TIMEOUT",
    "SCREENSHOT_ANALYSIS_SERVICE_UNAVAILABLE",
    "SCREENSHOT_ANALYSIS_BAD_REQUEST",
    "SCREENSHOT_ANALYSIS_UNREADABLE",
    "SCREENSHOT_UTR_MISMATCH",
    "SCREENSHOT_AMOUNT_MISMATCH",
  ];
  for (const code of requiredCodes) {
    assert.ok(edge.includes(code), `Missing expected error code: ${code}`);
  }
  assert.match(edge, /504/);
  assert.match(edge, /503/);
  assert.match(edge, /429/);
  assert.match(edge, /413/);
  assert.match(edge, /checkRateLimit\(db,\s*"upi_submit_proof"/);
  assert.match(edge, /analyzeScreenshot\(bytes,\s*fileCheck\.mimeType\)/);
  assert.match(edge, /service_submit_direct_upi_payment_proof/);
  assert.match(edge, /service_submit_direct_upi_cafe_payment_proof/);
  assert.doesNotMatch(edge, /service_submit_upi_payment_proof/);
});

test("diagnostic sanitizer redacts API keys, bearer tokens, emails, and 10+ digit numbers", () => {
  const edge = read("supabase/functions/upi-submit-proof/index.ts");
  assert.match(edge, /function sanitizeDiagnosticText/);
  const match = edge.match(/function sanitizeDiagnosticText\(raw: string\): string \{([\s\S]*?)\n\}/);
  assert.ok(match, "sanitizeDiagnosticText implementation not found");
  const sanitize = new Function("raw", match[1]) as (raw: string) => string;

  const sampleKey = ["AIza", "SyFakeTestKey_1234567890abcdef"].join("");
  const cleaned = sanitize(
    `Request failed for ${sampleKey} with Bearer secret.jwt.token key=abc123 user=test@example.com utr=435678901234`,
  );
  assert.ok(!cleaned.includes(sampleKey), "API key leaked in diagnostic log");
  assert.ok(!cleaned.includes("secret.jwt.token"), "Bearer token leaked in diagnostic log");
  assert.ok(!cleaned.includes("abc123"), "Query key leaked in diagnostic log");
  assert.ok(!cleaned.includes("test@example.com"), "Email leaked in diagnostic log");
  assert.ok(!cleaned.includes("435678901234"), "UTR-like number leaked in diagnostic log");
  assert.ok(cleaned.includes("[REDACTED_KEY]"));
  assert.ok(cleaned.includes("[REDACTED_EMAIL]"));
  assert.ok(cleaned.includes("[REDACTED_NUM]"));
});

test("upi-submit-proof has no duplicate indiaDate helper and validates paymentId UUID format", () => {
  const edge = read("supabase/functions/upi-submit-proof/index.ts");
  const declarations = edge.match(/(function\s+indiaDate\b|const\s+indiaDate\s*=)/g) ?? [];
  assert.equal(declarations.length, 0, `Expected 0 indiaDate declarations after no-date verification, found ${declarations.length}`);
  assert.match(edge, /\[0-9a-f\]\{8\}-\[0-9a-f\]\{4\}-\[0-9a-f\]\{4\}-\[0-9a-f\]\{4\}-\[0-9a-f\]\{12\}/i);
});

test("CafeReservationCheckout extracts structured error message from FunctionsHttpError context", () => {
  const checkout = read("src/pages/user/CafeReservationCheckout.tsx");
  assert.match(checkout, /functions\.invoke\("upi-submit-proof"/);
  assert.match(checkout, /invokeError[\s\S]*?\.context/);
  assert.match(checkout, /ctx\.clone\(\)\.json\(\)/);
  assert.match(checkout, /reservation_status !== "CONFIRMED"/);
  assert.match(checkout, /Your table is booked\./);
});
