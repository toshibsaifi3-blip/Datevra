/**
 * Shared Reservation Payment & Automated Confirmation Logic
 *
 * Single source of truth for:
 *  - Exact confirmation message ("Your reservation is confirmed.")
 *  - Exact confirmation email subject & HTML/text body (Resend template)
 *  - Payment & reservation status labels/tones
 *  - Server-authoritative café reservation fee resolution
 *  - Unified Admin Reservation History normalization, search, filtering & sorting
 *  - Checkout session handoff storage (sessionStorage — non-sensitive order summary only)
 */

import type {
  Cafe,
  DateBooking,
  DateExperience,
  DateInvitationReservation,
  Payment,
  UserProfile,
} from "./types";

export const RESERVATION_CONFIRMED_MESSAGE = "Your reservation is confirmed." as const;
export const RESERVATION_EMAIL_SUBJECT = "Your Datevra Reservation Is Confirmed!" as const;
export const DEFAULT_CAFE_RESERVATION_FEE_INR = 499;

export type ReservationKind = "experience" | "date_invitation_reservation" | "table_reservation";

export interface ReservationEmailTemplateInput {
  reservationId: string;
  bookingName: string;
  venue: string;
  date: string;
  time: string;
  participants: number;
  amountInr: number;
  paymentReference: string;
  contactName?: string | null;
  note?: string | null;
}

export interface RenderedReservationEmail {
  subject: string;
  html: string;
  text: string;
}

export function escapeEmailHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Renders the exact Datevra reservation confirmation email (HTML + plain text).
 * Used both by the Resend Edge Function helper and by automated tests.
 */
export function buildReservationConfirmationEmail(
  input: ReservationEmailTemplateInput,
): RenderedReservationEmail {
  const safeId = escapeEmailHtml(input.reservationId);
  const safeName = escapeEmailHtml(input.bookingName);
  const safeVenue = escapeEmailHtml(input.venue);
  const safeDate = escapeEmailHtml(input.date);
  const safeTime = escapeEmailHtml(input.time);
  const safeRef = escapeEmailHtml(input.paymentReference || "Verified Payment");
  const safeNote = input.note ? escapeEmailHtml(input.note) : "";
  const formattedAmount = `₹${Number(input.amountInr).toLocaleString("en-IN")}`;
  const participantsLabel = `${input.participants} ${input.participants === 1 ? "participant" : "participants"}`;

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
          <tr><td style="padding:6px 0;color:#B9A8C6;">Experience / Booking</td><td style="padding:6px 0;text-align:right;color:#F8F2FA;font-weight:600;">${safeName}</td></tr>
          ${safeVenue && safeVenue !== safeName ? `<tr><td style="padding:6px 0;color:#B9A8C6;">Venue</td><td style="padding:6px 0;text-align:right;color:#F8F2FA;">${safeVenue}</td></tr>` : ""}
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

  return {
    subject: RESERVATION_EMAIL_SUBJECT,
    html,
    text,
  };
}

/** Resolve the authoritative café reservation fee in INR. */
export function resolveCafeReservationFee(cafe?: Pick<Cafe, "reservationFee"> | null): number {
  const fee = cafe?.reservationFee;
  if (typeof fee === "number" && Number.isFinite(fee) && fee > 0) {
    return Math.round(fee);
  }
  return DEFAULT_CAFE_RESERVATION_FEE_INR;
}

/* ---------------- Checkout Handoff Session State ---------------- */

export interface ReservationCheckoutPayload {
  kind: ReservationKind;
  paymentId: string;
  reservationId?: string | null;
  invitationId?: string | null;
  orderId: string | null;
  razorpayKeyId?: string;
  amountInr: number;
  currency: "INR";
  title: string;
  venue: string;
  city?: string | null;
  date: string;
  time: string;
  participants: number;
  contactName: string;
  contactEmail: string;
  partnerName?: string | null;
  note?: string | null;
  returnTo: string;
}

const CHECKOUT_STORAGE_KEY = "datevra_pending_reservation_checkout_v1";

export function savePendingReservationCheckout(payload: ReservationCheckoutPayload): void {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      window.sessionStorage.setItem(CHECKOUT_STORAGE_KEY, JSON.stringify(payload));
    }
  } catch {
    // Ignore storage quota / privacy mode errors; router state still holds payload
  }
}

export function loadPendingReservationCheckout(): ReservationCheckoutPayload | null {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      const raw = window.sessionStorage.getItem(CHECKOUT_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as ReservationCheckoutPayload;
      if (parsed && parsed.paymentId && parsed.kind) return parsed;
    }
  } catch {
    // Ignore malformed storage
  }
  return null;
}

export function clearPendingReservationCheckout(): void {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      window.sessionStorage.removeItem(CHECKOUT_STORAGE_KEY);
    }
  } catch {
    // Ignore
  }
}

/* ---------------- Status Formatting Helpers ---------------- */

export type NormalizedPaymentStatus = "pending" | "paid" | "failed" | "refunded" | "not_required";
export type NormalizedReservationStatus = "confirmed" | "pending" | "completed" | "cancelled";

export function formatPaymentStatusLabel(status: NormalizedPaymentStatus): string {
  switch (status) {
    case "paid":
      return "Payment Successful";
    case "pending":
      return "Payment Pending";
    case "failed":
      return "Payment Failed";
    case "refunded":
      return "Refunded";
    case "not_required":
      return "Complimentary";
  }
}

export function paymentStatusTone(
  status: NormalizedPaymentStatus,
): "green" | "gold" | "rose" | "muted" {
  switch (status) {
    case "paid":
      return "green";
    case "pending":
      return "gold";
    case "failed":
      return "rose";
    case "refunded":
    case "not_required":
      return "muted";
  }
}

export function formatReservationStatusLabel(status: NormalizedReservationStatus): string {
  switch (status) {
    case "confirmed":
      return "Confirmed";
    case "pending":
      return "Payment Pending";
    case "completed":
      return "Completed";
    case "cancelled":
      return "Cancelled";
  }
}

export function reservationStatusTone(
  status: NormalizedReservationStatus,
): "green" | "gold" | "rose" | "muted" {
  switch (status) {
    case "confirmed":
    case "completed":
      return "green";
    case "pending":
      return "gold";
    case "cancelled":
      return "muted";
  }
}

/* ---------------- Unified Admin Reservation History ---------------- */

export interface AdminUnifiedReservation {
  id: string;
  reservationType: "experience" | "date_invitation" | "table_reservation";
  reservationTypeLabel:
    | "Experience Reservation"
    | "Date Invitation Reservation"
    | "Table Reservation";
  userId: string;
  userName: string;
  userEmail: string;
  partnerName: string | null;
  detailsTitle: string;
  venue: string;
  city: string | null;
  bookingDate: string;
  bookingTime: string;
  participants: number;
  specialRequests: string;
  createdAt: string;
  paymentId: string | null;
  paymentAmount: number;
  paymentReference: string | null;
  paymentStatus: NormalizedPaymentStatus;
  reservationStatus: NormalizedReservationStatus;
  paidAt: string | null;
  confirmedAt: string | null;
  confirmationEmailSentAt: string | null;
  confirmationEmailError: string | null;
}

export function buildUnifiedAdminReservations(params: {
  bookings: DateBooking[];
  invitationReservations: DateInvitationReservation[];
  users: UserProfile[];
  experiences: DateExperience[];
  cafes: Cafe[];
  payments: Payment[];
}): AdminUnifiedReservation[] {
  const userMap = new Map(params.users.map((u) => [u.id, u]));
  const expMap = new Map(params.experiences.map((e) => [e.id, e]));
  const cafeMap = new Map(params.cafes.map((c) => [c.id, c]));
  const paymentMap = new Map(params.payments.map((p) => [p.id, p]));

  const items: AdminUnifiedReservation[] = [];

  for (const b of params.bookings) {
    const member = userMap.get(b.userId);
    const partner = b.partnerId ? userMap.get(b.partnerId) : null;
    const exp = b.experienceId ? expMap.get(b.experienceId) : undefined;
    const cafe = b.cafeId ? cafeMap.get(b.cafeId) : null;
    const payment = b.paymentId ? paymentMap.get(b.paymentId) : undefined;
    const isTableReservation = b.bookingType === "table_reservation" || !b.experienceId;

    const payStatus: NormalizedPaymentStatus =
      payment?.status === "failed"
        ? "failed"
        : payment?.status === "refunded" || b.paymentStatus === "refunded"
          ? "refunded"
          : payment?.status === "verified" || b.paymentStatus === "paid"
            ? "paid"
            : b.paymentStatus === "not_required"
              ? "not_required"
              : "pending";

    const resStatus: NormalizedReservationStatus =
      b.status === "cancelled"
        ? "cancelled"
        : b.status === "completed"
          ? "completed"
          : payStatus === "paid" || payStatus === "not_required"
            ? "confirmed"
            : "pending";

    const displayUserName =
      b.contactName?.trim() ||
      [member?.firstName, member?.lastName].filter(Boolean).join(" ") ||
      "Member";

    items.push({
      id: b.id,
      reservationType: isTableReservation ? "table_reservation" : "experience",
      reservationTypeLabel: isTableReservation ? "Table Reservation" : "Experience Reservation",
      userId: b.userId,
      userName: displayUserName,
      userEmail: b.contactEmail?.trim() || member?.email || "—",
      partnerName: partner ? partner.firstName : null,
      detailsTitle: isTableReservation
        ? cafe?.name
          ? `Reserve a Table · ${cafe.name}`
          : "Reserve a Table by Datevra"
        : (exp?.title ?? "Curated Experience"),
      venue: b.venue || cafe?.name || "Partner Venue",
      city: cafe?.city ?? exp?.city ?? null,
      bookingDate: b.date,
      bookingTime: b.time,
      participants: b.guestCount ?? (partner ? 2 : 1),
      specialRequests: b.note ?? "",
      createdAt: b.createdAt,
      paymentId: b.paymentId ?? null,
      paymentAmount: b.amount,
      paymentReference: b.paymentReference ?? payment?.razorpayPaymentId ?? null,
      paymentStatus: payStatus,
      reservationStatus: resStatus,
      paidAt: b.paidAt ?? payment?.verifiedAt ?? null,
      confirmedAt:
        b.confirmedAt ??
        (resStatus === "confirmed" || resStatus === "completed"
          ? payment?.verifiedAt ?? b.createdAt
          : null),
      confirmationEmailSentAt: b.confirmationEmailSentAt ?? null,
      confirmationEmailError: b.confirmationEmailError ?? null,
    });
  }

  for (const r of params.invitationReservations) {
    const requester = userMap.get(r.requestedByUserId);
    const sender = userMap.get(r.senderId);
    const recipient = userMap.get(r.recipientId);
    const cafe = cafeMap.get(r.cafeId);
    const payment = r.paymentId ? paymentMap.get(r.paymentId) : undefined;

    const senderLabel = r.senderName || sender?.firstName || "Member";
    const recipientLabel = r.recipientName || recipient?.firstName || "Member";
    const requesterName =
      r.contactName?.trim() ||
      r.requestedByName ||
      [requester?.firstName, requester?.lastName].filter(Boolean).join(" ") ||
      senderLabel;
    const requesterEmail =
      r.contactEmail?.trim() ||
      r.requestedByEmail ||
      requester?.email ||
      r.senderEmail ||
      sender?.email ||
      "—";

    const payStatus: NormalizedPaymentStatus =
      r.paymentStatus === "refunded" || payment?.status === "refunded"
        ? "refunded"
        : r.paymentStatus === "failed" || payment?.status === "failed"
          ? "failed"
          : r.paymentStatus === "paid" || payment?.status === "verified"
            ? "paid"
            : "pending";

    const resStatus: NormalizedReservationStatus =
      r.status === "cancelled" || r.status === "rejected"
        ? "cancelled"
        : r.status === "confirmed" || r.status === "approved"
          ? "confirmed"
          : "pending";

    items.push({
      id: r.id,
      reservationType: "date_invitation",
      reservationTypeLabel: "Date Invitation Reservation",
      userId: r.requestedByUserId,
      userName: requesterName,
      userEmail: requesterEmail,
      partnerName:
        r.requestedByUserId === r.senderId ? recipientLabel : senderLabel,
      detailsTitle: `${senderLabel} ✦ ${recipientLabel} · ${r.cafeName}`,
      venue: r.cafeName,
      city: r.cafeCity ?? cafe?.city ?? null,
      bookingDate: r.reservationDate,
      bookingTime: r.preferredTime,
      participants: r.guestCount,
      specialRequests: r.specialRequests,
      createdAt: r.createdAt,
      paymentId: r.paymentId ?? null,
      paymentAmount: r.paymentAmount ?? payment?.amount ?? 0,
      paymentReference: r.paymentReference ?? payment?.razorpayPaymentId ?? null,
      paymentStatus: payStatus,
      reservationStatus: resStatus,
      paidAt: r.paidAt ?? payment?.verifiedAt ?? null,
      confirmedAt:
        r.confirmedAt ??
        (resStatus === "confirmed" ? r.paidAt ?? r.reviewedAt ?? r.updatedAt : null),
      confirmationEmailSentAt: r.confirmationEmailSentAt ?? null,
      confirmationEmailError: r.confirmationEmailError ?? null,
    });
  }

  return items.sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
}

export type AdminReservationSort = "newest" | "oldest" | "booking_date" | "amount_desc";

export function filterAndSortAdminReservations(
  items: AdminUnifiedReservation[],
  opts: {
    search?: string;
    typeFilter?: "all" | "experience" | "date_invitation" | "table_reservation";
    reservationStatus?: "all" | NormalizedReservationStatus;
    paymentStatus?: "all" | NormalizedPaymentStatus;
    sort?: AdminReservationSort;
  },
): AdminUnifiedReservation[] {
  const q = (opts.search ?? "").trim().toLowerCase();
  const filtered = items.filter((item) => {
    if (opts.typeFilter && opts.typeFilter !== "all" && item.reservationType !== opts.typeFilter) {
      return false;
    }
    if (
      opts.reservationStatus &&
      opts.reservationStatus !== "all" &&
      item.reservationStatus !== opts.reservationStatus
    ) {
      return false;
    }
    if (
      opts.paymentStatus &&
      opts.paymentStatus !== "all" &&
      item.paymentStatus !== opts.paymentStatus
    ) {
      return false;
    }
    if (!q) return true;
    return (
      item.id.toLowerCase().includes(q) ||
      item.userName.toLowerCase().includes(q) ||
      item.userEmail.toLowerCase().includes(q) ||
      (item.partnerName ?? "").toLowerCase().includes(q) ||
      item.detailsTitle.toLowerCase().includes(q) ||
      item.venue.toLowerCase().includes(q) ||
      (item.city ?? "").toLowerCase().includes(q) ||
      item.bookingDate.toLowerCase().includes(q) ||
      (item.paymentReference ?? "").toLowerCase().includes(q)
    );
  });

  const sorted = [...filtered];
  switch (opts.sort ?? "newest") {
    case "oldest":
      sorted.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
      break;
    case "booking_date":
      sorted.sort((a, b) => b.bookingDate.localeCompare(a.bookingDate));
      break;
    case "amount_desc":
      sorted.sort((a, b) => b.paymentAmount - a.paymentAmount);
      break;
    case "newest":
    default:
      sorted.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      break;
  }
  return sorted;
}
