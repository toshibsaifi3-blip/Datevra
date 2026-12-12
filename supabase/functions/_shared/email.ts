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
 *  - Returns a structured status without rolling back verified reservations when email
 *    delivery fails or secrets are not yet configured.
 */

export const RESERVATION_EMAIL_SUBJECT = "Your Datevra Reservation Is Confirmed!";

export interface ReservationConfirmationEmailInput {
  to: string;
  contactName?: string | null;
  reservationId: string;
  bookingName: string;
  venue: string;
  date: string;
  time: string;
  guestCount: number;
  amountInr: number;
  paymentReference: string;
  note?: string | null;
}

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
  paymentReference?: string;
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

export async function sendReservationConfirmationEmail(
  input: ReservationConfirmationEmailInput,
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

  const safeId = escapeHtml(input.reservationId);
  const safeTitle = escapeHtml(input.bookingName);
  const safeVenue = escapeHtml(input.venue);
  const safeDate = escapeHtml(input.date);
  const safeTime = escapeHtml(input.time);
  const safeRef = escapeHtml(input.paymentReference || "Verified Payment");
  const safeNote = input.note ? escapeHtml(input.note) : "";
  const formattedAmount = `₹${Number(input.amountInr).toLocaleString("en-IN")}`;
  const participantsLabel = `${input.guestCount} ${input.guestCount === 1 ? "participant" : "participants"}`;

  const html = `
  <div style="background:#0B0612;color:#F8F2FA;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:32px 16px;">
    <div style="max-width:560px;margin:0 auto;background:#160B20;border:1px solid rgba(232,74,168,0.34);border-radius:20px;padding:28px;">
      <p style="margin:0 0 8px;font-size:11px;letter-spacing:0.24em;text-transform:uppercase;color:#E84AA8;">DATEVRA · RESERVATION CONFIRMATION</p>
      <h1 style="margin:0 0 14px;font-size:24px;font-weight:600;color:#FFFFFF;">${RESERVATION_EMAIL_SUBJECT}</h1>
      <p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#E6DCEB;">Hello,</p>
      <p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#F8F2FA;font-weight:500;">
        Congratulations! Your reservation has been successfully confirmed.
      </p>
      <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#E6DCEB;">
        Your payment has been received, and your Datevra reservation is confirmed.
      </p>
      <div style="background:rgba(11,6,18,0.82);border:1px solid rgba(198,138,219,0.28);border-radius:14px;padding:18px;margin-bottom:20px;">
        <p style="margin:0 0 12px;font-size:12px;letter-spacing:0.18em;text-transform:uppercase;color:#E84AA8;font-weight:600;">Your Reservation Details:</p>
        <table style="width:100%;border-collapse:collapse;font-size:13px;color:#E6DCEB;">
          <tr><td style="padding:6px 0;color:#B9A8C6;">Reservation ID</td><td style="padding:6px 0;text-align:right;font-family:monospace;color:#F8F2FA;">${safeId}</td></tr>
          <tr><td style="padding:6px 0;color:#B9A8C6;">Experience / Booking</td><td style="padding:6px 0;text-align:right;color:#F8F2FA;font-weight:600;">${safeTitle}</td></tr>
          ${safeVenue && safeVenue !== safeTitle ? `<tr><td style="padding:6px 0;color:#B9A8C6;">Venue</td><td style="padding:6px 0;text-align:right;color:#F8F2FA;">${safeVenue}</td></tr>` : ""}
          <tr><td style="padding:6px 0;color:#B9A8C6;">Reservation Date</td><td style="padding:6px 0;text-align:right;color:#F8F2FA;">${safeDate}</td></tr>
          <tr><td style="padding:6px 0;color:#B9A8C6;">Reservation Time</td><td style="padding:6px 0;text-align:right;color:#F8F2FA;">${safeTime}</td></tr>
          <tr><td style="padding:6px 0;color:#B9A8C6;">Participants</td><td style="padding:6px 0;text-align:right;color:#F8F2FA;">${participantsLabel}</td></tr>
          <tr><td style="padding:6px 0;color:#B9A8C6;">Payment Amount</td><td style="padding:6px 0;text-align:right;color:#F0DCAE;font-weight:600;">${formattedAmount}</td></tr>
          <tr><td style="padding:6px 0;color:#B9A8C6;">Payment Reference</td><td style="padding:6px 0;text-align:right;font-family:monospace;color:#F8F2FA;">${safeRef}</td></tr>
          <tr><td style="padding:6px 0;color:#B9A8C6;">Reservation Status</td><td style="padding:6px 0;text-align:right;color:#6EE7B7;font-weight:700;">CONFIRMED</td></tr>
        </table>
        ${safeNote ? `<p style="margin:12px 0 0;padding-top:10px;border-top:1px solid rgba(255,255,255,0.08);font-size:12px;color:#B9A8C6;"><strong>Special Requests:</strong> ${safeNote}</p>` : ""}
      </div>
      <p style="margin:0 0 10px;font-size:13px;line-height:1.6;color:#E6DCEB;">Thank you for choosing Datevra.</p>
      <p style="margin:0 0 16px;font-size:13px;line-height:1.6;color:#E6DCEB;">We look forward to making your experience special.</p>
      <p style="margin:0;font-size:13px;line-height:1.6;color:#C68ADB;">Warm regards,<br/><strong style="color:#F8F2FA;">Team Datevra</strong></p>
    </div>
  </div>`;

  const text = [
    `Hello,`,
    ``,
    `Congratulations! Your reservation has been successfully confirmed.`,
    ``,
    `Your payment has been received, and your Datevra reservation is confirmed.`,
    ``,
    `Your Reservation Details:`,
    `- Reservation ID: ${input.reservationId}`,
    `- Experience / Booking: ${input.bookingName}`,
    ...(input.venue && input.venue !== input.bookingName ? [`- Venue: ${input.venue}`] : []),
    `- Reservation Date: ${input.date}`,
    `- Reservation Time: ${input.time}`,
    `- Participants: ${participantsLabel}`,
    `- Payment Amount: ${formattedAmount}`,
    `- Payment Reference: ${input.paymentReference || "Verified Payment"}`,
    `- Reservation status: CONFIRMED`,
    ...(input.note ? [`- Special Requests: ${input.note}`] : []),
    ``,
    `Thank you for choosing Datevra.`,
    ``,
    `We look forward to making your experience special.`,
    ``,
    `Warm regards,`,
    `Team Datevra`,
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
        subject: RESERVATION_EMAIL_SUBJECT,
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

/** Backward-compatible alias for Experience confirmation email callers. */
export async function sendExperienceConfirmationEmail(
  input: ExperienceConfirmationEmailInput,
): Promise<EmailSendResult> {
  return sendReservationConfirmationEmail({
    to: input.to,
    contactName: input.contactName,
    reservationId: input.bookingId,
    bookingName: input.experienceTitle,
    venue: input.venue,
    date: input.date,
    time: input.time,
    guestCount: input.guestCount,
    amountInr: input.amountInr,
    paymentReference: input.paymentReference || input.bookingId,
    note: input.note,
  });
}

export const DATE_CONFIRMATION_EMAIL_SUBJECT = "Your Datevra Date Is Confirmed!";

export interface DateOfferConfirmationEmailInput {
  to: string;
  recipientName: string;
  partnerName: string;
  bookingId: string;
  date: string;
  time: string;
  venue: string;
  experienceTitle?: string | null;
  bookingsUrl?: string;
}

export async function sendDateOfferConfirmationEmail(
  input: DateOfferConfirmationEmailInput,
): Promise<EmailSendResult> {
  const apiKey = Deno.env.get("RESEND_API_KEY")?.trim();
  const from =
    Deno.env.get("RESERVATION_EMAIL_FROM")?.trim() ||
    Deno.env.get("OTP_EMAIL_FROM")?.trim();

  if (!apiKey || !from) {
    console.warn(
      "[email] Resend secrets (RESEND_API_KEY / RESERVATION_EMAIL_FROM) not configured; skipping date confirmation email.",
    );
    return { sent: false, reason: "EMAIL_NOT_CONFIGURED" };
  }

  const recipient = input.to.trim();
  if (!isValidEmail(recipient)) {
    return { sent: false, reason: "INVALID_RECIPIENT_EMAIL" };
  }

  const rawBookingsUrl = (input.bookingsUrl || "https://www.datevra.com/bookings").trim();
  const safeBookingsUrl = escapeHtml(
    rawBookingsUrl.startsWith("https://") || rawBookingsUrl.startsWith("http://")
      ? rawBookingsUrl
      : "https://www.datevra.com/bookings",
  );
  const safeRecipientName = escapeHtml(input.recipientName.trim() || "Datevra Member");
  const safePartnerName = escapeHtml(input.partnerName.trim() || "Your Match");
  const safeDate = escapeHtml(input.date.trim());
  const safeTime = escapeHtml(input.time.trim());
  const safeVenue = escapeHtml(input.venue.trim() || "Curated Partner Venue");
  const cleanExperience = input.experienceTitle?.trim() || "";
  const safeExperience = cleanExperience ? escapeHtml(cleanExperience) : "";

  const html = `
  <div style="background:#0B0612;color:#F8F2FA;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:32px 16px;">
    <div style="max-width:560px;margin:0 auto;background:#160B20;border:1px solid rgba(240,220,174,0.34);border-radius:20px;padding:28px;">
      <p style="margin:0 0 8px;font-size:11px;letter-spacing:0.24em;text-transform:uppercase;color:#F0DCAE;">DATEVRA · CONFIRMED DATE</p>
      <h1 style="margin:0 0 14px;font-size:24px;font-weight:600;color:#FFFFFF;">${DATE_CONFIRMATION_EMAIL_SUBJECT}</h1>
      <p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#E6DCEB;">Hi ${safeRecipientName},</p>
      <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#F8F2FA;">
        Wonderful news — both you and <strong style="color:#F0DCAE;">${safePartnerName}</strong> have accepted! Your curated Datevra date is officially confirmed.
      </p>
      <div style="background:rgba(11,6,18,0.84);border:1px solid rgba(226,161,131,0.3);border-radius:14px;padding:18px;margin-bottom:22px;">
        <p style="margin:0 0 12px;font-size:12px;letter-spacing:0.18em;text-transform:uppercase;color:#E2A183;font-weight:600;">Confirmed Date Details</p>
        <table style="width:100%;border-collapse:collapse;font-size:13px;color:#E6DCEB;">
          <tr><td style="padding:6px 0;color:#B9A8C6;">Participants</td><td style="padding:6px 0;text-align:right;color:#F8F2FA;font-weight:600;">${safeRecipientName} &amp; ${safePartnerName}</td></tr>
          ${safeExperience ? `<tr><td style="padding:6px 0;color:#B9A8C6;">Experience</td><td style="padding:6px 0;text-align:right;color:#F0DCAE;font-weight:600;">${safeExperience}</td></tr>` : ""}
          <tr><td style="padding:6px 0;color:#B9A8C6;">Café / Venue</td><td style="padding:6px 0;text-align:right;color:#F8F2FA;">${safeVenue}</td></tr>
          <tr><td style="padding:6px 0;color:#B9A8C6;">Confirmed Date</td><td style="padding:6px 0;text-align:right;color:#F8F2FA;">${safeDate}</td></tr>
          <tr><td style="padding:6px 0;color:#B9A8C6;">Confirmed Time</td><td style="padding:6px 0;text-align:right;color:#F8F2FA;">${safeTime}</td></tr>
          <tr><td style="padding:6px 0;color:#B9A8C6;">Status</td><td style="padding:6px 0;text-align:right;color:#6EE7B7;font-weight:700;">CONFIRMED</td></tr>
        </table>
      </div>
      <div style="text-align:center;margin:22px 0;">
        <a href="${safeBookingsUrl}" style="display:inline-block;padding:12px 24px;border-radius:999px;background:linear-gradient(135deg,#F0DCAE,#E2A183);color:#14091B;font-size:13px;font-weight:700;text-decoration:none;">
          View Booking on Datevra
        </a>
      </div>
      <p style="margin:0 0 12px;font-size:12px;line-height:1.6;color:#B9A8C6;">
        If the button does not open, visit <a href="${safeBookingsUrl}" style="color:#F0DCAE;">${safeBookingsUrl}</a>.
      </p>
      <p style="margin:0;font-size:13px;line-height:1.6;color:#C68ADB;">Warm regards,<br/><strong style="color:#F8F2FA;">Team Datevra</strong></p>
    </div>
  </div>`;

  const text = [
    `Hi ${input.recipientName.trim() || "Datevra Member"},`,
    ``,
    `Both you and ${input.partnerName.trim() || "your match"} have accepted! Your curated Datevra date is officially confirmed.`,
    ``,
    `Confirmed Date Details:`,
    `- Participants: ${input.recipientName.trim() || "Datevra Member"} & ${input.partnerName.trim() || "Your Match"}`,
    ...(cleanExperience ? [`- Experience: ${cleanExperience}`] : []),
    `- Café / Venue: ${input.venue.trim() || "Curated Partner Venue"}`,
    `- Confirmed Date: ${input.date.trim()}`,
    `- Confirmed Time: ${input.time.trim()}`,
    `- Status: CONFIRMED`,
    ``,
    `View your booking: ${rawBookingsUrl}`,
    ``,
    `Warm regards,`,
    `Team Datevra`,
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
        subject: DATE_CONFIRMATION_EMAIL_SUBJECT,
        html,
        text,
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      console.error("[email] Resend API error (date confirmation):", res.status, errText);
      return { sent: false, reason: `RESEND_HTTP_${res.status}` };
    }

    const payload = (await res.json().catch(() => ({}))) as { id?: string };
    return { sent: true, providerId: payload.id };
  } catch (err) {
    console.error("[email] Failed to dispatch date confirmation email:", err);
    return { sent: false, reason: "EMAIL_DISPATCH_ERROR" };
  }
}
