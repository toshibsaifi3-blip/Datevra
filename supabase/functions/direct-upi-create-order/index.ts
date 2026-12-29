import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { callerUserId, corsPreflight, json, serviceRole, UnauthorizedError } from "../_shared/supabase.ts";
import { checkRateLimit, rateLimitExceededResponse } from "../_shared/rateLimit.ts";
import {
  DATEVRA_UPI_BANK,
  DATEVRA_UPI_ID,
  DATEVRA_UPI_PAYEE_NAME,
  sanitizeUpiIntentUri,
} from "../_shared/upiDirect.ts";

const PLANS: Record<string, { name: string; amountInr: number }> = {
  connect: { name: "Select", amountInr: 599 },
  plus: { name: "Signature", amountInr: 999 },
  elite: { name: "Privé", amountInr: 1499 },
};

function buildOrderId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const suffix = Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  return `DVR_MEM_${Date.now().toString(36).toUpperCase()}_${suffix}`;
}

serve(async (req) => {
  if (req.method === "OPTIONS") return corsPreflight(req);
  if (req.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED", message: "Use POST." }, 405, req);

  let userId: string;
  try { userId = await callerUserId(req); }
  catch (err) {
    if (err instanceof UnauthorizedError) return json({ error: "UNAUTHORIZED", message: "Sign in to continue." }, 401, req);
    return json({ error: "AUTH_ERROR", message: "Could not verify session." }, 401, req);
  }

  let body: Record<string, unknown>;
  try { body = await req.json() as Record<string, unknown>; }
  catch { return json({ error: "INVALID_JSON", message: "Request body must be JSON." }, 400, req); }

  const planId = typeof body.planId === "string" ? body.planId.trim() : "";
  const plan = PLANS[planId];
  if (!plan) return json({ error: "INVALID_PLAN", message: "Unknown membership plan." }, 400, req);

  const db = serviceRole();
  const rate = await checkRateLimit(db, "direct_upi_create_order", userId, 15, 600);
  if (!rate.allowed) return rateLimitExceededResponse(req, rate.retryAfterSeconds);

  const orderId = buildOrderId();
  const result = await db.rpc("service_create_direct_upi_order", {
    p_user_id: userId,
    p_plan_id: planId,
    p_datevra_order_id: orderId,
    p_expected_amount_inr: plan.amountInr,
  });
  if (result.error || !result.data) {
    const message = result.error?.message || "Could not create direct UPI order.";
    const conflict = /DOWNGRADE_NOT_PERMITTED|LIFETIME_ACTIVE|NOT_AN_UPGRADE/.test(message);
    return json({ error: "ORDER_REJECTED", message }, conflict ? 409 : 400, req);
  }

  const row = result.data as Record<string, unknown>;
  const actualOrderId = String(row.datevra_order_id ?? orderId);
  const amountPaise = Number(row.amount_paise ?? 0);
  const baseAmountPaise = Math.round(Number(row.amount ?? 0) * 100);
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
    return json({ error: "INVALID_ORDER_AMOUNT", message: "Could not calculate the membership total." }, 500, req);
  }
  const metadata = (row.metadata && typeof row.metadata === "object" ? row.metadata : {}) as Record<string, unknown>;
  const upgradeCreditInr = Number(metadata.upgrade_credit_inr ?? 0);
  const isUpgrade = upgradeCreditInr > 0;
  const rawUpiIntentUri = typeof row.upi_intent_uri === "string" ? row.upi_intent_uri : "";
  // Normalize legacy SQL-generated tr values to NPCI alphanumeric format
  // before exposing the intent URI to the browser or QR generator.
  const upiIntentUri = sanitizeUpiIntentUri(rawUpiIntentUri);
  const amounts = upiIntentUri ? new URL(upiIntentUri).searchParams.getAll("am") : [];
  if (!upiIntentUri || amounts.length !== 1 || Math.round(Number(amounts[0]) * 100) !== amountPaise) {
    return json({ error: "UPI_INTENT_MISSING", message: "Could not create the secure UPI payment QR." }, 500, req);
  }

  const siteUrl = (Deno.env.get("DATEVRA_PUBLIC_SITE_URL") || "https://www.datevra.com").replace(/\/+$/, "");
  return json({
    paymentId: String(row.id),
    datevraOrderId: actualOrderId,
    gatewayPaymentId: "",
    checkoutUrl: `${siteUrl}/membership?direct_upi_order=${encodeURIComponent(actualOrderId)}`,
    upiIntentUri,
    upiId: DATEVRA_UPI_ID,
    payeeName: DATEVRA_UPI_PAYEE_NAME,
    bankName: DATEVRA_UPI_BANK,
    checkoutMode: "direct_upi",
    gatewayStatus: "ACTIVE",
    reconciliationStatus: "unreconciled",
    baseAmountPaise,
    gstRateBps: Number(metadata.gst_rate_bps ?? 0),
    gstAmountPaise: Math.max(0, amountPaise - baseAmountPaise),
    amount: amountPaise / 100,
    amountPaise,
    currency: "INR",
    planId,
    planName: plan.name,
    isUpgrade,
    upgradeCreditInr,
  }, 200, req);
});
