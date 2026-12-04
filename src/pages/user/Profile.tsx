import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { motion, AnimatePresence } from "framer-motion";
import { useAuth } from "../../context/AuthContext";
import { useAsync, useBackend } from "../../lib/data";
import { CITIES } from "../../data/seed";
import { INTEREST_CATEGORIES } from "../../data/interests";
import { LIFESTYLE_CATEGORIES } from "../../data/lifestyle";
import { relationshipGoalOptionsWithLegacy } from "../../data/relationshipGoals";
import { CatalogTagPicker } from "../../components/CatalogTagPicker";
import { HobbiesPicker } from "../../components/HobbiesPicker";
import { IndiaLocationPicker } from "../../components/IndiaLocationPicker";
import {
  Avatar,
  Badge,
  Field,
  PlanBadge,
  Reveal,
  inputCls,
  useToast,
} from "../../components/ui";
import { useDbRefresh } from "./shared";
import PhotoManager from "../../components/PhotoManager";
import { TierAccentBar } from "../../components/MembershipTierBadge";
import SelectMugKeychain from "../../components/SelectMugKeychain";
import { resolveMembershipTier, type MembershipTierKey } from "../../lib/membershipTier";
import { profileCompleteness } from "../../lib/supabase/mappers";
import {
  GENDERS,
  INTERESTED_OPTIONS,
  validateBasicIdentity,
} from "../../lib/profileFields";
import { sanitizeRealLocation } from "../../data/worldLocations";
import {
  COUNTRY_CODES,
  DEFAULT_COUNTRY_CODE,
  splitE164Phone,
  validatePhoneNumber,
} from "../../lib/phone";
import type { Gender, InterestedIn, Subscription } from "../../lib/types";
import selectHeroArt from "../../assets/images/profile_tier_select_1796369253557.jpg";
import signatureHeroArt from "../../assets/images/profile_tier_signature_1796369256212.jpg";
import priveHeroArt from "../../assets/images/profile_tier_prive_1796369256317.jpg";

interface TierHeroVisual {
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

const TIER_HERO_VISUALS: Record<MembershipTierKey, TierHeroVisual> = {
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
      "h-[96%] sm:h-[108%] w-auto max-w-none right-[-2%] bottom-[-2%] opacity-[0.84] sm:opacity-[0.94] [mask-image:linear-gradient(to_right,transparent_0%,transparent_34%,rgba(0,0,0,0.62)_50%,#000_68%)] [-webkit-mask-image:linear-gradient(to_right,transparent_0%,transparent_34%,rgba(0,0,0,0.62)_50%,#000_68%)]",
    cardSurfaceClass:
      "bg-[linear-gradient(135deg,#250c2b_0%,#341236_46%,#1b091f_100%)]",
    borderGlowClass:
      "border border-[#f0dcae]/48 shadow-[0_22px_58px_-16px_rgba(255,61,154,0.32),0_0_30px_-8px_rgba(240,220,174,0.26),inset_0_1px_0_rgba(255,235,204,0.34)]",
    topGlowClass: "bg-[#ff4fa3]/18",
    bottomGlowClass: "bg-[#f0c78a]/16",
    scrimClass:
      "bg-[linear-gradient(95deg,#230b29_0%,rgba(35,11,41,0.9)_34%,rgba(35,11,41,0.44)_56%,transparent_78%)]",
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
      "h-[96%] sm:h-[110%] w-auto max-w-none right-[-2%] bottom-[-3%] opacity-[0.86] sm:opacity-[0.94] [mask-image:linear-gradient(to_right,transparent_0%,transparent_40%,rgba(0,0,0,0.58)_55%,#000_72%)] [-webkit-mask-image:linear-gradient(to_right,transparent_0%,transparent_40%,rgba(0,0,0,0.58)_55%,#000_72%)]",
    cardSurfaceClass:
      "bg-[linear-gradient(135deg,#2c0a26_0%,#45122e_48%,#1e081b_100%)]",
    borderGlowClass:
      "border border-[#f2b3c8]/56 shadow-[0_24px_62px_-16px_rgba(255,61,154,0.4),0_0_34px_-8px_rgba(232,160,128,0.3),inset_0_1px_0_rgba(255,206,222,0.38)]",
    topGlowClass: "bg-[#ff3d9a]/24",
    bottomGlowClass: "bg-[#e99557]/18",
    scrimClass:
      "bg-[linear-gradient(95deg,#2b0a25_0%,rgba(43,10,37,0.92)_36%,rgba(43,10,37,0.48)_58%,transparent_78%)]",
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
      "h-[98%] sm:h-[112%] w-auto max-w-none right-[-2%] bottom-[-3%] opacity-[0.88] sm:opacity-[0.96] [mask-image:linear-gradient(to_right,transparent_0%,transparent_52%,rgba(0,0,0,0.52)_62%,#000_76%)] [-webkit-mask-image:linear-gradient(to_right,transparent_0%,transparent_52%,rgba(0,0,0,0.52)_62%,#000_76%)]",
    cardSurfaceClass:
      "bg-[linear-gradient(135deg,#260717_0%,#440f25_48%,#180511_100%)]",
    borderGlowClass:
      "border border-[#f0dcae]/68 shadow-[0_26px_68px_-14px_rgba(240,220,174,0.34),0_0_38px_-8px_rgba(255,61,154,0.32),inset_0_1px_0_rgba(255,238,198,0.48)]",
    topGlowClass: "bg-[#ff3d9a]/18",
    bottomGlowClass: "bg-[#f0dcae]/20",
    scrimClass:
      "bg-[linear-gradient(95deg,#240716_0%,rgba(36,7,22,0.94)_38%,rgba(36,7,22,0.56)_58%,transparent_78%)]",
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

const reduceMotion =
  typeof window !== "undefined" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/* ---------- Dreamy photo showcase: elegant crossfade between photos ---------- */
function PhotoShowcase({ photos, name }: { photos: string[]; name: string }) {
  const [idx, setIdx] = useState(0);
  useEffect(() => {
    if (idx >= photos.length) setIdx(0);
  }, [photos.length, idx]);

  // Gentle auto-advance, paused for reduced-motion users.
  useEffect(() => {
    if (photos.length < 2 || reduceMotion) return;
    const t = window.setInterval(
      () => setIdx((i) => (i + 1) % photos.length),
      6000,
    );
    return () => window.clearInterval(t);
  }, [photos.length]);

  if (photos.length === 0) {
    return (
      <div className="relative aspect-[4/3] md:aspect-[16/9] overflow-hidden rounded-3xl glass flex flex-col items-center justify-center gap-3 text-center px-6">
        <span className="text-5xl animate-float-slow">✦</span>
        <p className="font-display text-xl text-ivory">Your gallery awaits its first star</p>
        <p className="text-sm text-mist max-w-sm">
          Add a photo below — your first photo becomes your main one in discovery.
        </p>
      </div>
    );
  }

  return (
    <div className="relative aspect-[4/3] md:aspect-[16/9] overflow-hidden rounded-3xl border border-white/10 bg-coal/60">
      <AnimatePresence mode="wait" initial={false}>
        <motion.img
          key={photos[idx]}
          src={photos[idx]}
          alt={`${name}'s photo ${idx + 1}`}
          className="absolute inset-0 h-full w-full object-cover"
          decoding="async"
          initial={{ opacity: 0, scale: 1.04 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.99 }}
          transition={{ duration: 0.8, ease: [0.22, 1, 0.36, 1] }}
        />
      </AnimatePresence>
      <div className="absolute inset-0 bg-gradient-to-t from-midnight/70 via-transparent to-midnight/30 pointer-events-none" />
      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 flex items-center gap-2">
        {photos.map((p, i) => (
          <button
            key={p}
            type="button"
            aria-label={`Show photo ${i + 1}`}
            onClick={() => setIdx(i)}
            className={`h-1.5 rounded-full transition-all duration-500 ${
              i === idx
                ? "w-8 bg-gradient-to-r from-rosegold to-champagne"
                : "w-1.5 bg-white/40 hover:bg-white/70"
            }`}
          />
        ))}
      </div>
      {photos.length > 1 && (
        <>
          <button
            type="button"
            aria-label="Previous photo"
            onClick={() => setIdx((i) => (i - 1 + photos.length) % photos.length)}
            className="absolute left-3 sm:left-4 top-1/2 -translate-y-1/2 rounded-full glass-strong min-w-[44px] min-h-[44px] w-11 h-11 flex items-center justify-center text-ivory hover:text-rosegold transition-colors touch-manipulation"
          >
            ‹
          </button>
          <button
            type="button"
            aria-label="Next photo"
            onClick={() => setIdx((i) => (i + 1) % photos.length)}
            className="absolute right-3 sm:right-4 top-1/2 -translate-y-1/2 rounded-full glass-strong min-w-[44px] min-h-[44px] w-11 h-11 flex items-center justify-center text-ivory hover:text-rosegold transition-colors touch-manipulation"
          >
            ›
          </button>
        </>
      )}
      <span className="absolute top-4 right-4 rounded-full glass-strong px-3 py-1 text-xs text-champagne">
        {idx + 1} / {photos.length}
      </span>
    </div>
  );
}

function SectionTitle({ kicker, title, sub }: { kicker: string; title: string; sub?: string }) {
  return (
    <div className="mb-6">
      <p className="text-[0.7rem] uppercase tracking-[0.3em] text-rosegold">{kicker}</p>
      <h2 className="font-display text-2xl text-ivory mt-1">{title}</h2>
      {sub && <p className="text-sm text-mist mt-1.5">{sub}</p>}
    </div>
  );
}

export default function Profile() {
  const { user, refresh } = useAuth();
  const { toast } = useToast();
  const db = useBackend();
  const tick = useDbRefresh("profiles", "subscriptions", "payments");
  const { data: activeSub } = useAsync(
    async (b): Promise<Subscription | undefined> =>
      user ? b.activeSubscription(user.id) : undefined,
    [user, tick],
    undefined as Subscription | undefined,
  );

  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [countryCode, setCountryCode] = useState(DEFAULT_COUNTRY_CODE);
  const [phoneDigits, setPhoneDigits] = useState("");
  const [age, setAge] = useState(25);
  const [city, setCity] = useState(CITIES[0]);
  const [bio, setBio] = useState("");
  const [relationshipIntent, setRelationshipIntent] = useState("");
  const [gender, setGender] = useState<Gender>("woman");
  const [interestedIn, setInterestedIn] = useState<InterestedIn>("everyone");
  const [interests, setInterests] = useState<string[]>([]);
  const [hobbies, setHobbies] = useState<string[]>([]);
  const [lifestyle, setLifestyle] = useState<string[]>([]);
  const [online, setOnline] = useState(true);
  const [saving, setSaving] = useState(false);
  const [artFailedTier, setArtFailedTier] = useState<string | null>(null);

  // Sync form when the user record changes (e.g. after save).
  useEffect(() => {
    if (!user) return;
    setFirstName(user.firstName);
    setLastName(user.lastName ?? "");
    const split = splitE164Phone(user.phone);
    setCountryCode(split.countryCode);
    setPhoneDigits(split.nationalNumber);
    setAge(user.age);
    setCity(sanitizeRealLocation(user.city));
    setBio(user.bio);
    setRelationshipIntent(user.relationshipIntent);
    setGender(user.gender);
    setInterestedIn(user.interestedIn);
    setInterests(user.interests);
    setHobbies(user.hobbies);
    setLifestyle(user.lifestyle);
    setOnline(user.online);
  }, [user]);

  if (!user) return null;

  const displayName = [firstName || user.firstName, lastName].filter(Boolean).join(" ");

  const liveCompleteness = profileCompleteness({
    bio,
    relationshipIntent,
    city,
    interests,
    photos: user.photos ?? [],
  });

  const saveHobbies = async (nextHobbies: string[]) => {
    const updated = await db.updateUser(user.id, { hobbies: nextHobbies });
    if (!updated) {
      throw new Error("Could not save your hobbies. Please try again.");
    }
    setHobbies(nextHobbies);
    await refresh();
    toast("Hobbies saved.");
  };

  const relationshipGoalOptions = relationshipGoalOptionsWithLegacy(relationshipIntent);

  const save = async () => {
    const errs = validateBasicIdentity(firstName, Number(age));
    if (errs.firstName || errs.age) {
      toast(errs.firstName || errs.age || "Please check your profile details.", "rose");
      return;
    }
    if (!sanitizeRealLocation(city)) {
      toast("Please select a valid city or town.", "rose");
      return;
    }
    let validatedPhone = "";
    if (phoneDigits.trim()) {
      const check = validatePhoneNumber(countryCode, phoneDigits);
      if (!check.ok) {
        toast(check.error, "rose");
        return;
      }
      validatedPhone = check.e164;
    }
    setSaving(true);
    try {
      await db.updateUser(user.id, {
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        phone: validatedPhone,
        age: Number(age),
        city: sanitizeRealLocation(city),
        bio: bio.trim(),
        relationshipIntent,
        gender,
        interestedIn,
        interests,
        hobbies,
        lifestyle,
        online,
      });
      // Sync match_preferences.interested_in so Discover query-level gender filtering reflects changes immediately
      try {
        const existingPrefs = await db.getPrefs(user.id);
        if (existingPrefs.interestedIn !== interestedIn) {
          await db.savePrefs(user.id, { ...existingPrefs, interestedIn });
        }
      } catch {
        /* non-blocking preference sync */
      }
      await refresh();
      toast("Profile saved.");
    } catch (e) {
      toast(
        e instanceof Error ? e.message : "Couldn't save your profile.",
        "rose",
      );
    } finally {
      setSaving(false);
    }
  };

  const radius = 40;
  const circ = 2 * Math.PI * radius;
  const myTier = resolveMembershipTier(user, {
    subscription: activeSub ?? undefined,
  });
  const heroVisual = TIER_HERO_VISUALS[myTier.key];
  const showHeroArtwork = Boolean(heroVisual.artwork && artFailedTier !== myTier.key);
  const ringGradId = `dv-prof-ring-${myTier.key}`;

  return (
    <div className="relative max-w-4xl mx-auto px-0 sm:px-4 py-2 sm:py-6 overflow-x-clip">
      {/* dreamy ambience */}
      <div className="pointer-events-none absolute -top-24 -left-24 h-96 w-96 rounded-full bg-burgundy/30 blur-[120px] animate-aura-shift" />
      <div className="pointer-events-none absolute top-1/3 -right-32 h-80 w-80 rounded-full bg-rosegold/10 blur-[120px]" />
      {[12, 38, 64, 82].map((left, i) => (
        <span
          key={i}
          aria-hidden
          className="pointer-events-none absolute top-10 text-champagne/30 animate-twinkle"
          style={{ left: `${left}%`, animationDelay: `${i * 0.8}s`, fontSize: `${10 + i * 3}px` }}
        >
          ✦
        </span>
      ))}

      {/* membership profile hero card */}
      <Reveal>
        <section
          aria-label="Member profile overview"
          data-tier={myTier.key}
          className={`relative mb-8 overflow-hidden rounded-[1.85rem] sm:rounded-[2.1rem] p-4 sm:p-7 md:p-8 ${heroVisual.cardSurfaceClass} ${heroVisual.borderGlowClass}`}
        >
          <TierAccentBar tier={myTier} />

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
            {/* Top row: Avatar (left) — Membership Tier Badge (upper center) — Completion Ring (right) */}
            <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 sm:gap-5">
              {/* Left: Circular member avatar with tier-colored glowing border */}
              <div className="relative shrink-0 justify-self-start">
                <div className="sm:hidden">
                  <Avatar
                    name={firstName || user.firstName}
                    photo={user.photos[0]}
                    size={74}
                    ring
                    ringClassName={heroVisual.avatarRingClass}
                  />
                </div>
                <div className="hidden sm:block">
                  <Avatar
                    name={firstName || user.firstName}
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

              {/* Upper Center: Membership tier badge */}
              <div className="min-w-0 flex flex-col items-center justify-center text-center px-1">
                <PlanBadge
                  plan={user.plan}
                  planExpiresAt={user.planExpiresAt}
                  subscription={activeSub ?? undefined}
                  size="md"
                />
                {heroVisual.subtitleText && (
                  <p className="hidden sm:block mt-1.5 text-[0.66rem] uppercase tracking-[0.22em] text-ivory-dim/75 truncate max-w-full">
                    {heroVisual.subtitleText}
                  </p>
                )}
              </div>

              {/* Right: Circular profile-completion indicator (actual liveCompleteness) */}
              <div className="flex flex-col items-center gap-1 shrink-0 justify-self-end">
                <div className="relative rounded-full bg-[#18071c]/55 p-1 backdrop-blur-md shadow-[0_8px_24px_rgba(0,0,0,0.38)] ring-1 ring-white/10">
                  <svg
                    className="w-[68px] h-[68px] sm:w-[88px] sm:h-[88px] block"
                    viewBox="0 0 100 100"
                    role="img"
                    aria-label={`${liveCompleteness}% profile complete`}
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
                      strokeDashoffset={circ * (1 - liveCompleteness / 100)}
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
                      {liveCompleteness}%
                    </text>
                  </svg>
                </div>
                <span className="text-[0.6rem] sm:text-[0.64rem] uppercase tracking-[0.24em] text-ivory-dim/80">
                  Complete
                </span>
              </div>
            </div>

            {/* Lower-left editorial identity & actions (protected from artwork overlap) */}
            <div
              className={`min-w-0 ${
                showHeroArtwork
                  ? "max-w-[74%] sm:max-w-[60%] md:max-w-[56%]"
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
                  <span>{displayName}</span>
                  <SelectMugKeychain
                    userId={user.id}
                    activeTierKey={myTier.key}
                    activationKey={activeSub?.paymentId ?? activeSub?.id ?? user.planExpiresAt ?? null}
                  />
                  <span className="text-[#f0dcae]/90 tabular-nums">, {age}</span>
                </h1>
                {user.verified && <Badge tone="green">✓ Verified</Badge>}
              </div>

              <p className="text-xs sm:text-sm text-ivory-dim/90 mt-2 leading-relaxed max-w-md drop-shadow-[0_1px_8px_rgba(14,4,20,0.65)]">
                This is how you'll appear in discovery. Be genuine — it works.
              </p>

              {liveCompleteness < 100 && (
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
      </Reveal>

      {/* photo showcase + manager */}
      <Reveal delay={0.05}>
        <section className="mb-8">
          <PhotoShowcase photos={user.photos} name={displayName} />
        </section>
      </Reveal>

      <Reveal delay={0.08}>
        <div className="glass rounded-[2rem] p-5 sm:p-6 md:p-8 mb-8 relative overflow-hidden">
          <div className="absolute -bottom-20 -left-20 h-56 w-56 rounded-full bg-burgundy/25 blur-[90px]" />
          <div className="relative">
            <PhotoManager />
          </div>
        </div>
      </Reveal>

      {/* about */}
      <Reveal>
        <section className="glass rounded-[2rem] p-5 sm:p-6 md:p-8 mb-8 relative overflow-hidden">
          <div className="absolute -top-16 -right-16 h-48 w-48 rounded-full bg-champagne/10 blur-[80px]" />
          <div className="relative">
            <SectionTitle
              kicker="About you"
              title="Write your story"
              sub="A few honest lines — what a great first evening looks like, what you're into."
            />
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <Field label="First name">
                <input className={inputCls} value={firstName} onChange={(e) => setFirstName(e.target.value)} maxLength={40} />
              </Field>
              <Field label="Last name">
                <input
                  className={inputCls}
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                  maxLength={40}
                  placeholder="Optional"
                />
              </Field>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5 mt-5">
              <Field label="Age (18+)">
                <input
                  type="number"
                  className={inputCls}
                  value={age}
                  min={18}
                  max={100}
                  onChange={(e) => setAge(Number(e.target.value))}
                />
              </Field>
              <Field label="City">
                <IndiaLocationPicker
                  value={city}
                  onChange={(nextCity) => setCity(nextCity)}
                />
              </Field>
              <Field label="Phone number" hint="Private — never shown in discovery">
                <div className="grid grid-cols-[100px_1fr] gap-2">
                  <select
                    aria-label="Country dial code"
                    className={inputCls}
                    value={countryCode}
                    onChange={(e) => setCountryCode(e.target.value)}
                  >
                    {COUNTRY_CODES.map((c) => (
                      <option key={c.code} value={c.code} className="bg-onyx text-ivory">
                        {c.iso} {c.code}
                      </option>
                    ))}
                  </select>
                  <input
                    className={inputCls}
                    type="tel"
                    inputMode="numeric"
                    value={phoneDigits}
                    onChange={(e) => setPhoneDigits(e.target.value.replace(/[^\d\s-]/g, "").slice(0, 15))}
                    placeholder="98765 43210"
                  />
                </div>
              </Field>
            </div>
            <Field label="Bio" hint="A few honest lines about you — what a great first date looks like, what you're into.">
              <textarea
                className={`${inputCls} min-h-[110px] resize-y`}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                maxLength={500}
                placeholder="Tell your story…"
              />
            </Field>
          </div>
        </section>
      </Reveal>

      {/* matching preferences */}
      <Reveal>
        <section className="glass rounded-[2rem] p-5 sm:p-6 md:p-8 mb-8 relative overflow-hidden">
          <div className="absolute -bottom-16 -right-16 h-48 w-48 rounded-full bg-rosegold/10 blur-[80px]" />
          <div className="relative">
            <SectionTitle
              kicker="Matching preferences"
              title="Who you're hoping to meet"
              sub="These shape your discovery deck and compatibility."
            />
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              <Field label="I identify as">
                <select className={inputCls} value={gender} onChange={(e) => setGender(e.target.value as Gender)}>
                  {GENDERS.map((g) => (
                    <option key={g.id} value={g.id}>{g.label}</option>
                  ))}
                </select>
              </Field>
              <Field label="Interested in">
                <select className={inputCls} value={interestedIn} onChange={(e) => setInterestedIn(e.target.value as InterestedIn)}>
                  {INTERESTED_OPTIONS.map((g) => (
                    <option key={g.id} value={g.id}>{g.label}</option>
                  ))}
                </select>
              </Field>
              <Field label="Relationship intent">
                <select className={inputCls} value={relationshipIntent} onChange={(e) => setRelationshipIntent(e.target.value)}>
                  <option value="">Prefer not to say</option>
                  {relationshipGoalOptions.map((r) => (
                    <option key={r} value={r}>{r}</option>
                  ))}
                </select>
              </Field>
            </div>
          </div>
        </section>
      </Reveal>

      {/* interests, hobbies, lifestyle */}
      <Reveal>
        <section className="glass rounded-[2rem] p-5 sm:p-6 md:p-8 mb-8 relative overflow-hidden">
          <div className="absolute top-0 left-1/3 h-40 w-40 rounded-full bg-celestial/10 blur-[80px]" />
          <div className="relative space-y-8">
            <SectionTitle
              kicker="Your world"
              title="Interests, hobbies & lifestyle"
              sub="Interests power your compatibility scores — the rest helps our curators seat you well."
            />
            <Field label={`Interests (${interests.length})`} hint="Search 400+ curated interests across categories or add your own. Optional — powers compatibility.">
              <CatalogTagPicker
                categories={INTEREST_CATEGORIES}
                selected={interests}
                onChange={setInterests}
                tone="gold"
                searchPlaceholder="Search 400+ interests or categories (e.g. Chai, Bollywood, Trekking, Yoga)…"
                customPlaceholder="Or add your own interest…"
                emptySelectedText="None yet — optional, search or browse categories below."
              />
            </Field>

            <div className="hairline" />

            <div className="block">
              <span className="text-[0.72rem] uppercase tracking-[0.2em] text-mist">
                Hobbies{hobbies.length > 0 ? ` (${hobbies.length}/5)` : ""}
              </span>
              <div className="mt-2">
                <HobbiesPicker value={hobbies} onSave={saveHobbies} />
              </div>
              <span className="block mt-1.5 text-xs text-mist/80">
                Choose 3 to 5 hobbies you genuinely enjoy — displayed in your chosen order.
              </span>
            </div>

            <div className="hairline" />

            <Field label={`Lifestyle (${lifestyle.length})`} hint="Optional — choose from 200+ lifestyle options across 34 categories, or add your own.">
              <CatalogTagPicker
                categories={LIFESTYLE_CATEGORIES}
                selected={lifestyle}
                onChange={setLifestyle}
                tone="rose"
                searchPlaceholder="Search lifestyle options (e.g. Early riser, Vegetarian, Non-smoker, Dog lover)…"
                customPlaceholder="Or add a custom lifestyle note…"
                emptySelectedText="None added — optional, share whatever feels right."
              />
            </Field>
          </div>
        </section>
      </Reveal>

      {/* privacy */}
      <Reveal>
        <section className="glass rounded-[2rem] p-5 sm:p-6 md:p-8 mb-8">
          <SectionTitle
            kicker="Privacy"
            title="Your presence"
            sub="Control how visible you are while you're here."
          />
          <label className="flex items-center justify-between gap-4 glass rounded-2xl px-4 sm:px-5 py-4 cursor-pointer card-hover">
            <div className="min-w-0 flex-1">
              <p className="text-ivory font-medium">Show me as online</p>
              <p className="text-xs text-mist mt-0.5">Matches can see when you're around to chat.</p>
            </div>
            <input
              type="checkbox"
              checked={online}
              onChange={(e) => setOnline(e.target.checked)}
              className="h-5 w-5 accent-[#FF3D9A] shrink-0"
            />
          </label>
        </section>
      </Reveal>

      {/* save */}
      <Reveal>
        <div className="flex justify-end mb-10">
          <motion.button
            onClick={save}
            disabled={saving}
            whileTap={{ scale: 0.97 }}
            className="btn-gold rounded-full px-10 py-3.5 min-h-[44px] w-full sm:w-auto font-medium disabled:opacity-60"
          >
            {saving ? "Saving…" : "Save profile"}
          </motion.button>
        </div>
      </Reveal>

      {/* account controls */}
      <Reveal>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-4">
          <Link to="/settings" className="glass rounded-3xl p-6 card-hover block relative overflow-hidden">
            <div className="absolute -top-10 -right-10 h-32 w-32 rounded-full bg-rosegold/10 blur-[60px]" />
            <p className="text-[0.7rem] uppercase tracking-[0.25em] text-rosegold mb-2">Account</p>
            <p className="font-display text-xl text-ivory">Settings & data</p>
            <p className="text-sm text-mist mt-1">Notifications, sign-out, and account deletion live here.</p>
          </Link>
          <Link to="/privacy" className="glass rounded-3xl p-6 card-hover block relative overflow-hidden">
            <div className="absolute -top-10 -right-10 h-32 w-32 rounded-full bg-champagne/10 blur-[60px]" />
            <p className="text-[0.7rem] uppercase tracking-[0.25em] text-champagne mb-2">Privacy</p>
            <p className="font-display text-xl text-ivory">How you're seen</p>
            <p className="text-sm text-mist mt-1">Blocking, visibility, and who can find you.</p>
          </Link>
        </div>
      </Reveal>
    </div>
  );
}
