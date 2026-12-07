import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { resolveMembershipTier } from "./src/lib/membershipTier";
import { PLANS } from "./src/data/seed";
import type { Subscription, UserProfile } from "./src/lib/types";

function read(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
}

function makeProfile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: "u-test-1",
    email: "member@datevra.test",
    firstName: "Aanya",
    lastName: "Kapoor",
    age: 27,
    city: "Mumbai",
    gender: "woman",
    interestedIn: "men",
    bio: "Art galleries, filter coffee, and unhurried conversations.",
    relationshipIntent: "Long-term relationship",
    interests: ["Coffee", "Art", "Jazz"],
    hobbies: ["Reading", "Pilates", "Travel"],
    lifestyle: ["Non-smoker"],
    photos: ["https://example.com/photo.jpg"],
    verified: true,
    online: true,
    lastActive: new Date().toISOString(),
    profileComplete: 90,
    plan: null,
    planExpiresAt: null,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function makeSubscription(overrides: Partial<Subscription> = {}): Subscription {
  return {
    id: "sub-1",
    userId: "u-test-1",
    planId: "connect",
    status: "active",
    startedAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
    autoRenew: false,
    paymentId: "pay-1",
    ...overrides,
  };
}

describe("Dashboard & Profile shared membership cinematic profile card", () => {
  it("1. Reuses the exact same MembershipProfileHeroCard component on both Dashboard and Profile", () => {
    const heroCard = read("src/components/MembershipProfileHeroCard.tsx");
    const dashboard = read("src/pages/user/Dashboard.tsx");
    const profile = read("src/pages/user/Profile.tsx");

    // Both pages import and render the shared component
    assert.match(dashboard, /import MembershipProfileHeroCard from "\.\.\/\.\.\/components\/MembershipProfileHeroCard"/);
    assert.match(dashboard, /<MembershipProfileHeroCard[\s\S]*?user=\{me\}[\s\S]*?subscription=\{data\.sub\}/);

    assert.match(profile, /import MembershipProfileHeroCard from "\.\.\/\.\.\/components\/MembershipProfileHeroCard"/);
    assert.match(profile, /<MembershipProfileHeroCard[\s\S]*?user=\{user\}[\s\S]*?subscription=\{activeSub\}/);

    // Neither page duplicates TIER_HERO_VISUALS or inline cup artwork imports
    assert.doesNotMatch(dashboard, /TIER_HERO_VISUALS|profile_tier_/);
    assert.doesNotMatch(profile, /TIER_HERO_VISUALS|profile_tier_/);

    // Shared component holds all 3 paid tier cup artworks and all 4 visual configs
    assert.match(heroCard, /profile_tier_select_1796369253557\.jpg/);
    assert.match(heroCard, /profile_tier_signature_1796369256212\.jpg/);
    assert.match(heroCard, /profile_tier_prive_1796369256317\.jpg/);
    assert.match(heroCard, /free:\s*\{\s*artwork:\s*null/);
    assert.match(heroCard, /select:\s*\{\s*artwork:\s*selectHeroArt/);
    assert.match(heroCard, /signature:\s*\{\s*artwork:\s*signatureHeroArt/);
    assert.match(heroCard, /prive:\s*\{\s*artwork:\s*priveHeroArt/);
  });

  it("2. Contains all required cinematic card content and uses unique SVG gradient IDs", () => {
    const heroCard = read("src/components/MembershipProfileHeroCard.tsx");

    assert.match(heroCard, /aria-label="Member profile overview"/);
    assert.match(heroCard, /data-tier=\{myTier\.key\}/);
    assert.match(heroCard, /<Avatar/);
    assert.match(heroCard, /<PlanBadge/);
    assert.match(heroCard, /% profile complete/);
    assert.match(heroCard, /Complete/);
    assert.match(heroCard, /Your constellation/);
    assert.match(heroCard, /<SelectMugKeychain/);
    assert.match(heroCard, /✓ Verified/);
    assert.match(heroCard, /This is how you'll appear in discovery\. Be genuine — it works\./);
    assert.match(heroCard, /to="\/onboarding\?resume=1"/);
    assert.match(heroCard, /Resume guided setup/);
    assert.match(heroCard, /useId\(\)/);

    // Privacy invariant: never renders or references phone number
    assert.doesNotMatch(heroCard, /\.phone\b|phoneDigits|Phone number/i);
  });

  it("3. Resolves all 4 membership tiers accurately (Free, Select ₹499, Signature ₹799, Privé ₹1,199)", () => {
    const freeTier = resolveMembershipTier(makeProfile({ plan: null }), { subscription: undefined });
    assert.equal(freeTier.key, "free");
    assert.equal(freeTier.label, "FREE");
    assert.equal(freeTier.isPaid, false);

    const selectTier = resolveMembershipTier(
      makeProfile({ plan: "connect" }),
      { subscription: makeSubscription({ planId: "connect" }) },
    );
    assert.equal(selectTier.key, "select");
    assert.equal(selectTier.label, "SELECT");
    assert.equal(selectTier.isPaid, true);

    const signatureTier = resolveMembershipTier(
      makeProfile({ plan: "plus" }),
      { subscription: makeSubscription({ planId: "plus" }) },
    );
    assert.equal(signatureTier.key, "signature");
    assert.equal(signatureTier.label, "SIGNATURE");
    assert.equal(signatureTier.isPaid, true);

    const priveTier = resolveMembershipTier(
      makeProfile({ plan: "elite" }),
      { subscription: makeSubscription({ planId: "elite" }) },
    );
    assert.equal(priveTier.key, "prive");
    assert.equal(priveTier.label, "PRIVÉ");
    assert.equal(priveTier.isPaid, true);

    // Membership prices and plan IDs remain untouched
    const byId = Object.fromEntries(PLANS.map((p) => [p.id, p]));
    assert.equal(byId.connect?.price, 499);
    assert.equal(byId.plus?.price, 799);
    assert.equal(byId.elite?.price, 1199);
  });

  it("4. Expired, cancelled, pending, or inactive memberships NEVER receive paid-tier card styling", () => {
    const pastIso = "2020-01-01T00:00:00.000Z";
    const nowMs = Date.parse("2026-12-07T00:00:00.000Z");

    // Expired profile.planExpiresAt with no active subscription
    for (const plan of ["connect", "plus", "elite"] as const) {
      const tier = resolveMembershipTier(
        makeProfile({ plan, planExpiresAt: pastIso }),
        { subscription: undefined, nowMs },
      );
      assert.equal(tier.key, "free", `Expired profile plan ${plan} must fall back to free`);
      assert.equal(tier.isPaid, false);
    }

    // Active-flag subscription whose expiresAt is in the past
    for (const planId of ["connect", "plus", "elite"] as const) {
      const tier = resolveMembershipTier(
        makeProfile({ plan: planId, planExpiresAt: "2099-01-01T00:00:00.000Z" }),
        {
          subscription: makeSubscription({ planId, status: "active", expiresAt: pastIso }),
          nowMs,
        },
      );
      assert.equal(tier.key, "free", `Expired subscription for ${planId} must fall back to free`);
    }

    // Cancelled / expired / pending subscriptions
    for (const status of ["cancelled", "expired", "pending"] as const) {
      const tier = resolveMembershipTier(
        makeProfile({ plan: "elite", planExpiresAt: "2099-01-01T00:00:00.000Z" }),
        {
          subscription: makeSubscription({ planId: "elite", status, expiresAt: "2099-01-01T00:00:00.000Z" }),
          nowMs,
        },
      );
      assert.equal(tier.key, "free", `Subscription with status=${status} must fall back to free`);
    }
  });

  it("5. Dashboard and Profile share live membership & profile refresh hooks and completeness calculation", () => {
    const dashboard = read("src/pages/user/Dashboard.tsx");
    const profile = read("src/pages/user/Profile.tsx");

    assert.match(dashboard, /profileCompleteness\(/);
    assert.match(profile, /profileCompleteness\(/);

    assert.match(dashboard, /useDbRefresh\([\s\S]*?"profiles"[\s\S]*?"subscriptions"/);
    assert.match(profile, /useDbRefresh\([\s\S]*?"profiles"[\s\S]*?"subscriptions"/);
    assert.match(dashboard, /b\.activeSubscription\(me\.id\)/);
    assert.match(profile, /b\.activeSubscription\(user\.id\)/);

    // Artwork files exist on disk
    for (const art of [
      "src/assets/images/profile_tier_select_1796369253557.jpg",
      "src/assets/images/profile_tier_signature_1796369256212.jpg",
      "src/assets/images/profile_tier_prive_1796369256317.jpg",
    ]) {
      assert.ok(fs.existsSync(path.join(process.cwd(), art)), `Expected artwork asset to exist: ${art}`);
    }
  });
});
