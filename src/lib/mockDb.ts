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
  UserVoucher,
  VoucherOtpChallengeResponse,
  VoucherOtpStatusRecord,
  VoucherSettings,
  RevokeComplimentaryPassResult,
} from "./types";
import { DEMO_PROFILES, SEED_CAFES, SEED_EXPERIENCES } from "../data/seed";
import { sanitizeRealLocation } from "../data/worldLocations";
import { isExpiryActive, isValidPlanId, resolveActivePlanId } from "./membershipTier";
import {
  buildDateInvitationAllowance,
  computeBillingPeriodWindow,
  derivePublicMemberCode,
  selectActiveAuthoritativeSubscription,
  SIGNATURE_MONTHLY_DATE_INVITATION_LIMIT,
} from "./subscriptionPlans";
import {
  computeCompatibility,
  evaluateMatchEligibility,
  MIN_COMPATIBILITY_SCORE,
} from "./compat";
import { enrichCafeWithVerifiedResearch, isDemoCafe, DEMO_CAFE_IDS, sanitizeCafeList } from "./cafeFilter";
import {
  DEFAULT_EXCLUDED_VOUCHER_CITIES,
  generateUnbiasedCode,
  isMemberEligibleForOutsideDelhiVoucher,
} from "./voucherPolicy";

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
  voucherSettings: VoucherSettings;
  userVouchers: UserVoucher[];
  voucherOtpChallenges: Array<VoucherOtpStatusRecord & { otpCode: string }>;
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

function defaultPrefs(city: string): MatchPreferences {
  return {
    ageMin: 22,
    ageMax: 35,
    interestedIn: "everyone",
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
    voucherSettings: {
      enabled: false,
      voucherValueInr: null,
      maxClaimsPerUser: 1,
      maxTotalVouchers: null,
      expiryDays: 30,
      excludedCities: [...DEFAULT_EXCLUDED_VOUCHER_CITIES],
      ncrPolicyNote:
        "Excludes NCT of Delhi (Delhi, New Delhi). Delhi-NCR cities (Noida, Gurugram, Faridabad, Ghaziabad) are treated as outside-Delhi unless explicitly added to excluded cities.",
      usageRules:
        "Limited-value, non-cash-withdrawable Datevra credit. Single-use only. Valid for eligible members registered outside Delhi after OTP verification.",
    },
    userVouchers: [],
    voucherOtpChallenges: [],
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
        if (!parsed.voucherSettings) {
          parsed.voucherSettings = {
            enabled: false,
            voucherValueInr: null,
            maxClaimsPerUser: 1,
            maxTotalVouchers: null,
            expiryDays: 30,
            excludedCities: [...DEFAULT_EXCLUDED_VOUCHER_CITIES],
            ncrPolicyNote:
              "Excludes NCT of Delhi (Delhi, New Delhi). Delhi-NCR cities are treated as outside-Delhi unless explicitly added to excluded cities.",
            usageRules:
              "Limited-value, non-cash-withdrawable Datevra credit. Single-use only.",
          };
        }
        if (!Array.isArray(parsed.userVouchers)) parsed.userVouchers = [];
        if (!Array.isArray(parsed.voucherOtpChallenges)) parsed.voucherOtpChallenges = [];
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
  db.prefs[user.id] = defaultPrefs(realCity);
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
    db.prefs[userId] = defaultPrefs(u?.city ?? "Mumbai");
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
  if (reciprocal) {
    const me = db.users.find((u) => u.id === fromUserId);
    const them = db.users.find((u) => u.id === toUserId);
    const prefs = db.prefs[fromUserId] ?? null;
    const eligibility = evaluateMatchEligibility(me, them, prefs);
    if (!eligibility.eligible) {
      return {
        match: null,
        compatibilityBlocked: true,
        compatibility: eligibility.score,
        minCompatibility: MIN_COMPATIBILITY_SCORE,
      };
    }
  }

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
        ((prop.userAId === fromUserId && prop.userBId === toUserId) ||
          (prop.userAId === toUserId && prop.userBId === fromUserId))
      ) {
        prop.status = "declined";
        prop.respondedAt = nowIso;
      }
    }
  }
  save(db);
  if (match) {
    evaluateInitialAutoDateOffers();
  }
  emit("likes", { fromUserId, toUserId, match });
  return { match };
}

export function sendPass(from: string, to: string) {
  const db = load();
  if (!db.passes.some((p) => p.from === from && p.to === to)) {
    db.passes.push({ from, to });
    save(db);
  }
}

export function likesReceived(userId: string): Like[] {
  return load().likes.filter((l) => l.toUserId === userId);
}

export function likesSent(userId: string): Like[] {
  return load().likes.filter((l) => l.fromUserId === userId);
}

export function matchesFor(userId: string): Match[] {
  return load().matches.filter((m) => m.userA === userId || m.userB === userId);
}

export function allMatches(): Match[] {
  return [...load().matches].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function unmatch(matchId: string, byUserId: string) {
  const db = load();
  const m = db.matches.find((x) => x.id === matchId);
  if (!m) return;
  db.matches = db.matches.filter((x) => x.id !== matchId);
  const convoIds = db.conversations.filter((c) => c.matchId === matchId).map((c) => c.id);
  db.conversations = db.conversations.filter((c) => c.matchId !== matchId);
  db.messages = db.messages.filter((msg) => !convoIds.includes(msg.conversationId));
  db.likes = db.likes.filter(
    (l) =>
      !(
        (l.fromUserId === m.userA && l.toUserId === m.userB) ||
        (l.fromUserId === m.userB && l.toUserId === m.userA)
      ),
  );
  const other = m.userA === byUserId ? m.userB : m.userA;
  db.notifications.push({
    id: uid("n"),
    userId: other,
    kind: "system",
    title: "A match ended",
    body: "A conversation was closed. Wishing you better connections ahead.",
    read: false,
    createdAt: new Date().toISOString(),
  });
  save(db);
  emit("matches", { matchId });
}

/* ---------------- saved / blocks / reports ---------------- */

export function saveProfile(userId: string, profileId: string) {
  const db = load();
  if (!db.savedProfiles.some((s) => s.userId === userId && s.profileId === profileId)) {
    db.savedProfiles.push({ userId, profileId });
    save(db);
  }
}
export function unsaveProfile(userId: string, profileId: string) {
  const db = load();
  db.savedProfiles = db.savedProfiles.filter((s) => !(s.userId === userId && s.profileId === profileId));
  save(db);
}
export function savedProfiles(userId: string): string[] {
  return load().savedProfiles.filter((s) => s.userId === userId).map((s) => s.profileId);
}

export function blockUser(blockerId: string, blockedId: string) {
  const db = load();
  if (!db.blocks.some((b) => b.blockerId === blockerId && b.blockedId === blockedId)) {
    db.blocks.push({ blockerId, blockedId, createdAt: new Date().toISOString() });
  }
  // remove any match between them
  const m = db.matches.find(
    (x) =>
      (x.userA === blockerId && x.userB === blockedId) ||
      (x.userA === blockedId && x.userB === blockerId),
  );
  save(db);
  if (m) unmatch(m.id, blockerId);
  else emit("blocks", { blockerId, blockedId });
}
export function unblockUser(blockerId: string, blockedId: string) {
  const db = load();
  db.blocks = db.blocks.filter((b) => !(b.blockerId === blockerId && b.blockedId === blockedId));
  save(db);
}
export function blockedBy(userId: string): Block[] {
  return load().blocks.filter((b) => b.blockerId === userId);
}
export function isBlocked(a: string, b: string): boolean {
  const db = load();
  return db.blocks.some(
    (x) => (x.blockerId === a && x.blockedId === b) || (x.blockerId === b && x.blockedId === a),
  );
}

export function fileReport(report: Omit<Report, "id" | "status" | "createdAt">) {
  const db = load();
  const r: Report = { ...report, id: uid("r"), status: "open", createdAt: new Date().toISOString() };
  db.reports.push(r);
  db.notifications.push({
    id: uid("n"),
    userId: "admin-1",
    kind: "safety",
    title: "New report filed",
    body: `${report.reason} — review needed.`,
    link: "/admin/reports",
    read: false,
    createdAt: new Date().toISOString(),
  });
  save(db);
  return r;
}
export function listReports(): Report[] {
  return load().reports;
}
export function setReportStatus(id: string, status: Report["status"], actorId?: string): void {
  const cleanActor = actorId ? actorId.trim() : "";
  if (!cleanActor) {
    throw new Error("NOT_AUTHENTICATED: Authentication required.");
  }
  if (!["open", "reviewing", "resolved", "dismissed"].includes(status)) {
    throw new Error(`Invalid report status: ${status}. Must be open, reviewing, resolved, or dismissed.`);
  }
  const db = load();
  const r = db.reports.find((x) => x.id === id);
  if (!r) {
    throw new Error(`Report not found: ${id}`);
  }
  r.status = status;
  save(db);
  emit("reports");
  logActivity(cleanActor, "report.status", `Report ${id} status → ${status}`);
}

/* ---------------- chat ---------------- */

export function conversationsFor(userId: string): Conversation[] {
  return load()
    .conversations.filter((c) => c.participantIds.includes(userId))
    .sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
}

export function messagesFor(conversationId: string): Message[] {
  return load()
    .messages.filter((m) => m.conversationId === conversationId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function sendMessage(conversationId: string, senderId: string, text: string): Message | null {
  const clean = text.trim();
  if (!clean) return null;
  const db = load();
  const convo = db.conversations.find((c) => c.id === conversationId);
  if (!convo || !convo.participantIds.includes(senderId)) return null;
  const other = convo.participantIds.find((p) => p !== senderId)!;
  if (isBlocked(senderId, other)) return null;
  const msg: Message = {
    id: uid("msg"),
    conversationId,
    senderId,
    text: clean.slice(0, 2000),
    createdAt: new Date().toISOString(),
    delivered: true,
    read: false,
  };
  db.messages.push(msg);
  convo.lastMessageAt = msg.createdAt;
  convo.unread[other] = (convo.unread[other] ?? 0) + 1;
  const sender = db.users.find((u) => u.id === senderId);
  db.notifications.push({
    id: uid("n"),
    userId: other,
    kind: "message",
    title: `New message from ${sender?.firstName ?? "your match"}`,
    body: clean.slice(0, 80),
    link: "/chat",
    read: false,
    createdAt: new Date().toISOString(),
  });
  save(db);
  emit(`msg:${conversationId}`, msg);
  emit("conversations", { conversationId });
  return msg;
}

export function markConversationRead(conversationId: string, userId: string) {
  const db = load();
  const convo = db.conversations.find((c) => c.id === conversationId);
  if (!convo) return;
  convo.unread[userId] = 0;
  db.messages.forEach((m) => {
    if (m.conversationId === conversationId && m.senderId !== userId) m.read = true;
  });
  save(db);
  emit(`msg:${conversationId}`, { __read: true, userId });
}

/* typing indicators (demo realtime) */
const typingState = new Map<string, Set<string>>();
export function setTyping(conversationId: string, userId: string, isTyping: boolean) {
  if (!typingState.has(conversationId)) typingState.set(conversationId, new Set());
  const s = typingState.get(conversationId)!;
  if (isTyping) s.add(userId);
  else s.delete(userId);
  emit(`typing:${conversationId}`, { userId, isTyping });
}
export function onTyping(conversationId: string, fn: (userId: string, isTyping: boolean) => void) {
  return onEvent(`typing:${conversationId}`, (p) => {
    const x = p as { userId: string; isTyping: boolean };
    fn(x.userId, x.isTyping);
  });
}
export function onMessage(conversationId: string, fn: (m: Message) => void) {
  return onEvent(`msg:${conversationId}`, (p) => {
    const m = p as Message;
    if (m && m.id && !("__read" in (p as object))) fn(m);
  });
}

/* ---------------- notifications ---------------- */

export function notificationsFor(userId: string): AppNotification[] {
  return load()
    .notifications.filter((n) => n.userId === userId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
export function unreadCount(userId: string): number {
  return notificationsFor(userId).filter((n) => !n.read).length;
}
export function markNotificationRead(id: string) {
  const db = load();
  const n = db.notifications.find((x) => x.id === id);
  if (n) {
    n.read = true;
    save(db);
    emit("notifications", { id });
  }
}
export function markAllNotificationsRead(userId: string) {
  const db = load();
  db.notifications.forEach((n) => {
    if (n.userId === userId) n.read = true;
  });
  save(db);
  emit("notifications", { userId });
}
export function pushNotification(n: Omit<AppNotification, "id" | "createdAt" | "read">) {
  const db = load();
  db.notifications.push({ ...n, id: uid("n"), read: false, createdAt: new Date().toISOString() });
  save(db);
  emit("notifications", n);
}

/* ---------------- experiences & applications ---------------- */

export function listExperiences() {
  return SEED_EXPERIENCES;
}
export function getExperience(id: string) {
  return SEED_EXPERIENCES.find((e) => e.id === id);
}

export function applyForExperience(input: {
  userId: string;
  experienceId: string;
  slotDate: string;
  slotTime: string;
  note: string;
}): DateApplication {
  const db = load();
  const app: DateApplication = {
    id: uid("ap"),
    userId: input.userId,
    experienceId: input.experienceId,
    slotDate: input.slotDate,
    slotTime: input.slotTime,
    note: input.note.slice(0, 500),
    status: "submitted",
    createdAt: new Date().toISOString(),
    decidedAt: null,
    adminNote: null,
  };
  db.applications.push(app);
  db.notifications.push({
    id: uid("n"),
    userId: "admin-1",
    kind: "experience",
    title: "New experience application",
    body: "An application needs review.",
    link: "/admin/applications",
    read: false,
    createdAt: new Date().toISOString(),
  });
  save(db);
  return app;
}

export function applicationsFor(userId: string): DateApplication[] {
  return load()
    .applications.filter((a) => a.userId === userId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
export function allApplications(): DateApplication[] {
  return load().applications.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
export function setApplicationStatus(
  id: string,
  status: DateApplication["status"],
  adminNote: string | null,
  actorId: string,
) {
  const db = load();
  const a = db.applications.find((x) => x.id === id);
  if (!a) return;
  a.status = status;
  a.decidedAt = new Date().toISOString();
  a.adminNote = adminNote;
  const exp = SEED_EXPERIENCES.find((e) => e.id === a.experienceId);
  db.notifications.push({
    id: uid("n"),
    userId: a.userId,
    kind: "experience",
    title: `Application ${status.replace("_", " ")}`,
    body: exp ? `${exp.title} — ${a.slotDate} at ${a.slotTime}` : "Your curated experience application was updated.",
    link: "/experiences",
    read: false,
    createdAt: new Date().toISOString(),
  });
  logActivity(actorId, "application.status", `Application ${id} → ${status}`);
  save(db);
}
export function cancelApplication(id: string, userId: string) {
  const db = load();
  const a = db.applications.find((x) => x.id === id && x.userId === userId);
  if (a && ["submitted", "under_review", "eligible"].includes(a.status)) {
    a.status = "cancelled";
    save(db);
  }
}

/* ---------------- bookings ---------------- */

export function bookingsFor(userId: string): DateBooking[] {
  return load()
    .bookings.filter((b) => b.userId === userId || b.partnerId === userId)
    .sort((a, b) => b.date.localeCompare(a.date));
}
export function allBookings(): DateBooking[] {
  return load().bookings.sort((a, b) => b.date.localeCompare(a.date));
}
export function createBooking(input: Omit<DateBooking, "id" | "createdAt">, actorId: string): DateBooking {
  const db = load();
  const adminUser = db.users.find((u) => u.id === actorId);
  if (!actorId || (actorId !== "admin-1" && !adminUser?.isAdmin)) {
    throw new Error("PERMISSION_DENIED: Administrator privileges required.");
  }
  if (!input.userId) {
    throw new Error("INVALID_USER: Primary member is required.");
  }
  if (input.partnerId && input.partnerId === input.userId) {
    throw new Error("INVALID_PAIR: Booking participants must be two distinct members.");
  }
  if (!input.experienceId || !input.experienceId.trim()) {
    throw new Error("EXPERIENCE_REQUIRED: A valid curated experience is required.");
  }
  validateScheduleInMockDb(input.date, input.time);
  if (typeof input.amount !== "number" || !Number.isFinite(input.amount) || input.amount < 0) {
    throw new Error("INVALID_AMOUNT: Booking amount must be zero or greater.");
  }
  if (!db.users.some((u) => u.id === input.userId)) {
    throw new Error("PROFILE_NOT_FOUND: Selected member does not exist.");
  }
  if (input.partnerId) {
    if (!db.users.some((u) => u.id === input.partnerId)) {
      throw new Error("PROFILE_NOT_FOUND: Both booking participants must exist.");
    }
    if (isPairBlockedInDb(db, input.userId, input.partnerId)) {
      throw new Error("PAIR_BLOCKED: Cannot create a booking between blocked members.");
    }
    const existingActive = findActiveBookingForPairInDb(db, input.userId, input.partnerId);
    if (existingActive) {
      throw new Error(
        `ACTIVE_BOOKING_EXISTS: An active booking (${existingActive.id}) already exists for this pair.`,
      );
    }
  }
  if (!SEED_EXPERIENCES.some((e) => e.id === input.experienceId.trim())) {
    throw new Error("EXPERIENCE_NOT_FOUND: Selected experience does not exist.");
  }
  if (input.cafeId && !db.cafes.some((c) => c.id === input.cafeId)) {
    throw new Error("CAFE_NOT_FOUND: Selected café does not exist.");
  }
  const cafe = input.cafeId ? db.cafes.find((c) => c.id === input.cafeId) : undefined;
  const venue = input.venue.trim() || (cafe ? `${cafe.name}, ${cafe.city}` : "Curated Venue");
  const normalizedStatus: DateBooking["status"] =
    input.status === "upcoming" || (input.status as string) === "confirmed" || (input.status as string) === "pending"
      ? "upcoming"
      : (() => {
          throw new Error("INVALID_STATUS: New bookings must start in pending, confirmed, or upcoming status.");
        })();

  const b: DateBooking = {
    ...input,
    experienceId: input.experienceId.trim(),
    date: input.date.trim(),
    time: input.time.trim(),
    venue,
    status: normalizedStatus,
    id: uid("bk"),
    createdAt: new Date().toISOString(),
  };
  db.bookings.push(b);
  for (const uidX of [b.userId, b.partnerId].filter(Boolean) as string[]) {
    db.notifications.push({
      id: uid("n"),
      userId: uidX,
      kind: "booking",
      title: "Your date is confirmed",
      body: `${b.venue} — ${b.date} at ${b.time}`,
      link: "/bookings",
      read: false,
      createdAt: new Date().toISOString(),
    });
  }
  logActivity(actorId, "booking.create", `Booking ${b.id} at ${b.venue} on ${b.date}`);
  save(db);
  emit("bookings");
  return b;
}
export function setBookingStatus(id: string, status: DateBooking["status"], actorId: string) {
  const db = load();
  const adminUser = db.users.find((u) => u.id === actorId);
  if (!actorId || (actorId !== "admin-1" && !adminUser?.isAdmin)) {
    throw new Error("PERMISSION_DENIED: Administrator privileges required.");
  }
  const b = db.bookings.find((x) => x.id === id);
  if (!b) {
    throw new Error("BOOKING_NOT_FOUND: Booking not found.");
  }
  if (!(["upcoming", "completed", "cancelled"] as string[]).includes(status)) {
    throw new Error(`INVALID_STATUS: Unsupported booking status "${status}".`);
  }
  if (b.status === status) return;
  if ((b.status === "completed" || b.status === "cancelled") && status === "upcoming") {
    throw new Error(`INVALID_STATUS_TRANSITION: Cannot transition a ${b.status} booking to ${status}.`);
  }
  b.status = status;
  if (status === "cancelled") {
    for (const uidX of [b.userId, b.partnerId].filter(Boolean) as string[]) {
      db.notifications.push({
        id: uid("n"),
        userId: uidX,
        kind: "booking",
        title: "Booking cancelled",
        body: `Your booking at ${b.venue} on ${b.date} at ${b.time} has been cancelled.`,
        link: "/bookings",
        read: false,
        createdAt: new Date().toISOString(),
      });
    }
  }
  logActivity(actorId, "booking.status", `Booking ${id} → ${status}`);
  save(db);
  emit("bookings");
}

/* ---------------- cafes ---------------- */

export function listCafes(): Cafe[] {
  return sanitizeCafeList(load().cafes);
}
export function getCafe(id: string): Cafe | undefined {
  if (DEMO_CAFE_IDS.has(id)) return undefined;
  const cafe = sanitizeCafeList(load().cafes).find((c) => c.id === id);
  if (!cafe || isDemoCafe(cafe)) return undefined;
  return enrichCafeWithVerifiedResearch(cafe);
}
export function upsertCafe(cafe: Cafe, actorId: string) {
  const db = load();
  const i = db.cafes.findIndex((c) => c.id === cafe.id);
  if (i >= 0) {
    db.cafes[i] = cafe;
    logActivity(actorId, "cafe.update", `Updated café ${cafe.name}`);
  } else {
    db.cafes.push(cafe);
    logActivity(actorId, "cafe.create", `Added café ${cafe.name}`);
  }
  save(db);
}
export function saveCafe(userId: string, cafeId: string) {
  const db = load();
  if (!db.savedCafes.some((s) => s.userId === userId && s.cafeId === cafeId)) {
    db.savedCafes.push({ userId, cafeId });
    save(db);
  }
}
export function unsaveCafe(userId: string, cafeId: string) {
  const db = load();
  db.savedCafes = db.savedCafes.filter((s) => !(s.userId === userId && s.cafeId === cafeId));
  save(db);
}
export function savedCafeIds(userId: string): string[] {
  return load().savedCafes.filter((s) => s.userId === userId).map((s) => s.cafeId);
}
export function isCafeSaved(userId: string, cafeId: string): boolean {
  return savedCafeIds(userId).includes(cafeId);
}

/* ---------------- complimentary passes ---------------- */

function passCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "DVR-";
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

export function listComplimentaryPasses(): ComplimentaryPass[] {
  return load().complimentaryPasses;
}

export function myComplimentaryPasses(userId: string): ComplimentaryPass[] {
  return load().complimentaryPasses.filter((p) => p.issuedToUserId === userId);
}

export function createComplimentaryPass(
  input: { cafeId: string; issuedToUserId?: string | null; note?: string | null; expiresAt?: string | null },
  adminId: string
): ComplimentaryPass {
  const db = load();
  const cafe = db.cafes.find((c) => c.id === input.cafeId);
  const user = input.issuedToUserId ? db.users.find((p) => p.id === input.issuedToUserId) : null;
  const pass: ComplimentaryPass = {
    id: `cp-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`,
    code: passCode(),
    cafeId: input.cafeId,
    cafeName: cafe?.name ?? "Unknown cafe",
    issuedToUserId: input.issuedToUserId ?? null,
    issuedToName: user?.firstName ?? null,
    issuedByAdminId: adminId,
    status: "active",
    note: input.note ?? null,
    expiresAt: input.expiresAt ?? null,
    redeemedAt: null,
    createdAt: new Date().toISOString(),
  };
  db.complimentaryPasses.unshift(pass);
  logActivity(adminId, "pass.create", `Complimentary pass ${pass.code} created for ${pass.issuedToName || "guest"}`);
  save(db);
  emit("passes");
  return pass;
}

export function redeemComplimentaryPass(code: string, userId: string): ComplimentaryPass {
  const db = load();
  const pass = db.complimentaryPasses.find((p) => p.code === code.toUpperCase().trim());
  if (!pass) throw new Error("Invalid pass code.");
  if (pass.status !== "active") throw new Error(`This pass is ${pass.status}.`);
  if (pass.issuedToUserId && pass.issuedToUserId !== userId) throw new Error("This pass was issued to another member.");
  if (pass.expiresAt && new Date(pass.expiresAt) < new Date()) {
    pass.status = "expired";
    save(db);
    throw new Error("This pass has expired.");
  }
  pass.status = "redeemed";
  pass.redeemedAt = new Date().toISOString();
  if (!pass.issuedToUserId) {
    pass.issuedToUserId = userId;
    const user = db.users.find((p) => p.id === userId);
    pass.issuedToName = user?.firstName ?? null;
  }
  save(db);
  emit("passes");
  return pass;
}

export function revokeComplimentaryPass(
  id: string,
  adminId: string,
  reason?: string | null,
): RevokeComplimentaryPassResult {
  const db = load();
  const pass = db.complimentaryPasses.find((p) => p.id === id);
  if (!pass) {
    throw new Error("Café pass not found.");
  }
  if (pass.status !== "active") {
    throw new Error(`This pass is no longer active (current status: ${pass.status}).`);
  }
  const trimmed = reason?.trim();
  if (trimmed) {
    pass.note = pass.note ? `${pass.note} | Revoked: ${trimmed}` : `Revoked: ${trimmed}`;
  }
  pass.status = "revoked";

  const detail = trimmed
    ? `Complimentary pass ${pass.code} (${pass.id}) revoked: ${trimmed}`
    : `Complimentary pass ${pass.code} (${pass.id}) revoked`;

  logActivity(adminId, "pass.revoke", detail);
  save(db);
  emit("passes");
  return { success: true, code: pass.code };
}

/* ---------------- membership passes (mock adapter) ---------------- */

function membershipPassCode(): string {
  const chars = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  const chunk = () => Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
  return `MEM-${chunk()}-${chunk()}-${chunk()}`;
}

export function listMembershipPasses(): MembershipPass[] {
  const db = load();
  const now = new Date();
  let changed = false;
  // Mark expired passes dynamically
  for (const p of db.membershipPasses) {
    if (p.status === "active" && p.expiresAt && new Date(p.expiresAt) <= now) {
      p.status = "expired";
      changed = true;
    }
  }
  if (changed) save(db);
  return [...db.membershipPasses].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function createMembershipPass(
  input: CreateMembershipPassInput,
  adminId: string,
): MembershipPass {
  const db = load();
  if (input.durationDays <= 0) throw new Error("Duration must be a positive integer.");
  if (!["connect", "plus", "elite"].includes(input.planId)) {
    throw new Error("Invalid plan ID. Must be connect, plus, or elite.");
  }
  if (input.expiresAt && new Date(input.expiresAt) <= new Date()) {
    throw new Error("Expiration must be in the future.");
  }

  const assignedUser = input.issuedToUserId ? db.users.find((u) => u.id === input.issuedToUserId) : null;
  const now = new Date().toISOString();

  const pass: MembershipPass = {
    id: `mp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    code: membershipPassCode(),
    planId: input.planId,
    durationDays: input.durationDays,
    status: "active",
    issuedByAdminId: adminId,
    issuedToUserId: input.issuedToUserId ?? null,
    issuedToEmail: assignedUser?.email ?? null,
    issuedToName: assignedUser?.firstName ?? null,
    note: input.note ? input.note.trim() : null,
    expiresAt: input.expiresAt ?? null,
    redeemedAt: null,
    revokedAt: null,
    revocationReason: null,
    createdAt: now,
    updatedAt: now,
  };

  db.membershipPasses.unshift(pass);
  logActivity(adminId, "membership_pass.create", `[Preview Mode] Created ${pass.planId} pass ${pass.code} (${pass.durationDays}d)`);
  save(db);
  emit("membership_passes");
  return pass;
}

export function revokeMembershipPass(
  passId: string,
  reason: string | null,
  adminId: string,
): MembershipPass {
  const db = load();
  const pass = db.membershipPasses.find((p) => p.id === passId);
  if (!pass) throw new Error("Membership pass not found.");
  if (pass.status !== "active") {
    throw new Error(`Only active passes can be revoked (current status: ${pass.status}).`);
  }

  const now = new Date().toISOString();
  pass.status = "revoked";
  pass.revokedAt = now;
  pass.revocationReason = reason ? reason.trim() : null;
  pass.updatedAt = now;

  logActivity(adminId, "membership_pass.revoke", `[Preview Mode] Revoked pass ${pass.code}: ${pass.revocationReason || "No reason given"}`);
  save(db);
  emit("membership_passes");
  return pass;
}

export function redeemMembershipPass(
  code: string,
  userId?: string,
): RedeemMembershipPassResult {
  const cleanCode = (code || "").trim().toUpperCase();
  if (!cleanCode) {
    return {
      success: false,
      error: "MISSING_CODE",
      message: "Pass code is required.",
    };
  }

  const targetUserId = userId || "you-1";
  const db = load();
  const now = new Date();

  // 1. Pass existence and validity checks
  const pass = db.membershipPasses.find((p) => p.code === cleanCode);
  if (!pass) {
    return {
      success: false,
      error: "INVALID_CODE",
      message: "Invalid membership pass code.",
    };
  }

  if (pass.status === "redeemed") {
    return {
      success: false,
      error: "ALREADY_REDEEMED",
      message: "This membership pass has already been redeemed.",
    };
  }

  if (pass.status === "revoked") {
    return {
      success: false,
      error: "PASS_REVOKED",
      message: "This membership pass has been revoked.",
    };
  }

  if (pass.status === "expired" || (pass.expiresAt && new Date(pass.expiresAt) <= now)) {
    pass.status = "expired";
    save(db);
    return {
      success: false,
      error: "PASS_EXPIRED",
      message: "This membership pass has expired.",
    };
  }

  if (pass.issuedToUserId && pass.issuedToUserId !== targetUserId) {
    return {
      success: false,
      error: "NOT_ASSIGNED_TO_CALLER",
      message: "This membership pass was issued to a different account.",
    };
  }

  // 2. Active Subscription & Downgrade / Lifetime Protection
  const tierWeight: Record<PlanId, number> = { connect: 1, plus: 2, elite: 3 };
  const userActiveSubs = db.subscriptions.filter(
    (s) =>
      s.userId === targetUserId &&
      s.status === "active" &&
      (s.expiresAt == null || new Date(s.expiresAt) > now),
  );

  userActiveSubs.sort((a, b) => {
    const wA = tierWeight[a.planId] ?? 1;
    const wB = tierWeight[b.planId] ?? 1;
    if (wB !== wA) return wB - wA;
    if (a.expiresAt == null) return -1;
    if (b.expiresAt == null) return 1;
    return b.expiresAt.localeCompare(a.expiresAt);
  });

  const currentSub = userActiveSubs[0];
  const passWeight = tierWeight[pass.planId] ?? 1;

  if (currentSub) {
    const subWeight = tierWeight[currentSub.planId] ?? 1;

    // LIFETIME PROTECTION: Never replace an active lifetime membership
    if (currentSub.expiresAt == null) {
      return {
        success: false,
        error: "LIFETIME_ACTIVE",
        message: `You currently hold an active lifetime ${currentSub.planId} membership. Passes cannot be applied to lifetime memberships.`,
      };
    }

    // DOWNGRADE PROTECTION: Prevent lower-tier pass from replacing higher-tier plan
    if (passWeight < subWeight) {
      return {
        success: false,
        error: "DOWNGRADE_NOT_PERMITTED",
        message: `You currently have an active higher-tier membership (${currentSub.planId}). You cannot apply a lower-tier pass while it is active.`,
      };
    }
  }

  // 3. Expiration Calculation
  let newExpiresAt: Date;
  if (currentSub && currentSub.planId === pass.planId && currentSub.expiresAt) {
    // Same-tier extension appends duration to current expiration
    newExpiresAt = new Date(new Date(currentSub.expiresAt).getTime() + pass.durationDays * 86400000);
  } else {
    // Tier upgrade or fresh start begins from now
    newExpiresAt = new Date(now.getTime() + pass.durationDays * 86400000);
  }

  // 4. Invariant: Expire pre-existing active subscriptions before inserting new one
  db.subscriptions.forEach((s) => {
    if (s.userId === targetUserId && s.status === "active") {
      s.status = "expired";
    }
  });

  // 5. Mark pass as redeemed
  pass.status = "redeemed";
  pass.redeemedAt = now.toISOString();
  pass.issuedToUserId = pass.issuedToUserId || targetUserId;

  // 6. Record ₹0 verified payment record for accounting & ledger parity
  const paymentId = uid("pay");
  const payment: Payment = {
    id: paymentId,
    userId: targetUserId,
    kind: "membership",
    amount: 0,
    planId: pass.planId,
    status: "verified",
    razorpayOrderId: `pass_ord_${pass.code}`,
    razorpayPaymentId: `pass_pay_${Date.now().toString(36)}`,
    method: "membership_pass",
    createdAt: now.toISOString(),
  };
  db.payments.push(payment);

  // 7. Insert the single new active subscription
  const subId = uid("sub");
  const sub: Subscription = {
    id: subId,
    userId: targetUserId,
    planId: pass.planId,
    paymentId,
    status: "active",
    startedAt: now.toISOString(),
    expiresAt: newExpiresAt.toISOString(),
    autoRenew: false,
  };
  db.subscriptions.push(sub);

  // 8. Reconcile user profile plan and planExpiresAt
  const user = db.users.find((u) => u.id === targetUserId);
  if (user) {
    user.plan = pass.planId;
    user.planExpiresAt = newExpiresAt.toISOString();
  }

  // 9. Send in-app notification
  db.notifications.push({
    id: uid("n"),
    userId: targetUserId,
    kind: "membership",
    title: "Membership pass activated",
    body: `Your ${pass.planId} membership has been activated for ${pass.durationDays} days.`,
    link: "/membership",
    read: false,
    createdAt: now.toISOString(),
  });

  // 10. Audit logging
  logActivity(
    targetUserId,
    "membership_pass.redeem",
    `Redeemed pass ${pass.code} for plan ${pass.planId} (${pass.durationDays} days)`,
  );

  save(db);
  emit("membership_passes");
  emit("payments", payment);
  emit("subscriptions");
  emit("profiles");

  return {
    success: true,
    code: pass.code,
    planId: pass.planId,
    durationDays: pass.durationDays,
    expiresAt: newExpiresAt.toISOString(),
    paymentId,
    subscriptionId: subId,
  };
}

/* ---------------- curated match proposals ---------------- */

export function listMatchProposals(): MatchProposal[] {
  return load().matchProposals;
}

export function myMatchProposals(userId: string): MatchProposal[] {
  return load().matchProposals.filter((p) => p.userAId === userId || p.userBId === userId);
}

export function createMatchProposal(
  userAId: string, userBId: string, message: string | null, adminId: string
): MatchProposal {
  const db = load();
  if (userAId === userBId) throw new Error("Cannot propose a match with the same person.");
  if (isBlocked(userAId, userBId)) {
    throw new Error("This introduction cannot be created because a blocking restriction exists.");
  }
  const userA = db.users.find((p) => p.id === userAId);
  const userB = db.users.find((p) => p.id === userBId);
  if (!userA || !userB) throw new Error("One or both members not found.");

  // Check if members already have a confirmed match (bidirectional)
  const alreadyMatched = db.matches.some(
    (m) =>
      (m.userA === userAId && m.userB === userBId) ||
      (m.userA === userBId && m.userB === userAId),
  );
  if (alreadyMatched) {
    throw new Error("These members are already matched.");
  }

  // Check if a pending proposal already exists between them (bidirectional)
  const proposalPending = db.matchProposals.some(
    (p) =>
      p.status === "pending" &&
      ((p.userAId === userAId && p.userBId === userBId) ||
        (p.userAId === userBId && p.userBId === userAId)),
  );
  if (proposalPending) {
    throw new Error("A proposal is already pending between these members.");
  }

  const proposal: MatchProposal = {
    id: `mp-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`,
    userAId, userBId,
    userAName: userA.firstName, userBName: userB.firstName,
    proposedByAdminId: adminId,
    message,
    status: "pending",
    userAResponse: null, userBResponse: null,
    createdAt: new Date().toISOString(),
    respondedAt: null,
  };
  db.matchProposals.unshift(proposal);
  // Notify both users
  for (const uid of [userAId, userBId]) {
    db.notifications.unshift({
      id: `n-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      userId: uid,
      kind: "match_proposal",
      title: "A curated match awaits",
      body: `Datevra's curators think you'd be wonderful together. Review and respond when ready.`,
      createdAt: new Date().toISOString(),
      read: false,
    });
  }
  logActivity(adminId, "proposal.create", `Match proposal ${userA.firstName} ↔ ${userB.firstName}`);
  save(db);
  emit("proposals");
  return proposal;
}

export function respondToMatchProposal(proposalId: string, userId: string, accept: boolean): MatchProposal {
  const db = load();
  const proposal = db.matchProposals.find((p) => p.id === proposalId);
  if (!proposal) throw new Error("Proposal not found.");
  if (proposal.status !== "pending") throw new Error("This proposal is no longer pending.");

  // If a block was added after proposal creation, abort and decline
  if (isBlocked(proposal.userAId, proposal.userBId)) {
    proposal.status = "declined";
    proposal.respondedAt = new Date().toISOString();
    save(db);
    emit("proposals");
    return proposal;
  }

  if (userId === proposal.userAId) proposal.userAResponse = accept;
  else if (userId === proposal.userBId) proposal.userBResponse = accept;
  else throw new Error("You are not part of this proposal.");

  if (!accept) {
    proposal.status = "declined";
    proposal.respondedAt = new Date().toISOString();
  } else if (proposal.userAResponse === true && proposal.userBResponse === true) {
    // Both accepted — create a mutual match
    proposal.status = "accepted";
    proposal.respondedAt = new Date().toISOString();
    const [a, b] = [proposal.userAId, proposal.userBId].sort();
    const exists = db.matches.some(
      (m) => (m.userA === a && m.userB === b) || (m.userA === b && m.userB === a)
    );
    if (!exists) {
      db.matches.unshift({
        id: `m-${Date.now().toString(36)}`,
        userA: a, userB: b,
        createdAt: new Date().toISOString(),
      } as never);
    }
    // Clean up any other pending proposals between this exact pair
    const nowIso = new Date().toISOString();
    for (const otherProp of db.matchProposals) {
      if (
        otherProp.status === "pending" &&
        otherProp.id !== proposal.id &&
        ((otherProp.userAId === a && otherProp.userBId === b) ||
          (otherProp.userAId === b && otherProp.userBId === a))
      ) {
        otherProp.status = "declined";
        otherProp.respondedAt = nowIso;
      }
    }
  }
  save(db);
  emit("proposals");
  return proposal;
}

/* ---------------- memberships & payments ---------------- */

export function activeSubscription(userId: string): Subscription | undefined {
  const db = load();
  const now = new Date().toISOString();
  // NULL expiresAt = lifetime membership → always active.
  return db.subscriptions.find(
    (s) => s.userId === userId && s.status === "active" && (s.expiresAt == null || s.expiresAt > now),
  );
}

export function subscriptionsFor(userId: string): Subscription[] {
  return load()
    .subscriptions.filter((s) => s.userId === userId)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export function allSubscriptions(): Subscription[] {
  const db = load();
  const now = new Date();
  let changed = false;

  for (const s of db.subscriptions) {
    if (s.status === "active" && s.expiresAt != null && new Date(s.expiresAt) <= now) {
      s.status = "expired";
      changed = true;
    }
  }
  if (changed) save(db);

  return [...db.subscriptions].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export function cancelSubscription(
  subscriptionId: string,
  actorId: string,
  reason?: string,
): void {
  const cleanActor = actorId ? actorId.trim() : "";
  if (!cleanActor) {
    throw new Error("NOT_AUTHENTICATED: Authentication required.");
  }

  const db = load();
  const sub = db.subscriptions.find((s) => s.id === subscriptionId);
  if (!sub) {
    throw new Error(`Subscription not found: ${subscriptionId}`);
  }

  if (sub.status !== "active") {
    throw new Error(`Only active subscriptions can be cancelled (current status: ${sub.status}).`);
  }

  sub.status = "cancelled";

  // Reconcile user profile: if member has no other active subscriptions, reset profile plan
  const now = new Date();
  const otherActive = db.subscriptions.find(
    (s) =>
      s.userId === sub.userId &&
      s.id !== sub.id &&
      s.status === "active" &&
      (s.expiresAt == null || new Date(s.expiresAt) > now),
  );

  if (!otherActive) {
    const user = db.users.find((u) => u.id === sub.userId);
    if (user) {
      user.plan = null;
      user.planExpiresAt = null;
    }
  }

  // Member notification
  db.notifications.push({
    id: uid("n"),
    userId: sub.userId,
    kind: "membership",
    title: "Subscription Cancelled",
    body: reason
      ? `Your subscription was cancelled: ${reason}`
      : "Your membership subscription has been cancelled by administration.",
    link: "/membership",
    read: false,
    createdAt: new Date().toISOString(),
  });

  // Audit logging
  logActivity(
    cleanActor,
    "subscription.cancel",
    `Cancelled subscription ${subscriptionId} for user ${sub.userId}${reason ? `: ${reason.trim()}` : ""}`,
  );

  save(db);
  emit("subscriptions");
  emit("profiles");
}

export function extendSubscription(
  subscriptionId: string,
  extensionDays: number,
  actorId: string,
  reason?: string,
): Subscription {
  const cleanActor = actorId ? actorId.trim() : "";
  if (!cleanActor) {
    throw new Error("NOT_AUTHENTICATED: Authentication required.");
  }

  if (!Number.isInteger(extensionDays) || extensionDays <= 0) {
    throw new Error("Extension duration must be a positive integer number of days.");
  }

  const db = load();
  const sub = db.subscriptions.find((s) => s.id === subscriptionId);
  if (!sub) {
    throw new Error(`Subscription not found: ${subscriptionId}`);
  }

  if (sub.status === "cancelled") {
    throw new Error("Cancelled subscriptions cannot be extended.");
  }

  if (sub.status === "pending") {
    throw new Error("Pending subscriptions cannot be extended before activation.");
  }

  if (sub.expiresAt == null) {
    throw new Error("Lifetime subscriptions do not have an expiration date to extend.");
  }

  const now = new Date();
  const currentExpiry = new Date(sub.expiresAt);
  const baseTime = currentExpiry > now ? currentExpiry : now;
  const newExpiry = new Date(baseTime.getTime() + extensionDays * 86400000);

  sub.expiresAt = newExpiry.toISOString();
  sub.status = "active";

  // Reconcile user profile plan and planExpiresAt
  const user = db.users.find((u) => u.id === sub.userId);
  if (user) {
    user.plan = sub.planId;
    user.planExpiresAt = sub.expiresAt;
  }

  // Member notification
  db.notifications.push({
    id: uid("n"),
    userId: sub.userId,
    kind: "membership",
    title: "Membership Extended",
    body: `Your ${sub.planId} membership has been extended by ${extensionDays} days.${reason ? ` (${reason})` : ""}`,
    link: "/membership",
    read: false,
    createdAt: new Date().toISOString(),
  });

  // Audit logging
  logActivity(
    cleanActor,
    "subscription.extend",
    `Extended subscription ${subscriptionId} by ${extensionDays} days for user ${sub.userId}${reason ? `: ${reason.trim()}` : ""}`,
  );

  save(db);
  emit("subscriptions");
  emit("profiles");
  return sub;
}

/**
 * Records a membership purchase. In demo/test mode the payment is created
 * as "pending" and must be verified — never reported as successful without
 * verification (mirrors the Razorpay verify step in production).
 */
export function purchaseMembership(
  userId: string,
  planId: PlanId,
  amount: number,
): Payment {
  const db = load();
  const payment: Payment = {
    id: uid("pay"),
    userId,
    kind: "membership",
    amount,
    planId,
    status: "pending",
    razorpayOrderId: `order_demo_${Date.now().toString(36)}`,
    razorpayPaymentId: null,
    method: "razorpay_test",
    createdAt: new Date().toISOString(),
  };
  db.payments.push(payment);
  save(db);
  return payment;
}

/** Simulates verified payment capture (stands in for Razorpay webhook verify). */
export function verifyPayment(paymentId: string, actorId: string): Payment | undefined {
  const cleanActor = actorId ? actorId.trim() : "";
  if (!cleanActor) {
    throw new Error("NOT_AUTHENTICATED: Authentication required.");
  }
  const db = load();
  const p = db.payments.find((x) => x.id === paymentId);
  if (!p) {
    throw new Error(`Payment not found: ${paymentId}`);
  }
  if (p.status !== "pending") return p;
  p.status = "verified";
  p.verifiedAt = new Date().toISOString();
  p.razorpayPaymentId = p.razorpayPaymentId || `pay_demo_${Date.now().toString(36)}`;
  if (p.kind === "membership" && p.planId) {
    // expire old, activate new
    db.subscriptions.forEach((s) => {
      if (s.userId === p.userId && s.status === "active") s.status = "expired";
    });
    const start = new Date();
    const end = new Date(start);
    end.setMonth(end.getMonth() + 1);
    db.subscriptions.push({
      id: uid("sub"),
      userId: p.userId,
      planId: p.planId,
      paymentId: p.id,
      status: "active",
      startedAt: start.toISOString(),
      expiresAt: end.toISOString(),
      autoRenew: true,
    });
    const u = db.users.find((x) => x.id === p.userId);
    if (u) {
      u.plan = p.planId;
      u.planExpiresAt = end.toISOString();
    }
    db.notifications.push({
      id: uid("n"),
      userId: p.userId,
      kind: "membership",
      title: "Membership activated",
      body: `Your ${p.planId} plan is now active. Enjoy priority matchmaking.`,
      link: "/membership",
      read: false,
      createdAt: new Date().toISOString(),
    });
  }
  logActivity(cleanActor, "payment.verify", `Verified payment ${paymentId} (₹${p.amount})`);
  save(db);
  emit("payments", p);
  emit("subscriptions");
  emit("profiles");
  return p;
}

export function recordCashPayment(
  userId: string,
  amount: number,
  note: string,
  actorId: string,
): Payment {
  const cleanActor = actorId ? actorId.trim() : "";
  if (!cleanActor) {
    throw new Error("NOT_AUTHENTICATED: Authentication required.");
  }
  const db = load();
  const p: Payment = {
    id: uid("pay"),
    userId,
    kind: "cash",
    amount,
    planId: null,
    status: "verified",
    razorpayOrderId: null,
    razorpayPaymentId: null,
    method: `cash — ${note}`.slice(0, 120),
    createdAt: new Date().toISOString(),
  };
  db.payments.push(p);
  logActivity(cleanActor, "payment.cash", `Recorded cash payment ₹${amount} for ${userId}: ${note}`);
  save(db);
  emit("payments", p);
  return p;
}

export function refundPayment(paymentId: string, actorId: string, reason?: string) {
  const cleanActor = actorId ? actorId.trim() : "";
  if (!cleanActor) {
    throw new Error("NOT_AUTHENTICATED: Authentication required.");
  }
  const db = load();
  const p = db.payments.find((x) => x.id === paymentId);
  if (!p) {
    throw new Error(`Payment not found: ${paymentId}`);
  }
  if (p.status === "refunded") {
    throw new Error(`ALREADY_REFUNDED: Payment ${paymentId} has already been refunded.`);
  }
  if (p.status !== "verified") {
    throw new Error(`INVALID_REFUND_STATUS: Only verified payments can be refunded (current: ${p.status}).`);
  }

  p.status = "refunded";
  let subRevoked = false;

  // Subscription entitlement reconciliation
  if (p.kind === "membership") {
    // Find the subscription linked to this payment
    const linkedSub = db.subscriptions
      .slice()
      .reverse()
      .find(
        (s) =>
          (s.paymentId === p.id || (s.userId === p.userId && s.planId === p.planId && s.status === "active")) &&
          s.userId === p.userId,
      );

    if (linkedSub && linkedSub.status === "active") {
      // Guard: Do not revoke if there is a newer verified membership payment
      const hasNewerVerifiedPayment = db.payments.some(
        (p2) =>
          p2.userId === p.userId &&
          p2.kind === "membership" &&
          p2.status === "verified" &&
          new Date(p2.createdAt).getTime() > new Date(p.createdAt).getTime(),
      );

      if (!hasNewerVerifiedPayment) {
        linkedSub.status = "cancelled";
        subRevoked = true;

        // Check if member has any other active subscription
        const now = new Date();
        const otherActiveSub = db.subscriptions.find(
          (s) =>
            s.userId === p.userId &&
            s.id !== linkedSub.id &&
            s.status === "active" &&
            (!s.expiresAt || new Date(s.expiresAt) > now),
        );

        const u = db.users.find((x) => x.id === p.userId);
        if (u) {
          if (otherActiveSub) {
            u.plan = otherActiveSub.planId;
            u.planExpiresAt = otherActiveSub.expiresAt;
          } else {
            u.plan = null;
            u.planExpiresAt = null;
          }
        }
      }
    }
  }

  // Member notification
  db.notifications.push({
    id: uid("n"),
    userId: p.userId,
    kind: "payment",
    title: "Payment Refunded",
    body: `Your payment of ₹${p.amount} has been recorded as refunded in the ledger.${
      subRevoked ? " Associated membership privileges have been revoked." : ""
    }`,
    link: "/membership",
    read: false,
    createdAt: new Date().toISOString(),
  });

  const detail = `Refunded payment ${paymentId} (₹${p.amount})${
    subRevoked ? " [membership subscription cancelled]" : ""
  }${reason ? ` — ${reason}` : ""}`;

  logActivity(cleanActor, "payment.refund", detail);
  save(db);
  emit("payments", p);
  if (subRevoked) {
    emit("subscriptions");
    emit("profiles");
  }
}

export function paymentsFor(userId: string): Payment[] {
  return load()
    .payments.filter((p) => p.userId === userId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
export function allPayments(): Payment[] {
  return load().payments.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/* ---------------- investors / activity / cms / settings ---------------- */

export function listInvestors(): InvestorRecord[] {
  return load().investors;
}
export function upsertInvestor(rec: InvestorRecord, actorId: string) {
  const db = load();
  const i = db.investors.findIndex((x) => x.id === rec.id);
  if (i >= 0) db.investors[i] = rec;
  else db.investors.push(rec);
  logActivity(actorId, "investor.upsert", `Investor record ${rec.name} updated`);
  save(db);
}
export function recordInvestorPayout(id: string, amount: number, actorId: string) {
  const db = load();
  const r = db.investors.find((x) => x.id === id);
  if (!r) return;
  r.paidOut += amount;
  r.pending = Math.max(0, r.pending - amount);
  logActivity(actorId, "investor.payout", `Payout ₹${amount} recorded for ${r.name}`);
  save(db);
}

export function logActivity(actorId: string, action: string, detail: string) {
  const db = load();
  db.activity.unshift({
    id: uid("al"),
    actorId,
    actorRole: "admin",
    action,
    detail,
    createdAt: new Date().toISOString(),
  });
  db.activity = db.activity.slice(0, 500);
  save(db);
  emit("activity");
}

export function listActivity(): ActivityLog[] {
  return load().activity;
}

export function getCmsPage(slug: string): CmsPage | undefined {
  return load().cms.find((c) => c.slug === slug);
}
export function saveCmsPage(page: CmsPage, actorId: string) {
  const db = load();
  const i = db.cms.findIndex((c) => c.slug === page.slug);
  const withTime = { ...page, updatedAt: new Date().toISOString() };
  if (i >= 0) db.cms[i] = withTime;
  else db.cms.push(withTime);
  logActivity(actorId, "cms.update", `CMS page “${page.slug}” updated`);
  save(db);
}

export function getSettings(): PlatformSettings {
  return load().settings;
}
export function saveSettings(s: PlatformSettings, actorId: string) {
  const db = load();
  db.settings = s;
  logActivity(actorId, "settings.update", "Platform settings updated");
  save(db);
}

/* ---------------- admin: users ---------------- */

export function allUsers(): UserProfile[] {
  const db = load();
  return db.users.map((u) => withEffectiveTier(u, db));
}
export function setUserVerified(
  id: string,
  verified: boolean,
  actorId: string,
  note?: string,
): void {
  const cleanActor = actorId?.trim();
  if (!cleanActor) {
    throw new Error("NOT_AUTHENTICATED: Administrator authentication is required.");
  }
  if (cleanActor === id) {
    throw new Error("CANNOT_VERIFY_SELF: Administrators cannot verify or decline their own profile.");
  }

  const db = load();
  const actorUser = db.users.find((x) => x.id === cleanActor);
  if (actorUser && actorUser.id !== "admin-1" && !actorUser.isAdmin) {
    throw new Error("PERMISSION_DENIED: Administrator privileges required.");
  }

  const u = db.users.find((x) => x.id === id);
  if (!u) {
    throw new Error(`USER_NOT_FOUND: Member profile ${id} not found.`);
  }

  const nowIso = new Date().toISOString();
  const trimmedNote = note?.trim() ? note.trim() : null;
  u.verified = verified;
  u.verificationStatus = verified ? "verified" : "declined";
  u.verificationReviewedAt = nowIso;
  u.verificationReviewedBy = cleanActor;
  u.verificationNote = trimmedNote;

  db.notifications.unshift({
    id: uid("n"),
    userId: u.id,
    kind: "safety",
    title: verified ? "Profile Verified" : "Verification Update",
    body: verified
      ? "Your Datevra profile has been verified by our trust & safety team."
      : trimmedNote
        ? `Your profile verification was not approved: ${trimmedNote}`
        : "Your profile verification status has been updated by our trust & safety team.",
    link: "/profile",
    read: false,
    createdAt: nowIso,
  });

  db.activity.unshift({
    id: uid("al"),
    actorId: cleanActor,
    actorRole: "admin",
    action: "user.verify",
    detail: `${u.firstName} (${u.id}) marked ${verified ? "verified" : "declined"}${trimmedNote ? ` — ${trimmedNote}` : ""}`,
    createdAt: nowIso,
  });

  save(db);
  emit("profile");
  emit("notifications");
}

/* ---------------- analytics helpers ---------------- */

export function revenueSummary() {
  const db = load();
  const verified = db.payments.filter((p) => p.status === "verified");
  const membership = verified.filter((p) => p.kind === "membership").reduce((s, p) => s + p.amount, 0);
  const cash = verified.filter((p) => p.kind === "cash").reduce((s, p) => s + p.amount, 0);
  const experience = verified.filter((p) => p.kind === "experience").reduce((s, p) => s + p.amount, 0);
  const refunded = db.payments.filter((p) => p.status === "refunded").reduce((s, p) => s + p.amount, 0);
  const cafeCommissions = db.cafes
    .filter((c) => c.partner)
    .reduce((s, c) => s + Math.round((c.revenue * c.commissionPct) / 100), 0);
  return {
    membership,
    experience,
    cash,
    refunded,
    cafeCommissions,
    total: membership + experience + cash,
    payments: db.payments.length,
    activeSubscriptions: db.subscriptions.filter((s) => s.status === "active").length,
    totalUsers: db.users.filter((u) => u.id !== "admin-1").length,
    totalMatches: db.matches.length,
    pendingApplications: db.applications.filter((a) =>
      ["submitted", "under_review", "eligible"].includes(a.status),
    ).length,
  };
}

export function experienceById(id: string) {
  return SEED_EXPERIENCES.find((e) => e.id === id);
}

/* =====================================================================
 * Automatic Date Offers (Req 3 — One-Time 100-Match Threshold -> 10 Offers)
 * ===================================================================== */

function canonicalPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

function isPairBlockedInDb(db: DbShape, a: string, b: string): boolean {
  return db.blocks.some(
    (bl) => (bl.blockerId === a && bl.blockedId === b) || (bl.blockerId === b && bl.blockedId === a),
  );
}

function isEligibleMutualMatchInDb(db: DbShape, m: Match): boolean {
  if (m.compatibility < MIN_COMPATIBILITY_SCORE) return false;
  if (isPairBlockedInDb(db, m.userA, m.userB)) return false;
  if (!db.users.some((u) => u.id === m.userA) || !db.users.some((u) => u.id === m.userB)) return false;
  const ab = db.likes.some((l) => l.fromUserId === m.userA && l.toUserId === m.userB);
  const ba = db.likes.some((l) => l.fromUserId === m.userB && l.toUserId === m.userA);
  return ab && ba;
}

function pairHasActiveOfferOrBookingInDb(db: DbShape, a: string, b: string): boolean {
  const [ua, ub] = canonicalPair(a, b);
  const now = Date.now();
  const hasAuto = db.automaticDateOffers.some(
    (o) => o.userA === ua && o.userB === ub && o.status === "pending" && new Date(o.expiresAt).getTime() > now,
  );
  const hasManual = db.manualDateOffers.some(
    (o) => o.userA === ua && o.userB === ub && o.status === "pending" && new Date(o.expiresAt).getTime() > now,
  );
  const hasBooking = db.bookings.some(
    (bk) =>
      bk.status === "upcoming" &&
      ((bk.userId === a && bk.partnerId === b) || (bk.userId === b && bk.partnerId === a)),
  );
  return hasAuto || hasManual || hasBooking;
}

function expireStaleOffers(db: DbShape) {
  const now = Date.now();
  for (const o of db.automaticDateOffers) {
    if (o.status === "pending" && new Date(o.expiresAt).getTime() <= now) {
      o.status = "expired";
    }
  }
  for (const o of db.manualDateOffers) {
    if (o.status === "pending" && new Date(o.expiresAt).getTime() <= now) {
      o.status = "expired";
    }
  }
}

export function evaluateInitialAutoDateOffers(): Record<string, unknown> {
  const db = load();
  expireStaleOffers(db);

  if (db.autoDateOfferBatch && db.autoDateOfferBatch.status === "completed") {
    return {
      triggered: false,
      already_completed: true,
      batch_id: db.autoDateOfferBatch.id,
      eligible_matches: db.autoDateOfferBatch.eligibleMatchCount,
      created_offers: db.autoDateOfferBatch.createdOfferCount,
      shortfall: db.autoDateOfferBatch.shortfallCount,
    };
  }

  const eligibleMatches = db.matches.filter((m) => isEligibleMutualMatchInDb(db, m));
  if (eligibleMatches.length < 100) {
    return {
      triggered: false,
      already_completed: false,
      threshold_target: 100,
      eligible_matches: eligibleMatches.length,
      remaining_to_threshold: 100 - eligibleMatches.length,
    };
  }

  const batchId = db.autoDateOfferBatch?.id ?? uid("adb");
  const candidates = eligibleMatches
    .filter((m) => {
      const [ua, ub] = canonicalPair(m.userA, m.userB);
      if (pairHasActiveOfferOrBookingInDb(db, ua, ub)) return false;
      return !db.automaticDateOffers.some((ao) => ao.userA === ua && ao.userB === ub);
    })
    .sort((a, b) => b.compatibility - a.compatibility || a.createdAt.localeCompare(b.createdAt))
    .slice(0, 10);

  const exp = SEED_EXPERIENCES[0];
  const suggestedDate = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  const expiresAt = new Date(Date.now() + 7 * 86400000).toISOString();
  let created = 0;

  for (const m of candidates) {
    const [ua, ub] = canonicalPair(m.userA, m.userB);
    const userA = db.users.find((u) => u.id === ua);
    const userB = db.users.find((u) => u.id === ub);
    const cafe = db.cafes[0];
    const venue = cafe ? `${cafe.name}, ${cafe.city}` : "Curated Partner Venue";
    const offer: AutomaticDateOffer = {
      id: uid("ado"),
      batchId,
      matchId: m.id,
      userA: ua,
      userB: ub,
      userAName: userA?.firstName ?? null,
      userBName: userB?.firstName ?? null,
      experienceId: exp?.id ?? "e-golden-hour",
      cafeId: cafe?.id ?? null,
      suggestedDate,
      suggestedTime: "19:30",
      venue,
      message:
        "Congratulations on being selected in Datevra's milestone 100-match curated date celebration. Both partners must accept to confirm.",
      status: "pending",
      userAResponse: null,
      userBResponse: null,
      expiresAt,
      bookingId: null,
      createdAt: new Date().toISOString(),
    };
    db.automaticDateOffers.unshift(offer);
    db.dateOfferEvents.unshift({
      id: uid("doe"),
      offerSource: "automatic",
      offerId: offer.id,
      actorId: null,
      actorRole: "system",
      eventType: "created",
      detail: "Created in initial 100-match automatic date offer batch.",
      createdAt: offer.createdAt,
    });
    created++;
  }

  const shortfall = Math.max(0, 10 - created);
  db.autoDateOfferBatch = {
    id: batchId,
    batchKey: "initial_100_match_batch",
    thresholdTarget: 100,
    targetOfferCount: 10,
    eligibleMatchCount: eligibleMatches.length,
    createdOfferCount: created,
    shortfallCount: shortfall,
    status: "completed",
    completedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  };

  save(db);
  emit("date_offers");
  return {
    triggered: true,
    already_completed: false,
    batch_id: batchId,
    eligible_matches: eligibleMatches.length,
    created_offers: created,
    shortfall,
  };
}

export function getAutoDateOfferSummary(): AutoDateOfferSummary {
  const db = load();
  expireStaleOffers(db);
  const eligible = db.matches.filter((m) => isEligibleMutualMatchInDb(db, m));
  const remaining = eligible.filter((m) => {
    const [ua, ub] = canonicalPair(m.userA, m.userB);
    return (
      !pairHasActiveOfferOrBookingInDb(db, ua, ub) &&
      !db.automaticDateOffers.some((ao) => ao.userA === ua && ao.userB === ub)
    );
  });
  return {
    thresholdTarget: 100,
    targetOfferCount: 10,
    totalEligibleMatches: eligible.length,
    remainingEligiblePairs: remaining.length,
    batchStatus: db.autoDateOfferBatch?.status ?? "not_triggered",
    batchId: db.autoDateOfferBatch?.id ?? null,
    batchCompletedAt: db.autoDateOfferBatch?.completedAt ?? null,
    shortfallCount: db.autoDateOfferBatch?.shortfallCount ?? 0,
    offersCreated: db.automaticDateOffers.length,
    offersPending: db.automaticDateOffers.filter((o) => o.status === "pending").length,
    offersAccepted: db.automaticDateOffers.filter((o) => o.status === "accepted").length,
    offersDeclined: db.automaticDateOffers.filter((o) => o.status === "declined").length,
    offersExpired: db.automaticDateOffers.filter((o) => o.status === "expired").length,
  };
}

export function listAutomaticDateOffers(): AutomaticDateOffer[] {
  const db = load();
  expireStaleOffers(db);
  return db.automaticDateOffers.map((o) => ({
    ...o,
    userAName: o.userAName ?? db.users.find((u) => u.id === o.userA)?.firstName ?? null,
    userBName: o.userBName ?? db.users.find((u) => u.id === o.userB)?.firstName ?? null,
  }));
}

export function myAutomaticDateOffers(userId: string): AutomaticDateOffer[] {
  return listAutomaticDateOffers().filter((o) => o.userA === userId || o.userB === userId);
}

export function respondToAutomaticDateOffer(
  offerId: string,
  userId: string,
  accept: boolean,
): AutomaticDateOffer {
  const db = load();
  const offer = db.automaticDateOffers.find((o) => o.id === offerId);
  if (!offer) throw new Error("OFFER_NOT_FOUND: Automatic date offer not found.");
  if (offer.userA !== userId && offer.userB !== userId) {
    throw new Error("PERMISSION_DENIED: Only participants may respond to this date offer.");
  }
  if (offer.status === "pending" && new Date(offer.expiresAt).getTime() <= Date.now()) {
    offer.status = "expired";
    db.dateOfferEvents.unshift({
      id: uid("doe"),
      offerSource: "automatic",
      offerId: offer.id,
      actorId: userId,
      actorRole: "system",
      eventType: "expired",
      detail: "Offer expired before response.",
      createdAt: new Date().toISOString(),
    });
    save(db);
    emit("date_offers");
    return { ...offer };
  }
  if (offer.status !== "pending") {
    throw new Error(`OFFER_NOT_PENDING: Offer is already ${offer.status}.`);
  }
  if (accept && isPairBlockedInDb(db, offer.userA, offer.userB)) {
    offer.status = "cancelled";
    db.dateOfferEvents.unshift({
      id: uid("doe"),
      offerSource: "automatic",
      offerId: offer.id,
      actorId: userId,
      actorRole: "system",
      eventType: "cancelled_blocked",
      detail: "Offer cancelled due to an active block between participants.",
      createdAt: new Date().toISOString(),
    });
    save(db);
    emit("date_offers");
    return { ...offer };
  }

  const nowIso = new Date().toISOString();
  if (offer.userA === userId) {
    offer.userAResponse = accept;
    offer.userARespondedAt = nowIso;
  } else {
    offer.userBResponse = accept;
    offer.userBRespondedAt = nowIso;
  }

  if (!accept) {
    offer.status = "declined";
    db.dateOfferEvents.unshift({
      id: uid("doe"),
      offerSource: "automatic",
      offerId: offer.id,
      actorId: userId,
      actorRole: "user",
      eventType: "declined",
      detail: "Participant declined automatic date offer.",
      createdAt: nowIso,
    });
  } else if (offer.userAResponse && offer.userBResponse) {
    if (!offer.bookingId) {
      const existingActive = findActiveBookingForPairInDb(db, offer.userA, offer.userB);
      if (existingActive) {
        offer.status = "cancelled";
        db.dateOfferEvents.unshift({
          id: uid("doe"),
          offerSource: "automatic",
          offerId: offer.id,
          actorId: userId,
          actorRole: "system",
          eventType: "cancelled_active_booking_exists",
          detail: `Active booking ${existingActive.id} already exists for this pair; duplicate booking prevented.`,
          createdAt: nowIso,
        });
        save(db);
        emit("date_offers");
        return { ...offer };
      }
      const bk: DateBooking = {
        id: uid("bk"),
        userId: offer.userA,
        partnerId: offer.userB,
        experienceId: offer.experienceId,
        cafeId: offer.cafeId,
        date: offer.suggestedDate,
        time: offer.suggestedTime,
        venue: offer.venue,
        status: "upcoming",
        amount: 0,
        paymentStatus: "pending",
        createdAt: nowIso,
      };
      db.bookings.unshift(bk);
      offer.bookingId = bk.id;
    }
    offer.status = "accepted";
    db.dateOfferEvents.unshift({
      id: uid("doe"),
      offerSource: "automatic",
      offerId: offer.id,
      actorId: userId,
      actorRole: "user",
      eventType: "accepted_booking_created",
      detail: `Both participants accepted; booking ${offer.bookingId} confirmed.`,
      createdAt: nowIso,
    });
  }

  save(db);
  emit("date_offers");
  return { ...offer };
}

/* =====================================================================
 * Manual Date Offers (Req 4 — Admin-to-Pair)
 * ===================================================================== */

export function listManualDateOffers(): ManualDateOffer[] {
  const db = load();
  expireStaleOffers(db);
  return db.manualDateOffers.map((o) => ({
    ...o,
    userAName: o.userAName ?? db.users.find((u) => u.id === o.userA)?.firstName ?? null,
    userBName: o.userBName ?? db.users.find((u) => u.id === o.userB)?.firstName ?? null,
  }));
}

export function myManualDateOffers(userId: string): ManualDateOffer[] {
  return listManualDateOffers().filter((o) => o.userA === userId || o.userB === userId);
}

function findActiveBookingForPairInDb(
  db: ReturnType<typeof load>,
  userA: string,
  userB: string,
): DateBooking | undefined {
  return db.bookings.find(
    (b) =>
      (["pending", "confirmed", "upcoming"] as string[]).includes(b.status) &&
      ((b.userId === userA && b.partnerId === userB) || (b.userId === userB && b.partnerId === userA)),
  );
}

function parseClockTimeSeconds(t: string): number | null {
  const m24 = /^([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(t);
  if (m24) {
    return Number(m24[1]) * 3600 + Number(m24[2]) * 60 + Number(m24[3] ?? 0);
  }
  const m12 = /^(0?[1-9]|1[0-2]):([0-5]\d)\s*(AM|PM|am|pm)$/.exec(t);
  if (m12) {
    let h = Number(m12[1]) % 12;
    if (m12[3].toUpperCase() === "PM") h += 12;
    return h * 3600 + Number(m12[2]) * 60;
  }
  return null;
}

function validateScheduleInMockDb(dateStr: string, timeStr: string): void {
  const d = (dateStr || "").trim();
  const t = (timeStr || "").trim();
  if (!d || !t) {
    throw new Error("INVALID_SCHEDULE: Date and time are required.");
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) {
    throw new Error("INVALID_SCHEDULE: Date must use YYYY-MM-DD format.");
  }
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const day = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, day));
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== mo - 1 ||
    dt.getUTCDate() !== day
  ) {
    throw new Error(`INVALID_SCHEDULE: Date "${d}" is not a valid calendar date.`);
  }
  const seconds = t.length <= 20 ? parseClockTimeSeconds(t) : null;
  if (seconds === null) {
    throw new Error(`INVALID_SCHEDULE: Time "${t}" must be a valid time.`);
  }

  const now = new Date();
  const todayUtc = now.toISOString().slice(0, 10);
  if (d < todayUtc) {
    throw new Error(`INVALID_SCHEDULE: Date "${d}" cannot be in the past.`);
  }
  if (d === todayUtc) {
    const nowSeconds = now.getUTCHours() * 3600 + now.getUTCMinutes() * 60 + now.getUTCSeconds();
    if (seconds <= nowSeconds) {
      throw new Error(`INVALID_SCHEDULE: Time "${t}" on today's date cannot be in the past.`);
    }
  }
}

export function createManualDateOffer(
  input: CreateManualDateOfferInput,
  adminId: string,
): ManualDateOffer {
  const db = load();
  expireStaleOffers(db);
  const adminUser = db.users.find((u) => u.id === adminId);
  if (!adminId || (adminId !== "admin-1" && !adminUser?.isAdmin)) {
    throw new Error("PERMISSION_DENIED: Administrator privileges required.");
  }
  if (!input.userAId || !input.userBId || input.userAId === input.userBId) {
    throw new Error("INVALID_PAIR: Two distinct members must be selected.");
  }
  validateScheduleInMockDb(input.date, input.time);
  const [ua, ub] = canonicalPair(input.userAId, input.userBId);
  if (isPairBlockedInDb(db, ua, ub)) {
    throw new Error("PAIR_BLOCKED: Cannot create a manual date offer between blocked members.");
  }
  const duplicate = db.manualDateOffers.some(
    (o) =>
      o.userA === ua &&
      o.userB === ub &&
      o.suggestedDate === input.date.trim() &&
      o.status === "pending",
  );
  if (duplicate) {
    throw new Error(`DUPLICATE_ACTIVE_OFFER: An active manual date offer already exists for this pair on ${input.date}.`);
  }

  const expiresAt = input.expiresAt ?? new Date(Date.now() + 5 * 86400000).toISOString();
  if (new Date(expiresAt).getTime() <= Date.now()) {
    throw new Error("INVALID_EXPIRY: Offer expiry must be in the future.");
  }

  const userA = db.users.find((u) => u.id === ua);
  const userB = db.users.find((u) => u.id === ub);
  const match = db.matches.find(
    (m) => (m.userA === ua && m.userB === ub) || (m.userA === ub && m.userB === ua),
  );
  const nowIso = new Date().toISOString();

  const offer: ManualDateOffer = {
    id: uid("mdo"),
    userA: ua,
    userB: ub,
    userAName: userA?.firstName ?? null,
    userBName: userB?.firstName ?? null,
    matchId: match?.id ?? null,
    experienceId: input.experienceId,
    cafeId: input.cafeId ?? null,
    suggestedDate: input.date.trim(),
    suggestedTime: input.time.trim(),
    venue: input.venue.trim() || "Curated Partner Venue",
    message: input.message?.trim() || null,
    status: "pending",
    userAResponse: null,
    userBResponse: null,
    expiresAt,
    bookingId: null,
    createdByAdminId: adminId,
    createdAt: nowIso,
  };

  db.manualDateOffers.unshift(offer);
  db.dateOfferEvents.unshift({
    id: uid("doe"),
    offerSource: "manual",
    offerId: offer.id,
    actorId: adminId,
    actorRole: "admin",
    eventType: "created",
    detail: `Admin created manual date offer at ${offer.venue} on ${offer.suggestedDate}.`,
    createdAt: nowIso,
  });
  logActivity(adminId, "manual_date_offer.create", `Created manual date offer ${offer.id}`);
  save(db);
  emit("date_offers");
  return { ...offer };
}

export function cancelManualDateOffer(
  offerId: string,
  reason: string | null,
  adminId: string,
): ManualDateOffer {
  const db = load();
  const adminUser = db.users.find((u) => u.id === adminId);
  if (!adminId || (adminId !== "admin-1" && !adminUser?.isAdmin)) {
    throw new Error("PERMISSION_DENIED: Administrator privileges required.");
  }
  const offer = db.manualDateOffers.find((o) => o.id === offerId);
  if (!offer) throw new Error("OFFER_NOT_FOUND: Manual date offer not found.");
  if (offer.status !== "pending") {
    throw new Error(`INVALID_STATUS: Only pending offers may be cancelled (current: ${offer.status}).`);
  }
  offer.status = "cancelled";
  offer.cancelledByAdminId = adminId;
  offer.cancelReason = reason?.trim() || null;
  db.dateOfferEvents.unshift({
    id: uid("doe"),
    offerSource: "manual",
    offerId: offer.id,
    actorId: adminId,
    actorRole: "admin",
    eventType: "cancelled",
    detail: reason?.trim() || "Cancelled by administrator.",
    createdAt: new Date().toISOString(),
  });
  save(db);
  emit("date_offers");
  return { ...offer };
}

export function respondToManualDateOffer(
  offerId: string,
  userId: string,
  accept: boolean,
): ManualDateOffer {
  const db = load();
  const offer = db.manualDateOffers.find((o) => o.id === offerId);
  if (!offer) throw new Error("OFFER_NOT_FOUND: Manual date offer not found.");
  if (offer.userA !== userId && offer.userB !== userId) {
    throw new Error("PERMISSION_DENIED: Only participants may respond to this date offer.");
  }
  if (offer.status === "pending" && new Date(offer.expiresAt).getTime() <= Date.now()) {
    offer.status = "expired";
    db.dateOfferEvents.unshift({
      id: uid("doe"),
      offerSource: "manual",
      offerId: offer.id,
      actorId: userId,
      actorRole: "system",
      eventType: "expired",
      detail: "Manual offer expired before response.",
      createdAt: new Date().toISOString(),
    });
    save(db);
    emit("date_offers");
    return { ...offer };
  }
  if (offer.status !== "pending") {
    throw new Error(`OFFER_NOT_PENDING: Offer is already ${offer.status}.`);
  }
  if (accept && isPairBlockedInDb(db, offer.userA, offer.userB)) {
    offer.status = "cancelled";
    offer.cancelReason = "Blocked pair";
    db.dateOfferEvents.unshift({
      id: uid("doe"),
      offerSource: "manual",
      offerId: offer.id,
      actorId: userId,
      actorRole: "system",
      eventType: "cancelled_blocked",
      detail: "Cancelled due to active block between participants.",
      createdAt: new Date().toISOString(),
    });
    save(db);
    emit("date_offers");
    return { ...offer };
  }

  const nowIso = new Date().toISOString();
  if (offer.userA === userId) {
    offer.userAResponse = accept;
    offer.userARespondedAt = nowIso;
  } else {
    offer.userBResponse = accept;
    offer.userBRespondedAt = nowIso;
  }

  if (!accept) {
    offer.status = "declined";
    db.dateOfferEvents.unshift({
      id: uid("doe"),
      offerSource: "manual",
      offerId: offer.id,
      actorId: userId,
      actorRole: "user",
      eventType: "declined",
      detail: "Participant declined manual date offer.",
      createdAt: nowIso,
    });
  } else if (offer.userAResponse && offer.userBResponse) {
    if (!offer.bookingId) {
      const existingActive = findActiveBookingForPairInDb(db, offer.userA, offer.userB);
      if (existingActive) {
        offer.status = "cancelled";
        offer.cancelReason = "Active booking already exists for this pair";
        db.dateOfferEvents.unshift({
          id: uid("doe"),
          offerSource: "manual",
          offerId: offer.id,
          actorId: userId,
          actorRole: "system",
          eventType: "cancelled_active_booking_exists",
          detail: `Active booking ${existingActive.id} already exists for this pair; duplicate booking prevented.`,
          createdAt: nowIso,
        });
        save(db);
        emit("date_offers");
        return { ...offer };
      }
      const bk: DateBooking = {
        id: uid("bk"),
        userId: offer.userA,
        partnerId: offer.userB,
        experienceId: offer.experienceId,
        cafeId: offer.cafeId,
        date: offer.suggestedDate,
        time: offer.suggestedTime,
        venue: offer.venue,
        status: "upcoming",
        amount: 0,
        paymentStatus: "pending",
        createdAt: nowIso,
      };
      db.bookings.unshift(bk);
      offer.bookingId = bk.id;
    }
    offer.status = "accepted";
    db.dateOfferEvents.unshift({
      id: uid("doe"),
      offerSource: "manual",
      offerId: offer.id,
      actorId: userId,
      actorRole: "user",
      eventType: "accepted_booking_created",
      detail: `Both participants accepted; booking ${offer.bookingId} confirmed.`,
      createdAt: nowIso,
    });
  }

  save(db);
  emit("date_offers");
  return { ...offer };
}

export function listDateOfferEvents(offerId?: string): DateOfferEvent[] {
  const all = load().dateOfferEvents;
  return offerId ? all.filter((e) => e.offerId === offerId) : all;
}

/* =====================================================================
 * Invitation Dates (Req 5 — Individual / Group / Pair with Privacy)
 * ===================================================================== */

export function listDateInvitations(): DateInvitation[] {
  const db = load();
  return db.dateInvitations.map((inv) => ({
    ...inv,
    recipients: inv.recipients.map((r) => {
      const u = db.users.find((x) => x.id === r.userId);
      return { ...r, userName: r.userName ?? u?.firstName ?? null, userCity: r.userCity ?? u?.city ?? null };
    }),
  }));
}

export function myDateInvitations(userId: string): DateInvitation[] {
  // STRICT PRIVACY: Strip all other invitees' records before returning to member
  return listDateInvitations()
    .filter((inv) => inv.recipients.some((r) => r.userId === userId))
    .map((inv) => ({
      ...inv,
      recipients: inv.recipients.filter((r) => r.userId === userId),
    }));
}

export function createDateInvitation(
  input: CreateDateInvitationInput,
  adminId: string,
): DateInvitation {
  const db = load();
  const adminUser = db.users.find((u) => u.id === adminId);
  if (!adminId || (adminId !== "admin-1" && !adminUser?.isAdmin)) {
    throw new Error("PERMISSION_DENIED: Administrator privileges required.");
  }
  if (!input.invitationMode || !["individual", "group", "pair"].includes(input.invitationMode)) {
    throw new Error("INVALID_MODE: Invitation mode must be individual, group, or pair.");
  }
  if (!input.title || !input.title.trim()) {
    throw new Error("INVALID_TITLE: Invitation title is required.");
  }
  validateScheduleInMockDb(input.date, input.time);
  const expId = input.experienceId?.trim() || null;
  if (input.invitationMode === "pair" && !expId) {
    throw new Error("EXPERIENCE_REQUIRED: Paired invitations must specify a valid experience.");
  }
  if (expId && !SEED_EXPERIENCES.some((e) => e.id === expId)) {
    throw new Error("EXPERIENCE_NOT_FOUND: Selected experience does not exist.");
  }
  if (input.cafeId && !db.cafes.some((c) => c.id === input.cafeId)) {
    throw new Error("CAFE_NOT_FOUND: Selected café does not exist.");
  }
  const uniqueIds = Array.from(new Set(input.userIds.filter(Boolean)));
  if (uniqueIds.length === 0) throw new Error("NO_INVITEES: Select at least one member.");
  if (input.invitationMode === "individual" && uniqueIds.length !== 1) {
    throw new Error("INVALID_INVITEE_COUNT: Individual invitation must target exactly 1 member.");
  }
  if (input.invitationMode === "pair") {
    if (uniqueIds.length !== 2) {
      throw new Error("INVALID_INVITEE_COUNT: Paired invitation must target exactly 2 distinct members.");
    }
    if (isPairBlockedInDb(db, uniqueIds[0], uniqueIds[1])) {
      throw new Error("PAIR_BLOCKED: Cannot invite blocked members as a pair.");
    }
    const [pairA, pairB] = canonicalPair(uniqueIds[0], uniqueIds[1]);
    const nowMs = Date.now();
    // Expire any stale overdue active paired invitations for this pair before duplicate check
    for (const existingInv of db.dateInvitations) {
      if (existingInv.invitationMode !== "pair" || existingInv.status !== "active") continue;
      const matchesPair = existingInv.recipients.some(
        (r) =>
          (r.userId === pairA && r.partnerUserId === pairB) ||
          (r.userId === pairB && r.partnerUserId === pairA),
      );
      if (!matchesPair) continue;
      if (new Date(existingInv.expiresAt).getTime() <= nowMs) {
        existingInv.status = "expired";
        existingInv.recipients.forEach((r) => {
          if (r.response === "pending") r.response = "expired";
        });
      }
    }
    const duplicatePairInvite = db.dateInvitations.some(
      (existingInv) =>
        existingInv.invitationMode === "pair" &&
        existingInv.status === "active" &&
        new Date(existingInv.expiresAt).getTime() > nowMs &&
        existingInv.date === input.date.trim() &&
        existingInv.recipients.some(
          (r) =>
            (r.userId === pairA && r.partnerUserId === pairB) ||
            (r.userId === pairB && r.partnerUserId === pairA),
        ),
    );
    if (duplicatePairInvite) {
      throw new Error(
        `DUPLICATE_ACTIVE_INVITATION: An active paired invitation already exists for this pair on ${input.date.trim()}.`,
      );
    }
  }
  for (const uidCheck of uniqueIds) {
    if (!db.users.some((x) => x.id === uidCheck)) {
      throw new Error("PROFILE_NOT_FOUND: One or more selected invitees do not exist.");
    }
  }
  const expiresAt = input.expiresAt ?? new Date(Date.now() + 7 * 86400000).toISOString();
  if (new Date(expiresAt).getTime() <= Date.now()) {
    throw new Error("INVALID_EXPIRY: Invitation expiry must be in the future.");
  }

  const nowIso = new Date().toISOString();
  const invId = uid("dinv");
  const recipients: DateInvitationRecipient[] = uniqueIds.map((uId) => {
    const u = db.users.find((x) => x.id === uId);
    return {
      id: uid("dir"),
      invitationId: invId,
      userId: uId,
      userName: u?.firstName ?? null,
      userCity: u?.city ?? null,
      partnerUserId:
        input.invitationMode === "pair"
          ? uId === uniqueIds[0]
            ? uniqueIds[1]
            : uniqueIds[0]
          : null,
      response: "pending",
      respondedAt: null,
      bookingId: null,
      createdAt: nowIso,
    };
  });

  const inv: DateInvitation = {
    id: invId,
    invitationMode: input.invitationMode,
    title: input.title.trim(),
    experienceId: input.experienceId ?? null,
    cafeId: input.cafeId ?? null,
    date: input.date.trim(),
    time: input.time.trim(),
    venue: input.venue.trim() || "Curated Venue",
    message: input.message?.trim() || null,
    expiresAt,
    status: "active",
    createdByAdminId: adminId,
    createdAt: nowIso,
    recipients,
  };

  db.dateInvitations.unshift(inv);
  logActivity(adminId, "date_invitation.create", `Created ${inv.invitationMode} invitation "${inv.title}"`);
  save(db);
  emit("invitations");
  return { ...inv };
}

export function cancelDateInvitation(invitationId: string, adminId: string): DateInvitation {
  const db = load();
  const adminUser = db.users.find((u) => u.id === adminId);
  if (!adminId || (adminId !== "admin-1" && !adminUser?.isAdmin)) {
    throw new Error("PERMISSION_DENIED: Administrator privileges required.");
  }
  const inv = db.dateInvitations.find((x) => x.id === invitationId);
  if (!inv) {
    throw new Error("INVITATION_NOT_ACTIVE: Active invitation not found.");
  }
  if (inv.status === "active" && new Date(inv.expiresAt).getTime() <= Date.now()) {
    inv.status = "expired";
    inv.recipients.forEach((r) => {
      if (r.response === "pending") r.response = "expired";
    });
    save(db);
    emit("invitations");
    return { ...inv, recipients: inv.recipients.map((r) => ({ ...r })) };
  }
  if (inv.status !== "active") {
    throw new Error("INVITATION_NOT_ACTIVE: Active invitation not found.");
  }
  const nowIso = new Date().toISOString();
  inv.status = "cancelled";
  inv.cancelledAt = nowIso;
  if (inv.invitationMode === "pair") {
    inv.recipients.forEach((r) => {
      r.response = "declined";
      r.bookingId = null;
      r.respondedAt = r.respondedAt ?? nowIso;
    });
  }
  logActivity(adminId, "date_invitation.cancel", `Cancelled invitation ${inv.id} (${inv.title})`);
  save(db);
  emit("invitations");
  return { ...inv, recipients: inv.recipients.map((r) => ({ ...r })) };
}

export function respondToDateInvitation(
  invitationId: string,
  userId: string,
  accept: boolean,
): DateInvitationRecipient {
  const db = load();
  const inv = db.dateInvitations.find((x) => x.id === invitationId);
  if (!inv) throw new Error("INVITATION_NOT_FOUND: Invitation not found.");
  const rec = inv.recipients.find((r) => r.userId === userId);
  if (!rec) throw new Error("PERMISSION_DENIED: You are not an invitee for this invitation.");
  if (inv.status === "active" && new Date(inv.expiresAt).getTime() <= Date.now()) {
    inv.status = "expired";
    inv.recipients.forEach((r) => {
      if (r.response === "pending") r.response = "expired";
    });
    save(db);
    emit("invitations");
    return { ...rec };
  }
  if (inv.status !== "active") throw new Error(`INVITATION_CLOSED: This invitation is ${inv.status}.`);
  if (rec.response !== "pending") {
    throw new Error(`ALREADY_RESPONDED: Already responded (${rec.response}).`);
  }

  const nowIso = new Date().toISOString();
  if (inv.invitationMode === "pair" && accept && rec.partnerUserId && isPairBlockedInDb(db, userId, rec.partnerUserId)) {
    inv.status = "cancelled";
    inv.cancelledAt = nowIso;
    inv.recipients.forEach((r) => {
      r.response = "declined";
      r.bookingId = null;
      r.respondedAt = r.respondedAt ?? nowIso;
    });
    save(db);
    emit("invitations");
    return { ...rec };
  }

  if (inv.invitationMode === "pair" && !accept) {
    inv.status = "cancelled";
    inv.cancelledAt = nowIso;
    inv.recipients.forEach((r) => {
      r.response = "declined";
      r.bookingId = null;
      r.respondedAt = r.respondedAt ?? nowIso;
    });
    save(db);
    emit("invitations");
    return { ...rec };
  }

  rec.response = accept ? "accepted" : "declined";
  rec.respondedAt = nowIso;

  // Individual & group invitations NEVER auto-create a two-person date_booking.
  if (inv.invitationMode === "pair" && accept && rec.partnerUserId) {
    const partnerRec = inv.recipients.find((r) => r.userId === rec.partnerUserId);
    if (partnerRec && partnerRec.response === "accepted" && !rec.bookingId && !partnerRec.bookingId) {
      const [ua, ub] = canonicalPair(userId, rec.partnerUserId);
      const existingActive = findActiveBookingForPairInDb(db, ua, ub);
      if (existingActive) {
        inv.status = "cancelled";
        inv.cancelledAt = nowIso;
        inv.recipients.forEach((r) => {
          r.response = "declined";
          r.bookingId = null;
          r.respondedAt = r.respondedAt ?? nowIso;
        });
        logActivity(
          userId,
          "date_invitation.cancelled_active_booking_exists",
          `Cancelled paired invitation ${inv.id} because active booking ${existingActive.id} already exists for this pair.`,
        );
        save(db);
        emit("invitations");
        return { ...rec };
      }
      const bk: DateBooking = {
        id: uid("bk"),
        userId: ua,
        partnerId: ub,
        experienceId: inv.experienceId ?? SEED_EXPERIENCES[0]?.id ?? "e-golden-hour",
        cafeId: inv.cafeId,
        date: inv.date,
        time: inv.time,
        venue: inv.venue,
        status: "upcoming",
        amount: 0,
        paymentStatus: "pending",
        createdAt: nowIso,
      };
      db.bookings.unshift(bk);
      rec.bookingId = bk.id;
      partnerRec.bookingId = bk.id;
      inv.status = "completed";
    }
  }

  save(db);
  emit("invitations");
  return { ...rec };
}

/* =====================================================================
 * Verified Membership Celebration Idempotency (Req 7)
 * ===================================================================== */

export function acknowledgeMembershipCelebration(paymentId: string, userId: string): string {
  const db = load();
  const p = db.payments.find(
    (x) => x.id === paymentId && x.userId === userId && x.kind === "membership" && x.status === "verified",
  );
  if (!p) {
    throw new Error("PAYMENT_NOT_ELIGIBLE: Verified membership payment not found for caller.");
  }
  if (!p.celebrationShownAt) {
    p.celebrationShownAt = new Date().toISOString();
    save(db);
    emit("payments");
  }
  return p.celebrationShownAt;
}

export function acknowledgeDateOfferCelebration(
  source: "automatic" | "manual",
  offerId: string,
  userId: string,
): string {
  const db = load();
  const list = source === "automatic" ? db.automaticDateOffers : db.manualDateOffers;
  const offer = list.find((o) => o.id === offerId && (o.userA === userId || o.userB === userId));
  if (!offer) {
    throw new Error("OFFER_NOT_FOUND_OR_UNAUTHORIZED: Date offer not found for caller.");
  }
  const nowIso = new Date().toISOString();
  if (offer.userA === userId) {
    if (!offer.userACelebrationShownAt) {
      offer.userACelebrationShownAt = nowIso;
      save(db);
      emit("date_offers");
    }
    return offer.userACelebrationShownAt;
  }
  if (!offer.userBCelebrationShownAt) {
    offer.userBCelebrationShownAt = nowIso;
    save(db);
    emit("date_offers");
  }
  return offer.userBCelebrationShownAt;
}

/* =====================================================================
 * Outside-Delhi Limited-Value Money Vouchers with OTP (Req 8)
 * ===================================================================== */

export function getVoucherSettings(): VoucherSettings {
  return { ...load().voucherSettings };
}

export function updateVoucherSettings(
  patch: Partial<VoucherSettings>,
  adminId: string,
): VoucherSettings {
  const db = load();
  const adminUser = db.users.find((u) => u.id === adminId);
  if (!adminId || (adminId !== "admin-1" && !adminUser?.isAdmin)) {
    throw new Error("PERMISSION_DENIED: Administrator privileges required.");
  }
  const nextEnabled = patch.enabled ?? db.voucherSettings.enabled;
  const nextVal =
    patch.voucherValueInr !== undefined ? patch.voucherValueInr : db.voucherSettings.voucherValueInr;
  if (nextEnabled && (!nextVal || nextVal <= 0)) {
    throw new Error(
      "VALUE_REQUIRED: An approved positive INR voucher value must be configured before enabling issuance.",
    );
  }
  db.voucherSettings = {
    ...db.voucherSettings,
    ...patch,
    enabled: nextEnabled,
    voucherValueInr: nextVal,
    maxClaimsPerUser: Math.max(1, patch.maxClaimsPerUser ?? db.voucherSettings.maxClaimsPerUser),
    expiryDays: Math.max(1, patch.expiryDays ?? db.voucherSettings.expiryDays),
    excludedCities:
      patch.excludedCities && patch.excludedCities.length > 0
        ? patch.excludedCities
        : db.voucherSettings.excludedCities,
    updatedByAdminId: adminId,
    updatedAt: new Date().toISOString(),
  };
  logActivity(
    adminId,
    "voucher_settings.update",
    `Updated voucher settings (enabled=${nextEnabled}, value=₹${nextVal ?? "unset"})`,
  );
  save(db);
  emit("vouchers");
  return { ...db.voucherSettings };
}

export function listAllVouchers(): UserVoucher[] {
  const db = load();
  return db.userVouchers.map((v) => {
    const u = db.users.find((x) => x.id === v.userId);
    return {
      ...v,
      userName: v.userName ?? u?.firstName ?? null,
      userEmail: v.userEmail ?? u?.email ?? null,
    };
  });
}

export function myVouchers(userId: string): UserVoucher[] {
  return listAllVouchers().filter((v) => v.userId === userId);
}

export function requestVoucherOtp(
  userId: string,
  channel: "email" | "sms",
  phone?: string,
): VoucherOtpChallengeResponse {
  const db = load();
  const s = db.voucherSettings;
  if (!s.enabled || !s.voucherValueInr || s.voucherValueInr <= 0) {
    throw new Error(
      "VOUCHER_PROGRAM_DISABLED: Outside-Delhi voucher issuance is currently disabled until configured by an administrator.",
    );
  }
  const u = db.users.find((x) => x.id === userId);
  if (!u) throw new Error("PROFILE_NOT_FOUND: Member profile not found.");

  const elig = isMemberEligibleForOutsideDelhiVoucher(u.city, u.registeredCity ?? u.city, s.excludedCities);
  if (!elig.eligible) {
    throw new Error(`INELIGIBLE_CITY: ${elig.reason ?? "Outside-Delhi residency required."}`);
  }

  const userClaims = db.userVouchers.filter(
    (v) => v.userId === userId && ["issued", "redeemed", "expired"].includes(v.status),
  ).length;
  if (userClaims >= s.maxClaimsPerUser) {
    throw new Error("CLAIM_LIMIT_REACHED: You have already claimed your maximum allowed voucher(s).");
  }

  const now = Date.now();
  const recent15 = db.voucherOtpChallenges.filter(
    (c) => c.userId === userId && now - new Date(c.createdAt).getTime() < 15 * 60 * 1000,
  ).length;
  if (recent15 >= 3) {
    throw new Error("RATE_LIMITED: Too many OTP requests. Please wait 15 minutes.");
  }

  const recent24 = db.voucherOtpChallenges.filter(
    (c) => c.userId === userId && now - new Date(c.createdAt).getTime() < 24 * 60 * 60 * 1000,
  ).length;
  if (recent24 >= 6) {
    throw new Error("RATE_LIMITED: Daily OTP request limit reached.");
  }

  db.voucherOtpChallenges.forEach((c) => {
    if (c.userId === userId && c.status === "pending") c.status = "expired";
  });

  const dest = channel === "sms" ? (phone ?? "").trim() : u.email;
  if (channel === "sms" && !/^\+?[1-9]\d{9,14}$/.test(dest)) {
    throw new Error("Enter a valid mobile number (10–15 digits).");
  }
  const masked =
    channel === "email"
      ? `${dest.slice(0, 2)}***@${dest.split("@")[1] ?? "mail"}`
      : `${"*".repeat(Math.max(4, dest.length - 4))}${dest.slice(-4)}`;

  // Generate CSPRNG 6-digit OTP for local demo verification
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  const otpCode = String(buf[0] % 1_000_000).padStart(6, "0");

  const challengeId = uid("votp");
  const expiresAt = new Date(now + 10 * 60 * 1000).toISOString();
  db.voucherOtpChallenges.unshift({
    id: challengeId,
    userId,
    channel,
    destinationMasked: masked,
    status: "pending",
    attemptCount: 0,
    maxAttempts: 5,
    expiresAt,
    verifiedAt: null,
    consumedAt: null,
    createdAt: new Date(now).toISOString(),
    otpCode,
  });

  save(db);
  return {
    challengeId,
    channel,
    destinationMasked: masked,
    expiresAt,
    demoHint: `Demo mode code: ${otpCode}`,
  };
}

export function verifyVoucherOtpAndClaim(
  userId: string,
  challengeId: string,
  otp: string,
): UserVoucher {
  const db = load();
  const s = db.voucherSettings;
  if (!s.enabled || !s.voucherValueInr || s.voucherValueInr <= 0) {
    throw new Error("VOUCHER_PROGRAM_DISABLED: Voucher issuance is currently disabled.");
  }
  const challenge = db.voucherOtpChallenges.find(
    (c) => c.id === challengeId && c.userId === userId,
  );
  if (!challenge) throw new Error("OTP_NOT_FOUND: OTP challenge not found.");
  if (challenge.status === "consumed") throw new Error("OTP_ALREADY_USED: This OTP has already been used.");
  if (challenge.status === "locked") throw new Error("OTP_LOCKED: Maximum OTP attempts exceeded.");
  if (challenge.status !== "pending") throw new Error("OTP_INVALID: Challenge is no longer active.");
  if (new Date(challenge.expiresAt).getTime() <= Date.now()) {
    challenge.status = "expired";
    save(db);
    throw new Error("OTP_EXPIRED: This OTP has expired.");
  }

  if (challenge.otpCode !== otp.trim()) {
    challenge.attemptCount += 1;
    if (challenge.attemptCount >= challenge.maxAttempts) {
      challenge.status = "locked";
    }
    save(db);
    throw new Error("OTP_MISMATCH: Invalid OTP code.");
  }

  const u = db.users.find((x) => x.id === userId);
  if (!u) throw new Error("PROFILE_NOT_FOUND: Member profile not found.");
  const elig = isMemberEligibleForOutsideDelhiVoucher(u.city, u.registeredCity ?? u.city, s.excludedCities);
  if (!elig.eligible) {
    throw new Error(`INELIGIBLE_CITY: ${elig.reason ?? "Outside-Delhi residency required."}`);
  }

  const userClaims = db.userVouchers.filter(
    (v) => v.userId === userId && ["issued", "redeemed", "expired"].includes(v.status),
  ).length;
  if (userClaims >= s.maxClaimsPerUser) {
    throw new Error("CLAIM_LIMIT_REACHED: Member has already reached the maximum voucher claim limit.");
  }
  if (s.maxTotalVouchers !== null) {
    const total = db.userVouchers.filter((v) => ["issued", "redeemed"].includes(v.status)).length;
    if (total >= s.maxTotalVouchers) {
      throw new Error("PROGRAM_CAP_REACHED: Maximum voucher issuance cap has been reached.");
    }
  }

  const nowIso = new Date().toISOString();
  challenge.status = "consumed";
  challenge.verifiedAt = nowIso;
  challenge.consumedAt = nowIso;

  const voucher: UserVoucher = {
    id: uid("vch"),
    userId,
    userName: u.firstName,
    userEmail: u.email,
    code: generateUnbiasedCode("DVR-VCH", [4, 4]),
    valueInr: s.voucherValueInr,
    nonCashWithdrawable: true,
    status: "issued",
    cityAtClaim: u.city,
    registeredCityAtClaim: u.registeredCity ?? u.city,
    otpChallengeId: challenge.id,
    otpVerifiedAt: nowIso,
    expiresAt: new Date(Date.now() + s.expiryDays * 86400000).toISOString(),
    redeemedAt: null,
    redemptionRef: null,
    revokedAt: null,
    revocationReason: null,
    createdAt: nowIso,
  };

  db.userVouchers.unshift(voucher);
  save(db);
  emit("vouchers");
  return { ...voucher };
}

export function redeemVoucher(
  code: string,
  userId: string,
  redemptionRef?: string,
): UserVoucher {
  const db = load();
  const clean = code.trim().toUpperCase();
  const voucher = db.userVouchers.find((v) => v.code === clean);
  if (!voucher) throw new Error("VOUCHER_NOT_FOUND: Voucher code not found.");
  const actor = db.users.find((x) => x.id === userId);
  if (voucher.userId !== userId && userId !== "admin-1" && !actor?.isAdmin) {
    throw new Error("PERMISSION_DENIED: You are not authorized to redeem this voucher.");
  }
  if (voucher.status === "redeemed") throw new Error("ALREADY_REDEEMED: This voucher has already been redeemed.");
  if (voucher.status === "revoked") throw new Error("VOUCHER_REVOKED: This voucher has been revoked.");
  if (voucher.status === "expired" || new Date(voucher.expiresAt).getTime() <= Date.now()) {
    voucher.status = "expired";
    save(db);
    throw new Error("VOUCHER_EXPIRED: This voucher has expired.");
  }

  voucher.status = "redeemed";
  voucher.redeemedAt = new Date().toISOString();
  voucher.redemptionRef = redemptionRef?.trim() || "in_app_redemption";
  save(db);
  emit("vouchers");
  return { ...voucher };
}

export function revokeVoucher(
  voucherId: string,
  reason: string | null,
  adminId: string,
): UserVoucher {
  const db = load();
  const adminUser = db.users.find((u) => u.id === adminId);
  if (!adminId || (adminId !== "admin-1" && !adminUser?.isAdmin)) {
    throw new Error("PERMISSION_DENIED: Administrator privileges required.");
  }
  const voucher = db.userVouchers.find((v) => v.id === voucherId);
  if (!voucher) throw new Error("VOUCHER_NOT_FOUND: Voucher not found.");
  if (voucher.status !== "issued") {
    throw new Error(`INVALID_STATUS: Only unredeemed issued vouchers may be revoked (current: ${voucher.status}).`);
  }
  voucher.status = "revoked";
  voucher.revokedAt = new Date().toISOString();
  voucher.revokedByAdminId = adminId;
  voucher.revocationReason = reason?.trim() || null;
  save(db);
  emit("vouchers");
  return { ...voucher };
}

export function listVoucherOtpStatus(): VoucherOtpStatusRecord[] {
  // Never expose otpCode in admin status listing
  return load().voucherOtpChallenges.map(({ otpCode: _redacted, ...safe }) => safe);
}

/* =====================================================================
 * Member-to-Member Date Invitations & Café Reservation Requests
 * (Full behavioral & security parity with Migration 038 SQL RPCs)
 * ===================================================================== */

function toSafeCandidate(db: DbShape, user: UserProfile): MemberSearchCandidate {
  const activeSub = selectActiveAuthoritativeSubscription(
    db.subscriptions.filter((s) => s.userId === user.id),
  );
  const activePlan =
    activeSub?.planId ??
    resolveActivePlanId({
      plan: user.plan,
      planExpiresAt: user.planExpiresAt,
    });
  return {
    id: user.id,
    firstName: user.firstName,
    age: user.age,
    city: user.city,
    photo: user.photos[0] ?? "",
    verified: user.verified,
    plan: activePlan,
    publicMemberCode: user.publicMemberCode || derivePublicMemberCode(user.id),
  };
}

function hydrateMemberInvitation(
  db: DbShape,
  raw: Omit<MemberDateInvitation, "sender" | "recipient" | "reservation">,
): MemberDateInvitation {
  const senderUser = db.users.find((u) => u.id === raw.senderId);
  const recipientUser = db.users.find((u) => u.id === raw.recipientId);
  const fallbackCandidate = (id: string): MemberSearchCandidate => ({
    id,
    firstName: "Member",
    age: 25,
    city: "Mumbai",
    photo: "",
    verified: false,
    plan: null,
    publicMemberCode: derivePublicMemberCode(id),
  });
  const reservation =
    db.dateInvitationReservations.find((r) => r.invitationId === raw.id) ?? null;

  return {
    ...raw,
    sender: senderUser ? toSafeCandidate(db, senderUser) : fallbackCandidate(raw.senderId),
    recipient: recipientUser ? toSafeCandidate(db, recipientUser) : fallbackCandidate(raw.recipientId),
    reservation: reservation ? { ...reservation } : null,
  };
}

export function searchMembersForDateInvitation(
  callerId: string,
  query: string,
  limit = 20,
): MemberSearchCandidate[] {
  if (!callerId?.trim()) {
    throw new Error("NOT_AUTHENTICATED: Sign in to search members.");
  }
  const clean = (query ?? "").trim();
  // Strictly return ZERO members when search input is empty
  if (clean.length === 0) return [];

  const db = load();
  const qLower = clean.toLowerCase();
  const qDigits = clean.replace(/[^0-9]/g, "");
  const safeLimit = Math.max(1, Math.min(limit || 20, 30));

  const matches = db.users
    .filter((u) => {
      if (u.id === callerId || u.isAdmin) return false;
      if (isPairBlockedInDb(db, callerId, u.id)) return false;

      const code = (u.publicMemberCode || derivePublicMemberCode(u.id)).toLowerCase();
      const codeDigits = code.replace(/[^0-9]/g, "");
      const nameMatch = u.firstName.toLowerCase().includes(qLower);
      const codeMatch = code.includes(qLower);
      const digitsMatch = qDigits.length >= 2 && codeDigits.includes(qDigits);
      return nameMatch || codeMatch || digitsMatch;
    })
    .sort((a, b) => {
      const aPrefix = a.firstName.toLowerCase().startsWith(qLower) ? 0 : 1;
      const bPrefix = b.firstName.toLowerCase().startsWith(qLower) ? 0 : 1;
      if (aPrefix !== bPrefix) return aPrefix - bPrefix;
      if (a.verified !== b.verified) return a.verified ? -1 : 1;
      return a.firstName.localeCompare(b.firstName);
    })
    .slice(0, safeLimit);

  return matches.map((u) => toSafeCandidate(db, u));
}

export function getMyDateInvitationAllowance(
  userId: string,
  nowMs: number = Date.now(),
): DateInvitationAllowance {
  if (!userId?.trim()) {
    throw new Error("NOT_AUTHENTICATED: Sign in required.");
  }
  const db = load();
  const activeSub = selectActiveAuthoritativeSubscription(
    db.subscriptions.filter((s) => s.userId === userId),
    nowMs,
  );
  if (!activeSub || activeSub.planId === "connect") {
    return buildDateInvitationAllowance(activeSub, 0, nowMs);
  }
  const { periodStart, periodEnd } = computeBillingPeriodWindow(
    activeSub.startedAt,
    activeSub.expiresAt,
    nowMs,
  );
  const used = db.memberDateInvitations.filter(
    (inv) =>
      inv.senderId === userId &&
      inv.subscriptionId === activeSub.id &&
      inv.billingPeriodStart === periodStart &&
      inv.billingPeriodEnd === periodEnd,
  ).length;

  return buildDateInvitationAllowance(activeSub, used, nowMs);
}

export function sendMemberDateInvitation(
  senderId: string,
  recipientId: string,
  message?: string | null,
  nowMs: number = Date.now(),
): MemberDateInvitation {
  if (!senderId?.trim()) {
    throw new Error("NOT_AUTHENTICATED: Sign in to send a Date Invitation.");
  }
  if (!recipientId?.trim()) {
    throw new Error("INVALID_RECIPIENT: Select a member to invite.");
  }
  if (senderId === recipientId) {
    throw new Error("SELF_INVITATION_NOT_ALLOWED: You cannot send a Date Invitation to yourself.");
  }

  const db = load();
  const sender = db.users.find((u) => u.id === senderId);
  if (!sender) {
    throw new Error("PROFILE_NOT_FOUND: Sender profile does not exist.");
  }

  // Strictly derive eligibility from authoritative non-expired, non-cancelled subscription record
  const activeSub = selectActiveAuthoritativeSubscription(
    db.subscriptions.filter((s) => s.userId === senderId),
    nowMs,
  );
  if (!activeSub) {
    throw new Error(
      "MEMBERSHIP_REQUIRED: Date Invitations require an active Signature or Privé membership.",
    );
  }
  if (activeSub.planId === "connect") {
    throw new Error(
      "SELECT_NOT_ELIGIBLE: Select members cannot send Date Invitations. Upgrade to Signature (50/period) or Privé (unlimited).",
    );
  }
  if (activeSub.planId !== "plus" && activeSub.planId !== "elite") {
    throw new Error("MEMBERSHIP_REQUIRED: Active Signature or Privé membership required.");
  }

  const recipient = db.users.find((u) => u.id === recipientId);
  if (!recipient || recipient.isAdmin) {
    throw new Error("RECIPIENT_NOT_FOUND: Member is not available for Date Invitations.");
  }

  if (isPairBlockedInDb(db, senderId, recipientId)) {
    throw new Error("USER_BLOCKED: Cannot send a Date Invitation to this member.");
  }

  // Prevent duplicate pending invitation between the same pair
  const hasDuplicatePending = db.memberDateInvitations.some(
    (inv) =>
      inv.status === "pending" &&
      ((inv.senderId === senderId && inv.recipientId === recipientId) ||
        (inv.senderId === recipientId && inv.recipientId === senderId)),
  );
  if (hasDuplicatePending) {
    throw new Error(
      "DUPLICATE_PENDING_INVITATION: A pending Date Invitation already exists between you and this member.",
    );
  }

  const { periodStart, periodEnd } = computeBillingPeriodWindow(
    activeSub.startedAt,
    activeSub.expiresAt,
    nowMs,
  );

  // Enforce Signature 50-per-billing-period cap
  if (activeSub.planId === "plus") {
    const used = db.memberDateInvitations.filter(
      (inv) =>
        inv.senderId === senderId &&
        inv.subscriptionId === activeSub.id &&
        inv.billingPeriodStart === periodStart &&
        inv.billingPeriodEnd === periodEnd,
    ).length;
    if (used >= SIGNATURE_MONTHLY_DATE_INVITATION_LIMIT) {
      throw new Error(
        `INVITATION_QUOTA_EXCEEDED: You have used all ${SIGNATURE_MONTHLY_DATE_INVITATION_LIMIT} Date Invitations for this Signature billing period. Upgrade to Privé for unlimited invitations.`,
      );
    }
  }

  const cleanMsg = message?.trim() || null;
  if (cleanMsg && cleanMsg.length > 500) {
    throw new Error("MESSAGE_TOO_LONG: Invitation note must be 500 characters or fewer.");
  }

  const nowIso = new Date(nowMs).toISOString();
  const inv: Omit<MemberDateInvitation, "sender" | "recipient" | "reservation"> = {
    id: uid("mdinv"),
    senderId,
    recipientId,
    status: "pending",
    arrangement: "undecided",
    subscriptionId: activeSub.id,
    planId: activeSub.planId,
    billingPeriodStart: periodStart,
    billingPeriodEnd: periodEnd,
    message: cleanMsg,
    respondedAt: null,
    arrangementSelectedBy: null,
    arrangementSelectedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  db.memberDateInvitations.unshift(inv);
  db.notifications.unshift({
    id: uid("n"),
    userId: recipientId,
    kind: "date_invitation",
    title: `New Date Invitation from ${sender.firstName}`,
    body: `${sender.firstName} sent you a Date Invitation. Open Dates & invitations to accept or decline.`,
    link: `/bookings?memberInvite=${inv.id}`,
    read: false,
    createdAt: nowIso,
  });

  save(db);
  emit("member_invitations");
  emit("notifications");
  return hydrateMemberInvitation(db, inv);
}

export function listMyMemberDateInvitations(userId: string): MemberDateInvitation[] {
  if (!userId?.trim()) return [];
  const db = load();
  return db.memberDateInvitations
    .filter((inv) => inv.senderId === userId || inv.recipientId === userId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((inv) => hydrateMemberInvitation(db, inv));
}

export function respondToMemberDateInvitation(
  invitationId: string,
  userId: string,
  accept: boolean,
): MemberDateInvitation {
  if (!userId?.trim()) {
    throw new Error("NOT_AUTHENTICATED: Sign in to respond.");
  }
  const db = load();
  const inv = db.memberDateInvitations.find((x) => x.id === invitationId);
  if (!inv) {
    throw new Error("INVITATION_NOT_FOUND: Date Invitation not found.");
  }
  if (inv.recipientId !== userId) {
    throw new Error(
      "PERMISSION_DENIED: Only the invited member can respond to this Date Invitation.",
    );
  }
  if (inv.status !== "pending") {
    throw new Error(`ALREADY_RESPONDED: This Date Invitation has already been ${inv.status}.`);
  }
  if (accept && isPairBlockedInDb(db, inv.senderId, inv.recipientId)) {
    throw new Error("USER_BLOCKED: Cannot accept an invitation from a blocked member.");
  }

  const recipient = db.users.find((u) => u.id === userId);
  const recipientName = recipient?.firstName ?? "A member";
  const nowIso = new Date().toISOString();

  inv.status = accept ? "accepted" : "declined";
  inv.respondedAt = nowIso;
  inv.updatedAt = nowIso;

  db.notifications.unshift({
    id: uid("n"),
    userId: inv.senderId,
    kind: "date_invitation",
    title: accept
      ? `${recipientName} accepted your Date Invitation`
      : `${recipientName} declined your Date Invitation`,
    body: accept
      ? "Choose Make a Reservation at a Datevra café or Manage by Own to plan your date."
      : `${recipientName} respectfully declined your Date Invitation.`,
    link: `/bookings?memberInvite=${inv.id}`,
    read: false,
    createdAt: nowIso,
  });

  save(db);
  emit("member_invitations");
  emit("notifications");
  return hydrateMemberInvitation(db, inv);
}

export function chooseDateInvitationManageByOwn(
  invitationId: string,
  userId: string,
): MemberDateInvitation {
  if (!userId?.trim()) {
    throw new Error("NOT_AUTHENTICATED: Sign in required.");
  }
  const db = load();
  const inv = db.memberDateInvitations.find((x) => x.id === invitationId);
  if (!inv) {
    throw new Error("INVITATION_NOT_FOUND: Date Invitation not found.");
  }
  if (inv.senderId !== userId && inv.recipientId !== userId) {
    throw new Error(
      "PERMISSION_DENIED: Only participants of this invitation can update its arrangement.",
    );
  }
  if (inv.status !== "accepted") {
    throw new Error("INVITATION_NOT_ACCEPTED: Only accepted Date Invitations can be arranged.");
  }
  const hasReservation =
    inv.arrangement === "reservation_requested" ||
    db.dateInvitationReservations.some((r) => r.invitationId === inv.id);
  if (hasReservation) {
    throw new Error(
      "RESERVATION_ALREADY_EXISTS: A café reservation request already exists for this invitation.",
    );
  }

  // Idempotent guard — no duplicate notification
  if (inv.arrangement === "manage_by_own") {
    return hydrateMemberInvitation(db, inv);
  }

  const actor = db.users.find((u) => u.id === userId);
  const otherId = inv.senderId === userId ? inv.recipientId : inv.senderId;
  const nowIso = new Date().toISOString();

  inv.arrangement = "manage_by_own";
  inv.arrangementSelectedBy = userId;
  inv.arrangementSelectedAt = nowIso;
  inv.updatedAt = nowIso;

  db.notifications.unshift({
    id: uid("n"),
    userId: otherId,
    kind: "date_invitation",
    title: "Date will be managed independently",
    body: `${actor?.firstName ?? "Your date"} selected Manage by Own for your accepted Date Invitation. No café reservation request was submitted.`,
    link: `/bookings?memberInvite=${inv.id}`,
    read: false,
    createdAt: nowIso,
  });

  save(db);
  emit("member_invitations");
  emit("notifications");
  return hydrateMemberInvitation(db, inv);
}

function isValidIsoCalendarDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function submitDateInvitationReservation(
  input: SubmitDateInvitationReservationInput,
  userId: string,
): DateInvitationReservation {
  if (!userId?.trim()) {
    throw new Error("NOT_AUTHENTICATED: Sign in to request a café reservation.");
  }
  const db = load();
  const inv = db.memberDateInvitations.find((x) => x.id === input.invitationId);
  if (!inv) {
    throw new Error("INVITATION_NOT_FOUND: Date Invitation not found.");
  }
  if (inv.senderId !== userId && inv.recipientId !== userId) {
    throw new Error(
      "PERMISSION_DENIED: Only participants of this invitation can submit a reservation request.",
    );
  }
  if (inv.status !== "accepted") {
    throw new Error(
      "INVITATION_NOT_ACCEPTED: Reservations can only be requested for accepted Date Invitations.",
    );
  }
  if (inv.arrangement === "manage_by_own") {
    throw new Error(
      "ARRANGEMENT_ALREADY_CHOSEN: This accepted invitation is already set to Manage by Own.",
    );
  }
  if (db.dateInvitationReservations.some((r) => r.invitationId === inv.id)) {
    throw new Error(
      "RESERVATION_ALREADY_EXISTS: A reservation request has already been submitted for this Date Invitation.",
    );
  }

  const cafe = db.cafes.find((c) => c.id === input.cafeId.trim());
  if (!cafe) {
    throw new Error("CAFE_NOT_FOUND: Selected café does not exist.");
  }

  const cleanDate = (input.reservationDate ?? "").trim();
  if (!isValidIsoCalendarDate(cleanDate)) {
    throw new Error("INVALID_DATE: Reservation date must be a valid YYYY-MM-DD date.");
  }
  const todayIso = new Date().toISOString().slice(0, 10);
  if (cleanDate < todayIso) {
    throw new Error("INVALID_DATE: Reservation date cannot be in the past.");
  }

  const cleanTime = (input.preferredTime ?? "").trim();
  if (cleanTime.length < 2 || cleanTime.length > 40) {
    throw new Error("INVALID_TIME: Please select a valid preferred time.");
  }

  const guests = Math.floor(Number(input.guestCount));
  if (!Number.isFinite(guests) || guests < 1 || guests > 10) {
    throw new Error("INVALID_GUEST_COUNT: Number of guests must be between 1 and 10.");
  }

  const cleanNotes = (input.specialRequests ?? "").trim();
  if (cleanNotes.length > 1000) {
    throw new Error("NOTES_TOO_LONG: Special requests must be 1000 characters or fewer.");
  }

  const actor = db.users.find((u) => u.id === userId);
  const sender = db.users.find((u) => u.id === inv.senderId);
  const recipient = db.users.find((u) => u.id === inv.recipientId);
  const nowIso = new Date().toISOString();

  const reservation: DateInvitationReservation = {
    id: uid("dirsv"),
    invitationId: inv.id,
    senderId: inv.senderId,
    recipientId: inv.recipientId,
    requestedByUserId: userId,
    senderName: sender?.firstName ?? "Member",
    recipientName: recipient?.firstName ?? "Member",
    requestedByName: actor?.firstName ?? "Member",
    cafeId: cafe.id,
    cafeName: cafe.name,
    cafeCity: cafe.city,
    reservationDate: cleanDate,
    preferredTime: cleanTime,
    guestCount: guests,
    specialRequests: cleanNotes,
    status: "pending",
    adminNote: "",
    reviewedByAdminId: null,
    reviewedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  db.dateInvitationReservations.unshift(reservation);
  inv.arrangement = "reservation_requested";
  inv.arrangementSelectedBy = userId;
  inv.arrangementSelectedAt = nowIso;
  inv.updatedAt = nowIso;

  const notifBody = `${actor?.firstName ?? "A participant"} requested a table at ${cafe.name} for ${cleanDate} at ${cleanTime} (${guests} guests). Status: Pending review.`;
  for (const targetUid of [inv.senderId, inv.recipientId]) {
    db.notifications.unshift({
      id: uid("n"),
      userId: targetUid,
      kind: "booking",
      title: `Reservation request submitted — ${cafe.name}`,
      body: notifBody,
      link: `/bookings?memberInvite=${inv.id}`,
      read: false,
      createdAt: nowIso,
    });
  }

  save(db);
  emit("member_invitations");
  emit("invitation_reservations");
  emit("notifications");
  return { ...reservation };
}

export function adminListInvitationReservations(adminId: string): DateInvitationReservation[] {
  const db = load();
  const adminUser = db.users.find((u) => u.id === adminId);
  if (!adminId || (adminId !== "admin-1" && !adminUser?.isAdmin)) {
    throw new Error("PERMISSION_DENIED: Administrator privileges required.");
  }
  const orderRank: Record<DateInvitationReservationStatus, number> = {
    pending: 0,
    approved: 1,
    confirmed: 2,
    rejected: 3,
    cancelled: 4,
  };
  return db.dateInvitationReservations
    .map((r) => {
      const sender = db.users.find((u) => u.id === r.senderId);
      const recipient = db.users.find((u) => u.id === r.recipientId);
      const reqBy = db.users.find((u) => u.id === r.requestedByUserId);
      const cafe = db.cafes.find((c) => c.id === r.cafeId);
      return {
        ...r,
        senderName: r.senderName ?? sender?.firstName ?? "Member",
        recipientName: r.recipientName ?? recipient?.firstName ?? "Member",
        requestedByName: r.requestedByName ?? reqBy?.firstName ?? "Member",
        cafeCity: r.cafeCity ?? cafe?.city ?? "",
      };
    })
    .sort((a, b) => {
      const rd = orderRank[a.status] - orderRank[b.status];
      return rd !== 0 ? rd : b.createdAt.localeCompare(a.createdAt);
    });
}

export function adminUpdateInvitationReservationStatus(
  reservationId: string,
  status: DateInvitationReservationStatus,
  adminId: string,
  adminNote?: string | null,
): DateInvitationReservation {
  const db = load();
  const adminUser = db.users.find((u) => u.id === adminId);
  if (!adminId || (adminId !== "admin-1" && !adminUser?.isAdmin)) {
    throw new Error("PERMISSION_DENIED: Administrator privileges required.");
  }
  const validStatuses: DateInvitationReservationStatus[] = [
    "pending",
    "approved",
    "confirmed",
    "rejected",
    "cancelled",
  ];
  if (!validStatuses.includes(status)) {
    throw new Error(
      "INVALID_STATUS: Status must be pending, approved, confirmed, rejected, or cancelled.",
    );
  }

  const res = db.dateInvitationReservations.find((r) => r.id === reservationId);
  if (!res) {
    throw new Error("RESERVATION_NOT_FOUND: Reservation request not found.");
  }

  const prevStatus = res.status;
  const nowIso = new Date().toISOString();
  const nextNote =
    adminNote === undefined || adminNote === null
      ? res.adminNote
      : adminNote.trim().slice(0, 1000);

  res.status = status;
  res.adminNote = nextNote;
  res.reviewedByAdminId = adminId;
  res.reviewedAt = nowIso;
  res.updatedAt = nowIso;

  db.activity.unshift({
    id: uid("al"),
    actorId: adminId,
    actorRole: "admin",
    action: "invitation_reservation.status",
    detail: `Reservation ${res.id} at ${res.cafeName}: ${prevStatus} -> ${status}${nextNote ? ` (${nextNote})` : ""}`,
    createdAt: nowIso,
  });

  // Notify both participants only when status changed (avoid duplicate spam)
  if (prevStatus !== status) {
    const label = status.charAt(0).toUpperCase() + status.slice(1);
    const body = `Your reservation request at ${res.cafeName} on ${res.reservationDate} at ${res.preferredTime} is now ${status}.${nextNote ? ` Note: ${nextNote}` : ""}`;
    for (const targetUid of [res.senderId, res.recipientId]) {
      db.notifications.unshift({
        id: uid("n"),
        userId: targetUid,
        kind: "booking",
        title: `Reservation ${label} — ${res.cafeName}`,
        body,
        link: `/bookings?memberInvite=${res.invitationId}`,
        read: false,
        createdAt: nowIso,
      });
    }
  }

  save(db);
  emit("member_invitations");
  emit("invitation_reservations");
  emit("notifications");
  return { ...res };
}

