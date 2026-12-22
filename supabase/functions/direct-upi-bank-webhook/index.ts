import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { json, serviceRole, resolveCorsOrigin } from "../_shared/supabase.ts";
import { checkRateLimit, clientIpFromRequest, rateLimitExceededResponse } from "../_shared/rateLimit.ts";
import { DATEVRA_UPI_ID, validateAndNormalizeUtr } from "../_shared/upiDirect.ts";

const BANK_NAME = "Indian Overseas Bank";
const MAX_CLOCK_SKEW_SECONDS = 300;

function hex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function hmacHex(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  return hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value))));
}
async function sha256Hex(value: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: {
    "Access-Control-Allow-Origin": resolveCorsOrigin(req),
    "Vary": "Origin",
    "Access-Control-Allow-Headers": "content-type,x-datevra-bank-timestamp,x-datevra-bank-signature",
    "Access-Control-Allow-Methods": "POST,OPTIONS",
  }});
  if (req.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405, req);

  const secret = Deno.env.get("DATEVRA_DIRECT_UPI_BANK_WEBHOOK_SECRET")?.trim();
  if (!secret) return json({ error: "BANK_FEED_NOT_CONFIGURED", message: "The trusted bank transaction feed is not configured." }, 503, req);

  const timestampHeader = req.headers.get("x-datevra-bank-timestamp")?.trim() ?? "";
  const signatureHeader = req.headers.get("x-datevra-bank-signature")?.trim().toLowerCase() ?? "";
  const timestamp = Number(timestampHeader);
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(timestamp) || Math.abs(nowSeconds - timestamp) > MAX_CLOCK_SKEW_SECONDS) {
    return json({ error: "STALE_BANK_EVENT" }, 401, req);
  }
  const suppliedSignature = signatureHeader.startsWith("sha256=") ? signatureHeader.slice(7) : "";
  if (!/^[a-f0-9]{64}$/.test(suppliedSignature)) return json({ error: "INVALID_BANK_SIGNATURE" }, 401, req);

  const contentLength = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > 65_536) {
    return json({ error: "PAYLOAD_TOO_LARGE" }, 413, req);
  }
  const db = serviceRole();
  const rate = await checkRateLimit(db, "direct_upi_bank_webhook", clientIpFromRequest(req), 180, 60);
  if (!rate.allowed) {
    return rateLimitExceededResponse(req, rate.retryAfterSeconds);
  }

  const rawBody = await req.text();
  if (rawBody.length > 65_536) {
    return json({ error: "PAYLOAD_TOO_LARGE" }, 413, req);
  }
  const expectedSignature = await hmacHex(secret, `${timestampHeader}.${rawBody}`);
  if (!safeEqual(suppliedSignature, expectedSignature)) return json({ error: "INVALID_BANK_SIGNATURE" }, 401, req);

  let body: Record<string, unknown>;
  try { body = JSON.parse(rawBody) as Record<string, unknown>; }
  catch { return json({ error: "INVALID_JSON" }, 400, req); }

  const eventId = typeof body.eventId === "string" ? body.eventId.trim() : "";
  const utrCheck = validateAndNormalizeUtr(body.utr);
  const amountPaise = Number(body.amountPaise);
  const currency = typeof body.currency === "string" ? body.currency.trim().toUpperCase() : "";
  const bankName = typeof body.bankName === "string" ? body.bankName.trim() : "";
  const beneficiaryUpiId = typeof body.beneficiaryUpiId === "string" ? body.beneficiaryUpiId.trim().toLowerCase() : "";
  const transactionAtRaw = typeof body.transactionAt === "string" ? body.transactionAt.trim() : "";
  const transactionAt = new Date(transactionAtRaw);
  const orderRef = typeof body.orderRef === "string" ? body.orderRef.trim().slice(0, 120) : "";
  const narration = typeof body.narration === "string" ? body.narration.trim().slice(0, 500) : "";

  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(eventId)) return json({ error: "INVALID_EVENT_ID" }, 400, req);
  if (!utrCheck.valid) return json({ error: "INVALID_UTR" }, 400, req);
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) return json({ error: "INVALID_AMOUNT" }, 400, req);
  if (currency !== "INR" || bankName.toLowerCase() !== BANK_NAME.toLowerCase() || beneficiaryUpiId !== DATEVRA_UPI_ID.toLowerCase()) {
    return json({ error: "BANK_ACCOUNT_MISMATCH" }, 400, req);
  }
  if (!transactionAtRaw || Number.isNaN(transactionAt.getTime()) || transactionAt.getTime() > Date.now() + 5 * 60_000) {
    return json({ error: "INVALID_TRANSACTION_DATE" }, 400, req);
  }

  const payloadHash = await sha256Hex(rawBody);
  const delivery = await db.from("direct_upi_bank_webhook_deliveries").insert({
    event_id: eventId, payload_sha256: payloadHash, status: "received",
  }).select("id").maybeSingle();

  let deliveryId = typeof delivery.data?.id === "string" ? delivery.data.id : "";
  let duplicateDelivery = false;
  if (delivery.error) {
    const existing = await db.from("direct_upi_bank_webhook_deliveries")
      .select("id,payload_sha256,status,bank_transaction_id")
      .eq("event_id", eventId).maybeSingle();
    if (!existing.data) return json({ error: "BANK_EVENT_STORAGE_FAILED" }, 500, req);
    if (existing.data.payload_sha256 !== payloadHash) return json({ error: "EVENT_ID_REUSED_WITH_DIFFERENT_PAYLOAD" }, 409, req);
    if (existing.data.status !== "received") {
      return json({ ok: true, duplicate: true, status: existing.data.status, bankTransactionId: existing.data.bank_transaction_id ?? null }, 200, req);
    }
    deliveryId = existing.data.id;
    duplicateDelivery = true;
  }

  const inserted = await db.from("bank_transactions").insert({
    utr: utrCheck.normalized,
    amount_paise: amountPaise,
    currency: "INR",
    order_ref: orderRef || null,
    beneficiary_upi_id: DATEVRA_UPI_ID,
    bank_name: BANK_NAME,
    transaction_at: transactionAt.toISOString(),
    narration,
    source: "trusted_webhook",
    source_batch_id: eventId,
    recorded_by: null,
  }).select("id,matched_payment_id,reconciled_at").maybeSingle();

  let bankTransaction = inserted.data;
  if (inserted.error) {
    const existing = await db.from("bank_transactions")
      .select("id,amount_paise,currency,order_ref,beneficiary_upi_id,bank_name,transaction_at,matched_payment_id,reconciled_at")
      .eq("utr", utrCheck.normalized).maybeSingle();
    if (!existing.data || Number(existing.data.amount_paise) !== amountPaise ||
        existing.data.currency !== "INR" ||
        (existing.data.order_ref ?? "") !== (orderRef || "") ||
        existing.data.bank_name !== BANK_NAME ||
        existing.data.beneficiary_upi_id.toLowerCase() !== DATEVRA_UPI_ID.toLowerCase() ||
        (existing.data.transaction_at && new Date(existing.data.transaction_at).toISOString() !== transactionAt.toISOString())) {
      await db.from("direct_upi_bank_webhook_deliveries").update({ status: "conflict", note: "UTR already exists with different bank transaction data." }).eq("id", deliveryId);
      return json({ error: "UTR_CONFLICT" }, 409, req);
    }
    bankTransaction = existing.data;
  }

  const refreshed = await db.from("bank_transactions")
    .select("id,matched_payment_id,reconciled_at")
    .eq("utr", utrCheck.normalized).maybeSingle();
  if (refreshed.data) bankTransaction = refreshed.data;

  const payment = bankTransaction?.matched_payment_id
    ? await db.from("payments").select("id,status,plan_id").eq("id", bankTransaction.matched_payment_id).maybeSingle()
    : null;
  const activated = payment?.data?.status === "verified";
  await db.from("direct_upi_bank_webhook_deliveries").update({
    status: activated ? "activated" : "recorded",
    bank_transaction_id: bankTransaction?.id ?? null,
    processed_at: new Date().toISOString(),
    note: activated ? "Trusted bank credit reconciled and membership activated." : "Trusted bank credit recorded; waiting for matching proof/order if not already present.",
  }).eq("id", deliveryId);

  return json({
    ok: true,
    duplicate: Boolean(inserted.error) || duplicateDelivery,
    bankTransactionId: bankTransaction?.id ?? null,
    matchedPaymentId: bankTransaction?.matched_payment_id ?? null,
    membershipActivated: activated,
  }, 200, req);
});
