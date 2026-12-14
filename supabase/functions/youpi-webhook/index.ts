/**
 * YOUPI-PG Signed Webhook Receiver Edge Function (`youpi-webhook`).
 *
 * Security invariants:
 *  - Reads raw HTTP body text BEFORE JSON parsing.
 *  - Verifies HMAC-SHA256 signature (`X-Gateway-Signature: sha256=...`), timestamp
 *    freshness (`X-Gateway-Timestamp`), `X-Gateway-Delivery-Id`, `X-Gateway-Event`,
 *    and merchant ownership (`YOUPI_MERCHANT_ID`) before trusting any payload fields.
 *  - Delegates atomically to `public.service_process_youpi_webhook`, which:
 *      * Deduplicates by `delivery_id`
 *      * Rejects amount/currency/paymentId mismatches
 *      * Blocks UTR reuse across payments
 *      * Activates membership ONLY when `event === 'RECONCILED'`,
 *        `settlementState === 'RECONCILED'`, and `method === 'UPI'`
 *      * Leaves `OBSERVED_SUCCESS`, `SUCCESS` (COD/counter), `MANUAL_REVIEW`,
 *        `FAILED`, `EXPIRED`, `CANCELLED` strictly non-activating.
 */

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { corsPreflight, json, serviceRole } from "../_shared/supabase.ts";
import { verifyYoupiWebhookRequest } from "../_shared/youpi.ts";

serve(async (req) => {
  if (req.method === "OPTIONS") return corsPreflight();
  if (req.method !== "POST") {
    return json({ error: "METHOD_NOT_ALLOWED", message: "Use POST." }, 405);
  }

  const webhookSecret = Deno.env.get("YOUPI_WEBHOOK_SECRET")?.trim() ?? "";
  if (!webhookSecret) {
    return json(
      { error: "WEBHOOK_NOT_CONFIGURED", message: "YOUPI_WEBHOOK_SECRET is missing." },
      503,
    );
  }

  const rawBody = await req.text();
  const verification = await verifyYoupiWebhookRequest({
    rawBody,
    signatureHeader: req.headers.get("x-gateway-signature"),
    timestampHeader: req.headers.get("x-gateway-timestamp"),
    deliveryIdHeader: req.headers.get("x-gateway-delivery-id"),
    eventHeader: req.headers.get("x-gateway-event"),
    webhookSecret,
    expectedMerchantId: Deno.env.get("YOUPI_MERCHANT_ID")?.trim() || null,
  });

  if (!verification.valid) {
    const status =
      verification.code === "MISSING_SECRET"
        ? 503
        : verification.code === "SIGNATURE_MISMATCH" ||
            verification.code === "INVALID_SIGNATURE_FORMAT" ||
            verification.code === "TIMESTAMP_EXPIRED" ||
            verification.code === "TIMESTAMP_MISMATCH" ||
            verification.code === "MERCHANT_MISMATCH"
          ? 401
          : 400;
    return json({ error: verification.code, message: verification.reason }, status);
  }

  const db = serviceRole();
  const rpcRes = await db.rpc("service_process_youpi_webhook", {
    p_delivery_id: verification.deliveryId,
    p_event_type: verification.event,
    p_settlement_state: verification.settlementState,
    p_datevra_order_id: verification.orderId,
    p_gateway_payment_id: verification.paymentId,
    p_method: verification.method,
    p_currency: verification.currency,
    p_amount_paise: verification.amountPaise,
    p_utr: verification.utr,
    p_reason: verification.reason,
    p_signature_valid: true,
    p_raw_payload: verification.payload,
  });

  if (rpcRes.error) {
    return json(
      {
        error: "WEBHOOK_PROCESSING_FAILED",
        message: rpcRes.error.message || "Could not persist webhook event.",
      },
      500,
    );
  }

  const result = (rpcRes.data ?? {}) as Record<string, unknown>;
  return json(
    {
      received: true,
      deliveryId: verification.deliveryId,
      classification: verification.classification,
      ...result,
    },
    200,
  );
});
