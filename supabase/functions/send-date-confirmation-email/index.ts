/**
 * Edge Function: send-date-confirmation-email
 *
 * Dispatches separate Datevra-branded confirmation emails to BOTH participants
 * ONLY once both members have accepted and a confirmed two-person `date_bookings`
 * row exists in PostgreSQL.
 *
 * Security & Reliability:
 *  - Verifies caller JWT and requires caller to be one of the booking's participants.
 *  - Derives all participant names, emails, café/venue, date, time, and experience
 *    strictly from server-side DB records (`service_claim_date_confirmation_email`)
 *    plus optional `auth.users` fallback — never trusts client-supplied emails or names.
 *  - Atomic DB lease (`confirmation_email_claiming_at`) + per-recipient stamps
 *    (`user_confirmation_email_sent_at`, `partner_confirmation_email_sent_at`) enforce
 *    idempotency and allow clean retry for an unsent recipient without resending the other.
 *  - Non-blocking: email provider failures or missing Resend secrets never fail or
 *    roll back a confirmed date booking.
 */

import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { sendDateOfferConfirmationEmail } from "../_shared/email.ts";
import {
  callerUserId,
  claimDateConfirmationEmail,
  corsPreflight,
  json,
  markDateConfirmationRecipientSent,
  recordReservationEmailError,
  serviceRole,
  UnauthorizedError,
} from "../_shared/supabase.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getBookingsUrl(): string {
  const configured = Deno.env.get("PUBLIC_SITE_URL")?.trim() || "https://www.datevra.com";
  return `${configured.replace(/\/+$/, "")}/bookings`;
}

async function resolveParticipantEmail(
  adminDb: ReturnType<typeof serviceRole>,
  profileEmail: string | null | undefined,
  userId: string | undefined,
): Promise<string | null> {
  const trimmed = profileEmail?.trim();
  if (trimmed) return trimmed;
  if (!userId) return null;
  try {
    const { data, error } = await adminDb.auth.admin.getUserById(userId);
    if (error) return null;
    const authEmail = data?.user?.email?.trim();
    return authEmail || null;
  } catch {
    return null;
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") return corsPreflight(req);
  if (req.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405, req);

  let uid: string;
  try {
    uid = await callerUserId(req);
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return json({ ok: false, error: "Unauthorized" }, 401, req);
    }
    return json({ ok: false, error: "Authentication check failed" }, 401, req);
  }

  let body: { bookingId?: unknown };
  try {
    body = (await req.json()) as { bookingId?: unknown };
  } catch {
    return json({ ok: false, error: "Invalid JSON body" }, 400, req);
  }

  const bookingId = typeof body.bookingId === "string" ? body.bookingId.trim() : "";
  if (!UUID_RE.test(bookingId)) {
    return json({ ok: false, error: "Invalid bookingId" }, 400, req);
  }

  const adminDb = serviceRole();

  let claim;
  try {
    claim = await claimDateConfirmationEmail(adminDb, bookingId);
  } catch (err) {
    console.error("[send-date-confirmation-email] Claim RPC failed:", err);
    return json({ ok: false, error: "Could not claim confirmation email state" }, 500, req);
  }

  if (!claim.eligible) {
    return json({ ok: true, dispatched: false, reason: claim.reason ?? "NOT_ELIGIBLE" }, 200, req);
  }

  // Authorize caller strictly against participants when not yet already_sent,
  // and verify participant ownership via booking row if already_sent payload omits IDs.
  if (claim.user_id && claim.partner_id) {
    if (claim.user_id !== uid && claim.partner_id !== uid) {
      return json({ ok: false, error: "Forbidden" }, 403, req);
    }
  } else {
    const { data: row } = await adminDb
      .from("date_bookings")
      .select("user_id, partner_id")
      .eq("id", bookingId)
      .maybeSingle();
    if (!row || (row.user_id !== uid && row.partner_id !== uid)) {
      return json({ ok: false, error: "Forbidden" }, 403, req);
    }
  }

  if (claim.already_sent) {
    return json({ ok: true, alreadySent: true, dispatched: false }, 200, req);
  }

  if (claim.in_progress) {
    return json({ ok: true, dispatched: false, reason: "IN_PROGRESS" }, 200, req);
  }

  const [userEmail, partnerEmail] = await Promise.all([
    resolveParticipantEmail(adminDb, claim.user_email, claim.user_id),
    resolveParticipantEmail(adminDb, claim.partner_email, claim.partner_id),
  ]);

  const bookingsUrl = getBookingsUrl();
  const userName = claim.user_name?.trim() || "Datevra Member";
  const partnerName = claim.partner_name?.trim() || "Datevra Member";
  const dateStr = claim.date?.trim() || "";
  const timeStr = claim.time?.trim() || "";
  const venueStr = claim.venue?.trim() || "Curated Partner Venue";
  const experienceTitle = claim.experience_title?.trim() || null;

  const errors: string[] = [];
  let sentCount = 0;

  if (!claim.user_sent) {
    if (!userEmail) {
      errors.push("user:EMAIL_MISSING");
    } else {
      const resA = await sendDateOfferConfirmationEmail({
        to: userEmail,
        recipientName: userName,
        partnerName,
        bookingId,
        date: dateStr,
        time: timeStr,
        venue: venueStr,
        experienceTitle,
        bookingsUrl,
      });
      if (resA.sent) {
        sentCount += 1;
        await markDateConfirmationRecipientSent(adminDb, bookingId, "user");
      } else {
        errors.push(`user:${resA.reason ?? "SEND_FAILED"}`);
      }
    }
  }

  if (!claim.partner_sent) {
    if (!partnerEmail) {
      errors.push("partner:EMAIL_MISSING");
    } else {
      const resB = await sendDateOfferConfirmationEmail({
        to: partnerEmail,
        recipientName: partnerName,
        partnerName: userName,
        bookingId,
        date: dateStr,
        time: timeStr,
        venue: venueStr,
        experienceTitle,
        bookingsUrl,
      });
      if (resB.sent) {
        sentCount += 1;
        await markDateConfirmationRecipientSent(adminDb, bookingId, "partner");
      } else {
        errors.push(`partner:${resB.reason ?? "SEND_FAILED"}`);
      }
    }
  }

  if (errors.length > 0) {
    await recordReservationEmailError(adminDb, "date_booking", bookingId, errors.join("; "));
  }

  return json({
    ok: true,
    dispatched: sentCount > 0,
    sentCount,
    errors: errors.length > 0 ? errors : undefined,
  }, 200, req);
});
