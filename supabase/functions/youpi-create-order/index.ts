/**
 * YOUPI-PG Membership Order Creation Edge Function (`youpi-create-order`).
 *
 * Security guarantees:
 *  - Authenticates caller JWT via `callerUserId(req)` — never trusts browser user_id or prices.
 *  - Resolves authoritative pre-GST membership tier pricing server-side and validates
 *    upgrade/stacking plus 18% GST totals inside `service_create_youpi_payment_order`.
 *  - Calls YOUPI-PG `POST /api/v1/payments` using server-only secrets (`YOUPI_API_URL`,
 *    `YOUPI_MERCHANT_ID`, `YOUPI_MERCHANT_API_KEY`).
 *  - Attaches the gateway session ID & dynamic checkout URL and never leaks credentials or QR VPAs.
 */

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { callerUserId, corsPreflight, json, serviceRole, UnauthorizedError } from "../_shared/supabase.ts";
import {
  buildDatevraOrderId,
  buildReturnUrl,
  createYoupiGatewaySession,
  resolveMembershipPlanSpec,
} from "../_shared/youpi.ts";

function mustGatewayEnv(name: string): string {
  const v = Deno.env.get(name)?.trim();
  if (!v) throw new Error(`GATEWAY_NOT_CONFIGURED:${name}`);
  return v;
}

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

  let apiUrl: string;
  let merchantId: string;
  let merchantApiKey: string;
  let publicSiteUrl: string;
  try {
    apiUrl = mustGatewayEnv("YOUPI_API_URL");
    merchantId = mustGatewayEnv("YOUPI_MERCHANT_ID");
    merchantApiKey = mustGatewayEnv("YOUPI_MERCHANT_API_KEY");
    publicSiteUrl =
      Deno.env.get("DATEVRA_PUBLIC_SITE_URL")?.trim() ||
      Deno.env.get("PUBLIC_SITE_URL")?.trim() ||
      "https://www.datevra.com";
  } catch (err) {
    const code = err instanceof Error ? err.message : "GATEWAY_NOT_CONFIGURED";
    return json(
      {
        error: "GATEWAY_NOT_CONFIGURED",
        message: "UPI payment gateway secrets are not yet configured on Supabase.",
        detail: code,
      },
      503,
    );
  }

  const db = serviceRole();
  const datevraOrderId = buildDatevraOrderId();
  const returnUrl = buildReturnUrl(publicSiteUrl, datevraOrderId);

  // 1. Persist pending Datevra order atomically first (checks price & tier upgrade rules)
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
  const amountPaise = Number(paymentRow.amount_paise ?? Number(paymentRow.amount) * 100);
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
    await db.rpc("service_mark_youpi_order_failed", {
      p_payment_id: paymentId,
      p_reason: "Invalid membership total amount.",
    });
    return json({ error: "INVALID_ORDER_AMOUNT", message: "Could not calculate the membership total." }, 500);
  }

  // 2. Request dynamic UPI payment session from self-hosted YOUPI-PG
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
          priceExGstPaise: Number(paymentRow.amount) * 100,
          gstRateBps: 1800,
          gstAmountPaise: amountPaise - Number(paymentRow.amount) * 100,
          totalAmountPaise: amountPaise,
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
        gatewayStatus: session.status || "ACTIVE",
        reconciliationStatus: "unreconciled",
        amount: amountPaise / 100,
        amountPaise,
        currency: "INR",
        planId: planSpec.id,
        planName: planSpec.name,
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
