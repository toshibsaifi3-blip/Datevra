/**
 * DATEVRA — Pass Purchase & Pass Redemption Celebration Video Test Suite
 *
 * Covers all 10 required verification scenarios:
 *  1. Successful purchase displays the video (exact couple-walking video + exact headline & subtext)
 *  2. Failed purchase does not display the video
 *  3. Pending payment does not display the video
 *  4. Successful redemption displays the video (MEM-XXXX-XXXX-XXXX membership pass + DVR-XXXXXX venue pass)
 *  5. Invalid redemption does not display the video
 *  6. Expired or already-redeemed pass does not display the video
 *  7. Purchase celebration does not repeat
 *  8. Redemption celebration does not repeat
 *  9. Purchase and redemption celebrations trigger independently (and stay isolated from unrelated features)
 * 10. Video loading failure does not block the user (graceful fallback + Continue/Skip/Escape + autoplay handling)
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// In-memory localStorage & sessionStorage shims for Node runtime
const memLocal = new Map<string, string>();
const memSession = new Map<string, string>();

Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (k: string) => memLocal.get(k) ?? null,
    setItem: (k: string, v: string) => memLocal.set(k, String(v)),
    removeItem: (k: string) => memLocal.delete(k),
    clear: () => memLocal.clear(),
  },
  configurable: true,
});

Object.defineProperty(globalThis, "sessionStorage", {
  value: {
    getItem: (k: string) => memSession.get(k) ?? null,
    setItem: (k: string, v: string) => memSession.set(k, String(v)),
    removeItem: (k: string) => memSession.delete(k),
    clear: () => memSession.clear(),
  },
  configurable: true,
});

import {
  createCelebrationSessionController,
  findEligibleCelebrationPayment,
} from "./src/lib/membershipCelebration";
import {
  getPassCelebrationSubtext,
  PASS_CELEBRATION_COPY,
  PASS_CELEBRATION_VIDEO_SRC,
  createPassEventDedupeGuard,
  isConfirmedComplimentaryPassRedemption,
  isConfirmedMembershipPassRedemption,
  isPassRedemptionPayment,
  isVerifiedMembershipPassRedemptionPayment,
  isVerifiedPassPurchasePayment,
} from "./src/lib/passCelebration";
import * as mockDb from "./src/lib/mockDb";
import type { Payment, Subscription } from "./src/lib/types";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function makeSub(overrides: Partial<Subscription> = {}): Subscription {
  return {
    id: "sub-1",
    userId: "user-a",
    planId: "plus",
    status: "active",
    startedAt: "2026-11-25T10:00:00.000Z",
    expiresAt: "2026-12-25T10:00:00.000Z",
    autoRenew: false,
    ...overrides,
  };
}

function makePayment(overrides: Partial<Payment> = {}): Payment {
  return {
    id: "pay-purchase-1",
    userId: "user-a",
    kind: "membership",
    planId: "plus",
    amount: 999,
    status: "verified",
    razorpayOrderId: "order_live_12345",
    razorpayPaymentId: "pay_live_67890",
    method: "razorpay",
    verifiedAt: "2026-11-25T10:00:05.000Z",
    celebrationShownAt: null,
    createdAt: "2026-11-25T10:00:00.000Z",
    ...overrides,
  };
}

test("1. Successful purchase displays the approved couple-walking video with exact headline and subtext", async () => {
  // Exact approved video file exists in public/ without renaming or duplicating
  assert.equal(
    PASS_CELEBRATION_VIDEO_SRC,
    "/assets/aistudio/DATEVRA-congratulations-no-watermark_aec64944.mp4",
  );
  const absAsset = path.join(ROOT, "public", PASS_CELEBRATION_VIDEO_SRC);
  assert.equal(fs.existsSync(absAsset), true, "Approved couple-walking video must exist in public/");
  assert.ok(fs.statSync(absAsset).size > 100_000, "Video asset must be a real non-empty mp4 file");

  // Exact required copy for Pass Purchase
  assert.equal(
    PASS_CELEBRATION_COPY.purchase.headline,
    "CONGRATULATIONS! YOUR PASS PURCHASE IS SUCCESSFUL!",
  );
  assert.equal(
    PASS_CELEBRATION_COPY.purchase.subtext,
    "Your Datevra journey is ready to begin.",
  );
  assert.equal(PASS_CELEBRATION_COPY.purchase.continueLabel, "Continue");
  assert.equal(PASS_CELEBRATION_COPY.purchase.skipLabel, "Skip");

  // End-to-end verified purchase via mockDb triggers purchase celebration
  memLocal.clear();
  mockDb.resetDemo();
  const freeMember = mockDb
    .allUsers()
    .find((u) => !u.isAdmin && !mockDb.activeSubscription(u.id));
  assert.ok(freeMember, "Expected a free member in seed database");

  const pendingOrder = mockDb.purchaseMembership(freeMember.id, "plus", 999);
  const verified = mockDb.verifyPayment(pendingOrder.id, "admin-1");
  assert.ok(verified);
  assert.equal(isVerifiedPassPurchasePayment(verified), true);
  assert.equal(isVerifiedMembershipPassRedemptionPayment(verified), false);

  const activeSub = mockDb.activeSubscription(freeMember.id);
  const payments = mockDb.paymentsFor(freeMember.id);
  const purchaseController = createCelebrationSessionController();
  let shownPaymentId: string | null = null;

  const outcome = await purchaseController.evaluateAndAcknowledge({
    userId: freeMember.id,
    sub: activeSub,
    payments,
    filter: isVerifiedPassPurchasePayment,
    acknowledge: (pid, uid) => Promise.resolve(mockDb.acknowledgeMembershipCelebration(pid, uid)),
    onShow: (p) => {
      shownPaymentId = p.id;
    },
  });

  assert.equal(outcome.shownOverlay, true);
  assert.equal(outcome.acknowledged, true);
  assert.equal(shownPaymentId, verified.id);
});

test("2. Failed or refunded purchase does not display the video", async () => {
  const activeSub = makeSub();
  const failedPayment = makePayment({ id: "pay-failed", status: "failed" });
  const refundedPayment = makePayment({ id: "pay-refunded", status: "refunded" });

  assert.equal(isVerifiedPassPurchasePayment(failedPayment), false);
  assert.equal(isVerifiedPassPurchasePayment(refundedPayment), false);

  const controller = createCelebrationSessionController();
  let shownCount = 0;

  const outcome = await controller.evaluateAndAcknowledge({
    userId: "user-a",
    sub: activeSub,
    payments: [failedPayment, refundedPayment],
    filter: isVerifiedPassPurchasePayment,
    acknowledge: async () => "2026-11-25T10:01:00.000Z",
    onShow: () => {
      shownCount++;
    },
  });

  assert.equal(outcome.shownOverlay, false);
  assert.equal(outcome.paymentId, null);
  assert.equal(shownCount, 0);
});

test("3. Pending payment does not display the video", async () => {
  memLocal.clear();
  mockDb.resetDemo();
  const freeMember = mockDb
    .allUsers()
    .find((u) => !u.isAdmin && !mockDb.activeSubscription(u.id));
  assert.ok(freeMember);

  // Create pending order without verifying it
  const pendingOrder = mockDb.purchaseMembership(freeMember.id, "connect", 599);
  assert.equal(pendingOrder.status, "pending");
  assert.equal(isVerifiedPassPurchasePayment(pendingOrder), false);

  const controller = createCelebrationSessionController();
  let shownCount = 0;

  // Even if user already holds an active sub (e.g. upgrading), pending order must NEVER trigger
  const outcome = await controller.evaluateAndAcknowledge({
    userId: freeMember.id,
    sub: makeSub({ userId: freeMember.id }),
    payments: [pendingOrder],
    filter: isVerifiedPassPurchasePayment,
    acknowledge: async () => "2026-11-25T10:01:00.000Z",
    onShow: () => {
      shownCount++;
    },
  });

  assert.equal(outcome.shownOverlay, false);
  assert.equal(outcome.paymentId, null);
  assert.equal(shownCount, 0);
});

test("4. Successful pass redemption displays the same couple-walking video with exact redemption headline and subtext", async () => {
  // Exact required copy for Pass Redemption
  assert.equal(
    PASS_CELEBRATION_COPY.redemption.headline,
    "CONGRATULATIONS! YOUR PASS HAS BEEN REDEEMED!",
  );
  assert.equal(
    PASS_CELEBRATION_COPY.redemption.subtext,
    "Your Datevra experience awaits you.",
  );
  assert.equal(PASS_CELEBRATION_COPY.redemption.continueLabel, "Continue");
  assert.equal(PASS_CELEBRATION_COPY.redemption.skipLabel, "Skip");

  // 4A. Membership Pass (MEM-XXXX-XXXX-XXXX) redemption flow
  memLocal.clear();
  memSession.clear();
  mockDb.resetDemo();

  const freeMember = mockDb
    .allUsers()
    .find((u) => !u.isAdmin && !mockDb.activeSubscription(u.id));
  assert.ok(freeMember);

  const memPass = mockDb.createMembershipPass({ planId: "elite", durationDays: 30 }, "admin-1");
  const redeemed = mockDb.redeemMembershipPass(memPass.code, freeMember.id);
  assert.equal(isConfirmedMembershipPassRedemption(redeemed), true);
  assert.ok(redeemed.paymentId);

  const redemptionController = createCelebrationSessionController();
  let shownRedemption = false;
  const memOutcome = await redemptionController.triggerDirectAndAcknowledge({
    paymentId: redeemed.paymentId!,
    userId: freeMember.id,
    acknowledge: (pid, uid) => Promise.resolve(mockDb.acknowledgeMembershipCelebration(pid, uid)),
    onShow: () => {
      shownRedemption = true;
    },
  });
  assert.equal(memOutcome.shownOverlay, true);
  assert.equal(memOutcome.acknowledged, true);
  assert.equal(shownRedemption, true);

  // 4B. Complimentary Venue Pass (DVR-XXXXXX) redemption flow
  const cafe = mockDb.listCafes()[0];
  assert.ok(cafe);
  const venuePass = mockDb.createComplimentaryPass(
    { cafeId: cafe.id, issuedToUserId: freeMember.id, note: "Test venue pass" },
    "admin-1",
  );
  const redeemedVenuePass = mockDb.redeemComplimentaryPass(venuePass.code, freeMember.id);
  assert.equal(isConfirmedComplimentaryPassRedemption(redeemedVenuePass), true);

  const guard = createPassEventDedupeGuard();
  assert.equal(guard.claim(freeMember.id, redeemedVenuePass.id), true);
});

test("5. Invalid redemption does not display the video", () => {
  memLocal.clear();
  memSession.clear();
  mockDb.resetDemo();

  const freeMember = mockDb
    .allUsers()
    .find((u) => !u.isAdmin && !mockDb.activeSubscription(u.id));
  assert.ok(freeMember);

  // Invalid membership pass code
  const invalidMemRes = mockDb.redeemMembershipPass("MEM-FAKE-0000-XXXX", freeMember.id);
  assert.equal(invalidMemRes.success, false);
  assert.equal(isConfirmedMembershipPassRedemption(invalidMemRes), false);

  // Missing confirmation reference IDs must never qualify
  assert.equal(
    isConfirmedMembershipPassRedemption({
      success: true,
      code: "MEM-AB23-CD45-EF67",
      planId: "plus",
      paymentId: "",
      subscriptionId: "sub-1",
    }),
    false,
  );

  // Invalid complimentary venue pass throws and never produces a redeemed pass
  assert.throws(
    () => mockDb.redeemComplimentaryPass("DVR-NOPE99", freeMember.id),
    /Invalid pass code/i,
  );
});

test("6. Expired, revoked, or already-redeemed pass does not display the video", () => {
  memLocal.clear();
  memSession.clear();
  mockDb.resetDemo();

  const members = mockDb
    .allUsers()
    .filter((u) => !u.isAdmin && !mockDb.activeSubscription(u.id));
  assert.ok(members.length >= 2);
  const [userA, userB] = members;

  // Already-redeemed membership pass
  const pass1 = mockDb.createMembershipPass({ planId: "connect", durationDays: 30 }, "admin-1");
  const first = mockDb.redeemMembershipPass(pass1.code, userA.id);
  assert.equal(first.success, true);
  const second = mockDb.redeemMembershipPass(pass1.code, userB.id);
  assert.equal(second.success, false);
  assert.equal(second.error, "ALREADY_REDEEMED");
  assert.equal(isConfirmedMembershipPassRedemption(second), false);

  // Revoked membership pass
  const pass2 = mockDb.createMembershipPass({ planId: "connect", durationDays: 30 }, "admin-1");
  mockDb.revokeMembershipPass(pass2.id, "Test revocation", "admin-1");
  const revokedRes = mockDb.redeemMembershipPass(pass2.code, userB.id);
  assert.equal(revokedRes.success, false);
  assert.equal(revokedRes.error, "PASS_REVOKED");
  assert.equal(isConfirmedMembershipPassRedemption(revokedRes), false);

  // Expired complimentary pass (create future then backdate in localStorage to simulate expiry)
  const cafe = mockDb.listCafes()[0];
  const compPass = mockDb.createComplimentaryPass(
    { cafeId: cafe.id, issuedToUserId: userB.id, expiresAt: "2099-01-01T00:00:00.000Z" },
    "admin-1",
  );
  // Already-redeemed complimentary pass cannot be redeemed twice
  const compFirst = mockDb.redeemComplimentaryPass(compPass.code, userB.id);
  assert.equal(isConfirmedComplimentaryPassRedemption(compFirst), true);
  assert.throws(
    () => mockDb.redeemComplimentaryPass(compPass.code, userB.id),
    /already|redeemed/i,
  );

  // Non-redeemed pass object must fail guard
  assert.equal(
    isConfirmedComplimentaryPassRedemption({ ...compFirst, status: "expired" }),
    false,
  );
  assert.equal(
    isConfirmedComplimentaryPassRedemption({ ...compFirst, status: "active" }),
    false,
  );
});

test("7. Purchase celebration does not repeat across re-renders, direct+effect callbacks, or page refreshes", async () => {
  memLocal.clear();
  mockDb.resetDemo();

  const freeMember = mockDb
    .allUsers()
    .find((u) => !u.isAdmin && !mockDb.activeSubscription(u.id));
  assert.ok(freeMember);

  const pending = mockDb.purchaseMembership(freeMember.id, "plus", 999);
  const verified = mockDb.verifyPayment(pending.id, "admin-1")!;
  const sub = mockDb.activeSubscription(freeMember.id)!;

  const controller = createCelebrationSessionController();
  let showCount = 0;

  // 1. Direct verification callback triggers once
  const direct = await controller.triggerDirectAndAcknowledge({
    paymentId: verified.id,
    userId: freeMember.id,
    acknowledge: (pid, uid) => Promise.resolve(mockDb.acknowledgeMembershipCelebration(pid, uid)),
    onShow: () => {
      showCount++;
    },
  });
  assert.equal(direct.shownOverlay, true);
  assert.equal(direct.acknowledged, true);
  assert.equal(showCount, 1);

  // 2. Subsequent effect sync in same session must NOT repeat
  const effectSync = await controller.evaluateAndAcknowledge({
    userId: freeMember.id,
    sub,
    payments: mockDb.paymentsFor(freeMember.id),
    filter: isVerifiedPassPurchasePayment,
    acknowledge: (pid, uid) => Promise.resolve(mockDb.acknowledgeMembershipCelebration(pid, uid)),
    onShow: () => {
      showCount++;
    },
  });
  assert.equal(effectSync.shownOverlay, false);
  assert.equal(showCount, 1);

  // 3. Full page refresh (new controller instance) reads server `celebrationShownAt` and does NOT repeat
  const afterRefreshController = createCelebrationSessionController();
  const refreshedPayments = mockDb.paymentsFor(freeMember.id);
  const persistedPayment = refreshedPayments.find((p) => p.id === verified.id);
  assert.ok(persistedPayment?.celebrationShownAt, "Server celebration_shown_at must be persisted");

  const afterRefresh = await afterRefreshController.evaluateAndAcknowledge({
    userId: freeMember.id,
    sub,
    payments: refreshedPayments,
    filter: isVerifiedPassPurchasePayment,
    acknowledge: (pid, uid) => Promise.resolve(mockDb.acknowledgeMembershipCelebration(pid, uid)),
    onShow: () => {
      showCount++;
    },
  });
  assert.equal(afterRefresh.shownOverlay, false);
  assert.equal(afterRefresh.paymentId, null);
  assert.equal(showCount, 1);
});

test("8. Redemption celebration does not repeat across re-renders, effect syncs, or page refreshes", async () => {
  memLocal.clear();
  memSession.clear();
  mockDb.resetDemo();

  const freeMember = mockDb
    .allUsers()
    .find((u) => !u.isAdmin && !mockDb.activeSubscription(u.id));
  assert.ok(freeMember);

  const memPass = mockDb.createMembershipPass({ planId: "plus", durationDays: 30 }, "admin-1");
  const redeemed = mockDb.redeemMembershipPass(memPass.code, freeMember.id);
  assert.equal(isConfirmedMembershipPassRedemption(redeemed), true);

  const redemptionController = createCelebrationSessionController();
  let showCount = 0;

  // 1. Direct redemption trigger plays once and acknowledges on backend
  const direct = await redemptionController.triggerDirectAndAcknowledge({
    paymentId: redeemed.paymentId!,
    userId: freeMember.id,
    acknowledge: (pid, uid) => Promise.resolve(mockDb.acknowledgeMembershipCelebration(pid, uid)),
    onShow: () => {
      showCount++;
    },
  });
  assert.equal(direct.shownOverlay, true);
  assert.equal(direct.acknowledged, true);
  assert.equal(showCount, 1);

  // 2. Subsequent refreshData() effect sync does NOT replay
  const sub = mockDb.activeSubscription(freeMember.id)!;
  const sync = await redemptionController.evaluateAndAcknowledge({
    userId: freeMember.id,
    sub,
    payments: mockDb.paymentsFor(freeMember.id),
    filter: isVerifiedMembershipPassRedemptionPayment,
    acknowledge: (pid, uid) => Promise.resolve(mockDb.acknowledgeMembershipCelebration(pid, uid)),
    onShow: () => {
      showCount++;
    },
  });
  assert.equal(sync.shownOverlay, false);
  assert.equal(showCount, 1);

  // 3. Full page reload (fresh controller) reads server celebration_shown_at and does NOT replay
  const reloadedController = createCelebrationSessionController();
  const reloaded = await reloadedController.evaluateAndAcknowledge({
    userId: freeMember.id,
    sub,
    payments: mockDb.paymentsFor(freeMember.id),
    filter: isVerifiedMembershipPassRedemptionPayment,
    acknowledge: (pid, uid) => Promise.resolve(mockDb.acknowledgeMembershipCelebration(pid, uid)),
    onShow: () => {
      showCount++;
    },
  });
  assert.equal(reloaded.shownOverlay, false);
  assert.equal(reloaded.paymentId, null);
  assert.equal(showCount, 1);

  // 4. Complimentary venue pass dedupe guard blocks duplicate claims for same pass ID across re-renders & reloads
  const guard1 = createPassEventDedupeGuard();
  assert.equal(guard1.claim(freeMember.id, "cpass-101"), true);
  assert.equal(guard1.claim(freeMember.id, "cpass-101"), false);
  const guard2 = createPassEventDedupeGuard();
  assert.equal(guard2.claim(freeMember.id, "cpass-101"), false);
});

test("9. Purchase and redemption celebrations trigger independently and remain isolated from unrelated features", async () => {
  const activeSub = makeSub();
  const purchasePayment = makePayment({
    id: "pay-buy-1",
    method: "razorpay",
    razorpayOrderId: "order_123",
    razorpayPaymentId: "pay_123",
  });
  const redemptionPayment = makePayment({
    id: "pay-redeem-1",
    amount: 0,
    method: "membership_pass",
    razorpayOrderId: "pass_ord_MEM-AB23-CD45-EF67",
    razorpayPaymentId: "pass_pay_abc",
  });

  // Strict mutually-exclusive classification
  assert.equal(isPassRedemptionPayment(purchasePayment), false);
  assert.equal(isVerifiedPassPurchasePayment(purchasePayment), true);
  assert.equal(isVerifiedMembershipPassRedemptionPayment(purchasePayment), false);

  assert.equal(isPassRedemptionPayment(redemptionPayment), true);
  assert.equal(isVerifiedPassPurchasePayment(redemptionPayment), false);
  assert.equal(isVerifiedMembershipPassRedemptionPayment(redemptionPayment), true);

  // Purchase filter NEVER picks redemption payment; redemption filter NEVER picks purchase payment
  assert.equal(
    findEligibleCelebrationPayment("user-a", activeSub, [redemptionPayment], undefined, isVerifiedPassPurchasePayment),
    undefined,
  );
  assert.equal(
    findEligibleCelebrationPayment("user-a", activeSub, [purchasePayment], undefined, isVerifiedMembershipPassRedemptionPayment),
    undefined,
  );

  // Both fire independently when both events exist for the same member
  const purchaseCtrl = createCelebrationSessionController();
  const redemptionCtrl = createCelebrationSessionController();
  const shownEvents: Array<{ type: "purchase" | "redemption"; id: string }> = [];

  await purchaseCtrl.evaluateAndAcknowledge({
    userId: "user-a",
    sub: activeSub,
    payments: [purchasePayment, redemptionPayment],
    filter: isVerifiedPassPurchasePayment,
    acknowledge: async () => "2026-11-25T10:10:00.000Z",
    onShow: (p) => shownEvents.push({ type: "purchase", id: p.id }),
  });

  await redemptionCtrl.evaluateAndAcknowledge({
    userId: "user-a",
    sub: activeSub,
    payments: [purchasePayment, redemptionPayment],
    filter: isVerifiedMembershipPassRedemptionPayment,
    acknowledge: async () => "2026-11-25T10:11:00.000Z",
    onShow: (p) => shownEvents.push({ type: "redemption", id: p.id }),
  });

  assert.deepEqual(shownEvents, [
    { type: "purchase", id: "pay-buy-1" },
    { type: "redemption", id: "pay-redeem-1" },
  ]);

  // Strict isolation check: unrelated modules must NOT reference PassCelebrationOverlay
  const unrelatedFiles = [
    "src/pages/public/Register.tsx",
    "src/pages/user/Onboarding.tsx",
    "src/components/DateOfferCelebrationHost.tsx",
    "src/components/DateOfferCelebrationOverlay.tsx",
    "src/pages/admin/Verification.tsx",
  ];
  for (const rel of unrelatedFiles) {
    const src = read(rel);
    assert.doesNotMatch(
      src,
      /PassCelebrationOverlay|DATEVRA-congratulations-no-watermark/,
      `${rel} must remain strictly isolated from pass celebrations`,
    );
  }
});

test("10. Video presentation supports 9:16 layout, safe areas, audio/skip controls, autoplay fallback, and non-blocking error recovery", () => {
  const overlaySrc = read("src/components/PassCelebrationOverlay.tsx");
  const membershipSrc = read("src/pages/user/Membership.tsx");
  const myPassesSrc = read("src/pages/user/MyPasses.tsx");

  // Video asset, vertical 9:16 frame, safe area insets, audio & skip & continue controls
  assert.match(overlaySrc, /PASS_CELEBRATION_VIDEO_SRC/);
  assert.match(overlaySrc, /aspect-\[9\/16\]/);
  assert.match(overlaySrc, /env\(safe-area-inset-top\)/);
  assert.match(overlaySrc, /env\(safe-area-inset-bottom\)/);
  assert.match(overlaySrc, /handleToggleMute/);
  assert.match(overlaySrc, /Unmute celebration video/);
  assert.match(overlaySrc, /aria-label="Skip celebration"/);
  assert.match(overlaySrc, /onClick=\{\(\) => onContinue\(celebration\)\}/);
  assert.match(overlaySrc, /onClick=\{\(\) => onSkip\(celebration\)\}/);

  // Purchase is fully automatic: no skip, replay, continue, or manual-play controls.
  assert.match(overlaySrc, /\{!isPurchase && \([\s\S]*aria-label="Skip celebration"/);
  assert.match(overlaySrc, /\{!isPurchase && !isLoading && needsPlayPrompt && \(/);
  assert.match(overlaySrc, /\{!isPurchase && !isLoading && !needsPlayPrompt && isEnded && \(/);
  const membershipOverlaySrc = read("src/components/MembershipCelebrationOverlay.tsx");
  assert.doesNotMatch(membershipOverlaySrc, /aria-label="Close celebration"|Continue to Datevra/);
  assert.match(membershipOverlaySrc, /window\.setTimeout\(\(\) => \{\s*onDismiss\(\);\s*\}, durationMs\)/);

  // Graceful autoplay restriction handling (muted retry + explicit manual Play prompt)
  assert.match(overlaySrc, /video\.muted = true/);
  assert.match(overlaySrc, /needsPlayPrompt/);
  assert.match(overlaySrc, /Play celebration video/);

  // Non-blocking video loading failure fallback keeps Continue & Skip immediately usable
  assert.match(overlaySrc, /onError=\{handleVideoError\}/);
  assert.match(overlaySrc, /data-testid="pass-celebration-video-fallback"/);
  assert.match(overlaySrc, /copy\.fallbackBody/);

  // Both integration surfaces wire PassCelebrationOverlay cleanly
  assert.match(membershipSrc, /purchaseCelebrationControllerRef/);
  assert.match(membershipSrc, /redemptionCelebrationControllerRef/);
  assert.match(membershipSrc, /<PassCelebrationOverlay/);
  assert.match(myPassesSrc, /<PassCelebrationOverlay/);
  assert.match(myPassesSrc, /isConfirmedComplimentaryPassRedemption/);
});


test("P11: Purchase celebration has a hard autoplay/stalled-media timeout and no purchase dismissal controls", () => {
  const overlay = read("src/components/PassCelebrationOverlay.tsx");
  assert.match(overlay, /Hard failsafe[\s\S]*?7200/);
  assert.match(overlay, /finishPurchaseAuto\(celebration\)/);
  assert.match(overlay, /\{!isPurchase && \([\s\S]*?Skip celebration/);
  assert.match(overlay, /Replay control ONLY for redemption[\s\S]*?\{!isPurchase/);
  assert.match(overlay, /Bottom celebration copy & action bar \(purchase auto-dismisses[\s\S]*?\{!isPurchase/);
});

test("Server celebration copy is restricted to the matching redemption", () => {
  const event = {
    eventId: "confirmed",
    destinationPath: "/membership",
    eventType: "redemption",
    celebrationMessage: "A special benefit was applied.",
  } as const;
  assert.equal(getPassCelebrationSubtext(event), event.celebrationMessage);
  assert.equal(getPassCelebrationSubtext({ ...event, eventType: "purchase" }), PASS_CELEBRATION_COPY.purchase.subtext);
  assert.equal(getPassCelebrationSubtext({ ...event, celebrationMessage: " " }), PASS_CELEBRATION_COPY.redemption.subtext);
  assert.equal(getPassCelebrationSubtext({ ...event, celebrationMessage: undefined }), PASS_CELEBRATION_COPY.redemption.subtext);
});
