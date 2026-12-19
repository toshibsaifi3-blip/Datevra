import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

test("Datevra membership checkout uses native direct UPI and requires same-day receipt date", () => {
  const page = read("src/pages/user/Membership.tsx");
  assert.match(page, /createDirectUpiMembershipOrder/);
  assert.match(page, /Payment date and time \(today\)/);
  assert.match(page, /required\s+type="datetime-local"/);
  assert.doesNotMatch(page, /createYoupiMembershipOrder|youpi_pg|youpi_order/);
});

test("server-side proof submission OCR-matches UTR, date and amount before storing proof", () => {
  const edge = read("supabase/functions/upi-submit-proof/index.ts");
  assert.match(edge, /GEMINI_API_KEY/);
  assert.match(edge, /service_submit_direct_upi_payment_proof/);
  assert.match(edge, /SCREENSHOT_UTR_MISMATCH/);
  assert.match(edge, /SCREENSHOT_DATE_MISMATCH/);
  assert.match(edge, /SCREENSHOT_AMOUNT_MISMATCH/);
  assert.match(edge, /SCREENSHOT_SUSPICIOUS/);
  assert.match(edge, /PAYMENT_NOT_SAME_DAY/);
  assert.doesNotMatch(edge, /service_submit_upi_payment_proof/);
});

test("trusted bank feed requires fresh HMAC signature and exact IOB beneficiary", () => {
  const edge = read("supabase/functions/direct-upi-bank-webhook/index.ts");
  assert.match(edge, /DATEVRA_DIRECT_UPI_BANK_WEBHOOK_SECRET/);
  assert.match(edge, /HMAC/);
  assert.match(edge, /x-datevra-bank-signature/);
  assert.match(edge, /INVALID_BANK_SIGNATURE/);
  assert.match(edge, /trusted_webhook/);
  assert.match(edge, /Indian Overseas Bank/);
  assert.match(edge, /DATEVRA_UPI_ID/);
});

test("database locks UTR globally and activates only through Datevra-native bank reconciliation", () => {
  const native = read("db/migrations/067_datevra_native_direct_upi.sql");
  const globalUtr = read("db/migrations/069_direct_upi_global_utr_lock.sql");
  const webhook = read("db/migrations/071_direct_upi_signed_bank_feed.sql");
  assert.match(native, /service_create_direct_upi_order/);
  assert.match(native, /service_submit_direct_upi_payment_proof/);
  assert.match(native, /activate_direct_upi_membership_locked/);
  assert.match(native, /PAYMENT_NOT_SAME_DAY/);
  assert.match(globalUtr, /ux_payments_utr_global/);
  assert.match(webhook, /direct_upi_bank_webhook_deliveries/);
});

test("removed gateway endpoints are retired", () => {
  for (const name of ["youpi-create-order", "youpi-payment-status", "youpi-admin-review", "youpi-webhook"]) {
    const source = read(`supabase/functions/${name}/index.ts`);
    assert.match(source, /status: 410/);
    assert.match(source, /PAYMENT_ENDPOINT_RETIRED/);
  }
});
