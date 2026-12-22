import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import QRCode from "qrcode";
import {
  buildTicketQrPayload,
  formatSeatLabel,
  formatTicketDate,
  formatTicketTime,
  getCurrentIstDateTime,
  getMovieTicketStatusMeta,
  getTicketGreetingFirstName,
  hasVerifiableTicketQr,
  isPreferredDatePastInIst,
  isPreferredShowTimePastInIst,
  isTicketIssued,
  isValidIsoDate,
  isValidTicketQrToken,
  parse24HourTimeTo12Hour,
  parseTicketQrPayload,
  sanitizeExternalTicketUrl,
  to24HourTime,
  validatePreferredMovieSchedule,
  type MovieTicketRequestRecord,
} from "./src/lib/movieTicket";
import {
  DATEVRA_UPI_ID,
  DATEVRA_UPI_PAYEE_NAME,
  REFERENCE_FULL_PRICE_PAISE,
  REFERENCE_FULL_PRICE_UPI_LINKS,
  buildUpiIntentUri,
  type DirectUpiPlanId,
} from "./supabase/functions/_shared/upiDirect";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function walkTsFiles(dir: string): string[] {
  const full = path.join(ROOT, dir);
  if (!fs.existsSync(full)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkTsFiles(rel));
    else if (/\.(ts|tsx)$/.test(entry.name)) results.push(rel);
  }
  return results;
}

const VALID_TOKEN = "DTVT-0123456789ABCDEF0123456789ABCDEF";

function makeTicket(overrides: Partial<MovieTicketRequestRecord> = {}): MovieTicketRequestRecord {
  return {
    id: "req-1",
    event_title: "KING",
    full_name: "Aarav Sharma",
    phone: "+919876543210",
    email: "aarav@example.com",
    state: "Maharashtra",
    status: "ticket_sent",
    seat_count: 2,
    admin_note: null,
    ticket_reference: "KNG-2026-0042",
    ticket_url: null,
    ticket_qr_token: VALID_TOKEN,
    ticket_validated_at: null,
    ticket_validated_by: null,
    show_date: "2026-12-25",
    show_time: "19:30",
    venue: "PVR Director's Cut, Mumbai",
    created_at: "2026-12-20T10:00:00Z",
    ...overrides,
  };
}

describe("Change 1 — Customer-facing UPI ID removal & internal URI preservation", () => {
  it("removes UPI ID display and Copy UPI ID button from Membership.tsx", () => {
    const membership = read("src/pages/user/Membership.tsx");
    assert.equal(membership.includes("DATEVRA_UPI_ID"), false);
    assert.equal(membership.includes("9971480701-1@nyes"), false);
    assert.equal(membership.includes("@nyes"), false);
    assert.equal(/Copy UPI ID/i.test(membership), false);
    assert.equal(/\bcopyUpiId\b/.test(membership), false);
    assert.equal(/\bupiId\b/.test(membership), false);
    assert.equal(/\bbeneficiaryUpiId\b/.test(membership), false);
  });

  it("keeps payee details, Pay using UPI intent, QR code, and Copy Ref in Membership.tsx", () => {
    const membership = read("src/pages/user/Membership.tsx");
    assert.equal(membership.includes("DATEVRA_UPI_PAYEE_NAME"), true);
    assert.equal(membership.includes("DATEVRA_UPI_BANK"), true);
    assert.equal(membership.includes("Pay using UPI"), true);
    assert.equal(membership.includes("UpiQrCode"), true);
    assert.equal(membership.includes("Copy Ref"), true);
  });

  it("removes UPI ID row and Copy UPI ID from CafeReservationCheckout, MembershipCheckout, and UpiAppLaunchers while keeping all 8 app buttons", () => {
    const launchers = read("src/components/UpiAppLaunchers.tsx");
    const membershipCheckout = read("src/pages/user/MembershipCheckout.tsx");
    const cafeCheckout = read("src/pages/user/CafeReservationCheckout.tsx");
    for (const app of ["Google Pay", "PhonePe", "Paytm", "Navi", "BHIM", "Amazon Pay", "CRED", "super.money"]) {
      assert.equal(launchers.includes(app), true, `Missing app button: ${app}`);
    }
    assert.equal(/Copy UPI ID/i.test(launchers), false);
    assert.equal(/copyVpa/i.test(launchers), false);
    for (const src of [membershipCheckout, cafeCheckout]) {
      assert.equal(src.includes("DATEVRA_UPI_ID"), false);
      assert.equal(src.includes("order.upiId"), false);
      assert.equal(src.includes("UpiAppLaunchers"), true);
      assert.equal(src.includes("DATEVRA_UPI_PAYEE_NAME"), true);
      assert.equal(src.includes("DATEVRA_UPI_BANK"), true);
      assert.equal(src.includes("datevraOrderId"), true);
    }
  });

  it("exposes no receiving UPI ID or Copy UPI ID action in any customer-facing directory", () => {
    const files = [
      ...walkTsFiles("src/pages/user"),
      ...walkTsFiles("src/pages/public"),
      ...walkTsFiles("src/components"),
    ];
    for (const file of files) {
      const src = read(file);
      assert.equal(
        src.includes("9971480701-1@nyes"),
        false,
        `Unexpected exposed UPI ID in ${file}`,
      );
      assert.equal(
        src.includes("DATEVRA_UPI_ID"),
        false,
        `Unexpected DATEVRA_UPI_ID import/use in ${file}`,
      );
      assert.equal(
        /Copy UPI ID/i.test(src),
        false,
        `Unexpected Copy UPI ID label in ${file}`,
      );
    }
  });

  it("preserves exact internal amount-prefilled upi://pay URIs for all 3 membership plans", () => {
    const plans: DirectUpiPlanId[] = ["connect", "plus", "elite"];
    assert.equal(DATEVRA_UPI_ID, "9971480701-1@nyes");
    assert.equal(DATEVRA_UPI_PAYEE_NAME, "NEW RUBBER TYRES");
    for (const planId of plans) {
      const uri = buildUpiIntentUri({
        planId,
        amountPaise: REFERENCE_FULL_PRICE_PAISE[planId],
        includeOrderRef: false,
      });
      assert.equal(uri, REFERENCE_FULL_PRICE_UPI_LINKS[planId]);
      assert.equal(uri.startsWith("upi://pay?"), true);
      const params = new URLSearchParams(uri.slice("upi://pay?".length));
      assert.equal(params.get("pa"), "9971480701-1@nyes");
      assert.equal(params.get("pn"), "NEW RUBBER TYRES");
      assert.equal(params.get("am"), (REFERENCE_FULL_PRICE_PAISE[planId] / 100).toFixed(2));
      assert.equal(params.get("cu"), "INR");
    }
  });
});

describe("Change 2 — Digital KING movie ticket helpers, QR security, and DB migration", () => {
  it("validates opaque PII-free QR tokens and rejects forged or PII inputs", () => {
    assert.equal(isValidTicketQrToken(VALID_TOKEN), true);
    assert.equal(isValidTicketQrToken(VALID_TOKEN.toLowerCase()), true);
    assert.equal(isValidTicketQrToken("DTVT-1234"), false);
    assert.equal(isValidTicketQrToken("aarav@example.com"), false);
    assert.equal(isValidTicketQrToken("DATEVRA-TICKET:FAKE"), false);
    assert.equal(isValidTicketQrToken(null), false);
    assert.equal(isValidTicketQrToken(""), false);
  });

  it("builds and parses canonical PII-free QR payloads", () => {
    const payload = buildTicketQrPayload(VALID_TOKEN);
    assert.equal(payload, `DATEVRA-TICKET:${VALID_TOKEN}`);
    assert.equal(payload?.includes("@"), false);
    assert.equal(payload?.includes("Aarav"), false);
    assert.equal(parseTicketQrPayload(payload), VALID_TOKEN);
    assert.equal(parseTicketQrPayload(`  ${VALID_TOKEN.toLowerCase()}  `), VALID_TOKEN);
    assert.equal(parseTicketQrPayload("DATEVRA-TICKET:SHORT"), null);
    assert.equal(buildTicketQrPayload(null), null);
  });

  it("generates a real local PNG QR data URL for a valid verified payload", async () => {
    const payload = buildTicketQrPayload(VALID_TOKEN);
    assert.ok(payload);
    const dataUrl = await QRCode.toDataURL(payload, {
      errorCorrectionLevel: "H",
      margin: 2,
      width: 280,
      color: { dark: "#140D11", light: "#FFFFFF" },
    });
    assert.equal(dataUrl.startsWith("data:image/png;base64,"), true);
    assert.ok(dataUrl.length > 500);
  });

  it("gates ticket pass rendering strictly on ticket_sent and supports nullable show_date", () => {
    assert.equal(isTicketIssued(makeTicket({ status: "pending" })), false);
    assert.equal(isTicketIssued(makeTicket({ status: "approved" })), false);
    assert.equal(isTicketIssued(makeTicket({ status: "rejected" })), false);
    assert.equal(isTicketIssued(makeTicket()), true);
    assert.equal(isTicketIssued(makeTicket({ show_date: null })), true);
    assert.equal(hasVerifiableTicketQr(makeTicket()), true);
    assert.equal(hasVerifiableTicketQr(makeTicket({ show_date: null })), true);
    assert.equal(hasVerifiableTicketQr(makeTicket({ ticket_qr_token: null })), false);
    assert.equal(hasVerifiableTicketQr(makeTicket({ status: "approved" })), false);
  });

  it("formats date, time, seats, and sanitizes external ticket URLs safely", () => {
    assert.equal(formatTicketDate("2026-12-25").includes("2026"), true);
    assert.equal(formatTicketDate("2026-12-25").includes("25"), true);
    assert.equal(formatTicketDate(null), "—");
    assert.equal(formatTicketTime("19:30"), "7:30 PM");
    assert.equal(formatTicketTime("09:05:00"), "9:05 AM");
    assert.equal(formatTicketTime("00:15"), "12:15 AM");
    assert.equal(formatTicketTime(null), null);
    assert.equal(formatSeatLabel(1), "1 Seat");
    assert.equal(formatSeatLabel(2), "2 Seats");
    assert.equal(formatSeatLabel(0), "To be confirmed");
    assert.equal(formatSeatLabel(null), "To be confirmed");
    assert.equal(sanitizeExternalTicketUrl("https://example.com/ticket/1"), "https://example.com/ticket/1");
    assert.equal(sanitizeExternalTicketUrl("javascript:alert(1)"), null);
    assert.equal(sanitizeExternalTicketUrl("data:text/html,<script>alert(1)</script>"), null);
    assert.equal(sanitizeExternalTicketUrl(""), null);
  });

  it("enforces security invariants in migration 080_movie_ticket_digital_pass.sql", () => {
    const sql = read("db/migrations/080_movie_ticket_digital_pass.sql");
    assert.equal(sql.includes("check (seat_count between 1 and 10)"), true);
    assert.equal(sql.includes("movie_ticket_requests_qr_token_uidx"), true);
    assert.equal(sql.includes("gen_random_uuid()"), true);
    assert.equal(sql.includes("ensure_movie_ticket_qr_token"), true);
    assert.equal(sql.includes("old.ticket_qr_token is not null"), true);
    assert.equal(sql.includes("seat_count = 1"), true);
    assert.equal(sql.includes("ticket_qr_token is null"), true);
    assert.equal(sql.includes("public.is_admin()"), true);
    assert.equal(sql.includes("admin_validate_movie_ticket"), true);
    assert.equal(sql.includes("admin_check_in_movie_ticket"), true);
    assert.equal(sql.includes("and ticket_validated_at is null"), true);
    assert.equal(sql.includes("from public, anon"), true);
    assert.equal(sql.includes("extensions.gen_random_bytes"), false);
  });

  it("keeps FreeMovieTicket and KingMovieTicketCard strictly static with zero reveal animations or overlays", () => {
    const card = read("src/components/KingMovieTicketCard.tsx");
    const layout = read("src/components/layout.tsx");
    const member = read("src/pages/user/FreeMovieTicket.tsx");
    const helper = read("src/lib/movieTicket.ts");
    const admin = read("src/pages/admin/MovieTicketRequests.tsx");

    // Deleted animation components must not exist
    assert.equal(
      fs.existsSync(path.join(ROOT, "src/components/KingMovieTicketRevealOverlay.tsx")),
      false,
    );
    assert.equal(
      fs.existsSync(path.join(ROOT, "src/components/KingMovieTicketCelebrationHost.tsx")),
      false,
    );

    // Zero reveal host or replay references anywhere in ticket/layout code
    assert.equal(layout.includes("KingMovieTicketCelebrationHost"), false);
    assert.equal(helper.includes("TICKET_REVEAL_DURATION_MS"), false);
    assert.equal(helper.includes("KING_TICKET_REVEAL_EVENT"), false);
    assert.equal(helper.includes("shouldAutoPlayTicketReveal"), false);
    assert.equal(helper.includes("triggerKingTicketReplay"), false);
    assert.equal(getTicketGreetingFirstName("Aarav Sharma"), "Aarav");
    assert.equal(getTicketGreetingFirstName("   Meera  "), "Meera");
    assert.equal(getTicketGreetingFirstName(""), "there");

    // Static issued ticket pass card preserves official KING poster, real QR, and reference controls
    assert.equal(card.includes("king_official_poster.avif"), true);
    assert.equal(card.includes("king_official_poster.jpg"), true);
    assert.equal(card.includes("object-contain"), true);
    assert.equal(card.includes("opacity-100"), true);
    assert.equal(card.includes("Ticket Confirmed!"), true);
    assert.equal(card.includes("E-Ticket"), true);
    assert.equal(card.includes("buildTicketQrPayload"), true);
    assert.equal(card.includes("QRCode.toDataURL"), true);
    assert.equal(card.includes("QR pending issuance"), true);
    assert.equal(card.includes("Save QR Pass"), true);
    assert.equal(card.includes("Copy Ref"), true);
    assert.equal(card.includes("framer-motion"), false);
    assert.equal(card.includes("Replay reveal"), false);
    assert.equal(card.includes("onReplayReveal"), false);
    assert.equal(card.includes("style={{"), false);
    assert.equal(card.includes("ALEXEI VOLKOV"), false);
    assert.equal(card.includes("Hi Toshib"), false);
    assert.equal(card.includes("api.qrserver.com"), false);
    assert.equal(card.includes("noopener noreferrer"), true);

    // Static two-column FreeMovieTicket layout preserves official poster, required headings, and functionality
    assert.equal(member.includes("king_official_poster.avif"), true);
    assert.equal(member.includes("king_official_poster.jpg"), true);
    assert.equal(member.includes("object-contain"), true);
    assert.equal(member.includes("opacity-100"), true);
    assert.equal(member.includes("Ticket benefit"), true);
    assert.equal(member.includes("For Datevra members"), true);
    assert.equal(member.includes("Limited availability"), true);
    assert.equal(member.includes("Request form"), true);
    assert.equal(member.includes("Claim your free ticket"), true);
    assert.equal(member.includes("Submission is a request, not a confirmed ticket."), true);
    assert.equal(member.includes("Your request status"), true);
    assert.equal(member.includes("Your request is under manual review. Ticket details will appear here once approved and issued."), true);
    assert.equal(member.includes("KingMovieTicketCard"), true);
    assert.equal(member.includes("framer-motion"), false);
    assert.equal(member.includes("triggerKingTicketReplay"), false);
    assert.equal(member.includes("onReplayReveal"), false);
    assert.equal(member.includes("Replay reveal"), false);
    assert.equal(member.includes("postgres_changes"), true);
    assert.equal(member.includes("isTicketIssued(latest)"), true);
    assert.equal(member.includes("getMovieTicketStatusMeta"), true);
    assert.equal(member.includes("statusMeta.heading"), true);
    assert.equal(member.includes("statusMeta.badge"), true);
    assert.equal(member.includes("· Movie ticket"), false);
    assert.equal(member.includes('latest.status === "approved"'), true);
    assert.equal(member.includes("safe-area-inset-bottom"), true);

    // Admin validation flow untouched
    assert.equal(admin.includes("admin_validate_movie_ticket"), true);
    assert.equal(admin.includes("admin_check_in_movie_ticket"), true);
    assert.equal(admin.includes("seat_count"), true);
    assert.equal(admin.includes("Ticket URL (optional)"), true);
    assert.equal(admin.includes("noopener noreferrer"), true);
  });

  it("derives exact dynamic headings and status badges for all four ticket request statuses", () => {
    const pending = getMovieTicketStatusMeta("pending", "KING");
    assert.equal(pending.heading, "KING · TICKET PENDING");
    assert.equal(pending.badge, "Pending review");

    const approved = getMovieTicketStatusMeta("approved", "KING");
    assert.equal(approved.heading, "KING · APPROVED");
    assert.equal(approved.badge, "Approved — awaiting ticket issuance");

    const confirmed = getMovieTicketStatusMeta("ticket_sent", "KING");
    assert.equal(confirmed.heading, "KING · TICKET CONFIRMED");
    assert.equal(confirmed.badge, "Ticket confirmed");

    const rejected = getMovieTicketStatusMeta("rejected", "KING");
    assert.equal(rejected.heading, "KING · TICKET NOT APPROVED");
    assert.equal(rejected.badge, "Rejected");

    // Works dynamically for non-default title casing and fallback
    assert.equal(getMovieTicketStatusMeta("pending", "King").heading, "KING · TICKET PENDING");
    assert.equal(getMovieTicketStatusMeta("pending", null).heading, "KING · TICKET PENDING");
  });

  it("ships optimized official KING poster assets (AVIF + JPG) and removes old poster with fake credits", () => {
    assert.equal(
      fs.existsSync(path.join(ROOT, "src/assets/images/king_official_poster.avif")),
      true,
    );
    assert.equal(
      fs.existsSync(path.join(ROOT, "src/assets/images/king_official_poster.jpg")),
      true,
    );
    assert.equal(
      fs.existsSync(path.join(ROOT, "src/assets/images/king_movie_poster_1797889933789.jpg")),
      false,
    );
  });

  it("validates IST preferred date and AM/PM show time helpers including midnight/noon edge cases", () => {
    // 2026-12-22T10:05:00Z === 2026-12-22 15:35 IST (3:35 PM)
    const nowUtc = new Date("2026-12-22T10:05:00.000Z");
    const ist = getCurrentIstDateTime(nowUtc);
    assert.equal(ist.date, "2026-12-22");
    assert.equal(ist.hour24, 15);
    assert.equal(ist.minute, 35);
    assert.equal(ist.time24, "15:35");

    // Midnight crossover: 2026-12-22T19:00:00Z === 2026-12-23 00:30 IST
    const istNextDay = getCurrentIstDateTime(new Date("2026-12-22T19:00:00.000Z"));
    assert.equal(istNextDay.date, "2026-12-23");
    assert.equal(istNextDay.hour24, 0);
    assert.equal(istNextDay.minute, 30);

    // 12-hour AM/PM conversion
    assert.equal(to24HourTime("12", "00", "AM"), "00:00:00");
    assert.equal(to24HourTime("12", "15", "AM"), "00:15:00");
    assert.equal(to24HourTime("12", "00", "PM"), "12:00:00");
    assert.equal(to24HourTime("12", "45", "PM"), "12:45:00");
    assert.equal(to24HourTime("07", "30", "PM"), "19:30:00");
    assert.equal(to24HourTime("09", "05", "AM"), "09:05:00");
    assert.equal(to24HourTime("13", "00", "PM"), null);
    assert.equal(to24HourTime("07", "60", "PM"), null);
    assert.equal(to24HourTime("", "30", "PM"), null);
    assert.equal(to24HourTime("07", "30", ""), null);

    assert.deepEqual(parse24HourTimeTo12Hour("00:15:00"), { hour12: "12", minute: "15", period: "AM" });
    assert.deepEqual(parse24HourTimeTo12Hour("12:00"), { hour12: "12", minute: "00", period: "PM" });
    assert.deepEqual(parse24HourTimeTo12Hour("19:30:00"), { hour12: "07", minute: "30", period: "PM" });

    assert.equal(isValidIsoDate("2026-12-25"), true);
    assert.equal(isValidIsoDate("2026-02-31"), false);
    assert.equal(isValidIsoDate("25-12-2026"), false);

    assert.equal(isPreferredDatePastInIst("2026-12-21", nowUtc), true);
    assert.equal(isPreferredDatePastInIst("2026-12-22", nowUtc), false);
    assert.equal(isPreferredDatePastInIst("2026-12-23", nowUtc), false);

    assert.equal(isPreferredShowTimePastInIst("2026-12-22", "15:34:00", nowUtc), true);
    assert.equal(isPreferredShowTimePastInIst("2026-12-22", "15:35:00", nowUtc), false);
    assert.equal(isPreferredShowTimePastInIst("2026-12-22", "15:36:00", nowUtc), false);
    assert.equal(isPreferredShowTimePastInIst("2026-12-23", "00:00:00", nowUtc), false);

    assert.equal(validatePreferredMovieSchedule("", "19:30:00", nowUtc).ok, false);
    assert.equal(validatePreferredMovieSchedule("2026-12-21", "19:30:00", nowUtc).ok, false);
    assert.equal(validatePreferredMovieSchedule("2026-12-22", "15:30:00", nowUtc).ok, false);
    assert.equal(validatePreferredMovieSchedule("2026-12-22", "", nowUtc).ok, false);
    assert.deepEqual(validatePreferredMovieSchedule("2026-12-22", "15:35:00", nowUtc), {
      ok: true,
      date: "2026-12-22",
      time24: "15:35:00",
    });
    assert.deepEqual(validatePreferredMovieSchedule("2026-12-25", "19:30:00", nowUtc), {
      ok: true,
      date: "2026-12-25",
      time24: "19:30:00",
    });
  });

  it("places Preferred Date and AM/PM Preferred Show Time below State and keeps them separate from confirmed ticket schedule", () => {
    const member = read("src/pages/user/FreeMovieTicket.tsx");
    const admin = read("src/pages/admin/MovieTicketRequests.tsx");
    const migration = read("db/migrations/20261222143500_movie_ticket_preferred_schedule.sql");

    // Placement: Preferred Date and Preferred Show Time appear strictly after the State select inside the form
    const stateIdx = member.indexOf("Select your state");
    const prefDateIdx = member.indexOf("Preferred Date");
    const prefTimeIdx = member.indexOf("Preferred Show Time");
    const submitIdx = member.indexOf("Submit request →");
    assert.ok(stateIdx > -1 && prefDateIdx > stateIdx && prefTimeIdx > prefDateIdx && submitIdx > prefTimeIdx);

    // Persisted separately from show_date / show_time
    assert.equal(member.includes("requested_show_date: schedule.date"), true);
    assert.equal(member.includes("requested_show_time: schedule.time24"), true);
    assert.equal(member.includes("validatePreferredMovieSchedule"), true);
    assert.equal(member.includes("min={istNow.date}"), true);
    assert.equal(member.includes("AM/PM"), true);
    assert.equal(member.includes("Asia/Kolkata"), true);
    assert.equal(/\bshow_date\s*:/.test(member), false);
    assert.equal(/\bshow_time\s*:/.test(member), false);

    // Member submitted details display both requested fields
    assert.equal(member.includes("latest.requested_show_date"), true);
    assert.equal(member.includes("latest.requested_show_time"), true);

    // Admin displays both requested fields separately from editable show_date/show_time
    assert.equal(admin.includes("Preferred Date:"), true);
    assert.equal(admin.includes("Preferred Show Time:"), true);
    assert.equal(admin.includes("r.requested_show_date"), true);
    assert.equal(admin.includes("r.requested_show_time"), true);
    assert.equal(admin.includes("separate from confirmed schedule"), true);
    assert.equal(admin.includes("draft(r.id,{requested_show_date"), false);
    assert.equal(admin.includes("draft(r.id,{requested_show_time"), false);

    // Backward-compatible migration: additive columns + BEFORE INSERT IST trigger only
    assert.equal(migration.includes("add column if not exists requested_show_date date"), true);
    assert.equal(migration.includes("add column if not exists requested_show_time time without time zone"), true);
    assert.equal(migration.includes("at time zone 'Asia/Kolkata'"), true);
    assert.equal(migration.includes("before insert on public.movie_ticket_requests"), true);
    assert.equal(migration.includes("before update"), false);
    assert.equal(migration.includes("alter table public.movie_ticket_requests drop"), false);
    assert.equal(migration.includes("event_date"), true);
    assert.equal(migration.includes("new.requested_show_date is null or new.requested_show_time is null"), true);
    assert.equal(migration.includes("PREFERRED_DATE_AND_TIME_REQUIRED"), true);
  });
});
