import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { checkRateLimit, rateLimitExceededResponse } from "../_shared/rateLimit.ts";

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

const corsFor = (req: Request) => ({
  "Access-Control-Allow-Origin": resolveCorsOrigin(req),
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
});
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[c] ?? c));
const validEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  const cors = corsFor(req);
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return json({ ok: false, error: "Unauthorized" }, 401);

  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey || !serviceKey) {
    console.error("[date-email] Supabase environment is incomplete");
    return json({ ok: false, error: "Server configuration error" }, 500);
  }

  const userClient = createClient(url, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await userClient.auth.getUser();
  if (authError || !authData.user) return json({ ok: false, error: "Unauthorized" }, 401);
  const callerId = authData.user.id;

  let body: { bookingId?: unknown };
  try { body = await req.json(); } catch { return json({ ok: false, error: "Invalid JSON body" }, 400); }
  const bookingId = typeof body.bookingId === "string" ? body.bookingId.trim() : "";
  if (!uuid.test(bookingId)) return json({ ok: false, error: "Invalid bookingId" }, 400);

  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const rate = await checkRateLimit(admin, "send_date_confirmation_email", callerId, 20, 600);
  if (!rate.allowed) {
    return rateLimitExceededResponse(req, rate.retryAfterSeconds);
  }

  // Authorize BEFORE acquiring the email lease. An unrelated signed-in user must
  // never be able to hold or reset another booking's dispatch lease.
  const { data: booking, error: bookingError } = await admin
    .from("date_bookings")
    .select("user_id, partner_id")
    .eq("id", bookingId)
    .maybeSingle();
  if (bookingError) {
    console.error("[date-email] Booking lookup failed:", bookingError.message);
    return json({ ok: false, error: "Could not verify booking" }, 500);
  }
  if (!booking || (booking.user_id !== callerId && booking.partner_id !== callerId)) {
    return json({ ok: false, error: "Forbidden" }, 403);
  }
  if (!booking.partner_id) return json({ ok: true, dispatched: false, reason: "SINGLE_PARTICIPANT_BOOKING" });

  const { data: claim, error: claimError } = await admin.rpc("service_claim_date_confirmation_email", {
    p_booking_id: bookingId,
  });
  if (claimError) {
    console.error("[date-email] Claim RPC failed:", claimError.message);
    return json({ ok: false, error: "Could not claim confirmation email state" }, 500);
  }
  if (!claim?.eligible) return json({ ok: true, dispatched: false, reason: claim?.reason ?? "NOT_ELIGIBLE" });
  if (claim.already_sent) return json({ ok: true, alreadySent: true, dispatched: false });
  if (claim.in_progress) return json({ ok: true, dispatched: false, reason: "IN_PROGRESS" });

  const apiKey = Deno.env.get("RESEND_API_KEY")?.trim();
  const from = Deno.env.get("RESERVATION_EMAIL_FROM")?.trim() || Deno.env.get("OTP_EMAIL_FROM")?.trim();
  if (!apiKey || !from) {
    await admin.rpc("service_record_reservation_email_error", {
      p_kind: "date_booking", p_record_id: bookingId, p_error: "EMAIL_NOT_CONFIGURED",
    });
    return json({ ok: true, dispatched: false, reason: "EMAIL_NOT_CONFIGURED" });
  }

  const bookingsBase = (Deno.env.get("PUBLIC_SITE_URL")?.trim() || "https://www.datevra.com").replace(/\/+$/, "");
  const bookingsUrl = bookingsBase + "/bookings";
  const recipients = [
    { role: "user", email: claim.user_email, name: claim.user_name, partner: claim.partner_name, sent: claim.user_sent },
    { role: "partner", email: claim.partner_email, name: claim.partner_name, partner: claim.user_name, sent: claim.partner_sent },
  ] as const;
  const failures: string[] = [];
  let sentCount = 0;

  for (const recipient of recipients) {
    if (recipient.sent) continue;
    const email = typeof recipient.email === "string" ? recipient.email.trim() : "";
    if (!email || !validEmail(email)) {
      failures.push(`${recipient.role}:INVALID_OR_MISSING_EMAIL`);
      continue;
    }
    const recipientName = recipient.name?.trim() || "Datevra Member";
    const partnerName = recipient.partner?.trim() || "Your Match";
    const date = String(claim.date ?? "");
    const time = String(claim.time ?? "");
    const venue = String(claim.venue ?? "Curated Partner Venue");
    const experience = typeof claim.experience_title === "string" ? claim.experience_title.trim() : "";
    const html = `<div style="background:#0B0612;color:#F8F2FA;font-family:Arial,sans-serif;padding:32px 16px"><div style="max-width:560px;margin:auto;background:#160B20;border:1px solid rgba(240,220,174,.34);border-radius:20px;padding:28px"><p style="font-size:11px;letter-spacing:.2em;color:#F0DCAE">DATEVRA · CONFIRMED DATE</p><h1 style="font-size:24px;color:#fff">Your Datevra Date Is Confirmed!</h1><p>Hi ${escapeHtml(recipientName)},</p><p>Wonderful news — both you and <strong style="color:#F0DCAE">${escapeHtml(partnerName)}</strong> have accepted. Your curated date is officially confirmed.</p><div style="background:#0B0612;border:1px solid #6b4b55;border-radius:14px;padding:18px"><p style="color:#E2A183">CONFIRMED DATE DETAILS</p>${experience ? `<p>Experience: ${escapeHtml(experience)}</p>` : ""}<p>Venue: ${escapeHtml(venue)}</p><p>Date: ${escapeHtml(date)}</p><p>Time: ${escapeHtml(time)}</p><p style="color:#6EE7B7"><strong>CONFIRMED</strong></p></div><p style="margin-top:24px"><a href="${escapeHtml(bookingsUrl)}" style="padding:12px 22px;border-radius:24px;background:#F0DCAE;color:#14091B;text-decoration:none;font-weight:bold">View Booking on Datevra</a></p><p>Warm regards,<br><strong>Team Datevra</strong></p></div></div>`;
    const textBody = [
      `Hi ${recipientName},`,
      `Both you and ${partnerName} have accepted. Your Datevra date is confirmed.`,
      experience ? `Experience: ${experience}` : "",
      `Venue: ${venue}`, `Date: ${date}`, `Time: ${time}`,
      `View booking: ${bookingsUrl}`, "Team Datevra",
    ].filter(Boolean).join("\n");

    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from, to: [email], subject: "Your Datevra Date Is Confirmed!", html, text: textBody }),
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        console.error("[date-email] Resend failed:", response.status, detail.slice(0, 500));
        failures.push(`${recipient.role}:RESEND_HTTP_${response.status}`);
        continue;
      }
      const { error: stampError } = await admin.rpc("service_mark_date_confirmation_recipient_sent", {
        p_booking_id: bookingId, p_role: recipient.role,
      });
      if (stampError) {
        console.error("[date-email] Sent email but could not stamp recipient:", stampError.message);
        failures.push(`${recipient.role}:STAMP_FAILED_AFTER_SEND`);
      } else {
        sentCount += 1;
      }
    } catch (error) {
      console.error("[date-email] Dispatch exception:", error);
      failures.push(`${recipient.role}:DISPATCH_ERROR`);
    }
  }

  if (failures.length) {
    await admin.rpc("service_record_reservation_email_error", {
      p_kind: "date_booking", p_record_id: bookingId, p_error: failures.join("; ").slice(0, 300),
    });
  }
  return json({ ok: true, dispatched: sentCount > 0, sentCount, errors: failures.length ? failures : undefined });
});
