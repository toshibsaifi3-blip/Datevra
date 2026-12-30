import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import { getSupabase, SUPABASE_URL, SUPABASE_ANON_KEY } from "../supabase";
import type { MatchEligibilityResult } from "../compat";
const MIN_COMPATIBILITY_SCORE = 60;
import { validatePhotoFile, extensionFor, storagePathFromUrl } from "../photos";
import { unwrapCelebrationAckRpcResult } from "../membershipCelebration";
import type {
  ActivityLog,
  AppNotification,
  AutoDateOfferSummary,
  AutomaticDateOffer,
  Block,
  BlockedUserEntry,
  Cafe,
  CmsPage,
  ComplimentaryPass,
  Conversation,
  CreateDateInvitationInput,
  CreateDateInvitationReservationOrderInput,
  CreateDateInvitationReservationOrderResult,
  CreateExperienceOrderInput,
  CreateManualDateOfferInput,
  CreateTableReservationOrderInput,
  DailyUsage,
  DateApplication,
  DateBooking,
  DateExperience,
  DateInvitation,
  DateInvitationAllowance,
  DateInvitationRecipient,
  DateInvitationReservation,
  DateInvitationReservationStatus,
  DateOfferEvent,
  InvestorRecord,
  Like,
  ManualDateOffer,
  Match,
  MatchPreferences,
  MatchProposal,
  MemberDateInvitation,
  MemberSearchCandidate,
  MembershipPass,
  CreateMembershipPassInput,
  MembershipPlan,
  RedeemMembershipPassResult,
  Message,
  Payment,
  PlanId,
  PlatformSettings,
  ReceivedLikesSummary,
  Report,
  SendLikeResult,
  SubmitDateInvitationReservationInput,
  Subscription,
  UserProfile,
  RevokeComplimentaryPassResult,
  VerifyDateInvitationReservationPaymentResult,
  VerifyExperiencePaymentResult,
  VerifyTableReservationPaymentResult,
  AdminReviewDirectUpiDecision,
  AdminReviewUpiProofDecision,
  BankReconcileInput,
  BankReconcileResult,
  BankTransaction,
  CreateDirectUpiOrderResult,
  SubmitUpiProofInput,
  SubmitUpiProofResult,
  UpiPaymentProof,
  DirectUpiPaymentEvent,
  DirectUpiPaymentStatusResult,
} from "../types";
import {
  mapActivity,
  mapApplication,
  mapAutomaticDateOffer,
  mapBlock,
  mapBooking,
  mapCafe,
  mapCms,
  mapComplimentaryPass,
  mapDateInvitation,
  mapDateInvitationAllowance,
  mapDateInvitationRecipient,
  mapDateInvitationReservation,
  mapDateOfferEvent,
  mapManualDateOffer,
  mapMemberDateInvitation,
  mapMemberSearchCandidate,
  mapMembershipPass,
  mapConversation,
  mapExperience,
  mapInvestor,
  mapLike,
  mapMatch,
  mapMatchProposal,
  mapMessage,
  mapNotification,
  mapPayment,
  mapPlan,
  MEMBER_PROFILE_COLUMNS,
  MEMBER_PROFILE_COLUMNS_BASE,
  mapPrefs,
  mapProfile,
  mapPublicProfile,
  mapReport,
  mapSettings,
  mapSubscription,
  mapBankTransaction,
  mapUpiPaymentProof,
  mapDirectUpiPaymentEvent,
  profileCompleteness,
  type Row,
  unmapCafe,
  unmapInvestor,
  unmapPrefs,
  unmapProfilePatch,
  unmapSettings,
} from "./mappers";
import type { Backend, BackendEvent } from "../data";
import {
  enrichCafeWithVerifiedResearch,
  isDemoCafe,
  isEligibleCafeRow,
  isEligibleExperienceRow,
  sanitizeCafeList,
  sanitizeExperienceList,
} from "../cafeFilter";

/* =====================================================================
 * SupabaseBackend — the real backend. Async, RLS-enforced, realtime.
 * Implements the same Backend interface as the demo backend so the UI
 * layer never branches on mode.
 * ===================================================================== */

import { PRESENCE_OFFLINE_BACKDATE_MS, type LiveVisitorStats } from "../presence";

let cachedPresenceToken: string | null = null;
let cachedPresenceUserId: string | null = null;
let presenceRpcAvailable: boolean | null = null;
let visitorRpcAvailable: boolean | null = null;

function sb(): SupabaseClient {
  const c = getSupabase();
  if (!c)
    throw new Error(
      "Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY, then restart.",
    );
  return c;
}

async function me(): Promise<string> {
  const { data } = await sb().auth.getSession();
  const id = data.session?.user.id;
  cachedPresenceToken = data.session?.access_token ?? null;
  cachedPresenceUserId = id ?? null;
  if (!id) throw new Error("Not signed in.");
  return id;
}

function throwIf<T>(res: { data: T | null; error: { message: string } | null }, what: string): NonNullable<T> {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  if (res.data === null || res.data === undefined)
    throw new Error(`${what}: no data returned.`);
  return res.data as NonNullable<T>;
}

/* Ordered pair helper — matches the order_match_pair trigger (uuid order
 * == lexicographic order of the canonical text form). */
function ordered(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

/* ---------------- profiles & prefs ---------------- */

function isMissingColumnError(err: { code?: string } | null | undefined): boolean {
  return err?.code === "42703" || err?.code === "PGRST204";
}

async function getUser(id: string): Promise<UserProfile | undefined> {
  const uid = await me().catch(() => null);
  if (uid && uid === id) {
    let res = await sb()
      .from("profiles")
      .select(MEMBER_PROFILE_COLUMNS)
      .eq("id", id)
      .maybeSingle();
    if (res.error && isMissingColumnError(res.error)) {
      res = await sb()
        .from("profiles")
        .select(MEMBER_PROFILE_COLUMNS_BASE)
        .eq("id", id)
        .maybeSingle();
    }
    if (res.error || !res.data) return undefined;
    return mapProfile(res.data as Record<string, unknown>);
  }
  // Member-safe lookup via SECURITY DEFINER function (migration 003 / 036).
  // discovery_profile is intentionally restricted to authenticated members only.
  if (!uid) return undefined;
  // Maps through mapPublicProfile so phone and email are guaranteed absent.
  const res = await sb().rpc("discovery_profile", { p_id: id });
  if (res.error) {
    if (res.error.code === "42501" || /permission denied/i.test(res.error.message)) {
      return undefined;
    }
    throw new Error(`Could not load profile: ${res.error.message}`);
  }
  const row = (res.data as Record<string, unknown>[] | null)?.[0];
  return row ? mapPublicProfile(row) : undefined;
}

async function listProfiles(): Promise<UserProfile[]> {
  // Member-safe discovery set via SECURITY DEFINER function (migration 003 / 040).
  // discovery_profiles is intentionally restricted to authenticated members only (anon revoked).
  const { data: sessionData } = await sb().auth.getSession();
  if (!sessionData.session) return [];

  const res = await sb().rpc("discovery_profiles");
  if (res.error && (res.error.code === "42501" || /permission denied/i.test(res.error.message))) {
    return [];
  }
  const rows = throwIf(res, "Could not load profiles") as Record<string, unknown>[];
  return rows
    .map((r) => mapPublicProfile(r))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 200);
}

async function updateUser(id: string, patch: Partial<UserProfile>): Promise<UserProfile | undefined> {
  const patchWithCompleteness = { ...patch };
  if (
    patch.bio !== undefined ||
    patch.relationshipIntent !== undefined ||
    patch.city !== undefined ||
    patch.interests !== undefined ||
    patch.photos !== undefined
  ) {
    const current = await getUser(id);
    if (current) {
      const merged = { ...current, ...patch };
      patchWithCompleteness.profileComplete = profileCompleteness(merged);
    }
  }
  const dbPatch = unmapProfilePatch(patchWithCompleteness);
  const payload = { ...dbPatch, last_active: dbPatch.last_active ?? new Date().toISOString() };
  let res = await sb()
    .from("profiles")
    .update(payload)
    .eq("id", id)
    .select(MEMBER_PROFILE_COLUMNS)
    .maybeSingle();
  if (res.error && isMissingColumnError(res.error)) {
    res = await sb()
      .from("profiles")
      .update(payload)
      .eq("id", id)
      .select(MEMBER_PROFILE_COLUMNS_BASE)
      .maybeSingle();
  }
  if (res.error || !res.data) return undefined;
  return mapProfile(res.data as Record<string, unknown>);
}

/* ---------------- profile photos (Supabase Storage) ---------------- */

const PHOTO_BUCKET = "profile-photos";

/**
 * Upload a profile photo to the member's own Storage folder
 * (`<user-id>/<uuid>.<ext>`). Uses XMLHttpRequest against the Storage
 * REST endpoint so the UI gets real upload progress; the RLS policy
 * "Users upload own profile photos" enforces the folder ownership
 * server-side. Returns the public URL to store on the profile.
 */
async function uploadPhoto(
  userId: string,
  file: File,
  onProgress?: (pct: number) => void,
): Promise<string> {
  const err = validatePhotoFile(file);
  if (err) throw new Error(err);
  const uid = await me().catch(() => null);
  if (!uid || uid !== userId) throw new Error("You can only upload photos to your own profile.");

  const { data: sessionData } = await sb().auth.getSession();
  const token = sessionData.session?.access_token;
  if (!token) throw new Error("You're signed out. Please sign in again to upload photos.");

  const path = `${userId}/${crypto.randomUUID()}.${extensionFor(file)}`;
  const endpoint = `${SUPABASE_URL}/storage/v1/object/${PHOTO_BUCKET}/${path}`;

  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", endpoint);
    xhr.setRequestHeader("apikey", SUPABASE_ANON_KEY);
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.setRequestHeader("Content-Type", file.type);
    xhr.setRequestHeader("x-upsert", "false");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100);
        resolve();
      } else {
        reject(new Error(uploadErrorMessage(xhr.status)));
      }
    };
    xhr.onerror = () => reject(new Error("Upload failed. Check your connection and try again."));
    xhr.onabort = () => reject(new Error("Upload was cancelled."));
    xhr.send(file);
  });

  const { data } = sb().storage.from(PHOTO_BUCKET).getPublicUrl(path);
  if (!data.publicUrl) throw new Error("Upload succeeded but the photo URL is unavailable.");
  return data.publicUrl;
}

function uploadErrorMessage(status: number): string {
  if (status === 400) return "That photo couldn't be uploaded. Try a different file.";
  if (status === 401 || status === 403)
    return "You don't have permission to upload photos. Please sign in again.";
  if (status === 409) return "That photo already exists. Please try again.";
  if (status === 413) return "That photo is too large. Photos must be under 5 MB.";
  return "Upload failed. Please try again.";
}

/** Delete a profile photo from Storage. No-ops for non-storage URLs (legacy seeds). */
async function deletePhoto(userId: string, photoUrl: string): Promise<void> {
  const path = storagePathFromUrl(photoUrl, PHOTO_BUCKET);
  if (!path) return; // nothing stored server-side (demo blob: or legacy URL)
  // Safety: never delete outside the caller's own folder, even if asked.
  if (!path.startsWith(`${userId}/`)) {
    throw new Error("You can only delete your own photos.");
  }
  const res = await sb().storage.from(PHOTO_BUCKET).remove([path]);
  if (res.error) throw new Error(`Couldn't delete the photo: ${res.error.message}`);
}

/** Bind the confirmation to the displayed account, including across tab/session changes. */
async function deleteAccount(userId: string): Promise<void> {
  const { data: { session } } = await sb().auth.getSession();
  if (!session || session.user.id !== userId) throw new Error("Please sign in again.");
  const { data, error } = await sb().functions.invoke("delete-own-account", {
    headers: { Authorization: `Bearer ${session.access_token}` },
    body: { confirmation: "DELETE", expectedUserId: userId },
  });
  if (error || data?.deleted !== true) throw new Error("Account deletion could not be confirmed.");
}

async function getPrefs(userId: string): Promise<MatchPreferences> {
  const res = await sb().from("match_preferences").select("*").eq("user_id", userId).maybeSingle();
  if (res.error) throw new Error(`Could not load preferences: ${res.error.message}`);
  if (!res.data) {
    const meId = await me();
    const profRes = await sb()
      .from("profiles")
      .select("interested_in")
      .eq("id", meId)
      .maybeSingle();
    const rawInterested = (profRes.data as { interested_in?: string } | null)?.interested_in;
    const inheritedInterested: MatchPreferences["interestedIn"] =
      rawInterested === "men" || rawInterested === "women" ? rawInterested : "everyone";
    const row = { user_id: meId, ...unmapPrefs({
      ageMin: 22, ageMax: 35, interestedIn: inheritedInterested, cities: [],
      maxDistanceKm: 50, relationshipIntents: [], minSharedInterests: 1,
    }) };
    const ins = await sb().from("match_preferences").insert(row).select("*").single();
    return mapPrefs(throwIf(ins, "Could not create preferences") as Record<string, unknown>);
  }
  return mapPrefs(res.data as Record<string, unknown>);
}

async function savePrefs(userId: string, prefs: MatchPreferences): Promise<void> {
  const res = await sb()
    .from("match_preferences")
    .upsert({ user_id: userId, ...unmapPrefs(prefs) }, { onConflict: "user_id" });
  if (res.error) throw new Error(`Could not save preferences: ${res.error.message}`);
}

/* ---------------- likes / passes / matches ---------------- */

async function hasLiked(from: string, to: string): Promise<boolean> {
  const res = await sb().from("likes").select("id").eq("from_user_id", from).eq("to_user_id", to).maybeSingle();
  if (res.error) throw new Error(`Like check failed: ${res.error.message}`);
  return !!res.data;
}

async function hasPassed(from: string, to: string): Promise<boolean> {
  const res = await sb().from("passes").select("id").eq("from_user_id", from).eq("to_user_id", to).maybeSingle();
  if (res.error) throw new Error(`Pass check failed: ${res.error.message}`);
  return !!res.data;
}

async function findMatch(a: string, b: string): Promise<Match | null> {
  const [x, y] = ordered(a, b);
  const res = await sb().from("matches").select("*").eq("user_a", x).eq("user_b", y).maybeSingle();
  if (res.error) throw new Error(`Match lookup failed: ${res.error.message}`);
  return res.data ? mapMatch(res.data as Record<string, unknown>) : null;
}

async function evaluateMutualCompatibility(
  fromUserId: string,
  toUserId: string,
): Promise<MatchEligibilityResult> {
  try {
    const [meP, themP, prefs] = await Promise.all([
      getUser(fromUserId),
      getUser(toUserId),
      getPrefs(fromUserId).catch(() => null),
    ]);
    const { evaluateMatchEligibility } = await import("../compat");
    return evaluateMatchEligibility(meP, themP, prefs);
  } catch {
    return { eligible: false, score: null, factors: [] };
  }
}

interface RetryMutualLikeRpcResult {
  status: "matched" | "already_matched" | "compatibility_blocked" | "blocked" | "no_mutual_like";
  match_id?: string | null;
  compatibility?: number | null;
  min_compatibility?: number | null;
}

async function enrichMatchFactors(
  match: Match,
  fromUserId: string,
  toUserId: string,
): Promise<Match> {
  if (match.compatibility === 0 || match.factors.length === 0) {
    try {
      const [meP, themP] = await Promise.all([getUser(fromUserId), getUser(toUserId)]);
      const prefs = await getPrefs(fromUserId);
      if (meP && themP) {
        const { computeCompatibility } = await import("../compat");
        const c = computeCompatibility(meP, themP, prefs);
        await sb().from("matches").update({ compatibility: c.score, factors: c.factors }).eq("id", match.id);
        match.compatibility = c.score;
        match.factors = c.factors;
      }
    } catch {
      /* compatibility write-back is best-effort; the match itself stands */
    }
  }
  return match;
}

/**
 * Invokes the SECURITY DEFINER retry_mutual_like_match RPC (Migration 029)
 * when both directional like rows already exist. Returns null only if the RPC
 * is not yet installed in the connected database so callers can fall back
 * safely without bypassing RLS.
 */
async function retryExistingMutualLike(
  fromUserId: string,
  toUserId: string,
): Promise<SendLikeResult | null> {
  const rpcRes = await sb().rpc("retry_mutual_like_match", {
    p_target_user_id: toUserId,
  });
  if (rpcRes.error) {
    if (rpcRes.error.code === "PGRST202" || rpcRes.error.code === "42883") {
      return null;
    }
    throw new Error(`Could not retry match evaluation: ${rpcRes.error.message}`);
  }
  const payload = rpcRes.data as RetryMutualLikeRpcResult | null;
  if (!payload || typeof payload.status !== "string") {
    return { match: null };
  }
  if (payload.status === "matched" || payload.status === "already_matched") {
    const match = await findMatch(fromUserId, toUserId);
    if (!match) return { match: null };
    return { match: await enrichMatchFactors(match, fromUserId, toUserId) };
  }
  if (payload.status === "compatibility_blocked") {
    return {
      match: null,
      compatibilityBlocked: true,
      compatibility:
        typeof payload.compatibility === "number" && Number.isFinite(payload.compatibility)
          ? payload.compatibility
          : null,
      minCompatibility:
        typeof payload.min_compatibility === "number" && Number.isFinite(payload.min_compatibility)
          ? payload.min_compatibility
          : MIN_COMPATIBILITY_SCORE,
    };
  }
  return { match: null };
}

async function sendLike(fromUserId: string, toUserId: string): Promise<SendLikeResult> {
  if (fromUserId === toUserId) return { match: null };
  const existing = await findMatch(fromUserId, toUserId);
  if (existing) return { match: existing };

  if (await isBlocked(fromUserId, toUserId)) {
    return { match: null };
  }

  // Always persist the like for any eligible non-blocked target, even when
  // compatibility is below MIN_COMPATIBILITY_SCORE (60%). Match creation is
  // strictly gated at >= 60% server-side in handle_mutual_like / retry_mutual_like_match.
  const ins = await sb().from("likes").insert({ from_user_id: fromUserId, to_user_id: toUserId });
  if (ins.error) {
    // Free-tier daily cap enforced by the trg_enforce_like_limit trigger.
    if (ins.error.message.includes("DAILY_LIKE_LIMIT_REACHED")) {
      throw new Error("DAILY_LIKE_LIMIT_REACHED");
    }
    // Already liked (unique conflict) — check for an existing match, retry unlock, or threshold status.
    if (ins.error.message.includes("duplicate") || ins.error.code === "23505") {
      const dupMatch = await findMatch(fromUserId, toUserId);
      if (dupMatch) return { match: dupMatch };
      const reciprocalDup = await hasLiked(toUserId, fromUserId);
      if (reciprocalDup) {
        const retried = await retryExistingMutualLike(fromUserId, toUserId);
        if (retried) return retried;
        const eligibility = await evaluateMutualCompatibility(fromUserId, toUserId);
        if (!eligibility.eligible) {
          return {
            match: null,
            compatibilityBlocked: true,
            compatibility: eligibility.score,
            minCompatibility: MIN_COMPATIBILITY_SCORE,
          };
        }
      }
      return { match: null };
    }
    throw new Error(`Could not send like: ${ins.error.message}`);
  }

  // The handle_mutual_like trigger creates the match + conversation server-side
  // only when pair compatibility >= MIN_COMPATIBILITY_SCORE (60%).
  const match = await findMatch(fromUserId, toUserId);
  if (!match) {
    const reciprocalPost = await hasLiked(toUserId, fromUserId);
    if (reciprocalPost) {
      const retried = await retryExistingMutualLike(fromUserId, toUserId);
      if (retried) return retried;
      const eligibility = await evaluateMutualCompatibility(fromUserId, toUserId);
      if (!eligibility.eligible) {
        return {
          match: null,
          compatibilityBlocked: true,
          compatibility: eligibility.score,
          minCompatibility: MIN_COMPATIBILITY_SCORE,
        };
      }
    }
    return { match: null };
  }

  return { match: await enrichMatchFactors(match, fromUserId, toUserId) };
}

async function sendPass(from: string, to: string): Promise<void> {
  const res = await sb().from("passes").insert({ from_user_id: from, to_user_id: to });
  if (res.error && res.error.code !== "23505")
    throw new Error(`Could not pass: ${res.error.message}`);
}

async function likesReceived(userId: string): Promise<Like[]> {
  const res = await sb().from("likes").select("*").eq("to_user_id", userId).order("created_at", { ascending: false });
  return throwIf(res, "Could not load likes").map((r) => mapLike(r as Record<string, unknown>));
}

async function getReceivedLikesSummary(userId: string): Promise<ReceivedLikesSummary> {
  const rpcRes = await sb().rpc("get_received_likes_summary");
  if (!rpcRes.error && rpcRes.data && typeof rpcRes.data === "object") {
    const d = rpcRes.data as Record<string, unknown>;
    const isPaid = Boolean(d.is_paid);
    const totalCount = Number(d.total_count ?? 0);
    const rawLikes = Array.isArray(d.likes) ? (d.likes as Record<string, unknown>[]) : [];
    const rawSlots = Array.isArray(d.redacted_slots)
      ? (d.redacted_slots as Record<string, unknown>[])
      : [];
    return {
      isPaid,
      totalCount,
      likes: isPaid ? rawLikes.map((r) => mapLike(r)) : [],
      redactedSlots: isPaid
        ? []
        : rawSlots.map((s, idx) => ({
            slotId: String(s.slot_id ?? `slot-${idx}`),
            createdAt: String(s.created_at ?? ""),
          })),
    };
  }

  // Fallback if migration 048 is not yet applied — still enforces membership check before returning liker identities
  const [sub, rawLikes, rawMatches] = await Promise.all([
    activeSubscription(userId).catch(() => undefined),
    likesReceived(userId).catch(() => [] as Like[]),
    matchesFor(userId).catch(() => [] as Match[]),
  ]);
  const isPaid = Boolean(sub);
  const matchedIds = new Set(
    rawMatches.map((m) => (m.userA === userId ? m.userB : m.userA)),
  );
  const pending = rawLikes.filter((l) => !matchedIds.has(l.fromUserId));
  if (isPaid) {
    return { isPaid: true, totalCount: pending.length, likes: pending, redactedSlots: [] };
  }
  return {
    isPaid: false,
    totalCount: pending.length,
    likes: [],
    redactedSlots: pending.map((l, idx) => ({
      slotId: `locked-${idx}-${l.createdAt.slice(0, 10)}`,
      createdAt: l.createdAt,
    })),
  };
}

async function likesSent(userId: string): Promise<Like[]> {
  const res = await sb().from("likes").select("*").eq("from_user_id", userId).order("created_at", { ascending: false });
  return throwIf(res, "Could not load likes").map((r) => mapLike(r as Record<string, unknown>));
}

async function matchesFor(userId: string): Promise<Match[]> {
  const [res, myBlocks] = await Promise.all([
    sb()
      .from("matches")
      .select("*")
      .or(`user_a.eq.${userId},user_b.eq.${userId}`)
      .order("created_at", { ascending: false }),
    blockedBy(userId).catch(() => [] as Block[]),
  ]);
  const blockedSet = new Set(myBlocks.map((b) => b.blockedId));
  return throwIf(res, "Could not load matches")
    .map((r) => mapMatch(r as Record<string, unknown>))
    .filter((m) => {
      const other = m.userA === userId ? m.userB : m.userA;
      return !blockedSet.has(other);
    });
}

async function allMatches(): Promise<Match[]> {
  const res = await sb()
    .from("matches")
    .select("*")
    .order("created_at", { ascending: false });
  return throwIf(res, "Could not load matches").map((r) => mapMatch(r as Record<string, unknown>));
}

async function unmatch(matchId: string, byUserId: string): Promise<void> {
  const mRes = await sb().from("matches").select("*").eq("id", matchId).maybeSingle();
  const mrow = throwIf(mRes, "Match not found");
  const m = mapMatch(mrow as Record<string, unknown>);
  const other = m.userA === byUserId ? m.userB : m.userA;
  const del = await sb().from("matches").delete().eq("id", matchId);
  if (del.error) throw new Error(`Could not unmatch: ${del.error.message}`);
  // Remove my like; the reciprocal like is left as-is (harmless without a match).
  await sb().from("likes").delete().eq("from_user_id", byUserId).eq("to_user_id", other);
}

/* ---------------- saved / blocks / reports ---------------- */

async function saveProfile(userId: string, profileId: string): Promise<void> {
  const res = await sb().from("saved_profiles").insert({ user_id: userId, profile_id: profileId });
  if (res.error && res.error.code !== "23505")
    throw new Error(`Could not save profile: ${res.error.message}`);
}

async function unsaveProfile(userId: string, profileId: string): Promise<void> {
  const res = await sb().from("saved_profiles").delete().eq("user_id", userId).eq("profile_id", profileId);
  if (res.error) throw new Error(`Could not unsave: ${res.error.message}`);
}

async function savedProfiles(userId: string): Promise<string[]> {
  const res = await sb().from("saved_profiles").select("profile_id").eq("user_id", userId);
  return throwIf(res, "Could not load saved profiles").map((r) => (r as { profile_id: string }).profile_id);
}

async function blockUser(blockerId: string, blockedId: string): Promise<void> {
  if (!blockerId || !blockedId || blockerId === blockedId) {
    throw new Error("Cannot block yourself.");
  }
  const res = await sb().from("blocks").insert({ blocker_id: blockerId, blocked_id: blockedId });
  if (res.error && res.error.code !== "23505")
    throw new Error(`Could not block: ${res.error.message}`);
  // Do NOT call unmatch(): matches deletion cascades to conversations and messages.
  // Bidirectional RLS policies & query filters hide matches, conversations, and messages while preserving history.
}

async function unblockUser(blockerId: string, blockedId: string): Promise<void> {
  const res = await sb().from("blocks").delete().eq("blocker_id", blockerId).eq("blocked_id", blockedId);
  if (res.error) throw new Error(`Could not unblock: ${res.error.message}`);
}

async function blockedBy(userId: string): Promise<Block[]> {
  const res = await sb().from("blocks").select("*").eq("blocker_id", userId).order("created_at", { ascending: false });
  return throwIf(res, "Could not load blocked users").map((r) => mapBlock(r as Record<string, unknown>));
}

async function getBlockedUsers(userId: string): Promise<BlockedUserEntry[]> {
  const rpcRes = await sb().rpc("get_my_blocked_users");
  if (!rpcRes.error && Array.isArray(rpcRes.data)) {
    return (rpcRes.data as Record<string, unknown>[]).map((r) => ({
      blockId: r.block_id ? String(r.block_id) : undefined,
      blockedId: String(r.blocked_id ?? ""),
      firstName: String(r.first_name ?? "Datevra Member"),
      photo: r.photo ? String(r.photo) : null,
      createdAt: String(r.created_at ?? ""),
    }));
  }
  // Safe fallback if migration 048 is not yet applied
  const raw = await blockedBy(userId);
  return raw.map((b) => ({
    blockedId: b.blockedId,
    firstName: "Blocked Member",
    photo: null,
    createdAt: b.createdAt,
  }));
}

async function isBlocked(a: string, b: string): Promise<boolean> {
  // Check bidirectional blocks using the SECURITY DEFINER blocked_pair RPC
  const rpcRes = await sb().rpc("blocked_pair", { a, b });
  if (!rpcRes.error && typeof rpcRes.data === "boolean") {
    return rpcRes.data;
  }
  // Fallback to direct table check in both directions
  const res = await sb()
    .from("blocks")
    .select("id")
    .or(`and(blocker_id.eq.${a},blocked_id.eq.${b}),and(blocker_id.eq.${b},blocked_id.eq.${a})`);
  if (res.error) throw new Error(`Block check failed: ${res.error.message}`);
  return (res.data?.length ?? 0) > 0;
}

async function fileReport(report: Omit<Report, "id" | "status" | "createdAt">): Promise<Report> {
  const res = await sb()
    .from("reports")
    .insert({ reporter_id: report.reporterId, reported_id: report.reportedId, reason: report.reason, details: report.details })
    .select("*")
    .single();
  return mapReport(throwIf(res, "Could not file report") as Record<string, unknown>);
}

async function listReports(): Promise<Report[]> {
  const res = await sb().from("reports").select("*").order("created_at", { ascending: false });
  return throwIf(res, "Could not load reports").map((r) => mapReport(r as Record<string, unknown>));
}

async function setReportStatus(id: string, status: Report["status"], _actorId?: string): Promise<void> {
  const res = await sb().rpc("set_report_status", {
    p_report_id: id,
    p_status: status,
  });
  if (res.error) throw new Error(`Could not update report: ${res.error.message}`);
}

/* ---------------- chat ---------------- */

async function conversationsFor(userId: string): Promise<Conversation[]> {
  const [cRes, myBlocks] = await Promise.all([
    sb()
      .from("conversations")
      .select("*")
      .contains("participant_ids", [userId])
      .order("last_message_at", { ascending: false, nullsFirst: false }),
    blockedBy(userId).catch(() => [] as Block[]),
  ]);
  const blockedSet = new Set(myBlocks.map((b) => b.blockedId));
  const rows = throwIf(cRes, "Could not load conversations").filter((r) => {
    const pids = ((r as { participant_ids?: string[] }).participant_ids ?? []) as string[];
    const other = pids.find((p) => p !== userId);
    return !other || !blockedSet.has(other);
  });
  const ids = rows.map((r) => (r as { id: string }).id);
  let unread: Record<string, number> = {};
  if (ids.length > 0) {
    const mRes = await sb()
      .from("messages")
      .select("conversation_id")
      .in("conversation_id", ids)
      .eq("read", false)
      .neq("sender_id", userId);
    if (!mRes.error && mRes.data) {
      for (const m of mRes.data as { conversation_id: string }[]) {
        unread[m.conversation_id] = (unread[m.conversation_id] ?? 0) + 1;
      }
    }
  }
  return rows.map((r) => mapConversation(r as Record<string, unknown>, unread));
}

async function messagesFor(conversationId: string): Promise<Message[]> {
  const res = await sb()
    .from("messages")
    .select("*")
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: true })
    .limit(500);
  return throwIf(res, "Could not load messages").map((r) => mapMessage(r as Record<string, unknown>));
}

async function sendMessage(conversationId: string, senderId: string, text: string): Promise<Message | null> {
  const clean = text.trim().slice(0, 2000);
  if (!clean) return null;
  const res = await sb()
    .from("messages")
    .insert({ conversation_id: conversationId, sender_id: senderId, text: clean, delivered: true })
    .select("*")
    .single();
  if (res.error) throw new Error(`Could not send message: ${res.error.message}`);
  return mapMessage(res.data as Record<string, unknown>);
}

async function markConversationRead(conversationId: string, userId: string): Promise<void> {
  const nowIso = new Date().toISOString();
  const res = await sb()
    .from("messages")
    .update({ read: true, read_at: nowIso })
    .eq("conversation_id", conversationId)
    .neq("sender_id", userId)
    .or("read.eq.false,read_at.is.null");
  if (res.error) throw new Error(`Could not mark read: ${res.error.message}`);
}

/* typing indicators via realtime broadcast (no table) */
const typingChannels = new Map<string, RealtimeChannel>();
const typingCbs = new Map<string, Set<(userId: string, isTyping: boolean) => void>>();

function typingChannel(conversationId: string): RealtimeChannel {
  let ch = typingChannels.get(conversationId);
  if (!ch) {
    ch = sb().channel(`typing:${conversationId}`);
    ch.on("broadcast", { event: "typing" }, ({ payload }) => {
      const p = payload as { userId: string; isTyping: boolean };
      typingCbs.get(conversationId)?.forEach((cb) => cb(p.userId, p.isTyping));
    });
    ch.subscribe();
    typingChannels.set(conversationId, ch);
  }
  return ch;
}

function setTyping(conversationId: string, userId: string, isTyping: boolean): void {
  const ch = isTyping
    ? typingChannel(conversationId)
    : typingChannels.get(conversationId);
  if (!ch) return;
  void ch
    .send({ type: "broadcast", event: "typing", payload: { userId, isTyping } })
    .catch(() => undefined);
}

function subscribeTyping(
  conversationId: string,
  cb: (userId: string, isTyping: boolean) => void,
): () => void {
  typingChannel(conversationId);
  if (!typingCbs.has(conversationId)) typingCbs.set(conversationId, new Set());
  typingCbs.get(conversationId)!.add(cb);
  return () => {
    const cbs = typingCbs.get(conversationId);
    if (!cbs) return;
    cbs.delete(cb);
    if (cbs.size === 0) {
      typingCbs.delete(conversationId);
      const ch = typingChannels.get(conversationId);
      if (ch) {
        typingChannels.delete(conversationId);
        void sb().removeChannel(ch);
      }
    }
  };
}

function subscribeMessages(
  conversationId: string,
  cb: (m: Message) => void,
  onSync?: () => void,
): () => void {
  const subKey = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const ch = sb()
    .channel(`messages:${conversationId}:${subKey}`)
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "messages", filter: `conversation_id=eq.${conversationId}` },
      (payload) => cb(mapMessage(payload.new as Record<string, unknown>)),
    )
    .on(
      "postgres_changes",
      { event: "UPDATE", schema: "public", table: "messages", filter: `conversation_id=eq.${conversationId}` },
      (payload) => cb(mapMessage(payload.new as Record<string, unknown>)),
    )
    .subscribe((status) => {
      if (status === "SUBSCRIBED") {
        onSync?.();
      }
    });
  return () => void sb().removeChannel(ch);
}

/* Part 2 continues — all shared imports live in the header above. */
import { PLANS } from "../../data/seed";

async function logActivity(actorId: string, action: string, detail: string): Promise<void> {
  const res = await sb().from("activity_logs").insert({ actor_id: actorId, actor_role: "admin", action, detail });
  if (res.error) throw new Error(`Could not log activity: ${res.error.message}`);
}

/* ---------------- notifications ---------------- */

const pendingLikeReminderLink = "/likes?reminder=pending";

// Recheck at read time in case the like or membership changed since the hourly job.
async function shouldShowLikeReminder(): Promise<boolean> {
  try {
    if (JSON.parse(localStorage.getItem("dv-notif-prefs") ?? "{}")?.inapp === false) return false;
    const res = await sb().rpc("get_received_likes_summary");
    if (res.error || !res.data) return false;
    const summary = res.data as Record<string, unknown>;
    return summary.is_paid === false && Number(summary.total_count) > 0 &&
      Array.isArray(summary.redacted_slots) && summary.redacted_slots.some(
        slot => Date.parse(String(slot?.created_at)) <= Date.now() - 96 * 60 * 60 * 1000,
      );
  } catch {
    // Never interrupt the notification feed if eligibility cannot be confirmed.
    return false;
  }
}

async function notificationsFor(userId: string): Promise<AppNotification[]> {
  const res = await sb().from("notifications").select("*").eq("user_id", userId).order("created_at", { ascending: false }).limit(100);
  const rows = throwIf(res, "Could not load notifications").map((r) => mapNotification(r as Record<string, unknown>));
  const reminder = (n: AppNotification) => n.kind === "like" && n.link === pendingLikeReminderLink;
  const received = (n: AppNotification) => n.kind === "like" && (n.link === "/likes" || n.link === "/app/likes");
  const visible = !rows.some(reminder) || await shouldShowLikeReminder() ? rows : rows.filter(n => !reminder(n));
  if (!visible.some(received)) return visible;

  // The INSERT trigger timestamps the notification and like in the same transaction.
  // Only show a purchase link for a currently locked, unmatched like.
  const summary = await getReceivedLikesSummary(userId).catch(() => null);
  const pending = new Set(summary && !summary.isPaid && summary.totalCount > 0
    ? summary.redactedSlots.map(slot => Date.parse(slot.createdAt)).filter(Number.isFinite)
    : []);
  return visible.map(n => {
    if (!received(n)) return n;
    if (pending.has(Date.parse(n.createdAt))) {
      return { ...n, title: "Someone liked your profile", body: "Upgrade to see who liked you.", link: "/membership#plans" };
    }
    return n.title === "Someone liked your profile" ? { ...n, body: "View your likes." } : n;
  });
}

async function getDailyUsage(): Promise<DailyUsage> {
  const res = await sb().rpc("get_daily_usage");
  if (res.error) throw new Error(`Could not load daily usage: ${res.error.message}`);
  const d = res.data as Record<string, unknown>;
  const likesUsed = Number(d.likes_used ?? 0);
  const likeLimit = Number(d.like_limit ?? 25);
  const isPaid = Boolean(d.is_paid);
  const likesResetsAt = String(d.likes_resets_at ?? d.resets_at ?? "");
  const interestsResetsAt = String(d.interests_resets_at ?? d.resets_at ?? "");
  return {
    likesUsed,
    likesRemaining:
      d.likes_remaining !== undefined
        ? Number(d.likes_remaining)
        : isPaid
          ? 999999
          : Math.max(0, likeLimit - likesUsed),
    interestsUsed: Number(d.interests_used ?? 0),
    likeLimit,
    interestLimit: Number(d.interest_limit ?? 5),
    isFirst24h: d.is_first_24h !== undefined ? Boolean(d.is_first_24h) : likeLimit >= 25,
    isPaid,
    resetsAt: likesResetsAt,
    likesResetsAt,
    interestsResetsAt,
  };
}

async function recordProfileInterest(viewerIdOrTarget: string, targetUserId?: string): Promise<{ used: number; limit: number }> {
  // Support both (targetUserId) and (viewerId, targetUserId) call signatures
  const viewedUserId = targetUserId ? targetUserId : viewerIdOrTarget;
  const res = await sb().rpc("record_profile_interest", { p_viewed_user_id: viewedUserId });
  if (res.error) {
    if (res.error.message.includes("DAILY_INTEREST_LIMIT_REACHED")) {
      throw new Error("DAILY_INTEREST_LIMIT_REACHED");
    }
    throw new Error(`Could not record interest: ${res.error.message}`);
  }
  const d = res.data as Record<string, unknown>;
  if (!d.allowed) throw new Error("DAILY_INTEREST_LIMIT_REACHED");
  return { used: Number(d.used ?? 0), limit: Number(d.limit ?? 5) };
}

async function unreadCount(userId: string): Promise<number> {
  // Both bell badges display "9+" beyond nine. Only one reminder can be present.
  const res = await sb().from("notifications").select("kind,link", { count: "exact" })
    .eq("user_id", userId).eq("read", false).limit(10);
  if (res.error) throw new Error(`Unread count failed: ${res.error.message}`);
  const count = res.count ?? 0;
  if (count <= 10 && res.data?.some(n => n.kind === "like" && n.link === pendingLikeReminderLink)
    && !(await shouldShowLikeReminder())) return Math.max(0, count - 1);
  return count;
}

async function markNotificationRead(id: string): Promise<void> {
  const res = await sb().from("notifications").update({ read: true }).eq("id", id);
  if (res.error) throw new Error(`Could not mark notification read: ${res.error.message}`);
}

async function markAllNotificationsRead(userId: string): Promise<void> {
  const res = await sb().from("notifications").update({ read: true }).eq("user_id", userId).eq("read", false);
  if (res.error) throw new Error(`Could not mark all read: ${res.error.message}`);
}

async function pushNotification(n: Omit<AppNotification, "id" | "createdAt" | "read">): Promise<void> {
  const res = await sb().from("notifications").insert({
    user_id: n.userId, kind: n.kind, title: n.title, body: n.body, link: n.link ?? "",
  });
  if (res.error) throw new Error(`Could not send notification: ${res.error.message}`);
}

/* ---------------- experiences & applications ---------------- */

async function listExperiences(): Promise<DateExperience[]> {
  const res = await sb().from("experiences").select("*").order("title");
  const eligible = throwIf(res, "Could not load experiences")
    .filter((r) => isEligibleExperienceRow(r as Record<string, unknown>))
    .map((r) => mapExperience(r as Record<string, unknown>));
  return sanitizeExperienceList(eligible);
}

async function getExperience(id: string): Promise<DateExperience | undefined> {
  const res = await sb().from("experiences").select("*").eq("id", id).maybeSingle();
  if (res.error || !res.data) return undefined;
  return mapExperience(res.data as Record<string, unknown>);
}

async function experienceById(id: string): Promise<DateExperience | undefined> {
  return getExperience(id);
}

async function applyForExperience(input: {
  userId: string;
  experienceId: string;
  slotDate: string;
  slotTime: string;
  note: string;
}): Promise<DateApplication> {
  const res = await sb()
    .from("date_applications")
    .insert({
      user_id: input.userId,
      experience_id: input.experienceId,
      slot_date: input.slotDate,
      slot_time: input.slotTime,
      note: input.note.slice(0, 500),
    })
    .select("*")
    .single();
  return mapApplication(throwIf(res, "Could not submit application") as Record<string, unknown>);
}

async function applicationsFor(userId: string): Promise<DateApplication[]> {
  const res = await sb().from("date_applications").select("*").eq("user_id", userId).order("created_at", { ascending: false });
  return throwIf(res, "Could not load applications").map((r) => mapApplication(r as Record<string, unknown>));
}

async function allApplications(): Promise<DateApplication[]> {
  const res = await sb().from("date_applications").select("*").order("created_at", { ascending: false });
  return throwIf(res, "Could not load applications").map((r) => mapApplication(r as Record<string, unknown>));
}

async function setApplicationStatus(
  id: string,
  status: DateApplication["status"],
  adminNote: string | null,
  actorId: string,
): Promise<void> {
  const res = await sb()
    .from("date_applications")
    .update({ status, admin_note: adminNote, decided_at: new Date().toISOString() })
    .eq("id", id);
  if (res.error) throw new Error(`Could not update application: ${res.error.message}`);
  await logActivity(actorId, "application.status", `Application ${id} → ${status}`);
}

async function cancelApplication(id: string, userId: string): Promise<void> {
  const res = await sb().from("date_applications").update({ status: "cancelled" }).eq("id", id).eq("user_id", userId);
  if (res.error) throw new Error(`Could not cancel application: ${res.error.message}`);
}

/* ---------------- bookings ---------------- */

async function bookingsFor(userId: string): Promise<DateBooking[]> {
  const res = await sb()
    .from("date_bookings")
    .select("*")
    .or(`user_id.eq.${userId},partner_id.eq.${userId}`)
    .order("date", { ascending: false });
  return throwIf(res, "Could not load bookings").map((r) => mapBooking(r as Record<string, unknown>));
}

async function allBookings(): Promise<DateBooking[]> {
  const res = await sb().from("date_bookings").select("*").order("date", { ascending: false });
  return throwIf(res, "Could not load bookings").map((r) => mapBooking(r as Record<string, unknown>));
}

async function createBooking(
  input: Omit<DateBooking, "id" | "createdAt">,
  _actorId: string,
): Promise<DateBooking> {
  const partnerId = input.partnerId?.trim();
  if (!partnerId) {
    throw new Error("PARTNER_REQUIRED: A valid partnerId is required to confirm a booking.");
  }
  if (partnerId === input.userId) {
    throw new Error("INVALID_PAIR: Booking participants must be two distinct members.");
  }
  if (!input.venue || !input.venue.trim()) {
    throw new Error("VENUE_REQUIRED: A booking venue is required.");
  }
  if (!input.date?.trim() || !input.time?.trim()) {
    throw new Error("INVALID_SCHEDULE: Booking date and time are required.");
  }
  if (typeof input.amount !== "number" || !Number.isFinite(input.amount) || input.amount < 0) {
    throw new Error("INVALID_AMOUNT: Booking amount must be zero or greater.");
  }
  const res = await sb().rpc("admin_create_booking", {
    p_user_id: input.userId,
    p_partner_id: partnerId,
    p_experience_id: input.experienceId,
    p_cafe_id: input.cafeId ?? null,
    p_date: input.date.trim(),
    p_time: input.time.trim(),
    p_venue: input.venue.trim(),
    p_status: input.status === "upcoming" ? "confirmed" : input.status,
    p_amount: input.amount,
    p_payment_status: input.paymentStatus === "not_required" ? "verified" : input.paymentStatus,
  });
  return mapBooking(throwIf(res, "Could not create booking") as Record<string, unknown>);
}

async function setBookingStatus(
  id: string,
  status: DateBooking["status"],
  _actorId: string,
): Promise<void> {
  const res = await sb().rpc("admin_set_booking_status", {
    p_booking_id: id,
    p_status: status,
  });
  if (res.error) throw new Error(`Could not update booking: ${res.error.message}`);
}

/* ---------------- cafes ---------------- */

async function listCafes(): Promise<Cafe[]> {
  const res = await sb().from("cafes").select("*").order("name");
  if (res.error) {
    throw new Error(`Could not load cafés: ${res.error.message}`);
  }
  const eligibleRows = (res.data || [])
    .filter((r) => isEligibleCafeRow(r as Record<string, unknown>))
    .map((r) => mapCafe(r as Record<string, unknown>));
  return sanitizeCafeList(eligibleRows);
}

async function getCafe(id: string): Promise<Cafe | undefined> {
  if (isDemoCafe({ id })) return undefined;

  const res = await sb().from("cafes").select("*").eq("id", id).maybeSingle();
  if (res.error) {
    throw new Error(`Could not load café: ${res.error.message}`);
  }
  if (!res.data || !isEligibleCafeRow(res.data as Record<string, unknown>)) {
    return undefined;
  }
  const cafe = mapCafe(res.data as Record<string, unknown>);
  if (isDemoCafe(cafe)) return undefined;

  return enrichCafeWithVerifiedResearch(cafe);
}

async function upsertCafe(cafe: Cafe, actorId: string): Promise<void> {
  const res = await sb().from("cafes").upsert(unmapCafe(cafe), { onConflict: "id" });
  if (res.error) throw new Error(`Could not save café: ${res.error.message}`);
  await logActivity(actorId, "cafe.upsert", `Café ${cafe.name} saved`);
}

async function saveCafe(userId: string, cafeId: string): Promise<void> {
  const res = await sb().from("saved_cafes").insert({ user_id: userId, cafe_id: cafeId });
  if (res.error && res.error.code !== "23505")
    throw new Error(`Could not save café: ${res.error.message}`);
}

async function unsaveCafe(userId: string, cafeId: string): Promise<void> {
  const res = await sb().from("saved_cafes").delete().eq("user_id", userId).eq("cafe_id", cafeId);
  if (res.error) throw new Error(`Could not unsave café: ${res.error.message}`);
}

async function savedCafeIds(userId: string): Promise<string[]> {
  const res = await sb().from("saved_cafes").select("cafe_id").eq("user_id", userId);
  return throwIf(res, "Could not load saved cafés").map((r) => (r as { cafe_id: string }).cafe_id);
}

async function isCafeSaved(userId: string, cafeId: string): Promise<boolean> {
  return (await savedCafeIds(userId)).includes(cafeId);
}

/* ---------------- memberships & payments ---------------- */

async function listPlans(): Promise<MembershipPlan[]> {
  try {
    const res = await sb().from("membership_plans").select("*").order("price");
    if (res.error) throw res.error;
    const plans = (res.data as Record<string, unknown>[]).map(mapPlan);
    return plans.length > 0 ? plans : PLANS;
  } catch {
    return PLANS;
  }
}

async function activeSubscription(userId: string): Promise<Subscription | undefined> {
  // NULL expires_at = lifetime membership → always active.
  const res = await sb()
    .from("subscriptions")
    .select("*")
    .eq("user_id", userId)
    .eq("status", "active")
    .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
    .order("expires_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (res.error) throw new Error(`Could not load subscription: ${res.error.message}`);
  return res.data ? mapSubscription(res.data as Record<string, unknown>) : undefined;
}

async function subscriptionsFor(userId: string): Promise<Subscription[]> {
  const res = await sb().from("subscriptions").select("*").eq("user_id", userId).order("started_at", { ascending: false });
  return throwIf(res, "Could not load subscriptions").map((r) => mapSubscription(r as Record<string, unknown>));
}

async function allSubscriptions(): Promise<Subscription[]> {
  const res = await sb()
    .from("subscriptions")
    .select("*")
    .order("started_at", { ascending: false });
  return throwIf(res, "Could not load subscriptions").map((r) => mapSubscription(r as Record<string, unknown>));
}

async function cancelSubscription(
  subscriptionId: string,
  _actorId: string,
  reason?: string,
): Promise<void> {
  const res = await sb().rpc("admin_cancel_subscription", {
    p_subscription_id: subscriptionId,
    p_reason: reason?.trim() || null,
  });
  if (res.error) {
    throw new Error(`Could not cancel subscription: ${res.error.message}`);
  }
}

async function extendSubscription(
  subscriptionId: string,
  extensionDays: number,
  _actorId: string,
  reason?: string,
): Promise<Subscription> {
  const res = await sb().rpc("admin_extend_subscription", {
    p_subscription_id: subscriptionId,
    p_extension_days: extensionDays,
    p_reason: reason?.trim() || null,
  });
  if (res.error) {
    throw new Error(`Could not extend subscription: ${res.error.message}`);
  }
  return mapSubscription(res.data as Record<string, unknown>);
}

const PAYMENT_GATEWAY_DISABLED_ERROR =
  "PAYMENT_GATEWAY_DISABLED: Online payments are temporarily unavailable. Please check back soon.";

/**
 * Online payment gateway has been removed/disabled.
 * Never activates a membership or creates a checkout order without verified payment.
 */
async function purchaseMembership(
  _userId: string,
  _planId: PlanId,
  _amount: number,
): Promise<Payment> {
  throw new Error(PAYMENT_GATEWAY_DISABLED_ERROR);
}

/** Admin manual verification protected server-side by is_admin() inside admin_verify_payment. */
async function verifyPayment(
  paymentId: string,
  _actorId: string,
): Promise<Payment | undefined> {
  const rpcRes = await sb().rpc("admin_verify_payment", { p_payment_id: paymentId });
  if (rpcRes.error) {
    if (rpcRes.error.code === "PGRST202" || rpcRes.error.code === "42883") {
      throw new Error("MIGRATION_REQUIRED: admin_verify_payment RPC is not installed.");
    }
    throw new Error(rpcRes.error.message || `Could not verify payment: ${paymentId}`);
  }
  if (!rpcRes.data) throw new Error("Verification RPC returned an empty response.");
  return mapPayment(rpcRes.data as Record<string, unknown>);
}

/**
 * Online payment gateway disabled; experience checkout cannot create orders.
 */
async function createExperienceOrder(
  _userId: string,
  _input: CreateExperienceOrderInput,
): Promise<Payment> {
  throw new Error(PAYMENT_GATEWAY_DISABLED_ERROR);
}

/**
 * Online payment gateway disabled; experience verification cannot run.
 */
async function verifyExperiencePayment(
  _paymentId: string,
  _userId: string,
): Promise<VerifyExperiencePaymentResult> {
  throw new Error(PAYMENT_GATEWAY_DISABLED_ERROR);
}

/**
 * Online payment gateway disabled; table reservation checkout cannot create orders.
 */
async function createTableReservationOrder(
  _userId: string,
  _input: CreateTableReservationOrderInput,
): Promise<Payment> {
  throw new Error(PAYMENT_GATEWAY_DISABLED_ERROR);
}

/**
 * Online payment gateway disabled; table reservation payment verification cannot run.
 */
async function verifyTableReservationPayment(
  _paymentId: string,
  _userId: string,
): Promise<VerifyTableReservationPaymentResult> {
  throw new Error(PAYMENT_GATEWAY_DISABLED_ERROR);
}

/**
 * Online payment gateway disabled; date invitation reservation checkout cannot create orders.
 */
async function createDateInvitationReservationOrder(
  _userId: string,
  _input: CreateDateInvitationReservationOrderInput,
): Promise<CreateDateInvitationReservationOrderResult> {
  throw new Error(PAYMENT_GATEWAY_DISABLED_ERROR);
}

/**
 * Online payment gateway disabled; date invitation reservation verification cannot run.
 */
async function verifyDateInvitationReservationPayment(
  _paymentId: string,
  _userId: string,
): Promise<VerifyDateInvitationReservationPaymentResult> {
  throw new Error(PAYMENT_GATEWAY_DISABLED_ERROR);
}

/**
 * Payment gateway disabled; client cancellations do not directly mutate `public.payments`.
 */
async function failReservationPayment(
  _paymentId: string,
  _userId: string,
  _reason?: string,
): Promise<void> {
  // No-op on client in Supabase mode.
}

async function recordCashPayment(
  userId: string,
  amount: number,
  note: string,
  actorId: string,
): Promise<Payment> {
  const res = await sb()
    .from("payments")
    .insert({ user_id: userId, kind: "cash", amount, status: "verified", method: `cash — ${note}`.slice(0, 120) })
    .select("*")
    .single();
  const payment = mapPayment(throwIf(res, "Could not record cash payment") as Record<string, unknown>);
  await logActivity(actorId, "payment.cash", `Recorded cash payment ₹${amount} for ${userId}: ${note}`);
  return payment;
}

async function refundPayment(paymentId: string, _actorId: string, reason?: string): Promise<void> {
  // Call atomic server-side RPC (migration 021)
  const rpcRes = await sb().rpc("admin_refund_payment", {
    p_payment_id: paymentId,
    p_reason: reason?.trim() || "",
  });
  if (rpcRes.error) {
    if (rpcRes.error.code === "PGRST202" || rpcRes.error.code === "42883") {
      throw new Error("MIGRATION_REQUIRED: admin_refund_payment RPC is not installed. Please apply migration 021.");
    }
    throw new Error(rpcRes.error.message || `Could not refund payment: ${paymentId}`);
  }
}

async function extractEdgeFunctionErrorMessage(
  res: { error: { message?: string; context?: unknown } | null },
  fallback: string,
): Promise<string> {
  if (!res.error) return fallback;
  const ctx = res.error.context as Response | undefined;
  if (ctx && typeof ctx.json === "function") {
    try {
      const cloned = typeof ctx.clone === "function" ? ctx.clone() : ctx;
      const body = (await cloned.json()) as { message?: string; error?: string };
      if (body?.message) return body.message;
      if (body?.error) return body.error;
    } catch {
      /* fall through to standard message */
    }
  }
  return res.error.message || fallback;
}

async function createDirectUpiMembershipOrder(
  _userId: string,
  planId: PlanId,
): Promise<CreateDirectUpiOrderResult> {
  const res = await sb().functions.invoke("direct-upi-create-order", { body: { planId } });
  if (res.error || !res.data) {
    const msg = await extractEdgeFunctionErrorMessage(
      res as { error: { message?: string; context?: unknown } | null },
      "Could not start Datevra direct UPI checkout.",
    );
    throw new Error(msg);
  }
  return res.data as CreateDirectUpiOrderResult;
}

async function getDirectUpiPaymentStatus(
  lookup: { paymentId?: string; datevraOrderId?: string },
  userId: string,
): Promise<DirectUpiPaymentStatusResult> {
  const caller = await me();
  if (caller !== userId) throw new Error("You can only view your own payment.");
  let query = sb().from("payments").select("*").eq("gateway", "direct_upi").eq("user_id", caller);
  if (lookup.paymentId) query = query.eq("id", lookup.paymentId);
  else if (lookup.datevraOrderId) query = query.eq("datevra_order_id", lookup.datevraOrderId);
  else throw new Error("A payment ID or Datevra order reference is required.");
  const res = await query.maybeSingle();
  if (res.error || !res.data) throw new Error(res.error?.message || "Direct UPI payment was not found.");
  const p = mapPayment(res.data as Row);
  const passRes = await sb().from("membership_passes").select("code").eq("source_payment_id", p.id).eq("issued_to_user_id", caller).maybeSingle();
  if (passRes.error) throw new Error(`Could not load your membership pass: ${passRes.error.message}`);
  return {
    membershipPassCode: typeof passRes.data?.code === "string" ? passRes.data.code : null,
    paymentId: p.id, datevraOrderId: p.datevraOrderId ?? null,
    gatewayPaymentId: p.gatewayPaymentId ?? null, planId: p.planId ?? null,
    amount: p.amount, amountPaise: p.amountPaise ?? null, currency: p.currency ?? "INR",
    status: p.status, gatewayStatus: p.gatewayStatus ?? null,
    reconciliationStatus: p.reconciliationStatus ?? "unreconciled", utr: p.utr ?? null,
    checkoutUrl: p.checkoutUrl ?? null, upiIntentUri: p.upiIntentUri ?? null,
    proofSubmittedAt: p.proofSubmittedAt ?? null, observedAt: p.observedAt ?? null,
    reconciledAt: p.reconciledAt ?? null, verifiedAt: p.verifiedAt ?? null,
    manualReviewReason: p.manualReviewReason ?? null,
  };
}

async function adminReviewDirectUpiPayment(
  paymentId: string,
  decision: AdminReviewDirectUpiDecision,
  _actorId: string,
  options: { reason: string },
): Promise<Payment> {
  const rpcRes = await sb().rpc("admin_review_direct_upi_payment", {
    p_payment_id: paymentId,
    p_decision: decision,
    p_utr: null,
    p_reason: options.reason.trim(),
  });
  if (rpcRes.error) {
    if (rpcRes.error.code === "PGRST202" || rpcRes.error.code === "42883") {
      throw new Error(
        "MIGRATION_REQUIRED: admin_review_direct_upi_payment RPC is not installed. Apply db/migrations/068_direct_upi_screenshot_analysis.sql.",
      );
    }
    throw new Error(rpcRes.error.message || `Could not review payment ${paymentId}`);
  }
  if (!rpcRes.data) {
    throw new Error("Admin review RPC returned an empty response.");
  }
  return mapPayment(rpcRes.data as Record<string, unknown>);
}

async function directUpiPaymentEventsFor(paymentId: string): Promise<DirectUpiPaymentEvent[]> {
  const res = await sb()
    .from("direct_upi_payment_events")
    .select("*")
    .eq("payment_id", paymentId)
    .order("created_at", { ascending: false });
  if (res.error) {
    if (res.error.code === "PGRST205" || res.error.message.includes("schema cache")) {
      return [];
    }
    throw new Error(`Could not load UPI payment audit trail: ${res.error.message}`);
  }
  return ((res.data ?? []) as Row[]).map(mapDirectUpiPaymentEvent);
}

async function submitUpiPaymentProof(
  input: SubmitUpiProofInput,
  _userId: string,
): Promise<SubmitUpiProofResult> {
  const form = new FormData();
  form.append("paymentId", input.paymentId);
  form.append("datevraOrderId", input.datevraOrderId);
  form.append("utr", input.utr);
  form.append("confirmedPaid", input.confirmedPaid ? "true" : "false");
  form.append("screenshot", input.file);

  const sessionRes = await sb().auth.getSession();
  const token = sessionRes.data.session?.access_token;
  if (!token) throw new Error("Sign in to submit your payment proof.");

  const resp = await fetch(`${SUPABASE_URL}/functions/v1/upi-submit-proof`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      apikey: SUPABASE_ANON_KEY,
    },
    body: form,
  });

  const payload = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    throw new Error(
      typeof payload.message === "string" ? payload.message : "Could not submit payment proof.",
    );
  }
  return {
    proof: mapUpiPaymentProof((payload.proof ?? {}) as Row),
    autoReconciled: Boolean(payload.auto_reconciled),
    passCode: typeof payload.pass_code === "string" ? payload.pass_code : null,
    passIssued: payload.pass_issued === true,
    membershipActivated: payload.membership_activated === true,
    bankTransactionId:
      typeof payload.bank_transaction_id === "string" ? payload.bank_transaction_id : null,
  };
}

async function getPaymentProofsFor(paymentId: string): Promise<UpiPaymentProof[]> {
  const res = await sb()
    .from("upi_payment_proofs")
    .select("*")
    .eq("payment_id", paymentId)
    .order("submitted_at", { ascending: false });
  if (res.error) {
    if (res.error.code === "PGRST205" || res.error.message.includes("schema cache")) return [];
    throw new Error(`Could not load payment proofs: ${res.error.message}`);
  }
  return ((res.data ?? []) as Row[]).map(mapUpiPaymentProof);
}

async function allUpiPaymentProofs(): Promise<UpiPaymentProof[]> {
  const res = await sb()
    .from("upi_payment_proofs")
    .select("*")
    .order("submitted_at", { ascending: false })
    .limit(500);
  if (res.error) {
    if (res.error.code === "PGRST205" || res.error.message.includes("schema cache")) return [];
    throw new Error(`Could not load payment proofs: ${res.error.message}`);
  }
  return ((res.data ?? []) as Row[]).map(mapUpiPaymentProof);
}

async function getUpiProofSignedUrl(
  proofId: string,
  _userId: string,
): Promise<{ signedUrl: string; expiresInSeconds: number }> {
  const res = await sb().functions.invoke("upi-proof-signed-url", {
    body: { proofId },
  });
  if (res.error || !res.data) {
    const msg = await extractEdgeFunctionErrorMessage(
      res as { error: { message?: string; context?: unknown } | null },
      "Could not generate secure screenshot link.",
    );
    throw new Error(msg);
  }
  return res.data as { signedUrl: string; expiresInSeconds: number };
}

async function adminReviewUpiProof(
  proofId: string,
  decision: AdminReviewUpiProofDecision,
  reason: string,
  _actorId: string,
): Promise<UpiPaymentProof> {
  const rpcRes = await sb().rpc("admin_review_direct_upi_proof", {
    p_proof_id: proofId,
    p_decision: decision,
    p_reason: reason.trim(),
  });
  if (rpcRes.error || !rpcRes.data) {
    throw new Error(rpcRes.error?.message || "Could not review payment proof.");
  }
  return mapUpiPaymentProof(rpcRes.data as Row);
}

async function adminReconcileBankTransaction(
  input: BankReconcileInput,
  _actorId: string,
): Promise<BankReconcileResult> {
  const rpcRes = await sb().rpc("admin_reconcile_bank_transaction", {
    p_utr: input.utr,
    p_amount_paise: Math.round(input.amountPaise),
    p_order_ref: input.orderRef ?? null,
    p_transaction_at: input.transactionAt ?? null,
    p_narration: input.narration ?? "",
    p_source: input.source ?? "admin_manual",
    p_source_batch_id: input.sourceBatchId ?? null,
  });
  if (rpcRes.error || !rpcRes.data) {
    throw new Error(rpcRes.error?.message || "Could not reconcile bank transaction.");
  }
  const d = rpcRes.data as Record<string, unknown>;
  return {
    alreadyReconciled: Boolean(d.already_reconciled),
    matched: Boolean(d.matched),
    bankTransactionId: String(d.bank_transaction_id ?? ""),
    paymentId: typeof d.payment_id === "string" ? d.payment_id : null,
    utr: String(d.utr ?? input.utr),
    message: typeof d.message === "string" ? d.message : undefined,
  };
}

async function listBankTransactions(): Promise<BankTransaction[]> {
  const res = await sb()
    .from("bank_transactions")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(500);
  if (res.error) {
    if (res.error.code === "PGRST205" || res.error.message.includes("schema cache")) return [];
    throw new Error(`Could not load bank transactions: ${res.error.message}`);
  }
  return ((res.data ?? []) as Row[]).map(mapBankTransaction);
}

async function paymentsFor(userId: string): Promise<Payment[]> {
  const res = await sb().from("payments").select("*").eq("user_id", userId).order("created_at", { ascending: false });
  return throwIf(res, "Could not load payments").map((r) => mapPayment(r as Record<string, unknown>));
}

async function allPayments(): Promise<Payment[]> {
  const res = await sb().from("payments").select("*").order("created_at", { ascending: false }).limit(500);
  return throwIf(res, "Could not load payments").map((r) => mapPayment(r as Record<string, unknown>));
}

/* ---------------- investors / activity / cms / settings ---------------- */

async function listInvestors(): Promise<InvestorRecord[]> {
  const res = await sb().from("investors").select("*").order("name");
  return throwIf(res, "Could not load investors").map((r) => mapInvestor(r as Record<string, unknown>));
}

async function upsertInvestor(rec: InvestorRecord, actorId: string): Promise<void> {
  const res = await sb().from("investors").upsert(unmapInvestor(rec), { onConflict: "id" });
  if (res.error) throw new Error(`Could not save investor: ${res.error.message}`);
  await logActivity(actorId, "investor.upsert", `Investor record ${rec.name} updated`);
}

async function recordInvestorPayout(id: string, amount: number, actorId: string): Promise<void> {
  const cur = await sb().from("investors").select("*").eq("id", id).maybeSingle();
  const row = throwIf(cur, "Investor not found") as Record<string, unknown>;
  const paidOut = Number(row.paid_out ?? 0) + amount;
  const pending = Math.max(0, Number(row.pending ?? 0) - amount);
  const res = await sb().from("investors").update({ paid_out: paidOut, pending }).eq("id", id);
  if (res.error) throw new Error(`Could not record payout: ${res.error.message}`);
  await logActivity(actorId, "investor.payout", `Payout ₹${amount} recorded for ${row.name}`);
}

async function listActivity(): Promise<ActivityLog[]> {
  const res = await sb().from("activity_logs").select("*").order("created_at", { ascending: false }).limit(500);
  return throwIf(res, "Could not load activity").map((r) => mapActivity(r as Record<string, unknown>));
}

async function getCmsPage(slug: string): Promise<CmsPage | undefined> {
  const res = await sb().from("cms_pages").select("*").eq("slug", slug).maybeSingle();
  if (res.error || !res.data) return undefined;
  return mapCms(res.data as Record<string, unknown>);
}

async function saveCmsPage(page: CmsPage, actorId: string): Promise<void> {
  const res = await sb()
    .from("cms_pages")
    .upsert({ slug: page.slug, title: page.title, body: page.body, updated_at: new Date().toISOString() }, { onConflict: "slug" });
  if (res.error) throw new Error(`Could not save page: ${res.error.message}`);
  await logActivity(actorId, "cms.update", `CMS page "${page.slug}" updated`);
}

async function getSettings(): Promise<PlatformSettings> {
  const res = await sb().from("platform_settings").select("*").eq("id", 1).maybeSingle();
  if (res.error) throw new Error(`Could not load settings: ${res.error.message}`);
  if (!res.data) {
    return {
      maintenanceMode: false,
      minAge: 18,
      razorpayTestMode: true,
      supportEmail: "care@datevra.in",
      announcements: "",
      premiumExperiencesEnabled: false,
    };
  }
  return mapSettings(res.data as Record<string, unknown>);
}

async function saveSettings(s: PlatformSettings, actorId: string): Promise<void> {
  const res = await sb().from("platform_settings").upsert({ id: 1, ...unmapSettings(s) }, { onConflict: "id" });
  if (res.error) throw new Error(`Could not save settings: ${res.error.message}`);
  await logActivity(actorId, "settings.update", "Platform settings updated");
}

/* ---------------- admin: users & analytics ---------------- */

async function allUsers(): Promise<UserProfile[]> {
  // Admin-only query enforced by profiles_admin_all RLS; preserves internal phone access for authorized admins.
  const res = await sb().from("profiles").select("*").order("created_at", { ascending: false }).limit(500);
  return throwIf(res, "Could not load users").map((r) =>
    mapProfile(r as Record<string, unknown>, { includePhone: true }),
  );
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function searchAdminUsers(query: string): Promise<UserProfile[]> {
  const clean = query.replace(/[,%()'"\\]/g, " ").trim().replace(/\s+/g, " ");
  if (!clean) return [];
  const clauses = [
    `first_name.ilike.%${clean}%`,
    `last_name.ilike.%${clean}%`,
    `email.ilike.%${clean}%`,
    `city.ilike.%${clean}%`,
    `public_member_code.ilike.%${clean}%`,
  ];
  if (UUID_RE.test(clean)) {
    clauses.push(`id.eq.${clean}`);
  }
  const res = await sb()
    .from("profiles")
    .select("*")
    .eq("is_admin", false)
    .or(clauses.join(","))
    .order("created_at", { ascending: false })
    .limit(50);
  return throwIf(res, "Could not search members").map((r) =>
    mapProfile(r as Record<string, unknown>, { includePhone: true }),
  );
}

async function setUserVerified(
  id: string,
  verified: boolean,
  _actorId: string,
  note?: string,
): Promise<void> {
  const res = await sb().rpc("set_user_verified", {
    p_user_id: id,
    p_verified: verified,
    p_note: note ?? null,
  });
  if (res.error) {
    if (
      res.error.code === "PGRST202" ||
      res.error.code === "42883" ||
      res.error.message.includes("set_user_verified")
    ) {
      throw new Error(
        "MIGRATION_REQUIRED: Database function public.set_user_verified is not installed. Apply Migration 019 (set_user_verified RPC) in Supabase.",
      );
    }
    throw new Error(`Could not update verification status: ${res.error.message}`);
  }
}

/* ---------------- complimentary passes (Supabase) ---------------- */

function genPassCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "DVR-";
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < 6; i++) {
      code += chars[bytes[i] % chars.length];
    }
  } else {
    for (let i = 0; i < 6; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
  }
  return code;
}

function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { code?: string; message?: string; details?: string };
  // PostgreSQL error code 23505 is unique_violation
  if (e.code === "23505") return true;
  const msg = `${e.message ?? ""} ${e.details ?? ""}`.toLowerCase();
  return msg.includes("unique") && msg.includes("code");
}

async function listComplimentaryPasses(): Promise<ComplimentaryPass[]> {
  const res = await sb()
    .from("complimentary_passes")
    .select("*, cafes(name), profiles:issued_to_user_id(first_name)")
    .order("created_at", { ascending: false });
  if (res.error) {
    if (res.error.code === "PGRST205" || res.error.message.includes("schema cache")) {
      throw new Error("MIGRATION_REQUIRED:010:complimentary_passes:Table 'complimentary_passes' is not installed in your Supabase backend. Please execute db/migrations/010_passes_proposals.sql in the Supabase Dashboard SQL Editor.");
    }
    throw new Error(res.error.message);
  }
  return (res.data as Row[]).map(mapComplimentaryPass);
}

async function myComplimentaryPasses(userId: string): Promise<ComplimentaryPass[]> {
  const res = await sb()
    .from("complimentary_passes")
    .select("*, cafes(name)")
    .eq("issued_to_user_id", userId)
    .order("created_at", { ascending: false });
  if (res.error) {
    if (res.error.code === "PGRST205" || res.error.message.includes("schema cache")) {
      return [];
    }
    throw new Error(res.error.message);
  }
  return (res.data as Row[]).map(mapComplimentaryPass);
}

async function createComplimentaryPass(
  input: { cafeId: string; issuedToUserId?: string | null; note?: string | null; expiresAt?: string | null },
  adminId: string
): Promise<ComplimentaryPass> {
  const MAX_RETRIES = 5;
  let lastErrorMsg = "";

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const code = genPassCode();
    const res = await sb()
      .from("complimentary_passes")
      .insert({
        code,
        cafe_id: input.cafeId,
        issued_to_user_id: input.issuedToUserId ?? null,
        issued_by_admin_id: adminId,
        note: input.note ?? null,
        expires_at: input.expiresAt ?? null,
      })
      .select("*, cafes(name), profiles:issued_to_user_id(first_name)")
      .single();

    if (!res.error) {
      await logActivity(adminId, "pass.create", `Complimentary pass ${(res.data as Row).code} created`);
      return mapComplimentaryPass(res.data as Row);
    }

    // Inform user cleanly if migration is missing
    if (res.error.code === "PGRST205" || res.error.message.includes("schema cache")) {
      throw new Error("MIGRATION_REQUIRED: Database table public.complimentary_passes is not installed. Please execute migration 010 in Supabase Dashboard.");
    }

    // Only retry on code unique-constraint violations (PostgreSQL error 23505)
    if (isUniqueViolation(res.error)) {
      lastErrorMsg = res.error.message;
      continue;
    }

    // Non-collision database errors fail immediately
    throw new Error(res.error.message);
  }

  throw new Error(`Failed to generate a unique café pass code after ${MAX_RETRIES} attempts (${lastErrorMsg || "unique violation"}). Please try again.`);
}

async function redeemComplimentaryPass(code: string, _userId: string): Promise<ComplimentaryPass> {
  // Server-side redemption via the SECURITY DEFINER redeem_pass() RPC:
  // atomic row-locked update enforcing eligibility, expiry and single-use.
  // Direct table SELECT/UPDATE is blocked by RLS for non-admins (unassigned
  // codes are invisible, no UPDATE policy), so the RPC is the only path.
  // The acting user is derived from auth.uid() server-side, not the param.
  const normalized = code.toUpperCase().trim();
  const res = await sb().rpc("redeem_pass", { p_code: normalized });
  if (res.error) throw new Error(res.error.message);
  return mapComplimentaryPass(res.data as Row);
}

async function revokeComplimentaryPass(
  id: string,
  adminId: string,
  reason?: string | null,
): Promise<RevokeComplimentaryPassResult> {
  // Fetch current status and existing note to verify it is active
  const existingRes = await sb()
    .from("complimentary_passes")
    .select("id, code, note, status")
    .eq("id", id)
    .maybeSingle();

  if (existingRes.error) {
    throw new Error(`Failed to check pass status: ${existingRes.error.message}`);
  }
  if (!existingRes.data) {
    throw new Error("Café pass not found.");
  }
  if (existingRes.data.status !== "active") {
    throw new Error(`This pass is no longer active (current status: ${existingRes.data.status}).`);
  }

  const existingNote = (existingRes.data.note as string | null) ?? null;
  const trimmedReason = reason?.trim();
  const updatedNote = trimmedReason
    ? (existingNote ? `${existingNote} | Revoked: ${trimmedReason}` : `Revoked: ${trimmedReason}`)
    : existingNote;

  // Atomic update ensuring status is active
  const res = await sb()
    .from("complimentary_passes")
    .update({ status: "revoked", note: updatedNote })
    .eq("id", id)
    .eq("status", "active")
    .select("id, code, note, status")
    .maybeSingle();

  if (res.error) throw new Error(res.error.message);
  if (!res.data) {
    throw new Error("This pass is no longer active and cannot be revoked.");
  }

  const passCode = (res.data.code as string) || (existingRes.data.code as string) || id;
  const detail = trimmedReason
    ? `Complimentary pass ${passCode} (${id}) revoked: ${trimmedReason}`
    : `Complimentary pass ${passCode} (${id}) revoked`;

  let warning: string | undefined;
  try {
    await logActivity(adminId, "pass.revoke", detail);
  } catch (logErr) {
    console.error("Activity logging failed after pass revocation:", logErr);
    warning = "Pass was revoked, but the activity log could not be saved.";
  }

  return { success: true, code: passCode, warning };
}

/* ---------------- membership passes (Supabase) ---------------- */

async function listMembershipPasses(): Promise<MembershipPass[]> {
  const res = await sb()
    .from("membership_passes")
    .select("*, profiles:issued_to_user_id(first_name, email)")
    .order("created_at", { ascending: false });
  if (res.error) {
    if (res.error.code === "PGRST205" || res.error.message.includes("schema cache")) {
      throw new Error("MIGRATION_REQUIRED:011:membership_passes:Table 'membership_passes' is not installed in your Supabase backend. Please execute db/migrations/011_membership_passes.sql in the Supabase Dashboard SQL Editor.");
    }
    throw new Error(res.error.message);
  }
  return (res.data as Row[]).map(mapMembershipPass);
}

async function createMembershipPass(
  input: CreateMembershipPassInput,
  _adminId: string,
): Promise<MembershipPass> {
  const res = await sb().rpc("create_membership_pass", {
    p_plan_id: input.planId,
    p_duration_days: input.durationDays,
    p_expires_at: input.expiresAt ?? null,
    p_issued_to_user_id: input.issuedToUserId ?? null,
    p_note: input.note ?? null,
  });
  if (res.error) {
    if (res.error.code === "PGRST202" || res.error.code === "42883" || res.error.code === "PGRST205" || res.error.message.includes("schema cache")) {
      throw new Error("MIGRATION_REQUIRED: Database function public.create_membership_pass is not installed. Please execute migration 011 in Supabase Dashboard.");
    }
    throw new Error(res.error.message);
  }
  const row = res.data as Row;
  return mapMembershipPass(row);
}

async function revokeMembershipPass(
  passId: string,
  reason: string | null,
  _adminId: string,
): Promise<MembershipPass> {
  const res = await sb().rpc("revoke_membership_pass", {
    p_pass_id: passId,
    p_reason: reason ?? null,
  });
  if (res.error) {
    if (res.error.code === "PGRST202" || res.error.code === "42883" || res.error.code === "PGRST205" || res.error.message.includes("schema cache")) {
      throw new Error("MIGRATION_REQUIRED: Database function public.revoke_membership_pass is not installed. Please execute migration 011 in Supabase Dashboard.");
    }
    throw new Error(res.error.message);
  }
  const row = res.data as Row;
  return mapMembershipPass(row);
}

async function redeemMembershipPass(code: string): Promise<RedeemMembershipPassResult> {
  const normalized = code.trim().toUpperCase();
  const res = await sb().rpc("redeem_membership_pass", { p_code: normalized });
  if (res.error) {
    return {
      success: false,
      error: res.error.code ?? "RPC_ERROR",
      message: res.error.message || "Failed to communicate with membership pass service.",
    };
  }

  const data = res.data as {
    success: boolean;
    error?: string;
    message?: string;
    code?: string;
    plan_id?: string;
    duration_days?: number;
    expires_at?: string;
    payment_id?: string;
    subscription_id?: string;
    celebration_message?: string;
    queued?: boolean;
    starts_at?: string;
    active_plan_id?: string | null;
    active_expires_at?: string | null;
  } | null;

  if (!data) {
    return {
      success: false,
      error: "INVALID_RPC_RESPONSE",
      message: "The server returned an empty redemption response.",
    };
  }

  // Preserve genuine SQL failure codes and messages
  if (data.success !== true) {
    return {
      success: false,
      error: data.error ?? "REDEMPTION_FAILED",
      message: data.message ?? "This pass could not be redeemed.",
    };
  }

  // Strict validation: require all essential success confirmation fields
  const confirmedCode = typeof data.code === "string" ? data.code.trim() : "";
  const rawPlan = data.plan_id;
  const isPlanId = rawPlan === "connect" || rawPlan === "plus" || rawPlan === "elite";
  if (!isPlanId) {
    return {
      success: false,
      error: "INVALID_RPC_RESPONSE",
      message: "The server returned an invalid membership plan.",
    };
  }

  const planId: PlanId = rawPlan;
  const durationDays = typeof data.duration_days === "number" ? data.duration_days : 0;
  const expiresAt = typeof data.expires_at === "string" ? data.expires_at.trim() : "";
  const paymentId = typeof data.payment_id === "string" ? data.payment_id.trim() : "";
  const subscriptionId = typeof data.subscription_id === "string" ? data.subscription_id.trim() : "";
  const rawActivePlan = data.active_plan_id;
  const activePlanId: PlanId | null =
    rawActivePlan === "connect" || rawActivePlan === "plus" || rawActivePlan === "elite"
      ? rawActivePlan
      : null;

  const isValidCode = confirmedCode.length > 0;
  const isValidPlan = isPlanId;
  const isValidDuration = Number.isFinite(durationDays) && durationDays > 0;
  const isValidExpiresAt = expiresAt.length > 0 && !Number.isNaN(Date.parse(expiresAt));
  const isValidPaymentId = paymentId.length > 0;
  const isValidSubscriptionId = subscriptionId.length > 0;

  if (
    !isValidCode ||
    !isValidPlan ||
    !isValidDuration ||
    !isValidExpiresAt ||
    !isValidPaymentId ||
    !isValidSubscriptionId
  ) {
    return {
      success: false,
      error: "INVALID_RPC_RESPONSE",
      message: "The server response was missing or contained invalid membership confirmation fields.",
    };
  }

  return {
    success: true,
    code: confirmedCode,
    planId,
    durationDays,
    expiresAt,
    paymentId,
    subscriptionId,
    celebrationMessage: typeof data.celebration_message === "string" ? data.celebration_message : undefined,
    queued: Boolean(data.queued),
    startsAt: typeof data.starts_at === "string" ? data.starts_at : undefined,
    activePlanId: activePlanId ?? undefined,
    activeExpiresAt: typeof data.active_expires_at === "string" ? data.active_expires_at : null,
  };
}

/* ---------------- match proposals (Supabase) ---------------- */

async function listMatchProposals(): Promise<MatchProposal[]> {
  const res = await sb()
    .from("match_proposals")
    .select("*, user_a:user_a_id(first_name), user_b:user_b_id(first_name)")
    .order("created_at", { ascending: false });
  if (res.error) throw new Error(res.error.message);
  return (res.data as Row[]).map(mapMatchProposal);
}

async function myMatchProposals(userId: string): Promise<MatchProposal[]> {
  const res = await sb()
    .from("match_proposals")
    .select("*, user_a:user_a_id(first_name), user_b:user_b_id(first_name)")
    .or(`user_a_id.eq.${userId},user_b_id.eq.${userId}`)
    .order("created_at", { ascending: false });
  if (res.error) throw new Error(res.error.message);
  return (res.data as Row[]).map(mapMatchProposal);
}

async function createMatchProposal(userAId: string, userBId: string, message: string | null, adminId: string): Promise<MatchProposal> {
  if (userAId === userBId) throw new Error("Cannot propose a match with the same person.");
  if (await isBlocked(userAId, userBId)) {
    throw new Error("This introduction cannot be created because a blocking restriction exists.");
  }
  const res = await sb().from("match_proposals").insert({
    user_a_id: userAId, user_b_id: userBId,
    proposed_by_admin_id: adminId, message,
  }).select("*").single();
  if (res.error) {
    if (res.error.code === "23505" || res.error.message.includes("idx_match_proposals_unique_pending_pair")) {
      throw new Error("A proposal is already pending between these members.");
    }
    throw new Error(res.error.message);
  }
  await logActivity(adminId, "proposal.create", `Match proposal ${userAId} ↔ ${userBId}`);
  return mapMatchProposal(res.data as Row);
}

async function respondToMatchProposal(proposalId: string, _userId: string, accept: boolean): Promise<MatchProposal> {
  // Server-side response via the SECURITY DEFINER respond_to_proposal() RPC:
  // validates the caller is a participant, records the response, and on dual
  // accept atomically creates the match, conversation and notifications.
  // Direct table UPDATE is blocked by RLS for non-admins, so the RPC is the
  // only path. The acting user is derived from auth.uid() server-side.
  const res = await sb().rpc("respond_to_proposal", { p_proposal_id: proposalId, p_accept: accept });
  if (res.error) throw new Error(res.error.message);
  return mapMatchProposal(res.data as Row);
}

async function revenueSummary(): Promise<{
  membership: number; experience: number; cash: number; refunded: number;
  cafeCommissions: number; total: number; payments: number;
  activeSubscriptions: number; totalUsers: number; totalMatches: number;
  pendingApplications: number;
}> {
  const pays = await sb().from("payments").select("kind,amount,status");
  const rows = throwIf(pays, "Could not load payments") as { kind: string; amount: number; status: string }[];
  const sum = (k: string) => rows.filter((p) => p.status === "verified" && p.kind === k).reduce((s, p) => s + p.amount, 0);
  const membership = sum("membership");
  const experience = sum("experience") + sum("table_reservation");
  const cash = sum("cash");
  const refunded = rows.filter((p) => p.status === "refunded").reduce((s, p) => s + p.amount, 0);

  const cafes = await sb().from("cafes").select("revenue,commission_pct,partner");
  const cafeRows = throwIf(cafes, "Could not load cafés") as { revenue: number; commission_pct: number; partner: boolean }[];
  const cafeCommissions = cafeRows
    .filter((c) => c.partner)
    .reduce((s, c) => s + Math.round((c.revenue * Number(c.commission_pct)) / 100), 0);

  const [subs, users, matches, apps] = await Promise.all([
    sb().from("subscriptions").select("id", { count: "exact", head: true }).eq("status", "active"),
    sb().from("profiles").select("id", { count: "exact", head: true }).eq("is_admin", false),
    sb().from("matches").select("id", { count: "exact", head: true }),
    sb().from("date_applications").select("id", { count: "exact", head: true }).in("status", ["submitted", "under_review", "eligible"]),
  ]);

  return {
    membership, experience, cash, refunded, cafeCommissions,
    total: membership + experience + cash,
    payments: rows.length,
    activeSubscriptions: subs.count ?? 0,
    totalUsers: users.count ?? 0,
    totalMatches: matches.count ?? 0,
    pendingApplications: apps.count ?? 0,
  };
}

/* ---------------- automatic date offers (Req 3) ---------------- */

async function getAutoDateOfferSummary(): Promise<AutoDateOfferSummary> {
  const res = await sb().rpc("get_auto_date_offer_summary");
  if (res.error) {
    if (res.error.code === "PGRST202" || res.error.code === "42883") {
      throw new Error("MIGRATION_REQUIRED:030:get_auto_date_offer_summary:Apply db/migrations/030_date_offers_and_invitations.sql.");
    }
    throw new Error(res.error.message);
  }
  const d = (res.data ?? {}) as Record<string, unknown>;
  return {
    thresholdTarget: Number(d.thresholdTarget ?? 100),
    targetOfferCount: Number(d.targetOfferCount ?? 10),
    totalEligibleMatches: Number(d.totalEligibleMatches ?? 0),
    remainingEligiblePairs: Number(d.remainingEligiblePairs ?? 0),
    batchStatus: (d.batchStatus as AutoDateOfferSummary["batchStatus"]) ?? "not_triggered",
    batchId: (d.batchId as string | null) ?? null,
    batchCompletedAt: (d.batchCompletedAt as string | null) ?? null,
    shortfallCount: Number(d.shortfallCount ?? 0),
    offersCreated: Number(d.offersCreated ?? 0),
    offersPending: Number(d.offersPending ?? 0),
    offersAccepted: Number(d.offersAccepted ?? 0),
    offersDeclined: Number(d.offersDeclined ?? 0),
    offersExpired: Number(d.offersExpired ?? 0),
  };
}

async function evaluateInitialAutoDateOffers(): Promise<Record<string, unknown>> {
  const res = await sb().rpc("admin_evaluate_initial_auto_date_offers");
  if (res.error) throw new Error(res.error.message);
  return (res.data ?? {}) as Record<string, unknown>;
}

async function listAutomaticDateOffers(): Promise<AutomaticDateOffer[]> {
  const res = await sb()
    .from("automatic_date_offers")
    .select("*, user_a_profile:user_a(first_name), user_b_profile:user_b(first_name)")
    .order("created_at", { ascending: false });
  if (res.error) {
    if (res.error.code === "PGRST205" || res.error.message.includes("schema cache")) {
      throw new Error("MIGRATION_REQUIRED:030:automatic_date_offers:Apply db/migrations/030_date_offers_and_invitations.sql.");
    }
    throw new Error(res.error.message);
  }
  return (res.data as Row[]).map(mapAutomaticDateOffer);
}

async function myAutomaticDateOffers(userId: string): Promise<AutomaticDateOffer[]> {
  const res = await sb()
    .from("automatic_date_offers")
    .select("*, user_a_profile:user_a(first_name), user_b_profile:user_b(first_name)")
    .or(`user_a.eq.${userId},user_b.eq.${userId}`)
    .order("created_at", { ascending: false });
  if (res.error) {
    if (res.error.code === "PGRST205" || res.error.message.includes("schema cache")) return [];
    throw new Error(res.error.message);
  }
  return (res.data as Row[]).map(mapAutomaticDateOffer);
}

async function invokeDateConfirmationEmail(bookingId: string | null | undefined): Promise<void> {
  const cleanId = typeof bookingId === "string" ? bookingId.trim() : "";
  if (!cleanId) return;
  try {
    const res = await sb().functions.invoke("send-date-confirmation-email", {
      body: { bookingId: cleanId },
    });
    if (res.error) {
      console.warn("[date-confirmation-email] Edge function reported an error:", res.error.message);
    }
  } catch (err) {
    console.warn("[date-confirmation-email] Dispatch failed cleanly (booking stays confirmed):", err);
  }
}

async function respondToAutomaticDateOffer(
  offerId: string,
  _userId: string,
  accept: boolean,
): Promise<AutomaticDateOffer> {
  const res = await sb().rpc("respond_to_automatic_date_offer", {
    p_offer_id: offerId,
    p_accept: accept,
  });
  if (res.error) throw new Error(res.error.message);
  const mapped = mapAutomaticDateOffer(res.data as Row);
  if (accept && mapped.status === "accepted" && mapped.bookingId) {
    void invokeDateConfirmationEmail(mapped.bookingId);
  }
  return mapped;
}

/* ---------------- manual date offers (Req 4) ---------------- */

async function listManualDateOffers(): Promise<ManualDateOffer[]> {
  const res = await sb()
    .from("manual_date_offers")
    .select("*, user_a_profile:user_a(first_name), user_b_profile:user_b(first_name)")
    .order("created_at", { ascending: false });
  if (res.error) {
    if (res.error.code === "PGRST205" || res.error.message.includes("schema cache")) {
      throw new Error("MIGRATION_REQUIRED:030:manual_date_offers:Apply db/migrations/030_date_offers_and_invitations.sql.");
    }
    throw new Error(res.error.message);
  }
  return (res.data as Row[]).map(mapManualDateOffer);
}

async function myManualDateOffers(userId: string): Promise<ManualDateOffer[]> {
  const res = await sb()
    .from("manual_date_offers")
    .select("*, user_a_profile:user_a(first_name), user_b_profile:user_b(first_name)")
    .or(`user_a.eq.${userId},user_b.eq.${userId}`)
    .order("created_at", { ascending: false });
  if (res.error) {
    if (res.error.code === "PGRST205" || res.error.message.includes("schema cache")) return [];
    throw new Error(res.error.message);
  }
  return (res.data as Row[]).map(mapManualDateOffer);
}

async function createManualDateOffer(
  input: CreateManualDateOfferInput,
  _adminId: string,
): Promise<ManualDateOffer> {
  const res = await sb().rpc("admin_create_manual_date_offer", {
    p_user_a_id: input.userAId,
    p_user_b_id: input.userBId,
    p_experience_id: input.experienceId,
    p_cafe_id: input.cafeId ?? null,
    p_date: input.date,
    p_time: input.time,
    p_venue: input.venue,
    p_message: input.message ?? null,
    p_expires_at: input.expiresAt ?? null,
  });
  if (res.error) throw new Error(res.error.message);
  return mapManualDateOffer(res.data as Row);
}

async function cancelManualDateOffer(
  offerId: string,
  reason: string | null,
  _adminId: string,
): Promise<ManualDateOffer> {
  const res = await sb().rpc("admin_cancel_manual_date_offer", {
    p_offer_id: offerId,
    p_reason: reason ?? null,
  });
  if (res.error) throw new Error(res.error.message);
  return mapManualDateOffer(res.data as Row);
}

async function respondToManualDateOffer(
  offerId: string,
  _userId: string,
  accept: boolean,
): Promise<ManualDateOffer> {
  const res = await sb().rpc("respond_to_manual_date_offer", {
    p_offer_id: offerId,
    p_accept: accept,
  });
  if (res.error) throw new Error(res.error.message);
  const mapped = mapManualDateOffer(res.data as Row);
  if (accept && mapped.status === "accepted" && mapped.bookingId) {
    void invokeDateConfirmationEmail(mapped.bookingId);
  }
  return mapped;
}

async function listDateOfferEvents(offerId?: string): Promise<DateOfferEvent[]> {
  let query = sb()
    .from("date_offer_events")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(100);
  if (offerId) query = query.eq("offer_id", offerId);
  const res = await query;
  if (res.error) {
    if (res.error.code === "PGRST205" || res.error.message.includes("schema cache")) return [];
    throw new Error(res.error.message);
  }
  return (res.data as Row[]).map(mapDateOfferEvent);
}

async function acknowledgeDateOfferCelebration(
  source: "automatic" | "manual",
  offerId: string,
  _userId: string,
): Promise<string> {
  const id = offerId.trim();
  if (!id) {
    throw new Error("INVALID_OFFER_ID: Offer ID is required.");
  }
  const res = await sb().rpc("acknowledge_date_offer_celebration", {
    p_offer_source: source,
    p_offer_id: id,
  });
  if (res.error) {
    throw new Error(res.error.message);
  }
  if (typeof res.data !== "string" || res.data.trim().length === 0) {
    throw new Error("INVALID_RPC_RESPONSE: Expected acknowledgement timestamp from server.");
  }
  return res.data;
}

/* ---------------- invitation dates (Req 5) ---------------- */

async function listDateInvitations(): Promise<DateInvitation[]> {
  const res = await sb()
    .from("date_invitations")
    .select("*, date_invitation_recipients(*, profiles:user_id(first_name, city))")
    .order("created_at", { ascending: false });
  if (res.error) {
    if (res.error.code === "PGRST205" || res.error.message.includes("schema cache")) {
      throw new Error("MIGRATION_REQUIRED:030:date_invitations:Apply db/migrations/030_date_offers_and_invitations.sql.");
    }
    throw new Error(res.error.message);
  }
  return (res.data as Row[]).map(mapDateInvitation);
}

async function myDateInvitations(userId: string): Promise<DateInvitation[]> {
  // RLS on date_invitation_recipients guarantees only caller's own recipient row is returned.
  const res = await sb()
    .from("date_invitations")
    .select("*, date_invitation_recipients!inner(*)")
    .eq("date_invitation_recipients.user_id", userId)
    .order("created_at", { ascending: false });
  if (res.error) {
    if (res.error.code === "PGRST205" || res.error.message.includes("schema cache")) return [];
    throw new Error(res.error.message);
  }
  return (res.data as Row[]).map(mapDateInvitation);
}

async function createDateInvitation(
  input: CreateDateInvitationInput,
  _adminId: string,
): Promise<DateInvitation> {
  const res = await sb().rpc("admin_create_date_invitation", {
    p_title: input.title,
    p_invitation_mode: input.invitationMode,
    p_user_ids: input.userIds,
    p_experience_id: input.experienceId ?? null,
    p_cafe_id: input.cafeId ?? null,
    p_date: input.date,
    p_time: input.time,
    p_venue: input.venue,
    p_message: input.message ?? null,
    p_expires_at: input.expiresAt ?? null,
  });
  if (res.error) throw new Error(res.error.message);
  return mapDateInvitation(res.data as Row);
}

async function cancelDateInvitation(invitationId: string, _adminId: string): Promise<DateInvitation> {
  const res = await sb().rpc("admin_cancel_date_invitation", {
    p_invitation_id: invitationId,
  });
  if (res.error) throw new Error(res.error.message);
  return mapDateInvitation(res.data as Row);
}

async function respondToDateInvitation(
  invitationId: string,
  _userId: string,
  accept: boolean,
): Promise<DateInvitationRecipient> {
  const res = await sb().rpc("respond_to_date_invitation", {
    p_invitation_id: invitationId,
    p_accept: accept,
  });
  if (res.error) throw new Error(res.error.message);
  const mapped = mapDateInvitationRecipient(res.data as Row);
  if (accept && mapped.response === "accepted" && mapped.bookingId) {
    void invokeDateConfirmationEmail(mapped.bookingId);
  }
  return mapped;
}

/* ---------------- verified membership celebration (Req 7) ---------------- */

async function acknowledgeMembershipCelebration(
  paymentId: string,
  _userId: string,
): Promise<string> {
  const id = paymentId.trim();
  if (!id) {
    throw new Error("PAYMENT_NOT_ELIGIBLE: Payment ID is required.");
  }
  const res = await sb().rpc("acknowledge_membership_celebration", {
    p_payment_id: id,
  });
  return unwrapCelebrationAckRpcResult(res);
}

/* ---------------- member date invitations & café reservations (Migration 038) ---------------- */

function isMissingMigration038Error(err: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  return (
    err.code === "PGRST202" ||
    err.code === "PGRST205" ||
    err.code === "42883" ||
    Boolean(err.message?.includes("schema cache"))
  );
}

function migration038Error(feature: string): Error {
  return new Error(
    `MIGRATION_REQUIRED:038:${feature}:Apply db/migrations/038_member_date_invitations_and_reservations.sql.`,
  );
}

async function searchMembersForDateInvitation(
  _callerId: string,
  query: string,
  limit = 20,
): Promise<MemberSearchCandidate[]> {
  const clean = (query ?? "").trim();
  if (clean.length === 0) return [];
  const res = await sb().rpc("search_members_for_date_invitation", {
    p_query: clean,
    p_limit: limit,
  });
  if (res.error) {
    if (isMissingMigration038Error(res.error)) {
      throw migration038Error("search_members_for_date_invitation");
    }
    throw new Error(res.error.message);
  }
  return ((res.data ?? []) as Row[]).map(mapMemberSearchCandidate);
}

async function getMyDateInvitationAllowance(_userId: string): Promise<DateInvitationAllowance> {
  const res = await sb().rpc("get_my_date_invitation_allowance");
  if (res.error) {
    if (isMissingMigration038Error(res.error)) {
      throw migration038Error("get_my_date_invitation_allowance");
    }
    throw new Error(res.error.message);
  }
  return mapDateInvitationAllowance((res.data ?? {}) as Row);
}

async function sendMemberDateInvitation(
  _senderId: string,
  recipientId: string,
  message?: string | null,
): Promise<MemberDateInvitation> {
  const res = await sb().rpc("send_member_date_invitation", {
    p_recipient_id: recipientId,
    p_message: message ?? null,
  });
  if (res.error) {
    if (isMissingMigration038Error(res.error)) {
      throw migration038Error("send_member_date_invitation");
    }
    throw new Error(res.error.message);
  }
  const created = res.data as Row;
  const list = await listMyMemberDateInvitations(_senderId);
  return list.find((x) => x.id === String(created.id)) ?? mapMemberDateInvitation(created);
}

async function listMyMemberDateInvitations(_userId: string): Promise<MemberDateInvitation[]> {
  const res = await sb().rpc("list_my_member_date_invitations");
  if (res.error) {
    if (isMissingMigration038Error(res.error)) return [];
    throw new Error(res.error.message);
  }
  return ((res.data ?? []) as Row[]).map(mapMemberDateInvitation);
}

async function respondToMemberDateInvitation(
  invitationId: string,
  _userId: string,
  accept: boolean,
): Promise<MemberDateInvitation> {
  const res = await sb().rpc("respond_to_member_date_invitation", {
    p_invitation_id: invitationId,
    p_accept: accept,
  });
  if (res.error) {
    if (isMissingMigration038Error(res.error)) {
      throw migration038Error("respond_to_member_date_invitation");
    }
    throw new Error(res.error.message);
  }
  const list = await listMyMemberDateInvitations(_userId);
  return list.find((x) => x.id === invitationId) ?? mapMemberDateInvitation(res.data as Row);
}

async function chooseDateInvitationManageByOwn(
  invitationId: string,
  _userId: string,
): Promise<MemberDateInvitation> {
  const res = await sb().rpc("choose_date_invitation_manage_by_own", {
    p_invitation_id: invitationId,
  });
  if (res.error) {
    if (isMissingMigration038Error(res.error)) {
      throw migration038Error("choose_date_invitation_manage_by_own");
    }
    throw new Error(res.error.message);
  }
  const list = await listMyMemberDateInvitations(_userId);
  return list.find((x) => x.id === invitationId) ?? mapMemberDateInvitation(res.data as Row);
}

async function openDateInvitationChat(
  invitationId: string,
  userId: string,
): Promise<Conversation> {
  const cleanId = (invitationId ?? "").trim();
  if (!cleanId) {
    throw new Error("INVITATION_NOT_FOUND: Date Invitation not found.");
  }

  const res = await sb().rpc("open_date_invitation_chat", {
    p_invitation_id: cleanId,
  });

  if (!res.error && res.data) {
    const row = Array.isArray(res.data) ? (res.data[0] as Row | undefined) : (res.data as Row);
    if (row && row.id) {
      return mapConversation(row, {});
    }
  }

  if (res.error) {
    // Graceful fallback ONLY if migration 049 is not yet applied AND an existing
    // authorized conversation already exists for this accepted invitation's participants.
    if (isMissingMigration038Error(res.error)) {
      const invitations = await listMyMemberDateInvitations(userId);
      const inv = invitations.find((i) => i.id === cleanId);
      if (!inv) {
        throw new Error("PERMISSION_DENIED: Only participants of this invitation can open its chat.");
      }
      if (inv.status !== "accepted") {
        throw new Error("INVITATION_NOT_ACCEPTED: Chat is available once the Date Invitation has been accepted.");
      }
      const otherId = inv.senderId === userId ? inv.recipientId : inv.senderId;
      const blocked = await isBlocked(userId, otherId).catch(() => false);
      if (blocked) {
        throw new Error("USER_BLOCKED: Chat is unavailable because a block exists between these members.");
      }
      const convs = await conversationsFor(userId);
      const existing = convs.find(
        (c) =>
          c.participantIds.length === 2 &&
          c.participantIds.includes(userId) &&
          c.participantIds.includes(otherId),
      );
      if (existing) return existing;
      throw new Error(
        "Database update required: run db/migrations/049_date_invitation_chat.sql in Supabase to start new chats from accepted Date Invitations.",
      );
    }
    throw new Error(res.error.message);
  }

  throw new Error("Could not open conversation for this Date Invitation.");
}

async function submitDateInvitationReservation(
  input: SubmitDateInvitationReservationInput,
  _userId: string,
): Promise<DateInvitationReservation> {
  const res = await sb().rpc("submit_date_invitation_reservation", {
    p_invitation_id: input.invitationId,
    p_cafe_id: input.cafeId,
    p_reservation_date: input.reservationDate,
    p_preferred_time: input.preferredTime,
    p_guest_count: input.guestCount,
    p_special_requests: input.specialRequests ?? "",
  });
  if (res.error) {
    if (isMissingMigration038Error(res.error)) {
      throw migration038Error("submit_date_invitation_reservation");
    }
    throw new Error(res.error.message);
  }
  return mapDateInvitationReservation(res.data as Row);
}

async function adminListInvitationReservations(_adminId: string): Promise<DateInvitationReservation[]> {
  const res = await sb().rpc("admin_list_invitation_reservations");
  if (res.error) {
    if (isMissingMigration038Error(res.error)) {
      throw migration038Error("admin_list_invitation_reservations");
    }
    throw new Error(res.error.message);
  }
  return ((res.data ?? []) as Row[]).map(mapDateInvitationReservation);
}

async function adminUpdateInvitationReservationStatus(
  reservationId: string,
  status: DateInvitationReservationStatus,
  _adminId: string,
  adminNote?: string | null,
): Promise<DateInvitationReservation> {
  const res = await sb().rpc("admin_update_invitation_reservation_status", {
    p_reservation_id: reservationId,
    p_status: status,
    p_admin_note: adminNote ?? null,
  });
  if (res.error) {
    if (isMissingMigration038Error(res.error)) {
      throw migration038Error("admin_update_invitation_reservation_status");
    }
    throw new Error(res.error.message);
  }
  return mapDateInvitationReservation(res.data as Row);
}

/* ---------------- realtime fan-out ---------------- */

const EVENT_TABLES: Record<BackendEvent, string[]> = {
  profiles: ["profiles"],
  likes: ["likes"],
  matches: ["matches"],
  notifications: ["notifications"],
  applications: ["date_applications"],
  bookings: ["date_bookings"],
  cafes: ["cafes"],
  payments: ["payments"],
  subscriptions: ["subscriptions"],
  reports: ["reports"],
  blocks: ["blocks"],
  conversations: ["conversations", "messages"],
  settings: ["platform_settings"],
  cms: ["cms_pages"],
  investors: ["investors"],
  activity: ["activity_logs"],
  passes: ["complimentary_passes"],
  membership_passes: ["membership_passes"],
  proposals: ["match_proposals"],
  date_offers: ["automatic_date_offers", "manual_date_offers"],
  invitations: ["date_invitations", "date_invitation_recipients"],
  member_invitations: ["member_date_invitations"],
  invitation_reservations: ["date_invitation_reservations"],
};

const eventSubs = new Map<BackendEvent, Set<() => void>>();
let dbChannel: RealtimeChannel | null = null;

function ensureDbChannel(): void {
  if (dbChannel) return;
  const tables = Array.from(new Set(Object.values(EVENT_TABLES).flat()));
  const ch = sb().channel("datevra-db-events");
  for (const table of tables) {
    ch.on("postgres_changes", { event: "*", schema: "public", table }, (payload) => {
      for (const [evt, ts] of Object.entries(EVENT_TABLES) as [BackendEvent, string[]][]) {
        if (ts.includes(payload.table)) eventSubs.get(evt)?.forEach((cb) => cb());
      }
    });
  }
  ch.subscribe();
  dbChannel = ch;
}

function subscribe(evt: BackendEvent, cb: () => void): () => void {
  ensureDbChannel();
  if (!eventSubs.has(evt)) eventSubs.set(evt, new Set());
  eventSubs.get(evt)!.add(cb);
  return () => eventSubs.get(evt)?.delete(cb);
}

/* ---------------- real-time presence channel & RPCs ---------------- */

const presenceListeners = new Set<(changedUserIds: string[]) => void>();
let presenceChannel: RealtimeChannel | null = null;
let presenceChannelKey: string | null = null;
let trackedPresenceMeta: { userId: string; sessionId: string } | null = null;

function extractPresenceUserIds(key: string, presences: unknown[]): string[] {
  const ids = new Set<string>();
  if (key) ids.add(key);
  for (const item of presences) {
    if (item && typeof item === "object" && "user_id" in item && typeof (item as { user_id?: unknown }).user_id === "string") {
      ids.add((item as { user_id: string }).user_id);
    }
  }
  return Array.from(ids);
}

function notifyPresenceListeners(changedUserIds: string[]): void {
  if (changedUserIds.length === 0) return;
  presenceListeners.forEach((cb) => cb(changedUserIds));
}

function ensurePresenceChannel(key: string): RealtimeChannel {
  if (presenceChannel && presenceChannelKey === key) return presenceChannel;
  if (presenceChannel) {
    void sb().removeChannel(presenceChannel);
    presenceChannel = null;
    presenceChannelKey = null;
  }
  const ch = sb().channel("datevra-online-presence", {
    config: { presence: { key } },
  });
  ch.on("presence", { event: "join" }, ({ key: k, newPresences }) => {
    notifyPresenceListeners(extractPresenceUserIds(String(k ?? ""), newPresences ?? []));
  });
  ch.on("presence", { event: "leave" }, ({ key: k, leftPresences }) => {
    notifyPresenceListeners(extractPresenceUserIds(String(k ?? ""), leftPresences ?? []));
  });
  ch.subscribe((status) => {
    if (status === "SUBSCRIBED" && trackedPresenceMeta && trackedPresenceMeta.userId === key) {
      void ch
        .track({
          user_id: trackedPresenceMeta.userId,
          sessionId: trackedPresenceMeta.sessionId,
          online_at: new Date().toISOString(),
        })
        .catch(() => undefined);
    }
  });
  presenceChannel = ch;
  presenceChannelKey = key;
  return ch;
}

function hasOtherRealtimeSessions(userId: string, currentSessionId: string): boolean {
  if (!presenceChannel) return false;
  const state = presenceChannel.presenceState() as Record<string, Array<{ sessionId?: string }>>;
  const entries = state[userId] ?? [];
  return entries.some((entry) => entry?.sessionId && entry.sessionId !== currentSessionId);
}

function isMissingPresenceRpcError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return (
    err.code === "PGRST202" ||
    err.code === "42883" ||
    Boolean(err.message && /presence_(heartbeat|leave)|schema cache|could not find the function/i.test(err.message))
  );
}

async function heartbeatPresence(
  userId: string,
  sessionId: string,
  options?: { trackOnline?: boolean },
): Promise<void> {
  if (!userId || !sessionId) return;
  const uid = await me().catch(() => null);
  if (!uid || uid !== userId) return;

  const ch = ensurePresenceChannel(userId);
  if (options?.trackOnline !== false) {
    trackedPresenceMeta = { userId, sessionId };
    void ch
      .track({
        user_id: userId,
        sessionId,
        online_at: new Date().toISOString(),
      })
      .catch(() => undefined);
  } else {
    trackedPresenceMeta = null;
    void ch.untrack().catch(() => undefined);
  }

  if (presenceRpcAvailable !== false) {
    const rpcRes = await sb().rpc("presence_heartbeat", { p_session_id: sessionId });
    if (!rpcRes.error) {
      presenceRpcAvailable = true;
      return;
    }
    if (!isMissingPresenceRpcError(rpcRes.error)) {
      return;
    }
    presenceRpcAvailable = false;
  }

  await sb()
    .from("profiles")
    .update({ last_active: new Date().toISOString() })
    .eq("id", userId);
}

async function leavePresence(
  userId: string,
  sessionId: string,
  options?: { keepalive?: boolean; hasOtherActiveSessions?: boolean },
): Promise<void> {
  if (!userId || !sessionId) return;
  const otherRealtime = hasOtherRealtimeSessions(userId, sessionId);
  const otherActive = Boolean(options?.hasOtherActiveSessions) || otherRealtime;

  if (trackedPresenceMeta?.sessionId === sessionId) {
    trackedPresenceMeta = null;
  }
  if (presenceChannel) {
    void presenceChannel.untrack().catch(() => undefined);
  }

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return;
  }

  if (options?.keepalive) {
    const token = cachedPresenceToken;
    if (!token || (cachedPresenceUserId && cachedPresenceUserId !== userId)) return;
    if (presenceRpcAvailable !== false) {
      void fetch(`${SUPABASE_URL}/rest/v1/rpc/presence_leave`, {
        method: "POST",
        keepalive: true,
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ p_session_id: sessionId }),
      }).catch(() => undefined);
      return;
    }
    if (otherActive) return;
    const backdated = new Date(Date.now() - PRESENCE_OFFLINE_BACKDATE_MS).toISOString();
    void fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`, {
      method: "PATCH",
      keepalive: true,
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      body: JSON.stringify({ last_active: backdated }),
    }).catch(() => undefined);
    return;
  }

  const uid = await me().catch(() => null);
  if (!uid || uid !== userId) return;

  if (presenceRpcAvailable !== false) {
    const rpcRes = await sb().rpc("presence_leave", { p_session_id: sessionId });
    if (!rpcRes.error) {
      presenceRpcAvailable = true;
      return;
    }
    if (!isMissingPresenceRpcError(rpcRes.error)) {
      return;
    }
    presenceRpcAvailable = false;
  }

  if (otherActive) return;
  const backdated = new Date(Date.now() - PRESENCE_OFFLINE_BACKDATE_MS).toISOString();
  await sb()
    .from("profiles")
    .update({ last_active: backdated })
    .eq("id", userId);
}

function subscribePresence(cb: (changedUserIds: string[]) => void): () => void {
  presenceListeners.add(cb);
  if (!presenceChannel) {
    void me()
      .then((uid) => {
        if (presenceListeners.size > 0 && !presenceChannel) {
          ensurePresenceChannel(uid);
        }
      })
      .catch(() => undefined);
  }
  return () => {
    presenceListeners.delete(cb);
  };
}

/* ---------------- live website visitor presence (Migration 054) ---------------- */

const liveVisitorListeners = new Set<(stats?: LiveVisitorStats) => void>();
let liveVisitorChannel: RealtimeChannel | null = null;

function isMissingVisitorRpcError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return (
    err.code === "PGRST202" ||
    err.code === "PGRST205" ||
    err.code === "42883" ||
    Boolean(
      err.message &&
        /visitor_presence_(heartbeat|leave)|admin_get_live_visitor_stats|live_visitor_counter_state|schema cache|could not find the function/i.test(
          err.message,
        ),
    )
  );
}

function parseLiveVisitorStats(raw: unknown): LiveVisitorStats | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const totalRaw = r.total ?? r.total_visitors;
  const membersRaw = r.members ?? r.member_visitors;
  const guestsRaw = r.guests ?? r.guest_visitors;
  if (typeof totalRaw !== "number" || !Number.isFinite(totalRaw)) return null;
  const total = Math.max(0, Math.floor(totalRaw));
  const members =
    typeof membersRaw === "number" && Number.isFinite(membersRaw)
      ? Math.max(0, Math.floor(membersRaw))
      : 0;
  const guests =
    typeof guestsRaw === "number" && Number.isFinite(guestsRaw)
      ? Math.max(0, Math.floor(guestsRaw))
      : Math.max(0, total - members);
  const windowSeconds =
    typeof r.windowSeconds === "number" && Number.isFinite(r.windowSeconds)
      ? Math.floor(r.windowSeconds)
      : 55;
  const updatedAtRaw = r.updatedAt ?? r.updated_at;
  const updatedAt = typeof updatedAtRaw === "string" ? updatedAtRaw : new Date().toISOString();
  return { total, members, guests, windowSeconds, updatedAt };
}

async function heartbeatVisitor(visitorId: string, sessionId: string): Promise<void> {
  if (!visitorId || !sessionId || visitorRpcAvailable === false) return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;

  // Keep cached auth token synced for accurate keepalive leaves on tab close.
  const sessionRes = await sb().auth.getSession().catch(() => ({ data: { session: null } }));
  cachedPresenceToken = sessionRes.data.session?.access_token ?? null;
  cachedPresenceUserId = sessionRes.data.session?.user.id ?? null;

  const rpcRes = await sb().rpc("visitor_presence_heartbeat", {
    p_visitor_id: visitorId,
    p_session_id: sessionId,
  });
  if (!rpcRes.error) {
    visitorRpcAvailable = true;
    return;
  }
  if (isMissingVisitorRpcError(rpcRes.error)) {
    visitorRpcAvailable = false;
  }
}

async function leaveVisitor(
  visitorId: string,
  sessionId: string,
  options?: { keepalive?: boolean },
): Promise<void> {
  if (!visitorId || !sessionId || visitorRpcAvailable === false) return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;

  if (options?.keepalive) {
    // visitor_presence_leave is granted to anon and does not rely on auth.uid(), so
    // using the public anon key prevents 401s if a member JWT expired or rotated before unload.
    void fetch(`${SUPABASE_URL}/rest/v1/rpc/visitor_presence_leave`, {
      method: "POST",
      keepalive: true,
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        p_visitor_id: visitorId,
        p_session_id: sessionId,
      }),
    }).catch(() => undefined);
    return;
  }

  const rpcRes = await sb().rpc("visitor_presence_leave", {
    p_visitor_id: visitorId,
    p_session_id: sessionId,
  });
  if (!rpcRes.error) {
    visitorRpcAvailable = true;
    return;
  }
  if (isMissingVisitorRpcError(rpcRes.error)) {
    visitorRpcAvailable = false;
  }
}

async function getLiveVisitorStats(_adminId?: string): Promise<LiveVisitorStats | null> {
  ensureLiveVisitorChannel();
  if (visitorRpcAvailable === false) return null;
  const rpcRes = await sb().rpc("admin_get_live_visitor_stats");
  if (rpcRes.error) {
    if (isMissingVisitorRpcError(rpcRes.error)) {
      visitorRpcAvailable = false;
      return null;
    }
    throw new Error(rpcRes.error.message);
  }
  visitorRpcAvailable = true;
  return parseLiveVisitorStats(rpcRes.data);
}

function ensureLiveVisitorChannel(): void {
  if (liveVisitorChannel) return;
  const ch = sb()
    .channel("datevra-live-visitor-count")
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "live_visitor_counter_state" },
      (payload) => {
        const stats = parseLiveVisitorStats(payload.new);
        liveVisitorListeners.forEach((cb) => cb(stats ?? undefined));
      },
    );
  ch.subscribe((status) => {
    if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
      if (liveVisitorChannel === ch) liveVisitorChannel = null;
    }
  });
  liveVisitorChannel = ch;
}

function subscribeLiveVisitors(cb: (stats?: LiveVisitorStats) => void): () => void {
  liveVisitorListeners.add(cb);
  ensureLiveVisitorChannel();
  return () => {
    liveVisitorListeners.delete(cb);
    if (liveVisitorListeners.size === 0 && liveVisitorChannel) {
      const ch = liveVisitorChannel;
      liveVisitorChannel = null;
      void sb().removeChannel(ch).catch(() => undefined);
    }
  };
}

/* ---------------- backend object ---------------- */

export const supabaseBackend = {
  mode: "supabase",
  getUser,
  listProfiles,
  updateUser,
  uploadPhoto,
  deletePhoto,
  deleteAccount,
  getPrefs,
  savePrefs,
  hasLiked,
  hasPassed,
  sendLike,
  sendPass,
  getDailyUsage,
  recordProfileInterest,
  likesReceived,
  getReceivedLikesSummary,
  likesSent,
  matchesFor,
  allMatches,
  unmatch,
  saveProfile,
  unsaveProfile,
  savedProfiles,
  blockUser,
  unblockUser,
  blockedBy,
  getBlockedUsers,
  isBlocked,
  fileReport,
  listReports,
  setReportStatus,
  conversationsFor,
  messagesFor,
  sendMessage,
  markConversationRead,
  setTyping,
  subscribeMessages,
  subscribeTyping,
  notificationsFor,
  unreadCount,
  markNotificationRead,
  markAllNotificationsRead,
  pushNotification,
  listExperiences,
  getExperience,
  experienceById,
  applyForExperience,
  applicationsFor,
  allApplications,
  setApplicationStatus,
  cancelApplication,
  bookingsFor,
  allBookings,
  createBooking,
  setBookingStatus,
  listCafes,
  getCafe,
  upsertCafe,
  saveCafe,
  unsaveCafe,
  savedCafeIds,
  isCafeSaved,
  listPlans,
  activeSubscription,
  subscriptionsFor,
  allSubscriptions,
  cancelSubscription,
  extendSubscription,
  purchaseMembership,
  verifyPayment,
  createExperienceOrder,
  verifyExperiencePayment,
  createTableReservationOrder,
  verifyTableReservationPayment,
  createDateInvitationReservationOrder,
  verifyDateInvitationReservationPayment,
  failReservationPayment,
  recordCashPayment,
  refundPayment,
  createDirectUpiMembershipOrder,
  getDirectUpiPaymentStatus,
  adminReviewDirectUpiPayment,
  directUpiPaymentEventsFor,
  submitUpiPaymentProof,
  getPaymentProofsFor,
  allUpiPaymentProofs,
  getUpiProofSignedUrl,
  adminReviewUpiProof,
  adminReconcileBankTransaction,
  listBankTransactions,
  paymentsFor,
  allPayments,
  listInvestors,
  upsertInvestor,
  recordInvestorPayout,
  listActivity,
  logActivity,
  getCmsPage,
  saveCmsPage,
  getSettings,
  saveSettings,
  allUsers,
  searchAdminUsers,
  setUserVerified,
  revenueSummary,
  listComplimentaryPasses,
  createComplimentaryPass,
  redeemComplimentaryPass,
  revokeComplimentaryPass,
  myComplimentaryPasses,
  listMembershipPasses,
  createMembershipPass,
  revokeMembershipPass,
  redeemMembershipPass,
  listMatchProposals,
  createMatchProposal,
  respondToMatchProposal,
  myMatchProposals,
  getAutoDateOfferSummary,
  evaluateInitialAutoDateOffers,
  listAutomaticDateOffers,
  myAutomaticDateOffers,
  respondToAutomaticDateOffer,
  listManualDateOffers,
  myManualDateOffers,
  createManualDateOffer,
  cancelManualDateOffer,
  respondToManualDateOffer,
  listDateOfferEvents,
  listDateInvitations,
  myDateInvitations,
  createDateInvitation,
  cancelDateInvitation,
  respondToDateInvitation,
  acknowledgeMembershipCelebration,
  acknowledgeDateOfferCelebration,
  searchMembersForDateInvitation,
  getMyDateInvitationAllowance,
  sendMemberDateInvitation,
  listMyMemberDateInvitations,
  respondToMemberDateInvitation,
  chooseDateInvitationManageByOwn,
  openDateInvitationChat,
  submitDateInvitationReservation,
  adminListInvitationReservations,
  adminUpdateInvitationReservationStatus,
  subscribe,
  heartbeatPresence,
  leavePresence,
  subscribePresence,
  heartbeatVisitor,
  leaveVisitor,
  getLiveVisitorStats,
  subscribeLiveVisitors,
} satisfies Backend;

export type { UserProfile };