/**
 * Datevra Membership UPI Order Creation Edge Function (`youpi-create-order`).
 *
 * Supports two seamless modes with server-authoritative GST & upgrade pricing:
 *  1. Direct amount-prefilled UPI intent + local QR (`service_create_direct_upi_order`):
 *     active when `body.mode === "direct_upi"` OR when self-hosted YOUPI-PG secrets are absent.
 *     Emits exact `upi://pay?pa=9971480701-1@nyes&pn=NEW%20RUBBER%20TYRES&am=<exact>&cu=INR&tn=...`
 *     with the unique Datevra order reference embedded in `tn`.
 *  2. Self-hosted YOUPI-PG gateway session (`service_create_youpi_payment_order` + HTTP session).
 *
 * Security invariants:
 *  - Authenticates caller JWT via `callerUserId(req)` — never trusts browser user_id or prices.
 *  - All base prices, upgrade credits, 18% GST, and total paise are calculated inside PostgreSQL.
 */

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { callerUserId, corsPreflight, json, serviceRole, UnauthorizedError } from "../_shared/supabase.ts";
import {
  buildDatevraOrderId,
  buildReturnUrl,
  createYoupiGatewaySession,
  resolveMembershipPlanSpec,
} from "../_shared/youpi.ts";
import {
  buildUpiIntentUri,
  DATEVRA_UPI_BANK,
  DATEVRA_UPI_ID,
  DATEVRA_UPI_PAYEE_NAME,
} from "../_shared/upiDirect.ts";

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

  const planSpec = resolveMembershipPlanSpec(body.planId);
  if (!planSpec) {
    return json({ error: "INVALID_PLAN", message: "Unknown membership plan requested." }, 400);
  }

  const requestedMode = typeof body.mode === "string" ? body.mode.trim().toLowerCase() : "auto";
  const apiUrl = Deno.env.get("YOUPI_API_URL")?.trim() || "";
  const merchantId = Deno.env.get("YOUPI_MERCHANT_ID")?.trim() || "";
  const merchantApiKey = Deno.env.get("YOUPI_MERCHANT_API_KEY")?.trim() || "";
  const gatewayConfigured = Boolean(apiUrl && merchantId && merchantApiKey);
  const useDirectUpi = requestedMode === "direct_upi" || !gatewayConfigured;

  const publicSiteUrl =
    Deno.env.get("DATEVRA_PUBLIC_SITE_URL")?.trim() ||
    Deno.env.get("PUBLIC_SITE_URL")?.trim() ||
    "https://www.datevra.com";

  const db = serviceRole();
  const datevraOrderId = buildDatevraOrderId();
  const returnUrl = buildReturnUrl(publicSiteUrl, datevraOrderId);

  // Path A: Direct amount-prefilled UPI intent + local QR (exact owner account + server GST/upgrade pricing)
  if (useDirectUpi) {
    const directRpc = await db.rpc("service_create_direct_upi_order", {
      p_user_id: userId,
      p_plan_id: planSpec.id,
      p_datevra_order_id: datevraOrderId,
      p_expected_amount_inr: planSpec.amountInr,
    });

    if (directRpc.error || !directRpc.data) {
      const msg = directRpc.error?.message || "Could not create direct UPI membership order.";
      const statusCode =
        msg.includes("DOWNGRADE_NOT_PERMITTED") || msg.includes("LIFETIME_ACTIVE") ? 409 : 400;
      return json({ error: "ORDER_REJECTED", message: msg }, statusCode);
    }

    const row = directRpc.data as Record<string, unknown>;
    const paymentId = String(row.id ?? "");
    const baseAmountInr = Number(row.amount ?? planSpec.amountInr);
    const baseAmountPaise = Math.round(baseAmountInr * 100);
    const amountPaise = Number(row.amount_paise ?? baseAmountPaise);
    const gstAmountPaise = Math.max(0, amountPaise - baseAmountPaise);
    const meta = (row.metadata && typeof row.metadata === "object" ? row.metadata : {}) as Record<string, unknown>;
    const upgradeCreditInr = Number(meta.upgrade_credit_inr ?? 0);
    const isUpgrade = upgradeCreditInr > 0;
    const upiIntentUri =
      typeof row.upi_intent_uri === "string" && row.upi_intent_uri.startsWith("upi://pay?")
        ? row.upi_intent_uri
        : buildUpiIntentUri({
            planId: planSpec.id,
            amountPaise,
            datevraOrderId,
            isUpgrade,
          });

    return json(
      {
        paymentId,
        datevraOrderId,
        gatewayPaymentId: "",
        checkoutUrl: returnUrl,
        upiIntentUri,
        upiId: DATEVRA_UPI_ID,
        payeeName: DATEVRA_UPI_PAYEE_NAME,
        bankName: DATEVRA_UPI_BANK,
        checkoutMode: "direct_upi",
        gatewayStatus: "ACTIVE",
        reconciliationStatus: "unreconciled",
        baseAmountPaise,
        gstRateBps: 1800,
        gstAmountPaise,
        amount: amountPaise / 100,
        amountPaise,
        currency: "INR",
        planId: planSpec.id,
        planName: planSpec.name,
        isUpgrade,
        upgradeCreditInr,
      },
      200,
    );
  }

  // Path B: Self-hosted YOUPI-PG gateway session (also returns exact direct UPI intent fallback metadata)
  const createRpc = await db.rpc("service_create_youpi_payment_order", {
    p_user_id: userId,
    p_plan_id: planSpec.id,
    p_datevra_order_id: datevraOrderId,
    p_expected_amount_inr: planSpec.amountInr,
  });

  if (createRpc.error || !createRpc.data) {
    const msg = createRpc.error?.message || "Could not create membership order.";
    const statusCode =
      msg.includes("DOWNGRADE_NOT_PERMITTED") || msg.includes("LIFETIME_ACTIVE") ? 409 : 400;
    return json({ error: "ORDER_REJECTED", message: msg }, statusCode);
  }

  const paymentRow = createRpc.data as Record<string, unknown>;
  const paymentId = String(paymentRow.id ?? "");
  const baseAmountPaise = Math.round(Number(paymentRow.amount ?? 0) * 100);
  const amountPaise = Number(paymentRow.amount_paise ?? baseAmountPaise);
  const gstAmountPaise = Math.max(0, amountPaise - baseAmountPaise);
  const meta = (paymentRow.metadata && typeof paymentRow.metadata === "object" ? paymentRow.metadata : {}) as Record<string, unknown>;
  const upgradeCreditInr = Number(meta.upgrade_credit_inr ?? 0);
  const isUpgrade = upgradeCreditInr > 0;
  const upiIntentUri = buildUpiIntentUri({
    planId: planSpec.id,
    amountPaise,
    datevraOrderId,
    isUpgrade,
  });

  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
    await db.rpc("service_mark_youpi_order_failed", {
      p_payment_id: paymentId,
      p_reason: "Invalid membership total amount.",
    });
    return json({ error: "INVALID_ORDER_AMOUNT", message: "Could not calculate the membership total." }, 500);
  }

  try {
    const session = await createYoupiGatewaySession(
      { apiUrl, merchantId, merchantApiKey },
      {
        orderId: datevraOrderId,
        amountInr: amountPaise / 100,
        returnUrl,
        idempotencyKey: paymentId || datevraOrderId,
        metadata: {
          source: "datevra",
          kind: "membership",
          paymentId,
          userId,
          planId: planSpec.id,
          planName: planSpec.name,
          priceExGstPaise: baseAmountPaise,
          gstRateBps: 1800,
          gstAmountPaise,
          totalAmountPaise: amountPaise,
          upiIntentUri,
        },
      },
    );

    const attachRpc = await db.rpc("service_attach_youpi_session", {
      p_payment_id: paymentId,
      p_gateway_payment_id: session.paymentId,
      p_checkout_url: session.checkoutUrl,
      p_gateway_status: session.status || "ACTIVE",
    });

    if (attachRpc.error) {
      throw new Error(`Session attach failed: ${attachRpc.error.message}`);
    }

    return json(
      {
        paymentId,
        datevraOrderId,
        gatewayPaymentId: session.paymentId,
        checkoutUrl: session.checkoutUrl,
        upiIntentUri,
        upiId: DATEVRA_UPI_ID,
        payeeName: DATEVRA_UPI_PAYEE_NAME,
        bankName: DATEVRA_UPI_BANK,
        checkoutMode: "youpi_gateway",
        gatewayStatus: session.status || "ACTIVE",
        reconciliationStatus: "unreconciled",
        baseAmountPaise,
        gstRateBps: 1800,
        gstAmountPaise,
        amount: amountPaise / 100,
        amountPaise,
        currency: "INR",
        planId: planSpec.id,
        planName: planSpec.name,
        isUpgrade,
        upgradeCreditInr,
      },
      200,
    );
  } catch (err) {
    const reason = err instanceof Error ? err.message : "Could not reach UPI gateway.";
    await db.rpc("service_mark_youpi_order_failed", {
      p_payment_id: paymentId,
      p_reason: reason,
    });
    return json(
      {
        error: "GATEWAY_UNAVAILABLE",
        message: "Could not start the UPI payment session. Please try again shortly.",
      },
      502,
    );
  }
});
