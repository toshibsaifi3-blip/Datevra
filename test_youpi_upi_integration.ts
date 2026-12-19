import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

// Minimal browser storage polyfill for mockDb
const memoryStorage = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (k: string) => memoryStorage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      memoryStorage.set(k, v);
    },
    removeItem: (k: string) => {
      memoryStorage.delete(k);
    },
    clear: () => {
      memoryStorage.clear();
    },
  },
});

import * as mockDb from "./src/lib/mockDb.ts";
import { formatInrPaise, getMembershipPriceBreakdown } from "./src/lib/membershipPricing.ts";
import { hmacSha256Hex } from "./supabase/functions/_shared/crypto.ts";
import {
  AUTHORITATIVE_MEMBERSHIP_PLANS,
  buildDatevraOrderId,
  buildReturnUrl,
  classifyYoupiLifecycleEvent,
  createYoupiGatewaySession,
  resolveMembershipPlanSpec,
  verifyYoupiWebhookRequest,
} from "./supabase/functions/_shared/youpi.ts";
import {
  analyzeDuplicatePaymentsAndUtrs,
  describeYoupiPaymentStatus,
  extractYoupiReturnOrderId,
  sanitizeLaunchUrl,
} from "./src/lib/youpiCheckout.ts";

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

function walkTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsFiles(full));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

const TEST_WEBHOOK_SECRET = "test_youpi_webhook_secret_only_for_unit_tests";
const TEST_MERCHANT_ID = "merch_datevra_test";

async function signWebhook(
  payload: Record<string, unknown>,
  options?: {
    secret?: string;
    timestampHeader?: string;
    deliveryIdHeader?: string;
    eventHeader?: string;
    timestampedBodyMode?: boolean;
  },
) {
  const rawBody = JSON.stringify(payload);
  const ts = options?.timestampHeader ?? String(payload.timestamp ?? Date.now());
  const secret = options?.secret ?? TEST_WEBHOOK_SECRET;
  const sigInput = options?.timestampedBodyMode ? `${ts}.${rawBody}` : rawBody;
  const sigHex = await hmacSha256Hex(secret, sigInput);
  return {
    rawBody,
    signatureHeader: `sha256=${sigHex}`,
    timestampHeader: ts,
    deliveryIdHeader: options?.deliveryIdHeader ?? String(payload.deliveryId ?? ""),
    eventHeader: options?.eventHeader ?? String(payload.event ?? ""),
  };
}

test("YOUPI Scenario 1-4: Exact 18% GST totals and checkout session pricing for all membership tiers", async () => {
  assert.deepEqual(getMembershipPriceBreakdown(499), { basePaise: 49900, gstPaise: 8982, totalPaise: 58882 });
  assert.deepEqual(getMembershipPriceBreakdown(799), { basePaise: 79900, gstPaise: 14382, totalPaise: 94282 });
  assert.deepEqual(getMembershipPriceBreakdown(1199), { basePaise: 119900, gstPaise: 21582, totalPaise: 141482 });
  assert.deepEqual(getMembershipPriceBreakdown(799 - 499), { basePaise: 30000, gstPaise: 5400, totalPaise: 35400 });
  assert.equal(formatInrPaise(58882), "₹588.82");
  assert.equal(AUTHORITATIVE_MEMBERSHIP_PLANS.connect.amountInr, 499);
  assert.equal(AUTHORITATIVE_MEMBERSHIP_PLANS.connect.gstPaise, 8982);
  assert.equal(AUTHORITATIVE_MEMBERSHIP_PLANS.connect.amountPaise, 58882);
  assert.equal(AUTHORITATIVE_MEMBERSHIP_PLANS.plus.amountInr, 799);
  assert.equal(AUTHORITATIVE_MEMBERSHIP_PLANS.plus.gstPaise, 14382);
  assert.equal(AUTHORITATIVE_MEMBERSHIP_PLANS.plus.amountPaise, 94282);
  assert.equal(AUTHORITATIVE_MEMBERSHIP_PLANS.elite.amountInr, 1199);
  assert.equal(AUTHORITATIVE_MEMBERSHIP_PLANS.elite.gstPaise, 21582);
  assert.equal(AUTHORITATIVE_MEMBERSHIP_PLANS.elite.amountPaise, 141482);
  assert.equal(resolveMembershipPlanSpec("unknown_tier"), null);

  for (const tier of ["connect", "plus", "elite"] as const) {
    const spec = resolveMembershipPlanSpec(tier)!;
    const orderId = buildDatevraOrderId(1700000000000);
    assert.ok(orderId.startsWith("DVR_MEM_"));

    let capturedBody: Record<string, unknown> | null = null;
    let capturedHeaders: Record<string, string> | null = null;

    const fakeFetch: typeof fetch = async (_url, init) => {
      capturedHeaders = (init?.headers as Record<string, string>) ?? {};
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          paymentId: `pay_gw_${tier}`,
          orderId,
          amount: (spec.amountPaise / 100).toFixed(2),
          amountPaise: spec.amountPaise,
          currency: "INR",
          status: "ACTIVE",
          checkoutUrl: `https://pay.datevra.com/checkout/pay_gw_${tier}`,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const session = await createYoupiGatewaySession(
      {
        apiUrl: "https://pay.datevra.com",
        merchantId: TEST_MERCHANT_ID,
        merchantApiKey: "key_test_server_only",
      },
      {
        orderId,
        amountInr: spec.amountPaise / 100,
        returnUrl: buildReturnUrl("https://www.datevra.com", orderId),
        idempotencyKey: `idem_${orderId}`,
        metadata: { planId: tier },
      },
      fakeFetch,
    );

    assert.equal(session.paymentId, `pay_gw_${tier}`);
    assert.equal(session.amountPaise, spec.amountPaise);
    assert.equal(capturedHeaders?.["X-Merchant-Id"], TEST_MERCHANT_ID);
    assert.equal(capturedHeaders?.["X-Merchant-Key"], "key_test_server_only");
    assert.equal(capturedBody?.amount, (spec.amountPaise / 100).toFixed(2));
    assert.equal(capturedBody?.currency, "INR");
  }
});

test("YOUPI Scenario 5-9: Rejects wrong currency, invalid amount, forged signature, expired replay, timestamp/delivery mismatch, and wrong merchant", async () => {
  const now = Date.now();
  const basePayload = {
    event: "RECONCILED",
    settlementState: "RECONCILED",
    deliveryId: "del_test_001",
    timestamp: now,
    paymentId: "pay_gw_1",
    orderId: "DVR_MEM_123_AB",
    amount: "799.00",
    amountPaise: 79900,
    currency: "INR",
    method: "UPI",
    utr: "412345678901",
    merchantId: TEST_MERCHANT_ID,
  };

  // Invalid signature
  const invalidSig = await verifyYoupiWebhookRequest({
    rawBody: JSON.stringify(basePayload),
    signatureHeader: `sha256=${"a".repeat(64)}`,
    timestampHeader: String(now),
    deliveryIdHeader: basePayload.deliveryId,
    eventHeader: basePayload.event,
    webhookSecret: TEST_WEBHOOK_SECRET,
    expectedMerchantId: TEST_MERCHANT_ID,
    nowMs: now,
  });
  assert.equal(invalidSig.valid, false);
  assert.equal(invalidSig.code, "SIGNATURE_MISMATCH");

  // Missing sha256= format
  const badFormat = await verifyYoupiWebhookRequest({
    rawBody: JSON.stringify(basePayload),
    signatureHeader: "deadbeef",
    timestampHeader: String(now),
    webhookSecret: TEST_WEBHOOK_SECRET,
    nowMs: now,
  });
  assert.equal(badFormat.valid, false);
  assert.equal(badFormat.code, "INVALID_SIGNATURE_FORMAT");

  // Replayed / expired timestamp (> 2h window)
  const oldTs = now - 3 * 60 * 60 * 1000;
  const expiredPayload = { ...basePayload, timestamp: oldTs };
  const expiredSigned = await signWebhook(expiredPayload);
  const expiredRes = await verifyYoupiWebhookRequest({
    ...expiredSigned,
    webhookSecret: TEST_WEBHOOK_SECRET,
    expectedMerchantId: TEST_MERCHANT_ID,
    nowMs: now,
  });
  assert.equal(expiredRes.valid, false);
  assert.equal(expiredRes.code, "TIMESTAMP_EXPIRED");

  // Wrong merchantId
  const wrongMerchantPayload = { ...basePayload, merchantId: "merch_attacker_999" };
  const wrongMerchantSigned = await signWebhook(wrongMerchantPayload);
  const wrongMerchantRes = await verifyYoupiWebhookRequest({
    ...wrongMerchantSigned,
    webhookSecret: TEST_WEBHOOK_SECRET,
    expectedMerchantId: TEST_MERCHANT_ID,
    nowMs: now,
  });
  assert.equal(wrongMerchantRes.valid, false);
  assert.equal(wrongMerchantRes.code, "MERCHANT_MISMATCH");

  // Wrong currency
  const usdPayload = { ...basePayload, currency: "USD" };
  const usdSigned = await signWebhook(usdPayload);
  const usdRes = await verifyYoupiWebhookRequest({
    ...usdSigned,
    webhookSecret: TEST_WEBHOOK_SECRET,
    expectedMerchantId: TEST_MERCHANT_ID,
    nowMs: now,
  });
  assert.equal(usdRes.valid, false);
  assert.equal(usdRes.code, "INVALID_CURRENCY");

  // Invalid amount (zero / negative)
  const zeroPayload = { ...basePayload, amount: "0.00", amountPaise: 0 };
  const zeroSigned = await signWebhook(zeroPayload);
  const zeroRes = await verifyYoupiWebhookRequest({
    ...zeroSigned,
    webhookSecret: TEST_WEBHOOK_SECRET,
    expectedMerchantId: TEST_MERCHANT_ID,
    nowMs: now,
  });
  assert.equal(zeroRes.valid, false);
  assert.equal(zeroRes.code, "INVALID_AMOUNT");

  // Header deliveryId tampering
  const validSigned = await signWebhook(basePayload);
  const tamperedDelivery = await verifyYoupiWebhookRequest({
    ...validSigned,
    deliveryIdHeader: "del_different_999",
    webhookSecret: TEST_WEBHOOK_SECRET,
    expectedMerchantId: TEST_MERCHANT_ID,
    nowMs: now,
  });
  assert.equal(tamperedDelivery.valid, false);
  assert.equal(tamperedDelivery.code, "DELIVERY_ID_MISMATCH");
});

test("YOUPI Scenario 10-14: Lifecycle gating enforces RECONCILED + settlementState='RECONCILED' + UPI only (never OBSERVED_SUCCESS or COD SUCCESS)", async () => {
  const now = Date.now();

  // OBSERVED_SUCCESS must NEVER activate
  const observedPayload = {
    event: "OBSERVED_SUCCESS",
    settlementState: "UNRECONCILED",
    deliveryId: "del_obs_1",
    timestamp: now,
    paymentId: "pay_gw_obs",
    orderId: "DVR_MEM_OBS_1",
    amount: "499.00",
    amountPaise: 49900,
    currency: "INR",
    method: "UPI",
    utr: "400011112222",
    merchantId: TEST_MERCHANT_ID,
  };
  const observedVerified = await verifyYoupiWebhookRequest({
    ...(await signWebhook(observedPayload)),
    webhookSecret: TEST_WEBHOOK_SECRET,
    expectedMerchantId: TEST_MERCHANT_ID,
    nowMs: now,
  });
  assert.equal(observedVerified.valid, true);
  if (observedVerified.valid) {
    assert.equal(observedVerified.shouldActivate, false);
    assert.equal(observedVerified.classification, "OBSERVED_ONLY");
  }

  // COD/counter SUCCESS on online order must NEVER activate
  const codSuccessPayload = {
    ...observedPayload,
    event: "SUCCESS",
    settlementState: "NOT_BANK_SETTLEMENT",
    method: "COD",
    deliveryId: "del_cod_1",
  };
  const codVerified = await verifyYoupiWebhookRequest({
    ...(await signWebhook(codSuccessPayload)),
    webhookSecret: TEST_WEBHOOK_SECRET,
    expectedMerchantId: TEST_MERCHANT_ID,
    nowMs: now,
  });
  assert.equal(codVerified.valid, true);
  if (codVerified.valid) {
    assert.equal(codVerified.shouldActivate, false);
    assert.equal(codVerified.classification, "COD_OR_COUNTER_SUCCESS");
  }

  // RECONCILED without settlementState='RECONCILED' must NEVER activate automatically
  assert.deepEqual(
    classifyYoupiLifecycleEvent({
      event: "RECONCILED",
      settlementState: "UNRECONCILED",
      method: "UPI",
    }),
    { shouldActivate: false, classification: "MANUAL_REVIEW" },
  );

  // EXPIRED / FAILED / CANCELLED must NEVER activate
  for (const term of ["EXPIRED", "FAILED", "CANCELLED"]) {
    assert.deepEqual(
      classifyYoupiLifecycleEvent({
        event: term,
        settlementState: "UNRECONCILED",
        method: "UPI",
      }),
      { shouldActivate: false, classification: "TERMINAL_FAILURE" },
    );
  }

  // Genuine RECONCILED + settlementState='RECONCILED' + UPI activates
  const reconciledPayload = {
    ...observedPayload,
    event: "RECONCILED",
    settlementState: "RECONCILED",
    deliveryId: "del_rec_1",
    utr: "412399998888",
  };
  const reconciledVerified = await verifyYoupiWebhookRequest({
    ...(await signWebhook(reconciledPayload, { timestampedBodyMode: true })),
    webhookSecret: TEST_WEBHOOK_SECRET,
    expectedMerchantId: TEST_MERCHANT_ID,
    nowMs: now,
  });
  assert.equal(reconciledVerified.valid, true);
  if (reconciledVerified.valid) {
    assert.equal(reconciledVerified.shouldActivate, true);
    assert.equal(reconciledVerified.classification, "RECONCILED_UPI");
    assert.equal(reconciledVerified.utr, "412399998888");
    assert.equal(reconciledVerified.amountPaise, 49900);
  }
});

test("YOUPI Scenario 15-18: MockDB order lifecycle, UTR uniqueness blocking, duplicate audit detection, manual review, and status UI safety", () => {
  localStorage.clear();
  mockDb.resetDemo();

  // Create order for Select (₹499) for u-isha (does NOT activate subscription)
  const order1 = mockDb.createYoupiMembershipOrder("u-isha", "connect");
  assert.equal(order1.amount, 588.82);
  assert.equal(order1.amountPaise, 58882);
  assert.equal(order1.currency, "INR");
  assert.equal(order1.reconciliationStatus, "unreconciled");

  const statusBefore = mockDb.getYoupiPaymentStatus({ datevraOrderId: order1.datevraOrderId }, "u-isha");
  assert.equal(statusBefore.status, "pending");
  assert.equal(statusBefore.reconciliationStatus, "unreconciled");
  assert.equal(statusBefore.amount, 588.82);
  assert.equal(statusBefore.amountPaise, 58882);

  // Non-owner cannot inspect someone else's order
  assert.throws(
    () => mockDb.getYoupiPaymentStatus({ paymentId: order1.paymentId }, "u-aarav"),
    /FORBIDDEN/,
  );

  // Hold for investigation does NOT activate
  const held = mockDb.adminReviewYoupiPayment(order1.paymentId, "hold", "admin-1", {
    utr: "455566667777",
    reason: "Pending morning NEFT/UPI statement batch",
  });
  assert.equal(held.status, "pending");
  assert.equal(held.reconciliationStatus, "manual_review_required");
  assert.equal(describeYoupiPaymentStatus(held).needsManualReview, true);

  // Approve requires verified UTR + review note, and provisions subscription strictly once
  const approved = mockDb.adminReviewYoupiPayment(order1.paymentId, "approve", "admin-1", {
    utr: "455566667777",
    reason: "Confirmed ₹588.82 credit on HDFC bank statement",
  });
  assert.equal(approved.status, "verified");
  assert.equal(approved.reconciliationStatus, "reconciled");
  assert.equal(approved.utr, "455566667777");

  const activeSub = mockDb.activeSubscription("u-isha");
  assert.ok(activeSub);
  assert.equal(activeSub.planId, "connect");
  assert.equal(activeSub.paymentId, order1.paymentId);

  // Audit timeline recorded
  const events = mockDb.youpiPaymentEventsFor(order1.paymentId);
  assert.ok(events.some((e) => e.eventType === "ORDER_CREATED"));
  assert.ok(events.some((e) => e.eventType === "ADMIN_HELD_FOR_REVIEW"));
  assert.ok(events.some((e) => e.eventType === "ADMIN_RECONCILED"));

  // Second order for Signature (₹799) attempting to reuse same UTR MUST fail!
  const order2 = mockDb.createYoupiMembershipOrder("u-isha", "plus");
  assert.equal(order2.amount, 354);
  assert.equal(order2.amountPaise, 35400);
  assert.throws(
    () =>
      mockDb.adminReviewYoupiPayment(order2.paymentId, "approve", "admin-1", {
        utr: "455566667777",
        reason: "Attempting duplicate UTR reuse",
      }),
    /UTR_ALREADY_USED/,
  );

  // Reject order2 cleanly without granting Signature
  const rejected = mockDb.adminReviewYoupiPayment(order2.paymentId, "reject", "admin-1", {
    reason: "Duplicate UTR submitted — not settled",
  });
  assert.equal(rejected.status, "failed");
  assert.equal(rejected.reconciliationStatus, "rejected");
  assert.equal(describeYoupiPaymentStatus(rejected).canRetry, true);
  assert.equal(mockDb.activeSubscription("u-isha")?.planId, "connect");

  // Duplicate UTR detector flags collisions when two payment rows carry same UTR
  const dupAudit = analyzeDuplicatePaymentsAndUtrs([
    approved,
    { ...rejected, id: "pay_dup_probe", utr: "455566667777" },
  ]);
  assert.equal(dupAudit.duplicateUtrPaymentIds.has(approved.id), true);
  assert.equal(dupAudit.duplicateUtrPaymentIds.has("pay_dup_probe"), true);

  // Return-URL & launch-URL sanitization checks
  assert.equal(extractYoupiReturnOrderId("?youpi_order=DVR_MEM_TEST_123"), "DVR_MEM_TEST_123");
  assert.equal(extractYoupiReturnOrderId("?status=RECONCILED&paid=true"), null);
  assert.equal(sanitizeLaunchUrl("javascript:alert(1)"), null);
  assert.equal(sanitizeLaunchUrl("https://pay.datevra.com/checkout/p1"), "https://pay.datevra.com/checkout/p1");
});

test("YOUPI Security & Migration Audit: Zero client secrets/VPAs, SQL migration 053 enforces locks/indexes/RLS, Razorpay 503 preserved", () => {
  // 1. Scan all frontend files under src/ for accidental YOUPI secrets, service_role, or hardcoded VPAs
  const frontendFiles = walkTsFiles(path.resolve(process.cwd(), "src"));
  for (const file of frontendFiles) {
    const src = fs.readFileSync(file, "utf8");
    assert.equal(
      /YOUPI_MERCHANT_API_KEY|YOUPI_WEBHOOK_SECRET|SUPABASE_SERVICE_ROLE_KEY|ADMIN_API_TOKEN|ENCRYPTION_MASTER_KEY/.test(
        src,
      ),
      false,
      `Frontend file ${file} must never reference server-only payment/service secrets`,
    );
    if (!file.endsWith(path.join("src", "components", "UpiQrCode.tsx"))) {
      assert.equal(
        /upi:\/\/pay\?/i.test(src),
        false,
        `Frontend file ${file} must never construct or hardcode UPI VPA URIs`,
      );
    }
  }

  // 2. Verify Migration 053 protections
  const mig053 = readRepoFile("db/migrations/053_youpi_pg_upi_payments.sql");
  assert.ok(mig053.includes("idx_payments_verified_utr_unique"));
  assert.ok(mig053.includes("idx_payments_datevra_order_id_unique"));
  assert.ok(mig053.includes("idx_payments_gateway_payment_id_unique"));
  assert.ok(mig053.includes("trg_protect_youpi_payment_writes"));
  assert.ok(mig053.includes("youpi_webhook_deliveries"));
  assert.ok(mig053.includes("youpi_payment_events"));
  assert.ok(mig053.includes("ENABLE ROW LEVEL SECURITY"));
  assert.ok(mig053.includes("v_event = 'RECONCILED' AND v_settlement = 'RECONCILED' AND v_method = 'UPI'"));
  assert.ok(mig053.includes("observed_not_reconciled"));
  assert.ok(mig053.includes("held_non_upi_settlement_success"));

  // GST migration prices new orders at 18% while preserving existing pending orders.
  const mig059 = readRepoFile("db/migrations/059_membership_gst_pricing.sql");
  assert.ok(mig059.includes("'gst_rate_bps', v_gst_rate_bps"));
  assert.ok(mig059.includes("v_total_amount_paise := v_amount_due::bigint * 100 + v_gst_amount_paise"));
  assert.ok(mig059.includes("v_expected_total_amount_paise"));
  assert.ok(mig059.includes("IF v_payment.metadata->>'gst_rate_bps' = '1800' THEN"));
  assert.ok(mig059.includes("Existing pre-GST orders have no rate marker"));

  // 3. Verify legacy Razorpay endpoints still fail closed with 503
  for (const fn of ["create-order", "verify-payment", "razorpay-webhook"]) {
    const src = readRepoFile(`supabase/functions/${fn}/index.ts`);
    assert.ok(src.includes("PAYMENT_GATEWAY_DISABLED"));
    assert.ok(src.includes("503"));
  }
});
