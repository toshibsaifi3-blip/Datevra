import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { callerUserId, corsPreflight, json, serviceRole, UnauthorizedError } from "../_shared/supabase.ts";
import { checkRateLimit, rateLimitExceededResponse } from "../_shared/rateLimit.ts";
import { DATEVRA_UPI_BANK, DATEVRA_UPI_ID, DATEVRA_UPI_PAYEE_NAME, sanitizeUpiIntentUri } from "../_shared/upiDirect.ts";

function orderId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const suffix = Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  return `DVR_CAFE_${Date.now().toString(36).toUpperCase()}_${suffix}`;
}

serve(async (req) => {
  if (req.method === "OPTIONS") return corsPreflight(req);
  if (req.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405, req);
  let userId: string;
  try { userId = await callerUserId(req); }
  catch (err) {
    return json({ error: err instanceof UnauthorizedError ? "UNAUTHORIZED" : "AUTH_ERROR", message: "Sign in to reserve a table." }, 401, req);
  }
  let body: Record<string, unknown>;
  try { body = await req.json() as Record<string, unknown>; }
  catch { return json({ error: "INVALID_JSON" }, 400, req); }

  const cafeId = typeof body.cafeId === "string" ? body.cafeId.trim() : "";
  const reservationDate = typeof body.reservationDate === "string" ? body.reservationDate : "";
  const preferredTime = typeof body.preferredTime === "string" ? body.preferredTime.trim() : "";
  const guestCount = Number(body.guestCount ?? 2);
  const contactName = typeof body.contactName === "string" ? body.contactName.trim().slice(0, 120) : "";
  const contactEmail = typeof body.contactEmail === "string" ? body.contactEmail.trim().slice(0, 254) : "";
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 1000) : "";
  if (!cafeId || !/^\d{4}-\d{2}-\d{2}$/.test(reservationDate) || !preferredTime || !Number.isInteger(guestCount) || guestCount < 1 || guestCount > 12) {
    return json({ error: "INVALID_RESERVATION_DETAILS", message: "Choose a valid café, date, time and guest count." }, 400, req);
  }
  if (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
    return json({ error: "INVALID_EMAIL", message: "Enter a valid email address." }, 400, req);
  }

  const db = serviceRole();
  const rate = await checkRateLimit(db, "cafe_upi_create_order", userId, 15, 600);
  if (!rate.allowed) return rateLimitExceededResponse(req, rate.retryAfterSeconds);

  const datevraOrderId = orderId();
  const result = await db.rpc("service_create_cafe_upi_order", {
    p_user_id: userId,
    p_cafe_id: cafeId,
    p_order_id: datevraOrderId,
    p_reservation_date: reservationDate,
    p_preferred_time: preferredTime,
    p_guest_count: guestCount,
    p_contact_name: contactName || null,
    p_contact_email: contactEmail || null,
    p_note: note || null,
  });
  if (result.error || !result.data) {
    const message = result.error?.message ?? "Could not create café payment order.";
    return json({ error: "ORDER_REJECTED", message }, 400, req);
  }
  const row = result.data as Record<string, unknown>;
  const amountPaise = Number(row.amount_paise ?? 0);
  const rawUpiIntentUri = String(row.upi_intent_uri ?? "");
  const upiIntentUri = sanitizeUpiIntentUri(rawUpiIntentUri);
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0 || !upiIntentUri) {
    return json({ error: "INVALID_ORDER", message: "Could not prepare the UPI QR for this reservation." }, 500, req);
  }
  return json({
    paymentId: String(row.payment_id),
    datevraOrderId: String(row.datevra_order_id),
    amount: Number(row.amount),
    amountPaise,
    upiIntentUri,
    upiId: DATEVRA_UPI_ID,
    payeeName: DATEVRA_UPI_PAYEE_NAME,
    bankName: DATEVRA_UPI_BANK,
    currency: "INR",
    cafeId,
    reservationDate,
    preferredTime,
    guestCount,
  }, 200, req);
});
