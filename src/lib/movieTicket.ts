export type MovieTicketStatus = "pending" | "approved" | "rejected" | "ticket_sent";

export interface MovieTicketRequestRecord {
  id: string;
  user_id?: string;
  event_title: string;
  full_name: string;
  phone: string;
  email: string;
  state: string;
  status: MovieTicketStatus;
  seat_count?: number | null;
  admin_note: string | null;
  ticket_reference: string | null;
  ticket_url: string | null;
  ticket_qr_token?: string | null;
  ticket_validated_at?: string | null;
  ticket_validated_by?: string | null;
  show_date: string | null;
  show_time: string | null;
  venue: string | null;
  approved_at?: string | null;
  approved_by?: string | null;
  ticket_sent_at?: string | null;
  ticket_sent_by?: string | null;
  created_at: string;
}

export interface MovieTicketValidationResult {
  valid?: boolean;
  checked_in?: boolean;
  status: "valid" | "checked_in" | "already_checked_in" | "invalid_token" | "not_found";
  message: string;
  id?: string;
  event_title?: string;
  full_name?: string;
  seat_count?: number;
  show_date?: string | null;
  show_time?: string | null;
  venue?: string | null;
  ticket_reference?: string | null;
  ticket_sent_at?: string | null;
  ticket_validated_at?: string | null;
}

const QR_TOKEN_PREFIX = "DATEVRA-TICKET:";
const QR_TOKEN_PATTERN = /^DTVT-[A-F0-9]{32}$/;

/**
 * Validates that a token strictly matches the server-issued opaque Datevra ticket
 * token format (`DTVT-<32 uppercase hex>`). Contains zero PII.
 */
export function isValidTicketQrToken(token: string | null | undefined): token is string {
  if (typeof token !== "string") return false;
  return QR_TOKEN_PATTERN.test(token.trim().toUpperCase());
}

/**
 * Builds the exact PII-free QR payload string for a verified server-issued token.
 * Returns null if the token is missing or invalid (never invents a fake QR payload).
 */
export function buildTicketQrPayload(qrToken: string | null | undefined): string | null {
  if (!isValidTicketQrToken(qrToken)) return null;
  return `${QR_TOKEN_PREFIX}${qrToken.trim().toUpperCase()}`;
}

/**
 * Parses and validates either a raw `DTVT-...` token or a scanned `DATEVRA-TICKET:DTVT-...` payload.
 */
export function parseTicketQrPayload(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  let cleaned = raw.trim().toUpperCase();
  if (cleaned.startsWith(QR_TOKEN_PREFIX)) {
    cleaned = cleaned.slice(QR_TOKEN_PREFIX.length).trim();
  }
  return isValidTicketQrToken(cleaned) ? cleaned : null;
}

/**
 * Digital E-Ticket is displayed and revealed ONLY when the request is genuinely issued
 * (`status === "ticket_sent"`). Supports nullable `show_date` (matching migration 065
 * and the reference ticket pass displaying "—"). Never triggers for pending/approved/rejected.
 */
export function isTicketIssued(req: MovieTicketRequestRecord | null | undefined): boolean {
  return Boolean(req && req.status === "ticket_sent");
}

/**
 * Returns true strictly when the issued ticket also has a valid server-issued QR token.
 */
export function hasVerifiableTicketQr(req: MovieTicketRequestRecord | null | undefined): boolean {
  return Boolean(isTicketIssued(req) && isValidTicketQrToken(req?.ticket_qr_token));
}

export function formatTicketDate(dateStr: string | null | undefined): string {
  const cleaned = dateStr?.trim();
  if (!cleaned) return "—";
  // Parse YYYY-MM-DD safely without UTC off-by-one shifts
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(cleaned);
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(cleaned);
  if (Number.isNaN(d.getTime())) return cleaned;
  return d.toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export function formatTicketTime(timeStr: string | null | undefined): string | null {
  const cleaned = timeStr?.trim();
  if (!cleaned) return null;
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(cleaned);
  if (!m) return cleaned;
  const hours = Number(m[1]);
  const minutes = Number(m[2]);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || hours > 23 || minutes > 59) {
    return cleaned;
  }
  const suffix = hours >= 12 ? "PM" : "AM";
  const h12 = hours % 12 || 12;
  return `${h12}:${String(minutes).padStart(2, "0")} ${suffix}`;
}

export function formatSeatLabel(seatCount: number | null | undefined): string {
  const n = Number(seatCount);
  if (!Number.isFinite(n) || n < 1) return "To be confirmed";
  const safe = Math.min(10, Math.floor(n));
  return `${safe} ${safe === 1 ? "Seat" : "Seats"}`;
}

export function sanitizeExternalTicketUrl(url: string | null | undefined): string | null {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/** Extracts a friendly first name for the personalized confirmation greeting. */
export function getTicketGreetingFirstName(fullName: string | null | undefined): string {
  const first = fullName?.trim().split(/\s+/)[0] ?? "";
  return first || "there";
}

export interface MovieTicketStatusMeta {
  heading: string;
  badge: string;
  toneClass: string;
}

/**
 * Derives the exact status-card heading and status badge from the real
 * Supabase `movie_ticket_requests.status` value. Never treats approval
 * as ticket issuance.
 */
export function getMovieTicketStatusMeta(
  status: MovieTicketStatus,
  eventTitle?: string | null,
): MovieTicketStatusMeta {
  const title = eventTitle?.trim().toUpperCase() || "KING";
  switch (status) {
    case "pending":
      return {
        heading: `${title} · TICKET PENDING`,
        badge: "Pending review",
        toneClass: "text-champagne",
      };
    case "approved":
      return {
        heading: `${title} · APPROVED`,
        badge: "Approved — awaiting ticket issuance",
        toneClass: "text-sky-300",
      };
    case "ticket_sent":
      return {
        heading: `${title} · TICKET CONFIRMED`,
        badge: "Ticket confirmed",
        toneClass: "text-emerald-300",
      };
    case "rejected":
      return {
        heading: `${title} · TICKET NOT APPROVED`,
        badge: "Rejected",
        toneClass: "text-rose-300",
      };
  }
}

