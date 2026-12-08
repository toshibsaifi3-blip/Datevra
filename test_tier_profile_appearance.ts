import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// tsx executes JSX using classic React.createElement unless global React is bound
(globalThis as unknown as { React: typeof React }).React = React;

import {
  isExpiryActive,
  isValidPlanId,
  PLAN_TO_TIER_KEY,
  resolveActivePlanId,
  resolveMembershipTier,
  TIER_APPEARANCE,
} from "./src/lib/membershipTier";
import { MembershipTierBadge, TierAccentBar } from "./src/components/MembershipTierBadge";
import { PlanBadge } from "./src/components/ui";
import { ProfileCard } from "./src/pages/user/Discover";
import { mapProfile, unmapProfilePatch } from "./src/lib/supabase/mappers";
import * as mockDb from "./src/lib/mockDb";
import { PLANS } from "./src/data/seed";
import type { PlanId, Subscription, UserProfile } from "./src/lib/types";

function makeProfile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: "u-test-1",
    email: "member@example.com",
    firstName: "Aarav",
    age: 27,
    gender: "man",
    interestedIn: "women",
    city: "Mumbai",
    bio: "Coffee roaster & vinyl collector.",
    interests: ["Coffee", "Music", "Travel"],
    hobbies: ["Photography", "Cycling", "Cooking"],
    relationshipIntent: "Long-term relationship",
    lifestyle: ["Non-smoker"],
    photos: ["https://example.com/photo-1.jpg"],
    verified: true,
    online: true,
    lastActive: new Date().toISOString(),
    profileComplete: 95,
    plan: null,
    planExpiresAt: null,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function makeSub(overrides: Partial<Subscription> = {}): Subscription {
  return {
    id: "sub-test-1",
    userId: "u-test-1",
    planId: "elite",
    status: "active",
    startedAt: new Date(Date.now() - 86400_000).toISOString(),
    expiresAt: new Date(Date.now() + 30 * 86400_000).toISOString(),
    autoRenew: true,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1–4. Exact Datevra Tier Mapping & Distinct Progressive Visual Identity
// ---------------------------------------------------------------------------
test("1. Free member renders NO visual FREE badge while resolving cleanly as free tier", () => {
  const freeUser = makeProfile({ plan: null, planExpiresAt: null });
  const tier = resolveMembershipTier(freeUser);
  assert.equal(tier.key, "free");
  assert.equal(tier.label, "FREE");
  assert.equal(tier.displayName, "Free");
  assert.equal(tier.rank, 0);
  assert.equal(tier.isPaid, false);
  assert.equal(tier.cardAccentClassName, "");
  assert.equal(tier.topAccentBarClassName, "");

  const html = renderToStaticMarkup(React.createElement(MembershipTierBadge, { profile: freeUser }));
  assert.equal(html, "", "Free tier must render no FREE badge or replacement label");

  const barHtml = renderToStaticMarkup(React.createElement(TierAccentBar, { tier }));
  assert.equal(barHtml, "", "Free tier renders no extra top shimmer bar");
});

test("2. Active Connect member (₹499) displays SELECT badge and subtle Select accent", () => {
  const connectPlan = PLANS.find((p) => p.id === "connect");
  assert.equal(connectPlan?.name, "Select");
  assert.equal(connectPlan?.price, 499);

  const future = new Date(Date.now() + 15 * 86400_000).toISOString();
  const selectUser = makeProfile({ plan: "connect", planExpiresAt: future });
  const tier = resolveMembershipTier(selectUser);
  assert.equal(tier.key, "select");
  assert.equal(tier.label, "SELECT");
  assert.equal(tier.displayName, "Select");
  assert.equal(tier.rank, 1);
  assert.equal(tier.isPaid, true);
  assert.ok(tier.cardAccentClassName.length > 0);
  assert.ok(tier.topAccentBarClassName.length > 0);

  const html = renderToStaticMarkup(React.createElement(MembershipTierBadge, { profile: selectUser }));
  assert.match(html, /data-tier="select"/);
  assert.match(html, /aria-label="Select membership"/);
  assert.match(html, />SELECT</);
});

test("3. Active Plus member (₹799) displays SIGNATURE badge and elevated Signature accent", () => {
  const plusPlan = PLANS.find((p) => p.id === "plus");
  assert.equal(plusPlan?.name, "Signature");
  assert.equal(plusPlan?.price, 799);

  const future = new Date(Date.now() + 20 * 86400_000).toISOString();
  const sigUser = makeProfile({ plan: "plus", planExpiresAt: future });
  const tier = resolveMembershipTier(sigUser);
  assert.equal(tier.key, "signature");
  assert.equal(tier.label, "SIGNATURE");
  assert.equal(tier.displayName, "Signature");
  assert.equal(tier.rank, 2);
  assert.equal(tier.isPaid, true);

  const html = renderToStaticMarkup(React.createElement(MembershipTierBadge, { profile: sigUser }));
  assert.match(html, /data-tier="signature"/);
  assert.match(html, /aria-label="Signature membership"/);
  assert.match(html, />SIGNATURE</);
});

test("4. Active Elite member (₹1,199) displays PRIVÉ badge and exclusive Privé visual treatment", () => {
  const elitePlan = PLANS.find((p) => p.id === "elite");
  assert.equal(elitePlan?.name, "Privé");
  assert.equal(elitePlan?.price, 1199);

  const future = new Date(Date.now() + 30 * 86400_000).toISOString();
  const priveUser = makeProfile({ plan: "elite", planExpiresAt: future });
  const tier = resolveMembershipTier(priveUser);
  assert.equal(tier.key, "prive");
  assert.equal(tier.label, "PRIVÉ");
  assert.equal(tier.displayName, "Privé");
  assert.equal(tier.rank, 3);
  assert.equal(tier.isPaid, true);
  assert.ok(tier.badgeClassName.includes("#f0dcae"));
  assert.ok(tier.cardAccentClassName.includes("#f0dcae"));

  const html = renderToStaticMarkup(React.createElement(MembershipTierBadge, { profile: priveUser }));
  assert.match(html, /data-tier="prive"/);
  assert.match(html, /aria-label="Privé membership"/);
  assert.match(html, />PRIVÉ</);
});

test("All four tiers have distinct visual styles and strictly progressive rank", () => {
  const keys = ["free", "select", "signature", "prive"] as const;
  const ranks = keys.map((k) => TIER_APPEARANCE[k].rank);
  assert.deepEqual(ranks, [0, 1, 2, 3]);

  const badgeStyles = new Set(keys.map((k) => TIER_APPEARANCE[k].badgeClassName));
  const overlayStyles = new Set(keys.map((k) => TIER_APPEARANCE[k].overlayBadgeClassName));
  const cardStyles = new Set(keys.map((k) => TIER_APPEARANCE[k].cardAccentClassName));
  const ringStyles = new Set(keys.map((k) => TIER_APPEARANCE[k].avatarRingClassName));
  assert.equal(badgeStyles.size, 4);
  assert.equal(overlayStyles.size, 4);
  assert.equal(cardStyles.size, 4);
  assert.equal(ringStyles.size, 4);
  assert.deepEqual(PLAN_TO_TIER_KEY, {
    connect: "select",
    plus: "signature",
    elite: "prive",
  });
});

// ---------------------------------------------------------------------------
// 5. Expired Paid Membership Falls Back Safely to FREE
// ---------------------------------------------------------------------------
test("5. Expired paid membership falls back to FREE (profile expiry, expired sub, cancelled sub)", () => {
  const pastIso = new Date(Date.now() - 60_000).toISOString();

  // Expired profile.planExpiresAt
  for (const plan of ["connect", "plus", "elite"] as PlanId[]) {
    const expiredProfile = makeProfile({ plan, planExpiresAt: pastIso });
    assert.equal(resolveActivePlanId(expiredProfile), null);
    assert.equal(resolveMembershipTier(expiredProfile).label, "FREE");

    const html = renderToStaticMarkup(
      React.createElement(MembershipTierBadge, { profile: expiredProfile }),
    );
    assert.equal(html, "", "Expired membership falling back to free must render no FREE badge");
    assert.doesNotMatch(html, /FREE|SELECT|SIGNATURE|PRIVÉ/);
  }

  // Expired authoritative Subscription overrides stale profile.plan
  const staleProfile = makeProfile({ plan: "elite", planExpiresAt: null });
  const expiredSub = makeSub({ planId: "elite", status: "active", expiresAt: pastIso });
  assert.equal(resolveMembershipTier(staleProfile, { subscription: expiredSub }).label, "FREE");

  const cancelledSub = makeSub({ planId: "plus", status: "cancelled" });
  assert.equal(resolveMembershipTier(staleProfile, { subscription: cancelledSub }).label, "FREE");

  const statusExpiredSub = makeSub({ planId: "connect", status: "expired" });
  assert.equal(
    resolveMembershipTier(staleProfile, { subscription: statusExpiredSub }).label,
    "FREE",
  );

  // Active lifetime subscription (expiresAt: null) stays active
  const lifetimeSub = makeSub({ planId: "elite", status: "active", expiresAt: null });
  assert.equal(resolveMembershipTier(staleProfile, { subscription: lifetimeSub }).label, "PRIVÉ");
});

// ---------------------------------------------------------------------------
// 6. Missing / Null / Corrupted Membership Data Falls Back Safely to FREE
// ---------------------------------------------------------------------------
test("6. Missing, null, undefined, or unrecognized membership data falls back to FREE safely", () => {
  assert.equal(isValidPlanId("connect"), true);
  assert.equal(isValidPlanId("plus"), true);
  assert.equal(isValidPlanId("elite"), true);
  assert.equal(isValidPlanId("gold"), false);
  assert.equal(isValidPlanId(""), false);
  assert.equal(isValidPlanId(null), false);
  assert.equal(isValidPlanId(undefined), false);

  assert.equal(isExpiryActive("not-a-valid-date"), false);
  assert.equal(isExpiryActive(""), false);
  assert.equal(isExpiryActive("   "), false);

  const cases = [
    null,
    undefined,
    "",
    "gold",
    "vip",
    { plan: undefined, planExpiresAt: undefined },
    { plan: null, planExpiresAt: null },
    { plan: "unknown_plan", planExpiresAt: null },
    { plan: "elite", planExpiresAt: "invalid-date-string" },
    { plan: "plus", planExpiresAt: "" },
  ];

  for (const c of cases) {
    const tier = resolveMembershipTier(c);
    assert.equal(tier.key, "free");
    assert.equal(tier.label, "FREE");
  }

  // Supabase mapProfile normalizes invalid & expired DB rows to null (FREE)
  const mappedInvalid = mapProfile({ id: "u1", first_name: "Test", plan_id: "bogus_tier" });
  assert.equal(mappedInvalid.plan, null);

  const mappedExpired = mapProfile({
    id: "u2",
    first_name: "Test",
    plan_id: "elite",
    plan_expires_at: "2020-01-01T00:00:00.000Z",
  });
  assert.equal(mappedExpired.plan, null);

  // Discovery RPC rows intentionally omit plan_expires_at -> valid plan_id preserved
  const mappedDiscoveryPrive = mapProfile({
    id: "u3",
    first_name: "Meera",
    plan_id: "elite",
  });
  assert.equal(mappedDiscoveryPrive.plan, "elite");
  assert.equal(mappedDiscoveryPrive.planExpiresAt, null);
});

// ---------------------------------------------------------------------------
// 7. Discover ProfileCard Renders Correct Tier Identity & Zero Duplicate Badges
// ---------------------------------------------------------------------------
test("7. Discover ProfileCard omits FREE badge for free members and renders exact paid badges for paid tiers", () => {
  const cases: Array<{ plan: PlanId | null; expectedTier: string; expectedLabel: string | null }> = [
    { plan: null, expectedTier: "free", expectedLabel: null },
    { plan: "connect", expectedTier: "select", expectedLabel: "SELECT" },
    { plan: "plus", expectedTier: "signature", expectedLabel: "SIGNATURE" },
    { plan: "elite", expectedTier: "prive", expectedLabel: "PRIVÉ" },
  ];

  for (const { plan, expectedTier, expectedLabel } of cases) {
    const profile = makeProfile({ plan, planExpiresAt: null });
    const html = renderToStaticMarkup(
      React.createElement(ProfileCard, {
        entry: { profile, score: 86, factors: ["Shared city"] },
        onView: () => {},
        onSwipe: () => {},
      }),
    );

    assert.match(html, new RegExp(`data-tier="${expectedTier}"`));
    assert.match(html, /Full Profile/);
    assert.match(html, /Aarav, 27/);

    const badgeMatches = html.match(/aria-label="(Free|Select|Signature|Privé) membership"/g) ?? [];
    if (expectedLabel === null) {
      assert.doesNotMatch(html, />FREE</);
      assert.equal(badgeMatches.length, 0, "Free ProfileCard must render zero tier badges");
    } else {
      assert.match(html, new RegExp(`>${expectedLabel}<`));
      assert.equal(badgeMatches.length, 1, `Expected exactly 1 tier badge on ${expectedLabel} card`);
    }

    // Verify no private billing/expiry/price data leaks onto profile cards
    assert.doesNotMatch(html, /₹499|₹799|₹1,199|planExpiresAt|sub-/);
  }
});

// ---------------------------------------------------------------------------
// 8 & 9. Full Profile Views & Other Member Profile Surfaces Integration Check
// ---------------------------------------------------------------------------
test("8 & 9. All member-display surfaces wire MembershipTierBadge cleanly with PlanBadge alignment", () => {
  // PlanBadge delegates to MembershipTierBadge (no badge for null/free; paid badges intact)
  assert.equal(
    renderToStaticMarkup(React.createElement(PlanBadge, { plan: null })),
    "",
  );
  assert.match(
    renderToStaticMarkup(React.createElement(PlanBadge, { plan: "connect" })),
    /data-tier="select"[\s\S]*>SELECT</,
  );
  assert.match(
    renderToStaticMarkup(React.createElement(PlanBadge, { plan: "plus" })),
    /data-tier="signature"[\s\S]*>SIGNATURE</,
  );
  assert.match(
    renderToStaticMarkup(React.createElement(PlanBadge, { plan: "elite" })),
    /data-tier="prive"[\s\S]*>PRIVÉ</,
  );

  // Verify every required surface imports and renders MembershipTierBadge / PlanBadge
  const surfaces: Array<{ file: string; mustContain: string[] }> = [
    {
      file: "src/pages/user/Discover.tsx",
      mustContain: [
        "<MembershipTierBadge profile={p} size=\"sm\" variant=\"overlay\" />",
        "<MembershipTierBadge profile={viewing} size=\"sm\" />",
      ],
    },
    {
      file: "src/pages/user/Likes.tsx",
      mustContain: [
        "<MembershipTierBadge profile={profile} size=\"xs\" />",
        "<MembershipTierBadge profile={viewing.profile} size=\"sm\" />",
      ],
    },
    {
      file: "src/pages/user/Matches.tsx",
      mustContain: [
        "<MembershipTierBadge",
        "profile={profile}",
        "<MembershipTierBadge profile={viewing.profile} size=\"sm\" />",
      ],
    },
    {
      file: "src/pages/user/Dashboard.tsx",
      mustContain: [
        "<PlanBadge",
        "planExpiresAt={me.planExpiresAt}",
        "<MembershipTierBadge profile={profile} size=\"xs\" />",
      ],
    },
    {
      file: "src/pages/user/Chat.tsx",
      mustContain: [
        "{p && <MembershipTierBadge profile={p} size=\"xs\" />}",
        "<MembershipTierBadge profile={partner} size=\"xs\" />",
        "<MembershipTierBadge profile={partner} size=\"sm\" />",
      ],
    },
    {
      file: "src/pages/user/Profile.tsx",
      mustContain: [
        "<PlanBadge",
        "plan={user.plan}",
        "planExpiresAt={user.planExpiresAt}",
        "<TierAccentBar tier={myTier} />",
      ],
    },
    {
      file: "src/pages/user/Onboarding.tsx",
      mustContain: [
        "<MembershipTierBadge",
        "profile={user}",
        "<TierAccentBar tier={resolveMembershipTier(user)} />",
      ],
    },
    {
      file: "src/components/MatchOverlay.tsx",
      mustContain: ["<MembershipTierBadge", "plan={celebration.matchPlan}"],
    },
  ];

  for (const s of surfaces) {
    const content = fs.readFileSync(path.join(process.cwd(), s.file), "utf-8");
    for (const needle of s.mustContain) {
      assert.ok(content.includes(needle), `Expected ${s.file} to include: ${needle}`);
    }
  }
});

// ---------------------------------------------------------------------------
// 10. Security, Self-Edit Prevention & MockDb Expiry Reconciliation
// ---------------------------------------------------------------------------
test("10. Members cannot self-edit their membership tier and mockDb reconciles expired plans", () => {
  // unmapProfilePatch never maps plan or planExpiresAt from member edits
  const dbPatch = unmapProfilePatch({
    firstName: "Aarav",
    plan: "elite",
    planExpiresAt: "2099-01-01T00:00:00.000Z",
  });
  assert.equal(dbPatch.first_name, "Aarav");
  assert.equal("plan_id" in dbPatch, false);
  assert.equal("plan_expires_at" in dbPatch, false);

  // mockDb.updateUser ignores attempts to self-assign plan or planExpiresAt
  const users = mockDb.listProfiles();
  const freeTarget = users.find((u) => u.plan === null);
  assert.ok(freeTarget, "Expected a free member in mockDb");

  const afterSelfAttempt = mockDb.updateUser(freeTarget.id, {
    bio: freeTarget.bio,
    plan: "elite",
    planExpiresAt: "2099-01-01T00:00:00.000Z",
  });
  assert.equal(afterSelfAttempt?.plan, null, "Member updateUser must never elevate plan");

  // mockDb active paid tiers resolve cleanly from authoritative subscription / plan fields
  const refreshed = mockDb.listProfiles();
  for (const u of refreshed) {
    const tier = resolveMembershipTier(u);
    assert.ok(["free", "select", "signature", "prive"].includes(tier.key));
  }

  // Profile & Onboarding contain no user-editable tier/plan selector
  const profileSrc = fs.readFileSync(path.join(process.cwd(), "src/pages/user/Profile.tsx"), "utf-8");
  const onboardingSrc = fs.readFileSync(
    path.join(process.cwd(), "src/pages/user/Onboarding.tsx"),
    "utf-8",
  );
  assert.doesNotMatch(profileSrc, /setPlan\(/);
  assert.doesNotMatch(onboardingSrc, /setPlan\(/);
});

// ---------------------------------------------------------------------------
// 11. Migration 036 — Server-Side Active Tier Normalization in Discovery RPCs
// ---------------------------------------------------------------------------
test("11. Migration 036 normalizes plan_id server-side in both discovery RPCs while preserving signature, privacy, and grants", () => {
  const mig036Path = path.join(
    process.cwd(),
    "db/migrations/036_discovery_active_membership_tier.sql",
  );
  const mig003Path = path.join(
    process.cwd(),
    "db/migrations/003_discovery_function.sql",
  );

  assert.ok(fs.existsSync(mig036Path), "Additive migration 036 must exist");
  const sql036 = fs.readFileSync(mig036Path, "utf-8");
  const sql003 = fs.readFileSync(mig003Path, "utf-8");

  // Historical migration 003 must remain untouched
  assert.ok(
    sql003.includes("p.profile_complete, p.plan_id, p.created_at"),
    "Historical migration 003 must not be edited",
  );

  // Split migration 036 into both function blocks and inspect each independently
  const fnProfilesIdx = sql036.indexOf("CREATE OR REPLACE FUNCTION public.discovery_profiles()");
  const fnProfileIdx = sql036.indexOf("CREATE OR REPLACE FUNCTION public.discovery_profile(p_id uuid)");
  assert.ok(fnProfilesIdx >= 0, "Must redefine public.discovery_profiles()");
  assert.ok(fnProfileIdx > fnProfilesIdx, "Must redefine public.discovery_profile(p_id uuid)");

  const blocks = [
    { name: "discovery_profiles()", sql: sql036.slice(fnProfilesIdx, fnProfileIdx) },
    { name: "discovery_profile(p_id uuid)", sql: sql036.slice(fnProfileIdx) },
  ];

  const expectedReturnCols = [
    "id                  uuid",
    "first_name          text",
    "age                 int",
    "gender              text",
    "interested_in       text",
    "city                text",
    "bio                 text",
    "interests           text[]",
    "hobbies             text[]",
    "relationship_intent text",
    "lifestyle           text[]",
    "photos              text[]",
    "verified            boolean",
    "online              boolean",
    "last_active         timestamptz",
    "profile_complete    int",
    "plan_id             text",
    "created_at          timestamptz",
  ];

  for (const { name, sql } of blocks) {
    // Exact 18 return columns preserved
    for (const col of expectedReturnCols) {
      assert.ok(sql.includes(col), `${name} must preserve return column: ${col}`);
    }

    // Private columns must NEVER appear in RETURNS TABLE
    const returnsTableBlock = sql.slice(
      sql.indexOf("RETURNS TABLE ("),
      sql.indexOf("LANGUAGE sql"),
    );
    assert.doesNotMatch(
      returnsTableBlock,
      /\b(email|plan_expires_at|subscription_id|payment_id|razorpay)\b/i,
      `${name} RETURNS TABLE must never expose email, plan_expires_at, or billing columns`,
    );

    // Security attributes preserved
    assert.match(sql, /LANGUAGE sql/);
    assert.match(sql, /SECURITY DEFINER/);
    assert.match(sql, /STABLE/);
    assert.match(sql, /SET search_path = public, pg_temp/);

    // Server-side expiry + valid-tier allowlist + NULL lifetime preservation
    assert.match(
      sql,
      /CASE\s+WHEN p\.plan_id IN \('connect', 'plus', 'elite'\)\s+AND \(p\.plan_expires_at IS NULL OR p\.plan_expires_at > now\(\)\)\s+THEN p\.plan_id\s+ELSE NULL\s+END AS plan_id/,
      `${name} must normalize plan_id server-side using plan_expires_at and allowlist`,
    );

    // Auth and bidirectional block filtering preserved
    assert.ok(sql.includes("auth.uid() IS NOT NULL"), `${name} must require auth.uid() IS NOT NULL`);
    assert.ok(
      sql.includes("WHERE (b.blocker_id = auth.uid() AND b.blocked_id = p.id)") &&
        sql.includes("OR (b.blocker_id = p.id AND b.blocked_id = auth.uid())"),
      `${name} must preserve bidirectional block filtering`,
    );
  }

  // discovery_profile must still filter by p.id = p_id
  assert.ok(blocks[1].sql.includes("WHERE p.id = p_id"));

  // Explicit least-privilege grants preserved
  assert.ok(sql036.includes("REVOKE ALL ON FUNCTION public.discovery_profiles() FROM PUBLIC, anon;"));
  assert.ok(sql036.includes("GRANT EXECUTE ON FUNCTION public.discovery_profiles() TO authenticated;"));
  assert.ok(sql036.includes("REVOKE ALL ON FUNCTION public.discovery_profile(uuid) FROM PUBLIC, anon;"));
  assert.ok(sql036.includes("GRANT EXECUTE ON FUNCTION public.discovery_profile(uuid) TO authenticated;"));
});

// ---------------------------------------------------------------------------
// 12. Full Matrix: Active, Expired (incl. boundary), NULL-Expiry Lifetime,
//     RPC Omitted-Expiry, Invalid, and Missing Membership Data
// ---------------------------------------------------------------------------
test("12. Frontend resolver & Supabase mapper match server-side SQL semantics across all tier/expiry cases", () => {
  const fixedNow = Date.parse("2026-11-30T12:00:00.000Z");
  const futureIso = "2026-12-30T12:00:00.000Z";
  const exactNowIso = "2026-11-30T12:00:00.000Z";
  const pastIso = "2026-11-30T11:59:59.000Z";

  // Helper mirroring Migration 036 SQL CASE logic for parity verification
  const sqlNormalizePlanId = (
    planId: unknown,
    planExpiresAt: string | null,
    nowMs: number,
  ): PlanId | null => {
    if (planId !== "connect" && planId !== "plus" && planId !== "elite") return null;
    if (planExpiresAt === null) return planId;
    const exp = Date.parse(planExpiresAt);
    return !Number.isNaN(exp) && exp > nowMs ? planId : null;
  };

  // A. Active timed memberships -> paid tier preserved
  for (const [planId, expectedLabel] of [
    ["connect", "SELECT"],
    ["plus", "SIGNATURE"],
    ["elite", "PRIVÉ"],
  ] as const) {
    assert.equal(sqlNormalizePlanId(planId, futureIso, fixedNow), planId);
    assert.equal(
      resolveMembershipTier({ plan: planId, planExpiresAt: futureIso }, { nowMs: fixedNow }).label,
      expectedLabel,
    );
  }

  // B. Valid lifetime memberships (plan_expires_at IS NULL) -> MUST stay paid (never turned into Free)
  for (const [planId, expectedLabel] of [
    ["connect", "SELECT"],
    ["plus", "SIGNATURE"],
    ["elite", "PRIVÉ"],
  ] as const) {
    assert.equal(sqlNormalizePlanId(planId, null, fixedNow), planId);
    const mappedLifetime = mapProfile({
      id: `lifetime-${planId}`,
      first_name: "Lifetime",
      plan_id: planId,
      plan_expires_at: null,
    });
    assert.equal(mappedLifetime.plan, planId);
    assert.equal(mappedLifetime.planExpiresAt, null);
    assert.equal(resolveMembershipTier(mappedLifetime, { nowMs: fixedNow }).label, expectedLabel);
  }

  // C. Discovery RPC rows intentionally omit plan_expires_at (undefined) -> normalized plan_id is consumed safely
  for (const [rpcPlanId, expectedLabel] of [
    ["connect", "SELECT"],
    ["plus", "SIGNATURE"],
    ["elite", "PRIVÉ"],
    [null, "FREE"],
  ] as const) {
    // RPC returns only the 18 safe columns — no plan_expires_at key at all
    const rpcRow: Record<string, unknown> = {
      id: `rpc-${rpcPlanId ?? "free"}`,
      first_name: "Member",
      age: 26,
      city: "Delhi",
      plan_id: rpcPlanId,
    };
    assert.equal("plan_expires_at" in rpcRow, false);
    const mapped = mapProfile(rpcRow);
    assert.equal(mapped.plan, rpcPlanId);
    assert.equal(mapped.planExpiresAt, null);
    assert.equal(resolveMembershipTier(mapped, { nowMs: fixedNow }).label, expectedLabel);
  }

  // D. Expired memberships (past AND exact boundary plan_expires_at === now) -> FREE
  for (const planId of ["connect", "plus", "elite"] as const) {
    assert.equal(sqlNormalizePlanId(planId, pastIso, fixedNow), null);
    assert.equal(sqlNormalizePlanId(planId, exactNowIso, fixedNow), null);
    assert.equal(
      resolveMembershipTier({ plan: planId, planExpiresAt: pastIso }, { nowMs: fixedNow }).label,
      "FREE",
    );
    assert.equal(
      resolveMembershipTier({ plan: planId, planExpiresAt: exactNowIso }, { nowMs: fixedNow }).label,
      "FREE",
    );
  }

  // E. Invalid / unrecognized / missing tiers & corrupted expiry fields -> FREE (fail closed)
  const invalidCases: Array<Record<string, unknown>> = [
    { id: "bad-1", plan_id: "gold", plan_expires_at: null },
    { id: "bad-2", plan_id: "Select", plan_expires_at: futureIso },
    { id: "bad-3", plan_id: "ELITE", plan_expires_at: futureIso },
    { id: "bad-4", plan_id: "", plan_expires_at: null },
    { id: "bad-5", plan_id: 123, plan_expires_at: null },
    { id: "bad-6", plan_id: null, plan_expires_at: futureIso },
    { id: "bad-7" }, // missing plan_id entirely
    { id: "bad-8", plan_id: "elite", plan_expires_at: "" },
    { id: "bad-9", plan_id: "elite", plan_expires_at: "not-a-timestamp" },
    { id: "bad-10", plan_id: "elite", plan_expires_at: 9999999999999 }, // corrupted non-string expiry
  ];

  for (const row of invalidCases) {
    const mapped = mapProfile(row);
    assert.equal(mapped.plan, null, `Expected row ${row.id} to normalize to null (FREE)`);
    assert.equal(resolveMembershipTier(mapped, { nowMs: fixedNow }).label, "FREE");
  }
});

