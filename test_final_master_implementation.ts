import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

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

import * as mockDb from "./src/lib/mockDb";
import { DEMO_CAFE_IDS, GENUINE_DELHI_CAFE_IDS, isDemoCafe, sanitizeCafeList } from "./src/lib/cafeFilter";
import { PASS_CELEBRATION_VIDEO_SRC } from "./src/lib/passCelebration";
import { RAZORPAY_CHECKOUT_SCRIPT_URL, RazorpayCheckoutError } from "./src/lib/razorpay";
import type { Cafe } from "./src/lib/types";

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

function resetState() {
  mockDb.resetDemo();
}

// ============================================================================
// CATEGORY 1 — PERMANENT MEMBERSHIP PASSES & QUEUED HIGHER-TIER REDEMPTION
// ============================================================================

test("Category 1.1: Admin-created membership passes are permanent (expiresAt === null) and never auto-expire unused", () => {
  resetState();
  const pass = mockDb.createMembershipPass(
    {
      planId: "connect",
      durationDays: 30,
      expiresAt: new Date(Date.now() - 86_400_000).toISOString(), // even if caller passes a past date, server ignores it
      note: "Permanent VIP invite",
    },
    "admin-1",
  );

  assert.equal(pass.status, "active");
  assert.equal(pass.expiresAt, null, "Membership pass must NEVER carry a creation expiry date");
  assert.equal(pass.durationDays, 30);

  const listed = mockDb.listMembershipPasses().find((p) => p.id === pass.id);
  assert.ok(listed);
  assert.equal(listed.status, "active");
  assert.equal(listed.expiresAt, null);
});

test("Category 1.2: Legacy unused 'expired' membership passes are safely recovered while redeemed/revoked stay unredeemable", () => {
  resetState();
  const activePass = mockDb.createMembershipPass({ planId: "connect", durationDays: 30 }, "admin-1");
  const revokedPass = mockDb.createMembershipPass({ planId: "plus", durationDays: 30 }, "admin-1");
  mockDb.revokeMembershipPass(revokedPass.id, "admin-1", "Test revocation");

  // Simulate legacy DB state where an unused pass was previously marked 'expired'
  const raw = localStorage.getItem("datevra-db-v1");
  assert.ok(raw);
  const parsed = JSON.parse(raw);
  const target = parsed.membershipPasses.find((p: { id: string }) => p.id === activePass.id);
  target.status = "expired";
  target.expiresAt = new Date(Date.now() - 10 * 86_400_000).toISOString();
  localStorage.setItem("datevra-db-v1", JSON.stringify(parsed));

  const recovered = mockDb.listMembershipPasses().find((p) => p.id === activePass.id);
  assert.ok(recovered);
  assert.equal(recovered.status, "active", "Unused legacy expired pass must recover to active");
  assert.equal(recovered.expiresAt, null);

  const stillRevoked = mockDb.listMembershipPasses().find((p) => p.id === revokedPass.id);
  assert.ok(stillRevoked);
  assert.equal(stillRevoked.status, "revoked", "Revoked pass must NEVER be recovered");

  // Redeeming the recovered pass succeeds for a free member
  const freeUser = mockDb.listProfiles().find((u) => !u.plan && !u.isAdmin);
  assert.ok(freeUser);
  const res = mockDb.redeemMembershipPass(activePass.code, freeUser.id);
  assert.equal(res.success, true);
  if (res.success) {
    assert.equal(res.queued, false);
    assert.equal(res.planId, "connect");
  }

  // Attempting to redeem the revoked pass fails
  const revRes = mockDb.redeemMembershipPass(revokedPass.code, freeUser.id);
  assert.equal(revRes.success, false);
  if (!revRes.success) {
    assert.equal(revRes.error, "PASS_REVOKED");
  }
});

test("Category 1.3: Higher-tier redemption queues 'scheduled' without losing active lower-tier days and activates automatically offline", () => {
  resetState();
  const freeUser = mockDb.listProfiles().find((u) => !u.plan && !u.isAdmin);
  assert.ok(freeUser, "Expected at least one free member in seed data");

  // Step 1: Redeem Select (30 days) -> activates immediately
  const selectPass = mockDb.createMembershipPass({ planId: "connect", durationDays: 30 }, "admin-1");
  const r1 = mockDb.redeemMembershipPass(selectPass.code, freeUser.id);
  assert.equal(r1.success, true);
  if (!r1.success) return;
  assert.equal(r1.queued, false);
  assert.equal(r1.activePlanId, "connect");

  const activeAfterSelect = mockDb.activeSubscription(freeUser.id);
  assert.ok(activeAfterSelect);
  assert.equal(activeAfterSelect.planId, "connect");
  assert.equal(activeAfterSelect.status, "active");
  const selectEndIso = activeAfterSelect.expiresAt!;

  // Step 2: Redeem higher-tier Signature (30 days) while Select is active -> queues 'scheduled'
  const sigPass = mockDb.createMembershipPass({ planId: "plus", durationDays: 30 }, "admin-1");
  const r2 = mockDb.redeemMembershipPass(sigPass.code, freeUser.id);
  assert.equal(r2.success, true);
  if (!r2.success) return;
  assert.equal(r2.queued, true, "Higher-tier pass must queue instead of overwriting active Select days");
  assert.equal(r2.planId, "plus");
  assert.equal(r2.activePlanId, "connect", "Visible active plan must stay on Select until activation");
  assert.equal(r2.startsAt, selectEndIso, "Queued Signature must start immediately when Select ends");

  // Verify profile still reflects active Select (not prematurely Signature)
  const profileMid = mockDb.getUser(freeUser.id);
  assert.equal(profileMid?.plan, "connect");

  // Step 3: Chain a Privé (15 days) pass behind Signature
  const privePass = mockDb.createMembershipPass({ planId: "elite", durationDays: 15 }, "admin-1");
  const r3 = mockDb.redeemMembershipPass(privePass.code, freeUser.id);
  assert.equal(r3.success, true);
  if (!r3.success) return;
  assert.equal(r3.queued, true);
  assert.equal(r3.startsAt, r2.expiresAt, "Privé must chain strictly after queued Signature ends");

  // Step 4: Redeem ANOTHER same-tier Select (10 days) pass -> extends Select AND shifts both queued upgrades forward!
  const selectExtPass = mockDb.createMembershipPass({ planId: "connect", durationDays: 10 }, "admin-1");
  const r4 = mockDb.redeemMembershipPass(selectExtPass.code, freeUser.id);
  assert.equal(r4.success, true);
  if (!r4.success) return;
  assert.equal(r4.queued, false);

  const subsAfterExt = mockDb.subscriptionsFor(freeUser.id);
  const extendedSelect = subsAfterExt.find((s) => s.status === "active");
  const shiftedSig = subsAfterExt.find((s) => s.status === "scheduled" && s.planId === "plus");
  const shiftedPrive = subsAfterExt.find((s) => s.status === "scheduled" && s.planId === "elite");
  assert.ok(extendedSelect && shiftedSig && shiftedPrive);
  assert.equal(shiftedSig.startedAt, extendedSelect.expiresAt, "Queued Signature must shift forward with extended Select");
  assert.equal(shiftedPrive.startedAt, shiftedSig.expiresAt, "Queued Privé must stay chained after shifted Signature");

  // Step 5: Automatic offline activation right after extended Select ends -> Signature becomes active!
  const tAfterSelect = new Date(new Date(extendedSelect.expiresAt!).getTime() + 60_000);
  const act1 = mockDb.activateDueScheduledSubscriptions(freeUser.id, tAfterSelect);
  assert.equal(act1.activatedCount, 1);
  assert.equal(act1.expiredCount, 1);

  const afterSelectProfile = mockDb.getUser(freeUser.id);
  assert.equal(afterSelectProfile?.plan, "plus", "Signature must auto-activate even if user was offline");

  // Step 6: Automatic offline activation right after Signature ends -> Privé becomes active!
  const tAfterSig = new Date(new Date(shiftedSig.expiresAt!).getTime() + 60_000);
  const act2 = mockDb.activateDueScheduledSubscriptions(freeUser.id, tAfterSig);
  assert.equal(act2.activatedCount, 1);

  const afterSigProfile = mockDb.getUser(freeUser.id);
  assert.equal(afterSigProfile?.plan, "elite", "Privé must auto-activate when Signature ends");
});

test("Category 1.4: Downgrade, assignment, and single-use protections remain enforced", () => {
  resetState();
  const users = mockDb.listProfiles().filter((u) => !u.plan && !u.isAdmin);
  assert.ok(users.length >= 2);
  const [u1, u2] = users;

  // Activate Signature for u1
  const sigPass = mockDb.createMembershipPass({ planId: "plus", durationDays: 30, issuedToUserId: u1.id }, "admin-1");

  // Wrong user cannot redeem assigned pass
  const wrongUserRes = mockDb.redeemMembershipPass(sigPass.code, u2.id);
  assert.equal(wrongUserRes.success, false);
  if (!wrongUserRes.success) assert.equal(wrongUserRes.error, "NOT_ASSIGNED_TO_CALLER");

  // Assigned user redeems successfully
  const okRes = mockDb.redeemMembershipPass(sigPass.code, u1.id);
  assert.equal(okRes.success, true);

  // Replay fails with ALREADY_REDEEMED
  const replayRes = mockDb.redeemMembershipPass(sigPass.code, u1.id);
  assert.equal(replayRes.success, false);
  if (!replayRes.success) assert.equal(replayRes.error, "ALREADY_REDEEMED");

  // Lower-tier Select pass rejected while Signature is active
  const lowerPass = mockDb.createMembershipPass({ planId: "connect", durationDays: 30 }, "admin-1");
  const downgradeRes = mockDb.redeemMembershipPass(lowerPass.code, u1.id);
  assert.equal(downgradeRes.success, false);
  if (!downgradeRes.success) assert.equal(downgradeRes.error, "DOWNGRADE_NOT_PERMITTED");
});

// ============================================================================
// CATEGORY 2 — ADMIN REMOVALS & DEMO CAFÉ CLEANUP
// ============================================================================

test("Category 2.1: Manual profile verification is completely removed from Admin navigation, routes, overview, and users actions", () => {
  const appSrc = readRepoFile("src/App.tsx");
  const layoutSrc = readRepoFile("src/components/layout.tsx");
  const overviewSrc = readRepoFile("src/pages/admin/Overview.tsx");
  const usersSrc = readRepoFile("src/pages/admin/Users.tsx");

  assert.equal(appSrc.includes("admin/verification"), false, "App.tsx must not expose /admin/verification route");
  assert.equal(appSrc.includes("AdminVerification"), false, "App.tsx must not import AdminVerification");
  assert.equal(layoutSrc.includes("/admin/verification"), false, "Admin sidebar must not link to /admin/verification");
  assert.equal(overviewSrc.includes("/admin/verification"), false, "Admin Overview must not link to /admin/verification");
  assert.equal(usersSrc.includes("setUserVerified"), false, "Admin Users must not expose manual verification mutations");
  assert.equal(usersSrc.includes("Verify Profile"), false, "Admin Users modal must not render Verify Profile button");
  assert.equal(usersSrc.includes("Revoke Verification"), false, "Admin Users modal must not render Revoke Verification button");
  // Read-only verified badge preserved so existing verified member records remain visible
  assert.ok(usersSrc.includes("Verified"), "Read-only verified status display must remain intact");
});

test("Category 2.2: Commission percentage options/columns are removed from Admin Cafes, Commissions, and Partnerships", () => {
  const cafesSrc = readRepoFile("src/pages/admin/Cafes.tsx");
  const commissionsSrc = readRepoFile("src/pages/admin/Commissions.tsx");
  const partnershipsSrc = readRepoFile("src/pages/admin/Partnerships.tsx");

  assert.equal(cafesSrc.includes("Historical Rate"), false, "Cafes form must not show commission percentage field");
  assert.equal(cafesSrc.includes("commissionPct%"), false);
  assert.ok(cafesSrc.includes("commissionPct: 0"), "New cafés must default commissionPct to 0");
  assert.equal(commissionsSrc.includes("Historical Rate"), false, "Commissions table must not show percentage column");
  assert.equal(partnershipsSrc.includes("Commission %"), false, "Partnerships table/CSV must not show Commission %");
});

test("Category 2.3: All 6 demo cafés are stripped and all 3 real Delhi cafés are preserved", () => {
  resetState();
  const cafes = mockDb.listCafes();
  assert.equal(cafes.length, 3);
  for (const demoId of DEMO_CAFE_IDS) {
    assert.equal(cafes.some((c) => c.id === demoId), false, `Demo café ${demoId} must not appear`);
    assert.equal(mockDb.getCafe(demoId), undefined, `getCafe(${demoId}) must return undefined`);
  }
  for (const realId of GENUINE_DELHI_CAFE_IDS) {
    assert.ok(cafes.some((c) => c.id === realId), `Real Delhi café ${realId} must be preserved`);
  }

  // Injecting synthetic demo cafés into sanitizeCafeList strips all of them
  const injected: Cafe[] = [
    ...cafes,
    {
      ...cafes[0],
      id: "c-roastery-mum",
      name: "Kala Ghoda Roastery",
      city: "Mumbai",
      address: "Kala Ghoda, Fort, Mumbai",
    },
    {
      ...cafes[0],
      id: "c-lodhi-del",
      name: "Lodhi Art House",
      city: "Delhi",
      address: "Lodhi Colony Market, New Delhi",
    },
  ];
  const clean = sanitizeCafeList(injected);
  assert.equal(clean.some((c) => isDemoCafe(c)), false);
  assert.equal(clean.length, 3);
});

// ============================================================================
// CATEGORY 3 — PRESERVED DATE SYSTEMS & MIGRATION 038 SEPARATION
// ============================================================================

test("Category 3.1: Admin manual date offers, admin invitations, and Migration 038 member invitations remain intact and strictly separate", () => {
  resetState();
  const realCafe = mockDb.listCafes()[0];
  assert.ok(realCafe && !isDemoCafe(realCafe));
  const members = mockDb.listProfiles().filter((u) => !u.isAdmin);
  assert.ok(members.length >= 2);

  const futureDate = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const expId = mockDb.listExperiences()[0]?.id ?? "exp-1";

  // Admin Manual Date Offer
  const manual = mockDb.createManualDateOffer(
    {
      userAId: members[0].id,
      userBId: members[1].id,
      experienceId: expId,
      cafeId: realCafe.id,
      date: futureDate,
      time: "19:30",
      venue: realCafe.name,
      message: "Concierge curated evening",
    },
    "admin-1",
  );
  assert.equal(manual.cafeId, realCafe.id);
  assert.equal(manual.status, "pending");

  // Admin Date Invitation (Migration 030)
  const adminInv = mockDb.createDateInvitation(
    {
      title: "Curated Evening Invitation",
      invitationMode: "pair",
      userIds: [members[0].id, members[1].id],
      experienceId: expId,
      cafeId: realCafe.id,
      date: futureDate,
      time: "18:00",
      venue: realCafe.name,
      message: "Admin-coordinated invitation",
    },
    "admin-1",
  );
  assert.equal(adminInv.cafeId, realCafe.id);
  assert.equal(adminInv.status, "active");

  // Verify Migration files 024, 031, 038, 039 exist and 039 never recreates 038 tables
  assert.ok(fs.existsSync(path.resolve(process.cwd(), "db/migrations/024_subscription_operations_lock_order_and_cancellation_fix.sql")));
  assert.ok(fs.existsSync(path.resolve(process.cwd(), "db/migrations/031_membership_pass_revocation_and_celebration.sql")));
  assert.ok(fs.existsSync(path.resolve(process.cwd(), "db/migrations/038_member_date_invitations_and_reservations.sql")));
  const mig039 = readRepoFile("db/migrations/039_permanent_queued_membership_passes_and_cleanup.sql");
  assert.equal(/CREATE\s+TABLE[\s\S]*member_date_invitations/i.test(mig039), false, "Migration 039 must NOT recreate Migration 038 tables");
  assert.equal(/CREATE\s+TABLE[\s\S]*date_invitation_reservations/i.test(mig039), false, "Migration 039 must NOT recreate Migration 038 tables");
  assert.ok(mig039.includes("activate_due_scheduled_subscriptions"));
  assert.ok(mig039.includes("sync_my_membership_state"));
  assert.ok(mig039.includes("c-hot-stag-del"));
  assert.ok(mig039.includes("c-karmala-del"));
  assert.ok(mig039.includes("c-yumm-club-del"));
});

// ============================================================================
// CATEGORY 4 — RAZORPAY INTEGRATION, VIDEO CELEBRATION, AUTO-ZOOM & DOMAIN
// ============================================================================

test("Category 4.1: Razorpay Edge Functions support CORS preflight, HMAC verification, and client helper never exposes secrets", () => {
  const sharedSrc = readRepoFile("supabase/functions/_shared/supabase.ts");
  const createOrderSrc = readRepoFile("supabase/functions/create-order/index.ts");
  const verifyPaymentSrc = readRepoFile("supabase/functions/verify-payment/index.ts");
  const razorpayClientSrc = readRepoFile("src/lib/razorpay.ts");
  const membershipSrc = readRepoFile("src/pages/user/Membership.tsx");

  assert.ok(sharedSrc.includes("Access-Control-Allow-Origin"));
  assert.ok(sharedSrc.includes("corsPreflight"));
  assert.ok(createOrderSrc.includes('if (req.method === "OPTIONS") return corsPreflight()'));
  assert.ok(verifyPaymentSrc.includes('if (req.method === "OPTIONS") return corsPreflight()'));
  assert.ok(verifyPaymentSrc.includes("verifyRazorpayPaymentSignature"));
  assert.equal(RAZORPAY_CHECKOUT_SCRIPT_URL, "https://checkout.razorpay.com/v1/checkout.js");
  assert.equal(razorpayClientSrc.includes("RAZORPAY_KEY_SECRET"), true, "Only referenced in security doc comment");
  assert.equal(/process\.env|import\.meta\.env\.VITE_RAZORPAY_KEY_SECRET/.test(razorpayClientSrc), false);
  assert.ok(membershipSrc.includes("createRazorpayOrder"));
  assert.ok(membershipSrc.includes("openRazorpayCheckout"));
  assert.ok(membershipSrc.includes("verifyRazorpayPayment"));
  const err = new RazorpayCheckoutError("DISMISSED", "cancelled");
  assert.equal(err.code, "DISMISSED");
});

test("Category 4.2: Pass celebration video asset exists, auto-zoom protections are active, and datevra.com is removed from index.html", () => {
  const videoDiskPath = path.resolve(process.cwd(), "public", PASS_CELEBRATION_VIDEO_SRC.replace(/^\//, ""));
  assert.ok(fs.existsSync(videoDiskPath), `Expected celebration video asset at ${videoDiskPath}`);

  const indexHtml = readRepoFile("index.html");
  assert.equal(indexHtml.includes("datevra.com"), false, "index.html must not reference removed datevra.com domain");
  assert.equal(indexHtml.includes("maximum-scale=1"), false, "Accessible pinch-to-zoom must remain enabled");
  assert.equal(indexHtml.includes("user-scalable=no"), false, "Accessible pinch-to-zoom must remain enabled");

  const css = readRepoFile("src/index.css");
  assert.ok(css.includes("-webkit-text-size-adjust: 100%"));
  assert.ok(css.includes("text-size-adjust: 100%"));
  assert.ok(css.includes("(any-pointer: coarse)"));
  assert.ok(css.includes("font-size: 16px !important"));
});
