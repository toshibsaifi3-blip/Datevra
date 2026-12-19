import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// tsx executes JSX using classic React.createElement unless global React is bound
(globalThis as unknown as { React: typeof React }).React = React;

// Minimal in-memory localStorage shim for Node test execution
if (typeof (globalThis as { localStorage?: Storage }).localStorage === "undefined") {
  const store = new Map<string, string>();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(k: string) {
      return store.has(k) ? store.get(k)! : null;
    },
    key(i: number) {
      return Array.from(store.keys())[i] ?? null;
    },
    removeItem(k: string) {
      store.delete(k);
    },
    setItem(k: string, v: string) {
      store.set(k, String(v));
    },
  };
}

import { PLANS } from "./src/data/seed";
import {
  PLAN_ENTITLEMENTS,
  SIGNATURE_MONTHLY_DATE_INVITATION_LIMIT,
  SUBSCRIPTION_COMPARISON_ROWS,
  computeBillingPeriodWindow,
  derivePublicMemberCode,
} from "./src/lib/subscriptionPlans";
import { SubscriptionComparisonTable } from "./src/components/SubscriptionComparisonTable";
import { mapPlan } from "./src/lib/supabase/mappers";
import * as mockDb from "./src/lib/mockDb";

function resetState() {
  mockDb.resetDemo();
}

function futureDateIso(daysAhead = 5): string {
  const d = new Date(Date.now() + daysAhead * 86_400_000);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// PART 1 — COMPLETE SUBSCRIPTION PLANS & COMPARISON TABLE
// ---------------------------------------------------------------------------

test("Part 1.1: Exact subscription tiers, prices (₹499/₹799/₹1,199), taglines, descriptions, and features", () => {
  assert.equal(PLANS.length, 3);

  const [select, signature, prive] = PLANS;

  // Select — ₹499/month
  assert.equal(select.id, "connect");
  assert.equal(select.name, "Select");
  assert.equal(select.price, 499);
  assert.equal(select.tagline, "Begin with intention.");
  assert.equal(select.description, "For people who want a better dating experience.");
  assert.deepEqual(select.features, [
    "Premium membership badge",
    "Priority profile visibility",
    "5 Daily Super Likes",
    "3 Profile Boosts per month",
    "Advanced age and distance filters",
    "See who liked your profile",
    "Unlimited profile discovery",
    "Rewind your last 5 skipped profiles",
    "Verified profile preference",
    "Premium profile themes",
  ]);

  // Signature — ₹799/month
  assert.equal(signature.id, "plus");
  assert.equal(signature.name, "Signature");
  assert.equal(signature.price, 799);
  assert.equal(signature.tagline, "Be discovered, beautifully.");
  assert.equal(signature.description, "For people who want to make meaningful connections.");
  assert.deepEqual(signature.features, [
    "Everything in Select, plus:",
    "10 Daily Super Likes",
    "6 Profile Boosts per month",
    "Priority discovery placement",
    "Advanced compatibility filters",
    "See who viewed your profile",
    "Read receipts for your messages",
    "Unlimited profile rewinds",
    "Incognito browsing mode",
    "Exclusive profile customization",
    "Voice introduction on your profile",
    "Priority customer support",
  ]);

  // Privé — ₹1,199/month (NEVER ₹1,499)
  assert.equal(prive.id, "elite");
  assert.equal(prive.name, "Privé");
  assert.equal(prive.price, 1199);
  assert.equal(prive.tagline, "The Datevra signature.");
  assert.equal(prive.description, "For those who appreciate something beyond ordinary dating.");
  assert.deepEqual(prive.features, [
    "Everything in Signature, plus:",
    "15 Daily Super Likes",
    "12 Profile Boosts per month",
    "Highest discovery priority",
    "Exclusive Privé membership badge",
    "Advanced compatibility insights",
    "Private browsing experience",
    "Unlimited profile customization",
    "Exclusive profile spotlight",
    "Personalised dating recommendations",
    "Priority assistance from the Datevra team",
    "Monthly curated introductions (mutual interest required)",
    "Early access to new Datevra features",
    "Invitations to selected Privé experiences and events",
  ]);

  // Entitlements align with exact plan pricing and Date Invitation quotas
  assert.equal(PLAN_ENTITLEMENTS.free.dateInvitationsPerPeriod, 0);
  assert.equal(PLAN_ENTITLEMENTS.connect.dateInvitationsPerPeriod, 0);
  assert.equal(PLAN_ENTITLEMENTS.plus.dateInvitationsPerPeriod, 50);
  assert.equal(PLAN_ENTITLEMENTS.elite.dateInvitationsPerPeriod, null);

  // Legacy DB row enrichment via mapPlan never surfaces outdated ₹1,499
  const enrichedPrive = mapPlan({ id: "elite", name: "Privé", price: 1499, tagline: "old", features: [] });
  assert.equal(enrichedPrive.price, 1199);
  assert.equal(enrichedPrive.tagline, "The Datevra signature.");
  assert.equal(enrichedPrive.description, "For those who appreciate something beyond ordinary dating.");
  assert.equal(enrichedPrive.features.length, 14);
});

test("Part 1.2: SubscriptionComparisonTable renders itemized GST pricing and all plan benefits", () => {
  assert.equal(SUBSCRIPTION_COMPARISON_ROWS.length, 13);

  const html = renderToStaticMarkup(React.createElement(SubscriptionComparisonTable));
  assert.match(html, /Plan price \(excl\. GST\)/);
  assert.match(html, /GST \(18%\)/);
  assert.match(html, /Total payable \(incl\. GST\)/);
  assert.match(html, /₹499/);
  assert.match(html, /₹799/);
  assert.match(html, /₹1,199/);
  assert.match(html, /₹588\.82/);
  assert.match(html, /₹942\.82/);
  assert.match(html, /₹1,414\.82/);
  assert.doesNotMatch(html, /1,499|1499/);
  assert.match(html, /Premium Badge/);
  assert.match(html, /Exclusive/);
  assert.match(html, /Daily Super Likes/);
  assert.match(html, /Monthly Profile Boosts/);
  assert.match(html, /Advanced Filters/);
  assert.match(html, /See Who Liked You/);
  assert.match(html, /See Profile Visitors/);
  assert.match(html, /Read Receipts/);
  assert.match(html, /Incognito Mode/);
  assert.match(html, /Voice Introduction/);
  assert.match(html, /Compatibility Insights/);
  assert.match(html, /Basic/);
  assert.match(html, /Advanced/);
  assert.match(html, /Curated Introductions/);
  assert.match(html, /Profile Makeover/);
  assert.match(html, /Privé Concierge/);
  assert.match(html, /50 invitations per billing period/);
  assert.match(html, /Unlimited invitations/);
});

// ---------------------------------------------------------------------------
// PART 2 — INSTAGRAM-STYLE SEARCH
// ---------------------------------------------------------------------------

test("Part 2: Search returns ZERO members on empty query, matches name & public member code digits, excludes self/blocked/private fields", () => {
  resetState();

  // Empty & whitespace queries return 0 results (no random or suggested profiles)
  assert.deepEqual(mockDb.searchMembersForDateInvitation("u-aarav", ""), []);
  assert.deepEqual(mockDb.searchMembersForDateInvitation("u-aarav", "   "), []);

  // Name search returns matching members excluding caller
  const meeraResults = mockDb.searchMembersForDateInvitation("u-aarav", "Mee");
  assert.equal(meeraResults.length, 1);
  assert.equal(meeraResults[0].id, "u-meera");
  assert.equal(meeraResults[0].firstName, "Meera");
  assert.equal(meeraResults[0].plan, "elite");

  // Caller is NEVER returned in their own search
  const selfResults = mockDb.searchMembersForDateInvitation("u-aarav", "Aarav");
  assert.equal(selfResults.some((r) => r.id === "u-aarav"), false);

  // Private fields (email, phone, planExpiresAt) are NEVER present on search results
  const rawKeys = Object.keys(meeraResults[0]);
  assert.equal(rawKeys.includes("email"), false);
  assert.equal(rawKeys.includes("phone"), false);
  assert.equal(rawKeys.includes("planExpiresAt"), false);

  // Search by matching digits in public member code
  const meeraCode = derivePublicMemberCode("u-meera");
  const meeraDigits = meeraCode.replace(/[^0-9]/g, "").slice(1, 5);
  const digitResults = mockDb.searchMembersForDateInvitation("u-aarav", meeraDigits);
  assert.ok(
    digitResults.some((r) => r.id === "u-meera"),
    `Expected digit query "${meeraDigits}" to match Meera (${meeraCode})`,
  );

  // Non-matching query returns empty list
  assert.deepEqual(mockDb.searchMembersForDateInvitation("u-aarav", "ZZZ-NO-MATCH-999"), []);

  // Blocked users (bidirectional) are excluded from search
  mockDb.blockUser("u-aarav", "u-meera");
  assert.equal(
    mockDb.searchMembersForDateInvitation("u-aarav", "Meera").length,
    0,
    "Blocked target must not appear in blocker's search",
  );
  assert.equal(
    mockDb.searchMembersForDateInvitation("u-meera", "Aarav").length,
    0,
    "Blocker must not appear in blocked user's search",
  );
});

// ---------------------------------------------------------------------------
// PART 3 — MEMBERSHIP RESTRICTIONS, 50-CAP QUOTA & BILLING CYCLE RESET
// ---------------------------------------------------------------------------

test("Part 3.1: Free, Select, expired, and cancelled memberships CANNOT send Date Invitations", () => {
  resetState();

  // Free user (u-vivaan has no active subscription)
  const freeAllowance = mockDb.getMyDateInvitationAllowance("u-vivaan");
  assert.equal(freeAllowance.eligible, false);
  assert.equal(freeAllowance.reason, "MEMBERSHIP_REQUIRED");
  assert.throws(
    () => mockDb.sendMemberDateInvitation("u-vivaan", "u-meera"),
    /MEMBERSHIP_REQUIRED/,
  );

  // Cancelled Signature user (u-anaya has a cancelled 'plus' subscription in seed)
  const cancelledAllowance = mockDb.getMyDateInvitationAllowance("u-anaya");
  assert.equal(cancelledAllowance.eligible, false);
  assert.equal(cancelledAllowance.reason, "MEMBERSHIP_REQUIRED");
  assert.throws(
    () => mockDb.sendMemberDateInvitation("u-anaya", "u-meera"),
    /MEMBERSHIP_REQUIRED/,
  );

  // Expired Select user (u-kabir has expired 'connect' in seed) -> blocked
  assert.throws(
    () => mockDb.sendMemberDateInvitation("u-kabir", "u-meera"),
    /MEMBERSHIP_REQUIRED/,
  );

  // Active Select (connect) user -> explicitly rejected with SELECT_NOT_ELIGIBLE
  const selectPass = mockDb.createMembershipPass(
    { planId: "connect", durationDays: 30, issuedToUserId: "u-vivaan" },
    "admin-1",
  );
  const redeemed = mockDb.redeemMembershipPass(selectPass.code, "u-vivaan");
  assert.equal(redeemed.success, true);

  const selectAllowance = mockDb.getMyDateInvitationAllowance("u-vivaan");
  assert.equal(selectAllowance.planId, "connect");
  assert.equal(selectAllowance.eligible, false);
  assert.equal(selectAllowance.reason, "SELECT_NOT_ELIGIBLE");
  assert.throws(
    () => mockDb.sendMemberDateInvitation("u-vivaan", "u-meera"),
    /SELECT_NOT_ELIGIBLE/,
  );
});

test("Part 3.2: Signature user capped strictly at 50 invitations per billing period, 51st blocked, failed calls never consume quota, next cycle resets", () => {
  resetState();

  // u-aarav has an active Signature ('plus') subscription in seed
  const initialAllowance = mockDb.getMyDateInvitationAllowance("u-aarav");
  assert.equal(initialAllowance.planId, "plus");
  assert.equal(initialAllowance.eligible, true);
  assert.equal(initialAllowance.quotaLimit, SIGNATURE_MONTHLY_DATE_INVITATION_LIMIT);
  assert.equal(initialAllowance.usedCount, 0);
  assert.equal(initialAllowance.remainingCount, 50);
  assert.equal(initialAllowance.unlimited, false);

  // Failed attempts (self, non-existent, blocked) must NOT consume quota
  assert.throws(() => mockDb.sendMemberDateInvitation("u-aarav", "u-aarav"), /SELF_INVITATION_NOT_ALLOWED/);
  assert.throws(() => mockDb.sendMemberDateInvitation("u-aarav", "u-does-not-exist"), /RECIPIENT_NOT_FOUND/);
  assert.equal(mockDb.getMyDateInvitationAllowance("u-aarav").usedCount, 0);

  // Send 50 valid invitations (recipient declines between invites so duplicate-pending guard stays clean)
  for (let i = 1; i <= 50; i++) {
    const inv = mockDb.sendMemberDateInvitation("u-aarav", "u-meera", `Hello #${i}`);
    assert.equal(inv.status, "pending");

    // Duplicate pending invitation while pending is blocked and does not consume quota
    if (i === 1) {
      assert.throws(
        () => mockDb.sendMemberDateInvitation("u-aarav", "u-meera"),
        /DUPLICATE_PENDING_INVITATION/,
      );
      assert.equal(mockDb.getMyDateInvitationAllowance("u-aarav").usedCount, 1);
    }

    mockDb.respondToMemberDateInvitation(inv.id, "u-meera", false);
  }

  const exhaustedAllowance = mockDb.getMyDateInvitationAllowance("u-aarav");
  assert.equal(exhaustedAllowance.usedCount, 50);
  assert.equal(exhaustedAllowance.remainingCount, 0);

  // 51st invitation MUST be rejected
  assert.throws(
    () => mockDb.sendMemberDateInvitation("u-aarav", "u-meera", "Attempt #51"),
    /INVITATION_QUOTA_EXCEEDED/,
  );

  // Extend Aarav's subscription by 45 days and advance clock into next 30-day billing cycle -> quota resets to 50!
  const aaravSub = mockDb.activeSubscription("u-aarav");
  assert.ok(aaravSub);
  mockDb.extendSubscription(aaravSub.id, 45, "admin-1", "Renewal cycle test");

  const nextCycleNowMs = Date.parse(exhaustedAllowance.billingPeriodEnd!) + 60_000;
  const resetAllowance = mockDb.getMyDateInvitationAllowance("u-aarav", nextCycleNowMs);
  assert.equal(resetAllowance.eligible, true);
  assert.equal(resetAllowance.usedCount, 0);
  assert.equal(resetAllowance.remainingCount, 50);

  const cycle2Invite = mockDb.sendMemberDateInvitation(
    "u-aarav",
    "u-meera",
    "New billing cycle!",
    nextCycleNowMs,
  );
  assert.equal(cycle2Invite.status, "pending");
  assert.equal(mockDb.getMyDateInvitationAllowance("u-aarav", nextCycleNowMs).remainingCount, 49);
});

test("Part 3.3: Privé user has unlimited Date Invitations (> 50 succeeds without cap)", () => {
  resetState();

  // u-meera has active Privé ('elite') subscription in seed
  const allowance = mockDb.getMyDateInvitationAllowance("u-meera");
  assert.equal(allowance.planId, "elite");
  assert.equal(allowance.eligible, true);
  assert.equal(allowance.unlimited, true);
  assert.equal(allowance.quotaLimit, null);
  assert.equal(allowance.remainingCount, null);

  for (let i = 1; i <= 55; i++) {
    const inv = mockDb.sendMemberDateInvitation("u-meera", "u-aarav", `Privé #${i}`);
    mockDb.respondToMemberDateInvitation(inv.id, "u-aarav", false);
  }

  const after55 = mockDb.getMyDateInvitationAllowance("u-meera");
  assert.equal(after55.usedCount, 55);
  assert.equal(after55.unlimited, true);
  assert.equal(after55.remainingCount, null);
});

// ---------------------------------------------------------------------------
// PARTS 4, 5 & 6 — ACCEPT/DECLINE, RESERVATIONS, ADMIN REVIEW, MANAGE BY OWN, NOTIFICATIONS
// ---------------------------------------------------------------------------

test("Parts 4–6.1: Full Accept -> Make a Reservation (real cafe, pending status) -> Admin review -> Persistent notifications", () => {
  resetState();

  const realCafes = mockDb.listCafes();
  assert.ok(realCafes.length > 0, "Real seeded cafes must exist");
  const targetCafe = realCafes[0];

  // 1. Send invitation (Aarav -> Meera)
  const sent = mockDb.sendMemberDateInvitation("u-aarav", "u-meera", "Coffee this weekend?");
  assert.equal(sent.status, "pending");
  assert.equal(sent.arrangement, "undecided");

  // Recipient received persistent notification
  const meeraNotifs1 = mockDb.notificationsFor("u-meera");
  assert.ok(
    meeraNotifs1.some(
      (n) => n.kind === "date_invitation" && n.link === `/bookings?memberInvite=${sent.id}`,
    ),
    "Recipient must receive persistent notification linking to the Date Invitation",
  );

  // Non-recipient cannot respond
  assert.throws(
    () => mockDb.respondToMemberDateInvitation(sent.id, "u-aarav", true),
    /PERMISSION_DENIED/,
  );

  // Cannot submit reservation before acceptance
  assert.throws(
    () =>
      mockDb.submitDateInvitationReservation(
        {
          invitationId: sent.id,
          cafeId: targetCafe.id,
          reservationDate: futureDateIso(4),
          preferredTime: "7:30 PM",
          guestCount: 2,
        },
        "u-aarav",
      ),
    /INVITATION_NOT_ACCEPTED/,
  );

  // 2. Recipient accepts
  const accepted = mockDb.respondToMemberDateInvitation(sent.id, "u-meera", true);
  assert.equal(accepted.status, "accepted");
  assert.equal(accepted.arrangement, "undecided");
  assert.equal(accepted.reservation, null);

  // Repeated accept or conflicting decline blocked
  assert.throws(
    () => mockDb.respondToMemberDateInvitation(sent.id, "u-meera", true),
    /ALREADY_RESPONDED/,
  );
  assert.throws(
    () => mockDb.respondToMemberDateInvitation(sent.id, "u-meera", false),
    /ALREADY_RESPONDED/,
  );

  // Sender notified persistently
  const aaravNotifs1 = mockDb.notificationsFor("u-aarav");
  assert.ok(
    aaravNotifs1.some(
      (n) => n.kind === "date_invitation" && n.title.includes("accepted"),
    ),
    "Sender must receive persistent acceptance notification",
  );

  // 3. Reservation validation checks (fake cafe, past date, invalid date, bad guest count)
  assert.throws(
    () =>
      mockDb.submitDateInvitationReservation(
        {
          invitationId: sent.id,
          cafeId: "fake-cafe-999",
          reservationDate: futureDateIso(4),
          preferredTime: "7:30 PM",
          guestCount: 2,
        },
        "u-meera",
      ),
    /CAFE_NOT_FOUND/,
  );
  assert.throws(
    () =>
      mockDb.submitDateInvitationReservation(
        {
          invitationId: sent.id,
          cafeId: targetCafe.id,
          reservationDate: "2020-01-01",
          preferredTime: "7:30 PM",
          guestCount: 2,
        },
        "u-meera",
      ),
    /INVALID_DATE/,
  );
  assert.throws(
    () =>
      mockDb.submitDateInvitationReservation(
        {
          invitationId: sent.id,
          cafeId: targetCafe.id,
          reservationDate: "2027-02-31",
          preferredTime: "7:30 PM",
          guestCount: 2,
        },
        "u-meera",
      ),
    /INVALID_DATE/,
  );
  assert.throws(
    () =>
      mockDb.submitDateInvitationReservation(
        {
          invitationId: sent.id,
          cafeId: targetCafe.id,
          reservationDate: futureDateIso(4),
          preferredTime: "7:30 PM",
          guestCount: 0,
        },
        "u-meera",
      ),
    /INVALID_GUEST_COUNT/,
  );

  // 4. Valid reservation request saves as "pending" (NEVER "confirmed")
  const res = mockDb.submitDateInvitationReservation(
    {
      invitationId: sent.id,
      cafeId: targetCafe.id,
      reservationDate: futureDateIso(4),
      preferredTime: "7:30 PM",
      guestCount: 2,
      specialRequests: "Quiet corner table please",
    },
    "u-meera",
  );
  assert.equal(res.status, "pending", "Initial reservation status must be 'pending', never confirmed");
  assert.equal(res.cafeId, targetCafe.id);
  assert.equal(res.cafeName, targetCafe.name);
  assert.equal(res.guestCount, 2);
  assert.equal(res.specialRequests, "Quiet corner table please");

  // Duplicate reservation submission for same invitation is blocked
  assert.throws(
    () =>
      mockDb.submitDateInvitationReservation(
        {
          invitationId: sent.id,
          cafeId: targetCafe.id,
          reservationDate: futureDateIso(5),
          preferredTime: "8:30 PM",
          guestCount: 2,
        },
        "u-aarav",
      ),
    /RESERVATION_ALREADY_EXISTS/,
  );

  // Manage by Own blocked after reservation exists
  assert.throws(
    () => mockDb.chooseDateInvitationManageByOwn(sent.id, "u-aarav"),
    /RESERVATION_ALREADY_EXISTS/,
  );

  // Both participants received reservation submission notification
  assert.ok(
    mockDb.notificationsFor("u-aarav").some((n) => n.kind === "booking" && n.title.includes(targetCafe.name)),
  );
  assert.ok(
    mockDb.notificationsFor("u-meera").some((n) => n.kind === "booking" && n.title.includes(targetCafe.name)),
  );

  // 5. Ordinary members CANNOT access admin reservation endpoints
  assert.throws(() => mockDb.adminListInvitationReservations("u-aarav"), /PERMISSION_DENIED/);
  assert.throws(
    () => mockDb.adminUpdateInvitationReservationStatus(res.id, "confirmed", "u-aarav"),
    /PERMISSION_DENIED/,
  );

  // 6. Authorized admin views & updates reservation status with notifications + audit log
  const adminList = mockDb.adminListInvitationReservations("admin-1");
  assert.equal(adminList.length, 1);
  assert.equal(adminList[0].id, res.id);
  assert.equal(adminList[0].senderName, "Aarav");
  assert.equal(adminList[0].recipientName, "Meera");

  const notifCountBefore = mockDb.notificationsFor("u-aarav").length;
  const approved = mockDb.adminUpdateInvitationReservationStatus(
    res.id,
    "confirmed",
    "admin-1",
    "Table #4 reserved under Datevra",
  );
  assert.equal(approved.status, "confirmed");
  assert.equal(approved.adminNote, "Table #4 reserved under Datevra");
  assert.equal(mockDb.notificationsFor("u-aarav").length, notifCountBefore + 1);
  assert.ok(
    mockDb.notificationsFor("u-meera").some(
      (n) => n.kind === "booking" && n.title.includes("Confirmed") && n.body.includes("Table #4"),
    ),
  );

  // Re-saving same status does NOT emit duplicate notification
  const countAfterConfirm = mockDb.notificationsFor("u-aarav").length;
  mockDb.adminUpdateInvitationReservationStatus(res.id, "confirmed", "admin-1", "Updated note only");
  assert.equal(mockDb.notificationsFor("u-aarav").length, countAfterConfirm);

  // Activity log recorded
  assert.ok(
    mockDb.listActivity().some((a) => a.action === "invitation_reservation.status" && a.detail.includes(res.id)),
  );
});

test("Parts 4–6.2: Accept -> Manage by Own records independent planning, creates NO reservation, and blocks duplicate notifications", () => {
  resetState();

  const sent = mockDb.sendMemberDateInvitation("u-aarav", "u-meera", "Walk at Marine Drive?");
  mockDb.respondToMemberDateInvitation(sent.id, "u-meera", true);

  const aaravCountBefore = mockDb.notificationsFor("u-aarav").length;
  const updated = mockDb.chooseDateInvitationManageByOwn(sent.id, "u-meera");
  assert.equal(updated.status, "accepted");
  assert.equal(updated.arrangement, "manage_by_own");
  assert.equal(updated.reservation, null);
  assert.equal(mockDb.adminListInvitationReservations("admin-1").length, 0);

  // Other participant (sender) notified once
  assert.equal(mockDb.notificationsFor("u-aarav").length, aaravCountBefore + 1);

  // Idempotent repeat does NOT send duplicate notification
  mockDb.chooseDateInvitationManageByOwn(sent.id, "u-aarav");
  assert.equal(mockDb.notificationsFor("u-aarav").length, aaravCountBefore + 1);

  // Cannot submit reservation once Manage by Own is selected
  const realCafe = mockDb.listCafes()[0];
  assert.throws(
    () =>
      mockDb.submitDateInvitationReservation(
        {
          invitationId: sent.id,
          cafeId: realCafe.id,
          reservationDate: futureDateIso(3),
          preferredTime: "6:30 PM",
          guestCount: 2,
        },
        "u-aarav",
      ),
    /ARRANGEMENT_ALREADY_CHOSEN/,
  );
});

test("Parts 4–6.3: Declined invitation notifies sender, creates NO reservation, and blocks post-acceptance actions", () => {
  resetState();

  const sent = mockDb.sendMemberDateInvitation("u-aarav", "u-meera");
  const declined = mockDb.respondToMemberDateInvitation(sent.id, "u-meera", false);
  assert.equal(declined.status, "declined");
  assert.equal(mockDb.adminListInvitationReservations("admin-1").length, 0);

  assert.ok(
    mockDb.notificationsFor("u-aarav").some(
      (n) => n.kind === "date_invitation" && n.title.includes("declined"),
    ),
  );

  assert.throws(
    () => mockDb.chooseDateInvitationManageByOwn(sent.id, "u-aarav"),
    /INVITATION_NOT_ACCEPTED/,
  );
});

// ---------------------------------------------------------------------------
// PART 7 — MIGRATION 038 STRUCTURAL & SECURITY VERIFICATION
// ---------------------------------------------------------------------------

test("Migration 038 SQL enforces concurrency locks, RLS, least-privilege grants, exact ₹499/₹799/₹1,199 pricing, and zero private search leaks", () => {
  const migPath = path.join(
    process.cwd(),
    "db/migrations/038_member_date_invitations_and_reservations.sql",
  );
  assert.ok(fs.existsSync(migPath), "Migration 038 file must exist");
  const sql = fs.readFileSync(migPath, "utf-8");

  // Authoritative plan pricing, never ₹1,499
  assert.match(sql, /'connect',\s*'Select',\s*499/);
  assert.match(sql, /'plus',\s*'Signature',\s*799/);
  assert.match(sql, /'elite',\s*'Privé',\s*1199/);
  assert.doesNotMatch(sql, /\b1499\b|1,499/);

  // Row-level locking for concurrency-safe 50-cap enforcement
  assert.match(sql, /FROM public\.profiles\s+WHERE id = v_uid\s+FOR UPDATE/);
  assert.match(sql, /FROM public\.subscriptions s[\s\S]+FOR UPDATE/);
  assert.match(sql, /IF v_used >= 50 THEN/);

  // Unique constraint preventing duplicate reservation requests per invitation
  assert.match(sql, /invitation_id\s+uuid NOT NULL UNIQUE REFERENCES public\.member_date_invitations/);
  assert.match(sql, /status\s+text NOT NULL DEFAULT 'pending'/);

  // Strict RLS & least-privilege grants
  assert.match(sql, /ALTER TABLE public\.member_date_invitations ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /ALTER TABLE public\.date_invitation_reservations ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /REVOKE ALL ON public\.member_date_invitations FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /GRANT SELECT ON public\.member_date_invitations TO authenticated/);
  assert.match(sql, /REVOKE ALL ON public\.date_invitation_reservations FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /GRANT SELECT ON public\.date_invitation_reservations TO authenticated/);
  assert.match(sql, /SET search_path = pg_catalog, public, pg_temp/);
  assert.match(sql, /NOT public\.is_admin\(\)/);

  // Search RPC never returns email/phone and returns 0 rows on empty query
  const searchFnStart = sql.indexOf("CREATE OR REPLACE FUNCTION public.search_members_for_date_invitation");
  const searchFnEnd = sql.indexOf("REVOKE ALL ON FUNCTION public.search_members_for_date_invitation");
  const searchFnSql = sql.slice(searchFnStart, searchFnEnd);
  assert.match(searchFnSql, /IF char_length\(v_clean\) = 0 THEN\s+RETURN;/);
  assert.doesNotMatch(searchFnSql, /p\.email|phone/i);

  // Billing period window helper matches 30-day cycle math
  const cycle1 = computeBillingPeriodWindow(
    "2026-01-01T00:00:00.000Z",
    "2026-04-01T00:00:00.000Z",
    Date.parse("2026-01-15T00:00:00.000Z"),
  );
  const cycle2 = computeBillingPeriodWindow(
    "2026-01-01T00:00:00.000Z",
    "2026-04-01T00:00:00.000Z",
    Date.parse("2026-02-05T00:00:00.000Z"),
  );
  assert.equal(cycle1.periodStart, "2026-01-01T00:00:00.000Z");
  assert.equal(cycle1.periodEnd, "2026-01-31T00:00:00.000Z");
  assert.equal(cycle2.periodStart, "2026-01-31T00:00:00.000Z");
  assert.equal(cycle2.periodEnd, "2026-03-02T00:00:00.000Z");
});
