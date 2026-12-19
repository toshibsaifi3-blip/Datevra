import type { DateInvitationAllowance, PlanId, Subscription } from "./types";
import { isExpiryActive, isValidPlanId } from "./membershipTier";

/* =====================================================================
 * Authoritative Subscription Plan Comparison & Entitlement Rules
 * =====================================================================
 * Keeps plan pricing, comparison table rows, Date Invitation quotas,
 * and billing-cycle reset math consistent across public pages, member
 * pages, backend adapters, and tests.
 */

export const SIGNATURE_MONTHLY_DATE_INVITATION_LIMIT = 50;
const BILLING_CYCLE_DAYS = 30;
const DAY_MS = 86_400_000;

export interface SubscriptionComparisonRow {
  id: string;
  feature: string;
  select: string;
  signature: string;
  prive: string;
}

/** Exact 14-row comparison table from the authoritative client specification. */
export const SUBSCRIPTION_COMPARISON_ROWS: readonly SubscriptionComparisonRow[] = [
  { id: "premium-badge", feature: "Premium Badge", select: "✓", signature: "✓", prive: "Exclusive" },
  { id: "daily-super-likes", feature: "Daily Super Likes", select: "5", signature: "10", prive: "15" },
  { id: "monthly-profile-boosts", feature: "Monthly Profile Boosts", select: "3", signature: "6", prive: "12" },
  { id: "advanced-filters", feature: "Advanced Filters", select: "✓", signature: "✓", prive: "✓" },
  { id: "see-who-liked-you", feature: "See Who Liked You", select: "✓", signature: "✓", prive: "✓" },
  { id: "see-profile-visitors", feature: "See Profile Visitors", select: "—", signature: "✓", prive: "✓" },
  { id: "read-receipts", feature: "Read Receipts", select: "—", signature: "✓", prive: "✓" },
  { id: "incognito-mode", feature: "Incognito Mode", select: "—", signature: "✓", prive: "✓" },
  { id: "voice-introduction", feature: "Voice Introduction", select: "—", signature: "✓", prive: "✓" },
  { id: "compatibility-insights", feature: "Compatibility Insights", select: "—", signature: "Basic", prive: "Advanced" },
  { id: "curated-introductions", feature: "Curated Introductions", select: "—", signature: "—", prive: "✓" },
  { id: "profile-makeover", feature: "Profile Makeover", select: "—", signature: "—", prive: "✓" },
  { id: "prive-concierge", feature: "Privé Concierge", select: "—", signature: "—", prive: "✓" },
] as const;

export interface PlanEntitlementSpec {
  planId: PlanId | "free";
  displayName: string;
  /** Monthly plan amount before GST, in INR. */
  monthlyPriceInr: number;
  dailySuperLikes: number;
  monthlyProfileBoosts: number;
  advancedFilters: boolean;
  seeWhoLikedYou: boolean;
  seeProfileVisitors: boolean;
  readReceipts: boolean;
  incognitoMode: boolean;
  voiceIntroduction: boolean;
  compatibilityInsights: "none" | "basic" | "advanced";
  curatedIntroductions: boolean;
  profileMakeover: boolean;
  priveConcierge: boolean;
  /** Member-to-member Date Invitations: 0 for Free & Select, 50/period for Signature, null = unlimited for Privé. */
  dateInvitationsPerPeriod: number | null;
}

export const PLAN_ENTITLEMENTS: Readonly<Record<PlanId | "free", PlanEntitlementSpec>> = {
  free: {
    planId: "free",
    displayName: "Free",
    monthlyPriceInr: 0,
    dailySuperLikes: 0,
    monthlyProfileBoosts: 0,
    advancedFilters: false,
    seeWhoLikedYou: false,
    seeProfileVisitors: false,
    readReceipts: false,
    incognitoMode: false,
    voiceIntroduction: false,
    compatibilityInsights: "none",
    curatedIntroductions: false,
    profileMakeover: false,
    priveConcierge: false,
    dateInvitationsPerPeriod: 0,
  },
  connect: {
    planId: "connect",
    displayName: "Select",
    monthlyPriceInr: 499,
    dailySuperLikes: 5,
    monthlyProfileBoosts: 3,
    advancedFilters: true,
    seeWhoLikedYou: true,
    seeProfileVisitors: false,
    readReceipts: false,
    incognitoMode: false,
    voiceIntroduction: false,
    compatibilityInsights: "none",
    curatedIntroductions: false,
    profileMakeover: false,
    priveConcierge: false,
    dateInvitationsPerPeriod: 0,
  },
  plus: {
    planId: "plus",
    displayName: "Signature",
    monthlyPriceInr: 799,
    dailySuperLikes: 10,
    monthlyProfileBoosts: 6,
    advancedFilters: true,
    seeWhoLikedYou: true,
    seeProfileVisitors: true,
    readReceipts: true,
    incognitoMode: true,
    voiceIntroduction: true,
    compatibilityInsights: "basic",
    curatedIntroductions: false,
    profileMakeover: false,
    priveConcierge: false,
    dateInvitationsPerPeriod: SIGNATURE_MONTHLY_DATE_INVITATION_LIMIT,
  },
  elite: {
    planId: "elite",
    displayName: "Privé",
    monthlyPriceInr: 1199,
    dailySuperLikes: 15,
    monthlyProfileBoosts: 12,
    advancedFilters: true,
    seeWhoLikedYou: true,
    seeProfileVisitors: true,
    readReceipts: true,
    incognitoMode: true,
    voiceIntroduction: true,
    compatibilityInsights: "advanced",
    curatedIntroductions: true,
    profileMakeover: true,
    priveConcierge: true,
    dateInvitationsPerPeriod: null,
  },
};

/**
 * Mirrors SQL `public.compute_subscription_billing_period(started_at, expires_at, now)`.
 * Computes the active 30-day billing period anchored at `startedAt` so Signature's
 * 50-invitation allowance resets cleanly on every billing cycle.
 */
export function computeBillingPeriodWindow(
  startedAtIso: string,
  expiresAtIso: string | null,
  nowMs: number = Date.now(),
): { periodStart: string; periodEnd: string } {
  const anchorMs = Date.parse(startedAtIso);
  const safeAnchor = Number.isNaN(anchorMs) ? nowMs : anchorMs;
  const elapsedDays = nowMs <= safeAnchor ? 0 : Math.floor((nowMs - safeAnchor) / DAY_MS);
  const cycleIndex = Math.floor(elapsedDays / BILLING_CYCLE_DAYS);

  const startMs = safeAnchor + cycleIndex * BILLING_CYCLE_DAYS * DAY_MS;
  let endMs = startMs + BILLING_CYCLE_DAYS * DAY_MS;

  if (expiresAtIso) {
    const expMs = Date.parse(expiresAtIso);
    if (!Number.isNaN(expMs) && expMs > startMs && expMs < endMs) {
      endMs = expMs;
    }
  }

  return {
    periodStart: new Date(startMs).toISOString(),
    periodEnd: new Date(endMs).toISOString(),
  };
}

/**
 * Selects the highest-priority active, non-expired, non-cancelled subscription.
 * Never trusts client-provided tier labels.
 */
export function selectActiveAuthoritativeSubscription(
  subs: readonly Subscription[],
  nowMs: number = Date.now(),
): Subscription | null {
  const rank: Record<PlanId, number> = { connect: 1, plus: 2, elite: 3 };
  const active = subs.filter(
    (s) =>
      s.status === "active" &&
      isValidPlanId(s.planId) &&
      (s.expiresAt === null || isExpiryActive(s.expiresAt, nowMs)),
  );
  if (active.length === 0) return null;

  active.sort((a, b) => {
    const rd = rank[b.planId] - rank[a.planId];
    if (rd !== 0) return rd;
    if (a.expiresAt === null && b.expiresAt !== null) return -1;
    if (a.expiresAt !== null && b.expiresAt === null) return 1;
    if (a.expiresAt && b.expiresAt) {
      const ed = Date.parse(b.expiresAt) - Date.parse(a.expiresAt);
      if (!Number.isNaN(ed) && ed !== 0) return ed;
    }
    return b.startedAt.localeCompare(a.startedAt);
  });

  return active[0] ?? null;
}

/**
 * Computes a member's authoritative Date Invitation allowance from their active
 * subscription record and current-period invitation count.
 */
export function buildDateInvitationAllowance(
  activeSub: Subscription | null,
  usedInPeriod: number,
  nowMs: number = Date.now(),
): DateInvitationAllowance {
  if (!activeSub || activeSub.status !== "active" || !isValidPlanId(activeSub.planId)) {
    return {
      planId: null,
      eligible: false,
      reason: "MEMBERSHIP_REQUIRED",
      quotaLimit: 0,
      usedCount: 0,
      remainingCount: 0,
      unlimited: false,
      subscriptionId: null,
      billingPeriodStart: null,
      billingPeriodEnd: null,
    };
  }

  if (activeSub.expiresAt !== null && !isExpiryActive(activeSub.expiresAt, nowMs)) {
    return {
      planId: null,
      eligible: false,
      reason: "MEMBERSHIP_REQUIRED",
      quotaLimit: 0,
      usedCount: 0,
      remainingCount: 0,
      unlimited: false,
      subscriptionId: null,
      billingPeriodStart: null,
      billingPeriodEnd: null,
    };
  }

  if (activeSub.planId === "connect") {
    return {
      planId: "connect",
      eligible: false,
      reason: "SELECT_NOT_ELIGIBLE",
      quotaLimit: 0,
      usedCount: 0,
      remainingCount: 0,
      unlimited: false,
      subscriptionId: activeSub.id,
      billingPeriodStart: activeSub.startedAt,
      billingPeriodEnd: activeSub.expiresAt,
    };
  }

  const { periodStart, periodEnd } = computeBillingPeriodWindow(
    activeSub.startedAt,
    activeSub.expiresAt,
    nowMs,
  );
  const safeUsed = Math.max(0, Math.floor(usedInPeriod));

  if (activeSub.planId === "elite") {
    return {
      planId: "elite",
      eligible: true,
      reason: null,
      quotaLimit: null,
      usedCount: safeUsed,
      remainingCount: null,
      unlimited: true,
      subscriptionId: activeSub.id,
      billingPeriodStart: periodStart,
      billingPeriodEnd: periodEnd,
    };
  }

  // Signature ("plus")
  return {
    planId: "plus",
    eligible: true,
    reason: null,
    quotaLimit: SIGNATURE_MONTHLY_DATE_INVITATION_LIMIT,
    usedCount: safeUsed,
    remainingCount: Math.max(0, SIGNATURE_MONTHLY_DATE_INVITATION_LIMIT - safeUsed),
    unlimited: false,
    subscriptionId: activeSub.id,
    billingPeriodStart: periodStart,
    billingPeriodEnd: periodEnd,
  };
}

/**
 * Deterministic, non-private 6-digit public member identifier (e.g. `DVR-482913`)
 * derived from a profile's public ID for offline/demo parity with Migration 038's
 * `profiles.public_member_code`. Never derived from email or phone.
 */
export function derivePublicMemberCode(profileId: string): string {
  let hash = 2166136261;
  for (let i = 0; i < profileId.length; i++) {
    hash ^= profileId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const sixDigits = (Math.abs(hash >>> 0) % 900000) + 100000;
  return `DVR-${String(sixDigits).padStart(6, "0")}`;
}
