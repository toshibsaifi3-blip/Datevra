import {
  resolveMembershipTier,
  type MembershipTierAppearance,
  type MembershipTierSource,
} from "../lib/membershipTier";
import type { PlanId, Subscription } from "../lib/types";

export interface MembershipTierBadgeProps {
  /** Member profile object (uses authoritative `plan` and `planExpiresAt` when present) */
  profile?: MembershipTierSource;
  /** Direct plan ID alternative (used by PlanBadge and plan catalog views) */
  plan?: PlanId | string | null;
  /** Optional expiry timestamp paired with `plan` */
  planExpiresAt?: string | null;
  /** Optional authoritative subscription record (when already loaded) */
  subscription?: Subscription | null;
  /** When true, require an active `subscription` object instead of falling back to profile.plan */
  enforceSubscription?: boolean;
  /** Badge sizing across compact rows, cards, and profile headers */
  size?: "xs" | "sm" | "md";
  /** Use "overlay" for frosted high-contrast placement over photographs */
  variant?: "default" | "overlay";
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<MembershipTierBadgeProps["size"]>, string> = {
  xs: "px-2 py-0.5 text-[0.6rem] tracking-[0.15em] gap-1",
  sm: "px-2.5 py-0.5 text-[0.65rem] tracking-[0.17em] gap-1",
  md: "px-3 py-1 text-[0.7rem] tracking-[0.18em] gap-1.5",
};

/**
 * Displays a member's authoritative Datevra paid membership tier badge:
 * SELECT, SIGNATURE, or PRIVÉ.
 * Returns null for Free members so no FREE badge renders on cards or profiles.
 * Never exposes private billing details, prices, or expiry timestamps.
 */
export function MembershipTierBadge({
  profile,
  plan,
  planExpiresAt,
  subscription,
  enforceSubscription,
  size = "sm",
  variant = "default",
  className = "",
}: MembershipTierBadgeProps) {
  const source: MembershipTierSource =
    profile !== undefined
      ? profile
      : { plan: plan ?? null, planExpiresAt: planExpiresAt ?? null };

  const tier = resolveMembershipTier(source, {
    subscription,
    enforceSubscription,
  });

  if (!tier.isPaid) {
    return null;
  }

  const toneCls =
    variant === "overlay" ? tier.overlayBadgeClassName : tier.badgeClassName;

  return (
    <span
      data-tier={tier.key}
      aria-label={tier.ariaLabel}
      className={`inline-flex items-center justify-center rounded-full border font-semibold uppercase leading-none whitespace-nowrap shrink-0 select-none ${SIZE_CLASSES[size]} ${toneCls} ${className}`}
    >
      {tier.icon && (
        <span aria-hidden className="leading-none opacity-90">
          {tier.icon}
        </span>
      )}
      <span>{tier.label}</span>
    </span>
  );
}

/**
 * Restrained top accent shimmer line rendered on paid member cards and headers.
 * Renders nothing for Free profiles to keep them clean and understated.
 */
export function TierAccentBar({
  tier,
  className = "",
}: {
  tier: MembershipTierAppearance;
  className?: string;
}) {
  if (!tier.topAccentBarClassName) return null;
  return (
    <div
      aria-hidden
      data-tier-accent={tier.key}
      className={`pointer-events-none absolute top-0 inset-x-0 h-[2px] z-20 ${tier.topAccentBarClassName} ${className}`}
    />
  );
}
