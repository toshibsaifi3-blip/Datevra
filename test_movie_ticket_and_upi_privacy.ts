import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import QRCode from "qrcode";
import {
  TICKET_REVEAL_DURATION_MS,
  buildTicketQrPayload,
  formatSeatLabel,
  formatTicketDate,
  formatTicketTime,
  getTicketGreetingFirstName,
  getTicketRevealStorageKey,
  hasSeenTicketReveal,
  hasVerifiableTicketQr,
  isTicketIssued,
  isValidTicketQrToken,
  markTicketRevealSeen,
  parseTicketQrPayload,
  sanitizeExternalTicketUrl,
  shouldAutoPlayTicketReveal,
  type MovieTicketRequestRecord,
  type StorageLike,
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

  it("enforces security invariants in migration 064_movie_ticket_digital_pass.sql", () => {
    const sql = read("db/migrations/064_movie_ticket_digital_pass.sql");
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

  it("wires KingMovieTicketCard, KingMovieTicketRevealOverlay portal, global host, FreeMovieTicket, and MovieTicketRequests cleanly", () => {
    const card = read("src/components/KingMovieTicketCard.tsx");
    const overlay = read("src/components/KingMovieTicketRevealOverlay.tsx");
    const host = read("src/components/KingMovieTicketCelebrationHost.tsx");
    const layout = read("src/components/layout.tsx");
    const member = read("src/pages/user/FreeMovieTicket.tsx");
    const admin = read("src/pages/admin/MovieTicketRequests.tsx");

    assert.equal(card.includes("king_movie_keyart_1797889951943.jpg"), true);
    assert.equal(card.includes("Ticket Confirmed!"), true);
    assert.equal(card.includes("E-Ticket"), true);
    assert.equal(card.includes("buildTicketQrPayload"), true);
    assert.equal(card.includes("QRCode.toDataURL"), true);
    assert.equal(card.includes("QR pending issuance"), true);
    assert.equal(card.includes("Replay reveal"), true);
    assert.equal(card.includes("overflow-hidden"), true);
    assert.equal(card.includes("style={{"), false);
    assert.equal(card.includes("ALEXEI VOLKOV"), false);
    assert.equal(card.includes("Hi Toshib"), false);
    assert.equal(card.includes("api.qrserver.com"), false);
    assert.equal(card.includes("noopener noreferrer"), true);

    assert.equal(overlay.includes("createPortal"), true);
    assert.equal(overlay.includes("document.body"), true);
    assert.equal(overlay.includes("z-[9999]"), true);
    assert.equal(overlay.includes("TICKET_REVEAL_DURATION_MS"), true);
    assert.equal(overlay.includes("useReducedMotion"), true);
    assert.equal(overlay.includes('role="dialog"'), true);
    assert.equal(overlay.includes("Skip"), true);
    assert.equal(overlay.includes("View My Ticket"), true);
    assert.equal(overlay.includes("Escape"), true);
    assert.equal(overlay.includes("[perspective:1400px]"), true);
    assert.equal(overlay.includes("rotateY: [-102, 7, 0]"), true);
    assert.equal(overlay.includes("KingMovieTicketFoilPass"), true);
    assert.equal(overlay.includes("style={{"), false);
    assert.equal(overlay.includes("Hi Toshib"), false);
    assert.equal(overlay.includes(".insert("), false);
    assert.equal(overlay.includes(".update("), false);

    assert.equal(host.includes("shouldAutoPlayTicketReveal"), true);
    assert.equal(host.includes("markTicketRevealSeen"), true);
    assert.equal(host.includes("postgres_changes"), true);
    assert.equal(host.includes("KING_TICKET_REVEAL_EVENT"), true);
    assert.equal(host.includes('navigate("/free-movie-ticket")'), true);
    assert.equal(host.includes(".insert("), false);
    assert.equal(host.includes(".update("), false);

    assert.equal(layout.includes("<KingMovieTicketCelebrationHost />"), true);

    assert.equal(member.includes("KingMovieTicketCard"), true);
    assert.equal(member.includes("triggerKingTicketReplay"), true);
    assert.equal(member.includes("onReplayReveal"), true);
    assert.equal(member.includes("postgres_changes"), true);
    assert.equal(member.includes("isTicketIssued(latest)"), true);
    assert.equal(member.includes('status==="approved"'), true);
    assert.equal(member.includes("pb-24"), true);

    assert.equal(admin.includes("admin_validate_movie_ticket"), true);
    assert.equal(admin.includes("admin_check_in_movie_ticket"), true);
    assert.equal(admin.includes("seat_count"), true);
    assert.equal(admin.includes("Ticket URL (optional)"), true);
    assert.equal(admin.includes("noopener noreferrer"), true);
  });

  it("plays reveal animation strictly once per newly issued ticket and never on refresh or unissued status", () => {
    const store = new Map<string, string>();
    const memoryStorage: StorageLike = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => { store.set(k, v); },
    };

    assert.ok(TICKET_REVEAL_DURATION_MS >= 5000 && TICKET_REVEAL_DURATION_MS <= 6000);
    assert.equal(getTicketGreetingFirstName("Aarav Sharma"), "Aarav");
    assert.equal(getTicketGreetingFirstName("   Meera  "), "Meera");
    assert.equal(getTicketGreetingFirstName(""), "there");

    const issued = makeTicket();
    const pending = makeTicket({ status: "pending" });
    const approvedOnly = makeTicket({ status: "approved" });
    const secondTicket = makeTicket({
      id: "req-2",
      ticket_reference: "KNG-2026-0099",
      ticket_qr_token: "DTVT-FEDCBA9876543210FEDCBA9876543210",
    });

    // Unissued requests must never auto-play
    assert.equal(shouldAutoPlayTicketReveal("user-1", pending, memoryStorage), false);
    assert.equal(shouldAutoPlayTicketReveal("user-1", approvedOnly, memoryStorage), false);

    // Newly issued ticket plays on first presentation
    assert.equal(shouldAutoPlayTicketReveal("user-1", issued, memoryStorage), true);
    assert.equal(markTicketRevealSeen("user-1", issued, memoryStorage, "2026-12-21T14:00:00Z"), true);
    assert.equal(hasSeenTicketReveal("user-1", issued, memoryStorage), true);

    // Page refresh or revisit must NOT replay
    assert.equal(shouldAutoPlayTicketReveal("user-1", issued, memoryStorage), false);

    // Another member or a brand-new issued ticket still receives its own reveal
    assert.equal(shouldAutoPlayTicketReveal("user-2", issued, memoryStorage), true);
    assert.equal(shouldAutoPlayTicketReveal("user-1", secondTicket, memoryStorage), true);
    assert.notEqual(
      getTicketRevealStorageKey("user-1", issued),
      getTicketRevealStorageKey("user-1", secondTicket),
    );
  });

  it("ships clean generated KING key art file and removes old poster with fake credits", () => {
    assert.equal(
      fs.existsSync(path.join(ROOT, "src/assets/images/king_movie_keyart_1797889951943.jpg")),
      true,
    );
    assert.equal(
      fs.existsSync(path.join(ROOT, "src/assets/images/king_movie_poster_1797889933789.jpg")),
      false,
    );
  });
});
