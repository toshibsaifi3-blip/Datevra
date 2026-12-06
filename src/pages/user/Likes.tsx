import { useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { motion, useReducedMotion } from "framer-motion";
import { useAuth } from "../../context/AuthContext";
import { useAsync, useBackend } from "../../lib/data";
import { Avatar, Badge, EmptyState, Modal, Reveal, Skeleton, useToast } from "../../components/ui";
import MatchOverlay, { type MatchCelebration } from "../../components/MatchOverlay";
import { LimitReachedModal } from "../../components/LimitModal";
import { CompatibilityBlockedModal } from "../../components/CompatibilityBlockedModal";
import { MembershipTierBadge, TierAccentBar } from "../../components/MembershipTierBadge";
import { resolveMembershipTier } from "../../lib/membershipTier";
import { partnerOf, timeAgo, useDbRefresh } from "./shared";
import {
  computeCompatibility,
  isCompatibilityEligible,
  MIN_COMPATIBILITY_SCORE,
} from "../../lib/compat";
import { getRelationshipIntentionOption } from "../../data/relationshipGoals";
import { RelationshipIntentionIcon } from "../../components/RelationshipIntentionsDropdown";
import type {
  DailyUsage,
  Like,
  MatchPreferences,
  RedactedLikeSlot,
  UserProfile,
} from "../../lib/types";

type Tab = "received" | "sent";

interface LikeRow {
  like: Like;
  profile: UserProfile;
}

interface LikesData {
  isPaid: boolean;
  receivedCount: number;
  received: LikeRow[];
  redactedSlots: RedactedLikeSlot[];
  sent: LikeRow[];
  matchedPartnerIds: string[];
  prefs: MatchPreferences | null;
  usage: DailyUsage | null;
}

interface ViewingLikeProfile {
  profile: UserProfile;
  source: Tab;
}

const SILHOUETTE_GRADIENTS = [
  "from-[#4a1858] via-[#7c1d6f] to-[#260b34]",
  "from-[#5b1749] via-[#9d174d] to-[#1f0b2e]",
  "from-[#3b1b63] via-[#6d28d9] to-[#220a2e]",
  "from-[#52184a] via-[#be185d] to-[#1c0928]",
];

export default function Likes() {
  const { user } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const db = useBackend();
  const reducedMotion = useReducedMotion();
  const tick = useDbRefresh("likes", "matches", "blocks", "profiles", "subscriptions");

  const [tab, setTab] = useState<Tab>("received");
  const [celebration, setCelebration] = useState<MatchCelebration | null>(null);
  const [limitKind, setLimitKind] = useState<"likes" | "interests" | null>(null);
  const [compatBlocked, setCompatBlocked] = useState<{
    name?: string;
    score?: number | null;
  } | null>(null);
  const [viewing, setViewing] = useState<ViewingLikeProfile | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actedIds, setActedIds] = useState<Set<string>>(new Set());
  const busyRef = useRef<string | null>(null);

  const {
    data,
    loading,
    error,
    refresh,
  } = useAsync(
    async (b): Promise<LikesData> => {
      if (!user) {
        return {
          isPaid: false,
          receivedCount: 0,
          received: [],
          redactedSlots: [],
          sent: [],
          matchedPartnerIds: [],
          prefs: null,
          usage: null,
        };
      }
      const [recSummary, sen, matches, prefs, usage] = await Promise.all([
        b.getReceivedLikesSummary(user.id),
        b.likesSent(user.id),
        b.matchesFor(user.id),
        b.getPrefs(user.id),
        b.getDailyUsage(user.id).catch(() => null),
      ]);

      // Security guarantee: NEVER fetch received liker profiles unless backend confirmed active membership
      const [recP, senP] = await Promise.all([
        recSummary.isPaid
          ? Promise.all(recSummary.likes.map((l) => b.getUser(l.fromUserId)))
          : Promise.resolve([] as (UserProfile | undefined)[]),
        Promise.all(sen.map((l) => b.getUser(l.toUserId))),
      ]);
      const toRows = (ls: Like[], ps: (UserProfile | undefined)[]): LikeRow[] => {
        const out: LikeRow[] = [];
        ls.forEach((like, i) => {
          const profile = ps[i];
          if (profile) out.push({ like, profile });
        });
        return out;
      };
      const receivedRows = recSummary.isPaid ? toRows(recSummary.likes, recP) : [];
      return {
        isPaid: recSummary.isPaid,
        receivedCount: recSummary.isPaid ? receivedRows.length : recSummary.totalCount,
        received: receivedRows,
        redactedSlots: recSummary.isPaid ? [] : recSummary.redactedSlots,
        sent: toRows(sen, senP),
        matchedPartnerIds: matches.map((m) => partnerOf(m, user.id)),
        prefs,
        usage,
      };
    },
    [user?.id, tick],
    {
      isPaid: false,
      receivedCount: 0,
      received: [],
      redactedSlots: [],
      sent: [],
      matchedPartnerIds: [],
      prefs: null,
      usage: null,
    } as LikesData,
  );

  const matchedSet = useMemo(() => new Set(data.matchedPartnerIds), [data.matchedPartnerIds]);
  const received = useMemo(
    () => data.received.filter((r) => !actedIds.has(r.profile.id)),
    [data.received, actedIds],
  );
  const receivedDisplayCount = data.isPaid ? received.length : data.receivedCount;
  const sent = data.sent;

  if (!user) return null;
  const me = user;

  const markActed = (profileId: string) => {
    setActedIds((prev) => {
      if (prev.has(profileId)) return prev;
      const next = new Set(prev);
      next.add(profileId);
      return next;
    });
  };

  const likeBack = async (profileId: string) => {
    if (busyRef.current) return;
    busyRef.current = profileId;
    setBusyId(profileId);
    try {
      const res = await db.sendLike(me.id, profileId);
      if (res.compatibilityBlocked) {
        const targetName =
          viewing?.profile.id === profileId
            ? viewing.profile.firstName
            : data.received.find((r) => r.profile.id === profileId)?.profile.firstName;
        if (viewing?.profile.id === profileId) setViewing(null);
        refresh();
        setCompatBlocked({
          name: targetName,
          score: typeof res.compatibility === "number" ? res.compatibility : null,
        });
        return;
      }
      markActed(profileId);
      if (viewing?.profile.id === profileId) setViewing(null);
      refresh();
      if (res.match) {
        // Honest mutual-match check: only celebrate if the returned match
        // really exists in this user's mutual matches.
        const mutuals = await db.matchesFor(me.id);
        const real = mutuals.find((m) => m.id === res.match!.id);
        if (real) {
          const convs = await db.conversationsFor(me.id);
          const conv = convs.find((c) => c.matchId === real.id);
          const otherId = real.userA === me.id ? real.userB : real.userA;
          const other = await db.getUser(otherId);
          setCelebration({
            name: other?.firstName ?? "your match",
            matchPhoto: other?.photos[0],
            mePhoto: me.photos?.[0],
            matchPlan: other?.plan ?? null,
            matchPlanExpiresAt: other?.planExpiresAt ?? null,
            convId: conv ? conv.id : null,
          });
        } else {
          toast("Liked back.");
        }
      } else {
        toast("Liked back.");
      }
    } catch (e) {
      if (e instanceof Error && e.message.includes("DAILY_LIKE_LIMIT_REACHED")) {
        setLimitKind("likes");
      } else {
        toast(
          e instanceof Error ? e.message : "Couldn't send the like.",
          "rose",
        );
      }
    } finally {
      busyRef.current = null;
      setBusyId(null);
    }
  };

  const pass = async (profileId: string) => {
    if (busyRef.current) return;
    busyRef.current = profileId;
    setBusyId(profileId);
    try {
      await db.sendPass(me.id, profileId);
      markActed(profileId);
      if (viewing?.profile.id === profileId) setViewing(null);
      refresh();
      toast("Passed.", "rose");
    } catch (e) {
      toast(
        e instanceof Error ? e.message : "Couldn't pass right now.",
        "rose",
      );
    } finally {
      busyRef.current = null;
      setBusyId(null);
    }
  };

  const viewingCompat = viewing
    ? computeCompatibility(me, viewing.profile, data.prefs)
    : null;
  const viewingMatched = viewing ? matchedSet.has(viewing.profile.id) : false;
  const viewingTier = viewing ? resolveMembershipTier(viewing.profile) : null;

  return (
    <div className="max-w-5xl mx-auto px-0 sm:px-4 py-2 sm:py-6 overflow-x-clip">
      <Reveal>
        <p className="text-[0.72rem] uppercase tracking-[0.28em] text-rosegold">Likes</p>
        <h1 className="font-display text-3xl text-ivory mt-1 mb-6">
          Who&apos;s feeling the <span className="text-gradient-dream">spark</span>
        </h1>
      </Reveal>

      <div className="flex flex-wrap gap-2 mb-8">
        {(["received", "sent"] as Tab[]).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`rounded-full px-6 min-h-[44px] text-sm font-medium transition-all ${
              tab === t
                ? "bg-gradient-to-r from-rosegold via-burgundy to-burgundy-deep text-ivory border border-champagne/50 shadow-[0_0_24px_rgba(255,61,154,0.35)]"
                : "btn-ghost"
            }`}
          >
            {t === "received" ? `Received (${receivedDisplayCount})` : `Sent (${sent.length})`}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-44 rounded-[1.5rem]" />
          ))}
        </div>
      ) : error ? (
        <EmptyState
          title="Couldn't load likes"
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
      ) : tab === "received" ? (
        !data.isPaid ? (
          data.receivedCount === 0 ? (
            <EmptyState
              title="No likes yet"
              body="When someone likes your profile, you'll be notified here. Purchase a membership plan anytime to unlock who liked you."
              action={
                <div className="flex flex-wrap justify-center gap-3">
                  <Link
                    to="/discover"
                    className="btn-ghost rounded-full px-6 py-2.5 min-h-[44px] text-sm inline-flex items-center"
                  >
                    Discover people
                  </Link>
                  <Link
                    to="/membership"
                    className="btn-gold rounded-full px-6 py-2.5 min-h-[44px] text-sm inline-flex items-center font-medium"
                  >
                    View Membership Plans →
                  </Link>
                </div>
              }
            />
          ) : (
            <div className="space-y-6">
              <div className="rounded-[1.75rem] border border-champagne/35 bg-gradient-to-br from-[#230c30]/95 via-[#180a26]/95 to-[#2b0d2c]/95 p-5 sm:p-6 shadow-[0_18px_48px_-16px_rgba(236,72,153,0.38)] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="inline-flex items-center gap-2 text-xs uppercase tracking-[0.22em] text-champagne font-medium">
                    <span>✦</span>
                    <span>
                      {data.receivedCount} {data.receivedCount === 1 ? "person" : "people"} liked your profile
                    </span>
                  </div>
                  <h2 className="font-display text-2xl text-ivory">
                    Someone liked your profile.
                  </h2>
                  <p className="text-sm text-mist max-w-xl leading-relaxed">
                    Purchase a membership plan to see who liked you, view their full profiles, and match instantly.
                  </p>
                </div>
                <Link
                  to="/membership"
                  className="btn-gold rounded-full px-6 py-3 min-h-[44px] text-sm font-medium inline-flex items-center justify-center shrink-0 whitespace-nowrap"
                >
                  View Membership Plans →
                </Link>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {(data.redactedSlots.length > 0
                  ? data.redactedSlots
                  : Array.from({ length: data.receivedCount }, (_, i) => ({
                      slotId: `locked-${i}`,
                      createdAt: "",
                    }))
                ).map((slot, idx) => (
                  <Reveal key={slot.slotId}>
                    <div className="glass glow-border rounded-[1.5rem] p-5 w-full min-w-0 relative overflow-hidden select-none">
                      <div className="absolute -top-12 -right-12 h-36 w-36 rounded-full bg-rosegold/20 blur-[70px] pointer-events-none" />
                      <div className="flex items-center gap-4">
                        <div
                          aria-hidden="true"
                          className={`relative h-16 w-16 rounded-full bg-gradient-to-br ${
                            SILHOUETTE_GRADIENTS[idx % SILHOUETTE_GRADIENTS.length]
                          } border border-champagne/30 flex items-center justify-center shrink-0 overflow-hidden`}
                        >
                          <div className="h-10 w-10 rounded-full bg-white/25 blur-md" />
                          <span className="absolute inset-0 flex items-center justify-center text-champagne text-lg">
                            🔒
                          </span>
                        </div>
                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="h-4 w-28 rounded-full bg-white/15 blur-[3px]" aria-hidden="true" />
                          <div className="h-3 w-20 rounded-full bg-white/10 blur-[3px]" aria-hidden="true" />
                          <p className="text-[0.72rem] text-mist pt-0.5">
                            {slot.createdAt ? `Liked you ${timeAgo(slot.createdAt)}` : "Someone liked your profile"}
                          </p>
                        </div>
                      </div>
                      <div className="mt-4 pt-3.5 border-t border-white/10 flex items-center justify-between gap-2">
                        <span className="text-xs text-ivory-dim">Identity hidden</span>
                        <Link
                          to="/membership"
                          className="text-xs font-medium text-champagne hover:text-ivory underline underline-offset-4"
                        >
                          Unlock with Membership →
                        </Link>
                      </div>
                    </div>
                  </Reveal>
                ))}
              </div>
            </div>
          )
        ) : received.length === 0 ? (
          <EmptyState
            title="No likes yet"
            body="When someone likes your profile, they'll appear here. A complete profile with a warm bio gets noticed more."
            action={
              <Link to="/discover" className="btn-gold rounded-full px-6 py-2.5 min-h-[44px] text-sm inline-flex items-center">
                Discover people
              </Link>
            }
          />
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {received.map(({ like, profile }) => {
              const isBusy = busyId === profile.id;
              const isMatched = matchedSet.has(profile.id);
              const compat = computeCompatibility(me, profile, data.prefs);
              const tier = resolveMembershipTier(profile);
              return (
                <Reveal key={like.id}>
                  <motion.div
                    whileHover={reducedMotion ? undefined : { y: -4 }}
                    data-tier={tier.key}
                    className={`glass glow-border rounded-[1.5rem] p-4 sm:p-5 w-full min-w-0 card-hover relative overflow-hidden ${tier.cardAccentClassName}`}
                  >
                    <TierAccentBar tier={tier} />
                    <div className="absolute -top-12 -right-12 h-36 w-36 rounded-full bg-rosegold/25 blur-[70px] pointer-events-none" />
                    <div className="flex items-start justify-between gap-2 relative">
                      <button
                        type="button"
                        onClick={() => setViewing({ profile, source: "received" })}
                        className="flex items-center gap-3 sm:gap-4 flex-1 min-w-0 text-left rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-champagne"
                      >
                        <Avatar
                          name={profile.firstName}
                          photo={profile.photos[0]}
                          size={64}
                          ring
                          ringClassName={tier.avatarRingClassName}
                        />
                        <div className="min-w-0 flex-1">
                          <p className="text-ivory font-medium text-lg truncate">
                            {profile.firstName}, {profile.age}
                          </p>
                          <p className="text-sm text-mist truncate">{profile.city}</p>
                          <p className="text-xs text-mist/70 truncate">{timeAgo(like.createdAt)}</p>
                        </div>
                      </button>
                      <div className="shrink-0 flex flex-col items-end gap-0.5 pt-0.5">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`text-[0.7rem] font-semibold ${
                              isCompatibilityEligible(compat.score) ? "text-champagne" : "text-mist"
                            }`}
                          >
                            ✦ {compat.score}%
                          </span>
                          <span className="text-rosegold text-lg">♥</span>
                        </div>
                        <span
                          className={`text-[0.6rem] ${
                            isCompatibilityEligible(compat.score)
                              ? "text-emerald-300/80"
                              : "text-mist/70"
                          }`}
                        >
                          {isCompatibilityEligible(compat.score)
                            ? "Match-ready"
                            : `<${MIN_COMPATIBILITY_SCORE}% min`}
                        </span>
                      </div>
                    </div>
                    {profile.bio && (
                      <p className="text-xs text-ivory-dim/90 mt-3 line-clamp-2 break-words [overflow-wrap:anywhere] relative">
                        {profile.bio}
                      </p>
                    )}
                    <div className="mt-2.5 flex flex-wrap items-center gap-2 relative">
                      <MembershipTierBadge profile={profile} size="xs" />
                      {profile.verified && <Badge tone="green">✓ Verified</Badge>}
                      {profile.relationshipIntent && (() => {
                        const intentionMeta = getRelationshipIntentionOption(profile.relationshipIntent);
                        return (
                          <Badge tone="gold">
                            {intentionMeta && <RelationshipIntentionIcon icon={intentionMeta.icon} size={13} />}
                            <span>{profile.relationshipIntent}</span>
                          </Badge>
                        );
                      })()}
                    </div>
                    <div className="flex flex-wrap gap-2 mt-4 relative">
                      {isMatched ? (
                        <Link
                          to="/matches"
                          className="btn-gold rounded-full px-4 min-h-[44px] text-xs font-semibold flex-1 inline-flex items-center justify-center"
                        >
                          ✦ Matched · View
                        </Link>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void likeBack(profile.id)}
                            className="btn-gold rounded-full px-4 min-h-[44px] text-xs font-semibold flex-1 disabled:opacity-50"
                          >
                            {isBusy ? "Sending…" : "♥ Like back"}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void pass(profile.id)}
                            className="btn-ghost rounded-full px-4 min-h-[44px] text-xs flex-1 disabled:opacity-50"
                          >
                            ✕ Pass
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => setViewing({ profile, source: "received" })}
                        className="btn-ghost rounded-full px-3.5 min-h-[44px] text-xs"
                      >
                        Full profile
                      </button>
                    </div>
                  </motion.div>
                </Reveal>
              );
            })}
          </div>
        )
      ) : sent.length === 0 ? (
        <EmptyState
          title="Nothing sent yet"
          body="Profiles you like will show up here until they respond."
          action={
            <Link to="/discover" className="btn-gold rounded-full px-6 py-2.5 min-h-[44px] text-sm inline-flex items-center">
              Discover people
            </Link>
          }
        />
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {sent.map(({ like, profile }) => {
            const compat = computeCompatibility(me, profile, data.prefs);
            const isMatched = matchedSet.has(profile.id);
            const tier = resolveMembershipTier(profile);
            return (
              <Reveal key={like.id}>
                <motion.div
                  whileHover={reducedMotion ? undefined : { y: -4 }}
                  data-tier={tier.key}
                  className={`glass glow-border rounded-[1.5rem] p-4 sm:p-5 w-full min-w-0 card-hover relative overflow-hidden ${tier.cardAccentClassName}`}
                >
                  <TierAccentBar tier={tier} />
                  <div className="absolute -top-12 -right-12 h-36 w-36 rounded-full bg-burgundy/40 blur-[70px] pointer-events-none" />
                  <div className="flex items-start justify-between gap-2 relative">
                    <button
                      type="button"
                      onClick={() => setViewing({ profile, source: "sent" })}
                      className="flex items-center gap-3 sm:gap-4 flex-1 min-w-0 text-left rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-champagne"
                    >
                      <Avatar
                        name={profile.firstName}
                        photo={profile.photos[0]}
                        size={64}
                        ringClassName={tier.isPaid ? tier.avatarRingClassName : undefined}
                      />
                      <div className="min-w-0 flex-1">
                        <p className="text-ivory font-medium text-lg truncate">
                          {profile.firstName}, {profile.age}
                        </p>
                        <p className="text-sm text-mist truncate">{profile.city}</p>
                        <p className="text-xs text-mist/70 truncate">Liked {timeAgo(like.createdAt)}</p>
                      </div>
                    </button>
                    <div className="shrink-0 flex flex-col items-end gap-0.5 pt-0.5">
                      <span
                        className={`text-[0.7rem] font-semibold ${
                          isCompatibilityEligible(compat.score) ? "text-champagne" : "text-mist"
                        }`}
                      >
                        ✦ {compat.score}%
                      </span>
                      <span
                        className={`text-[0.6rem] ${
                          isCompatibilityEligible(compat.score)
                            ? "text-emerald-300/80"
                            : "text-mist/70"
                        }`}
                      >
                        {isCompatibilityEligible(compat.score)
                          ? "Match-ready"
                          : `<${MIN_COMPATIBILITY_SCORE}% min`}
                      </span>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2 relative">
                    <MembershipTierBadge profile={profile} size="xs" />
                    {profile.verified && <Badge tone="green">✓ Verified</Badge>}
                  </div>
                  <p className="text-xs text-mist mt-3 break-words [overflow-wrap:anywhere] relative">
                    {isMatched
                      ? "It's mutual! Open Matches or Chat to message."
                      : "Waiting for them to like you back — a match appears only when it's mutual."}
                  </p>
                  <div className="mt-4 flex flex-wrap gap-2 relative">
                    <button
                      type="button"
                      onClick={() => setViewing({ profile, source: "sent" })}
                      className="btn-ghost rounded-full px-4 min-h-[44px] text-xs"
                    >
                      Full profile
                    </button>
                    {isMatched && (
                      <Link
                        to="/chat"
                        className="btn-gold rounded-full px-4 min-h-[44px] text-xs font-semibold inline-flex items-center"
                      >
                        💬 Chat
                      </Link>
                    )}
                  </div>
                </motion.div>
              </Reveal>
            );
          })}
        </div>
      )}

      {/* Full profile modal */}
      <Modal
        open={!!viewing}
        onClose={() => setViewing(null)}
        title={viewing ? `${viewing.profile.firstName}, ${viewing.profile.age}` : ""}
        wide
      >
        {viewing && viewingTier && (
          <div className="space-y-5" data-tier={viewingTier.key}>
            <div className="relative -mx-5 -mt-5 sm:-mx-6 sm:-mt-6 md:-mx-8 md:-mt-8 h-52 overflow-hidden rounded-t-[1.4rem]">
              <TierAccentBar tier={viewingTier} />
              {viewing.profile.photos[0] ? (
                <img
                  src={viewing.profile.photos[0]}
                  alt={`${viewing.profile.firstName}'s photo`}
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
                  name={viewing.profile.firstName}
                  photo={viewing.profile.photos[0]}
                  size={64}
                  ring
                  ringClassName={viewingTier.avatarRingClassName}
                />
                <div className="min-w-0 flex-1">
                  <p className="text-ivory font-display text-xl truncate">
                    {viewing.profile.firstName}, {viewing.profile.age}
                  </p>
                  <p className="text-mist text-sm truncate">{viewing.profile.city}</p>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <MembershipTierBadge profile={viewing.profile} size="sm" />
              {viewing.profile.verified && <Badge tone="green">✓ Verified</Badge>}
              {viewing.profile.relationshipIntent && (() => {
                const intentionMeta = getRelationshipIntentionOption(viewing.profile.relationshipIntent);
                return (
                  <Badge tone="gold">
                    {intentionMeta && <RelationshipIntentionIcon icon={intentionMeta.icon} size={14} />}
                    <span>{viewing.profile.relationshipIntent}</span>
                  </Badge>
                );
              })()}
              {viewingCompat && (
                <Badge tone={isCompatibilityEligible(viewingCompat.score) ? "green" : "rose"}>
                  ✦ {viewingCompat.score}% ·{" "}
                  {isCompatibilityEligible(viewingCompat.score)
                    ? "Match-eligible"
                    : `Below ${MIN_COMPATIBILITY_SCORE}%`}
                </Badge>
              )}
            </div>

            {viewing.profile.bio && (
              <p className="text-ivory-dim leading-relaxed">{viewing.profile.bio}</p>
            )}

            {viewing.profile.photos.length > 0 && (
              <div>
                <p className="text-[0.72rem] uppercase tracking-[0.2em] text-mist mb-2">
                  Photos
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {viewing.profile.photos.map((url, i) => (
                    <div
                      key={url}
                      className="aspect-square overflow-hidden rounded-2xl border border-white/10 bg-white/5"
                    >
                      <img
                        src={url}
                        alt={`${viewing.profile.firstName}'s photo ${i + 1}`}
                        className="h-full w-full object-cover"
                        loading="lazy"
                        decoding="async"
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {viewing.profile.interests.length > 0 && (
              <div>
                <p className="text-[0.72rem] uppercase tracking-[0.2em] text-mist mb-2">
                  Interests
                </p>
                <div className="flex flex-wrap gap-2">
                  {viewing.profile.interests.map((item) => (
                    <span
                      key={item}
                      className="rounded-full border border-champagne/40 bg-champagne/10 px-3 py-1 text-xs text-champagne"
                    >
                      {item}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {viewing.profile.hobbies.length > 0 && (
              <div>
                <p className="text-[0.72rem] uppercase tracking-[0.2em] text-mist mb-2">
                  Hobbies
                </p>
                <div className="flex flex-wrap gap-2">
                  {viewing.profile.hobbies.map((item) => (
                    <span
                      key={item}
                      className="rounded-full border border-rosegold/40 bg-rosegold/10 px-3 py-1 text-xs text-rosegold"
                    >
                      {item}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {viewing.profile.lifestyle.length > 0 && (
              <div>
                <p className="text-[0.72rem] uppercase tracking-[0.2em] text-mist mb-2">
                  Lifestyle
                </p>
                <div className="flex flex-wrap gap-2">
                  {viewing.profile.lifestyle.map((item) => (
                    <span
                      key={item}
                      className="rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs text-ivory-dim"
                    >
                      {item}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {viewingCompat && viewingCompat.factors.length > 0 && (
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <p className="text-[0.72rem] uppercase tracking-[0.2em] text-mist">
                    Why you connect
                  </p>
                  <span
                    className={`text-[0.7rem] ${
                      isCompatibilityEligible(viewingCompat.score)
                        ? "text-emerald-300/90"
                        : "text-mist/80"
                    }`}
                  >
                    {isCompatibilityEligible(viewingCompat.score)
                      ? `✓ Meets ${MIN_COMPATIBILITY_SCORE}%+ match threshold`
                      : `Below ${MIN_COMPATIBILITY_SCORE}% required`}
                  </span>
                </div>
                <div className="h-2 rounded-full bg-white/10 overflow-hidden mb-2.5">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-rosegold via-champagne to-rosegold"
                    style={{ width: `${viewingCompat.score}%` }}
                  />
                </div>
                <ul className="space-y-1">
                  {viewingCompat.factors.slice(0, 4).map((f) => (
                    <li key={f} className="text-xs text-ivory-dim/90 flex gap-1.5">
                      <span className="text-rosegold">✦</span>
                      <span>{f}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex flex-wrap gap-3 pt-2">
              {viewing.source === "received" && !viewingMatched && (
                <>
                  <button
                    type="button"
                    disabled={busyId === viewing.profile.id}
                    onClick={() => void likeBack(viewing.profile.id)}
                    className="btn-gold rounded-full px-6 min-h-[44px] text-sm font-semibold flex-1 disabled:opacity-50"
                  >
                    {busyId === viewing.profile.id ? "Sending…" : "♥ Like back"}
                  </button>
                  <button
                    type="button"
                    disabled={busyId === viewing.profile.id}
                    onClick={() => void pass(viewing.profile.id)}
                    className="btn-ghost rounded-full px-6 min-h-[44px] text-sm disabled:opacity-50"
                  >
                    ✕ Pass
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setViewing(null)}
                className="btn-ghost rounded-full px-6 min-h-[44px] text-sm"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Real mutual-match celebration */}
      <MatchOverlay
        celebration={celebration}
        onClose={() => setCelebration(null)}
        onChat={(convId) => {
          setCelebration(null);
          navigate(convId ? `/chat?c=${convId}` : "/chat");
        }}
      />
      {limitKind && (
        <LimitReachedModal
          open={true}
          kind={limitKind}
          likeLimit={data.usage?.likeLimit}
          isFirst24h={data.usage?.isFirst24h}
          resetsAt={data.usage?.likesResetsAt ?? data.usage?.resetsAt}
          onClose={() => setLimitKind(null)}
        />
      )}
      <CompatibilityBlockedModal
        open={!!compatBlocked}
        onClose={() => setCompatBlocked(null)}
        name={compatBlocked?.name}
        score={compatBlocked?.score}
        showDiscoverLink
      />
    </div>
  );
}
