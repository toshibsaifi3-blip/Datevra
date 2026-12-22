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
  requested_show_date?: string | null;
  requested_show_time?: string | null;
  venue: string | null;
  approved_at?: string | null;
  approved_by?: string | null;
  ticket_sent_at?: string | null;
  ticket_sent_by?: string | null;
  created_at: string;
}

export const IST_TIME_ZONE = "Asia/Kolkata";

export type Meridiem = "AM" | "PM";

export interface IstDateTimeSnapshot {
  date: string; // YYYY-MM-DD in Asia/Kolkata
  hour24: number; // 0..23 in Asia/Kolkata
  minute: number; // 0..59 in Asia/Kolkata
  time24: string; // HH:MM in Asia/Kolkata
  totalMinutes: number; // hour24 * 60 + minute
}

export interface Time12HourParts {
  hour12: string; // "01".."12"
  minute: string; // "00".."59"
  period: Meridiem;
}

/**
 * Returns the current wall-clock date and time strictly in IST (Asia/Kolkata),
 * independent of the user's device timezone.
 */
export function getCurrentIstDateTime(now: Date = new Date()): IstDateTimeSnapshot {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: IST_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);

  const lookup = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";

  const year = lookup("year");
  const month = lookup("month");
  const day = lookup("day");
  const rawHour = Number(lookup("hour"));
  const hour24 = Number.isFinite(rawHour) ? rawHour % 24 : 0;
  const rawMinute = Number(lookup("minute"));
  const minute = Number.isFinite(rawMinute) ? rawMinute : 0;

  return {
    date: `${year}-${month}-${day}`,
    hour24,
    minute,
    time24: `${String(hour24).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
    totalMinutes: hour24 * 60 + minute,
  };
}

/**
 * Validates a strict YYYY-MM-DD calendar date (rejects e.g. 2026-02-31).
 */
export function isValidIsoDate(dateStr: string | null | undefined): dateStr is string {
  if (typeof dateStr !== "string") return false;
  const cleaned = dateStr.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(cleaned);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const check = new Date(Date.UTC(y, mo - 1, d));
  return (
    check.getUTCFullYear() === y &&
    check.getUTCMonth() === mo - 1 &&
    check.getUTCDate() === d
  );
}

/**
 * Converts 12-hour AM/PM inputs to canonical 24-hour `HH:MM:00` for Postgres `time`.
 */
export function to24HourTime(
  hour12: string | number | null | undefined,
  minute: string | number | null | undefined,
  period: Meridiem | "" | null | undefined,
): string | null {
  if (hour12 === null || hour12 === undefined || hour12 === "") return null;
  if (minute === null || minute === undefined || minute === "") return null;
  if (period !== "AM" && period !== "PM") return null;

  const h = Number(hour12);
  const m = Number(minute);
  if (!Number.isInteger(h) || h < 1 || h > 12) return null;
  if (!Number.isInteger(m) || m < 0 || m > 59) return null;

  let h24 = h % 12;
  if (period === "PM") h24 += 12;
  return `${String(h24).padStart(2, "0")}:${String(m).padStart(2, "0")}:00`;
}

/**
 * Parses a `HH:MM` or `HH:MM:SS` 24-hour string into 12-hour AM/PM selector values.
 */
export function parse24HourTimeTo12Hour(
  timeStr: string | null | undefined,
): Time12HourParts | null {
  if (typeof timeStr !== "string") return null;
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(timeStr.trim());
  if (!m) return null;
  const h24 = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h24) || h24 < 0 || h24 > 23) return null;
  if (!Number.isInteger(min) || min < 0 || min > 59) return null;
  const period: Meridiem = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 || 12;
  return {
    hour12: String(h12).padStart(2, "0"),
    minute: String(min).padStart(2, "0"),
    period,
  };
}

function parseTimeToTotalMinutes(timeStr: string | null | undefined): number | null {
  if (typeof timeStr !== "string") return null;
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(timeStr.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || h < 0 || h > 23) return null;
  if (!Number.isInteger(min) || min < 0 || min > 59) return null;
  return h * 60 + min;
}

export function isPreferredDatePastInIst(
  dateStr: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!isValidIsoDate(dateStr)) return false;
  return dateStr.trim() < getCurrentIstDateTime(now).date;
}

export function isPreferredShowTimePastInIst(
  dateStr: string | null | undefined,
  time24: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!isValidIsoDate(dateStr)) return false;
  const targetMinutes = parseTimeToTotalMinutes(time24);
  if (targetMinutes === null) return false;
  const ist = getCurrentIstDateTime(now);
  if (dateStr.trim() < ist.date) return true;
  if (dateStr.trim() > ist.date) return false;
  return targetMinutes < ist.totalMinutes;
}

export function validatePreferredMovieSchedule(
  dateStr: string | null | undefined,
  time24: string | null | undefined,
  now: Date = new Date(),
): { ok: true; date: string; time24: string } | { ok: false; error: string } {
  const cleanedDate = typeof dateStr === "string" ? dateStr.trim() : "";
  if (!cleanedDate) {
    return { ok: false, error: "Please select a preferred date." };
  }
  if (!isValidIsoDate(cleanedDate)) {
    return { ok: false, error: "Please select a valid preferred date." };
  }

  const ist = getCurrentIstDateTime(now);
  if (cleanedDate < ist.date) {
    return {
      ok: false,
      error: "Preferred date cannot be in the past (IST).",
    };
  }

  const targetMinutes = parseTimeToTotalMinutes(time24);
  if (targetMinutes === null || !time24) {
    return { ok: false, error: "Please select a preferred show time (AM/PM)." };
  }

  const h = Math.floor(targetMinutes / 60);
  const min = targetMinutes % 60;
  const canonicalTime = `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}:00`;

  if (cleanedDate === ist.date && targetMinutes < ist.totalMinutes) {
    return {
      ok: false,
      error: "Preferred show time cannot be in the past (IST). Please choose a later time.",
    };
  }

  return { ok: true, date: cleanedDate, time24: canonicalTime };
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

