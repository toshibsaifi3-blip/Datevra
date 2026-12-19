/**
 * YOUPI-PG Authenticated Payment Status Polling Edge Function (`youpi-payment-status`).
 *
 * Security invariant:
 *  - Verifies the calling user owns the payment (or is an authenticated admin).
 *  - Optionally queries YOUPI-PG `GET /api/v1/payments/:id` to sync non-activating
 *    observation/failure/expiry telemetry (`OBSERVED_SUCCESS`, `FAILED`, `EXPIRED`, `CANCELLED`).
 *  - NEVER activates a membership from status polling or browser return-URL redirects!
 *    Membership activation happens exclusively via signed `RECONCILED` webhooks (`youpi-webhook`)
 *    or authenticated admin bank-statement approval (`admin_review_youpi_payment`).
 */

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { callerUserId, corsPreflight, json, serviceRole, UnauthorizedError } from "../_shared/supabase.ts";
import { fetchYoupiGatewayPayment } from "../_shared/youpi.ts";

serve(async (req) => {
  if (req.method === "OPTIONS") return corsPreflight();
  if (req.method !== "POST") {
    return json({ error: "METHOD_NOT_ALLOWED", message: "Use POST." }, 405);
  }

  let userId: string;
  try {
    userId = await callerUserId(req);
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return json({ error: "UNAUTHORIZED", message: "Sign in to continue." }, 401);
    }
    return json({ error: "AUTH_ERROR", message: "Could not verify session." }, 401);
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "INVALID_JSON", message: "Request body must be JSON." }, 400);
  }

  const paymentId = typeof body.paymentId === "string" ? body.paymentId.trim() : "";
  const datevraOrderId =
    typeof body.datevraOrderId === "string" ? body.datevraOrderId.trim() : "";

  if (!paymentId && !datevraOrderId) {
    return json({ error: "MISSING_LOOKUP", message: "Provide paymentId or datevraOrderId." }, 400);
  }

  const db = serviceRole();
  const { data: callerProfile } = await db
    .from("profiles")
    .select("is_admin")
    .eq("id", userId)
    .maybeSingle();
  const isAdmin = Boolean(callerProfile?.is_admin);

  let query = db.from("payments").select("*").eq("gateway", "youpi_pg");
  if (paymentId) query = query.eq("id", paymentId);
  else query = query.eq("datevra_order_id", datevraOrderId);

  const { data: row, error: fetchErr } = await query.maybeSingle();
  if (fetchErr || !row) {
    return json({ error: "PAYMENT_NOT_FOUND", message: "Payment order was not found." }, 404);
  }

  if (!isAdmin && row.user_id !== userId) {
    return json({ error: "FORBIDDEN", message: "You do not have access to this payment." }, 403);
  }

  let current = row as Record<string, unknown>;
  const apiUrl = Deno.env.get("YOUPI_API_URL")?.trim() || "";
  const merchantApiKey = Deno.env.get("YOUPI_MERCHANT_API_KEY")?.trim() || "";

  // Only poll gateway for non-finalized orders; strictly non-activating sync!
  if (
    current.status === "pending" &&
    typeof current.gateway_payment_id === "string" &&
    current.gateway_payment_id &&
    apiUrl &&
    merchantApiKey
  ) {
    const gw = await fetchYoupiGatewayPayment(
      { apiUrl, merchantApiKey },
      current.gateway_payment_id,
    ).catch(() => null);

    if (gw && gw.status && gw.status !== "RECONCILED") {
      const syncRes = await db.rpc("service_sync_youpi_payment_observation", {
        p_payment_id: current.id,
        p_gateway_status: gw.status,
        p_utr: gw.utr,
      });
      if (!syncRes.error && syncRes.data) {
        current = syncRes.data as Record<string, unknown>;
      }
    }
  }

  const baseAmountPaise = Math.round(Number(current.amount ?? 0) * 100);
  const amountPaise = Number(current.amount_paise ?? baseAmountPaise);
  const meta =
    current.metadata && typeof current.metadata === "object"
      ? (current.metadata as Record<string, unknown>)
      : {};
  const gstRateBps = Number(meta.gst_rate_bps ?? 0);
  const gstAmountPaise = Math.max(0, amountPaise - baseAmountPaise);

  return json(
    {
      paymentId: current.id,
      datevraOrderId: current.datevra_order_id ?? current.razorpay_order_id ?? null,
      gatewayPaymentId: current.gateway_payment_id ?? null,
      planId: current.plan_id ?? null,
      baseAmountPaise,
      gstRateBps,
      gstAmountPaise,
      amount: amountPaise / 100,
      amountPaise,
      currency: current.currency ?? "INR",
      status: current.status,
      gatewayStatus: current.gateway_status ?? null,
      reconciliationStatus: current.reconciliation_status ?? "unreconciled",
      utr: current.utr ?? null,
      checkoutUrl: current.checkout_url ?? null,
      upiIntentUri:
        typeof current.upi_intent_uri === "string"
          ? current.upi_intent_uri
          : typeof meta.upi_intent_uri === "string"
            ? meta.upi_intent_uri
            : null,
      proofSubmittedAt: current.proof_submitted_at ?? null,
      observedAt: current.observed_at ?? null,
      reconciledAt: current.reconciled_at ?? null,
      verifiedAt: current.verified_at ?? null,
      manualReviewReason: current.manual_review_reason ?? null,
    },
    200,
  );
});
