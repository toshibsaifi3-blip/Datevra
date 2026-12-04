import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import { getSupabase, SUPABASE_URL, SUPABASE_ANON_KEY } from "../supabase";
import {
  computeCompatibility,
  evaluateMatchEligibility,
  MIN_COMPATIBILITY_SCORE,
  type MatchEligibilityResult,
} from "../compat";
import { validatePhotoFile, extensionFor, storagePathFromUrl } from "../photos";
import { unwrapCelebrationAckRpcResult } from "../membershipCelebration";
import type {
  ActivityLog,
  AppNotification,
  AutoDateOfferSummary,
  AutomaticDateOffer,
  Block,
  Cafe,
  CmsPage,
  ComplimentaryPass,
  Conversation,
  CreateDateInvitationInput,
  CreateExperienceOrderInput,
  CreateManualDateOfferInput,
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
  Report,
  SendLikeResult,
  SubmitDateInvitationReservationInput,
  Subscription,
  UserProfile,
  RevokeComplimentaryPassResult,
  VerifyExperiencePaymentResult,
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
  mapPrefs,
  mapProfile,
  mapReport,
  mapSettings,
  mapSubscription,
  profileCompleteness,
  type Row,
  unmapCafe,
  unmapInvestor,
  unmapPrefs,
  unmapProfilePatch,
  unmapSettings,
} from "./mappers";
import type { Backend, BackendEvent } from "../data";
import { enrichCafeWithVerifiedResearch, isDemoCafe, sanitizeCafeList } from "../cafeFilter";
import { getVerifiedCafeResearch } from "../../data/cafesVerified";
import { SEED_CAFES } from "../../data/seed";

/* =====================================================================
 * SupabaseBackend — the real backend. Async, RLS-enforced, realtime.
 * Implements the same Backend interface as the demo backend so the UI
 * layer never branches on mode.
 * ===================================================================== */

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

async function getUser(id: string): Promise<UserProfile | undefined> {
  const uid = await me().catch(() => null);
  if (uid && uid === id) {
    const res = await sb().from("profiles").select("*").eq("id", id).maybeSingle();
    if (res.error || !res.data) return undefined;
    return mapProfile(res.data as Record<string, unknown>);
  }
  // Member-safe lookup via SECURITY DEFINER function (migration 003).
  // The old profiles_public view cannot be used: views run with the
  // caller's privileges, so its underlying own-row RLS would hide everyone.
  const res = await sb().rpc("discovery_profile", { p_id: id });
  if (res.error) throw new Error(`Could not load profile: ${res.error.message}`);
  const row = (res.data as Record<string, unknown>[] | null)?.[0];
  return row ? mapProfile(row) : undefined;
}

async function listProfiles(): Promise<UserProfile[]> {
  // Member-safe discovery set via SECURITY DEFINER function (migration 003).
  const res = await sb().rpc("discovery_profiles");
  const rows = throwIf(res, "Could not load profiles") as Record<string, unknown>[];
  return rows
    .map((r) => mapProfile(r))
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
  const res = await sb()
    .from("profiles")
    .update({ ...dbPatch, last_active: new Date().toISOString() })
    .eq("id", id)
    .select("*")
    .maybeSingle();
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

/**
 * Permanently delete the caller's own account via the
 * delete_own_account() SECURITY DEFINER function (migration 005).
 * The userId argument must match the signed-in user — defense in depth
 * on top of the function's own auth.uid() check.
 */
async function deleteAccount(userId: string): Promise<void> {
  const uid = await me().catch(() => null);
  if (!uid || uid !== userId) {
    throw new Error("You can only delete your own account.");
  }
  const res = await sb().rpc("delete_own_account");
  if (res.error) throw new Error(`Couldn't delete your account: ${res.error.message}`);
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

async function likesSent(userId: string): Promise<Like[]> {
  const res = await sb().from("likes").select("*").eq("from_user_id", userId).order("created_at", { ascending: false });
  return throwIf(res, "Could not load likes").map((r) => mapLike(r as Record<string, unknown>));
}

async function matchesFor(userId: string): Promise<Match[]> {
  const res = await sb()
    .from("matches")
    .select("*")
    .or(`user_a.eq.${userId},user_b.eq.${userId}`)
    .order("created_at", { ascending: false });
  return throwIf(res, "Could not load matches").map((r) => mapMatch(r as Record<string, unknown>));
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
  const res = await sb().from("blocks").insert({ blocker_id: blockerId, blocked_id: blockedId });
  if (res.error && res.error.code !== "23505")
    throw new Error(`Could not block: ${res.error.message}`);
  const match = await findMatch(blockerId, blockedId);
  if (match) await unmatch(match.id, blockerId);
}

async function unblockUser(blockerId: string, blockedId: string): Promise<void> {
  const res = await sb().from("blocks").delete().eq("blocker_id", blockerId).eq("blocked_id", blockedId);
  if (res.error) throw new Error(`Could not unblock: ${res.error.message}`);
}

async function blockedBy(userId: string): Promise<Block[]> {
  const res = await sb().from("blocks").select("*").eq("blocker_id", userId).order("created_at", { ascending: false });
  return throwIf(res, "Could not load blocked users").map((r) => mapBlock(r as Record<string, unknown>));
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
  const cRes = await sb()
    .from("conversations")
    .select("*")
    .contains("participant_ids", [userId])
    .order("last_message_at", { ascending: false, nullsFirst: false });
  const rows = throwIf(cRes, "Could not load conversations");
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
  const res = await sb()
    .from("messages")
    .update({ read: true })
    .eq("conversation_id", conversationId)
    .neq("sender_id", userId)
    .eq("read", false);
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

function subscribeMessages(conversationId: string, cb: (m: Message) => void): () => void {
  const ch = sb()
    .channel(`messages:${conversationId}`)
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "messages", filter: `conversation_id=eq.${conversationId}` },
      (payload) => cb(mapMessage(payload.new as Record<string, unknown>)),
    )
    .subscribe();
  return () => void sb().removeChannel(ch);
}

/* Part 2 continues — all shared imports live in the header above. */
import { PLANS } from "../../data/seed";

async function logActivity(actorId: string, action: string, detail: string): Promise<void> {
  const res = await sb().from("activity_logs").insert({ actor_id: actorId, actor_role: "admin", action, detail });
  if (res.error) throw new Error(`Could not log activity: ${res.error.message}`);
}

/* ---------------- notifications ---------------- */

async function notificationsFor(userId: string): Promise<AppNotification[]> {
  const res = await sb().from("notifications").select("*").eq("user_id", userId).order("created_at", { ascending: false }).limit(100);
  return throwIf(res, "Could not load notifications").map((r) => mapNotification(r as Record<string, unknown>));
}

async function getDailyUsage(): Promise<DailyUsage> {
  const res = await sb().rpc("get_daily_usage");
  if (res.error) throw new Error(`Could not load daily usage: ${res.error.message}`);
  const d = res.data as Record<string, unknown>;
  return {
    likesUsed: Number(d.likes_used ?? 0),
    interestsUsed: Number(d.interests_used ?? 0),
    likeLimit: Number(d.like_limit ?? 20),
    interestLimit: Number(d.interest_limit ?? 20),
    isPaid: Boolean(d.is_paid),
    resetsAt: String(d.resets_at ?? ""),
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
  return { used: Number(d.used ?? 0), limit: Number(d.limit ?? 20) };
}

async function unreadCount(userId: string): Promise<number> {
  const res = await sb().from("notifications").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("read", false);
  if (res.error) throw new Error(`Unread count failed: ${res.error.message}`);
  return res.count ?? 0;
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
  return throwIf(res, "Could not load experiences").map((r) => mapExperience(r as Record<string, unknown>));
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
  const res = await sb().rpc("admin_create_booking", {
    p_user_id: input.userId,
    p_partner_id: input.partnerId ?? null,
    p_experience_id: input.experienceId,
    p_cafe_id: input.cafeId ?? null,
    p_date: input.date,
    p_time: input.time,
    p_venue: input.venue,
    p_status: input.status === "upcoming" ? "confirmed" : input.status,
    p_amount: input.amount,
    p_payment_status: input.paymentStatus,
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
  try {
    const res = await sb().from("cafes").select("*").order("name");
    if (res.error) {
      console.warn("Could not load cafés from Supabase:", res.error.message);
      return sanitizeCafeList([]);
    }
    const rows = (res.data || []).map((r) => mapCafe(r as Record<string, unknown>));
    return sanitizeCafeList(rows);
  } catch (e) {
    console.warn("Could not query cafés:", e);
    return sanitizeCafeList([]);
  }
}

async function getCafe(id: string): Promise<Cafe | undefined> {
  if (isDemoCafe({ id })) return undefined;
  const seedCafe = SEED_CAFES.find((c) => c.id === id);

  try {
    const res = await sb().from("cafes").select("*").eq("id", id).maybeSingle();
    if (res.error || !res.data) {
      return seedCafe && !isDemoCafe(seedCafe) ? enrichCafeWithVerifiedResearch(seedCafe) : undefined;
    }
    const cafe = mapCafe(res.data as Record<string, unknown>);
    if (isDemoCafe(cafe)) return undefined;

    const matchedResearch = getVerifiedCafeResearch(cafe);
    const matchedSeed =
      seedCafe ??
      (matchedResearch ? SEED_CAFES.find((sc) => sc.id === matchedResearch.id) : undefined);

    if (matchedSeed) {
      return enrichCafeWithVerifiedResearch({
        ...matchedSeed,
        ...cafe,
        image: cafe.image || matchedSeed.image,
        images: cafe.images && cafe.images.length > 0 ? cafe.images : matchedSeed.images,
        address: cafe.address || matchedSeed.address,
        openingHours: cafe.openingHours?.trim() ? cafe.openingHours : matchedSeed.openingHours,
        rating: cafe.rating > 0 ? cafe.rating : matchedSeed.rating,
        experiences: cafe.experiences && cafe.experiences.length > 0 ? cafe.experiences : matchedSeed.experiences,
      });
    }

    return enrichCafeWithVerifiedResearch(cafe);
  } catch {
    return seedCafe && !isDemoCafe(seedCafe) ? enrichCafeWithVerifiedResearch(seedCafe) : undefined;
  }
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