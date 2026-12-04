/**
 * Automated Reservation & Payment Confirmation System — Comprehensive Test Suite
 *
 * Covers all 12 required verification scenarios:
 *  1. Experience reservation successful payment → auto-confirmed ("Your reservation is confirmed.")
 *  2. Date Invitation reservation successful payment → auto-confirmed + invitee acceptance & Manage by Own preserved
 *  3. Exact Resend confirmation email template + HTML escaping
 *  4. Failed payment does NOT confirm reservation and supports safe retry without duplicates
 *  5. Pending payment does NOT prematurely confirm reservation
 *  6. Duplicate webhook delivery idempotency (Edge Function + DB RPC contracts)
 *  7. Duplicate payment verification callback idempotency (no duplicate bookings/reservations)
 *  8. Email delivery failure preserves CONFIRMED status & logs audit metadata
 *  9. Admin unified reservation & payment history (all 14 fields, search, filter, sort, ZERO manual approval)
 * 10. User reservation history displays confirmation status, payment status, reference, and timestamps
 * 11. Authorization & ownership checks (cross-user payment/reservation isolation + admin-only history)
 * 12. Security & schema invariants (zero direct date_bookings writes, phone privacy, Migration 047 checks)
 */

import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// Polyfill browser storage for mockDb in Node test runtime
const memStorage = new Map<string, string>();
(globalThis as unknown as Record<string, unknown>).window = {
  localStorage: {
    getItem: (k: string) => memStorage.get(k) ?? null,
    setItem: (k: string, v: string) => memStorage.set(k, v),
    removeItem: (k: string) => memStorage.delete(k),
    clear: () => memStorage.clear(),
  },
  sessionStorage: {
    getItem: (k: string) => memStorage.get(`s:${k}`) ?? null,
    setItem: (k: string, v: string) => memStorage.set(`s:${k}`, v),
    removeItem: (k: string) => memStorage.delete(`s:${k}`),
    clear: () => {},
  },
  dispatchEvent: () => true,
  addEventListener: () => {},
  removeEventListener: () => {},
};
(globalThis as unknown as Record<string, unknown>).localStorage = (
  globalThis as unknown as { window: { localStorage: Storage } }
).window.localStorage;

import * as mockDb from "./src/lib/mockDb";
import {
  buildReservationConfirmationEmail,
  buildUnifiedAdminReservations,
  filterAndSortAdminReservations,
  formatPaymentStatusLabel,
  formatReservationStatusLabel,
  RESERVATION_CONFIRMED_MESSAGE,
  RESERVATION_EMAIL_SUBJECT,
  resolveCafeReservationFee,
} from "./src/lib/reservationCheckout";

const ROOT = process.cwd();
function read(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function futureIsoDate(daysAhead = 10): string {
  const d = new Date(Date.now() + daysAhead * 86_400_000);
  return d.toISOString().slice(0, 10);
}

describe("Automated Reservation & Payment Confirmation System (All 12 Scenarios)", () => {
  beforeEach(() => {
    memStorage.clear();
    mockDb.resetDemo();
  });

  it("1. Experience reservation: successful payment auto-confirms with exact message and no manual approval", () => {
    const reg = mockDb.register({
      firstName: "Aarav",
      lastName: "Mehta",
      email: "aarav.exp@datevra.test",
      password: "Password123!",
      age: 29,
      gender: "man",
      interestedIn: "women",
      city: "Delhi",
    });
    assert.equal(reg.ok, true);
    if (!reg.ok) throw new Error(reg.error);
    const userId = reg.session.userId;

    const exps = mockDb.listExperiences();
    const cafes = mockDb.listCafes();
    assert.ok(exps.length > 0 && cafes.length > 0);
    const exp = exps[0];
    const cafe = cafes[0];

    // Step 2: Create server-authoritative order (starts pending, NOT confirmed)
    const order = mockDb.createExperienceOrder(userId, {
      experienceId: exp.id,
      slotDate: futureIsoDate(7),
      slotTime: "7:30 PM",
      cafeId: cafe.id,
      venue: `${cafe.name}, ${cafe.city}`,
      guestCount: 2,
      contactName: "Aarav Mehta",
      contactEmail: "aarav.exp@datevra.test",
      note: "Quiet corner table please",
    });

    assert.equal(order.status, "pending");
    assert.equal(order.amount, exp.priceFrom);
    assert.equal(mockDb.bookingsFor(userId).length, 0, "Booking must NOT exist before payment verification");

    // Step 4: Verify payment → auto-confirm immediately
    const verified = mockDb.verifyExperiencePayment(order.id, userId);
    assert.equal(verified.payment.status, "verified");
    assert.equal(verified.confirmationMessage, "Your reservation is confirmed.");
    assert.equal(verified.confirmationMessage, RESERVATION_CONFIRMED_MESSAGE);
    assert.equal(verified.reservationStatus, "CONFIRMED");
    assert.ok(verified.bookingId, "Confirmed booking ID must be created");
    assert.ok(verified.paymentReference, "Payment reference must be populated");
    assert.ok(verified.confirmedAt, "Confirmed timestamp must be recorded");

    const myBookings = mockDb.bookingsFor(userId);
    assert.equal(myBookings.length, 1);
    assert.equal(myBookings[0].paymentStatus, "paid");
    assert.equal(myBookings[0].paymentReference, verified.paymentReference);
    assert.ok(myBookings[0].confirmedAt);
    assert.equal(myBookings[0].contactEmail, "aarav.exp@datevra.test");
  });

  it("2. Date Invitation reservation: invitee acceptance + payment auto-confirms, Manage by Own preserved", () => {
    const senderReg = mockDb.register({
      firstName: "Rohan",
      lastName: "Kapoor",
      email: "rohan.inv@datevra.test",
      password: "Password123!",
      age: 30,
      gender: "man",
      interestedIn: "women",
      city: "Delhi",
    });
    const recipientReg = mockDb.register({
      firstName: "Meera",
      lastName: "Sharma",
      email: "meera.inv@datevra.test",
      password: "Password123!",
      age: 27,
      gender: "woman",
      interestedIn: "men",
      city: "Delhi",
    });
    assert.equal(senderReg.ok && recipientReg.ok, true);
    if (!senderReg.ok || !recipientReg.ok) throw new Error("registration failed");

    const senderId = senderReg.session.userId;
    const recipientId = recipientReg.session.userId;
    const cafe = mockDb.listCafes()[0];

    // Seed accepted member date invitations directly in demo store
    const raw = JSON.parse(memStorage.get("datevra-db-v1") || "{}");
    const inv1Id = "minv-test-reserve-1";
    const inv2Id = "minv-test-manage-own-2";
    const nowIso = new Date().toISOString();
    raw.memberDateInvitations = [
      {
        id: inv1Id,
        senderId,
        recipientId,
        message: "Would love to meet for coffee!",
        status: "accepted",
        arrangement: "undecided",
        createdAt: nowIso,
        respondedAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: inv2Id,
        senderId,
        recipientId,
        message: "Second invitation for manage by own",
        status: "accepted",
        arrangement: "undecided",
        createdAt: nowIso,
        respondedAt: nowIso,
        updatedAt: nowIso,
      },
    ];
    memStorage.set("datevra-db-v1", JSON.stringify(raw));
    mockDb.reloadDemoFromStorage();

    // Create Date Invitation reservation order
    const orderRes = mockDb.createDateInvitationReservationOrder(senderId, {
      invitationId: inv1Id,
      cafeId: cafe.id,
      reservationDate: futureIsoDate(8),
      preferredTime: "8:30 PM",
      guestCount: 2,
      specialRequests: "Window seats",
      contactName: "Rohan Kapoor",
      contactEmail: "rohan.inv@datevra.test",
    });

    assert.ok(orderRes.reservationId);
    assert.equal(orderRes.amountInr, resolveCafeReservationFee(cafe));
    const pendingRes = mockDb
      .adminListInvitationReservations("admin-1")
      .find((r) => r.id === orderRes.reservationId);
    assert.ok(pendingRes);
    assert.equal(pendingRes.status, "pending");
    assert.equal(pendingRes.paymentStatus, "pending");

    // Verify payment → automatically confirmed
    const verified = mockDb.verifyDateInvitationReservationPayment(orderRes.payment.id, senderId);
    assert.equal(verified.confirmationMessage, "Your reservation is confirmed.");
    assert.equal(verified.reservationStatus, "CONFIRMED");
    assert.ok(verified.confirmedAt);
    assert.ok(verified.paymentReference);
    const confirmedRes = mockDb
      .adminListInvitationReservations("admin-1")
      .find((r) => r.id === verified.reservationId);
    assert.ok(confirmedRes);
    assert.equal(confirmedRes.status, "confirmed");
    assert.equal(confirmedRes.paymentStatus, "paid");

    // Both participants notified
    const senderNotifs = mockDb.notificationsFor(senderId);
    const recipientNotifs = mockDb.notificationsFor(recipientId);
    assert.ok(senderNotifs.some((n) => n.title === "Your reservation is confirmed."));
    assert.ok(recipientNotifs.some((n) => n.title === "Your reservation is confirmed."));

    // Unaccepted invitation cannot be reserved
    const raw2 = JSON.parse(memStorage.get("datevra-db-v1") || "{}");
    raw2.memberDateInvitations.push({
      id: "minv-pending-only",
      senderId,
      recipientId,
      message: null,
      status: "pending",
      arrangement: "undecided",
      createdAt: nowIso,
      respondedAt: null,
      updatedAt: nowIso,
    });
    memStorage.set("datevra-db-v1", JSON.stringify(raw2));
    mockDb.reloadDemoFromStorage();
    assert.throws(
      () =>
        mockDb.createDateInvitationReservationOrder(senderId, {
          invitationId: "minv-pending-only",
          cafeId: cafe.id,
          reservationDate: futureIsoDate(9),
          preferredTime: "7:30 PM",
          guestCount: 2,
        }),
      /INVITATION_NOT_ACCEPTED/,
    );

    // Manage by Own remains preserved in UI & Edge Function / SQL
    const invSectionSrc = read("src/components/MemberDateInvitationsSection.tsx");
    assert.match(invSectionSrc, /MANAGE BY OWN/);
    assert.match(invSectionSrc, /chooseDateInvitationManageByOwn/);
  });

  it("3. Confirmation email template matches exact subject, body, details, sign-off, and escapes HTML", () => {
    const rendered = buildReservationConfirmationEmail({
      reservationId: "RES-2026-001",
      bookingName: "Premium Date <script>alert(1)</script>",
      venue: "Café Hot Stag, Delhi",
      date: "2026-12-20",
      time: "7:30 PM",
      participants: 2,
      amountInr: 3200,
      paymentReference: "pay_RzpLive998877",
      note: "Anniversary & candles",
    });

    assert.equal(rendered.subject, "Your Datevra Reservation Is Confirmed!");
    assert.equal(rendered.subject, RESERVATION_EMAIL_SUBJECT);

    // Required exact phrases in both HTML and plain text
    for (const phrase of [
      "Hello,",
      "Congratulations! Your reservation has been successfully confirmed.",
      "Your payment has been received, and your Datevra reservation is confirmed.",
      "Your Reservation Details:",
      "RES-2026-001",
      "2026-12-20",
      "7:30 PM",
      "2 participants",
      "₹3,200",
      "pay_RzpLive998877",
      "CONFIRMED",
      "Thank you for choosing Datevra.",
      "We look forward to making your experience special.",
      "Warm regards,",
      "Team Datevra",
    ]) {
      assert.ok(rendered.text.includes(phrase), `Plain text missing: ${phrase}`);
      assert.ok(rendered.html.includes(phrase), `HTML missing: ${phrase}`);
    }

    // HTML injection must be escaped
    assert.ok(!rendered.html.includes("<script>"), "Raw <script> tag must be escaped in email HTML");
    assert.ok(rendered.html.includes("&lt;script&gt;"));

    // Verify Supabase Edge Function email helper uses identical subject & Resend endpoint
    const edgeEmailSrc = read("supabase/functions/_shared/email.ts");
    assert.match(edgeEmailSrc, /Your Datevra Reservation Is Confirmed!/);
    assert.match(edgeEmailSrc, /Congratulations! Your reservation has been successfully confirmed\./);
    assert.match(edgeEmailSrc, /https:\/\/api\.resend\.com\/emails/);
    assert.match(edgeEmailSrc, /RESEND_API_KEY/);
  });

  it("4. Failed payment does NOT confirm reservation and preserves details for safe retry without duplicates", () => {
    const reg = mockDb.register({
      firstName: "Kabir",
      lastName: "Verma",
      email: "kabir.fail@datevra.test",
      password: "Password123!",
      age: 31,
      gender: "man",
      interestedIn: "women",
      city: "Delhi",
    });
    assert.equal(reg.ok, true);
    if (!reg.ok) throw new Error(reg.error);
    const userId = reg.session.userId;

    // Seed accepted invitation
    const raw = JSON.parse(memStorage.get("datevra-db-v1") || "{}");
    const invId = "minv-fail-retry-1";
    const nowIso = new Date().toISOString();
    raw.memberDateInvitations = [
      {
        id: invId,
        senderId: userId,
        recipientId: "u-meera",
        message: "Coffee?",
        status: "accepted",
        arrangement: "undecided",
        createdAt: nowIso,
        respondedAt: nowIso,
        updatedAt: nowIso,
      },
    ];
    memStorage.set("datevra-db-v1", JSON.stringify(raw));
    mockDb.reloadDemoFromStorage();

    const cafe = mockDb.listCafes()[0];
    const order1 = mockDb.createDateInvitationReservationOrder(userId, {
      invitationId: invId,
      cafeId: cafe.id,
      reservationDate: futureIsoDate(12),
      preferredTime: "6:30 PM",
      guestCount: 2,
      specialRequests: "Outdoor seating",
      contactEmail: "kabir.fail@datevra.test",
    });

    // Fail payment #1
    mockDb.failReservationPayment(order1.payment.id, userId, "Insufficient funds");
    const afterFail = mockDb.adminListInvitationReservations("admin-1");
    assert.equal(afterFail.length, 1);
    assert.equal(afterFail[0].status, "pending", "Failed payment must NOT confirm reservation");
    assert.equal(afterFail[0].paymentStatus, "failed");
    assert.equal(afterFail[0].confirmedAt, null);

    // Retry creates fresh order reusing the SAME reservation record (zero duplicates!)
    const order2 = mockDb.createDateInvitationReservationOrder(userId, {
      invitationId: invId,
      cafeId: cafe.id,
      reservationDate: futureIsoDate(12),
      preferredTime: "6:30 PM",
      guestCount: 2,
      specialRequests: "Outdoor seating",
      contactEmail: "kabir.fail@datevra.test",
    });
    assert.equal(order2.reservationId, order1.reservationId, "Retry must reuse existing reservation ID");
    assert.equal(mockDb.adminListInvitationReservations("admin-1").length, 1);

    // Complete retry payment → now confirmed
    const verified = mockDb.verifyDateInvitationReservationPayment(order2.payment.id, userId);
    assert.equal(verified.reservationStatus, "CONFIRMED");
    const afterRetry = mockDb.adminListInvitationReservations("admin-1");
    assert.equal(afterRetry.length, 1);
    assert.equal(afterRetry[0].status, "confirmed");
    assert.equal(afterRetry[0].paymentStatus, "paid");
  });

  it("5. Pending payment does NOT prematurely confirm either Experience or Date Invitation reservations", () => {
    const reg = mockDb.register({
      firstName: "Diya",
      lastName: "Nair",
      email: "diya.pending@datevra.test",
      password: "Password123!",
      age: 26,
      gender: "woman",
      interestedIn: "men",
      city: "Delhi",
    });
    assert.equal(reg.ok, true);
    if (!reg.ok) throw new Error(reg.error);
    const userId = reg.session.userId;

    const exp = mockDb.listExperiences()[0];
    const cafe = mockDb.listCafes()[0];

    const expOrder = mockDb.createExperienceOrder(userId, {
      experienceId: exp.id,
      slotDate: futureIsoDate(6),
      slotTime: "7:30 PM",
      cafeId: cafe.id,
      venue: cafe.name,
      guestCount: 1,
      contactEmail: "diya.pending@datevra.test",
    });
    assert.equal(expOrder.status, "pending");
    assert.equal(mockDb.bookingsFor(userId).length, 0);

    // Pending Date Invitation order stays status=pending, confirmedAt=null
    const raw = JSON.parse(memStorage.get("datevra-db-v1") || "{}");
    const nowIso = new Date().toISOString();
    raw.memberDateInvitations = [
      {
        id: "minv-pend-check",
        senderId: userId,
        recipientId: "u-aarav",
        message: null,
        status: "accepted",
        arrangement: "undecided",
        createdAt: nowIso,
        respondedAt: nowIso,
        updatedAt: nowIso,
      },
    ];
    memStorage.set("datevra-db-v1", JSON.stringify(raw));
    mockDb.reloadDemoFromStorage();

    const invOrder = mockDb.createDateInvitationReservationOrder(userId, {
      invitationId: "minv-pend-check",
      cafeId: cafe.id,
      reservationDate: futureIsoDate(6),
      preferredTime: "7:30 PM",
      guestCount: 2,
    });
    const pendingRec = mockDb
      .adminListInvitationReservations("admin-1")
      .find((r) => r.id === invOrder.reservationId);
    assert.ok(pendingRec);
    assert.equal(pendingRec.status, "pending");
    assert.equal(pendingRec.paymentStatus, "pending");
    assert.equal(pendingRec.confirmedAt, null);
  });

  it("6. Duplicate webhook delivery idempotency is enforced in Edge Functions and SQL RPCs", () => {
    const webhookSrc = read("supabase/functions/razorpay-webhook/index.ts");
    const migration047 = read("db/migrations/047_automated_reservation_payment_confirmation.sql");

    // Webhook verifies Razorpay signature & deduplicates via payment_webhook_events PK
    assert.match(webhookSrc, /verifyRazorpayWebhookSignature/);
    assert.match(webhookSrc, /from\("payment_webhook_events"\)\.insert/);
    assert.match(webhookSrc, /duplicate:\s*true/);
    assert.match(webhookSrc, /activateVerifiedInvitationReservationPayment/);
    assert.match(webhookSrc, /activateVerifiedExperiencePayment/);
    assert.match(webhookSrc, /markReservationPaymentFailed/);
    assert.match(webhookSrc, /!activated\.confirmation_email_sent_at/);

    // SQL RPCs lock payment row FOR UPDATE and return already_verified=true without duplicate bookings/emails
    assert.match(migration047, /service_activate_verified_experience_payment/);
    assert.match(migration047, /service_activate_verified_invitation_reservation_payment/);
    assert.match(migration047, /'already_verified',\s*true/);
    assert.match(migration047, /'confirmation_email_sent_at'/);
  });

  it("7. Duplicate payment verification callback is idempotent (zero duplicate bookings or reservations)", () => {
    const reg = mockDb.register({
      firstName: "Ishaan",
      lastName: "Roy",
      email: "ishaan.idem@datevra.test",
      password: "Password123!",
      age: 28,
      gender: "man",
      interestedIn: "women",
      city: "Delhi",
    });
    assert.equal(reg.ok, true);
    if (!reg.ok) throw new Error(reg.error);
    const userId = reg.session.userId;

    const exp = mockDb.listExperiences()[0];
    const cafe = mockDb.listCafes()[0];
    const order = mockDb.createExperienceOrder(userId, {
      experienceId: exp.id,
      slotDate: futureIsoDate(5),
      slotTime: "8:30 PM",
      cafeId: cafe.id,
      venue: cafe.name,
      guestCount: 2,
      contactEmail: "ishaan.idem@datevra.test",
    });

    const first = mockDb.verifyExperiencePayment(order.id, userId);
    const second = mockDb.verifyExperiencePayment(order.id, userId);

    assert.equal(first.bookingId, second.bookingId, "Second callback must return the exact same booking ID");
    assert.equal(mockDb.bookingsFor(userId).length, 1, "Duplicate callback must never create a second booking");
    assert.equal(second.confirmationMessage, RESERVATION_CONFIRMED_MESSAGE);
  });

  it("8. Email delivery failure never rolls back CONFIRMED status and records error audit metadata", () => {
    const verifySrc = read("supabase/functions/verify-payment/index.ts");
    const webhookSrc = read("supabase/functions/razorpay-webhook/index.ts");
    const migration047 = read("db/migrations/047_automated_reservation_payment_confirmation.sql");

    assert.match(verifySrc, /recordReservationEmailError/);
    assert.match(webhookSrc, /recordReservationEmailError/);
    assert.match(migration047, /service_record_reservation_email_error/);
    assert.match(migration047, /confirmation_email_error/);
    assert.match(migration047, /confirmation_email_sent_at IS NULL/);

    // Verify response still returns ok: true & exact message even if emailSent is false
    assert.match(verifySrc, /CONFIRMATION_MESSAGE\s*=\s*"Your reservation is confirmed\."/);
    assert.match(verifySrc, /confirmationMessage:\s*CONFIRMATION_MESSAGE/);
  });

  it("9. Admin unified reservation history includes all 14 fields, supports search/filter/sort, and has ZERO manual approval", () => {
    const reg = mockDb.register({
      firstName: "Neha",
      lastName: "Verma",
      email: "neha.adminhist@datevra.test",
      password: "Password123!",
      age: 27,
      gender: "woman",
      interestedIn: "men",
      city: "Delhi",
    });
    assert.equal(reg.ok, true);
    if (!reg.ok) throw new Error(reg.error);
    const userId = reg.session.userId;

    const exp = mockDb.listExperiences()[0];
    const cafe = mockDb.listCafes()[0];

    // Create + verify 1 Experience reservation
    const expOrder = mockDb.createExperienceOrder(userId, {
      experienceId: exp.id,
      slotDate: futureIsoDate(15),
      slotTime: "7:30 PM",
      cafeId: cafe.id,
      venue: cafe.name,
      guestCount: 2,
      contactName: "Neha Verma",
      contactEmail: "neha.adminhist@datevra.test",
      note: "Candlelight table",
    });
    const expVerified = mockDb.verifyExperiencePayment(expOrder.id, userId);

    // Create + verify 1 Date Invitation reservation
    const raw = JSON.parse(memStorage.get("datevra-db-v1") || "{}");
    const nowIso = new Date().toISOString();
    raw.memberDateInvitations = [
      {
        id: "minv-admin-hist-1",
        senderId: userId,
        recipientId: "u-aarav",
        message: "See you soon",
        status: "accepted",
        arrangement: "undecided",
        createdAt: nowIso,
        respondedAt: nowIso,
        updatedAt: nowIso,
      },
    ];
    memStorage.set("datevra-db-v1", JSON.stringify(raw));
    mockDb.reloadDemoFromStorage();

    const invOrder = mockDb.createDateInvitationReservationOrder(userId, {
      invitationId: "minv-admin-hist-1",
      cafeId: cafe.id,
      reservationDate: futureIsoDate(16),
      preferredTime: "9:30 PM",
      guestCount: 2,
      contactName: "Neha Verma",
      contactEmail: "neha.adminhist@datevra.test",
    });
    const invVerified = mockDb.verifyDateInvitationReservationPayment(invOrder.payment.id, userId);

    const unified = buildUnifiedAdminReservations({
      bookings: mockDb.allBookings(),
      invitationReservations: mockDb.adminListInvitationReservations("admin-1"),
      users: mockDb.allUsers(),
      experiences: mockDb.listExperiences(),
      cafes: mockDb.listCafes(),
      payments: mockDb.allPayments(),
    });

    const expRow = unified.find((r) => r.id === expVerified.bookingId);
    const invRow = unified.find((r) => r.id === invVerified.reservationId);
    assert.ok(expRow && invRow, "Both Experience and Date Invitation reservations must appear in unified history");

    // Verify all 14 required fields on both records
    for (const row of [expRow, invRow]) {
      assert.ok(row.id, "1. Reservation ID");
      assert.equal(row.userName, "Neha Verma", "2. User name");
      assert.equal(row.userEmail, "neha.adminhist@datevra.test", "3. User email");
      assert.ok(row.reservationTypeLabel, "4. Reservation type");
      assert.ok(row.detailsTitle && row.venue, "5. Experience/invitation details");
      assert.ok(row.bookingDate, "6. Booking date");
      assert.ok(row.bookingTime, "7. Booking time");
      assert.equal(row.participants, 2, "8. Number of participants");
      assert.ok(row.createdAt, "9. Creation date and time");
      assert.ok(row.paymentAmount > 0, "10. Payment amount");
      assert.ok(row.paymentReference, "11. Payment reference");
      assert.equal(row.paymentStatus, "paid", "12. Payment status");
      assert.equal(row.reservationStatus, "confirmed", "13. Reservation status");
      assert.ok(row.confirmedAt, "14. Confirmation timestamp");
    }

    // Search, Filter, Sort checks
    assert.equal(
      filterAndSortAdminReservations(unified, {
        search: expVerified.paymentReference,
      }).length,
      1,
    );
    assert.ok(
      filterAndSortAdminReservations(unified, { typeFilter: "date_invitation" }).every(
        (r) => r.reservationType === "date_invitation",
      ),
    );
    assert.ok(
      filterAndSortAdminReservations(unified, { paymentStatus: "paid" }).every(
        (r) => r.paymentStatus === "paid",
      ),
    );

    // Manual admin approval MUST be disabled in both UI and backend/DB
    assert.throws(
      () => mockDb.adminUpdateInvitationReservationStatus(invRow.id, "approved", "admin-1"),
      /MANUAL_APPROVAL_DISABLED/,
    );

    const adminBookingsSrc = read("src/pages/admin/Bookings.tsx");
    assert.ok(!adminBookingsSrc.includes("adminUpdateInvitationReservationStatus"));
    assert.ok(!adminBookingsSrc.includes("Update status"));
    assert.ok(!adminBookingsSrc.includes("Approve"));

    const adminAppsSrc = read("src/pages/admin/Applications.tsx");
    assert.ok(!adminAppsSrc.includes("Confirm booking"));
    assert.ok(!adminAppsSrc.includes("Proceed to Booking"));
    assert.ok(!adminAppsSrc.includes("Mark Under Review"));
    assert.ok(!adminAppsSrc.includes("Mark Eligible"));
    assert.ok(!adminAppsSrc.includes("Decline Application"));
  });

  it("10. User reservation history displays confirmed status, payment status, reference, and timestamps", () => {
    assert.equal(formatPaymentStatusLabel("paid"), "Payment Successful");
    assert.equal(formatPaymentStatusLabel("pending"), "Payment Pending");
    assert.equal(formatPaymentStatusLabel("failed"), "Payment Failed");
    assert.equal(formatPaymentStatusLabel("refunded"), "Refunded");

    assert.equal(formatReservationStatusLabel("confirmed"), "Confirmed");
    assert.equal(formatReservationStatusLabel("pending"), "Payment Pending");
    assert.equal(formatReservationStatusLabel("cancelled"), "Cancelled");

    const userBookingsSrc = read("src/pages/user/Bookings.tsx");
    assert.match(userBookingsSrc, /formatReservationStatusLabel/);
    assert.match(userBookingsSrc, /formatPaymentStatusLabel/);
    assert.match(userBookingsSrc, /booking\.paymentReference/);
    assert.match(userBookingsSrc, /booking\.confirmedAt/);
    assert.match(userBookingsSrc, /Confirmation email sent/);

    const paymentPageSrc = read("src/pages/user/ReservationPayment.tsx");
    assert.match(paymentPageSrc, /RESERVATION_CONFIRMED_MESSAGE/);
    assert.match(paymentPageSrc, /Retry Payment/);
  });

  it("11. Authorization & ownership checks block cross-user payment verification and non-admin history access", () => {
    const u1 = mockDb.register({
      firstName: "Arjun",
      lastName: "Sen",
      email: "arjun.auth@datevra.test",
      password: "Password123!",
      age: 29,
      gender: "man",
      interestedIn: "women",
      city: "Delhi",
    });
    const u2 = mockDb.register({
      firstName: "Riya",
      lastName: "Bose",
      email: "riya.auth@datevra.test",
      password: "Password123!",
      age: 26,
      gender: "woman",
      interestedIn: "men",
      city: "Delhi",
    });
    assert.equal(u1.ok && u2.ok, true);
    if (!u1.ok || !u2.ok) throw new Error("registration failed");

    const exp = mockDb.listExperiences()[0];
    const cafe = mockDb.listCafes()[0];
    const order = mockDb.createExperienceOrder(u1.session.userId, {
      experienceId: exp.id,
      slotDate: futureIsoDate(11),
      slotTime: "7:30 PM",
      cafeId: cafe.id,
      venue: cafe.name,
      guestCount: 1,
    });

    // User 2 cannot verify or fail User 1's payment
    assert.throws(
      () => mockDb.verifyExperiencePayment(order.id, u2.session.userId),
      /not found|PERMISSION_DENIED/i,
    );
    assert.throws(
      () => mockDb.failReservationPayment(order.id, u2.session.userId, "Tamper attempt"),
      /not found|PERMISSION_DENIED/i,
    );

    // Non-admin cannot list all Date Invitation reservations
    assert.throws(
      () => mockDb.adminListInvitationReservations(u1.session.userId),
      /PERMISSION_DENIED/,
    );
  });

  it("12. Security & schema invariants: zero direct date_bookings writes, phone privacy, and Migration 047 completeness", () => {
    const filesToCheck = [
      "src/pages/user/ReservationPayment.tsx",
      "src/pages/public/ExperiencesPublic.tsx",
      "src/components/MemberDateInvitationsSection.tsx",
      "src/pages/user/Bookings.tsx",
      "src/pages/admin/Bookings.tsx",
      "src/pages/admin/Applications.tsx",
      "src/lib/reservationCheckout.ts",
      "src/lib/supabase/db.ts",
    ];
    for (const rel of filesToCheck) {
      const content = read(rel);
      assert.ok(
        !/\.from\(\s*["']date_bookings["']\s*\)\s*\.\s*(insert|update|upsert|delete)\s*\(/.test(content),
        `Direct date_bookings write forbidden in ${rel}`,
      );
    }

    // Phone privacy: zero phone leaks in member reservation UI
    for (const rel of [
      "src/pages/user/ReservationPayment.tsx",
      "src/pages/public/ExperiencesPublic.tsx",
      "src/components/MemberDateInvitationsSection.tsx",
      "src/pages/user/Bookings.tsx",
    ]) {
      const content = read(rel);
      assert.ok(!/\.phone\b|phoneDigits|Phone number/i.test(content), `Phone leak found in ${rel}`);
    }

    // Migration 047 security & structural checks
    const mig047 = read("db/migrations/047_automated_reservation_payment_confirmation.sql");
    assert.match(mig047, /ADD COLUMN IF NOT EXISTS reservation_fee/);
    assert.match(mig047, /'date_invitation_reservation'/);
    assert.match(mig047, /REVOKE ALL ON FUNCTION public\.service_activate_verified_invitation_reservation_payment/);
    assert.match(mig047, /GRANT EXECUTE ON FUNCTION public\.service_activate_verified_invitation_reservation_payment\([^)]+\) TO service_role/);
    assert.match(mig047, /MANUAL_APPROVAL_DISABLED/);
    assert.match(mig047, /service_reconcile_refunded_payment/);
    assert.match(mig047, /REVOKE ALL ON TABLE public\.date_invitation_reservations FROM PUBLIC, anon, authenticated/);
    assert.match(mig047, /GRANT SELECT ON TABLE public\.date_invitation_reservations TO authenticated/);

    // App route registered
    const appSrc = read("src/App.tsx");
    assert.match(appSrc, /path="reservation-payment"/);
  });
});
