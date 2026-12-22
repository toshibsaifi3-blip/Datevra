import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

// JSX runtime helper when running TSX via node --test
(globalThis as Record<string, unknown>).React = React;

// Minimal in-memory localStorage + window mock for Node test runtime
const memStorage = new Map<string, string>();
const storageObj = {
  getItem: (k: string) => (memStorage.has(k) ? memStorage.get(k)! : null),
  setItem: (k: string, v: string) => {
    memStorage.set(k, String(v));
  },
  removeItem: (k: string) => {
    memStorage.delete(k);
  },
  clear: () => {
    memStorage.clear();
  },
  key: (i: number) => Array.from(memStorage.keys())[i] ?? null,
  get length() {
    return memStorage.size;
  },
};
if (typeof globalThis.localStorage === "undefined") {
  (globalThis as Record<string, unknown>).localStorage = storageObj;
}
if (typeof globalThis.window === "undefined") {
  (globalThis as Record<string, unknown>).window = {
    localStorage: globalThis.localStorage,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  };
}

import * as mockDb from "./src/lib/mockDb";
import {
  applySkinTone,
  EMOJI_CATEGORIES,
  SKIN_TONES,
  loadRecentEmojis,
  saveRecentEmoji,
} from "./src/data/emojis";
import { EmojiPicker } from "./src/components/EmojiPicker";
import { DailyLimitCounters, LimitReachedModal } from "./src/components/LimitModal";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function makeFreshUser(opts: {
  email: string;
  firstName: string;
  lastName: string;
  createdAt?: string;
  plan?: "basic" | "plus" | "elite" | null;
}): string {
  const res = mockDb.register({
    email: opts.email,
    password: "Password123!",
    firstName: opts.firstName,
    lastName: opts.lastName,
    age: 28,
    gender: "Woman",
    interestedIn: "Everyone",
    city: "Mumbai",
    phone: "+919876543210",
  });
  if (!res.ok) throw new Error(`Register failed: ${res.error}`);
  const id = res.session.userId;
  if (opts.createdAt) {
    mockDb.updateUser(id, { createdAt: opts.createdAt });
  }
  if (opts.plan) {
    const pay = mockDb.purchaseMembership(id, opts.plan, 2999);
    mockDb.verifyPayment(pay.id, "admin-1");
  }
  return id;
}

test("TASK 1: Find & Invite Members page has glowing search bar, Search button, and Received Date Invitations UI", () => {
  const src = read("src/components/MemberDateInvitationsSection.tsx");

  assert.match(src, /handleSearchSubmit/, "Expected explicit form submit search handler");
  assert.match(src, /type="submit"/, "Expected explicit Search submit button");
  assert.match(src, /<Search\b/, "Expected Search icon inside search control");
  assert.match(src, /#ec4899|#a855f7|#f472b6/i, "Expected purple/pink glowing border styling");
  assert.match(src, /Received Date Invitations/, "Expected Received Date Invitations heading");
  assert.match(src, /optimisticStatuses/, "Expected immediate optimistic Accept/Reject status updates");
  assert.match(src, /"Accept"/, "Expected Accept button label");
  assert.match(src, />\s*Reject\s*</, "Expected Reject button label");
  assert.match(src, /Accepted/, "Expected Accepted status badge");
  assert.match(src, /Rejected/, "Expected Rejected status badge");
  assert.doesNotMatch(src, /Invite by Member Code/, "Invite by Member Code section must be completely removed");
  const firstDivider = src.indexOf('<HeartDivider className="my-6" heartSize={17} data-testid="heart-divider-top" />');
  const secondDivider = src.indexOf('<HeartDivider className="my-6" heartSize={17} data-testid="heart-divider-bottom" />');
  const searchPos = src.indexOf('role="search"');
  const incomingPos = src.indexOf("Received Date Invitations");
  assert.ok(firstDivider > -1 && firstDivider < searchPos, "Top HeartDivider must sit above the search card");
  assert.ok(
    secondDivider > searchPos && secondDivider < incomingPos,
    "Bottom HeartDivider must sit between the search card and Incoming Invitations",
  );
});

test("TASK 2: Membership-restricted Likes protects liker identities for non-members and reveals them for paid members", async () => {
  mockDb.resetDemo();

  const likerId = makeFreshUser({
    email: "liker.task2@example.com",
    firstName: "Aarav",
    lastName: "Sharma",
  });
  const freeRecipientId = makeFreshUser({
    email: "free.recipient.task2@example.com",
    firstName: "Meera",
    lastName: "Kapoor",
  });

  const likeRes = await mockDb.sendLike(likerId, freeRecipientId);
  assert.equal(likeRes.match, null);

  // 1. Notification for non-member MUST NOT leak liker name and MUST match required message
  const notifs = mockDb.notificationsFor(freeRecipientId);
  const likeNotif = notifs.find((n) => n.kind === "like");
  assert.ok(likeNotif, "Expected a like notification for the recipient");
  assert.equal(
    likeNotif.body,
    "Someone liked your profile. Purchase a membership plan to see who liked you.",
  );
  assert.ok(
    !likeNotif.body.includes("Aarav") && !likeNotif.title.includes("Aarav"),
    "Non-member notification must never expose the liker's name",
  );

  // 2. Non-member likes summary returns count + redacted opaque slots with ZERO real liker IDs
  const freeSummary = mockDb.getReceivedLikesSummary(freeRecipientId);
  assert.equal(freeSummary.isPaid, false);
  assert.equal(freeSummary.totalCount, 1);
  assert.equal(freeSummary.likes.length, 0, "Non-member must not receive real Like rows");
  assert.equal(freeSummary.redactedSlots.length, 1);
  assert.ok(
    !JSON.stringify(freeSummary).includes(likerId),
    "Redacted summary must never contain real liker user ID",
  );
  assert.equal(
    mockDb.likesReceived(freeRecipientId).length,
    0,
    "Free account must not retrieve unmatched liker IDs from likesReceived()",
  );

  // 3. After upgrading to active membership via real payment verification, full real likes are revealed
  const memPay = mockDb.purchaseMembership(freeRecipientId, "plus", 2999);
  mockDb.verifyPayment(memPay.id, "admin-1");
  const paidSummary = mockDb.getReceivedLikesSummary(freeRecipientId);
  assert.equal(paidSummary.isPaid, true);
  assert.equal(paidSummary.totalCount, 1);
  assert.equal(paidSummary.likes.length, 1);
  assert.equal(paidSummary.likes[0].fromUserId, likerId);
  assert.equal(paidSummary.redactedSlots.length, 0);

  // 4. Verify Likes.tsx & SQL migration 048
  const likesPage = read("src/pages/user/Likes.tsx");
  assert.match(likesPage, /getReceivedLikesSummary/);
  assert.match(likesPage, /Purchase a membership plan to see who liked you/);
  assert.match(likesPage, /\/membership/);

  const sql = read("db/migrations/048_master_production_fixes.sql");
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.get_received_likes_summary\(\)/);
  assert.match(sql, /CREATE POLICY "likes_select_participants"/);
  assert.match(sql, /Someone liked your profile\. Purchase a membership plan to see who liked you\./);
});

test("TASK 3: Rolling 24-hour free account like quota (25 in first 24h, then 5 every 24h, paid unlimited)", async () => {
  const created = Date.parse("2026-01-01T10:00:00.000Z");
  const createdIso = new Date(created).toISOString();

  // First 24 hours: 25 likes
  const w0 = mockDb.computeLikeQuotaWindow(createdIso, created + 1000);
  assert.equal(w0.periodIndex, 0);
  assert.equal(w0.isFirst24h, true);
  assert.equal(w0.likeLimit, 25);

  const w23h59m = mockDb.computeLikeQuotaWindow(createdIso, created + (24 * 60 - 1) * 60 * 1000);
  assert.equal(w23h59m.periodIndex, 0);
  assert.equal(w23h59m.likeLimit, 25);

  // Subsequent 24-hour cycles: 5 likes each, auto-renewing
  const w24h01m = mockDb.computeLikeQuotaWindow(createdIso, created + (24 * 60 + 1) * 60 * 1000);
  assert.equal(w24h01m.periodIndex, 1);
  assert.equal(w24h01m.isFirst24h, false);
  assert.equal(w24h01m.likeLimit, 5);

  const w48h01m = mockDb.computeLikeQuotaWindow(createdIso, created + (48 * 60 + 1) * 60 * 1000);
  assert.equal(w48h01m.periodIndex, 2);
  assert.equal(w48h01m.isFirst24h, false);
  assert.equal(w48h01m.likeLimit, 5);

  // Live mockDb enforcement test
  mockDb.resetDemo();

  const newFreeUser = makeFreshUser({
    email: "new.free.task3@example.com",
    firstName: "Riya",
    lastName: "Sen",
    createdAt: new Date(Date.now() - 2 * 3600 * 1000).toISOString(),
  });

  const targets: string[] = [];
  for (let i = 0; i < 27; i++) {
    targets.push(
      makeFreshUser({
        email: `target.${i}.task3@example.com`,
        firstName: `Target${i}`,
        lastName: "Member",
      }),
    );
  }

  // Self-like and blocked-like do not consume quota
  assert.equal((await mockDb.sendLike(newFreeUser, newFreeUser)).match, null);
  assert.equal(mockDb.getDailyUsage(newFreeUser).likesUsed, 0);
  mockDb.blockUser(newFreeUser, targets[26]);
  assert.equal((await mockDb.sendLike(newFreeUser, targets[26])).match, null);
  assert.equal(mockDb.getDailyUsage(newFreeUser).likesUsed, 0);

  // First 25 likes succeed
  for (let i = 0; i < 25; i++) {
    await mockDb.sendLike(newFreeUser, targets[i]);
  }
  const usageAt25 = mockDb.getDailyUsage(newFreeUser);
  assert.equal(usageAt25.likesUsed, 25);
  assert.equal(usageAt25.likeLimit, 25);
  assert.equal(usageAt25.likesRemaining, 0);
  assert.equal(usageAt25.isFirst24h, true);

  // Duplicate like does NOT fail or consume extra quota
  await mockDb.sendLike(newFreeUser, targets[0]);
  assert.equal(mockDb.getDailyUsage(newFreeUser).likesUsed, 25);

  // 26th unique like fails with DAILY_LIKE_LIMIT_REACHED
  await assert.rejects(
    () => mockDb.sendLike(newFreeUser, targets[25]),
    /DAILY_LIKE_LIMIT_REACHED/,
  );

  // Account older than 24h gets 5 likes per subsequent 24h cycle
  const olderFreeUser = makeFreshUser({
    email: "older.free.task3@example.com",
    firstName: "Kabir",
    lastName: "Verma",
    createdAt: new Date(Date.now() - 30 * 3600 * 1000).toISOString(),
  });
  const olderUsage0 = mockDb.getDailyUsage(olderFreeUser);
  assert.equal(olderUsage0.likeLimit, 5);
  assert.equal(olderUsage0.isFirst24h, false);
  for (let i = 0; i < 5; i++) {
    await mockDb.sendLike(olderFreeUser, targets[i]);
  }
  assert.equal(mockDb.getDailyUsage(olderFreeUser).likesRemaining, 0);
  await assert.rejects(
    () => mockDb.sendLike(olderFreeUser, targets[5]),
    /DAILY_LIKE_LIMIT_REACHED/,
  );

  // Paid member has unlimited likes (>25)
  const paidUser = makeFreshUser({
    email: "paid.task3@example.com",
    firstName: "Naina",
    lastName: "Rao",
    createdAt: new Date(Date.now() - 72 * 3600 * 1000).toISOString(),
    plan: "elite",
  });
  for (let i = 0; i < 26; i++) {
    await mockDb.sendLike(paidUser, targets[i]);
  }
  assert.equal(mockDb.getDailyUsage(paidUser).isPaid, true);

  // UI components render dynamic quota properly
  const counterHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(DailyLimitCounters, {
        likesUsed: 3,
        interestsUsed: 2,
        likeLimit: 25,
        interestLimit: 20,
        isFirst24h: true,
        resetsAt: new Date(Date.now() + 3 * 3600 * 1000).toISOString(),
        isPaid: false,
      }),
    ),
  );
  assert.match(counterHtml, /22\/25 likes left/);
  assert.match(counterHtml, /first 24h/);

  const modalHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(LimitReachedModal, {
        open: true,
        kind: "likes",
        likeLimit: 5,
        isFirst24h: false,
        resetsAt: new Date(Date.now() + 2 * 3600 * 1000).toISOString(),
        onClose: () => {},
      }),
    ),
  );
  assert.match(modalHtml, /25 likes in the first 24 hours/);
  assert.match(modalHtml, /5 likes every 24 hours/);

  // SQL migration enforces atomic server-side rolling 24h quota
  const sql = read("db/migrations/048_master_production_fixes.sql");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.like_quota_usage/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\._like_quota_window/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.enforce_like_limit/);
});

test("TASK 4: Admin Matchmaking safety verification fixes stuck 'Verifying safety...' hang with timeout & retry", () => {
  const src = read("src/pages/admin/Matchmaking.tsx");

  assert.ok(
    !src.includes("curr.pair === pairAtStart"),
    "Broken stale pair guard must not exist in Matchmaking.tsx",
  );
  assert.match(src, /let cancelled = false;/);
  assert.match(src, /"checking" \| "clear" \| "blocked" \| "error"/);
  assert.match(src, /Promise\.race/);
  assert.match(src, /retryBlockVerification/);
  assert.match(src, />\s*Retry\s*</);
  assert.match(src, /effectiveBlockStatus !== "clear"/);

  const sql = read("db/migrations/048_master_production_fixes.sql");
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.blocked_pair/);
  assert.match(sql, /public\.is_admin\(\)/);
});

test("TASK 5: Complete Unicode Emoji Picker with 9 categories, search, skin tones, and recently used", () => {
  assert.equal(EMOJI_CATEGORIES.length, 9, "Expected all 9 standard Unicode emoji categories");
  const ids = EMOJI_CATEGORIES.map((c) => c.id);
  assert.deepEqual(ids, [
    "smileys",
    "people",
    "animals",
    "food",
    "travel",
    "activities",
    "objects",
    "symbols",
    "flags",
  ]);

  const totalEmojis = EMOJI_CATEGORIES.reduce((sum, c) => sum + c.emojis.length, 0);
  assert.ok(totalEmojis >= 400, `Expected rich emoji catalog (>=400), got ${totalEmojis}`);
  assert.equal(SKIN_TONES.length, 6, "Expected Default + 5 Fitzpatrick skin tones");

  const wave = EMOJI_CATEGORIES.find((c) => c.id === "people")!.emojis.find((e) => e.char === "👋");
  assert.ok(wave && wave.skinTone);
  assert.equal(applySkinTone(wave, "🏽"), "👋🏽");
  assert.equal(applySkinTone(wave, ""), "👋");

  const heart = EMOJI_CATEGORIES.find((c) => c.id === "symbols")!.emojis.find((e) => e.char === "❤️");
  assert.ok(heart && !heart.skinTone);
  assert.equal(applySkinTone(heart, "🏽"), "❤️");

  memStorage.clear();
  saveRecentEmoji("🥂");
  saveRecentEmoji("❤️");
  saveRecentEmoji("🥂");
  assert.deepEqual(loadRecentEmojis().slice(0, 2), ["🥂", "❤️"]);

  const html = renderToStaticMarkup(
    React.createElement(EmojiPicker, { onSelect: () => {}, onClose: () => {} }),
  );
  assert.match(html, /aria-label="Search emojis"/);
  assert.match(html, /Change skin tone/);
  assert.match(html, /Recently used/);
  const decodedHtml = html.replace(/&amp;/g, "&");
  for (const cat of EMOJI_CATEGORIES) {
    assert.ok(
      decodedHtml.includes(cat.label),
      `Expected category "${cat.label}" in rendered EmojiPicker`,
    );
  }

  const pickerSrc = read("src/components/EmojiPicker.tsx");
  assert.match(pickerSrc, /flex-1 min-h-0 overflow-y-auto overflow-x-hidden/, "Scrollable emoji grid must use flex-1 min-h-0 with no horizontal overflow");
  assert.doesNotMatch(pickerSrc, /sticky top-0/, "Category heading must sit in its own dedicated non-overlapping row above the scrollport");

  const chatSrcForEmoji = read("src/pages/user/Chat.tsx");
  assert.match(chatSrcForEmoji, /bottom-full left-2 right-2/, "EmojiPicker must be anchored directly above the composer without horizontal clipping");
  assert.match(chatSrcForEmoji, /insertEmoji\(emoji\);\s*setShowEmoji\(false\);/, "Selecting an emoji must insert it and close the picker");
});

test("TASK 6: Chat does not unmount or reload on send/receive and preserves realtime + optimistic UX", () => {
  const chatSrc = read("src/pages/user/Chat.tsx");

  assert.ok(
    !chatSrc.includes("useAsync("),
    "Chat.tsx must not use useAsync which flips loading=true and unmounts chat on every refresh",
  );
  assert.match(chatSrc, /EmojiPicker/, "Chat.tsx should integrate the complete EmojiPicker");
  assert.match(chatSrc, /temp-/, "Chat.tsx should use optimistic message insertion");
  assert.match(chatSrc, /messagesContainerRef/, "Chat.tsx should preserve scroll position intelligently");
  assert.match(chatSrc, /isNearBottomRef/, "Chat.tsx should track whether user is scrolled up");
  assert.match(chatSrc, /inputRef/, "Chat.tsx should preserve message input focus");

  const dbSrc = read("src/lib/supabase/db.ts");
  assert.match(dbSrc, /event: "INSERT"/);
  assert.match(dbSrc, /event: "UPDATE"/);
  assert.match(dbSrc, /messages:\$\{conversationId\}:\$\{subKey\}/);
});

test("TASK 7: Complete Block & Unblock preserves chat history, hides bidirectionally, and allows unblocking from Settings/Blocked", async () => {
  mockDb.resetDemo();

  const aliceId = makeFreshUser({
    email: "alice.task7@example.com",
    firstName: "Alice",
    lastName: "Roy",
  });
  const bobId = makeFreshUser({
    email: "bob.task7@example.com",
    firstName: "Bob",
    lastName: "Mehta",
  });

  const sharedProfile = {
    interests: ["Coffee", "Travel", "Art", "Music", "Fine Dining"],
    hobbies: ["Photography", "Reading", "Yoga", "Cooking"],
    relationshipIntent: "Long-term relationship",
    lifestyle: ["Non-smoker", "Fitness"],
    bio: "Looking for meaningful conversation and curated experiences.",
  };
  mockDb.updateUser(aliceId, sharedProfile);
  mockDb.updateUser(bobId, sharedProfile);

  // Mutual like -> match + conversation
  await mockDb.sendLike(aliceId, bobId);
  const matchRes = await mockDb.sendLike(bobId, aliceId);
  assert.ok(matchRes.match, "Expected mutual match to be created");
  const convosBefore = mockDb.conversationsFor(aliceId);
  assert.equal(convosBefore.length, 1, "Expected conversation created on mutual match");
  const convoId = convosBefore[0].id;

  // Exchange messages
  const m1 = mockDb.sendMessage(convoId, aliceId, "Hello Bob!");
  const m2 = mockDb.sendMessage(convoId, bobId, "Hi Alice!");
  assert.ok(m1 && m2);
  assert.equal(mockDb.messagesFor(convoId).length, 2);

  // Alice blocks Bob
  mockDb.blockUser(aliceId, bobId);
  assert.equal(mockDb.isBlocked(aliceId, bobId), true);
  assert.equal(mockDb.isBlocked(bobId, aliceId), true);

  // Conversations & matches hidden bidirectionally
  assert.equal(mockDb.conversationsFor(aliceId).length, 0);
  assert.equal(mockDb.conversationsFor(bobId).length, 0);
  assert.equal(mockDb.matchesFor(aliceId).length, 0);
  assert.equal(mockDb.matchesFor(bobId).length, 0);

  // Blocked users cannot send messages or create likes with each other
  assert.equal(mockDb.sendMessage(convoId, aliceId, "Blocked msg"), null);
  assert.equal(mockDb.sendMessage(convoId, bobId, "Blocked msg"), null);
  assert.equal((await mockDb.sendLike(aliceId, bobId)).match, null);
  assert.equal((await mockDb.sendLike(bobId, aliceId)).match, null);

  // CRITICAL: Chat message history MUST STILL BE PRESERVED (NOT deleted!)
  assert.equal(
    mockDb.messagesFor(convoId).length,
    2,
    "Blocking must hide conversations without deleting message history",
  );

  // Blocker can see blocked user's profile summary in Blocked Users list; blocked user cannot
  const aliceBlockedList = mockDb.getBlockedUsers(aliceId);
  assert.equal(aliceBlockedList.length, 1);
  assert.equal(aliceBlockedList[0].blockedId, bobId);
  assert.equal(aliceBlockedList[0].firstName, "Bob");
  assert.equal(mockDb.getBlockedUsers(bobId).length, 0);

  // Alice unblocks Bob -> block removed & visibility restored with full message history intact
  mockDb.unblockUser(aliceId, bobId);
  assert.equal(mockDb.isBlocked(aliceId, bobId), false);
  assert.equal(mockDb.getBlockedUsers(aliceId).length, 0);
  assert.equal(mockDb.matchesFor(aliceId).length, 1);
  assert.equal(mockDb.conversationsFor(aliceId).length, 1);
  assert.equal(mockDb.messagesFor(convoId).length, 2);

  // Verify Supabase db.ts blockUser does NOT invoke unmatch()
  const supaDbSrc = read("src/lib/supabase/db.ts");
  const blockUserFn = supaDbSrc.slice(
    supaDbSrc.indexOf("async function blockUser"),
    supaDbSrc.indexOf("async function unblockUser"),
  );
  assert.ok(
    !/\bawait\s+unmatch\(/.test(blockUserFn),
    "Supabase blockUser must never call unmatch() because matches delete cascades conversations & messages",
  );

  // Verify Settings & Blocked pages expose Blocked Users management + unblock confirmation
  const settingsSrc = read("src/pages/user/Settings.tsx");
  assert.match(settingsSrc, /Blocked Users/);
  assert.match(settingsSrc, /getBlockedUsers/);
  assert.match(settingsSrc, /Unblock member/);

  const blockedSrc = read("src/pages/user/Blocked.tsx");
  assert.match(blockedSrc, /getBlockedUsers/);
  assert.match(blockedSrc, /Unblock member/);

  // Verify SQL migration 048 includes get_my_blocked_users, blocks_delete_own, and bidirectional hiding
  const sql = read("db/migrations/048_master_production_fixes.sql");
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.get_my_blocked_users\(\)/);
  assert.match(sql, /CREATE POLICY "blocks_delete_own"/);
  assert.match(sql, /CREATE POLICY "matches_select_participants"/);
  assert.match(sql, /CREATE POLICY "conversations_participants"/);
  assert.match(sql, /CREATE POLICY "messages_select_participants"/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.discovery_profile/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.list_my_member_date_invitations/);
});
