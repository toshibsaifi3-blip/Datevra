import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

test("Datevra membership checkout uses native direct UPI without retired gateway references", () => {
  const page = read("src/pages/user/Membership.tsx");
  assert.match(page, /createDirectUpiMembershipOrder/);
  assert.match(page, /submitUpiPaymentProof/);
  assert.doesNotMatch(page, /createYoupiMembershipOrder|youpi_pg|youpi_order/);
});

test("UPI transaction references are NPCI-compliant and legacy underscore references are normalized", () => {
  const shared = read("supabase/functions/_shared/upiDirect.ts");
  assert.match(shared, /replace\(\/\[\^A-Za-z0-9\]\/g, ""\)/);
  assert.match(shared, /normalizedRef\.length > 35/);
  assert.match(shared, /upiTransactionRef/);
});

test("UPI app launchers use platform-specific deep links and show the Android generic chooser first", () => {
  const launchers = read("src/components/UpiAppLaunchers.tsx");
  assert.match(launchers, /gpay:\/\/upi\/pay/);
  assert.match(launchers, /com\.google\.android\.apps\.nbu\.paisa\.user/);
  assert.match(launchers, /phonepe:\/\/upi\/pay/);
  assert.match(launchers, /com\.phonepe\.app/);
  assert.match(launchers, /intent:\/\/pay\$\{query\}#Intent;scheme=upi;package=\$\{app\.packageName\};end/);
  assert.match(launchers, /Pay with any UPI app/);
  assert.match(launchers, /sanitizeUpiIntentUri/);
});

test("both UPI order APIs normalize the database URI before returning it", () => {
  const membershipOrder = read("supabase/functions/direct-upi-create-order/index.ts");
  const cafeOrder = read("supabase/functions/cafe-upi-create-order/index.ts");
  assert.match(membershipOrder, /sanitizeUpiIntentUri\(rawUpiIntentUri\)/);
  assert.match(cafeOrder, /sanitizeUpiIntentUri\(rawUpiIntentUri\)/);
});

test("server-side proof submission OCR-matches first 8 UTR digits and exact amount with rate limiting", () => {
  const edge = read("supabase/functions/upi-submit-proof/index.ts");
  assert.match(edge, /GEMINI_API_KEY/);
  assert.match(edge, /service_submit_direct_upi_payment_proof/);
  assert.match(edge, /SCREENSHOT_UTR_MISMATCH/);
  assert.match(edge, /SCREENSHOT_AMOUNT_MISMATCH/);
  assert.match(edge, /screenshotDigits\.slice\(0, 8\)\s*===\s*enteredDigits\.slice\(0, 8\)/);
  assert.match(edge, /checkRateLimit\(db,\s*"upi_submit_proof"/);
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
  const databaseGate = read("db/migrations/073_direct_upi_database_enforced_screenshot_gate.sql");
  assert.match(databaseGate, /TRUSTED_BANK_AND_SCREENSHOT_VERIFICATION_REQUIRED/);
  assert.match(databaseGate, /ocr_extracted_utr/);
  assert.match(databaseGate, /trusted_webhook/);
  assert.doesNotMatch(databaseGate, /bank_csv_import/);
  const manualDisabled = read("db/migrations/074_disable_manual_direct_upi_activation.sql");
  assert.match(manualDisabled, /admin_reconcile_direct_upi_bank_transaction/);
  assert.match(manualDisabled, /NOT IN/);
  const adminVerify = read("db/migrations/075_block_manual_direct_upi_admin_verify.sql");
  assert.match(adminVerify, /DIRECT_UPI_AUTO_VERIFICATION_ONLY/);
  const consistency = read("db/migrations/077_direct_upi_analysis_consistency.sql");
  assert.match(consistency, /edited_or_composited_probability/);
  assert.match(consistency, /ai_generated_probability/);
  const finalGate = read("db/migrations/078_direct_upi_final_activation_hardening.sql");
  assert.match(finalGate, /reconciled_at IS NOT NULL/);
  assert.match(finalGate, /duplicate_utr_detected IS FALSE/);
  assert.match(finalGate, /order_ref IS NULL/);
  const realtime = read("db/migrations/079_enable_payments_realtime.sql");
  assert.match(realtime, /ALTER PUBLICATION supabase_realtime ADD TABLE public.payments/);
  assert.match(globalUtr, /ux_payments_utr_global/);
  assert.match(webhook, /direct_upi_bank_webhook_deliveries/);
});

test("removed gateway endpoints are retired", () => {
  for (const name of ["youpi-create-order", "youpi-payment-status", "youpi-admin-review", "youpi-webhook", "upi-bank-reconcile"]) {
    const source = read(`supabase/functions/${name}/index.ts`);
    assert.match(source, /status: 410/);
    assert.match(source, /PAYMENT_ENDPOINT_RETIRED|MANUAL_BANK_RECONCILIATION_DISABLED/);
  }
});
