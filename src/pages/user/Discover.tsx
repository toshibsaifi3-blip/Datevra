import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { LockKeyhole } from "lucide-react";
import {
  AnimatePresence,
  motion,
  useMotionValue,
  useReducedMotion,
  useTransform,
} from "framer-motion";
import { useAuth } from "../../context/AuthContext";
import { useAsync, useBackend } from "../../lib/data";
import {
  activeFilterLabels,
  BROAD_DEFAULT_PREFS,
  computeCompatibility,
  isCompatibilityEligible,
  MIN_COMPATIBILITY_SCORE,
  rankCandidates,
} from "../../lib/compat";
import { RELATIONSHIP_INTENTS } from "../../data/seed";
import { getRelationshipIntentionOption } from "../../data/relationshipGoals";
import { RelationshipIntentionIcon } from "../../components/RelationshipIntentionsDropdown";
import { IndiaCityMultiPicker } from "../../components/IndiaLocationPicker";
import {
  Avatar,
  Badge,
  EmptyState,
  Field,
  Modal,
  Skeleton,
  inputCls,
  useToast,
} from "../../components/ui";
import MatchOverlay, { type MatchCelebration } from "../../components/MatchOverlay";
import { LimitReachedModal, DailyLimitCounters } from "../../components/LimitModal";
import { CompatibilityBlockedModal } from "../../components/CompatibilityBlockedModal";
import { MembershipTierBadge, TierAccentBar } from "../../components/MembershipTierBadge";
import { resolveMembershipTier } from "../../lib/membershipTier";
import { isUserOnline, usePresenceClock } from "../../lib/presence";
import { excludedIdsFor, useDbRefresh } from "./shared";
import type { DailyUsage, MatchPreferences, UserProfile } from "../../lib/types";

const REPORT_REASONS = [
  "Inappropriate behaviour",
  "Fake or misleading profile",
  "Harassment",
  "Spam or solicitation",
  "Underage concern",
  "Other",
];

/** No member data or image is mounted in the locked card. */
function LockedDiscoveryCard() {
  return (
    <section
      aria-label="Daily discovery limit"
      className="relative isolate w-full max-w-md mx-auto flex-1 min-h-0 lg:h-[530px] max-h-[530px] rounded-[1.75rem] sm:rounded-[2rem] overflow-hidden border border-rosegold/30 bg-[#24132e] flex flex-col justify-center items-center text-center px-5 py-4"
    >
      <div aria-hidden="true" className="absolute inset-0 -z-20 overflow-hidden pointer-events-none blur-[16px] scale-110">
        <div className="absolute inset-0 bg-gradient-to-tr from-[#472449] via-[#bd738a] to-[#795182]" />
        <div className="absolute top-[17%] -left-[8%] w-2/5 aspect-square rounded-full bg-[#f7bf98]/75" />
        <div className="absolute top-[30%] right-[3%] w-1/5 aspect-square rounded-full bg-[#ffe3be]/85" />
        <div className="absolute top-[9%] left-1/2 -translate-x-1/2 w-[46%] h-[58%] rounded-[50%] bg-[#31192f]" />
        <div className="absolute top-[17%] left-1/2 -translate-x-1/2 w-[32%] h-[34%] rounded-[50%] bg-[#efb698]" />
        <div className="absolute top-[54%] left-1/2 -translate-x-1/2 w-[94%] h-[72%] rounded-[48%] bg-[#342043]" />
      </div>
      <div aria-hidden="true" className="absolute inset-0 -z-10 bg-gradient-to-b from-midnight/15 via-midnight/55 to-midnight/95" />
      <div className="my-auto flex flex-col items-center gap-3 sm:gap-4">
        <span className="grid place-items-center rounded-full border border-white/30 bg-white/10 backdrop-blur-md h-14 w-14 sm:h-16 sm:w-16">
          <LockKeyhole aria-hidden="true" className="text-ivory" size={26} strokeWidth={1.6} />
        </span>
        <h2 className="font-display text-[1.65rem] sm:text-3xl leading-tight text-ivory">
          You’ve reached today’s limit
        </h2>
        <p className="text-sm text-ivory/90">New profiles unlock at midnight IST.</p>
        <Link to="/membership" className="btn-gold mt-1 rounded-full px-8 py-3 min-h-[46px] inline-flex items-center justify-center text-sm font-semibold">
          Upgrade to unlock
        </Link>
      </div>
    </section>
  );
}

function CompatBar({ score, factors }: { score: number; factors: string[] }) {
  const reducedMotion = useReducedMotion();
  const eligible = isCompatibilityEligible(score);
  return (
    <div>
      <div className="flex justify-between items-center text-xs text-mist mb-1.5 gap-2">
        <span className="uppercase tracking-[0.18em]">Compatibility</span>
        <span className="flex items-center gap-2">
          <span
            className={`text-[0.68rem] ${
              eligible ? "text-emerald-300/90" : "text-mist/80"
            }`}
          >
            {eligible
              ? `✓ Meets ${MIN_COMPATIBILITY_SCORE}%+ match threshold`
              : `Below ${MIN_COMPATIBILITY_SCORE}% match threshold`}
          </span>
          <span className="text-champagne font-semibold">{score}%</span>
        </span>
      </div>
      <div className="h-2 rounded-full bg-white/10 overflow-hidden">
        <motion.div
          className="h-full rounded-full bg-gradient-to-r from-rosegold via-champagne to-rosegold"
          initial={reducedMotion ? { width: `${score}%` } : { width: 0 }}
          animate={{ width: `${score}%` }}
          transition={
            reducedMotion
              ? { duration: 0.01 }
              : { duration: 0.9, ease: [0.22, 1, 0.36, 1] }
          }
        />
      </div>
      <ul className="mt-2.5 space-y-1">
        {factors.slice(0, 3).map((f) => (
          <li key={f} className="text-xs text-ivory-dim/90 flex gap-1.5">
            <span className="text-rosegold">✦</span>
            <span>{f}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

type Ranked = ReturnType<typeof rankCandidates>[number];

const cardVariants = {
  enter: (d: number) => ({ x: d * 90, opacity: 0, rotate: d * 2.5, scale: 0.96 }),
  center: { x: 0, opacity: 1, rotate: 0, scale: 1 },
  exit: (d: number) => ({
    x: d * 480,
    opacity: 0,
    rotate: d * 14,
    scale: 0.92,
    transition: { duration: 0.32, ease: [0.32, 0, 0.67, 0] as const },
  }),
};

const reducedCardVariants = {
  enter: () => ({ opacity: 0 }),
  center: { opacity: 1 },
  exit: () => ({ opacity: 0, transition: { duration: 0.08 } }),
};

export function ProfileCard({
  entry,
  onView,
  onSwipe,
  busy,
}: {
  entry: Ranked;
  onView: () => void;
  /** direction: 1 = liked (swiped right), -1 = passed (swiped left) */
  onSwipe: (dir: 1 | -1) => void;
  busy?: boolean;
}) {
  const p = entry.profile;
  const tier = resolveMembershipTier(p);
  const reducedMotion = useReducedMotion();
  const x = useMotionValue(0);
  const likeOpacity = useTransform(x, [40, 130], [0, 1]);
  const passOpacity = useTransform(x, [-40, -130], [0, 1]);
  const rotate = useTransform(x, [-260, 260], [-10, 10]);

  const photos = useMemo(() => (p.photos && p.photos.length > 0 ? p.photos : []), [p.photos]);
  const [photoIdx, setPhotoIdx] = useState(0);
  const [imgFailed, setImgFailed] = useState(false);
  const [imgLoading, setImgLoading] = useState(false);
  const draggingRef = useRef(false);

  const currentPhoto = photos[photoIdx];
  const nextPhoto = photos[photoIdx + 1];

  useEffect(() => {
    if (!nextPhoto) return;
    const preloader = new Image();
    preloader.src = nextPhoto;
  }, [nextPhoto]);

  const handlePrevPhoto = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (draggingRef.current) return;
    if (photoIdx > 0) {
      setPhotoIdx((i) => i - 1);
      setImgFailed(false);
      setImgLoading(true);
    }
  };

  const handleNextPhoto = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (draggingRef.current) return;
    if (photoIdx < photos.length - 1) {
      setPhotoIdx((i) => i + 1);
      setImgFailed(false);
      setImgLoading(true);
    }
  };

  return (
    <motion.div
      drag={busy ? false : "x"}
      style={reducedMotion ? undefined : { x, rotate }}
      dragConstraints={{ left: 0, right: 0 }}
      dragElastic={0.55}
      onDragStart={() => {
        draggingRef.current = true;
      }}
      onDragEnd={(_, info) => {
        setTimeout(() => {
          draggingRef.current = false;
        }, 80);
        if (busy) return;
        if (info.offset.x > 110) onSwipe(1);
        else if (info.offset.x < -110) onSwipe(-1);
      }}
      data-tier={tier.key}
      className={`glass-strong glow-border rounded-[1.75rem] sm:rounded-[2rem] overflow-hidden relative cursor-grab active:cursor-grabbing touch-pan-y select-none shadow-[0_24px_60px_-18px_rgba(16,9,31,0.85)] h-full flex flex-col lg:block ${tier.cardAccentClassName}`}
    >
      <TierAccentBar tier={tier} />
      {/* Drag stamps */}
      <motion.div
        style={{ opacity: likeOpacity }}
        className="absolute top-14 left-5 sm:top-16 sm:left-6 z-30 rotate-[-14deg] rounded-xl border-4 border-rosegold bg-rosegold/15 backdrop-blur px-3.5 py-1 sm:px-4 sm:py-1.5 font-display text-xl sm:text-2xl tracking-[0.2em] text-rosegold pointer-events-none"
      >
        LIKE
      </motion.div>
      <motion.div
        style={{ opacity: passOpacity }}
        className="absolute top-14 right-5 sm:top-16 sm:right-6 z-30 rotate-[14deg] rounded-xl border-4 border-mist bg-midnight/40 backdrop-blur px-3.5 py-1 sm:px-4 sm:py-1.5 font-display text-xl sm:text-2xl tracking-[0.2em] text-mist pointer-events-none"
      >
        NOPE
      </motion.div>

      {/* Classic Tinder-style full-card photograph with multi-photo tap navigation */}
      <div className="relative flex-1 min-h-[200px] sm:min-h-[280px] h-full lg:flex-none lg:h-[530px] overflow-hidden">
        {/* Segmented photo indicators at top */}
        {photos.length > 1 && (
          <div
            aria-hidden="true"
            className="absolute top-2.5 sm:top-3 inset-x-4 z-30 flex items-center gap-1.5 pointer-events-none"
          >
            {photos.map((_, i) => (
              <div
                key={i}
                className={`h-1 flex-1 rounded-full ${
                  reducedMotion ? "" : "transition-all duration-300"
                } ${
                  i === photoIdx
                    ? "bg-white shadow-[0_0_8px_rgba(255,255,255,0.8)]"
                    : i < photoIdx
                      ? "bg-white/60"
                      : "bg-white/25"
                }`}
              />
            ))}
          </div>
        )}

        {/* Tap zones for previous / next photo */}
        {photos.length > 1 && (
          <>
            <button
              type="button"
              aria-label={`Previous photo of ${p.firstName}`}
              onClick={handlePrevPhoto}
              disabled={photoIdx === 0}
              className="absolute inset-y-0 left-0 w-[40%] z-20 cursor-pointer disabled:cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-champagne"
            />
            <button
              type="button"
              aria-label={`Next photo of ${p.firstName}`}
              onClick={handleNextPhoto}
              disabled={photoIdx === photos.length - 1}
              className="absolute inset-y-0 right-0 w-[60%] z-20 cursor-pointer disabled:cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-champagne"
            />
          </>
        )}

        {currentPhoto && !imgFailed ? (
          <>
            {imgLoading && (
              <div
                aria-hidden="true"
                className="absolute inset-0 bg-gradient-to-br from-coal via-burgundy-deep/60 to-midnight animate-pulse"
              />
            )}
            <img
              key={currentPhoto}
              src={currentPhoto}
              alt={`${p.firstName}'s photo ${photoIdx + 1} of ${photos.length}`}
              className={`absolute inset-0 h-full w-full object-cover pointer-events-none ${
                reducedMotion ? "" : "transition-opacity duration-300"
              } ${imgLoading ? "opacity-0" : "opacity-100"}`}
              decoding="async"
              fetchPriority="high"
              draggable={false}
              onLoad={() => setImgLoading(false)}
              onError={() => {
                setImgFailed(true);
                setImgLoading(false);
              }}
            />
          </>
        ) : (
          <div className="absolute inset-0 bg-gradient-to-br from-coal via-burgundy-deep to-midnight flex items-center justify-center">
            <span className="font-display text-7xl text-champagne/60">
              {p.firstName.charAt(0)}
            </span>
          </div>
        )}

        {/* Subtle top scrim for progress bar & Full Profile button readability */}
        <div className="absolute top-0 inset-x-0 h-28 bg-gradient-to-b from-midnight/70 via-midnight/25 to-transparent pointer-events-none" />
        {/* Bottom gradient scrim for readable name & age overlay */}
        <div className="absolute bottom-0 inset-x-0 h-1/2 bg-gradient-to-t from-midnight via-midnight/65 to-transparent pointer-events-none" />
        <div className="absolute inset-0 bg-gradient-to-tr from-burgundy/25 via-transparent to-rosegold/15 pointer-events-none" />

        {/* Upper-left Membership Tier badge */}
        <div className="absolute top-4 left-3 sm:top-6 sm:left-4 z-30 pointer-events-none flex items-center min-h-[40px] sm:min-h-[44px]">
          <MembershipTierBadge profile={p} size="sm" variant="overlay" />
        </div>

        {/* Upper-right Full Profile button (isolated from card drag/swipe & photo taps) */}
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (draggingRef.current) return;
            onView();
          }}
          aria-label={`Full Profile of ${p.firstName}`}
          className="absolute top-4 right-3 sm:top-6 sm:right-4 z-30 rounded-full bg-midnight/75 backdrop-blur-md border border-champagne/40 px-3.5 sm:px-4 min-h-[40px] sm:min-h-[44px] text-xs font-medium tracking-wide text-ivory hover:border-rosegold/70 hover:bg-midnight/90 transition-colors shadow-[0_6px_24px_rgba(16,9,31,0.65)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-champagne"
        >
          Full Profile
        </button>

        {/* Minimal Name & Age overlay near bottom of photograph */}
        <div className="absolute bottom-0 inset-x-0 p-4 sm:p-6 z-20 pointer-events-none">
          <h2 className="font-display text-2xl sm:text-3xl md:text-4xl font-semibold text-ivory tracking-wide leading-tight drop-shadow-[0_2px_16px_rgba(0,0,0,0.9)]">
            {p.firstName}, {p.age}
          </h2>
        </div>
      </div>
    </motion.div>
  );
}

interface DeckData {
  deck: ReturnType<typeof rankCandidates>;
  savedIds: string[];
  prefs: MatchPreferences;
  likedIds: string[];
}

export default function Discover() {
  const { user, refresh: refreshAuth } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const { key: locationKey } = useLocation();
  const db = useBackend();
  const reducedMotion = useReducedMotion();
  const tick = useDbRefresh("likes", "matches", "blocks", "profiles");
  const nowMs = usePresenceClock();

  // Always start Discover at the top when navigating via BottomNav (even on repeat taps)
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "instant" as ScrollBehavior });
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  }, [locationKey]);

  const [dir, setDir] = useState<1 | -1>(1);
  const [celebration, setCelebration] = useState<MatchCelebration | null>(null);
  const [viewing, setViewing] = useState<UserProfile | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [prefsDraft, setPrefsDraft] = useState<MatchPreferences | null>(null);
  const [reportFor, setReportFor] = useState<UserProfile | null>(null);
  const [reportReason, setReportReason] = useState(REPORT_REASONS[0]);
  const [reportDetails, setReportDetails] = useState("");
  const [confirmBlock, setConfirmBlock] = useState(false);
  const [actedState, setActedState] = useState<{ userId: string; ids: Set<string> }>({
    userId: "",
    ids: new Set(),
  });
  const [passedState, setPassedState] = useState<{ userId: string; ids: Set<string> }>({
    userId: "",
    ids: new Set(),
  });
  const [limitKind, setLimitKind] = useState<"likes" | "interests" | null>(null);
  const [compatBlocked, setCompatBlocked] = useState<{
    name?: string;
    score?: number | null;
  } | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [liveStatus, setLiveStatus] = useState("");
  const busyActionRef = useRef(false);

  const actedLocal = useMemo(
    () => (actedState.userId === (user?.id ?? "") ? actedState.ids : new Set<string>()),
    [actedState, user?.id],
  );
  const passedLocal = useMemo(
    () => (passedState.userId === (user?.id ?? "") ? passedState.ids : new Set<string>()),
    [passedState, user?.id],
  );

  // Like windows and daily Discover views have independent reset times.
  const { data: usage, refresh: refreshUsage } = useAsync(
    (b) => (user ? b.getDailyUsage(user.id) : Promise.resolve(null)),
    [db, user?.id],
    null as DailyUsage | null,
  );

  const {
    data,
    loading,
    error,
    refresh,
  } = useAsync(
    async (b): Promise<DeckData | null> => {
      if (!user) return null;
      const [profiles, prefs, savedIds, sent] = await Promise.all([
        b.listProfiles(),
        b.getPrefs(user.id),
        b.savedProfiles(user.id),
        b.likesSent(user.id),
      ]);
      const excluded = await excludedIdsFor(b, user.id, profiles);
      return {
        deck: rankCandidates(user, profiles, prefs, excluded),
        savedIds,
        prefs,
        likedIds: sent.map((l) => l.toUserId),
      };
    },
    [user, tick],
    null as DeckData | null,
  );

  const deck = useMemo(() => data?.deck ?? [], [data?.deck]);
  const visibleDeck = useMemo(
    () => deck.filter((d) => !actedLocal.has(d.profile.id)),
    [deck, actedLocal],
  );
  // Authorize the current card before displaying it or enabling keyboard actions.
  // The server counts distinct profiles across reloads, filter changes and tabs.
  const candidate = visibleDeck[0] ?? null;
  const viewDay = Math.floor((nowMs + 330 * 60_000) / 86_400_000); // Midnight IST
  const viewKey = user && candidate ? `${user.id}:${candidate.profile.id}:${viewDay}` : "";
  const [decision, setDecision] = useState<{ key: string; status: "allowed" | "limited" | "error" } | null>(null);
  const deferred = loading || !!error || busyAction || !!celebration || !!compatBlocked || filtersOpen || !!viewing || !!limitKind;
  useEffect(() => {
    if (!user || !candidate || deferred || decision?.key === viewKey) return;
    const me = user;
    const profile = candidate.profile;
    let cancelled = false;
    const authorize = async () => {
      if (cancelled || document.hidden) return;
      document.removeEventListener("visibilitychange", authorize);
      try {
        await db.recordProfileInterest(me.id, profile.id);
        if (cancelled) return;
        setDecision({ key: viewKey, status: "allowed" });
      } catch (err) {
        if (cancelled) return;
        const limited = err instanceof Error && err.message.includes("DAILY_INTEREST_LIMIT_REACHED");
        setDecision({ key: viewKey, status: limited ? "limited" : "error" });
      }
      refreshUsage();
    };
    if (document.hidden) document.addEventListener("visibilitychange", authorize);
    else void authorize();
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", authorize);
    };
  }, [db, user, candidate, deferred, viewKey, decision?.key, refreshUsage]);
  const viewStatus = decision?.key === viewKey ? decision?.status : null;
  const current = viewStatus === "allowed" ? candidate : null;
  const remaining = usage && !usage.isPaid
    ? Math.min(visibleDeck.length, Math.max(0, usage.interestLimit - usage.interestsUsed) + (current ? 1 : 0))
    : visibleDeck.length;
  const next = visibleDeck[1] ?? null;
  const saved = useMemo(() => new Set(data?.savedIds ?? []), [data?.savedIds]);
  const likedIds = useMemo(() => new Set(data?.likedIds ?? []), [data?.likedIds]);
  const prefs = data?.prefs ?? null;
  const filterTags = useMemo(() => activeFilterLabels(prefs), [prefs]);

  const markActed = useCallback(
    (id: string) => {
      const uid = user?.id ?? "";
      setActedState((prev) => {
        const base = prev.userId === uid ? prev.ids : new Set<string>();
        const nextSet = new Set(base);
        nextSet.add(id);
        return { userId: uid, ids: nextSet };
      });
    },
    [user?.id],
  );

  const markPassed = useCallback(
    (id: string) => {
      const uid = user?.id ?? "";
      setPassedState((prev) => {
        const base = prev.userId === uid ? prev.ids : new Set<string>();
        const nextSet = new Set(base);
        nextSet.add(id);
        return { userId: uid, ids: nextSet };
      });
    },
    [user?.id],
  );

  // Opening a card already on screen doesn't consume another daily view.
  const openProfile = useCallback((profile: UserProfile) => setViewing(profile), []);

  const doPass = useCallback(
    async (id: string, name?: string) => {
      if (!user || busyActionRef.current) return;
      const me = user;
      busyActionRef.current = true;
      setBusyAction(true);
      try {
        await db.sendPass(me.id, id);
        markPassed(id);
        markActed(id);
        setLiveStatus(name ? `Passed on ${name}` : "Passed");
        refresh();
      } catch (e) {
        toast(
          e instanceof Error ? e.message : "Couldn't pass right now.",
          "rose",
        );
      } finally {
        busyActionRef.current = false;
        setBusyAction(false);
      }
    },
    [db, user, markPassed, markActed, refresh, toast],
  );

  const doLike = useCallback(
    async (id: string, name?: string) => {
      if (!user || busyActionRef.current) return;
      const me = user;
      busyActionRef.current = true;
      setBusyAction(true);
      try {
        const res = await db.sendLike(me.id, id);
        markActed(id);
        refresh();
        void refreshUsage();
        if (res.compatibilityBlocked) {
          const score = typeof res.compatibility === "number" ? res.compatibility : null;
          setLiveStatus(
            name
              ? `Not quite a match with ${name} yet (${score ?? "below"}% vs ${MIN_COMPATIBILITY_SCORE}% required)`
              : "Compatibility below match threshold",
          );
          setCompatBlocked({ name, score });
        } else if (res.match) {
          // Honest mutual-match check: confirm the returned match really exists
          // in this user's mutual matches before celebrating anything.
          const mutuals = await db.matchesFor(me.id);
          const real = mutuals.find((m) => m.id === res.match!.id);
          if (real) {
            const convs = await db.conversationsFor(me.id);
            const conv = convs.find((c) => c.matchId === real.id);
            const otherId = real.userA === me.id ? real.userB : real.userA;
            const other = await db.getUser(otherId);
            setLiveStatus(`It's a match with ${other?.firstName ?? "your match"}!`);
            setCelebration({
              name: other?.firstName ?? "your match",
              matchPhoto: other?.photos[0],
              mePhoto: me.photos?.[0],
              matchPlan: other?.plan ?? null,
              matchPlanExpiresAt: other?.planExpiresAt ?? null,
              convId: conv ? conv.id : null,
            });
          } else {
            toast("Liked ♥ — fingers crossed it's mutual.");
          }
        } else {
          setLiveStatus(name ? `Liked ${name}` : "Liked");
          toast("Liked ♥ — fingers crossed it's mutual.");
        }
      } catch (e) {
        if (e instanceof Error && e.message.includes("DAILY_LIKE_LIMIT_REACHED")) {
          setLimitKind("likes");
          void refreshUsage();
        } else {
          toast(
            e instanceof Error ? e.message : "Couldn't send the like.",
            "rose",
          );
        }
      } finally {
        busyActionRef.current = false;
        setBusyAction(false);
      }
    },
    [db, user, markActed, refresh, refreshUsage, toast],
  );

  const swipe = useCallback(
    (d: 1 | -1, id: string, name?: string) => {
      if (busyActionRef.current) return;
      setDir(d);
      if (d === 1) void doLike(id, name);
      else void doPass(id, name);
    },
    [doLike, doPass],
  );

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const activeEl = document.activeElement as HTMLElement | null;
      const isFormOrDialogControl =
        activeEl &&
        (activeEl.tagName === "INPUT" ||
          activeEl.tagName === "TEXTAREA" ||
          activeEl.tagName === "SELECT" ||
          activeEl.isContentEditable ||
          Boolean(activeEl.closest('[role="dialog"]')));
      if (isFormOrDialogControl) return;
      if (viewing || filtersOpen || reportFor || limitKind || celebration || compatBlocked) return;
      if (!current || busyActionRef.current) return;

      if (e.key === "ArrowLeft") {
        e.preventDefault();
        swipe(-1, current.profile.id, current.profile.firstName);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        swipe(1, current.profile.id, current.profile.firstName);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        void openProfile(current.profile);
      } else if (e.key === " ") {
        // Only trigger openProfile on Space if not focused on an interactive button/link
        const tag = activeEl?.tagName;
        if (tag === "BUTTON" || tag === "A" || activeEl?.getAttribute("role") === "button") {
          return;
        }
        e.preventDefault();
        void openProfile(current.profile);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [current, viewing, filtersOpen, reportFor, limitKind, celebration, compatBlocked, swipe, openProfile]);

  if (!user) return null;
  const me = user;
  const viewingTier = viewing ? resolveMembershipTier(viewing) : null;

  const toggleSave = async (id: string) => {
    try {
      if (saved.has(id)) {
        await db.unsaveProfile(me.id, id);
        toast("Removed from saved.");
      } else {
        await db.saveProfile(me.id, id);
        toast("Saved to your list.");
      }
      refresh();
    } catch (e) {
      toast(
        e instanceof Error ? e.message : "Couldn't update saved list.",
        "rose",
      );
    }
  };

  const openFilters = () => {
    setPrefsDraft({ ...(data?.prefs ?? BROAD_DEFAULT_PREFS) });
    setFiltersOpen(true);
  };

  const applyFilters = async () => {
    if (prefsDraft) {
      try {
        const sanitized: MatchPreferences = {
          ...prefsDraft,
          ageMin: Math.max(18, Math.min(99, prefsDraft.ageMin)),
          ageMax: Math.max(
            Math.max(18, Math.min(99, prefsDraft.ageMin)),
            Math.min(99, prefsDraft.ageMax),
          ),
          minSharedInterests: Math.max(0, Math.min(10, prefsDraft.minSharedInterests)),
        };
        await db.savePrefs(me.id, sanitized);
        if (sanitized.interestedIn !== me.interestedIn) {
          try {
            await db.updateUser(me.id, { interestedIn: sanitized.interestedIn });
            await refreshAuth();
          } catch {
            /* non-blocking profile sync */
          }
        }
        refresh();
        toast("Discovery preferences updated.");
      } catch (e) {
        toast(
          e instanceof Error ? e.message : "Couldn't save preferences.",
          "rose",
        );
      }
    }
    setFiltersOpen(false);
  };

  const resetFilters = async () => {
    try {
      const nextPrefs: MatchPreferences = {
        ...BROAD_DEFAULT_PREFS,
        interestedIn: me.interestedIn ?? "everyone",
      };
      await db.savePrefs(me.id, nextPrefs);
      setPrefsDraft(nextPrefs);
      setFiltersOpen(false);
      refresh();
      toast("Filters reset — showing everyone matching your preference.");
    } catch (e) {
      toast(
        e instanceof Error ? e.message : "Couldn't reset filters.",
        "rose",
      );
    }
  };

  const submitReport = async () => {
    if (!reportFor) return;
    try {
      await db.fileReport({
        reporterId: me.id,
        reportedId: reportFor.id,
        reason: reportReason,
        details: reportDetails.trim(),
      });
      toast("Report submitted. Our team will review it.", "gold");
    } catch (e) {
      toast(
        e instanceof Error ? e.message : "Couldn't submit the report.",
        "rose",
      );
    }
    setReportFor(null);
    setReportDetails("");
    setReportReason(REPORT_REASONS[0]);
  };

  const doBlock = async (p: UserProfile) => {
    if (busyActionRef.current) return;
    busyActionRef.current = true;
    setBusyAction(true);
    try {
      await db.blockUser(me.id, p.id);
      markActed(p.id);
      setViewing(null);
      setConfirmBlock(false);
      toast(`${p.firstName} has been blocked.`, "rose");
      refresh();
    } catch (e) {
      toast(
        e instanceof Error ? e.message : "Couldn't block right now.",
        "rose",
      );
    } finally {
      busyActionRef.current = false;
      setBusyAction(false);
    }
  };

  const draftCompatPreview =
    prefsDraft && current
      ? computeCompatibility(me, current.profile, prefsDraft)
      : null;

  const viewingCompat = viewing
    ? computeCompatibility(me, viewing, prefs)
    : null;

  return (
    <div className="discover-mobile-viewport max-w-3xl w-full mx-auto px-3 sm:px-4 pt-1 pb-1.5 sm:py-6 flex flex-col lg:block overflow-hidden lg:overflow-visible overflow-x-clip">
      <div className="sr-only" aria-live="polite">
        {liveStatus || (current ? `Showing ${current.profile.firstName}, ${current.profile.age}` : "")}
      </div>

      <div className="shrink-0">
        <div className="flex items-center justify-between gap-2 mb-1 sm:mb-4">
          <div className="min-w-0">
            <p className="text-[0.65rem] sm:text-[0.72rem] uppercase tracking-[0.24em] sm:tracking-[0.28em] text-rosegold leading-none">
              Discover
            </p>
            <h1 className="font-display text-2xl sm:text-3xl text-ivory mt-0.5 sm:mt-1 leading-tight truncate">
              Meet someone <span className="text-gradient-dream">new</span>
            </h1>
          </div>
          <button
            type="button"
            onClick={openFilters}
            className="btn-ghost rounded-full px-3.5 sm:px-5 min-h-[38px] sm:min-h-[44px] text-xs sm:text-sm shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-champagne"
          >
            ⚙ Filters{filterTags.length > 0 ? ` (${filterTags.length})` : ""}
          </button>
        </div>

        {filterTags.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar sm:flex-wrap sm:gap-2 mb-1.5 sm:mb-4">
            {filterTags.map((tag) => (
              <span
                key={tag}
                className="rounded-full border border-white/15 bg-white/5 px-2.5 py-0.5 sm:px-3 sm:py-1 text-[11px] sm:text-xs text-ivory-dim whitespace-nowrap shrink-0"
              >
                {tag}
              </span>
            ))}
            <button
              type="button"
              onClick={resetFilters}
              className="text-[11px] sm:text-xs text-rosegold hover:text-champagne underline underline-offset-4 px-1.5 py-0.5 sm:px-2 sm:py-1 whitespace-nowrap shrink-0"
            >
              Reset filters
            </button>
          </div>
        )}

        {usage && (
          <div className="mb-1.5 sm:mb-4">
            <DailyLimitCounters
              likesUsed={usage.likesUsed}
              interestsUsed={usage.interestsUsed}
              likeLimit={usage.likeLimit}
              interestLimit={usage.interestLimit}
              isFirst24h={usage.isFirst24h}
              resetsAt={usage.likesResetsAt ?? usage.resetsAt}
              isPaid={usage.isPaid}
              compact
            />
          </div>
        )}
      </div>

      {loading || (!!candidate && !viewStatus && !error) ? (
        <div className="max-w-md w-full mx-auto flex-1 min-h-0 flex flex-col lg:block">
          <Skeleton className="w-full flex-1 min-h-[200px] sm:min-h-[280px] lg:h-[560px] rounded-[1.75rem] sm:rounded-[2rem]" />
        </div>
      ) : error ? (
        <div className="flex-1 min-h-0 flex items-center justify-center lg:block">
          <EmptyState
            title="Couldn't load discovery"
            body={error}
            action={
              <button
                type="button"
                onClick={refresh}
                className="btn-gold rounded-full px-6 min-h-[44px] text-sm"
              >
                Try again
              </button>
            }
          />
        </div>
      ) : viewStatus === "error" ? (
        <EmptyState
          title="Couldn’t check your profile views"
          body="Please try again to load this profile."
          action={<button type="button" className="btn-gold rounded-full px-6 min-h-[44px] text-sm" onClick={() => setDecision(null)}>Try again</button>}
        />
      ) : viewStatus === "limited" || (!candidate && usage && !usage.isPaid && usage.interestsUsed >= usage.interestLimit) ? (
        <LockedDiscoveryCard />
      ) : visibleDeck.length === 0 ? (
        <div className="flex-1 min-h-0 flex items-center justify-center lg:block">
          <EmptyState
            title="You've seen everyone"
            body="No more profiles fit your current preferences. Widen your filters or check back later — new members join every day."
            action={
              <div className="flex flex-wrap justify-center gap-3">
                <button
                  type="button"
                  onClick={openFilters}
                  className="btn-gold rounded-full px-6 min-h-[44px] text-sm"
                >
                  Adjust preferences
                </button>
                {filterTags.length > 0 && (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="btn-ghost rounded-full px-6 min-h-[44px] text-sm"
                  >
                    Reset filters
                  </button>
                )}
              </div>
            }
          />
        </div>
      ) : current ? (
        <div className="max-w-md w-full mx-auto flex-1 min-h-0 flex flex-col lg:block lg:pb-4">
          <div className="relative flex-1 min-h-0 flex flex-col lg:block lg:max-h-none max-h-[530px]">
            {/* Peeking next card */}
            {next && next.profile.id !== current.profile.id && (
              <div className="absolute inset-0 translate-y-2 sm:translate-y-3 scale-[0.94] opacity-40 pointer-events-none rounded-[1.75rem] sm:rounded-[2rem] overflow-hidden glass">
                <div className="h-full bg-gradient-to-br from-coal via-burgundy-deep to-midnight" />
              </div>
            )}
            <AnimatePresence initial={false} custom={dir} mode="wait">
              <motion.div
                key={current.profile.id}
                custom={dir}
                variants={reducedMotion ? reducedCardVariants : cardVariants}
                initial="enter"
                animate="center"
                exit="exit"
                transition={
                  reducedMotion
                    ? { duration: 0.08 }
                    : { type: "spring", damping: 28, stiffness: 260 }
                }
                className="relative flex-1 min-h-0 flex flex-col lg:block h-full"
              >
                <ProfileCard
                  key={current.profile.id}
                  entry={current}
                  onView={() => void openProfile(current.profile)}
                  onSwipe={(d) => swipe(d, current.profile.id, current.profile.firstName)}
                  busy={busyAction}
                />
              </motion.div>
            </AnimatePresence>
          </div>

          {/* Stationary Pass / Save / Like controls below the card */}
          <div className="shrink-0 pt-2.5 sm:pt-0">
            <div className="flex items-center justify-center gap-4 sm:gap-6 mt-0 sm:mt-6">
              <motion.button
                type="button"
                whileTap={reducedMotion ? undefined : { scale: 0.85 }}
                onClick={() => swipe(-1, current.profile.id, current.profile.firstName)}
                disabled={busyAction}
                aria-label={`Pass on ${current.profile.firstName}`}
                className="h-12 w-12 sm:h-16 sm:w-16 rounded-full glass-strong border border-white/15 flex items-center justify-center text-xl sm:text-2xl text-mist hover:text-ivory hover:border-white/40 transition-colors shadow-[0_0_24px_rgba(154,143,184,0.25)] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-champagne"
              >
                ✕
              </motion.button>
              <motion.button
                type="button"
                whileTap={reducedMotion ? undefined : { scale: 0.85 }}
                onClick={() => toggleSave(current.profile.id)}
                disabled={busyAction}
                aria-label={
                  saved.has(current.profile.id)
                    ? `Remove ${current.profile.firstName} from saved`
                    : `Save ${current.profile.firstName}'s profile`
                }
                className={`h-11 w-11 sm:h-12 sm:w-12 rounded-full glass-strong border flex items-center justify-center text-base sm:text-lg transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-champagne ${
                  saved.has(current.profile.id)
                    ? "border-champagne/60 text-champagne shadow-[0_0_20px_rgba(197,164,255,0.35)]"
                    : "border-white/15 text-mist hover:text-ivory"
                }`}
              >
                {saved.has(current.profile.id) ? "★" : "☆"}
              </motion.button>
              <motion.button
                type="button"
                whileTap={reducedMotion ? undefined : { scale: 0.82 }}
                onClick={() => swipe(1, current.profile.id, current.profile.firstName)}
                disabled={busyAction}
                aria-label={`Like ${current.profile.firstName}`}
                className="h-14 w-14 sm:h-20 sm:w-20 rounded-full bg-gradient-to-br from-rosegold via-burgundy to-burgundy-deep border border-champagne/50 flex items-center justify-center text-xl sm:text-3xl shadow-[0_0_44px_rgba(255,61,154,0.45)] hover:shadow-[0_0_64px_rgba(255,61,154,0.65)] transition-shadow disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-champagne"
              >
                <motion.span
                  key={current.profile.id}
                  initial={reducedMotion ? false : { scale: 0.6 }}
                  animate={reducedMotion ? undefined : { scale: [0.6, 1.15, 1] }}
                  transition={{ type: "spring", damping: 10, stiffness: 300 }}
                  className={`text-ivory ${reducedMotion ? "" : "animate-heartbeat"}`}
                >
                  ♥
                </motion.span>
              </motion.button>
            </div>
            <p className="text-center text-[11px] sm:text-xs text-mist/70 mt-1.5 sm:mt-4 leading-tight">
              {remaining} {remaining === 1 ? "profile" : "profiles"} remaining
            </p>
          </div>
        </div>
      ) : null}

      {/* Real mutual-match celebration */}
      <MatchOverlay
        celebration={celebration}
        onClose={() => setCelebration(null)}
        onChat={(convId) => {
          setCelebration(null);
          navigate(convId ? `/chat?c=${convId}` : "/chat");
        }}
      />

      {/* Full profile */}
      <Modal
        open={!!viewing}
        onClose={() => {
          setViewing(null);
          setConfirmBlock(false);
        }}
        title={viewing ? `${viewing.firstName}, ${viewing.age}` : ""}
        wide
      >
        {viewing && viewingTier && (
          <div className="space-y-5" data-tier={viewingTier.key}>
            <div className="relative -mx-5 -mt-5 sm:-mx-6 sm:-mt-6 md:-mx-8 md:-mt-8 h-52 overflow-hidden rounded-t-[1.4rem]">
              <TierAccentBar tier={viewingTier} />
              {viewing.photos[0] ? (
                <img
                  src={viewing.photos[0]}
                  alt={`${viewing.firstName}'s photo`}
                  className="h-full w-full object-cover"
                  loading="lazy"
                  decoding="async"
                />
              ) : (
                <div className="h-full w-full bg-gradient-to-br from-coal via-burgundy-deep to-midnight" />
              )}
              <div className="absolute inset-0 bg-gradient-to-t from-midnight via-midnight/30 to-transparent" />
              <div className="absolute bottom-3 inset-x-5 sm:inset-x-6 flex items-center gap-3">
                <Avatar
                  name={viewing.firstName}
                  photo={viewing.photos[0]}
                  size={64}
                  ring
                  ringClassName={viewingTier.avatarRingClassName}
                />
                <div className="min-w-0 flex-1">
                  <p className="text-ivory font-display text-xl truncate">
                    {viewing.firstName}, {viewing.age}
                  </p>
                  <p className="text-mist text-sm truncate">{viewing.city}</p>
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <MembershipTierBadge profile={viewing} size="sm" />
              {viewing.verified && <Badge tone="green">✓ Verified</Badge>}
              {isUserOnline(viewing, nowMs) && <Badge tone="green">● Online now</Badge>}
              {viewing.relationshipIntent && (() => {
                const intentionMeta = getRelationshipIntentionOption(viewing.relationshipIntent);
                return (
                  <Badge tone="gold">
                    {intentionMeta && <RelationshipIntentionIcon icon={intentionMeta.icon} size={14} />}
                    <span>{viewing.relationshipIntent}</span>
                  </Badge>
                );
              })()}
            </div>
            {viewing.bio && <p className="text-ivory-dim leading-relaxed">{viewing.bio}</p>}
            {viewing.photos.length > 0 && (
              <div>
                <p className="text-[0.72rem] uppercase tracking-[0.2em] text-mist mb-2">
                  Photos
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {viewing.photos.map((url, i) => (
                    <div
                      key={url}
                      className="aspect-square overflow-hidden rounded-2xl border border-white/10 bg-white/5"
                    >
                      <img
                        src={url}
                        alt={`${viewing.firstName}'s photo ${i + 1}`}
                        className="h-full w-full object-cover"
                        loading="lazy"
                        decoding="async"
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}
            {viewing.interests.length > 0 && (
              <div>
                <p className="text-[0.72rem] uppercase tracking-[0.2em] text-mist mb-2">
                  Interests
                </p>
                <div className="flex flex-wrap gap-2">
                  {viewing.interests.map((i) => (
                    <span
                      key={i}
                      className="rounded-full border border-champagne/40 bg-champagne/10 px-3 py-1 text-xs text-champagne"
                    >
                      {i}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {viewing.hobbies.length > 0 && (
              <div>
                <p className="text-[0.72rem] uppercase tracking-[0.2em] text-mist mb-2">
                  Hobbies
                </p>
                <div className="flex flex-wrap gap-2">
                  {viewing.hobbies.map((i) => (
                    <span
                      key={i}
                      className="rounded-full border border-rosegold/40 bg-rosegold/10 px-3 py-1 text-xs text-rosegold"
                    >
                      {i}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {viewing.lifestyle.length > 0 && (
              <div>
                <p className="text-[0.72rem] uppercase tracking-[0.2em] text-mist mb-2">
                  Lifestyle
                </p>
                <div className="flex flex-wrap gap-2">
                  {viewing.lifestyle.map((i) => (
                    <span
                      key={i}
                      className="rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs text-ivory-dim"
                    >
                      {i}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {viewingCompat && (
              <CompatBar score={viewingCompat.score} factors={viewingCompat.factors} />
            )}
            <div className="flex flex-wrap gap-3 pt-2">
              {!likedIds.has(viewing.id) && (
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => {
                    const target = viewing;
                    setViewing(null);
                    void doLike(target.id, target.firstName);
                  }}
                  className="btn-gold rounded-full px-6 min-h-[44px] text-sm disabled:opacity-50"
                >
                  ♥ Like
                </button>
              )}
              <button
                type="button"
                disabled={busyAction}
                onClick={() => toggleSave(viewing.id)}
                className="btn-ghost rounded-full px-6 min-h-[44px] text-sm disabled:opacity-50"
              >
                {saved.has(viewing.id) ? "★ Saved" : "☆ Save"}
              </button>
              {!passedLocal.has(viewing.id) && (
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => {
                    const target = viewing;
                    setViewing(null);
                    void doPass(target.id, target.firstName);
                  }}
                  className="btn-ghost rounded-full px-6 min-h-[44px] text-sm disabled:opacity-50"
                >
                  ✕ Pass
                </button>
              )}
            </div>
            <div className="hairline pt-4 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => setReportFor(viewing)}
                className="text-xs text-mist hover:text-ivory underline underline-offset-4 py-1"
              >
                Report profile
              </button>
              {confirmBlock ? (
                <span className="flex gap-2 items-center">
                  <span className="text-xs text-rosegold">Block {viewing.firstName}?</span>
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() => doBlock(viewing)}
                    className="text-xs text-ivory bg-burgundy rounded-full px-3 py-1.5 disabled:opacity-50"
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmBlock(false)}
                    className="text-xs text-mist py-1"
                  >
                    Cancel
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmBlock(true)}
                  className="text-xs text-mist hover:text-ivory underline underline-offset-4 py-1"
                >
                  Block
                </button>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* Report */}
      <Modal open={!!reportFor} onClose={() => setReportFor(null)} title="Report profile">
        <p className="text-sm text-mist mb-4">
          Reports are reviewed by our safety team. The person won't be told who reported them.
        </p>
        <Field label="Reason">
          <select
            className={inputCls}
            value={reportReason}
            onChange={(e) => setReportReason(e.target.value)}
          >
            {REPORT_REASONS.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </Field>
        <div className="mt-4">
          <Field label="Details (optional)">
            <textarea
              className={`${inputCls} min-h-[90px]`}
              value={reportDetails}
              onChange={(e) => setReportDetails(e.target.value)}
              placeholder="What happened?"
            />
          </Field>
        </div>
        <div className="flex justify-end gap-3 mt-6">
          <button
            type="button"
            onClick={() => setReportFor(null)}
            className="btn-ghost rounded-full px-5 min-h-[44px] text-sm"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submitReport}
            className="btn-gold rounded-full px-5 min-h-[44px] text-sm"
          >
            Submit report
          </button>
        </div>
      </Modal>

      {/* Filters */}
      <Modal
        open={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        title="Discovery preferences"
        wide
      >
        {prefsDraft && (
          <div className="space-y-5">
            <div className="flex items-center gap-3 -mt-1 mb-1">
              <span className="text-rosegold text-lg animate-twinkle">✦</span>
              <p className="text-sm text-mist">
                Tune who appears in your deck. Changes apply immediately.
              </p>
            </div>
            <div className="grid grid-cols-1 min-[340px]:grid-cols-2 gap-4">
              <Field label="Min age">
                <input
                  type="number"
                  className={inputCls}
                  min={18}
                  max={99}
                  value={prefsDraft.ageMin}
                  onChange={(e) => {
                    const nextMin = Math.max(18, Math.min(99, Number(e.target.value) || 18));
                    setPrefsDraft({
                      ...prefsDraft,
                      ageMin: nextMin,
                      ageMax: Math.max(nextMin, prefsDraft.ageMax),
                    });
                  }}
                />
              </Field>
              <Field label="Max age">
                <input
                  type="number"
                  className={inputCls}
                  min={18}
                  max={99}
                  value={prefsDraft.ageMax}
                  onChange={(e) => {
                    const nextMax = Math.max(prefsDraft.ageMin, Math.min(99, Number(e.target.value) || 99));
                    setPrefsDraft({ ...prefsDraft, ageMax: nextMax });
                  }}
                />
              </Field>
            </div>
            <Field label="Interested in">
              <select
                className={inputCls}
                value={prefsDraft.interestedIn}
                onChange={(e) =>
                  setPrefsDraft({
                    ...prefsDraft,
                    interestedIn: e.target.value as MatchPreferences["interestedIn"],
                  })
                }
              >
                <option value="women">Women</option>
                <option value="men">Men</option>
                <option value="everyone">Everyone</option>
              </select>
            </Field>
            <Field label="Cities">
              <IndiaCityMultiPicker
                selected={prefsDraft.cities}
                onChange={(cities) => setPrefsDraft({ ...prefsDraft, cities })}
              />
            </Field>
            <Field label="Relationship intentions">
              <div className="flex flex-wrap gap-2">
                {Array.from(
                  new Set([
                    ...RELATIONSHIP_INTENTS,
                    ...prefsDraft.relationshipIntents,
                  ]),
                ).map((r) => {
                  const on = prefsDraft.relationshipIntents.includes(r);
                  const meta = getRelationshipIntentionOption(r);
                  return (
                    <button
                      key={r}
                      type="button"
                      onClick={() =>
                        setPrefsDraft({
                          ...prefsDraft,
                          relationshipIntents: on
                            ? prefsDraft.relationshipIntents.filter((x) => x !== r)
                            : [...prefsDraft.relationshipIntents, r],
                        })
                      }
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 min-h-[38px] text-sm transition-colors ${
                        on
                          ? "border-rosegold/60 bg-rosegold/10 text-rosegold shadow-[0_0_14px_rgba(255,61,154,0.25)]"
                          : "border-white/15 text-mist hover:text-ivory"
                      }`}
                    >
                      {meta && <RelationshipIntentionIcon icon={meta.icon} size={15} />}
                      <span>{r}</span>
                    </button>
                  );
                })}
              </div>
            </Field>
            <Field label="Minimum shared interests">
              <input
                type="number"
                className={inputCls}
                min={0}
                max={10}
                value={prefsDraft.minSharedInterests}
                onChange={(e) =>
                  setPrefsDraft({
                    ...prefsDraft,
                    minSharedInterests: Math.max(0, Math.min(10, Number(e.target.value) || 0)),
                  })
                }
              />
            </Field>
            {draftCompatPreview && (
              <p className="text-xs text-mist">
                Preview: your current top profile would score {draftCompatPreview.score}% with these filters (
                {isCompatibilityEligible(draftCompatPreview.score)
                  ? "eligible to match"
                  : `below ${MIN_COMPATIBILITY_SCORE}% match threshold`}
                ).
              </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <button
                type="button"
                onClick={resetFilters}
                className="text-xs text-rosegold hover:text-champagne underline underline-offset-4 py-2"
              >
                Reset all filters
              </button>
              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={() => setFiltersOpen(false)}
                  className="btn-ghost rounded-full px-5 min-h-[44px] text-sm"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={applyFilters}
                  className="btn-gold rounded-full px-6 min-h-[44px] text-sm font-medium"
                >
                  Apply filters
                </button>
              </div>
            </div>
          </div>
        )}
      </Modal>
      {limitKind && (
        <LimitReachedModal
          open={true}
          kind={limitKind}
          likeLimit={usage?.likeLimit}
          interestLimit={usage?.interestLimit}
          isFirst24h={usage?.isFirst24h}
          resetsAt={usage?.likesResetsAt ?? usage?.resetsAt}
          onClose={() => setLimitKind(null)}
        />
      )}
      <CompatibilityBlockedModal
        open={!!compatBlocked}
        onClose={() => setCompatBlocked(null)}
        name={compatBlocked?.name}
        score={compatBlocked?.score}
      />
    </div>
  );
}
