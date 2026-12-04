/**
 * Server-side transactional email helper using Resend (Edge Function secrets only).
 *
 * Required Supabase Edge Function secrets:
 *  - RESEND_API_KEY          (from https://resend.com/api-keys)
 *  - RESERVATION_EMAIL_FROM  (verified sender, e.g. "Datevra <reservations@yourdomain.com>")
 *
 * Security & reliability:
 *  - Never hardcodes API keys or credentials.
 *  - Escapes all dynamic text before rendering HTML.
 *  - Returns a structured status without breaking verified bookings when email
 *    secrets are not yet configured.
 */

export interface ExperienceConfirmationEmailInput {
  to: string;
  contactName: string;
  bookingId: string;
  experienceTitle: string;
  venue: string;
  date: string;
  time: string;
  guestCount: number;
  amountInr: number;
  note?: string | null;
}

export interface EmailSendResult {
  sent: boolean;
  providerId?: string;
  reason?: string;
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

export async function sendExperienceConfirmationEmail(
  input: ExperienceConfirmationEmailInput,
): Promise<EmailSendResult> {
  const apiKey = Deno.env.get("RESEND_API_KEY")?.trim();
  const from = Deno.env.get("RESERVATION_EMAIL_FROM")?.trim();

  if (!apiKey || !from) {
    console.warn(
      "[email] Resend secrets (RESEND_API_KEY / RESERVATION_EMAIL_FROM) not configured; skipping reservation email.",
    );
    return { sent: false, reason: "EMAIL_NOT_CONFIGURED" };
  }

  const recipient = input.to.trim();
  if (!isValidEmail(recipient)) {
    return { sent: false, reason: "INVALID_RECIPIENT_EMAIL" };
  }

  const safeName = escapeHtml(input.contactName || "Datevra Member");
  const safeTitle = escapeHtml(input.experienceTitle);
  const safeVenue = escapeHtml(input.venue);
  const safeDate = escapeHtml(input.date);
  const safeTime = escapeHtml(input.time);
  const safeBookingId = escapeHtml(input.bookingId);
  const safeNote = input.note ? escapeHtml(input.note) : "";
  const formattedAmount = `₹${Number(input.amountInr).toLocaleString("en-IN")}`;
  const guestLabel = `${input.guestCount} ${input.guestCount === 1 ? "guest" : "guests"}`;

  const html = `
  <div style="background:#10091f;color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:32px 16px;">
    <div style="max-width:560px;margin:0 auto;background:#1a0f33;border:1px solid rgba(197,164,255,0.28);border-radius:20px;padding:28px;">
      <p style="margin:0 0 8px;font-size:11px;letter-spacing:0.24em;text-transform:uppercase;color:#ff3d9a;">DATEVRA · CURATED EXPERIENCES</p>
      <h1 style="margin:0 0 14px;font-size:24px;font-weight:600;color:#ffffff;">Your Experience Reservation is Confirmed</h1>
      <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#e3d9f5;">
        Hi ${safeName}, thank you for reserving with Datevra. Your payment has been verified and your booking is confirmed.
      </p>
      <div style="background:rgba(16,9,31,0.72);border:1px solid rgba(197,164,255,0.22);border-radius:14px;padding:18px;margin-bottom:20px;">
        <p style="margin:0 0 6px;font-size:16px;font-weight:600;color:#c5a4ff;">${safeTitle}</p>
        <p style="margin:0 0 12px;font-size:13px;color:#e3d9f5;">${safeVenue}</p>
        <table style="width:100%;border-collapse:collapse;font-size:13px;color:#e3d9f5;">
          <tr><td style="padding:5px 0;color:#9a8fb8;">Reservation ID</td><td style="padding:5px 0;text-align:right;font-family:monospace;">${safeBookingId}</td></tr>
          <tr><td style="padding:5px 0;color:#9a8fb8;">Date</td><td style="padding:5px 0;text-align:right;">${safeDate}</td></tr>
          <tr><td style="padding:5px 0;color:#9a8fb8;">Time</td><td style="padding:5px 0;text-align:right;">${safeTime}</td></tr>
          <tr><td style="padding:5px 0;color:#9a8fb8;">Party Size</td><td style="padding:5px 0;text-align:right;">${guestLabel}</td></tr>
          <tr><td style="padding:5px 0;color:#9a8fb8;">Amount Paid</td><td style="padding:5px 0;text-align:right;color:#ffb5d5;font-weight:600;">${formattedAmount}</td></tr>
        </table>
        ${safeNote ? `<p style="margin:12px 0 0;padding-top:10px;border-top:1px solid rgba(255,255,255,0.08);font-size:12px;color:#9a8fb8;"><strong>Notes:</strong> ${safeNote}</p>` : ""}
      </div>
      <p style="margin:0;font-size:12px;line-height:1.6;color:#9a8fb8;">
        You can view this reservation anytime in your Datevra Bookings page. We look forward to hosting you.
      </p>
    </div>
  </div>`;

  const text = [
    `Datevra — Experience Reservation Confirmed`,
    ``,
    `Hi ${input.contactName || "Datevra Member"},`,
    `Your payment has been verified and your reservation is confirmed.`,
    ``,
    `Experience: ${input.experienceTitle}`,
    `Venue: ${input.venue}`,
    `Reservation ID: ${input.bookingId}`,
    `Date: ${input.date}`,
    `Time: ${input.time}`,
    `Party Size: ${guestLabel}`,
    `Amount Paid: ${formattedAmount}`,
    ...(input.note ? [`Notes: ${input.note}`] : []),
    ``,
    `View your booking anytime in Datevra -> Bookings.`,
  ].join("\n");

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [recipient],
        subject: `Reservation Confirmed: ${input.experienceTitle} (${input.date})`,
        html,
        text,
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      console.error("[email] Resend API error:", res.status, errText);
      return { sent: false, reason: `RESEND_HTTP_${res.status}` };
    }

    const payload = (await res.json().catch(() => ({}))) as { id?: string };
    return { sent: true, providerId: payload.id };
  } catch (err) {
    console.error("[email] Failed to dispatch reservation email:", err);
    return { sent: false, reason: "EMAIL_DISPATCH_ERROR" };
  }
}
