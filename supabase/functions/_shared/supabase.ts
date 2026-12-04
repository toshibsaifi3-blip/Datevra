/**
 * Shared Supabase helpers for the Datevra Razorpay Edge Functions.
 *
 * Two clients are used on purpose:
 *  - `callerUserId(req)` — anon client carrying the member's JWT, only to
 *    identify WHO is calling. Never trusted for privileged writes.
 *  - `serviceRole()` — service-role client for privileged DB writes
 *    (payments, subscriptions, profiles, notifications, activity logs).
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

/**
 * Atomically verify a pending payment, link subscriptions.payment_id,
 * insert plan_update_intents for protect_profile_fields() compatibility,
 * update profiles.plan_id/plan_expires_at, and notify the member at /membership.
 */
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
  contact_name: string | null;
  contact_email: string | null;
  verified_at: string | null;
  confirmation_email_sent_at: string | null;
}

/**
 * Atomically verify a pending experience reservation payment and create the
 * confirmed date_bookings record (partner-free supported via partner_id = NULL).
 */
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

export async function markBookingEmailSent(
  db: SupabaseClient,
  bookingId: string,
): Promise<void> {
  const { error } = await db.rpc("service_mark_booking_email_sent", {
    p_booking_id: bookingId,
  });
  if (error) {
    console.warn("[email] Could not stamp confirmation_email_sent_at:", error.message);
  }
}

/**
 * Atomically reconcile a Razorpay refund webhook: marks payment refunded,
 * cancels the linked subscription, and recalculates profile entitlement.
 */
export async function reconcileRefundedPayment(
  db: SupabaseClient,
  razorpayPaymentId: string,
  reason = "Razorpay refund processed",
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
    detail: `Membership '${planId}' activated after verified Razorpay payment.`,
  });
}

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export function corsPreflight(): Response {
  return new Response("ok", { status: 200, headers: CORS_HEADERS });
}

/** Small JSON response helper with CORS headers for browser-invoked Edge Functions. */
export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}