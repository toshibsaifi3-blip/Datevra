import type { PlanId, Subscription, UserProfile } from "./types";

/**
 * Authoritative Datevra membership tier keys & visual appearance definitions.
 *
 * Exact Datevra tier mapping (do not alter plan IDs or names):
 *   1. free      → FREE      (no active paid membership)
 *   2. select    → SELECT    (connect, ₹499)
 *   3. signature → SIGNATURE (plus, ₹799)
 *   4. prive     → PRIVÉ     (elite, ₹1,199)
 */
export type MembershipTierKey = "free" | "select" | "signature" | "prive";

export interface MembershipTierAppearance {
  key: MembershipTierKey;
  planId: PlanId | null;
  /** Compact uppercase badge label shown across profile surfaces */
  label: "FREE" | "SELECT" | "SIGNATURE" | "PRIVÉ";
  /** Human-readable display name matching Datevra membership naming */
  displayName: "Free" | "Select" | "Signature" | "Privé";
  /** Progressive visual rank (0 = Free, 1 = Select, 2 = Signature, 3 = Privé) */
  rank: 0 | 1 | 2 | 3;
  /** True when the member holds an active paid tier */
  isPaid: boolean;
  /** Discreet emblem prefix for paid tiers (empty for Free) */
  icon: string;
  /** Accessible label for screen readers */
  ariaLabel: string;
  /** Badge styles on dark glass surfaces (cards, modals, headers, lists) */
  badgeClassName: string;
  /** Higher-contrast frosted badge styles when overlaid on photographs */
  overlayBadgeClassName: string;
  /** Subtle, progressive card container border/glow accent */
  cardAccentClassName: string;
  /** Tier-matched avatar ring styling */
  avatarRingClassName: string;
  /** Optional thin top shimmer hairline for elevated paid tiers (empty for Free) */
  topAccentBarClassName: string;
}

export const PLAN_TO_TIER_KEY: Record<PlanId, Exclude<MembershipTierKey, "free">> = {
  connect: "select",
  plus: "signature",
  elite: "prive",
};

export const TIER_APPEARANCE: Record<MembershipTierKey, MembershipTierAppearance> = {
  free: {
    key: "free",
    planId: null,
    label: "FREE",
    displayName: "Free",
    rank: 0,
    isPaid: false,
    icon: "",
    ariaLabel: "Free membership",
    badgeClassName:
      "border-white/15 bg-white/[0.05] text-mist/90",
    overlayBadgeClassName:
      "border-white/20 bg-midnight/70 text-ivory-dim backdrop-blur-md",
    cardAccentClassName: "",
    avatarRingClassName:
      "ring-2 ring-white/25 ring-offset-2 ring-offset-midnight",
    topAccentBarClassName: "",
  },
  select: {
    key: "select",
    planId: "connect",
    label: "SELECT",
    displayName: "Select",
    rank: 1,
    isPaid: true,
    icon: "✦",
    ariaLabel: "Select membership",
    badgeClassName:
      "border-champagne/45 bg-champagne/12 text-champagne shadow-[0_0_12px_rgba(197,164,255,0.16)]",
    overlayBadgeClassName:
      "border-champagne/55 bg-midnight/78 text-champagne backdrop-blur-md shadow-[0_4px_16px_rgba(16,9,31,0.55)]",
    cardAccentClassName:
      "!border-champagne/35 shadow-[0_12px_36px_-14px_rgba(197,164,255,0.22)]",
    avatarRingClassName:
      "ring-2 ring-champagne/75 ring-offset-2 ring-offset-midnight shadow-[0_0_14px_rgba(197,164,255,0.28)]",
    topAccentBarClassName:
      "bg-gradient-to-r from-transparent via-champagne/60 to-transparent",
  },
  signature: {
    key: "signature",
    planId: "plus",
    label: "SIGNATURE",
    displayName: "Signature",
    rank: 2,
    isPaid: true,
    icon: "◈",
    ariaLabel: "Signature membership",
    badgeClassName:
      "border-rosegold/55 bg-gradient-to-r from-rosegold/22 via-burgundy/40 to-champagne/20 text-blush shadow-[0_0_16px_rgba(255,61,154,0.22)]",
    overlayBadgeClassName:
      "border-rosegold/65 bg-gradient-to-r from-midnight/85 via-burgundy-deep/85 to-midnight/85 text-blush backdrop-blur-md shadow-[0_4px_20px_rgba(255,61,154,0.28)]",
    cardAccentClassName:
      "!border-rosegold/45 shadow-[0_14px_42px_-14px_rgba(255,61,154,0.26),0_0_0_1px_rgba(255,181,213,0.12)]",
    avatarRingClassName:
      "ring-2 ring-rosegold/85 ring-offset-2 ring-offset-midnight shadow-[0_0_18px_rgba(255,61,154,0.36)]",
    topAccentBarClassName:
      "bg-gradient-to-r from-champagne/40 via-rosegold/85 to-champagne/65",
  },
  prive: {
    key: "prive",
    planId: "elite",
    label: "PRIVÉ",
    displayName: "Privé",
    rank: 3,
    isPaid: true,
    icon: "❖",
    ariaLabel: "Privé membership",
    badgeClassName:
      "border-[#f0dcae]/70 bg-gradient-to-r from-[#2a0e18]/90 via-[#6e1b2e]/85 to-[#3d1730]/90 text-[#f0dcae] shadow-[0_0_22px_rgba(240,220,174,0.28)]",
    overlayBadgeClassName:
      "border-[#f0dcae]/80 bg-gradient-to-r from-[#1f0a14]/90 via-[#5a1627]/88 to-[#271026]/90 text-[#f0dcae] backdrop-blur-md shadow-[0_6px_24px_rgba(240,220,174,0.32)]",
    cardAccentClassName:
      "!border-[#f0dcae]/55 shadow-[0_16px_48px_-14px_rgba(240,220,174,0.26),0_0_24px_rgba(255,61,154,0.16),0_0_0_1px_rgba(240,220,174,0.18)]",
    avatarRingClassName:
      "ring-2 ring-[#f0dcae]/85 ring-offset-2 ring-offset-midnight shadow-[0_0_20px_rgba(240,220,174,0.42)]",
    topAccentBarClassName:
      "bg-gradient-to-r from-[#e2a183]/45 via-[#f0dcae]/95 to-[#e2a183]/60",
  },
};

export type MembershipTierSource =
  | Pick<UserProfile, "plan" | "planExpiresAt">
  | { plan?: unknown; planExpiresAt?: string | null }
  | PlanId
  | string
  | null
  | undefined;

export interface ResolveTierOptions {
  /** Authoritative subscription record when already loaded (e.g. own Dashboard/Membership) */
  subscription?: Subscription | null;
  /**
   * When true and `subscription` is null/undefined, treat membership as FREE
   * rather than falling back to cached profile fields.
   */
  enforceSubscription?: boolean;
  /** Optional reference timestamp in epoch milliseconds (for deterministic testing) */
  nowMs?: number;
}

/** Validates that a value is one of Datevra's three paid PlanIds. */
export function isValidPlanId(value: unknown): value is PlanId {
  return value === "connect" || value === "plus" || value === "elite";
}

/**
 * Checks whether an optional ISO expiry timestamp is still active.
 * - `null` / `undefined` means lifetime or intentionally withheld by privacy-filtered RPC.
 * - Empty or unparseable strings fail closed (`false`) so corrupted data never grants a paid badge.
 * - Past or equal timestamps (`<= nowMs`) return `false`.
 */
export function isExpiryActive(
  expiresAt: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (expiresAt === null || expiresAt === undefined) return true;
  if (typeof expiresAt !== "string") return false;
  const trimmed = expiresAt.trim();
  if (!trimmed) return false;
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return false;
  return parsed > nowMs;
}

/**
 * Resolves the authoritative active paid `PlanId` (or `null` for FREE).
 * Safely handles expired memberships, cancelled/inactive subscriptions,
 * missing fields, and corrupted or unrecognized plan strings.
 */
export function resolveActivePlanId(
  source: MembershipTierSource,
  options?: ResolveTierOptions,
): PlanId | null {
  const nowMs = options?.nowMs ?? Date.now();

  if (options?.subscription) {
    const sub = options.subscription;
    if (
      sub.status === "active" &&
      isValidPlanId(sub.planId) &&
      isExpiryActive(sub.expiresAt, nowMs)
    ) {
      return sub.planId;
    }
    return null;
  }

  if (options?.enforceSubscription) {
    return null;
  }

  if (source === null || source === undefined) return null;

  if (typeof source === "string") {
    return isValidPlanId(source) ? source : null;
  }

  if (typeof source === "object") {
    const rawPlan = source.plan;
    if (!isValidPlanId(rawPlan)) return null;
    if (
      source.planExpiresAt !== undefined &&
      source.planExpiresAt !== null &&
      !isExpiryActive(source.planExpiresAt, nowMs)
    ) {
      return null;
    }
    return rawPlan;
  }

  return null;
}

/**
 * Resolves the complete visual appearance descriptor for a member's active tier.
 * Always falls back safely to FREE when no valid, active paid membership exists.
 */
export function resolveMembershipTier(
  source: MembershipTierSource,
  options?: ResolveTierOptions,
): MembershipTierAppearance {
  const activePlan = resolveActivePlanId(source, options);
  if (!activePlan) return TIER_APPEARANCE.free;
  return TIER_APPEARANCE[PLAN_TO_TIER_KEY[activePlan]];
}
