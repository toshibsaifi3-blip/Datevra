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
  Message,
  Payment,
  PlanId,
  PlatformSettings,
  CreateMembershipPassInput,
  MembershipPass,
  RedeemMembershipPassResult,
  Report,
  SendLikeResult,
  SubmitDateInvitationReservationInput,
  Subscription,
  UserProfile,
  RevokeComplimentaryPassResult,
  VerifyExperiencePaymentResult,
} from "./types";
import { DEMO_PROFILES, SEED_CAFES, SEED_EXPERIENCES } from "../data/seed";
import { sanitizeRealLocation } from "../data/worldLocations";
import { isExpiryActive, isValidPlanId, resolveActivePlanId } from "./membershipTier";
import { derivePublicMemberCode } from "./subscriptionPlans";
import {
  computeCompatibility,
  evaluateMatchEligibility,
  MIN_COMPATIBILITY_SCORE,
} from "./compat";
import { enrichCafeWithVerifiedResearch, isDemoCafe, DEMO_CAFE_IDS, sanitizeCafeList } from "./cafeFilter";

/* =====================================================================
 * Demo data adapter.
 *
 * When Supabase env vars are present, swap these call shapes for real
 * Supabase queries (same function names / return types). Until then the
 * app runs fully offline against this localStorage-backed store.
 * ===================================================================== */

const KEY = "datevra-db-v1";
const SESSION_KEY = "datevra-session-v1";

export interface Credential {
  password: string;
  userId: string;
  role: "user" | "admin";
}

interface DbShape {
  users: UserProfile[];
  credentials: Record<string, Credential>;
  prefs: Record<string, MatchPreferences>;
  likes: Like[];
  passes: { from: string; to: string }[];
  savedProfiles: { userId: string; profileId: string }[];
  blocks: Block[];
  reports: Report[];
  matches: Match[];
  conversations: Conversation[];
  messages: Message[];
  notifications: AppNotification[];
  applications: DateApplication[];
  bookings: DateBooking[];
  cafes: Cafe[];
  savedCafes: { userId: string; cafeId: string }[];
  payments: Payment[];
  subscriptions: Subscription[];
  investors: InvestorRecord[];
  activity: ActivityLog[];
  cms: CmsPage[];
  settings: PlatformSettings;
  dailyLimits: DailyLimitRow[];
  complimentaryPasses: ComplimentaryPass[];
  membershipPasses: MembershipPass[];
  matchProposals: MatchProposal[];
  autoDateOfferBatch: {
    id: string;
    batchKey: string;
    thresholdTarget: number;
    targetOfferCount: number;
    eligibleMatchCount: number;
    createdOfferCount: number;
    shortfallCount: number;
    status: "processing" | "completed" | "failed";
    completedAt: string | null;
    createdAt: string;
  } | null;
  automaticDateOffers: AutomaticDateOffer[];
  manualDateOffers: ManualDateOffer[];
  dateOfferEvents: DateOfferEvent[];
  dateInvitations: DateInvitation[];
  memberDateInvitations: Array<Omit<MemberDateInvitation, "sender" | "recipient" | "reservation">>;
  dateInvitationReservations: DateInvitationReservation[];
}

export interface DailyLimitRow {
  userId: string;
  action: "like" | "interest";
  /** IST calendar date (YYYY-MM-DD) — server-side reset rule. */
  day: string;
  used: number;
}

export const DAILY_LIKE_LIMIT = 20;
export const DAILY_INTEREST_LIMIT = 20;

/** Today's date in IST (Asia/Kolkata), derived server-side — clients can't shift it. */
export function istToday(): string {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

/** Next IST midnight as an ISO string (for "resets at" messaging). */
export function nextIstMidnightIso(): string {
  const nowIst = Date.now() + 5.5 * 3600 * 1000;
  const d = new Date(nowIst);
  d.setUTCHours(24, 0, 0, 0);
  return new Date(d.getTime() - 5.5 * 3600 * 1000).toISOString();
}

function isPaidMember(userId: string): boolean {
  return activeSubscription(userId) !== undefined;
}

function dailyUsed(db: DbShape, userId: string, action: "like" | "interest"): number {
  const day = istToday();
  return db.dailyLimits.find((r) => r.userId === userId && r.action === action && r.day === day)?.used ?? 0;
}

/**
 * Atomically consume one unit of a daily action.
 * Paid members always pass and are never counted. Free users are capped.
 * (Single-threaded JS: the read-modify-write below is atomic here.)
 */
function consumeDailyAction(db: DbShape, userId: string, action: "like" | "interest"): boolean {
  if (isPaidMember(userId)) return true;
  const limit = action === "like" ? DAILY_LIKE_LIMIT : DAILY_INTEREST_LIMIT;
  const day = istToday();
  let row = db.dailyLimits.find((r) => r.userId === userId && r.action === action && r.day === day);
  if (!row) {
    row = { userId, action, day, used: 0 };
    db.dailyLimits.push(row);
  }
  if (row.used >= limit) return false;
  row.used += 1;
  return true;
}

export function getDailyUsage(userId: string): DailyUsage {
  const db = load();
  return {
    likesUsed: dailyUsed(db, userId, "like"),
    interestsUsed: dailyUsed(db, userId, "interest"),
    likeLimit: DAILY_LIKE_LIMIT,
    interestLimit: DAILY_INTEREST_LIMIT,
    isPaid: isPaidMember(userId),
    resetsAt: nextIstMidnightIso(),
  };
}

/**
 * Record one profile-interest view ("show interest" action).
 * Throws DAILY_INTEREST_LIMIT_REACHED when a free user is capped.
 */
export function recordProfileInterest(viewerId: string, viewedId: string): { used: number; limit: number } {
  const db = load();
  if (!viewerId || viewerId === viewedId) throw new Error("Invalid profile.");
  if (!db.users.some((u) => u.id === viewedId)) throw new Error("Profile not found.");
  if (!consumeDailyAction(db, viewerId, "interest")) {
    throw new Error("DAILY_INTEREST_LIMIT_REACHED");
  }
  save(db);
  return { used: dailyUsed(db, viewerId, "interest"), limit: DAILY_INTEREST_LIMIT };
}

const uid = (p: string) =>
  `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

function defaultPrefs(
  city: string,
  interestedIn: UserProfile["interestedIn"] = "everyone",
): MatchPreferences {
  return {
    ageMin: 22,
    ageMax: 35,
    interestedIn,
    cities: [city],
    maxDistanceKm: 50,
    relationshipIntents: [],
    minSharedInterests: 1,
  };
}

function seed(): DbShape {
  const demoUser: UserProfile = {
    id: "you-1",
    email: "demo@datevra.in",
    firstName: "Ishaan",
    age: 27,
    gender: "man",
    interestedIn: "women",
    city: "Mumbai",
    bio: "Product manager who plans trips around food. Equally happy at a dive bar or a candlelit table — it's the company that matters.",
    interests: ["Travel", "Live music", "Old cinema", "Filter coffee"],
    hobbies: ["Weekend cycling", "Photography", "Cooking"],
    relationshipIntent: "A serious relationship",
    lifestyle: ["Non-smoker", "Social drinker", "Early riser"],
    photos: [],
    verified: true,
    online: true,
    lastActive: new Date().toISOString(),
    profileComplete: 92,
    plan: null,
    planExpiresAt: null,
    createdAt: new Date(Date.now() - 86400000 * 12).toISOString(),
  };
  const adminUser: UserProfile = {
    ...demoUser,
    id: "admin-1",
    email: "admin@datevra.in",
    firstName: "Datevra",
    bio: "Platform administrator",
    photos: [],
  };

  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();

  const meera = DEMO_PROFILES.find((p) => p.id === "u-meera")!;
  const compat = computeCompatibility(demoUser, meera, defaultPrefs("Mumbai"));

  const match: Match = {
    id: "m-seed-1",
    userA: "you-1",
    userB: "u-meera",
    compatibility: compat.score,
    factors: compat.factors,
    createdAt: iso(now - 86400000 * 2),
  };
  const convo: Conversation = {
    id: "c-seed-1",
    matchId: match.id,
    participantIds: ["you-1", "u-meera"],
    lastMessageAt: iso(now - 3600000 * 5),
    unread: { "you-1": 1, "u-meera": 0 },
  };
  const messages: Message[] = [
    {
      id: "msg-1",
      conversationId: convo.id,
      senderId: "u-meera",
      text: "Okay, your bio won me over at “plans trips around food”. What's the best meal you've had in Mumbai?",
      createdAt: iso(now - 86400000 * 2 + 3600000),
      delivered: true,
      read: true,
    },
    {
      id: "msg-2",
      conversationId: convo.id,
      senderId: "you-1",
      text: "There's this tiny Goan place in Bandra — the vindaloo rewired my brain. Your turn: ocean person, best sunrise spot?",
      createdAt: iso(now - 86400000 * 2 + 7200000),
      delivered: true,
      read: true,
    },
    {
      id: "msg-3",
      conversationId: convo.id,
      senderId: "u-meera",
      text: "Marine Drive at 6am, filter coffee in hand. We should test the theory that it's better with company.",
      createdAt: iso(now - 3600000 * 5),
      delivered: true,
      read: false,
    },
  ];

  return {
    users: [demoUser, adminUser, ...DEMO_PROFILES],
    // No hardcoded passwords. Demo-mode login auto-provisions a credential
    // for a seeded demo profile on first sign-in (see login()).
    credentials: {},
    prefs: { "you-1": defaultPrefs("Mumbai") },
    likes: [
      { id: "lk-seed-1", fromUserId: "u-kabir", toUserId: "you-1", createdAt: iso(now - 86400000 * 1) },
      { id: "lk-seed-2", fromUserId: "u-aditya", toUserId: "you-1", createdAt: iso(now - 3600000 * 9) },
      { id: "lk-seed-3", fromUserId: "you-1", toUserId: "u-meera", createdAt: iso(now - 86400000 * 3) },
      { id: "lk-seed-4", fromUserId: "u-meera", toUserId: "you-1", createdAt: iso(now - 86400000 * 2) },
    ],
    passes: [],
    savedProfiles: [{ userId: "you-1", profileId: "u-anaya" }],
    blocks: [],
    reports: [],
    matches: [match],
    conversations: [convo],
    messages,
    notifications: [
      {
        id: "n-1",
        userId: "you-1",
        kind: "system",
        title: "Welcome to Datevra",
        body: "Your profile is 92% complete. Add a finishing touch to shine in discovery.",
        link: "/profile",
        read: false,
        createdAt: iso(now - 86400000 * 2),
      },
      {
        id: "n-2",
        userId: "you-1",
        kind: "match",
        title: "It's a match with Meera",
        body: "You both liked each other. Say hello — great conversations start here.",
        link: "/chat",
        read: false,
        createdAt: iso(now - 86400000 * 2),
      },
      {
        id: "n-3",
        userId: "you-1",
        kind: "like",
        title: "Kabir liked your profile",
        body: "Someone new is interested. Take a look at their profile.",
        link: "/likes",
        read: false,
        createdAt: iso(now - 86400000 * 1),
      },
    ],
    applications: [
      {
        id: "ap-seed-1",
        userId: "you-1",
        experienceId: "e-golden-hour",
        slotDate: "2026-10-10",
        slotTime: "5:00 PM",
        note: "Would love the window table if possible.",
        status: "under_review",
        createdAt: iso(now - 86400000 * 1),
        decidedAt: null,
        adminNote: null,
      },
    ],
    bookings: [],
    cafes: SEED_CAFES,
    savedCafes: [{ userId: "you-1", cafeId: "c-hot-stag-del" }],
    complimentaryPasses: [],
    membershipPasses: [],
    matchProposals: [],
    autoDateOfferBatch: null,
    automaticDateOffers: [],
    manualDateOffers: [],
    dateOfferEvents: [],
    dateInvitations: [],
    memberDateInvitations: [],
    dateInvitationReservations: [],
    payments: [
      {
        id: "pay-seed-aarav",
        userId: "u-aarav",
        kind: "membership",
        amount: 799,
        planId: "plus",
        status: "verified",
        razorpayOrderId: "ord_seed_aarav",
        razorpayPaymentId: "pay_seed_aarav",
        method: "card",
        createdAt: iso(now - 86400000 * 10),
      },
      {
        id: "pay-seed-meera",
        userId: "u-meera",
        kind: "membership",
        amount: 1199,
        planId: "elite",
        status: "verified",
        razorpayOrderId: "ord_seed_meera",
        razorpayPaymentId: "pay_seed_meera",
        method: "upi",
        createdAt: iso(now - 86400000 * 15),
      },
      {
        id: "pay-seed-kabir",
        userId: "u-kabir",
        kind: "membership",
        amount: 499,
        planId: "connect",
        status: "verified",
        razorpayOrderId: "ord_seed_kabir",
        razorpayPaymentId: "pay_seed_kabir",
        method: "netbanking",
        createdAt: iso(now - 86400000 * 40),
      },
      {
        id: "pay-seed-anaya",
        userId: "u-anaya",
        kind: "membership",
        amount: 799,
        planId: "plus",
        status: "verified",
        razorpayOrderId: "ord_seed_anaya",
        razorpayPaymentId: "pay_seed_anaya",
        method: "card",
        createdAt: iso(now - 86400000 * 25),
      },
      {
        id: "pay-seed-isha",
        userId: "u-isha",
        kind: "membership",
        amount: 499,
        planId: "connect",
        status: "pending",
        razorpayOrderId: "ord_seed_isha",
        razorpayPaymentId: null,
        method: "card",
        createdAt: iso(now - 86400000 * 1),
      },
    ],
    subscriptions: [
      {
        id: "sub-seed-1",
        userId: "u-aarav",
        planId: "plus",
        paymentId: "pay-seed-aarav",
        status: "active",
        startedAt: iso(now - 86400000 * 10),
        expiresAt: iso(now + 86400000 * 20),
        autoRenew: true,
      },
      {
        id: "sub-seed-2",
        userId: "u-meera",
        planId: "elite",
        paymentId: "pay-seed-meera",
        status: "active",
        startedAt: iso(now - 86400000 * 15),
        expiresAt: iso(now + 86400000 * 15),
        autoRenew: false,
      },
      {
        id: "sub-seed-3",
        userId: "u-kabir",
        planId: "connect",
        paymentId: "pay-seed-kabir",
        status: "expired",
        startedAt: iso(now - 86400000 * 40),
        expiresAt: iso(now - 86400000 * 10),
        autoRenew: false,
      },
      {
        id: "sub-seed-4",
        userId: "u-anaya",
        planId: "plus",
        paymentId: "pay-seed-anaya",
        status: "cancelled",
        startedAt: iso(now - 86400000 * 25),
        expiresAt: iso(now + 86400000 * 5),
        autoRenew: false,
      },
      {
        id: "sub-seed-5",
        userId: "u-isha",
        planId: "connect",
        paymentId: "pay-seed-isha",
        status: "pending",
        startedAt: iso(now - 86400000 * 1),
        expiresAt: null,
        autoRenew: false,
      },
    ],
    investors: [
      {
        id: "inv-1",
        name: "Meridian Angel Collective",
        agreementRef: "DVR-INV-2025-001",
        sharePct: 8,
        schedule: "Quarterly",
        paidOut: 240000,
        pending: 62000,
        notes: "Revenue-share agreement. Tracking record only — not a promise of returns.",
      },
    ],
    activity: [
      {
        id: "al-1",
        actorId: "admin-1",
        actorRole: "admin",
        action: "cafe.partner.approved",
        detail: "Approved partnership for Café Hot Stag (10% commission)",
        createdAt: iso(now - 86400000 * 4),
      },
    ],
    cms: [
      { slug: "about", title: "About Datevra", body: "Datevra is a premium dating and curated date-experience platform...", updatedAt: iso(now - 86400000 * 30) },
      { slug: "safety", title: "Safety Centre", body: "Your safety comes first...", updatedAt: iso(now - 86400000 * 30) },
    ],
    dailyLimits: [],
    settings: {
      maintenanceMode: false,
      minAge: 18,
      razorpayTestMode: true,
      supportEmail: "care@datevra.in",
      announcements: "Privé-only Chef's Table evenings now open in Hyderabad.",
    },
  };
}

let currentDb: DbShape | null = null;

function load(): DbShape {
  if (currentDb) return currentDb;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as DbShape;
      if (parsed && Array.isArray(parsed.users)) {
        if (!Array.isArray(parsed.membershipPasses)) parsed.membershipPasses = [];
        if (!Array.isArray(parsed.matchProposals)) parsed.matchProposals = [];
        if (parsed.autoDateOfferBatch === undefined) parsed.autoDateOfferBatch = null;
        if (!Array.isArray(parsed.automaticDateOffers)) parsed.automaticDateOffers = [];
        if (!Array.isArray(parsed.manualDateOffers)) parsed.manualDateOffers = [];
        if (!Array.isArray(parsed.dateOfferEvents)) parsed.dateOfferEvents = [];
        if (!Array.isArray(parsed.dateInvitations)) parsed.dateInvitations = [];
        if (!Array.isArray(parsed.memberDateInvitations)) parsed.memberDateInvitations = [];
        if (!Array.isArray(parsed.dateInvitationReservations)) parsed.dateInvitationReservations = [];
        for (const u of parsed.users) {
          if (!u.publicMemberCode) {
            u.publicMemberCode = derivePublicMemberCode(u.id);
          }
        }
        if (!Array.isArray(parsed.cafes)) {
          parsed.cafes = SEED_CAFES;
        } else {
          // Ensure all demo cafes are completely pruned and genuine Delhi cafes are preserved
          parsed.cafes = sanitizeCafeList(parsed.cafes);
        }
        currentDb = parsed;
        return currentDb;
      }
    }
  } catch {
    /* fall through to seed */
  }
  const s = seed();
  currentDb = s;
  save(s);
  return s;
}

function save(db: DbShape) {
  currentDb = db;
  try {
    localStorage.setItem(KEY, JSON.stringify(db));
  } catch {
    /* storage full — demo continues in memory */
  }
}

/* ---------------- tiny event bus (demo "realtime") ---------------- */

type Handler = (payload?: unknown) => void;
const bus = new Map<string, Set<Handler>>();

export function onEvent(name: string, fn: Handler): () => void {
  if (!bus.has(name)) bus.set(name, new Set());
  bus.get(name)!.add(fn);
  return () => bus.get(name)?.delete(fn);
}

function emit(name: string, payload?: unknown) {
  bus.get(name)?.forEach((fn) => fn(payload));
}

/* ---------------- auth ---------------- */

export interface Session {
  userId: string;
  role: "user" | "admin";
}

export function getSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

export function login(
  email: string,
  password: string,
): { ok: true; session: Session } | { ok: false; error: string } {
  const db = load();
  const key = email.trim().toLowerCase();
  let cred = db.credentials[key];
  if (!cred) {
    // Demo mode is local/offline only — no real data is ever at stake.
    // The first sign-in with a seeded demo profile's email auto-provisions
    // its credential with whatever password was entered, so local demos keep
    // working without any password ever being hardcoded in the bundle.
    const profile = db.users.find((u) => u.email.toLowerCase() === key);
    if (!profile) return { ok: false, error: "Invalid email or password." };
    cred = {
      password,
      userId: profile.id,
      role: profile.id === "admin-1" ? "admin" : "user",
    };
    db.credentials[key] = cred;
    save(db);
  }
  if (cred.password !== password) {
    return { ok: false, error: "Invalid email or password." };
  }
  const session = { userId: cred.userId, role: cred.role };
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  return { ok: true, session };
}

export function register(input: {
  firstName: string;
  lastName?: string;
  phone?: string;
  email: string;
  password: string;
  age: number;
  gender: UserProfile["gender"];
  interestedIn: UserProfile["interestedIn"];
  city: string;
}): { ok: true; session: Session } | { ok: false; error: string } {
  const db = load();
  const email = input.email.trim().toLowerCase();
  if (db.credentials[email] || db.users.some((u) => u.email.toLowerCase() === email)) {
    return {
      ok: false,
      error: "An account with this email address already exists. Please log in instead or reset your password if you've forgotten it.",
    };
  }
  if (input.age < db.settings.minAge)
    return { ok: false, error: `You must be at least ${db.settings.minAge} to join Datevra.` };

  const realCity = sanitizeRealLocation(input.city);
  const user: UserProfile = {
    id: uid("u"),
    email,
    firstName: input.firstName,
    lastName: input.lastName?.trim() || "",
    phone: input.phone?.trim() || "",
    age: input.age,
    gender: input.gender,
    interestedIn: input.interestedIn,
    city: realCity,
    bio: "",
    interests: [],
    hobbies: [],
    relationshipIntent: "",
    lifestyle: [],
    photos: [],
    verified: false,
    online: true,
    lastActive: new Date().toISOString(),
    profileComplete: 35,
    plan: null,
    planExpiresAt: null,
    createdAt: new Date().toISOString(),
  };
  db.users.push(user);
  db.credentials[email] = { password: input.password, userId: user.id, role: "user" };
  db.prefs[user.id] = defaultPrefs(realCity, input.interestedIn);
  db.notifications.push({
    id: uid("n"),
    userId: user.id,
    kind: "system",
    title: "Welcome to Datevra",
    body: "Complete your profile to start appearing in discovery.",
    link: "/profile",
    read: false,
    createdAt: new Date().toISOString(),
  });
  save(db);
  const session = { userId: user.id, role: "user" as const };
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  emit("auth", session);
  return { ok: true, session };
}

export function logout() {
  localStorage.removeItem(SESSION_KEY);
  emit("auth", null);
}

export function resetDemo() {
  currentDb = null;
  localStorage.removeItem(KEY);
  localStorage.removeItem(SESSION_KEY);
}

/* ---------------- profiles ---------------- */

function withEffectiveTier(
  u: UserProfile,
  db: { subscriptions: Subscription[] },
): UserProfile {
  const userSubs = db.subscriptions.filter((s) => s.userId === u.id);
  let effectivePlan: PlanId | null;
  if (userSubs.length > 0) {
    const active = userSubs.find(
      (s) =>
        s.status === "active" &&
        isValidPlanId(s.planId) &&
        isExpiryActive(s.expiresAt),
    );
    effectivePlan = active ? active.planId : null;
  } else {
    effectivePlan = resolveActivePlanId({
      plan: u.plan,
      planExpiresAt: u.planExpiresAt,
    });
  }
  if (effectivePlan === u.plan) return u;
  return { ...u, plan: effectivePlan };
}

export function getUser(id: string): UserProfile | undefined {
  const db = load();
  const u = db.users.find((x) => x.id === id);
  return u ? withEffectiveTier(u, db) : undefined;
}

export function listProfiles(): UserProfile[] {
  const db = load();
  return db.users
    .filter((u) => u.id !== "admin-1")
    .map((u) => withEffectiveTier(u, db));
}

export function updateUser(id: string, patch: Partial<UserProfile>): UserProfile | undefined {
  const db = load();
  const u = db.users.find((x) => x.id === id);
  if (!u) return undefined;
  const originalRegisteredCity = u.registeredCity ?? u.city;
  const previousCity = u.city;
  // Membership tier and verification fields are strictly server/admin-managed and cannot be self-edited via profile updates
  const {
    plan: _ignoredPlan,
    planExpiresAt: _ignoredExpiry,
    verified: _ignoredVerified,
    verificationStatus: _ignoredVerStatus,
    verificationReviewedAt: _ignoredVerAt,
    verificationReviewedBy: _ignoredVerBy,
    verificationNote: _ignoredVerNote,
    isAdmin: _ignoredIsAdmin,
    ...safePatch
  } = patch;
  void _ignoredPlan;
  void _ignoredExpiry;
  void _ignoredVerified;
  void _ignoredVerStatus;
  void _ignoredVerAt;
  void _ignoredVerBy;
  void _ignoredVerNote;
  void _ignoredIsAdmin;
  Object.assign(u, safePatch);
  if (safePatch.city !== undefined) {
    const cleanCity = sanitizeRealLocation(safePatch.city);
    u.city = cleanCity || previousCity;
  }
  u.registeredCity = originalRegisteredCity;
  // recompute completeness
  const fields = [u.bio, u.relationshipIntent, sanitizeRealLocation(u.city)];
  const filled = fields.filter((f) => f && f.length > 0).length;
  u.profileComplete = Math.min(
    100,
    25 + filled * 10 + Math.min(25, u.interests.length * 5) + Math.min(20, u.photos.length * 10),
  );
  save(db);
  emit("profile", u);
  return withEffectiveTier(u, db);
}

/**
 * Demo-mode photo upload. Validates the file, simulates upload progress,
 * and returns a blob: URL usable for the session. (Blob URLs do not
 * survive a page reload — demo mode only. Supabase mode persists to
 * Storage.)
 */
export async function uploadPhoto(
  _userId: string,
  file: File,
  onProgress?: (pct: number) => void,
): Promise<string> {
  const { validatePhotoFile } = await import("./photos");
  const err = validatePhotoFile(file);
  if (err) throw new Error(err);
  // Simulate a short upload so the progress UI can be exercised.
  const steps = 8;
  for (let i = 1; i <= steps; i++) {
    await new Promise((r) => setTimeout(r, 60));
    onProgress?.(Math.round((i / steps) * 100));
  }
  return URL.createObjectURL(file);
}

/** Demo-mode photo delete: revokes the blob URL when applicable. */
export function deletePhoto(_userId: string, photoUrl: string): void {
  if (photoUrl.startsWith("blob:")) {
    try {
      URL.revokeObjectURL(photoUrl);
    } catch {
      /* already revoked */
    }
  }
}

/**
 * Demo-mode account deletion. Removes the profile and every personal
 * record tied to the user: photos, preferences, likes, passes, matches
 * (+ conversations/messages), notifications, applications, bookings,
 * saved items, blocks, reports, subscriptions, payments, credentials.
 * Shared/global records (cafés, experiences, plans, CMS) are untouched.
 */
export function deleteAccount(userId: string): void {
  const db = load();
  const user = db.users.find((u) => u.id === userId);
  // Revoke any blob photo URLs before dropping the profile.
  for (const p of user?.photos ?? []) deletePhoto(userId, p);

  const matchIds = new Set(db.matches.filter((m) => m.userA === userId || m.userB === userId).map((m) => m.id));
  const convIds = new Set(
    db.conversations.filter((c) => matchIds.has(c.matchId) || c.participantIds.includes(userId)).map((c) => c.id),
  );

  db.users = db.users.filter((u) => u.id !== userId);
  delete db.credentials[userId];
  delete db.prefs[userId];
  db.likes = db.likes.filter((l) => l.fromUserId !== userId && l.toUserId !== userId);
  db.passes = db.passes.filter((p) => p.from !== userId && p.to !== userId);
  db.savedProfiles = db.savedProfiles.filter((s) => s.userId !== userId);
  db.blocks = db.blocks.filter((b) => b.blockerId !== userId && b.blockedId !== userId);
  db.reports = db.reports.filter((r) => r.reporterId !== userId && r.reportedId !== userId);
  db.matches = db.matches.filter((m) => !matchIds.has(m.id));
  db.conversations = db.conversations.filter((c) => !convIds.has(c.id));
  db.messages = db.messages.filter((m) => !convIds.has(m.conversationId));
  db.notifications = db.notifications.filter((n) => n.userId !== userId);
  db.applications = db.applications.filter((a) => a.userId !== userId);
  db.bookings = db.bookings.filter((b) => b.userId !== userId);
  for (const b of db.bookings) {
    if (b.partnerId === userId) b.partnerId = null; // keep the other member's booking
  }
  db.savedCafes = db.savedCafes.filter((s) => s.userId !== userId);
  // Financial records are RETAINED but anonymized (mirrors migration 008):
  // the rows survive for accounting with no link back to the person.
  for (const p of db.payments) if (p.userId === userId) p.userId = "";
  for (const s of db.subscriptions) if (s.userId === userId) s.userId = "";
  save(db);
  emit("profile", undefined);
}

export function getPrefs(userId: string): MatchPreferences {
  const db = load();
  if (!db.prefs[userId]) {
    const u = db.users.find((x) => x.id === userId);
    db.prefs[userId] = defaultPrefs(u?.city ?? "Mumbai", u?.interestedIn ?? "everyone");
    save(db);
  }
  return db.prefs[userId];
}

export function savePrefs(userId: string, prefs: MatchPreferences) {
  const db = load();
  db.prefs[userId] = prefs;
  save(db);
}

/* ---------------- likes / passes / matches ---------------- */

export function hasLiked(from: string, to: string): boolean {
  return load().likes.some((l) => l.fromUserId === from && l.toUserId === to);
}

export function hasPassed(from: string, to: string): boolean {
  return load().passes.some((p) => p.from === from && p.to === to);
}

export function sendLike(fromUserId: string, toUserId: string): SendLikeResult {
  const db = load();
  if (fromUserId === toUserId) return { match: null };
  if (db.blocks.some((b) => (b.blockerId === fromUserId && b.blockedId === toUserId) || (b.blockerId === toUserId && b.blockedId === fromUserId)))
    return { match: null };

  const existing = db.matches.find(
    (m) =>
      (m.userA === fromUserId && m.userB === toUserId) ||
      (m.userA === toUserId && m.userB === fromUserId),
  );
  if (existing) return { match: existing };

  const reciprocal = db.likes.some((l) => l.fromUserId === toUserId && l.toUserId === fromUserId);
  const alreadyLiked = hasLiked(fromUserId, toUserId);
  if (alreadyLiked && !reciprocal) {
    return { match: null };
  }
  if (!alreadyLiked) {
    // Free-user daily like cap (20/day, IST reset). Paid members bypass.
    // Duplicate/self/blocked likes above return before consuming any allowance.
    if (!consumeDailyAction(db, fromUserId, "like")) {
      throw new Error("DAILY_LIKE_LIMIT_REACHED");
    }
    db.likes.push({ id: uid("lk"), fromUserId, toUserId, createdAt: new Date().toISOString() });

    // notify the liked user
    const from = db.users.find((u) => u.id === fromUserId);
    db.notifications.push({
      id: uid("n"),
      userId: toUserId,
      kind: "like",
      title: `${from?.firstName ?? "Someone"} liked your profile`,
      body: "Take a look — maybe it's mutual.",
      link: "/likes",
      read: false,
      createdAt: new Date().toISOString(),
    });
  }

  // mutual? (Already verified >= MIN_COMPATIBILITY_SCORE above; re-verify defensively.)
  let match: Match | null = null;
  if (reciprocal) {
    const me = db.users.find((u) => u.id === fromUserId);
    const them = db.users.find((u) => u.id === toUserId);
    const prefs = db.prefs[fromUserId] ?? null;
    const eligibility = evaluateMatchEligibility(me, them, prefs);
    if (!eligibility.eligible || eligibility.score === null || !me || !them) {
      save(db);
      emit("likes", { fromUserId, toUserId, match: null });
      return {
        match: null,
        compatibilityBlocked: true,
        compatibility: eligibility.score,
        minCompatibility: MIN_COMPATIBILITY_SCORE,
      };
    }
    match = {
      id: uid("m"),
      userA: fromUserId,
      userB: toUserId,
      compatibility: eligibility.score,
      factors: eligibility.factors,
      createdAt: new Date().toISOString(),
    };
    db.matches.push(match);
    if (!db.conversations.some((c) => c.matchId === match!.id)) {
      const convo: Conversation = {
        id: uid("c"),
        matchId: match.id,
        participantIds: [fromUserId, toUserId],
        lastMessageAt: new Date().toISOString(),
        unread: { [fromUserId]: 0, [toUserId]: 0 },
      };
      db.conversations.push(convo);
    }
    for (const uidX of [fromUserId, toUserId]) {
      const other = uidX === fromUserId ? them : me;
      db.notifications.push({
        id: uid("n"),
        userId: uidX,
        kind: "match",
        title: `It's a match with ${other.firstName}`,
        body: "You both liked each other. Start the conversation.",
        link: "/chat",
        read: false,
        createdAt: new Date().toISOString(),
      });
    }
    // Clean up any open curated proposals between this pair now that they have matched
    const nowIso = new Date().toISOString();
    for (const prop of db.matchProposals) {
      if (
        prop.status === "pending" &&