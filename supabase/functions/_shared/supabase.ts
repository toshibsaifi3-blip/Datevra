/**
 * Shared Supabase helpers for the Datevra Edge Functions.
 *
 * Two clients are used on purpose:
 *  - `callerUserId(req)` — anon client carrying the member's JWT, only to
 *    identify WHO is calling. Never trusted for privileged writes.
 *  - `serviceRole()` — service-role client for privileged DB writes
 *    (payments, subscriptions, reservations, profiles, notifications, activity logs).
 *    The service-role key lives ONLY in Edge Function secrets, never in
 *    the browser bundle.
 */

import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

export class UnauthorizedError extends Error {
  constructor() {
    super("Unauthorized");
  }
}

function mustEnv(name: string): string {
  const v = Deno.env.get(name);
  if (!v) throw new Error(`Missing required Edge Function secret: ${name}`);
  return v;
}

/** Identify the calling member from their Authorization: Bearer JWT. */
export async function callerUserId(req: Request): Promise<string> {
  const auth = req.headers.get("Authorization");
  if (!auth) throw new UnauthorizedError();
  const client = createClient(mustEnv("SUPABASE_URL"), mustEnv("SUPABASE_ANON_KEY"), {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false },
  });
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) throw new UnauthorizedError();
  return data.user.id;
}

/** Privileged client for server-side writes. */
export function serviceRole(): SupabaseClient {
  return createClient(mustEnv("SUPABASE_URL"), mustEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false },
  });
}

export interface ActivatedPaymentResult {
  already_verified: boolean;
  payment_id: string;
  subscription_id: string | null;
  plan_id: string | null;
  verified_at: string | null;
  expires_at: string | null;
}

export async function activateVerifiedPayment(
  db: SupabaseClient,
  paymentId: string,
  razorpayPaymentId: string,
  method = "razorpay",
): Promise<ActivatedPaymentResult> {
  const { data, error } = await db.rpc("service_activate_verified_payment", {
    p_payment_id: paymentId,
    p_razorpay_payment_id: razorpayPaymentId,
    p_method: method,
  });
  if (error) {
    throw new Error(`Could not activate verified payment: ${error.message}`);
  }
  return (data ?? {}) as ActivatedPaymentResult;
}

export interface ActivatedExperiencePaymentResult {
  already_verified: boolean;
  payment_id: string;
  booking_id: string | null;
  experience_id: string | null;
  experience_title: string | null;
  venue: string | null;
  date: string | null;
  time: string | null;
  guest_count: number | null;
  amount: number | null;
  payment_reference: string | null;
  contact_name: string | null;
  contact_email: string | null;
  verified_at: string | null;
  paid_at: string | null;
  confirmed_at: string | null;
  reservation_status: string | null;
  confirmation_email_sent_at: string | null;
  confirmation_email_error: string | null;
}

export async function activateVerifiedExperiencePayment(
  db: SupabaseClient,
  paymentId: string,
  razorpayPaymentId: string,
  method = "razorpay",
): Promise<ActivatedExperiencePaymentResult> {
  const { data, error } = await db.rpc("service_activate_verified_experience_payment", {
    p_payment_id: paymentId,
    p_razorpay_payment_id: razorpayPaymentId,
    p_method: method,
  });
  if (error) {
    throw new Error(`Could not activate verified experience payment: ${error.message}`);
  }
  return (data ?? {}) as ActivatedExperiencePaymentResult;
}

export interface ActivatedInvitationReservationPaymentResult {
  already_verified: boolean;
  payment_id: string;
  reservation_id: string | null;
  invitation_id: string | null;
  cafe_id: string | null;
  cafe_name: string | null;
  cafe_city: string | null;
  date: string | null;
  time: string | null;
  guest_count: number | null;
  amount: number | null;
  payment_reference: string | null;
  contact_name: string | null;
  contact_email: string | null;
  sender_name: string | null;
  recipient_name: string | null;
  verified_at: string | null;
  paid_at: string | null;
  confirmed_at: string | null;
  reservation_status: string | null;
  confirmation_email_sent_at: string | null;
  confirmation_email_error: string | null;
}

export async function activateVerifiedInvitationReservationPayment(
  db: SupabaseClient,
  paymentId: string,
  razorpayPaymentId: string,
  method = "razorpay",
): Promise<ActivatedInvitationReservationPaymentResult> {
  const { data, error } = await db.rpc("service_activate_verified_invitation_reservation_payment", {
    p_payment_id: paymentId,
    p_razorpay_payment_id: razorpayPaymentId,
    p_method: method,
  });
  if (error) {
    throw new Error(`Could not activate verified invitation reservation payment: ${error.message}`);
  }
  return (data ?? {}) as ActivatedInvitationReservationPaymentResult;
}

export interface ActivatedTableReservationPaymentResult {
  already_verified: boolean;
  payment_id: string;
  booking_id: string | null;
  cafe_id: string | null;
  cafe_name: string | null;
  cafe_city: string | null;
  venue: string | null;
  date: string | null;
  time: string | null;
  guest_count: number | null;
  amount: number | null;
  payment_reference: string | null;
  contact_name: string | null;
  contact_email: string | null;
  verified_at: string | null;
  paid_at: string | null;
  confirmed_at: string | null;
  reservation_status: string | null;
  confirmation_email_sent_at: string | null;
  confirmation_email_error: string | null;
}

export async function activateVerifiedTableReservationPayment(
  db: SupabaseClient,
  paymentId: string,
  razorpayPaymentId: string,
  method = "razorpay",
): Promise<ActivatedTableReservationPaymentResult> {
  const { data, error } = await db.rpc("service_activate_verified_table_reservation_payment", {
    p_payment_id: paymentId,
    p_razorpay_payment_id: razorpayPaymentId,
    p_method: method,
  });
  if (error) {
    throw new Error(`Could not activate verified table reservation payment: ${error.message}`);
  }
  return (data ?? {}) as ActivatedTableReservationPaymentResult;
}

export async function markBookingEmailSent(
  db: SupabaseClient,
  bookingId: string,
): Promise<void> {
  const { error } = await db.rpc("service_mark_booking_email_sent", {
    p_booking_id: bookingId,
  });
  if (error) {
    console.warn("[email] Could not stamp booking confirmation_email_sent_at:", error.message);
  }
}

export async function markInvitationReservationEmailSent(
  db: SupabaseClient,
  reservationId: string,
): Promise<void> {
  const { error } = await db.rpc("service_mark_invitation_reservation_email_sent", {
    p_reservation_id: reservationId,
  });
  if (error) {
    console.warn("[email] Could not stamp invitation reservation confirmation_email_sent_at:", error.message);
  }
}

export interface ClaimedDateConfirmationEmailResult {
  eligible: boolean;
  already_sent?: boolean;
  in_progress?: boolean;
  reason?: string;
  booking_id?: string;
  user_id?: string;
  partner_id?: string;
  user_name?: string;
  partner_name?: string;
  user_email?: string | null;
  partner_email?: string | null;
  user_sent?: boolean;
  partner_sent?: boolean;
  date?: string;
  time?: string;
  venue?: string;
  experience_title?: string | null;
  confirmation_email_sent_at?: string | null;
}

export async function claimDateConfirmationEmail(
  db: SupabaseClient,
  bookingId: string,
): Promise<ClaimedDateConfirmationEmailResult> {
  const { data, error } = await db.rpc("service_claim_date_confirmation_email", {
    p_booking_id: bookingId,
  });
  if (error) {
    throw new Error(`Could not claim date confirmation email: ${error.message}`);
  }
  return (data ?? { eligible: false, reason: "EMPTY_RPC_RESPONSE" }) as ClaimedDateConfirmationEmailResult;
}

export async function markDateConfirmationRecipientSent(
  db: SupabaseClient,
  bookingId: string,
  role: "user" | "partner",
): Promise<{ updated?: boolean; all_sent?: boolean; confirmation_email_sent_at?: string | null }> {
  const { data, error } = await db.rpc("service_mark_date_confirmation_recipient_sent", {
    p_booking_id: bookingId,
    p_role: role,
  });
  if (error) {
    console.warn(`[email] Could not mark ${role} confirmation sent:`, error.message);
    return {};
  }
  return (data ?? {}) as { updated?: boolean; all_sent?: boolean; confirmation_email_sent_at?: string | null };
}

export async function recordReservationEmailError(
  db: SupabaseClient,
  kind: "experience" | "table_reservation" | "date_invitation_reservation" | "date_booking",
  recordId: string,
  reason: string,
): Promise<void> {
  const { error } = await db.rpc("service_record_reservation_email_error", {
    p_kind: kind,
    p_record_id: recordId,
    p_error: reason,
  });
  if (error) {
    console.warn("[email] Could not record reservation email error:", error.message);
  }
}

export async function markReservationPaymentFailed(
  db: SupabaseClient,
  razorpayOrderId: string,
  reason = "Payment failed",
): Promise<void> {
  const { error } = await db.rpc("service_mark_reservation_payment_failed", {
    p_razorpay_order_id: razorpayOrderId,
    p_reason: reason,
  });
  if (error) {
    console.warn("[payment] Fallback marking failed payment directly:", error.message);
    await db
      .from("payments")
      .update({ status: "failed" })
      .eq("razorpay_order_id", razorpayOrderId)
      .eq("status", "pending");
  }
}

export async function reconcileRefundedPayment(
  db: SupabaseClient,
  razorpayPaymentId: string,
  reason = "Refund processed",
): Promise<Record<string, unknown>> {
  const { data, error } = await db.rpc("service_reconcile_refunded_payment", {
    p_razorpay_payment_id: razorpayPaymentId,
    p_reason: reason,
  });
  if (error) {
    throw new Error(`Could not reconcile refunded payment: ${error.message}`);
  }
  return (data ?? {}) as Record<string, unknown>;
}

/**
 * Legacy fallback helper — links payment_id when provided and uses /membership route.
 */
export async function activateMembership(
  db: SupabaseClient,
  userId: string,
  planId: string,
  paymentId?: string,
): Promise<void> {
  const now = new Date();
  const expires = new Date(now);
  expires.setMonth(expires.getMonth() + 1);

  await db.from("subscriptions").update({ status: "expired" }).eq("user_id", userId).eq("status", "active");

  const { error: subErr } = await db.from("subscriptions").insert({
    user_id: userId,
    plan_id: planId,
    payment_id: paymentId ?? null,
    status: "active",
    started_at: now.toISOString(),
    expires_at: expires.toISOString(),
    auto_renew: false,
  });
  if (subErr) throw new Error(`Could not create subscription: ${subErr.message}`);

  const { error: profErr } = await db
    .from("profiles")
    .update({ plan_id: planId, plan_expires_at: expires.toISOString() })
    .eq("id", userId);
  if (profErr) throw new Error(`Could not update profile plan: ${profErr.message}`);

  await db.from("notifications").insert({
    user_id: userId,
    kind: "membership",
    title: "Membership activated",
    body: `Your ${planId} membership is now active. Welcome to Datevra.`,
    link: "/membership",
  });

  await db.from("activity_logs").insert({
    actor_id: userId,
    actor_role: "system",
    action: "payment.verify",
    detail: `Membership '${planId}' activated after verified payment.`,
  });
}

const DEFAULT_ALLOWED_ORIGINS = [
  "https://www.datevra.com",
  "https://datevra.com",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://localhost:5173",
];

function getAllowedOrigins(): Set<string> {
  const allowed = new Set<string>(DEFAULT_ALLOWED_ORIGINS);
  for (const key of ["DATEVRA_PUBLIC_SITE_URL", "PUBLIC_SITE_URL"]) {
    const val = Deno.env.get(key)?.trim();
    if (val) {
      try {
        allowed.add(new URL(val).origin);
      } catch {
        // Ignore malformed optional origin env values.
      }
    }
  }
  const extra = Deno.env.get("DATEVRA_ALLOWED_ORIGINS")?.trim();
  if (extra) {
    for (const item of extra.split(",")) {
      const cleaned = item.trim();
      if (!cleaned) continue;
      try {
        allowed.add(new URL(cleaned).origin);
      } catch {
        // Ignore malformed entries.
      }
    }
  }
  return allowed;
}

export function resolveCorsOrigin(req?: Request): string {
  const origin = req?.headers.get("Origin")?.trim();
  if (origin && getAllowedOrigins().has(origin)) {
    return origin;
  }
  return "https://www.datevra.com";
}

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "https://www.datevra.com",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};

export function corsHeadersFor(req?: Request): Record<string, string> {
  return {
    ...CORS_HEADERS,
    "Access-Control-Allow-Origin": resolveCorsOrigin(req),
  };
}

export function corsPreflight(req?: Request): Response {
  return new Response("ok", { status: 200, headers: corsHeadersFor(req) });
}

export function json(body: unknown, status = 200, req?: Request): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeadersFor(req) },
  });
}