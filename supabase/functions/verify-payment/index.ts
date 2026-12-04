/**
 * Edge Function: verify-payment
 *
 * POST {
 *   paymentId,            // our payments.id (pending row from create-order)
 *   razorpayOrderId,
 *   razorpayPaymentId,
 *   razorpaySignature     // HMAC-SHA256(order_id|payment_id, key_secret)
 * }
 *
 * Supports both:
 *  - Membership payments (`kind === 'membership'`)
 *  - Partner-free Experience reservation payments (`kind === 'experience'`),
 *    which atomically confirm the booking and dispatch a Resend confirmation email.
 *
 * Security rules:
 *  - Caller must be authenticated; the payment must belong to the caller.
 *  - Signature is verified server-side with RAZORPAY_KEY_SECRET.
 *  - Order ID and authoritative DB price are strictly bound to prevent replay/tampering.
 */

import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { verifyRazorpayPaymentSignature } from "../_shared/crypto.ts";
import { sendExperienceConfirmationEmail } from "../_shared/email.ts";
import {
  callerUserId,
  serviceRole,
  activateVerifiedPayment,
  activateVerifiedExperiencePayment,
  markBookingEmailSent,
  json,
  corsPreflight,
  UnauthorizedError,
} from "../_shared/supabase.ts";

serve(async (req) => {
  if (req.method === "OPTIONS") return corsPreflight();
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  let userId: string;
  try {
    userId = await callerUserId(req);
  } catch (e) {
    if (e instanceof UnauthorizedError) return json({ error: "Unauthorized" }, 401);
    throw e;
  }

  const keySecret = Deno.env.get("RAZORPAY_KEY_SECRET");
  if (!keySecret) {
    return json({ error: "Payments are not configured yet (test mode)." }, 503);
  }

  const body = await req.json().catch(() => ({}));
  const { paymentId, razorpayOrderId, razorpayPaymentId, razorpaySignature } = body;
  if (!paymentId || !razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
    return json({ error: "Missing payment details" }, 400);
  }

  const okSig = await verifyRazorpayPaymentSignature(
    keySecret,
    String(razorpayOrderId),
    String(razorpayPaymentId),
    String(razorpaySignature),
  );
  if (!okSig) {
    console.warn("[verify-payment] Signature mismatch for payment", paymentId);
    return json({ error: "Payment verification failed. Please contact support." }, 402);
  }

  const db = serviceRole();
  const { data: payment, error: payErr } = await db
    .from("payments")
    .select("id, user_id, kind, status, plan_id, experience_id, booking_id, amount, razorpay_order_id, verified_at, metadata")
    .eq("id", paymentId)
    .single();

  if (payErr || !payment) return json({ error: "Payment not found" }, 404);
  if (payment.user_id !== userId) return json({ error: "Payment does not belong to you" }, 403);

  // Binding: the callback's order must be the order we created for this row.
  if (payment.razorpay_order_id !== String(razorpayOrderId)) {
    console.warn("[verify-payment] Order id mismatch for payment", paymentId);
    return json({ error: "Payment verification failed. Please contact support." }, 402);
  }

  // ---- Flow 2: Experience Reservation Payment ----
  if (payment.kind === "experience" && payment.experience_id) {
    const { data: exp } = await db
      .from("experiences")
      .select("id, title, price_from")
      .eq("id", payment.experience_id)
      .single();
    if (!exp || Number(payment.amount) !== Number(exp.price_from)) {
      console.warn("[verify-payment] Experience amount mismatch for payment", paymentId);
      await db.from("activity_logs").insert({
        actor_id: userId,
        actor_role: "system",
        action: "payment.amount_mismatch",
        detail: `Experience payment ${paymentId} amount ${payment.amount} != experience ${payment.experience_id} price ${exp?.price_from}. Held for review.`,
      });
      return json({ error: "Payment verification failed. Please contact support." }, 402);
    }

    if (payment.status !== "pending" && payment.status !== "verified") {
      return json({ error: `Payment is ${payment.status}` }, 409);
    }

    try {
      const activated = await activateVerifiedExperiencePayment(
        db,
        String(paymentId),
        String(razorpayPaymentId),
        "razorpay",
      );

      let emailSent = Boolean(activated.confirmation_email_sent_at);
      let emailReason: string | undefined = emailSent ? "ALREADY_SENT" : undefined;

      if (!emailSent && activated.booking_id && activated.contact_email) {
        const meta = (payment.metadata ?? {}) as Record<string, unknown>;
        const emailRes = await sendExperienceConfirmationEmail({
          to: activated.contact_email,
          contactName: activated.contact_name ?? "Datevra Member",
          bookingId: activated.booking_id,
          experienceTitle: activated.experience_title ?? exp.title,
          venue: activated.venue ?? "Curated Venue",
          date: activated.date ?? "",
          time: activated.time ?? "",
          guestCount: activated.guest_count ?? 1,
          amountInr: activated.amount ?? Number(payment.amount),
          note: typeof meta.note === "string" ? meta.note : null,
        });
        emailSent = emailRes.sent;
        emailReason = emailRes.reason;
        if (emailRes.sent) {
          await markBookingEmailSent(db, activated.booking_id);
        }
      }

      return json({
        ok: true,
        already: Boolean(activated.already_verified),
        paymentId: activated.payment_id,
        bookingId: activated.booking_id,
        experienceId: activated.experience_id,
        experienceTitle: activated.experience_title,
        venue: activated.venue,
        date: activated.date,
        time: activated.time,
        guestCount: activated.guest_count,
        amount: activated.amount,
        verifiedAt: activated.verified_at,
        emailSent,
        emailReason,
      });
    } catch (e) {
      console.error("[verify-payment] Experience activation failed:", e);
      await db.from("activity_logs").insert({
        actor_id: userId,
        actor_role: "system",
        action: "payment.activation_failed",
        detail: `Experience payment ${paymentId} activation failed: ${(e as Error).message}`,
      });
      return json({ error: "Could not confirm your experience reservation. Please contact support." }, 500);
    }
  }

  // ---- Flow 1: Membership Payment ----
  if (payment.kind !== "membership" || !payment.plan_id) {
    return json({ error: "Unsupported payment kind" }, 400);
  }

  const { data: plan } = await db
    .from("membership_plans")
    .select("price")
    .eq("id", payment.plan_id)
    .single();
  if (!plan || Number(payment.amount) !== Number(plan.price)) {
    console.warn("[verify-payment] Amount mismatch for payment", paymentId);
    await db.from("activity_logs").insert({
      actor_id: userId,
      actor_role: "system",
      action: "payment.amount_mismatch",
      detail: `Payment ${paymentId} amount ${payment.amount} != plan ${payment.plan_id} price ${plan?.price}. Held for review.`,
    });
    return json({ error: "Payment verification failed. Please contact support." }, 402);
  }
  if (payment.status === "verified") {
    return json({
      ok: true,
      already: true,
      paymentId: payment.id,
      planId: payment.plan_id,
      verifiedAt: payment.verified_at,
    });
  }
  if (payment.status !== "pending") {
    return json({ error: `Payment is ${payment.status}` }, 409);
  }

  try {
    const activated = await activateVerifiedPayment(
      db,
      String(paymentId),
      String(razorpayPaymentId),
      "razorpay",
    );
    return json({
      ok: true,
      already: Boolean(activated.already_verified),
      paymentId: activated.payment_id,
      subscriptionId: activated.subscription_id,
      planId: activated.plan_id,
      verifiedAt: activated.verified_at,
      expiresAt: activated.expires_at,
    });
  } catch (e) {
    console.error("[verify-payment] Atomic activation failed:", e);
    await db.from("activity_logs").insert({
      actor_id: userId,
      actor_role: "system",
      action: "payment.activation_failed",
      detail: `Payment ${paymentId} verification/activation failed: ${(e as Error).message}`,
    });
    return json({ error: "Could not finalize the payment. Please contact support." }, 500);
  }
});