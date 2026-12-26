import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Avatar, Badge, PlanBadge } from "./ui";
import { TierAccentBar } from "./MembershipTierBadge";
import SelectMugKeychain from "./SelectMugKeychain";
import {
  resolveMembershipTier,
  type MembershipTierKey,
} from "../lib/membershipTier";
import type { Subscription, UserProfile } from "../lib/types";
import selectHeroArt from "../assets/images/profile_tier_select_1796369253557.jpg";
import signatureHeroArt from "../assets/images/profile_tier_signature_1796369256212.jpg";
import priveHeroArt from "../assets/images/profile_tier_prive_1796369256317.jpg";

export interface TierHeroVisual {
  artwork: string | null;
  artworkImgClass: string;
  cardSurfaceClass: string;
  borderGlowClass: string;
  topGlowClass: string;
  bottomGlowClass: string;
  scrimClass: string;
  avatarRingClass: string;
  crestClass: string;
  kickerClass: string;
  subtitleText: string | null;
  ringStart: string;
  ringMid: string;
  ringEnd: string;
  ringTextFill: string;
}

export const TIER_HERO_VISUALS: Record<MembershipTierKey, TierHeroVisual> = {
  free: {
    artwork: null,
    artworkImgClass: "",
    cardSurfaceClass:
      "bg-[linear-gradient(135deg,#240d2d_0%,#1b0b26_52%,#14081f_100%)]",
    borderGlowClass:
      "border border-[#e2a183]/28 shadow-[0_18px_46px_-18px_rgba(255,61,154,0.22),inset_0_1px_0_rgba(255,224,205,0.16)]",
    topGlowClass: "bg-[#ff3d9a]/14",
    bottomGlowClass: "bg-[#c5a4ff]/12",
    scrimClass: "",
    avatarRingClass:
      "ring-2 ring-[#e2a183]/60 ring-offset-2 ring-offset-[#1c0b26] shadow-[0_0_18px_rgba(255,61,154,0.22)]",
    crestClass: "from-[#f0dcae] via-[#e2a183] to-[#ff6ba9]",
    kickerClass: "text-[#e7b49b]",
    subtitleText: null,
    ringStart: "#FF3D9A",
    ringMid: "#E2A183",
    ringEnd: "#C5A4FF",
    ringTextFill: "#F2DDFB",
  },
  select: {
    artwork: selectHeroArt,
    artworkImgClass:
      "h-[58%] sm:h-[62%] md:h-[66%] w-auto max-w-none right-[-4%] sm:right-[-2%] bottom-[-2%] opacity-[0.82] sm:opacity-[0.94] [mask-image:linear-gradient(to_right,transparent_0%,transparent_34%,rgba(0,0,0,0.62)_52%,#000_72%)] [-webkit-mask-image:linear-gradient(to_right,transparent_0%,transparent_34%,rgba(0,0,0,0.62)_52%,#000_72%)]",
    cardSurfaceClass:
      "bg-[linear-gradient(135deg,#250c2b_0%,#341236_46%,#1b091f_100%)]",
    borderGlowClass:
      "border border-[#f0dcae]/48 shadow-[0_22px_58px_-16px_rgba(255,61,154,0.32),0_0_30px_-8px_rgba(240,220,174,0.26),inset_0_1px_0_rgba(255,235,204,0.34)]",
    topGlowClass: "bg-[#ff4fa3]/18",
    bottomGlowClass: "bg-[#f0c78a]/16",
    scrimClass:
      "bg-[linear-gradient(95deg,#230b29_0%,rgba(35,11,41,0.92)_38%,rgba(35,11,41,0.5)_60%,transparent_80%)]",
    avatarRingClass:
      "ring-2 ring-[#f0dcae]/88 ring-offset-2 ring-offset-[#220b27] shadow-[0_0_24px_rgba(240,220,174,0.44),0_0_14px_rgba(255,61,154,0.24)]",
    crestClass: "from-[#f6e3ba] via-[#e2a183] to-[#c98768]",
    kickerClass: "text-[#f0cfaa]",
    subtitleText: "Curated Café & Match Access",
    ringStart: "#F6E1B2",
    ringMid: "#E5A587",
    ringEnd: "#FF6BA9",
    ringTextFill: "#F8E7C2",
  },
  signature: {
    artwork: signatureHeroArt,
    artworkImgClass:
      "h-[58%] sm:h-[62%] md:h-[66%] w-auto max-w-none right-[-4%] sm:right-[-2%] bottom-[-3%] opacity-[0.84] sm:opacity-[0.94] [mask-image:linear-gradient(to_right,transparent_0%,transparent_40%,rgba(0,0,0,0.58)_56%,#000_74%)] [-webkit-mask-image:linear-gradient(to_right,transparent_0%,transparent_40%,rgba(0,0,0,0.58)_56%,#000_74%)]",
    cardSurfaceClass:
      "bg-[linear-gradient(135deg,#2c0a26_0%,#45122e_48%,#1e081b_100%)]",
    borderGlowClass:
      "border border-[#f2b3c8]/56 shadow-[0_24px_62px_-16px_rgba(255,61,154,0.4),0_0_34px_-8px_rgba(232,160,128,0.3),inset_0_1px_0_rgba(255,206,222,0.38)]",
    topGlowClass: "bg-[#ff3d9a]/24",
    bottomGlowClass: "bg-[#e99557]/18",
    scrimClass:
      "bg-[linear-gradient(95deg,#2b0a25_0%,rgba(43,10,37,0.92)_38%,rgba(43,10,37,0.52)_60%,transparent_80%)]",
    avatarRingClass:
      "ring-2 ring-[#ff6ba9]/92 ring-offset-2 ring-offset-[#270922] shadow-[0_0_26px_rgba(255,61,154,0.5),0_0_16px_rgba(240,200,152,0.3)]",
    crestClass: "from-[#ffd0e2] via-[#ff5aa6] to-[#e2a183]",
    kickerClass: "text-[#f7b7cc]",
    subtitleText: "Priority Presence & Evenings",
    ringStart: "#FF4FA3",
    ringMid: "#F2A6B8",
    ringEnd: "#F5D097",
    ringTextFill: "#FFE0EC",
  },
  prive: {
    artwork: priveHeroArt,
    artworkImgClass:
      "h-[60%] sm:h-[64%] md:h-[68%] w-auto max-w-none right-[-4%] sm:right-[-2%] bottom-[-3%] opacity-[0.86] sm:opacity-[0.96] [mask-image:linear-gradient(to_right,transparent_0%,transparent_48%,rgba(0,0,0,0.52)_62%,#000_78%)] [-webkit-mask-image:linear-gradient(to_right,transparent_0%,transparent_48%,rgba(0,0,0,0.52)_62%,#000_78%)]",
    cardSurfaceClass:
      "bg-[linear-gradient(135deg,#260717_0%,#440f25_48%,#180511_100%)]",
    borderGlowClass:
      "border border-[#f0dcae]/68 shadow-[0_26px_68px_-14px_rgba(240,220,174,0.34),0_0_38px_-8px_rgba(255,61,154,0.32),inset_0_1px_0_rgba(255,238,198,0.48)]",
    topGlowClass: "bg-[#ff3d9a]/18",
    bottomGlowClass: "bg-[#f0dcae]/20",
    scrimClass:
      "bg-[linear-gradient(95deg,#240716_0%,rgba(36,7,22,0.94)_40%,rgba(36,7,22,0.58)_62%,transparent_80%)]",
    avatarRingClass:
      "ring-2 ring-[#f4db9e]/95 ring-offset-2 ring-offset-[#210614] shadow-[0_0_28px_rgba(240,220,174,0.56),0_0_16px_rgba(255,61,154,0.28)]",
    crestClass: "from-[#fff0c4] via-[#f0dcae] to-[#c98b5a]",
    kickerClass: "text-[#f2d9a2]",
    subtitleText: "Private Concierge & Inner Circle",
    ringStart: "#F8E5B3",
    ringMid: "#E5A287",
    ringEnd: "#FF5A9E",
    ringTextFill: "#FAF0D1",
  },
};

export interface MembershipProfileHeroCardProps {
  user: UserProfile;
  subscription?: Subscription | null;
  /** First name used for Avatar initials fallback (supports live form edits on Profile) */
  avatarName?: string;
  /** Displayed full name (supports live form edits on Profile) */
  displayName?: string;
  /** Displayed age (supports live form edits on Profile) */
  age?: number;
  /** Profile completion percentage (0–100) */
  completeness: number;
  awaitingPhotos?: boolean;
  /** Optional wrapper classes (e.g. margin on Profile vs Dashboard) */
  className?: string;
  /** Optional custom accent bar node (defaults to TierAccentBar) */
  accentBar?: ReactNode;
  /** Optional custom badge node (defaults to PlanBadge) */
  badge?: ReactNode;
  /** Optional custom name + keychain node (defaults to displayName + SelectMugKeychain) */
  nameContent?: ReactNode;
}

/**
 * Shared membership-based cinematic profile hero card rendered identically on
 * both the user's Profile page and the user's Dashboard.
 */
export default function MembershipProfileHeroCard({
  user,
  subscription,
  avatarName,
  displayName,
  age,
  completeness,
  awaitingPhotos = false,
  className = "",
  accentBar,
  badge,
  nameContent,
}: MembershipProfileHeroCardProps) {
  const [artFailedTier, setArtFailedTier] = useState<string | null>(null);
  const rawUid = useId().replace(/[^a-zA-Z0-9_-]/g, "");

  const resolvedAvatarName = avatarName || user.firstName;
  const resolvedDisplayName =
    displayName || [user.firstName, user.lastName].filter(Boolean).join(" ");
  const resolvedAge = age ?? user.age;
  const clampedCompleteness = Math.max(0, Math.min(100, Math.round(completeness)));

  const radius = 40;
  const circ = 2 * Math.PI * radius;
  const myTier = resolveMembershipTier(user, {
    subscription: subscription ?? undefined,
  });
  const heroVisual = TIER_HERO_VISUALS[myTier.key];
  const showHeroArtwork = Boolean(heroVisual.artwork && artFailedTier !== myTier.key);
  const ringGradId = `dv-prof-ring-${myTier.key}-${rawUid}`;

  return (
    <section
      aria-label="Member profile overview"
      data-tier={myTier.key}
      className={`relative overflow-hidden rounded-[1.85rem] sm:rounded-[2.1rem] p-4 sm:p-7 md:p-8 ${heroVisual.cardSurfaceClass} ${heroVisual.borderGlowClass} ${className}`.trim()}
    >
      {accentBar ?? <TierAccentBar tier={myTier} />}

      {/* Controlled luxury pink & warm candlelight ambient glows */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute -top-24 -left-16 h-60 w-60 rounded-full blur-[95px] ${heroVisual.topGlowClass}`}
      />
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute -bottom-24 -right-14 h-64 w-64 rounded-full blur-[100px] ${heroVisual.bottomGlowClass}`}
      />

      {/* Membership-specific realistic hero artwork anchored on right/lower portion with transparent edge feathering */}
      {showHeroArtwork && heroVisual.artwork && (
        <div
          aria-hidden="true"
          className="pointer-events-none select-none absolute inset-0 overflow-hidden"
        >
          <img
            src={heroVisual.artwork}
            alt=""
            referrerPolicy="no-referrer"
            decoding="async"
            onError={() => setArtFailedTier(myTier.key)}
            data-hero-art
            className={`absolute select-none ${heroVisual.artworkImgClass}`}
          />
          {/* Soft vertical top/bottom vignette so the card edges stay deeply atmospheric */}
          <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(24,7,24,0.42)_0%,transparent_32%,transparent_72%,rgba(18,5,20,0.46)_100%)]" />
        </div>
      )}

      {/* Smooth directional text-protection scrim over left/lower-left copy column */}
      {showHeroArtwork && (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 ${heroVisual.scrimClass}`}
        />
      )}

      {/* Subtle inner champagne/rose-gold luxury rim hairline */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-[1px] rounded-[calc(1.85rem-1px)] sm:rounded-[calc(2.1rem-1px)] border border-white/[0.06]"
      />

      {/* Foreground editorial composition */}
      <div className="relative z-10 flex flex-col gap-5 sm:gap-6">
        {/* Top row: Avatar + Tier Identity (left) — dedicated non-overlapping Completion Ring (right) */}
        <div data-hero-header-strip className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 sm:gap-5">
          {/* Left: Avatar with tier ring + Tier Badge & Subtitle */}
          <div className="min-w-0 flex items-center gap-3 sm:gap-5">
            <div className="relative shrink-0">
              <div className="sm:hidden">
                <Avatar
                  name={resolvedAvatarName}
                  photo={user.photos[0]}
                  size={68}
                  ring
                  ringClassName={heroVisual.avatarRingClass}
                />
              </div>
              <div className="hidden sm:block">
                <Avatar
                  name={resolvedAvatarName}
                  photo={user.photos[0]}
                  size={96}
                  ring
                  ringClassName={heroVisual.avatarRingClass}
                />
              </div>
              <span
                aria-hidden="true"
                className={`absolute -bottom-1 -right-1 w-6 h-6 sm:w-7 sm:h-7 rounded-full bg-gradient-to-br ${heroVisual.crestClass} flex items-center justify-center text-midnight text-xs sm:text-sm shadow-[0_4px_14px_rgba(0,0,0,0.55)] ring-2 ring-[#220a24]`}
              >
                ✦
              </span>
            </div>

            <div className="min-w-0 flex flex-col items-start gap-1">
              <div data-hero-tier-badge className="max-w-full shrink-0">
                {badge ?? (
                  <PlanBadge
                    plan={user.plan}
                    planExpiresAt={user.planExpiresAt}
                    subscription={subscription ?? undefined}
                    size="md"
                  />
                )}
              </div>
              {heroVisual.subtitleText && (
                <p className="text-[0.62rem] sm:text-[0.68rem] uppercase tracking-[0.16em] sm:tracking-[0.22em] text-ivory-dim/80 leading-snug max-w-full break-words">
                  {heroVisual.subtitleText}
                </p>
              )}
            </div>
          </div>

          {/* Right: Circular profile-completion indicator cleanly anchored above artwork */}
          <div data-hero-completion-ring className="flex flex-col items-center gap-1 shrink-0 justify-self-end pl-1">
            <div className="relative rounded-full bg-[#16061b]/75 p-1 backdrop-blur-md shadow-[0_8px_24px_rgba(0,0,0,0.42)] ring-1 ring-white/14">
              <svg
                className="w-[56px] h-[56px] sm:w-[84px] sm:h-[84px] block"
                viewBox="0 0 100 100"
                role="img"
                aria-label={`${clampedCompleteness}% profile complete`}
              >
                <circle
                  cx="50"
                  cy="50"
                  r={radius}
                  fill="none"
                  stroke="rgba(255,255,255,0.12)"
                  strokeWidth="6.5"
                />
                <circle
                  cx="50"
                  cy="50"
                  r={radius}
                  fill="none"
                  stroke={`url(#${ringGradId})`}
                  strokeWidth="6.5"
                  strokeLinecap="round"
                  strokeDasharray={circ}
                  strokeDashoffset={circ * (1 - clampedCompleteness / 100)}
                  transform="rotate(-90 50 50)"
                />
                <defs>
                  <linearGradient id={ringGradId} x1="0" y1="0" x2="100" y2="100">
                    <stop offset="0%" stopColor={heroVisual.ringStart} />
                    <stop offset="52%" stopColor={heroVisual.ringMid} />
                    <stop offset="100%" stopColor={heroVisual.ringEnd} />
                  </linearGradient>
                </defs>
                <text
                  x="50"
                  y="56"
                  textAnchor="middle"
                  fill={heroVisual.ringTextFill}
                  fontSize="19"
                  fontWeight="600"
                  className="tabular-nums"
                >
                  {clampedCompleteness}%
                </text>
              </svg>
            </div>
            <span className="text-[0.58rem] sm:text-[0.64rem] uppercase tracking-[0.22em] text-ivory-dim/85">
              Complete
            </span>
          </div>
        </div>

        {/* Lower-left editorial identity & actions (protected from artwork overlap) */}
        <div
          className={`min-w-0 ${
            showHeroArtwork
              ? "max-w-[70%] sm:max-w-[58%] md:max-w-[54%]"
              : "max-w-xl"
          }`}
        >
          <p
            className={`text-[0.64rem] sm:text-[0.7rem] uppercase tracking-[0.3em] font-medium mb-1.5 ${heroVisual.kickerClass}`}
          >
            Your constellation
          </p>

          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
            <h1 className="font-display text-[1.65rem] sm:text-[2.15rem] md:text-[2.35rem] leading-[1.12] text-ivory drop-shadow-[0_2px_14px_rgba(14,4,20,0.7)] break-words">
              {nameContent ?? (
                <>
                  <span>{resolvedDisplayName}</span>
                  <SelectMugKeychain
                    userId={user.id}
                    activeTierKey={myTier.key}
                    activationKey={
                      subscription?.paymentId ?? subscription?.id ?? user.planExpiresAt ?? null
                    }
                  />
                </>
              )}
              {(!awaitingPhotos || resolvedAge > 0) && <span className="text-[#f0dcae]/90 tabular-nums">, {resolvedAge}</span>}
            </h1>
            {user.verified && <Badge tone="green">✓ Verified</Badge>}
          </div>

          <p className="text-xs sm:text-sm text-ivory-dim/90 mt-2 leading-relaxed max-w-md drop-shadow-[0_1px_8px_rgba(14,4,20,0.65)]">
            This is how you'll appear in discovery. Be genuine — it works.
          </p>

          {!awaitingPhotos && clampedCompleteness < 100 && (
            <div className="mt-2.5">
              <Link
                to="/onboarding?resume=1"
                className="inline-flex items-center gap-1.5 min-h-[44px] -my-2 py-2 text-xs sm:text-[0.8rem] font-medium tracking-wide text-[#f0dcae] hover:text-blush transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0dcae]/60 rounded-md"
              >
                <span>Resume guided setup</span>
                <span aria-hidden="true">→</span>
              </Link>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
