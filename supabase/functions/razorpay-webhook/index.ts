/**
 * Edge Function: razorpay-webhook
 *
 * Receives Razorpay webhook events (no member JWT — authenticity comes
 * from the `x-razorpay-signature` HMAC over the RAW request body).
 *
 * Handled events:
 *  - payment.captured               → atomically verifies pending payment &
 *                                     confirms membership, experience reservation,
 *                                     or date invitation reservation + sends
 *                                     idempotent Resend confirmation email.
 *  - payment.failed                 → marks matching pending payment & linked
 *                                     unpaid reservation failed (never confirms).
 *  - refund.processed /
 *    payment.refunded               → atomically reconciles refund across
 *                                     memberships and reservations.
 *
 * Idempotency:
 *  - Every delivered event is recorded in public.payment_webhook_events using
 *    `x-razorpay-event-id` (or SHA-256 of rawBody fallback). Replayed events
 *    return 200 `{ ok: true, duplicate: true }` without repeating side effects.
 */

import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { verifyRazorpayWebhookSignature } from "../_shared/crypto.ts";
import {
  sendExperienceConfirmationEmail,
  sendReservationConfirmationEmail,
} from "../_shared/email.ts";
import {
  serviceRole,
  activateVerifiedPayment,
  activateVerifiedExperiencePayment,
  activateVerifiedTableReservationPayment,
  activateVerifiedInvitationReservationPayment,
  markBookingEmailSent,
  markInvitationReservationEmailSent,
  recordReservationEmailError,
  markReservationPaymentFailed,
  reconcileRefundedPayment,
  json,
} from "../_shared/supabase.ts";

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const webhookSecret = Deno.env.get("RAZORPAY_WEBHOOK_SECRET");
  if (!webhookSecret) {
    console.error("[razorpay-webhook] RAZORPAY_WEBHOOK_SECRET not set");
    return json({ error: "Webhook not configured" }, 503);
  }

  const rawBody = await req.text();
  const signature = req.headers.get("x-razorpay-signature") ?? "";
  const okSig = await verifyRazorpayWebhookSignature(webhookSecret, rawBody, signature);
  if (!okSig) {
    console.warn("[razorpay-webhook] Invalid signature");
    return json({ error: "Invalid signature" }, 401);
  }

  let event: {
    event?: string;
    payload?: {
      payment?: { entity?: Record<string, unknown> };
      refund?: { entity?: Record<string, unknown> };
    };
  };
  try {
    event = JSON.parse(rawBody);
  } catch {
    return json({ error: "Invalid JSON payload" }, 400);
  }

  const eventType = String(event.event ?? "unknown");
  const payment = event.payload?.payment?.entity;
  const refund = event.payload?.refund?.entity;
  const orderId = String(payment?.order_id ?? "");
  const paymentRzpId = String(refund?.payment_id ?? payment?.id ?? "");
  const headerEventId = req.headers.get("x-razorpay-event-id")?.trim();
  const eventId = headerEventId || `sha256_${await sha256Hex(rawBody)}`;

  const db = serviceRole();

  // Record event idempotently before side effects; PK conflict (23505) => duplicate delivery
  const { error: dedupErr } = await db.from("payment_webhook_events").insert({
    event_id: eventId,
    event_type: eventType,
    razorpay_order_id: orderId || null,
    razorpay_payment_id: paymentRzpId || null,
    status: "processed",
  });
  if (dedupErr) {
    if (String(dedupErr.code) === "23505") {
      return json({ ok: true, duplicate: true, eventId });
    }
    console.error("[razorpay-webhook] Failed to record webhook event:", dedupErr);
    return json({ error: "Could not record webhook event" }, 500);
  }

  if (eventType === "payment.captured" && payment) {
    const capturedPaise = Number(payment.amount ?? 0);
    const capturedCurrency = String(payment.currency ?? "");

    const { data: existing } = await db
      .from("payments")
      .select("id, user_id, kind, status, plan_id, experience_id, invitation_reservation_id, amount, metadata")
      .eq("razorpay_order_id", orderId)
      .maybeSingle();

    if (!existing) {
      await db
        .from("payment_webhook_events")
        .update({ status: "ignored", detail: "Unknown order_id" })
        .eq("event_id", eventId);
      return json({ ok: true, skipped: true });
    }

    if (existing.status === "verified") {
      return json({ ok: true, already: true });
    }

    if (existing.status !== "pending") {
      await db
        .from("payment_webhook_events")
        .update({ status: "ignored", detail: `Payment already in status ${existing.status}` })
        .eq("event_id", eventId);
      return json({ ok: true, skipped: true });
    }

    // Amount/currency binding: never activate on a mismatched capture.
    const expectedPaise = Math.round(Number(existing.amount) * 100);
    if (capturedCurrency !== "INR" || capturedPaise !== expectedPaise) {
      console.error(
        `[razorpay-webhook] Amount mismatch for payment ${existing.id}: got ${capturedPaise} ${capturedCurrency}, expected ${expectedPaise} INR`,
      );
      await db.from("activity_logs").insert({
        actor_id: existing.user_id,
        actor_role: "system",
        action: "payment.amount_mismatch",
        detail: `Captured ${capturedPaise} ${capturedCurrency} for payment ${existing.id}, expected ${expectedPaise} INR. Held for review.`,
      });
      await db
        .from("payment_webhook_events")
        .update({ status: "failed", detail: "Amount or currency mismatch" })
        .eq("event_id", eventId);
      return json({ ok: true, held: true });
    }

    try {
      if (existing.kind === "date_invitation_reservation") {
        const activated = await activateVerifiedInvitationReservationPayment(
          db,
          existing.id,
          paymentRzpId,
          "razorpay",
        );
        if (!activated.confirmation_email_sent_at && activated.reservation_id && activated.contact_email) {
          const meta = (existing.metadata ?? {}) as Record<string, unknown>;
          const pairLabel =
            activated.sender_name && activated.recipient_name
              ? `Date Invitation · ${activated.sender_name} & ${activated.recipient_name} at ${activated.cafe_name ?? "Partner Café"}`
              : `Date Invitation · ${activated.cafe_name ?? "Partner Café"}`;
          const emailRes = await sendReservationConfirmationEmail({
            to: activated.contact_email,
            contactName: activated.contact_name ?? "Datevra Member",
            reservationId: activated.reservation_id,
            bookingName: pairLabel,
            venue: activated.cafe_city
              ? `${activated.cafe_name ?? "Partner Café"}, ${activated.cafe_city}`
              : activated.cafe_name ?? "Partner Café",
            date: activated.date ?? "",
            time: activated.time ?? "",
            guestCount: activated.guest_count ?? 2,
            amountInr: activated.amount ?? Number(existing.amount),
            paymentReference: activated.payment_reference ?? paymentRzpId,
            note: typeof meta.specialRequests === "string" ? meta.specialRequests : null,
          });
          if (emailRes.sent) {
            await markInvitationReservationEmailSent(db, activated.reservation_id);
          } else {
            await recordReservationEmailError(
              db,
              "date_invitation_reservation",
              activated.reservation_id,
              emailRes.reason || "EMAIL_DISPATCH_FAILED",
            );
          }
        }
        return json({
          ok: true,
          already: Boolean(activated.already_verified),
          paymentId: activated.payment_id,
          reservationId: activated.reservation_id,
        });
      }

      if (existing.kind === "experience") {
        const activated = await activateVerifiedExperiencePayment(
          db,
          existing.id,
          paymentRzpId,
          "razorpay",
        );
        if (!activated.confirmation_email_sent_at && activated.booking_id && activated.contact_email) {
          const meta = (existing.metadata ?? {}) as Record<string, unknown>;
          const emailRes = await sendExperienceConfirmationEmail({
            to: activated.contact_email,
            contactName: activated.contact_name ?? "Datevra Member",
            bookingId: activated.booking_id,
            experienceTitle: activated.experience_title ?? "Datevra Experience",
            venue: activated.venue ?? "Curated Venue",
            date: activated.date ?? "",
            time: activated.time ?? "",
            guestCount: activated.guest_count ?? 1,
            amountInr: activated.amount ?? Number(existing.amount),
            paymentReference: activated.payment_reference ?? paymentRzpId,
            note: typeof meta.note === "string" ? meta.note : null,
          });
          if (emailRes.sent) {
            await markBookingEmailSent(db, activated.booking_id);
          } else {
            await recordReservationEmailError(
              db,
              "experience",
              activated.booking_id,
              emailRes.reason || "EMAIL_DISPATCH_FAILED",
            );
          }
        }
        return json({
          ok: true,
          already: Boolean(activated.already_verified),
          paymentId: activated.payment_id,
          bookingId: activated.booking_id,
        });
      }

      if (existing.kind === "table_reservation") {
        const activated = await activateVerifiedTableReservationPayment(
          db,
          existing.id,
          paymentRzpId,
          "razorpay",
        );
        if (!activated.confirmation_email_sent_at && activated.booking_id && activated.contact_email) {
          const meta = (existing.metadata ?? {}) as Record<string, unknown>;
          const emailRes = await sendReservationConfirmationEmail({
            to: activated.contact_email,
            contactName: activated.contact_name ?? "Datevra Member",
            reservationId: activated.booking_id,
            bookingName: "Reserve a Table by Datevra",
            venue: activated.venue ?? activated.cafe_name ?? "Partner Venue",
            date: activated.date ?? "",
            time: activated.time ?? "",
            guestCount: activated.guest_count ?? 2,
            amountInr: activated.amount ?? Number(existing.amount),
            paymentReference: activated.payment_reference ?? paymentRzpId,
            note: typeof meta.note === "string" ? meta.note : null,
          });
          if (emailRes.sent) {
            await markBookingEmailSent(db, activated.booking_id);
          } else {
            await recordReservationEmailError(
              db,
              "table_reservation",
              activated.booking_id,
              emailRes.reason || "EMAIL_DISPATCH_FAILED",
            );
          }
        }
        return json({
          ok: true,
          already: Boolean(activated.already_verified),
          paymentId: activated.payment_id,
          bookingId: activated.booking_id,
        });
      }

      const activated = await activateVerifiedPayment(db, existing.id, paymentRzpId, "razorpay");
      return json({ ok: true, already: Boolean(activated.already_verified), paymentId: activated.payment_id });
    } catch (e) {
      console.error("[razorpay-webhook] Atomic activation failed:", e);
      await db.from("activity_logs").insert({
        actor_id: existing.user_id,
        actor_role: "system",
        action: "payment.activation_failed",
        detail: `Webhook captured payment ${existing.id} but activation failed: ${(e as Error).message}`,
      });
      await db
        .from("payment_webhook_events")
        .update({ status: "failed", detail: (e as Error).message })
        .eq("event_id", eventId);
      return json({ error: "Activation failed" }, 500);
    }
  }

  if (eventType === "payment.failed" && payment) {
    const errReason = String(payment.error_description ?? payment.error_reason ?? "Payment failed");
    await markReservationPaymentFailed(db, orderId, errReason);
    return json({ ok: true });
  }

  if ((eventType === "refund.processed" || eventType === "payment.refunded") && paymentRzpId) {
    try {
      const result = await reconcileRefundedPayment(
        db,
        paymentRzpId,
        `Webhook ${eventType} (${eventId})`,
      );
      return json({ ok: true, ...result });
    } catch (e) {
      console.error("[razorpay-webhook] Refund reconciliation failed:", e);
      await db
        .from("payment_webhook_events")
        .update({ status: "failed", detail: (e as Error).message })
        .eq("event_id", eventId);
      return json({ error: "Refund reconciliation failed" }, 500);
    }
  }

  await db
    .from("payment_webhook_events")
    .update({ status: "ignored", detail: `Unhandled event ${eventType}` })
    .eq("event_id", eventId);

  return json({ ok: true, ignored: eventType });
});