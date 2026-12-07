/**
 * Verification Suite: Date Invitation Third Option — CHAT
 *
 * Tests all three accepted Date Invitation options independently and verifies:
 *  1. MAKE A RESERVATION, MANAGE BY OWN, and CHAT are displayed together in both
 *     the accepted Date Invitation card and accepted Date Invitation notifications.
 *  2. CHAT reuses an existing private conversation when one already exists (zero duplicates).
 *  3. CHAT securely creates a single conversation when none exists yet, and both
 *     sender and recipient land on the exact same conversation (zero duplicates).
 *  4. CHAT never creates a café reservation, never mutates invitation arrangement,
 *     and never emits duplicate notifications.
 *  5. Strict authorization blocks unrelated users, unaccepted invitations, and blocked pairs.
 *  6. MAKE A RESERVATION and MANAGE BY OWN flows remain fully intact.
 *  7. Migration 049 enforces all server-side security & deduplication guarantees.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// Minimal localStorage shim for Node test execution
const storage = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  get length() {
    return storage.size;
  },
  clear() {
    storage.clear();
  },
  getItem(k: string) {
    return storage.has(k) ? storage.get(k)! : null;
  },
  key(i: number) {
    return Array.from(storage.keys())[i] ?? null;
  },
  removeItem(k: string) {
    storage.delete(k);
  },
  setItem(k: string, v: string) {
    storage.set(k, String(v));
  },
};

import * as mockDb from "./src/lib/mockDb";

const DB_KEY = "datevra-db-v1";

function read(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
}

function seedMemberInvitation(opts: {
  id: string;
  senderId: string;
  recipientId: string;
  status: "pending" | "accepted" | "declined";
  arrangement?: "undecided" | "reservation_requested" | "manage_by_own";
}) {
  const raw = localStorage.getItem(DB_KEY);
  assert.ok(raw, "Expected mockDb storage to be initialized");
  const parsed = JSON.parse(raw);
  const now = new Date().toISOString();
  const nextMonth = new Date(Date.now() + 30 * 86400000).toISOString();
  parsed.memberDateInvitations.push({
    id: opts.id,
    senderId: opts.senderId,
    recipientId: opts.recipientId,
    status: opts.status,
    arrangement: opts.arrangement ?? "undecided",
    subscriptionId: "sub-test-1",
    planId: "plus",
    billingPeriodStart: now,
    billingPeriodEnd: nextMonth,
    message: "Would love to meet for coffee this weekend.",
    respondedAt: opts.status === "pending" ? null : now,
    arrangementSelectedBy: null,
    arrangementSelectedAt: null,
    createdAt: now,
    updatedAt: now,
  });
  localStorage.setItem(DB_KEY, JSON.stringify(parsed));
  mockDb.reloadDemoFromStorage();
}

function getStoredDb() {
  const raw = localStorage.getItem(DB_KEY);
  assert.ok(raw, "Expected mockDb storage");
  return JSON.parse(raw);
}

test("1. CHAT reuses existing conversation between matched participants with zero duplicates, zero reservations, and zero extra notifications", () => {
  mockDb.resetDemo();
  // Seeded demo pair: you-1 and u-meera already share a match + conversation
  const beforeConvs = mockDb.conversationsFor("you-1");
  const existing = beforeConvs.find(
    (c) => c.participantIds.includes("you-1") && c.participantIds.includes("u-meera"),
  );
  assert.ok(existing, "Expected seeded conversation between you-1 and u-meera");

  seedMemberInvitation({
    id: "inv-existing-conv",
    senderId: "you-1",
    recipientId: "u-meera",
    status: "accepted",
  });

  const beforeState = getStoredDb();
  const notifCountBefore = beforeState.notifications.length;
  const convCountBefore = beforeState.conversations.length;
  const resCountBefore = beforeState.dateInvitationReservations.length;

  // Both sender and recipient select CHAT
  const fromSender = mockDb.openDateInvitationChat("inv-existing-conv", "you-1");
  const fromRecipient = mockDb.openDateInvitationChat("inv-existing-conv", "u-meera");

  assert.equal(fromSender.id, existing.id, "Sender must open the existing conversation");
  assert.equal(fromRecipient.id, existing.id, "Recipient must open the exact same existing conversation");

  const afterState = getStoredDb();
  assert.equal(afterState.conversations.length, convCountBefore, "Must not create duplicate conversations");
  assert.equal(afterState.notifications.length, notifCountBefore, "Must not create duplicate notifications");
  assert.equal(afterState.dateInvitationReservations.length, resCountBefore, "CHAT must not create a café reservation");

  const invAfter = afterState.memberDateInvitations.find((i: { id: string }) => i.id === "inv-existing-conv");
  assert.equal(invAfter.arrangement, "undecided", "CHAT must leave invitation arrangement unchanged");
});

test("2. CHAT creates a single conversation when none exists yet and reuses it on repeat clicks by either participant", () => {
  mockDb.resetDemo();
  // Pick a second user who does NOT yet have a conversation with you-1
  const profiles = mockDb.listProfiles();
  const existingPartners = new Set(
    mockDb.conversationsFor("you-1").flatMap((c) => c.participantIds),
  );
  const newPartner = profiles.find((p) => p.id !== "you-1" && !existingPartners.has(p.id));
  assert.ok(newPartner, "Expected an unmatched profile without an existing conversation");

  seedMemberInvitation({
    id: "inv-new-conv",
    senderId: "you-1",
    recipientId: newPartner.id,
    status: "accepted",
  });

  const beforeState = getStoredDb();
  const convCountBefore = beforeState.conversations.length;
  const notifCountBefore = beforeState.notifications.length;

  // Sender opens CHAT -> creates 1 conversation
  const conv1 = mockDb.openDateInvitationChat("inv-new-conv", "you-1");
  assert.ok(conv1.id, "Expected created conversation id");
  assert.equal(conv1.participantIds.length, 2);
  assert.ok(conv1.participantIds.includes("you-1"));
  assert.ok(conv1.participantIds.includes(newPartner.id));

  // Recipient opens CHAT -> reuses the exact same conversation
  const conv2 = mockDb.openDateInvitationChat("inv-new-conv", newPartner.id);
  assert.equal(conv2.id, conv1.id, "Recipient must receive the same conversation id");

  // Sender clicks CHAT again -> still zero duplicates
  const conv3 = mockDb.openDateInvitationChat("inv-new-conv", "you-1");
  assert.equal(conv3.id, conv1.id);

  const afterState = getStoredDb();
  assert.equal(afterState.conversations.length, convCountBefore + 1, "Exactly one new conversation must be created");
  assert.equal(afterState.notifications.length, notifCountBefore, "Must not emit duplicate notifications");
  assert.equal(afterState.dateInvitationReservations.length, 0, "Must not auto-create any reservation");

  // Verify both participants can see and message inside the reused Datevra chat system
  const sentMsg = mockDb.sendMessage(conv1.id, "you-1", "Looking forward to our date!");
  assert.ok(sentMsg, "Expected message to persist in the created conversation");
  const msgs = mockDb.messagesFor(conv1.id);
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].text, "Looking forward to our date!");
});

test("3. Security: unrelated users, unaccepted invitations, and blocked pairs are denied CHAT access", () => {
  mockDb.resetDemo();
  const profiles = mockDb.listProfiles();
  const outsider = profiles.find((p) => p.id !== "you-1" && p.id !== "u-meera");
  assert.ok(outsider, "Expected a third-party user profile");

  seedMemberInvitation({
    id: "inv-accepted-sec",
    senderId: "you-1",
    recipientId: "u-meera",
    status: "accepted",
  });
  seedMemberInvitation({
    id: "inv-pending-sec",
    senderId: "you-1",
    recipientId: outsider.id,
    status: "pending",
  });

  // Unrelated user cannot open the conversation via invitation
  assert.throws(
    () => mockDb.openDateInvitationChat("inv-accepted-sec", outsider.id),
    /PERMISSION_DENIED/,
  );

  // Pending invitation cannot open chat
  assert.throws(
    () => mockDb.openDateInvitationChat("inv-pending-sec", "you-1"),
    /INVITATION_NOT_ACCEPTED/,
  );

  // Blocked pair cannot open chat (in either direction)
  mockDb.blockUser("you-1", "u-meera");
  assert.throws(
    () => mockDb.openDateInvitationChat("inv-accepted-sec", "you-1"),
    /USER_BLOCKED/,
  );
  assert.throws(
    () => mockDb.openDateInvitationChat("inv-accepted-sec", "u-meera"),
    /USER_BLOCKED/,
  );
});

test("4. MAKE A RESERVATION still works independently after CHAT is used", () => {
  mockDb.resetDemo();
  const cafe = mockDb.listCafes()[0];
  assert.ok(cafe, "Expected at least one café");

  seedMemberInvitation({
    id: "inv-chat-then-reserve",
    senderId: "you-1",
    recipientId: "u-meera",
    status: "accepted",
  });

  // Step 1: Use CHAT first
  const conv = mockDb.openDateInvitationChat("inv-chat-then-reserve", "you-1");
  assert.ok(conv.id);

  // Step 2: MAKE A RESERVATION must still work completely unchanged
  const futureDate = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  const orderRes = mockDb.createDateInvitationReservationOrder("you-1", {
    invitationId: "inv-chat-then-reserve",
    cafeId: cafe.id,
    reservationDate: futureDate,
    preferredTime: "7:30 PM",
    guestCount: 2,
    specialRequests: "Window table",
    contactName: "Ishaan",
    contactEmail: "demo@datevra.in",
  });
  assert.ok(orderRes.reservationId, "Expected reservation order to succeed after CHAT");
  assert.ok(orderRes.payment.id, "Expected payment order to be created");
});

test("5. UI displays all three options (MAKE A RESERVATION, MANAGE BY OWN, CHAT) in both invitation cards and accepted notifications", () => {
  const invSrc = read("src/components/MemberDateInvitationsSection.tsx");
  const notifSrc = read("src/pages/user/Notifications.tsx");
  const bookingsSrc = read("src/pages/user/Bookings.tsx");

  // Accepted invitation card shows all 3 options in a responsive 3-column grid
  assert.match(invSrc, /sm:grid-cols-3/, "Expected 3-column responsive grid for all 3 options");
  assert.match(invSrc, /MAKE A RESERVATION/, "MAKE A RESERVATION option must remain intact");
  assert.match(invSrc, /MANAGE BY OWN/, "MANAGE BY OWN option must remain intact");
  assert.match(invSrc, /handleOpenChat/, "CHAT option must invoke handleOpenChat");
  assert.match(invSrc, /openDateInvitationChat/, "CHAT must call db.openDateInvitationChat");
  assert.match(invSrc, /navigate\(`\/chat\?c=\$\{encodeURIComponent\(conv\.id\)\}`\)/, "CHAT must navigate to existing /chat?c= route");

  // Accepted Date Invitation notifications also expose all 3 options cleanly
  assert.match(notifSrc, /extractAcceptedDateInviteId/, "Notifications must detect accepted date invitation notifications");
  assert.match(notifSrc, /MAKE A RESERVATION/, "Notification must display MAKE A RESERVATION");
  assert.match(notifSrc, /MANAGE BY OWN/, "Notification must display MANAGE BY OWN");
  assert.match(notifSrc, /openDateInvitationChat/, "Notification CHAT action must open conversation directly");
  assert.match(bookingsSrc, /initialAction=\{targetMemberInviteAction\}/, "Bookings must pass notification deep-link action to invitation section");
});

test("6. Migration 049 enforces server-side auth, accepted status, pair lock, block checks, reuse, and idempotency", () => {
  const sql = read("db/migrations/049_date_invitation_chat.sql");

  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.open_date_invitation_chat/i);
  assert.match(sql, /SECURITY DEFINER/i);
  assert.match(sql, /auth\.uid\(\)/i);
  assert.match(sql, /v_inv\.sender_id <> v_uid AND v_inv\.recipient_id <> v_uid/i);
  assert.match(sql, /v_inv\.status <> 'accepted'/i);
  assert.match(sql, /public\.lock_matchmaking_pair\(v_a, v_b\)/i);
  assert.match(sql, /FROM public\.blocks/i);
  assert.match(sql, /c\.participant_ids @> ARRAY\[v_a, v_b\]/i);
  assert.match(sql, /ON CONFLICT \(user_a, user_b\) DO NOTHING/i);
  assert.match(sql, /ON CONFLICT \(match_id\) DO NOTHING/i);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.open_date_invitation_chat\(uuid\) FROM PUBLIC, anon/i);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.open_date_invitation_chat\(uuid\) TO authenticated/i);
  assert.match(sql, /Choose Make a Reservation, Manage by Own, or Chat to plan your date\./i);
});
