import {
  resolveMembershipTier,
  type MembershipTierAppearance,
  type MembershipTierSource,
} from "../lib/membershipTier";
import type { PlanId, Subscription } from "../lib/types";

export interface MembershipTierBadgeProps {
  profile?: MembershipTierSource;
  plan?: PlanId | string | null;
  planExpiresAt?: string | null;
  subscription?: Subscription | null;
  enforceSubscription?: boolean;
  size?: "xs" | "sm" | "md";
  variant?: "default" | "overlay";
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<MembershipTierBadgeProps["size"]>, string> = {
  xs: "px-2 py-0.5 text-[0.6rem] tracking-[0.15em] gap-1",
  sm: "px-2.5 py-0.5 text-[0.65rem] tracking-[0.17em] gap-1",
  md: "px-3 py-1 text-[0.7rem] tracking-[0.18em] gap-1.5",
};

export function MembershipTierBadge({
  profile, plan, planExpiresAt, subscription, enforceSubscription,
  size = "sm", variant = "default", className = "",
}: MembershipTierBadgeProps) {
  const source: MembershipTierSource = profile !== undefined
    ? profile
    : { plan: plan ?? null, planExpiresAt: planExpiresAt ?? null };
  const tier = resolveMembershipTier(source, { subscription, enforceSubscription });
  const toneCls = variant === "overlay" ? tier.overlayBadgeClassName : tier.badgeClassName;

  return (
    <span data-tier={tier.key} aria-label={tier.ariaLabel}
      className={`inline-flex items-center justify-center rounded-full border font-semibold uppercase leading-none whitespace-nowrap shrink-0 select-none ${SIZE_CLASSES[size]} ${toneCls} ${className}`}>
      {tier.icon && <span aria-hidden className="leading-none opacity-90">{tier.icon}</span>}
      <span>{tier.label}</span>
    </span>
  );
}

export function TierAccentBar({ tier, className = "" }: { tier: MembershipTierAppearance; className?: string }) {
  if (!tier.topAccentBarClassName) return null;
  return <div aria-hidden data-tier-accent={tier.key}
    className={`pointer-events-none absolute top-0 inset-x-0 h-[2px] z-20 ${tier.topAccentBarClassName} ${className}`} />;
}
