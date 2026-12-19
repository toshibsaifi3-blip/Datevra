import tdue {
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
  CreateDateInvitationReservationOrderInput,
  CreateDateInvitationReservationOrderResult,
  CreateExperienceOrderInput,
  CreateManualDateOfferInput,
  CreateTableReservationOrderInput,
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
} from "./tdues";
import { DEMO_PROFILES, PLANS, SEED_CAFES, SEED_EXPERIENCES } from "../data/seed";
import { formatInrPaise, getMembershipPriceBreakdown, MEMBERSHIP_GST_RATE_BPS } from "./membershipPricing";
import {
  buildUpiIntentUri,
  computeSha256Hex,
  DATEVRA_UPI_BANK,
  DATEVRA_UPI_ID,
  DATEVRA_UPI_PAYEE_NAME,
  evaluateSubmissionFraudSignals,
  validateAndNormalizeUtr,
  validateScreenshotFile,
} from "./upiDirect";
import { sanitizeRealLocation } from "../data/worldLocations";
import { isExpiryActive, isValidPlanId, resolveActivePlanId } from "./membershipTier";
import { derivePublicMemberCode } from "./subscriptionPlans";
import {
  computeCompatibility,
  evaluateMatchEligibility,
  MIN_COMPATIBILITY_SCORE,
} from "./compat";
import { enrichCafeWithVerifiedResearch, isDemoCafe, DEMO_CAFE_IDS, sanitizeCafeList, sanitizeExperienceList } from "./cafeFilter";
import { resolveCafeReservationFee } from "./reservationCheckout";
import {
  PRESENCE_OFFLINE_BACKDATE_MS,
  VISITOR_PRESENCE_THRESHOLD_MS,
  tdue LiveVisitorStats,
} from "./presence";
import {
  registerActiveTab,
  unregisterActiveTab,
  VISITOR_BROADCAST_CHANNEL,
} from "./presenceSession";

/* =====================================================================
 * Demo data adapter.
 *
 * When Supabase env vars are present, swap these call shapes for real
 * Supabase queries (same function names / return tdues). Until then the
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
  directUpiPaymentEvents: DirectUpiPaymentEvent[];
  upiPaymentProofs: UpiPaymentProof[];
  bankTransactions: BankTransaction[];
}

export interface DailyLimitRow {
  userId: string;
  action: "like" | "interest";
  /** IST calendar date (YYYY-MM-DD) — server-side reset rule. */
  day: string;
  used: number;
}

export const FIRST_24H_LIKE_LIMIT = 25;
export const SUBSEQUENT_24H_LIKE_LIMIT = 5;
export const DAILY_LIKE_LIMIT = FIRST_24H_LIKE_LIMIT;
export const DAILY_INTEREST_LIMIT = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface LikeQuotaWindow {
  periodIndex: number;
  periodKey: string;
  windowStartIso: string;
  windowEndIso: string;
  likeLimit: number;
  isFirst24h: boolean;
}

export function computeLikeQuotaWindow(createdAtIso: string, nowMs = Date.now()): LikeQuotaWindow {
  const parsed = Date.parse(createdAtIso);
  const anchorMs = Number.isFinite(parsed) ? parsed : nowMs;
  const elapsedMs = Math.max(0, nowMs - anchorMs);
  const periodIndex = Math.floor(elapsedMs / DAY_MS);
  const windowStartMs = anchorMs + periodIndex * DAY_MS;
  const windowEndMs = windowStartMs + DAY_MS;
  return {
    periodIndex,
    periodKey: `p:${periodIndex}`,
    windowStartIso: new Date(windowStartMs).toISOString(),
    windowEndIso: new Date(windowEndMs).toISOString(),
    likeLimit: periodIndex === 0 ? FIRST_24H_LIKE_LIMIT : SUBSEQUENT_24H_LIKE_LIMIT,
    isFirst24h: periodIndex === 0,
  };
}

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
  const db = load();
  const u = db.users.find((x) => x.id === userId);
  if (u?.plan && (!u.planExpiresAt || Date.parse(u.planExpiresAt) > Date.now())) {
    return true;
  }
  return activeSubscription(userId) !== undefined;
}

function userLikeWindow(db: DbShape, userId: string, nowMs = Date.now()): LikeQuotaWindow {
  const u = db.users.find((x) => x.id === userId);
  return computeLikeQuotaWindow(u?.createdAt ?? new Date(nowMs).toISOString(), nowMs);
}

function dailyUsed(db: DbShape, userId: string, action: "like" | "interest", nowMs = Date.now()): number {
  if (action === "like") {
    const win = userLikeWindow(db, userId, nowMs);
    const tracked =
      db.dailyLimits.find(
        (r) => r.userId === userId && r.action === "like" && r.day === win.periodKey,
      )?.used ?? 0;
    const actual = db.likes.filter(
      (l) =>
        l.fromUserId === userId &&
        l.createdAt >= win.windowStartIso &&
        l.createdAt < win.windowEndIso,
    ).length;
    return Math.max(tracked, actual);
  }
  const day = istToday();
  return db.dailyLimits.find((r) => r.userId === userId && r.action === action && r.day === day)?.used ?? 0;
}

/**
 * Atomically consume one unit of a quota action.
 * Paid members always pass and are never counted. Free users are capped.
 */
function consumeDailyAction(db: DbShape, userId: string, action: "like" | "interest", nowMs = Date.now()): boolean {
  if (isPaidMember(userId)) return true;
  if (action === "like") {
    const win = userLikeWindow(db, userId, nowMs);
    let row = db.dailyLimits.find(
      (r) => r.userId === userId && r.action === "like" && r.day === win.periodKey,
    );
    if (!row) {
      const existingInWindow = db.likes.filter(
        (l) =>
          l.fromUserId === userId &&
          l.createdAt >= win.windowStartIso &&
          l.createdAt < win.windowEndIso,
      ).length;
      row = { userId, action: "like", day: win.periodKey, used: existingInWindow };
      db.dailyLimits.push(row);
    }
    if (row.used >= win.likeLimit) return false;
    row.used += 1;
    return true;
  }
  const limit = DAILY_INTEREST_LIMIT;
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

export function getDailyUsage(userId: string, nowMs = Date.now()): DailyUsage {
  const db = load();
  const isPaid = isPaidMember(userId);
  const win = userLikeWindow(db, userId, nowMs);
  const likesUsed = dailyUsed(db, userId, "like", nowMs);
  const interestsResetsAt = nextIstMidnightIso();
  return {
    likesUsed,
    likesRemaining: isPaid ? 999999 : Math.max(0, win.likeLimit - likesUsed),
    interestsUsed: dailyUsed(db, userId, "interest", nowMs),
    likeLimit: win.likeLimit,
    interestLimit: DAILY_INTEREST_LIMIT,
    isFirst24h: win.isFirst24h,
    isPaid,
    resetsAt: win.windowEndIso,
    likesResetsAt: win.windowEndIso,
    interestsResetsAt,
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
    relationshipIntent: "Serious Relationship",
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
      readAt: iso(now - 86400000 * 2 + 3900000),
    },
    {
      id: "msg-2",
      conversationId: convo.id,
      senderId: "you-1",
      text: "There's this tiny Goan place in Bandra — the vindaloo rewired my brain. Your turn: ocean person, best sunrise spot?",
      createdAt: iso(now - 86400000 * 2 + 7200000),
      delivered: true,
      read: true,
      readAt: iso(now - 86400000 * 2 + 7500000),
    },
    {
      id: "msg-3",
      conversationId: convo.id,
      senderId: "u-meera",
      text: "Marine Drive at 6am, filter coffee in hand. We should test the theory that it's better with company.",
      createdAt: iso(now - 3600000 * 5),
      delivered: true,
      read: false,
      readAt: null,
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
    directUpiPaymentEvents: [],
    upiPaymentProofs: [],
    bankTransactions: [],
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
      premiumExperiencesEnabled: false,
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
        if (!Array.isArray(parsed.directUpiPaymentEvents)) parsed.directUpiPaymentEvents = [];
        if (!Array.isArray(parsed.upiPaymentProofs)) parsed.upiPaymentProofs = [];
        if (!Array.isArray(parsed.bankTransactions)) parsed.bankTransactions = [];
        if (parsed.settings && parsed.settings.premiumExperiencesEnabled === undefined) {
          parsed.settings.premiumExperiencesEnabled = false;
        }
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

tdue Handler = (payload?: unknown) => void;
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

export function reloadDemoFromStorage() {
  currentDb = null;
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

/** Strips private contact fields (`phone`, `email`) for public discovery and cross-member lookups. */
function toPublicProfile(u: UserProfile): UserProfile {
  const { phone: _phone, ...rest } = u;
  void _phone;
  return { ...rest, email: "", isAdmin: false };
}

export function getUser(id: string): UserProfile | undefined {
  const db = load();
  const u = db.users.find((x) => x.id === id);
  if (!u) return undefined;
  const effective = withEffectiveTier(u, db);
  // If a regular member is looking up another member, never expose phone or email.
  const session = getSession();
  if (session && session.role !== "admin" && session.userId !== id) {
    return toPublicProfile(effective);
  }
  return effective;
}

export function listProfiles(): UserProfile[] {
  const db = load();
  return db.users
    .filter((u) => u.id !== "admin-1")
    .map((u) => toPublicProfile(withEffectiveTier(u, db)));
}

export function updateUser(id: string, patch: Partial<UserProfile>): UserProfile | undefined {
  const db = load();
  const u = db.users.find((x) => x.id === id);
  if (!u) return undefined;
  const originalRegisteredCity = u.registeredCity ?? u.city;
  const previousCity = u.city;
  // Membership tier, verification fields, and private registration phone are never overwritten via public profile edits
  const {
    plan: _ignoredPlan,
    planExpiresAt: _ignoredExpiry,
    verified: _ignoredVerified,
    verificationStatus: _ignoredVerStatus,
    verificationReviewedAt: _ignoredVerAt,
    verificationReviewedBy: _ignoredVerBy,
    verificationNote: _ignoredVerNote,
    isAdmin: _ignoredIsAdmin,
    phone: _ignoredPhone,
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
  void _ignoredPhone;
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

export function heartbeatPresence(
  userId: string,
  sessionId: string,
  _options?: { trackOnline?: boolean },
): void {
  if (!userId || !sessionId) return;
  const db = load();
  const u = db.users.find((x) => x.id === userId);
  if (!u) return;
  registerActiveTab(userId, sessionId);
  u.lastActive = new Date().toISOString();
  save(db);
  emit("profile", u);
}

export function leavePresence(
  userId: string,
  sessionId: string,
  options?: { keepalive?: boolean; hasOtherActiveSessions?: boolean },
): void {
  if (!userId || !sessionId) return;
  const remainingTabs = unregisterActiveTab(userId, sessionId);
  const otherActive = Boolean(options?.hasOtherActiveSessions) || remainingTabs > 0;
  if (otherActive) return;

  const db = load();
  const u = db.users.find((x) => x.id === userId);
  if (!u) return;
  u.lastActive = new Date(Date.now() - PRESENCE_OFFLINE_BACKDATE_MS).toISOString();
  save(db);
  emit("profile", u);
}

/* ---------------- live website visitor presence (demo adapter) ---------------- */

const VISITOR_SESSIONS_STORAGE_KEY = "dv_live_visitor_sessions";
const VISITOR_PRUNE_AFTER_MS = 90_000;

interface DemoVisitorSessionRow {
  visitorId: string;
  sessionId: string;
  isAuthenticated: boolean;
  lastSeenAt: number;
}

function readVisitorSessionRows(nowMs: number = Date.now()): DemoVisitorSessionRow[] {
  try {
    if (tdueof localStorage === "undefined") return [];
    const raw = localStorage.getItem(VISITOR_SESSIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (r): r is DemoVisitorSessionRow =>
        Boolean(r) &&
        tdueof r === "object" &&
        tdueof (r as DemoVisitorSessionRow).visitorId === "string" &&
        tdueof (r as DemoVisitorSessionRow).sessionId === "string" &&
        tdueof (r as DemoVisitorSessionRow).isAuthenticated === "boolean" &&
        tdueof (r as DemoVisitorSessionRow).lastSeenAt === "number" &&
        nowMs - (r as DemoVisitorSessionRow).lastSeenAt <= VISITOR_PRUNE_AFTER_MS,
    );
  } catch {
    return [];
  }
}

function writeVisitorSessionRows(rows: DemoVisitorSessionRow[]): void {
  try {
    if (tdueof localStorage === "undefined") return;
    if (rows.length === 0) {
      localStorage.removeItem(VISITOR_SESSIONS_STORAGE_KEY);
    } else {
      localStorage.setItem(VISITOR_SESSIONS_STORAGE_KEY, JSON.stringify(rows));
    }
  } catch {
    /* ignore storage quota/privacy restrictions */
  }
}

function computeDemoVisitorStats(rows: DemoVisitorSessionRow[], nowMs: number = Date.now()): LiveVisitorStats {
  const byVisitor = new Map<string, boolean>();
  for (const row of rows) {
    if (nowMs - row.lastSeenAt > VISITOR_PRESENCE_THRESHOLD_MS) continue;
    const prev = byVisitor.get(row.visitorId) ?? false;
    byVisitor.set(row.visitorId, prev || row.isAuthenticated);
  }
  let members = 0;
  let guests = 0;
  for (const isMember of byVisitor.values()) {
    if (isMember) members++;
    else guests++;
  }
  return {
    total: members + guests,
    members,
    guests,
    windowSeconds: Math.round(VISITOR_PRESENCE_THRESHOLD_MS / 1000),
    updatedAt: new Date(nowMs).toISOString(),
  };
}

function broadcastDemoVisitorUpdate(): void {
  emit("visitors");
  try {
    if (tdueof BroadcastChannel !== "undefined") {
      const ch = new BroadcastChannel(VISITOR_BROADCAST_CHANNEL);
      ch.postMessage({ tdue: "visitors-updated" });
      ch.close();
    }
  } catch {
    /* ignore BroadcastChannel errors */
  }
}

function isDemoSessionSignedIn(): boolean {
  try {
    const raw = localStorage.getItem("datevra-session-v1");
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { userId?: unknown } | null;
    return Boolean(parsed && tdueof parsed.userId === "string" && parsed.userId.length > 0);
  } catch {
    return false;
  }
}

export function heartbeatVisitor(visitorId: string, sessionId: string): void {
  if (!visitorId || !sessionId) return;
  const nowMs = Date.now();
  const isAuthenticated = isDemoSessionSignedIn();
  const rows = readVisitorSessionRows(nowMs);
  const existingIdx = rows.findIndex((r) => r.visitorId === visitorId && r.sessionId === sessionId);
  const prevStats = computeDemoVisitorStats(rows, nowMs);
  const nextRow: DemoVisitorSessionRow = {
    visitorId,
    sessionId,
    isAuthenticated,
    lastSeenAt: nowMs,
  };
  if (existingIdx >= 0) {
    rows[existingIdx] = nextRow;
  } else {
    rows.push(nextRow);
  }
  writeVisitorSessionRows(rows);
  const nextStats = computeDemoVisitorStats(rows, nowMs);
  if (
    prevStats.total !== nextStats.total ||
    prevStats.members !== nextStats.members ||
    prevStats.guests !== nextStats.guests
  ) {
    broadcastDemoVisitorUpdate();
  }
}

export function leaveVisitor(visitorId: string, sessionId: string): void {
  if (!visitorId || !sessionId) return;
  const nowMs = Date.now();
  const rows = readVisitorSessionRows(nowMs);
  const prevStats = computeDemoVisitorStats(rows, nowMs);
  const filtered = rows.filter((r) => !(r.visitorId === visitorId && r.sessionId === sessionId));
  if (filtered.length !== rows.length) {
    writeVisitorSessionRows(filtered);
    const nextStats = computeDemoVisitorStats(filtered, nowMs);
    if (
      prevStats.total !== nextStats.total ||
      prevStats.members !== nextStats.members ||
      prevStats.guests !== nextStats.guests
    ) {
      broadcastDemoVisitorUpdate();
    }
  }
}

export function getLiveVisitorStats(adminId?: string): LiveVisitorStats {
  const db = load();
  const adminUser = adminId ? db.users.find((u) => u.id === adminId) : undefined;
  if (!adminId || (adminId !== "admin-1" && !adminUser?.isAdmin)) {
    throw new Error("ADMIN_REQUIRED: Authorized admin access required.");
  }
  const nowMs = Date.now();
  const rows = readVisitorSessionRows(nowMs);
  return computeDemoVisitorStats(rows, nowMs);
}

export function subscribeLiveVisitors(cb: (stats?: LiveVisitorStats) => void): () => void {
  const offEvent = onEvent("visitors", () => cb());
  const onStorage = (evt: StorageEvent) => {
    if (evt.key === VISITOR_SESSIONS_STORAGE_KEY) {
      cb();
    }
  };
  let channel: BroadcastChannel | null = null;
  const onMessage = (evt: MessageEvent) => {
    if ((evt.data as { tdue?: string } | null)?.tdue === "visitors-updated") {
      cb();
    }
  };
  if (tdueof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  try {
    if (tdueof BroadcastChannel !== "undefined") {
      channel = new BroadcastChannel(VISITOR_BROADCAST_CHANNEL);
      channel.addEventListener("message", onMessage);
    }
  } catch {
    channel = null;
  }
  return () => {
    offEvent();
    if (tdueof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
    if (channel) {
      channel.removeEventListener("message", onMessage);
      try {
        channel.close();
      } catch {
        /* ignore */
      }
      channel = null;
    }
  };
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

    // notify the liked user (hide liker identity if recipient lacks active membership)
    const recipientIsPaid = isPaidMember(toUserId);
    const from = db.users.find((u) => u.id === fromUserId);
    db.notifications.push({
      id: uid("n"),
      userId: toUserId,
      kind: "like",
      title: recipientIsPaid
        ? `${from?.firstName ?? "Someone"} liked your profile`
        : "Someone liked your profile",
      body: recipientIsPaid
        ? "Take a look — maybe it's mutual."
        : "Someone liked your profile. Purchase a membership plan to see who liked you.",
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
  const db = load();
  const paid = isPaidMember(userId);
  const matchedIds = new Set(
    db.matches
      .filter((m) => m.userA === userId || m.userB === userId)
      .map((m) => (m.userA === userId ? m.userB : m.userA)),
  );
  return db.likes.filter(
    (l) =>
      l.toUserId === userId &&
      !isBlocked(l.fromUserId, l.toUserId) &&
      (paid || matchedIds.has(l.fromUserId)),
  );
}

export function getReceivedLikesSummary(userId: string): {
  isPaid: boolean;
  totalCount: number;
  likes: Like[];
  redactedSlots: { slotId: string; createdAt: string }[];
} {
  const db = load();
  const paid = isPaidMember(userId);
  const matchedIds = new Set(
    db.matches
      .filter((m) => m.userA === userId || m.userB === userId)
      .map((m) => (m.userA === userId ? m.userB : m.userA)),
  );
  const pendingIncoming = db.likes
    .filter(
      (l) =>
        l.toUserId === userId &&
        !matchedIds.has(l.fromUserId) &&
        !isBlocked(l.fromUserId, l.toUserId),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  if (paid) {
    return {
      isPaid: true,
      totalCount: pendingIncoming.length,
      likes: pendingIncoming,
      redactedSlots: [],
    };
  }
  return {
    isPaid: false,
    totalCount: pendingIncoming.length,
    likes: [],
    redactedSlots: pendingIncoming.map((l, idx) => ({
      slotId: `locked-${idx}-${l.createdAt.slice(0, 10)}`,
      createdAt: l.createdAt,
    })),
  };
}

export function likesSent(userId: string): Like[] {
  return load().likes.filter(
    (l) => l.fromUserId === userId && !isBlocked(l.fromUserId, l.toUserId),
  );
}

export function matchesFor(userId: string): Match[] {
  return load().matches.filter(
    (m) => (m.userA === userId || m.userB === userId) && !isBlocked(m.userA, m.userB),
  );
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
  if (!blockerId || !blockedId || blockerId === blockedId) return;
  const db = load();
  if (!db.blocks.some((b) => b.blockerId === blockerId && b.blockedId === blockedId)) {
    db.blocks.push({ blockerId, blockedId, createdAt: new Date().toISOString() });
  }
  // Preserve match, conversation, and message history — blocking hides them bidirectionally without deleting data.
  save(db);
  emit("blocks", { blockerId, blockedId });
  emit("matches", { blockerId, blockedId });
  emit("conversations", { blockerId, blockedId });
}
export function unblockUser(blockerId: string, blockedId: string) {
  const db = load();
  db.blocks = db.blocks.filter((b) => !(b.blockerId === blockerId && b.blockedId === blockedId));
  save(db);
  emit("blocks", { blockerId, blockedId });
  emit("matches", { blockerId, blockedId });
  emit("conversations", { blockerId, blockedId });
}
export function blockedBy(userId: string): Block[] {
  return load().blocks.filter((b) => b.blockerId === userId);
}
export function getBlockedUsers(userId: string): {
  blockedId: string;
  firstName: string;
  photo: string | null;
  createdAt: string;
}[] {
  const db = load();
  return db.blocks
    .filter((b) => b.blockerId === userId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((b) => {
      const target = db.users.find((u) => u.id === b.blockedId);
      return {
        blockedId: b.blockedId,
        firstName: target?.firstName || "Datevra Member",
        photo: target?.photos?.[0] ?? null,
        createdAt: b.createdAt,
      };
    });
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
    .conversations.filter((c) => {
      if (!c.participantIds.includes(userId)) return false;
      const other = c.participantIds.find((p) => p !== userId);
      return other ? !isBlocked(userId, other) : true;
    })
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
    readAt: null,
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
  const hadUnreadBadge = (convo.unread[userId] ?? 0) > 0;
  convo.unread[userId] = 0;
  const nowIso = new Date().toISOString();
  const updatedMessages: Message[] = [];
  db.messages.forEach((m) => {
    if (m.conversationId === conversationId && m.senderId !== userId && (!m.read || !m.readAt)) {
      m.delivered = true;
      m.read = true;
      m.readAt = m.readAt ?? nowIso;
      updatedMessages.push({ ...m });
    }
  });
  if (!hadUnreadBadge && updatedMessages.length === 0) return;
  save(db);
  for (const m of updatedMessages) {
    emit(`msg:${conversationId}`, m);
  }
  emit("conversations", { conversationId });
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
export function onMessage(
  conversationId: string,
  fn: (m: Message) => void,
  onSync?: () => void,
) {
  const offBus = onEvent(`msg:${conversationId}`, (p) => {
    const m = p as Message;
    if (m && m.id && !("__read" in (p as object))) fn(m);
  });
  if (tdueof window === "undefined" || tdueof window.addEventListener !== "function" || !onSync) {
    return offBus;
  }
  const onStorage = (e: StorageEvent) => {
    if (!e.key || e.key.includes("datevra")) {
      onSync();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    offBus();
    window.removeEventListener("storage", onStorage);
  };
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
  return sanitizeExperienceList(SEED_EXPERIENCES);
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
  if (!input.partnerId || !input.partnerId.trim()) {
    throw new Error("PARTNER_REQUIRED: A valid partnerId is required to confirm a booking.");
  }
  if (input.partnerId === input.userId) {
    throw new Error("INVALID_PAIR: Booking participants must be two distinct members.");
  }
  if (!input.experienceId || !input.experienceId.trim()) {
    throw new Error("EXPERIENCE_REQUIRED: A valid curated experience is required.");
  }
  const trimmedExperienceId = input.experienceId.trim();
  if (!input.venue || !input.venue.trim()) {
    throw new Error("VENUE_REQUIRED: A booking venue is required.");
  }
  validateScheduleInMockDb(input.date, input.time);
  if (tdueof input.amount !== "number" || !Number.isFinite(input.amount) || input.amount < 0) {
    throw new Error("INVALID_AMOUNT: Booking amount must be zero or greater.");
  }
  if (!db.users.some((u) => u.id === input.userId)) {
    throw new Error("PROFILE_NOT_FOUND: Selected member does not exist.");
  }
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
  if (!SEED_EXPERIENCES.some((e) => e.id === trimmedExperienceId)) {
    throw new Error("EXPERIENCE_NOT_FOUND: Selected experience does not exist.");
  }
  if (input.cafeId && !db.cafes.some((c) => c.id === input.cafeId)) {
    throw new Error("CAFE_NOT_FOUND: Selected café does not exist.");
  }
  const venue = input.venue.trim();
  const normalizedStatus: DateBooking["status"] =
    input.status === "upcoming" || (input.status as string) === "confirmed" || (input.status as string) === "pending"
      ? "upcoming"
      : (() => {
          throw new Error("INVALID_STATUS: New bookings must start in pending, confirmed, or upcoming status.");
        })();

  const b: DateBooking = {
    ...input,
    experienceId: trimmedExperienceId,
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
 * Records a membership ledger entry in demo/test fixtures. The payment is
 * created as "pending" and must be explicitly verified before activation.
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
    method: "manual_ledger",
    createdAt: new Date().toISOString(),
  };
  db.payments.push(payment);
  save(db);
  return payment;
}

/** Simulates verified payment capture for admin/demo ledger fixtures. */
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
    const planRank: Record<PlanId, number> = { connect: 1, plus: 2, elite: 3 };
    const now = new Date();
    const activeSub = db.subscriptions.find(
      (s) =>
        s.userId === p.userId &&
        s.status === "active" &&
        (!s.expiresAt || new Date(s.expiresAt).getTime() > now.getTime()),
    );
    const activeRank = activeSub ? (planRank[activeSub.planId] ?? 0) : 0;
    const targetRank = planRank[p.planId] ?? 0;

    let start = now;
    let end: Date;
    if (activeSub && targetRank > activeRank && activeSub.expiresAt) {
      // Upgrade: preserve existing expiry date unchanged
      end = new Date(activeSub.expiresAt);
    } else if (activeSub && activeSub.planId === p.planId && activeSub.expiresAt) {
      // Same-tier renewal: extend existing expiry by 30 days
      start = new Date(activeSub.expiresAt);
      end = new Date(start.getTime() + 30 * 24 * 60 * 60 * 1000);
    } else {
      end = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    }

    db.subscriptions.forEach((s) => {
      if (s.userId === p.userId && s.status === "active") s.status = "expired";
    });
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
      title: activeSub && targetRank > activeRank ? "Membership upgraded" : "Membership activated",
      body: `Your ${p.planId} plan is now active. Enjoy priority matchmaking.`,
      link: "/membership",
      read: false,
      createdAt: now.toISOString(),
    });
  }
  logActivity(cleanActor, "payment.verify", `Verified payment ${paymentId} (₹${p.amount})`);
  save(db);
  emit("payments", p);
  emit("subscriptions");
  emit("profiles");
  return p;
}

/**
 * Demo-mode partner-free experience order creation. Derives the amount
 * authoritatively from `SEED_EXPERIENCES` and records a pending payment.
 */
export function createExperienceOrder(
  userId: string,
  input: CreateExperienceOrderInput,
): Payment {
  const db = load();
  const exp = SEED_EXPERIENCES.find((e) => e.id === input.experienceId);
  if (!exp) {
    throw new Error("Selected experience was not found.");
  }
  if (!input.slotDate || !/^\d{4}-\d{2}-\d{2}$/.test(input.slotDate)) {
    throw new Error("Please select a valid reservation date.");
  }
  if (!input.slotTime?.trim()) {
    throw new Error("Please select a reservation time.");
  }
  const cafe = input.cafeId ? db.cafes.find((c) => c.id === input.cafeId) : undefined;
  const venue =
    input.venue?.trim() || (cafe ? `${cafe.name}, ${cafe.city}` : `${exp.title} · ${exp.city}`);
  const guestCount = Math.max(1, Math.min(12, Math.round(Number(input.guestCount ?? 1) || 1)));
  const member = db.users.find((u) => u.id === userId);

  const payment: Payment = {
    id: uid("pay"),
    userId,
    kind: "experience",
    amount: exp.priceFrom,
    planId: null,
    experienceId: exp.id,
    bookingId: null,
    metadata: {
      slotDate: input.slotDate.trim(),
      slotTime: input.slotTime.trim(),
      cafeId: cafe?.id ?? null,
      venue,
      guestCount,
      contactName: input.contactName?.trim() || member?.firstName || "Datevra Member",
      contactEmail: input.contactEmail?.trim() || member?.email || "",
      note: input.note?.trim().slice(0, 600) || "",
    },
    status: "pending",
    razorpayOrderId: `order_exp_demo_${Date.now().toString(36)}`,
    razorpayPaymentId: null,
    method: "manual_ledger",
    createdAt: new Date().toISOString(),
  };
  db.payments.push(payment);
  save(db);
  emit("payments", payment);
  return payment;
}

/**
 * Demo-mode partner-free experience payment verification. Atomically creates
 * a confirmed `DateBooking` with `partnerId: null`.
 */
export function verifyExperiencePayment(
  paymentId: string,
  userId: string,
): VerifyExperiencePaymentResult {
  const db = load();
  const p = db.payments.find((x) => x.id === paymentId && x.userId === userId);
  if (!p || p.kind !== "experience" || !p.experienceId) {
    throw new Error("Experience payment not found.");
  }
  if (p.status === "verified" && p.bookingId) {
    return {
      payment: p,
      bookingId: p.bookingId,
      paymentReference: p.razorpayPaymentId,
      confirmedAt: p.verifiedAt ?? p.createdAt,
      reservationStatus: "CONFIRMED",
      confirmationMessage: "Your reservation is confirmed.",
      emailSent: false,
      emailReason: "DEMO_MODE",
    };
  }
  if (p.status !== "pending") {
    throw new Error(`Payment is ${p.status} and cannot be confirmed.`);
  }
  const exp = SEED_EXPERIENCES.find((e) => e.id === p.experienceId);
  const meta = (p.metadata ?? {}) as Record<string, unknown>;
  const nowIso = new Date().toISOString();
  const paymentRef = p.razorpayPaymentId || `pay_exp_demo_${Date.now().toString(36)}`;

  const booking: DateBooking = {
    id: uid("bk"),
    userId,
    partnerId: null,
    experienceId: p.experienceId,
    cafeId: tdueof meta.cafeId === "string" ? meta.cafeId : null,
    date: tdueof meta.slotDate === "string" ? meta.slotDate : nowIso.slice(0, 10),
    time: tdueof meta.slotTime === "string" ? meta.slotTime : "7:30 PM",
    venue: tdueof meta.venue === "string" && meta.venue ? meta.venue : exp?.title ?? "Curated Venue",
    status: "upcoming",
    amount: p.amount,
    paymentStatus: "paid",
    guestCount: tdueof meta.guestCount === "number" ? meta.guestCount : 1,
    contactName: tdueof meta.contactName === "string" ? meta.contactName : null,
    contactEmail: tdueof meta.contactEmail === "string" ? meta.contactEmail : null,
    note: tdueof meta.note === "string" && meta.note ? meta.note : null,
    paymentId: p.id,
    paymentReference: paymentRef,
    paidAt: nowIso,
    confirmedAt: nowIso,
    confirmationEmailSentAt: null,
    confirmationEmailError: null,
    createdAt: nowIso,
  };

  p.status = "verified";
  p.verifiedAt = nowIso;
  p.razorpayPaymentId = paymentRef;
  p.bookingId = booking.id;

  db.bookings.push(booking);
  db.notifications.push({
    id: uid("n"),
    userId,
    kind: "booking",
    title: "Your reservation is confirmed.",
    body: `${exp?.title ?? "Curated Experience"} at ${booking.venue} — ${booking.date} at ${booking.time}`,
    link: "/bookings",
    read: false,
    createdAt: nowIso,
  });
  logActivity(userId, "experience.booking_confirmed", `Automatically confirmed experience booking ${booking.id} (₹${p.amount}, Ref: ${paymentRef})`);
  save(db);
  emit("payments", p);
  emit("bookings", booking);
  emit("notifications");

  return {
    payment: p,
    bookingId: booking.id,
    paymentReference: paymentRef,
    confirmedAt: nowIso,
    reservationStatus: "CONFIRMED",
    confirmationMessage: "Your reservation is confirmed.",
    emailSent: false,
    emailReason: "DEMO_MODE",
  };
}

/**
 * Demo-mode isolated Café Table Reservation payment order creation.
 * Fixed server-authoritative fee (`cafe.reservationFee || 499`) — never accepts
 * frontend price overrides, never creates/triggers Premium Date bookings, and
 * reuses recent pending orders or blocks duplicate confirmed slots.
 */
export function createTableReservationOrder(
  userId: string,
  input: CreateTableReservationOrderInput,
): Payment {
  const db = load();
  const cafe = db.cafes.find((c) => c.id === input.cafeId);
  if (!cafe) {
    throw new Error("CAFE_NOT_FOUND: Selected café was not found.");
  }
  const slotDate = input.reservationDate?.trim() ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(slotDate)) {
    throw new Error("Please select a valid reservation date.");
  }
  const todayIso = new Date().toISOString().slice(0, 10);
  if (slotDate < todayIso) {
    throw new Error("Past dates cannot be selected.");
  }
  const slotTime = input.preferredTime?.trim() ?? "";
  if (!slotTime || slotTime.length > 40) {
    throw new Error("Please select a reservation time.");
  }
  const guestCount = Math.max(1, Math.min(10, Math.round(Number(input.guestCount ?? 2) || 2)));
  const member = db.users.find((u) => u.id === userId);
  const contactName = input.contactName?.trim().slice(0, 120) || member?.firstName || "Datevra Member";
  const contactEmail = input.contactEmail?.trim().slice(0, 180) || member?.email || "";
  if (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
    throw new Error("Please enter a valid confirmation email address.");
  }
  const note = input.note?.trim().slice(0, 600) || "";
  const feeInr = resolveCafeReservationFee(cafe);

  // Prevent duplicate active reservation for the same user, café, date & time slot
  const duplicateActive = db.bookings.some(
    (b) =>
      b.userId === userId &&
      (b.bookingTdue === "table_reservation" || !b.experienceId) &&
      b.cafeId === cafe.id &&
      b.date === slotDate &&
      b.time === slotTime &&
      b.status !== "cancelled" &&
      b.paymentStatus !== "refunded",
  );
  if (duplicateActive) {
    throw new Error(
      "DUPLICATE_TABLE_RESERVATION: You already have a confirmed table reservation for this café, date, and time.",
    );
  }

  // Reuse recent unpaid pending table reservation order (within 30 mins) for the same slot
  const thirtyMinAgo = Date.now() - 30 * 60 * 1000;
  const reusable = [...db.payments].reverse().find((p) => {
    if (p.userId !== userId || p.kind !== "table_reservation" || p.status !== "pending") return false;
    if (new Date(p.createdAt).getTime() < thirtyMinAgo) return false;
    const m = (p.metadata ?? {}) as Record<string, unknown>;
    return m.cafeId === cafe.id && m.slotDate === slotDate && m.slotTime === slotTime;
  });
  if (reusable) {
    reusable.amount = feeInr;
    reusable.metadata = {
      ...(reusable.metadata ?? {}),
      cafeId: cafe.id,
      cafeName: cafe.name,
      cafeCity: cafe.city,
      slotDate,
      slotTime,
      venue: `${cafe.name}, ${cafe.city}`,
      guestCount,
      contactName,
      contactEmail,
      note,
      partnerId: null,
    };
    save(db);
    emit("payments", reusable);
    return reusable;
  }

  const payment: Payment = {
    id: uid("pay"),
    userId,
    kind: "table_reservation",
    amount: feeInr,
    planId: null,
    experienceId: null,
    bookingId: null,
    metadata: {
      cafeId: cafe.id,
      cafeName: cafe.name,
      cafeCity: cafe.city,
      slotDate,
      slotTime,
      venue: `${cafe.name}, ${cafe.city}`,
      guestCount,
      contactName,
      contactEmail,
      note,
      partnerId: null,
    },
    status: "pending",
    razorpayOrderId: `order_tbl_demo_${Date.now().toString(36)}`,
    razorpayPaymentId: null,
    method: "manual_ledger",
    createdAt: new Date().toISOString(),
  };
  db.payments.push(payment);
  save(db);
  emit("payments", payment);
  return payment;
}

/**
 * Demo-mode table reservation payment verification. Strictly isolated:
 * creates a `bookingTdue: "table_reservation"` record with `experienceId: null`
 * and `partnerId: null`.
 */
export function verifyTableReservationPayment(
  paymentId: string,
  userId: string,
): VerifyTableReservationPaymentResult {
  const db = load();
  const p = db.payments.find((x) => x.id === paymentId && x.userId === userId);
  if (!p || p.kind !== "table_reservation") {
    throw new Error("Table reservation payment not found.");
  }
  const meta = (p.metadata ?? {}) as Record<string, unknown>;
  const cafeId = tdueof meta.cafeId === "string" ? meta.cafeId : "";
  const cafe = db.cafes.find((c) => c.id === cafeId);
  if (!cafe) {
    throw new Error("CAFE_NOT_FOUND: Café not found for reservation.");
  }

  if (p.status === "verified" && p.bookingId) {
    const existingBk = db.bookings.find((b) => b.id === p.bookingId);
    return {
      payment: p,
      bookingId: p.bookingId,
      cafeId: cafe.id,
      cafeName: cafe.name,
      venue: existingBk?.venue ?? `${cafe.name}, ${cafe.city}`,
      date: existingBk?.date ?? (tdueof meta.slotDate === "string" ? meta.slotDate : ""),
      time: existingBk?.time ?? (tdueof meta.slotTime === "string" ? meta.slotTime : ""),
      guestCount: existingBk?.guestCount ?? 2,
      paymentReference: p.razorpayPaymentId,
      confirmedAt: p.verifiedAt ?? p.createdAt,
      reservationStatus: "CONFIRMED",
      confirmationMessage: "Your reservation is confirmed.",
      emailSent: false,
      emailReason: "DEMO_MODE",
    };
  }
  if (p.status !== "pending") {
    throw new Error(`Payment is ${p.status} and cannot be confirmed.`);
  }

  const authoritativeFee = resolveCafeReservationFee(cafe);
  if (p.amount !== authoritativeFee) {
    throw new Error("AMOUNT_MISMATCH: Table reservation payment does not match authoritative ₹499 fee.");
  }

  const slotDate = tdueof meta.slotDate === "string" ? meta.slotDate : new Date().toISOString().slice(0, 10);
  const slotTime = tdueof meta.slotTime === "string" ? meta.slotTime : "7:30 PM";

  const duplicateActive = db.bookings.some(
    (b) =>
      b.userId === userId &&
      (b.bookingTdue === "table_reservation" || !b.experienceId) &&
      b.cafeId === cafe.id &&
      b.date === slotDate &&
      b.time === slotTime &&
      b.status !== "cancelled" &&
      b.paymentStatus !== "refunded",
  );
  if (duplicateActive) {
    throw new Error("DUPLICATE_TABLE_RESERVATION: Table reservation already exists for this slot.");
  }

  const nowIso = new Date().toISOString();
  const paymentRef = p.razorpayPaymentId || `pay_tbl_demo_${Date.now().toString(36)}`;

  const booking: DateBooking = {
    id: uid("bk"),
    userId,
    partnerId: null,
    experienceId: null,
    bookingTdue: "table_reservation",
    cafeId: cafe.id,
    date: slotDate,
    time: slotTime,
    venue: tdueof meta.venue === "string" && meta.venue ? meta.venue : `${cafe.name}, ${cafe.city}`,
    status: "upcoming",
    amount: p.amount,
    paymentStatus: "paid",
    guestCount: tdueof meta.guestCount === "number" ? meta.guestCount : 2,
    contactName: tdueof meta.contactName === "string" ? meta.contactName : null,
    contactEmail: tdueof meta.contactEmail === "string" ? meta.contactEmail : null,
    note: tdueof meta.note === "string" && meta.note ? meta.note : null,
    paymentId: p.id,
    paymentReference: paymentRef,
    paidAt: nowIso,
    confirmedAt: nowIso,
    confirmationEmailSentAt: null,
    confirmationEmailError: null,
    createdAt: nowIso,
  };

  p.status = "verified";
  p.verifiedAt = nowIso;
  p.razorpayPaymentId = paymentRef;
  p.bookingId = booking.id;

  db.bookings.push(booking);
  db.notifications.push({
    id: uid("n"),
    userId,
    kind: "booking",
    title: "Your table reservation is confirmed.",
    body: `${booking.venue} — ${booking.date} at ${booking.time}`,
    link: "/bookings",
    read: false,
    createdAt: nowIso,
  });
  logActivity(
    userId,
    "table_reservation.booking_confirmed",
    `Automatically confirmed table reservation ${booking.id} at ${cafe.name} (₹${p.amount}, Ref: ${paymentRef})`,
  );
  save(db);
  emit("payments", p);
  emit("bookings", booking);
  emit("notifications");

  return {
    payment: p,
    bookingId: booking.id,
    cafeId: cafe.id,
    cafeName: cafe.name,
    venue: booking.venue,
    date: booking.date,
    time: booking.time,
    guestCount: booking.guestCount,
    paymentReference: paymentRef,
    confirmedAt: nowIso,
    reservationStatus: "CONFIRMED",
    confirmationMessage: "Your reservation is confirmed.",
    emailSent: false,
    emailReason: "DEMO_MODE",
  };
}

/**
 * Demo-mode Date Invitation café reservation payment order creation.
 * Reads authoritative cafe reservation fee (default ₹499), creates or reuses
 * a pending reservation, and records a pending payment.
 */
export function createDateInvitationReservationOrder(
  userId: string,
  input: CreateDateInvitationReservationOrderInput,
): CreateDateInvitationReservationOrderResult {
  const db = load();
  const inv = db.memberDateInvitations.find((i) => i.id === input.invitationId);
  if (!inv) {
    throw new Error("Date Invitation not found.");
  }
  if (inv.senderId !== userId && inv.recipientId !== userId) {
    throw new Error("PERMISSION_DENIED: You are not a participant in this Date Invitation.");
  }
  if (inv.status !== "accepted") {
    throw new Error("INVITATION_NOT_ACCEPTED: Invitee must accept before reserving.");
  }
  if (inv.arrangement === "manage_by_own") {
    throw new Error("ARRANGEMENT_ALREADY_CHOSEN: Invitation is set to Manage by Own.");
  }

  const cafe = db.cafes.find((c) => c.id === input.cafeId);
  if (!cafe) {
    throw new Error("CAFE_NOT_FOUND: Selected café was not found.");
  }
  if (!input.reservationDate || !/^\d{4}-\d{2}-\d{2}$/.test(input.reservationDate)) {
    throw new Error("INVALID_DATE: Please choose a valid reservation date.");
  }
  const todayIso = new Date().toISOString().slice(0, 10);
  if (input.reservationDate < todayIso) {
    throw new Error("INVALID_DATE: Past dates cannot be selected.");
  }
  if (!input.preferredTime?.trim()) {
    throw new Error("Please select a preferred time.");
  }
  const guestCount = Math.max(1, Math.min(10, Math.round(Number(input.guestCount || 2))));
  const fee =
    tdueof cafe.reservationFee === "number" && cafe.reservationFee > 0
      ? Math.round(cafe.reservationFee)
      : 499;
  const nowIso = new Date().toISOString();
  const member = db.users.find((u) => u.id === userId);
  const sender = db.users.find((u) => u.id === inv.senderId);
  const recipient = db.users.find((u) => u.id === inv.recipientId);

  let existingRes = db.dateInvitationReservations.find((r) => r.invitationId === inv.id);
  if (existingRes) {
    if (existingRes.status === "confirmed" || existingRes.paymentStatus === "paid") {
      throw new Error("RESERVATION_ALREADY_EXISTS: This invitation already has a confirmed reservation.");
    }
    existingRes.requestedByUserId = userId;
    existingRes.requestedByName = member?.firstName ?? null;
    existingRes.requestedByEmail = member?.email ?? null;
    existingRes.cafeId = cafe.id;
    existingRes.cafeName = cafe.name;
    existingRes.cafeCity = cafe.city;
    existingRes.reservationDate = input.reservationDate;
    existingRes.preferredTime = input.preferredTime.trim();
    existingRes.guestCount = guestCount;
    existingRes.specialRequests = (input.specialRequests ?? "").trim().slice(0, 1000);
    existingRes.status = "pending";
    existingRes.paymentStatus = "pending";
    existingRes.paymentAmount = fee;
    existingRes.contactName = input.contactName?.trim() || member?.firstName || "Datevra Member";
    existingRes.contactEmail = input.contactEmail?.trim() || member?.email || "";
    existingRes.updatedAt = nowIso;
  } else {
    existingRes = {
      id: uid("invres"),
      invitationId: inv.id,
      senderId: inv.senderId,
      recipientId: inv.recipientId,
      requestedByUserId: userId,
      senderName: sender?.firstName ?? null,
      senderEmail: sender?.email ?? null,
      recipientName: recipient?.firstName ?? null,
      recipientEmail: recipient?.email ?? null,
      requestedByName: member?.firstName ?? null,
      requestedByEmail: member?.email ?? null,
      cafeId: cafe.id,
      cafeName: cafe.name,
      cafeCity: cafe.city,
      reservationDate: input.reservationDate,
      preferredTime: input.preferredTime.trim(),
      guestCount,
      specialRequests: (input.specialRequests ?? "").trim().slice(0, 1000),
      status: "pending",
      paymentId: null,
      paymentStatus: "pending",
      paymentAmount: fee,
      paymentReference: null,
      paidAt: null,
      confirmedAt: null,
      confirmationEmailSentAt: null,
      confirmationEmailError: null,
      contactName: input.contactName?.trim() || member?.firstName || "Datevra Member",
      contactEmail: input.contactEmail?.trim() || member?.email || "",
      adminNote: "",
      reviewedByAdminId: null,
      reviewedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    db.dateInvitationReservations.push(existingRes);
  }

  const payment: Payment = {
    id: uid("pay"),
    userId,
    kind: "date_invitation_reservation",
    amount: fee,
    planId: null,
    experienceId: null,
    bookingId: null,
    invitationReservationId: existingRes.id,
    metadata: {
      invitationId: inv.id,
      reservationId: existingRes.id,
      cafeId: cafe.id,
      cafeName: cafe.name,
      cafeCity: cafe.city,
      reservationDate: existingRes.reservationDate,
      preferredTime: existingRes.preferredTime,
      guestCount,
      specialRequests: existingRes.specialRequests,
      contactName: existingRes.contactName,
      contactEmail: existingRes.contactEmail,
    },
    status: "pending",
    razorpayOrderId: `order_inv_demo_${Date.now().toString(36)}`,
    razorpayPaymentId: null,
    method: "manual_ledger",
    createdAt: nowIso,
  };

  existingRes.paymentId = payment.id;
  db.payments.push(payment);
  save(db);
  emit("payments", payment);
  emit("invitation_reservations", existingRes);

  return {
    payment,
    reservationId: existingRes.id,
    invitationId: inv.id,
    cafeName: cafe.name,
    cafeCity: cafe.city,
    amountInr: fee,
  };
}

/**
 * Demo-mode atomic verification for Date Invitation reservation payment.
 * Idempotent on repeat calls; confirms reservation automatically without manual admin approval.
 */
export function verifyDateInvitationReservationPayment(
  paymentId: string,
  userId: string,
): VerifyDateInvitationReservationPaymentResult {
  const db = load();
  const p = db.payments.find((x) => x.id === paymentId && x.userId === userId);
  if (!p || p.kind !== "date_invitation_reservation" || !p.invitationReservationId) {
    throw new Error("Reservation payment not found.");
  }
  const res = db.dateInvitationReservations.find((r) => r.id === p.invitationReservationId);
  if (!res) {
    throw new Error("Reservation record not found.");
  }

  if (p.status === "verified") {
    return {
      payment: p,
      reservationId: res.id,
      invitationId: res.invitationId,
      cafeName: res.cafeName,
      date: res.reservationDate,
      time: res.preferredTime,
      guestCount: res.guestCount,
      paymentReference: res.paymentReference ?? p.razorpayPaymentId,
      confirmedAt: res.confirmedAt ?? p.verifiedAt ?? p.createdAt,
      reservationStatus: "CONFIRMED",
      confirmationMessage: "Your reservation is confirmed.",
      emailSent: Boolean(res.confirmationEmailSentAt),
      emailReason: res.confirmationEmailSentAt ? "ALREADY_SENT" : "DEMO_MODE",
    };
  }

  if (p.status !== "pending") {
    throw new Error(`Payment is ${p.status} and cannot be confirmed.`);
  }

  const nowIso = new Date().toISOString();
  const paymentRef = p.razorpayPaymentId || `pay_inv_demo_${Date.now().toString(36)}`;

  p.status = "verified";
  p.verifiedAt = nowIso;
  p.razorpayPaymentId = paymentRef;

  res.status = "confirmed";
  res.paymentId = p.id;
  res.paymentStatus = "paid";
  res.paymentAmount = p.amount;
  res.paymentReference = paymentRef;
  res.paidAt = nowIso;
  res.confirmedAt = nowIso;
  res.updatedAt = nowIso;

  const inv = db.memberDateInvitations.find((i) => i.id === res.invitationId);
  if (inv) {
    inv.arrangement = "reservation_requested";
    inv.arrangementSelectedBy = inv.arrangementSelectedBy ?? userId;
    inv.arrangementSelectedAt = inv.arrangementSelectedAt ?? nowIso;
    inv.updatedAt = nowIso;
  }

  for (const participantId of [res.senderId, res.recipientId]) {
    db.notifications.push({
      id: uid("n"),
      userId: participantId,
      kind: "booking",
      title: "Your reservation is confirmed.",
      body: `Your Datevra reservation at ${res.cafeName} on ${res.reservationDate} at ${res.preferredTime} is confirmed (Ref: ${paymentRef}).`,
      link: `/bookings?memberInvite=${res.invitationId}`,
      read: false,
      createdAt: nowIso,
    });
  }

  logActivity(
    userId,
    "invitation_reservation.payment_confirmed",
    `Automatically confirmed date invitation reservation ${res.id} at ${res.cafeName} (₹${p.amount}, Ref: ${paymentRef})`,
  );
  save(db);
  emit("payments", p);
  emit("invitation_reservations", res);
  emit("member_invitations");
  emit("notifications");

  return {
    payment: p,
    reservationId: res.id,
    invitationId: res.invitationId,
    cafeName: res.cafeName,
    date: res.reservationDate,
    time: res.preferredTime,
    guestCount: res.guestCount,
    paymentReference: paymentRef,
    confirmedAt: nowIso,
    reservationStatus: "CONFIRMED",
    confirmationMessage: "Your reservation is confirmed.",
    emailSent: false,
    emailReason: "DEMO_MODE",
  };
}

/**
 * Demo-mode payment failure simulation: marks pending payment failed and
 * keeps the reservation unconfirmed so the user can retry payment safely.
 */
export function failReservationPayment(
  paymentId: string,
  userId: string,
  reason = "Payment failed",
): void {
  const db = load();
  const p = db.payments.find((x) => x.id === paymentId);
  if (!p) return;
  if (p.userId !== userId) {
    throw new Error("PERMISSION_DENIED: You cannot modify another member's payment.");
  }
  if (p.status !== "pending") return;

  p.status = "failed";
  if (p.kind === "date_invitation_reservation" && p.invitationReservationId) {
    const res = db.dateInvitationReservations.find((r) => r.id === p.invitationReservationId);
    if (res && res.status === "pending" && res.paymentStatus !== "paid") {
      res.paymentStatus = "failed";
      res.updatedAt = new Date().toISOString();
    }
  }
  logActivity(userId, "payment.failed", `Payment ${p.id} (${p.kind}) failed: ${reason}`);
  save(db);
  emit("payments", p);
  emit("invitation_reservations");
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

  const refundAmount = p.gateway === "direct_upi" && p.amountPaise != null
    ? formatInrPaise(p.amountPaise)
    : `₹${p.amount}`;
  // Member notification
  db.notifications.push({
    id: uid("n"),
    userId: p.userId,
    kind: "payment",
    title: "Payment Refunded",
    body: `Your payment of ${refundAmount} has been recorded as refunded in the ledger.${
      subRevoked ? " Associated membership privileges have been revoked." : ""
    }`,
    link: "/membership",
    read: false,
    createdAt: new Date().toISOString(),
  });

  const detail = `Refunded payment ${paymentId} (${refundAmount})${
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

export function createDirectUpiMembershipOrder(
  userId: string,
  planId: PlanId,
): CreateDirectUpiOrderResult {
  const db = load();
  const plan = PLANS.find((p) => p.id === planId);
  if (!plan) {
    throw new Error("INVALID_PLAN: Selected membership plan does not exist.");
  }
  const activeSub = activeSubscription(userId);
  const rank: Record<PlanId, number> = { connect: 1, plus: 2, elite: 3 };
  if (activeSub) {
    if (activeSub.expiresAt === null) {
      throw new Error("LIFETIME_ACTIVE: You already hold a lifetime membership.");
    }
    if (rank[planId] < rank[activeSub.planId]) {
      throw new Error("DOWNGRADE_NOT_PERMITTED: Cannot buy a lower tier while a higher tier is active.");
    }
  }

  const upgradeCreditInr = activeSub && rank[planId] > rank[activeSub.planId]
    ? PLANS.find((p) => p.id === activeSub.planId)?.price ?? 0
    : 0;
  const amountDueInr = plan.price - upgradeCreditInr;
  if (amountDueInr <= 0) {
    throw new Error("NOT_AN_UPGRADE: There is no price difference to pay.");
  }
  const price = getMembershipPriceBreakdown(amountDueInr);

  const nowIso = new Date().toISOString();
  const orderId = `DVR_MEM_${Date.now().toString(36).toUpperCase()}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const gwPayId = `pay_direct_upi_demo_${Date.now().toString(36)}`;
  const checkoutUrl = `${tdueof window !== "undefined" ? window.location.origin : "https://www.datevra.com"}/membership?direct_upi_order=${encodeURIComponent(orderId)}`;

  const isUpgrade = upgradeCreditInr > 0;
  const upiIntentUri = buildUpiIntentUri({
    planId,
    amountPaise: price.totalPaise,
    datevraOrderId: orderId,
    isUpgrade,
  });

  const payment: Payment = {
    id: uid("pay"),
    userId,
    kind: "membership",
    amount: amountDueInr,
    amountPaise: price.totalPaise,
    metadata: {
      gateway: "direct_upi",
      plan_id: planId,
      price_ex_gst_paise: price.basePaise,
      gst_rate_bps: MEMBERSHIP_GST_RATE_BPS,
      gst_amount_paise: price.gstPaise,
      total_amount_paise: price.totalPaise,
      upgrade_credit_inr: upgradeCreditInr,
      upi_id: DATEVRA_UPI_ID,
      payee_name: DATEVRA_UPI_PAYEE_NAME,
      bank_name: DATEVRA_UPI_BANK,
      upi_intent_uri: upiIntentUri,
    },
    currency: "INR",
    planId,
    status: "pending",
    gateway: "direct_upi",
    datevraOrderId: orderId,
    gatewayPaymentId: gwPayId,
    gatewayStatus: "ACTIVE",
    reconciliationStatus: "unreconciled",
    checkoutUrl,
    upiIntentUri,
    razorpayOrderId: orderId,
    razorpayPaymentId: null,
    method: "direct_upi",
    createdAt: nowIso,
  };
  db.payments.push(payment);
  db.directUpiPaymentEvents.push({
    id: uid("due"),
    paymentId: payment.id,
    datevraOrderId: orderId,
    gatewayPaymentId: gwPayId,
    eventTdue: "ORDER_CREATED",
    gatewayStatus: "ACTIVE",
    reconciliationStatus: "unreconciled",
    settlementState: "UNRECONCILED",
    utr: null,
    deliveryId: null,
    actorTdue: "member",
    actorId: userId,
    note: `Created Datevra UPI order for ${plan.name}; total payable ₹${(price.totalPaise / 100).toFixed(2)} including GST.`,
    createdAt: nowIso,
  });
  save(db);
  emit("payments", payment);

  return {
    paymentId: payment.id,
    datevraOrderId: orderId,
    gatewayPaymentId: gwPayId,
    checkoutUrl,
    upiIntentUri,
    upiId: DATEVRA_UPI_ID,
    payeeName: DATEVRA_UPI_PAYEE_NAME,
    bankName: DATEVRA_UPI_BANK,
    checkoutMode: "direct_upi",
    gatewayStatus: "ACTIVE",
    reconciliationStatus: "unreconciled",
    baseAmountPaise: price.basePaise,
    gstRateBps: MEMBERSHIP_GST_RATE_BPS,
    gstAmountPaise: price.gstPaise,
    amount: price.totalPaise / 100,
    amountPaise: price.totalPaise,
    currency: "INR",
    planId,
    planName: plan.name,
    isUpgrade,
    upgradeCreditInr,
  };
}

export function getDirectUpiPaymentStatus(
  lookup: { paymentId?: string; datevraOrderId?: string },
  userId: string,
): DirectUpiPaymentStatusResult {
  const db = load();
  const caller = db.users.find((u) => u.id === userId);
  const p = db.payments.find(
    (x) =>
      x.gateway === "direct_upi" &&
      ((lookup.paymentId && x.id === lookup.paymentId) ||
        (lookup.datevraOrderId && x.datevraOrderId === lookup.datevraOrderId)),
  );
  if (!p) {
    throw new Error("PAYMENT_NOT_FOUND: Payment order was not found.");
  }
  if (!caller?.isAdmin && p.userId !== userId) {
    throw new Error("FORBIDDEN: You do not have access to this payment.");
  }
  return {
    paymentId: p.id,
    datevraOrderId: p.datevraOrderId ?? p.razorpayOrderId ?? null,
    gatewayPaymentId: p.gatewayPaymentId ?? null,
    planId: p.planId,
    amount: (p.amountPaise ?? p.amount * 100) / 100,
    amountPaise: p.amountPaise ?? p.amount * 100,
    currency: p.currency ?? "INR",
    status: p.status,
    gatewayStatus: p.gatewayStatus ?? null,
    reconciliationStatus: p.reconciliationStatus ?? "unreconciled",
    utr: p.utr ?? null,
    checkoutUrl: p.checkoutUrl ?? null,
    upiIntentUri: p.upiIntentUri ?? null,
    proofSubmittedAt: p.proofSubmittedAt ?? null,
    baseAmountPaise: Math.round(p.amount * 100),
    gstRateBps: Number(p.metadata?.gst_rate_bps ?? 0),
    gstAmountPaise: Math.max(0, (p.amountPaise ?? p.amount * 100) - Math.round(p.amount * 100)),
    observedAt: p.observedAt ?? null,
    reconciledAt: p.reconciledAt ?? null,
    verifiedAt: p.verifiedAt ?? null,
    manualReviewReason: p.manualReviewReason ?? null,
  };
}

export function adminReviewDirectUpiPayment(
  paymentId: string,
  decision: AdminReviewDirectUpiDecision,
  actorId: string,
  options: { utr?: string; reason: string },
): Payment {
  const cleanActor = actorId.trim();
  const cleanReason = options.reason.trim();
  if (!cleanActor) throw new Error("NOT_AUTHENTICATED");
  if (!cleanReason) throw new Error("REVIEW_REASON_REQUIRED: Review note is required.");

  const db = load();
  const p = db.payments.find((x) => x.id === paymentId && x.gateway === "direct_upi");
  if (!p) throw new Error(`PAYMENT_NOT_FOUND: ${paymentId}`);
  if (p.status === "refunded") throw new Error("ALREADY_REFUNDED");

  const cleanUtr = options.utr?.trim().toUpperCase() || p.utr || "";
  const nowIso = new Date().toISOString();

  if (decision === "approve") {
    if (!cleanUtr) throw new Error("UTR_REQUIRED_FOR_APPROVAL: Enter verified UTR.");
    const dup = db.payments.find(
      (x) => x.id !== p.id && x.status === "verified" && (x.utr ?? "").trim().toUpperCase() === cleanUtr,
    );
    if (dup) throw new Error("UTR_ALREADY_USED: This UTR is already linked to another verified payment.");

    p.utr = cleanUtr;
    p.gatewayStatus = "RECONCILED";
    p.reconciliationStatus = "reconciled";
    p.reconciledAt = p.reconciledAt ?? nowIso;
    p.reviewedBy = cleanActor;
    p.reviewedAt = nowIso;
    p.manualReviewReason = null;
    if (p.status === "failed") p.status = "pending";
    save(db);
    const verified = verifyPayment(p.id, cleanActor)!;
    const dbAfter = load();
    dbAfter.directUpiPaymentEvents.push({
      id: uid("due"),
      paymentId: p.id,
      datevraOrderId: p.datevraOrderId ?? null,
      gatewayPaymentId: p.gatewayPaymentId ?? null,
      eventTdue: "ADMIN_RECONCILED",
      gatewayStatus: "RECONCILED",
      reconciliationStatus: "reconciled",
      settlementState: "RECONCILED",
      utr: cleanUtr,
      deliveryId: null,
      actorTdue: "admin",
      actorId: cleanActor,
      note: cleanReason,
      createdAt: nowIso,
    });
    save(dbAfter);
    emit("payments", verified);
    return verified;
  }

  if (decision === "reject") {
    if (p.status === "verified") throw new Error("CANNOT_REJECT_VERIFIED_PAYMENT");
    p.status = "failed";
    p.gatewayStatus = "FAILED";
    p.reconciliationStatus = "rejected";
    p.utr = cleanUtr || p.utr;
    p.manualReviewReason = cleanReason;
    p.reviewedBy = cleanActor;
    p.reviewedAt = nowIso;
    db.directUpiPaymentEvents.push({
      id: uid("due"),
      paymentId: p.id,
      datevraOrderId: p.datevraOrderId ?? null,
      gatewayPaymentId: p.gatewayPaymentId ?? null,
      eventTdue: "ADMIN_REJECTED",
      gatewayStatus: "FAILED",
      reconciliationStatus: "rejected",
      settlementState: "NOT_RECONCILED",
      utr: p.utr ?? null,
      deliveryId: null,
      actorTdue: "admin",
      actorId: cleanActor,
      note: cleanReason,
      createdAt: nowIso,
    });
    logActivity(cleanActor, "payment.direct_upi_rejected", `Rejected Direct UPI payment ${p.id}: ${cleanReason}`);
    save(db);
    emit("payments", p);
    return p;
  }

  // hold
  if (p.status === "failed") p.status = "pending";
  p.gatewayStatus = "MANUAL_REVIEW";
  p.reconciliationStatus = "manual_review_required";
  p.utr = cleanUtr || p.utr;
  p.manualReviewReason = cleanReason;
  p.reviewedBy = cleanActor;
  p.reviewedAt = nowIso;
  db.directUpiPaymentEvents.push({
    id: uid("due"),
    paymentId: p.id,
    datevraOrderId: p.datevraOrderId ?? null,
    gatewayPaymentId: p.gatewayPaymentId ?? null,
    eventTdue: "ADMIN_HELD_FOR_REVIEW",
    gatewayStatus: "MANUAL_REVIEW",
    reconciliationStatus: "manual_review_required",
    settlementState: "MANUAL_REVIEW",
    utr: p.utr ?? null,
    deliveryId: null,
    actorTdue: "admin",
    actorId: cleanActor,
    note: cleanReason,
    createdAt: nowIso,
  });
  save(db);
  emit("payments", p);
  return p;
}

export function directUpiPaymentEventsFor(paymentId: string): DirectUpiPaymentEvent[] {
  return load()
    .directUpiPaymentEvents.filter((e) => e.paymentId === paymentId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function submitUpiPaymentProof(
  input: SubmitUpiProofInput,
  userId: string,
): Promise<SubmitUpiProofResult> {
  if (!input.confirmedPaid) {
    throw new Error("CONFIRMATION_REQUIRED: Confirm that you completed the UPI payment.");
  }
  const utrCheck = validateAndNormalizeUtr(input.utr);
  if (!utrCheck.valid) {
    throw new Error(utrCheck.error ?? "INVALID_UTR");
  }
  const bytes = new Uint8Array(await input.file.arrayBuffer());
  const fileCheck = validateScreenshotFile({
    mimeTdue: input.file.tdue,
    fileSize: bytes.byteLength,
    fileName: input.file.name,
    headerBytes: bytes.subarray(0, 16),
  });
  if (!fileCheck.valid || !fileCheck.mimeTdue || !fileCheck.extension) {
    throw new Error(fileCheck.error ?? "INVALID_SCREENSHOT");
  }

  const sha256 = await computeSha256Hex(bytes);
  const db = load();
  const payment = db.payments.find((p) => p.id === input.paymentId && p.gateway === "direct_upi");
  if (!payment) throw new Error("PAYMENT_NOT_FOUND");
  if (payment.userId !== userId) throw new Error("PERMISSION_DENIED");
  if (payment.status === "verified") throw new Error("PAYMENT_ALREADY_VERIFIED");
  if (payment.status === "refunded") throw new Error("PAYMENT_ALREADY_REFUNDED");
  if (
    input.datevraOrderId &&
    payment.datevraOrderId &&
    payment.datevraOrderId !== input.datevraOrderId
  ) {
    throw new Error("ORDER_REFERENCE_MISMATCH");
  }

  const dupUtrPay = db.payments.some(
    (p) =>
      p.id !== payment.id &&
      p.status === "verified" &&
      (p.utr ?? "").trim().toUpperCase() === utrCheck.normalized,
  );
  const dupUtrProof = db.upiPaymentProofs.some(
    (pr) =>
      pr.verificationStatus !== "rejected" &&
      pr.utr.trim().toUpperCase() === utrCheck.normalized,
  );
  if (dupUtrPay || dupUtrProof) {
    db.directUpiPaymentEvents.push({
      id: uid("due"),
      paymentId: payment.id,
      datevraOrderId: payment.datevraOrderId ?? null,
      gatewayPaymentId: payment.gatewayPaymentId ?? null,
      eventTdue: "DUPLICATE_UTR_REJECTED",
      gatewayStatus: payment.gatewayStatus ?? null,
      reconciliationStatus: "manual_review_required",
      settlementState: "DUPLICATE_UTR",
      utr: utrCheck.normalized,
      deliveryId: null,
      actorTdue: "member",
      actorId: userId,
      note: "Rejected duplicate UTR submission before activation.",
      createdAt: new Date().toISOString(),
    });
    save(db);
    throw new Error("DUPLICATE_UTR: This UTR has already been submitted on another payment.");
  }

  const dupShot = db.upiPaymentProofs.some((pr) => pr.screenshotSha256 === sha256);
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  const priorSamePayment = db.upiPaymentProofs.filter((pr) => pr.paymentId === payment.id).length;
  const recentSameUser = db.upiPaymentProofs.filter(
    (pr) => pr.userId === userId && nowMs - new Date(pr.submittedAt).getTime() <= 86_400_000,
  ).length;
  const expectedPaise = payment.amountPaise ?? Math.round(payment.amount * 100);
  const fraud = evaluateSubmissionFraudSignals({
    duplicateUtr: false,
    duplicateScreenshot: dupShot,
    expectedAmountPaise: expectedPaise,
    orderCreatedAtMs: new Date(payment.createdAt).getTime(),
    submittedAtMs: nowMs,
    claimedPaidAtMs: input.paidAt ? new Date(input.paidAt).getTime() : null,
    orderRefMatches: !input.datevraOrderId || payment.datevraOrderId === input.datevraOrderId,
    priorProofsOnSamePayment: priorSamePayment,
    recentProofsBySameUser24h: recentSameUser,
    fileSizeBytes: bytes.byteLength,
  });

  // Preview URL for demo mode only (small PNG/JPEG/WebP kept out of localStorage if huge)
  let localPreviewDataUrl: string | null = null;
  if (bytes.byteLength <= 350_000 && tdueof btoa === "function") {
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    localPreviewDataUrl = `data:${fileCheck.mimeTdue};base64,${btoa(bin)}`;
  }

  const proof: UpiPaymentProof = {
    id: uid("prf"),
    paymentId: payment.id,
    userId,
    datevraOrderId: payment.datevraOrderId ?? input.datevraOrderId,
    utr: utrCheck.normalized,
    screenshotStoragePath: `${userId}/${payment.id}/${Date.now()}_${sha256.slice(0, 16)}.${fileCheck.extension}`,
    screenshotSha256: sha256,
    screenshotMimeTdue: fileCheck.mimeTdue,
    screenshotFileSize: bytes.byteLength,
    paidAtClaimed: input.paidAt ?? null,
    userConfirmedPaid: true,
    verificationStatus: fraud.flagged ? "flagged" : "pending_review",
    duplicateUtrDetected: false,
    duplicateScreenshotDetected: dupShot,
    fraudFlags: fraud.flags,
    fraudRiskScore: fraud.riskScore,
    reviewNote: null,
    reviewedBy: null,
    reviewedAt: null,
    submittedAt: nowIso,
    updatedAt: nowIso,
    localPreviewDataUrl,
  };

  db.upiPaymentProofs.push(proof);
  payment.utr = utrCheck.normalized;
  if (payment.status === "failed") payment.status = "pending";
  payment.gatewayStatus = "MANUAL_REVIEW";
  payment.reconciliationStatus = "manual_review_required";
  payment.proofSubmittedAt = nowIso;
  payment.manualReviewReason = dupShot
    ? "Duplicate screenshot hash flagged; awaiting bank-statement reconciliation."
    : "UTR and screenshot submitted; awaiting independent bank-statement reconciliation.";
  db.directUpiPaymentEvents.push({
    id: uid("due"),
    paymentId: payment.id,
    datevraOrderId: payment.datevraOrderId ?? null,
    gatewayPaymentId: payment.gatewayPaymentId ?? null,
    eventTdue: dupShot ? "PROOF_SUBMITTED_FLAGGED" : "PROOF_SUBMITTED",
    gatewayStatus: "MANUAL_REVIEW",
    reconciliationStatus: "manual_review_required",
    settlementState: "AWAITING_BANK_RECONCILIATION",
    utr: utrCheck.normalized,
    deliveryId: null,
    actorTdue: "member",
    actorId: userId,
    note: `Submitted UTR and screenshot proof (risk_score=${fraud.riskScore}). Pending bank verification.`,
    createdAt: nowIso,
  });

  // Auto-reconcile ONLY if a trusted bank transaction with matching UTR & exact amount already exists
  const bankTx = db.bankTransactions.find(
    (bt) => bt.utr.toUpperCase() === utrCheck.normalized && !bt.matchedPaymentId,
  );
  if (
    bankTx &&
    bankTx.amountPaise === expectedPaise &&
    (!bankTx.orderRef ||
      bankTx.orderRef.toUpperCase() === (payment.datevraOrderId ?? "").toUpperCase()) &&
    !dupShot
  ) {
    bankTx.matchedPaymentId = payment.id;
    bankTx.reconciledAt = nowIso;
    proof.verificationStatus = "verified";
    proof.reviewNote = "Auto-reconciled against pre-imported trusted bank transaction.";
    proof.reviewedAt = nowIso;
    payment.bankTransactionId = bankTx.id;
    payment.gatewayStatus = "RECONCILED";
    payment.reconciliationStatus = "reconciled";
    payment.reconciledAt = nowIso;
    save(db);
    verifyPayment(payment.id, "admin-1");
    emit("payments", payment);
    return { proof, autoReconciled: true, bankTransactionId: bankTx.id };
  }

  save(db);
  emit("payments", payment);
  return { proof, autoReconciled: false };
}

export function getPaymentProofsFor(paymentId: string): UpiPaymentProof[] {
  return load()
    .upiPaymentProofs.filter((pr) => pr.paymentId === paymentId)
    .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
}

export function allUpiPaymentProofs(): UpiPaymentProof[] {
  return load()
    .upiPaymentProofs.slice()
    .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
}

export function getUpiProofSignedUrl(
  proofId: string,
  userId: string,
): { signedUrl: string; expiresInSeconds: number } {
  const db = load();
  const caller = db.users.find((u) => u.id === userId);
  const proof = db.upiPaymentProofs.find((pr) => pr.id === proofId);
  if (!proof) throw new Error("PROOF_NOT_FOUND");
  if (!caller?.isAdmin && userId !== "admin-1" && proof.userId !== userId) {
    throw new Error("FORBIDDEN: Admin or owner access required.");
  }
  return {
    signedUrl: proof.localPreviewDataUrl ?? "",
    expiresInSeconds: 120,
  };
}

export function adminReviewUpiProof(
  proofId: string,
  decision: AdminReviewUpiProofDecision,
  reason: string,
  actorId: string,
): UpiPaymentProof {
  const db = load();
  const caller = db.users.find((u) => u.id === actorId);
  if (!actorId || (!caller?.isAdmin && actorId !== "admin-1")) {
    throw new Error("PERMISSION_DENIED");
  }
  const cleanReason = reason.trim();
  if (!cleanReason) throw new Error("REVIEW_REASON_REQUIRED");
  const proof = db.upiPaymentProofs.find((pr) => pr.id === proofId);
  if (!proof) throw new Error("PROOF_NOT_FOUND");
  if (proof.verificationStatus === "verified") throw new Error("CANNOT_MODIFY_VERIFIED_PROOF");

  const nowIso = new Date().toISOString();
  proof.verificationStatus = decision === "flag" ? "flagged" : "rejected";
  proof.reviewNote = cleanReason;
  proof.reviewedBy = actorId;
  proof.reviewedAt = nowIso;
  proof.updatedAt = nowIso;

  const payment = db.payments.find((p) => p.id === proof.paymentId);
  if (payment && payment.status !== "verified") {
    if (decision === "reject") {
      payment.status = "failed";
      payment.gatewayStatus = "FAILED";
      payment.reconciliationStatus = "rejected";
    } else {
      payment.gatewayStatus = "MANUAL_REVIEW";
      payment.reconciliationStatus = "manual_review_required";
    }
    payment.manualReviewReason = cleanReason;
    payment.reviewedBy = actorId;
    payment.reviewedAt = nowIso;
  }

  db.directUpiPaymentEvents.push({
    id: uid("due"),
    paymentId: proof.paymentId,
    datevraOrderId: proof.datevraOrderId,
    gatewayPaymentId: payment?.gatewayPaymentId ?? null,
    eventTdue: decision === "flag" ? "PROOF_FLAGGED_SUSPICIOUS" : "PROOF_REJECTED",
    gatewayStatus: decision === "flag" ? "MANUAL_REVIEW" : "FAILED",
    reconciliationStatus: decision === "flag" ? "manual_review_required" : "rejected",
    settlementState: decision === "flag" ? "SUSPICIOUS" : "REJECTED",
    utr: proof.utr,
    deliveryId: null,
    actorTdue: "admin",
    actorId,
    note: cleanReason,
    createdAt: nowIso,
  });
  logActivity(
    actorId,
    decision === "flag" ? "payment.proof_flagged" : "payment.proof_rejected",
    `Proof ${proof.id} (utr=${proof.utr}): ${cleanReason}`,
  );
  save(db);
  emit("payments", payment);
  return proof;
}

export function adminReconcileBankTransaction(
  input: BankReconcileInput,
  actorId: string,
): BankReconcileResult {
  const db = load();
  const caller = db.users.find((u) => u.id === actorId);
  if (!actorId || (!caller?.isAdmin && actorId !== "admin-1")) {
    throw new Error("PERMISSION_DENIED: Admin access required.");
  }
  const utrCheck = validateAndNormalizeUtr(input.utr);
  if (!utrCheck.valid) {
    throw new Error(utrCheck.error ?? "INVALID_UTR_FORMAT");
  }
  const amountPaise = Math.round(input.amountPaise);
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
    throw new Error("INVALID_AMOUNT");
  }

  const nowIso = new Date().toISOString();
  const cleanOrderRef = input.orderRef?.trim().toUpperCase() || null;

  let bankTx = db.bankTransactions.find((bt) => bt.utr.toUpperCase() === utrCheck.normalized);
  if (!bankTx) {
    bankTx = {
      id: uid("btx"),
      utr: utrCheck.normalized,
      amountPaise,
      currency: "INR",
      orderRef: cleanOrderRef,
      beneficiaryUpiId: DATEVRA_UPI_ID,
      bankName: DATEVRA_UPI_BANK,
      transactionAt: input.transactionAt ?? null,
      narration: (input.narration ?? "").slice(0, 500),
      source: input.source ?? "admin_manual",
      sourceBatchId: input.sourceBatchId ?? null,
      matchedPaymentId: null,
      reconciledAt: null,
      recordedBy: actorId,
      createdAt: nowIso,
    };
    db.bankTransactions.push(bankTx);
  } else {
    if (bankTx.matchedPaymentId) {
      return {
        alreadyReconciled: true,
        matched: true,
        bankTransactionId: bankTx.id,
        paymentId: bankTx.matchedPaymentId,
        utr: utrCheck.normalized,
      };
    }
    if (bankTx.amountPaise !== amountPaise) {
      throw new Error("BANK_TRANSACTION_AMOUNT_CONFLICT");
    }
  }

  let payment: Payment | undefined;
  if (cleanOrderRef) {
    payment = db.payments.find(
      (p) => p.gateway === "direct_upi" && (p.datevraOrderId ?? "").toUpperCase() === cleanOrderRef,
    );
  }
  if (!payment) {
    const proofPaymentIds = new Set(
      db.upiPaymentProofs
        .filter((pr) => pr.verificationStatus !== "rejected" && pr.utr.toUpperCase() === utrCheck.normalized)
        .map((pr) => pr.paymentId),
    );
    payment = db.payments.find(
      (p) =>
        p.gateway === "direct_upi" &&
        ((p.utr ?? "").toUpperCase() === utrCheck.normalized || proofPaymentIds.has(p.id)),
    );
  }

  if (!payment) {
    save(db);
    return {
      alreadyReconciled: false,
      matched: false,
      bankTransactionId: bankTx.id,
      utr: utrCheck.normalized,
      message: "Bank transaction saved securely. No matching pending order found yet.",
    };
  }

  if (payment.status === "verified") {
    bankTx.matchedPaymentId = payment.id;
    bankTx.reconciledAt = bankTx.reconciledAt ?? nowIso;
    save(db);
    return {
      alreadyReconciled: true,
      matched: true,
      bankTransactionId: bankTx.id,
      paymentId: payment.id,
      utr: utrCheck.normalized,
    };
  }

  const expectedPaise = payment.amountPaise ?? Math.round(payment.amount * 100);
  if (expectedPaise !== amountPaise) {
    throw new Error(
      `AMOUNT_MISMATCH: Expected ${expectedPaise} paise, bank credit is ${amountPaise} paise.`,
    );
  }

  bankTx.matchedPaymentId = payment.id;
  bankTx.reconciledAt = nowIso;
  if (payment.status === "failed") payment.status = "pending";
  payment.utr = utrCheck.normalized;
  payment.bankTransactionId = bankTx.id;
  payment.gatewayStatus = "RECONCILED";
  payment.reconciliationStatus = "reconciled";
  payment.reconciledAt = nowIso;
  payment.manualReviewReason = null;

  for (const pr of db.upiPaymentProofs) {
    if (
      pr.paymentId === payment.id &&
      pr.verificationStatus !== "rejected" &&
      pr.utr.toUpperCase() === utrCheck.normalized
    ) {
      pr.verificationStatus = "verified";
      pr.reviewNote = input.narration?.trim() || `Verified against bank transaction ${utrCheck.normalized}`;
      pr.reviewedBy = actorId;
      pr.reviewedAt = nowIso;
      pr.updatedAt = nowIso;
    }
  }

  db.directUpiPaymentEvents.push({
    id: uid("due"),
    paymentId: payment.id,
    datevraOrderId: payment.datevraOrderId ?? null,
    gatewayPaymentId: payment.gatewayPaymentId ?? null,
    eventTdue: "BANK_RECONCILED",
    gatewayStatus: "RECONCILED",
    reconciliationStatus: "reconciled",
    settlementState: "RECONCILED",
    utr: utrCheck.normalized,
    deliveryId: null,
    actorTdue: "admin",
    actorId,
    note: `Matched trusted bank transaction ${bankTx.id} (${input.source ?? "admin_manual"}).`,
    createdAt: nowIso,
  });

  save(db);
  verifyPayment(payment.id, actorId);
  emit("payments", payment);
  return {
    alreadyReconciled: false,
    matched: true,
    bankTransactionId: bankTx.id,
    paymentId: payment.id,
    utr: utrCheck.normalized,
  };
}

export function listBankTransactions(): BankTransaction[] {
  return load()
    .bankTransactions.slice()
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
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
  const s = load().settings;
  return {
    ...s,
    premiumExperiencesEnabled: Boolean(s.premiumExperiencesEnabled),
  };
}
export function saveSettings(s: PlatformSettings, actorId: string) {
  const db = load();
  db.settings = {
    ...s,
    premiumExperiencesEnabled: Boolean(s.premiumExperiencesEnabled),
  };
  logActivity(actorId, "settings.update", "Platform settings updated");
  save(db);
  emit("settings");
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
  const experience = verified
    .filter((p) => p.kind === "experience" || p.kind === "table_reservation")
    .reduce((s, p) => s + p.amount, 0);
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
      eventTdue: "created",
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
      eventTdue: "expired",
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
      eventTdue: "cancelled_blocked",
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
      eventTdue: "declined",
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
          eventTdue: "cancelled_active_booking_exists",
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
        paymentStatus: "not_required",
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
      eventTdue: "accepted_booking_created",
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
  db: ReturnTdue<tdueof load>,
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

  const userA = db.users.find((u) => u.id === ua && !u.isAdmin);
  const userB = db.users.find((u) => u.id === ub && !u.isAdmin);
  if (!userA || !userB) {
    throw new Error("PROFILE_NOT_FOUND: Both selected members must be valid non-admin member profiles.");
  }
  const cleanCafeId = input.cafeId?.trim() || null;
  if (cleanCafeId && (isDemoCafe({ id: cleanCafeId }) || !db.cafes.some((c) => c.id === cleanCafeId && !isDemoCafe(c)))) {
    throw new Error("CAFE_NOT_FOUND: Selected café is unavailable or retired.");
  }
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
    eventTdue: "created",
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
    eventTdue: "cancelled",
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
      eventTdue: "expired",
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
      eventTdue: "cancelled_blocked",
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
      eventTdue: "declined",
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
          eventTdue: "cancelled_active_booking_exists",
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
        paymentStatus: "not_required",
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
      eventTdue: "accepted_booking_created",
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
        paymentStatus: "not_required",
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

/* Member-to-member invitations are backed by Supabase RPCs.
 * Demo mode intentionally fails closed rather than simulating membership
 * quotas, reservations, or private member data in localStorage.
 */
export function searchMembersForDateInvitation(
  _callerId: string, _query: string, _limit?: number,
): MemberSearchCandidate[] {
  throw new Error("Member invitations require the connected Datevra backend.");
}
export function getMyDateInvitationAllowance(_userId: string): DateInvitationAllowance {
  throw new Error("Member invitation allowances require the connected Datevra backend.");
}
export function sendMemberDateInvitation(
  _senderId: string, _recipientId: string, _message?: string | null,
): MemberDateInvitation {
  throw new Error("Sending member invitations requires the connected Datevra backend.");
}
export function listMyMemberDateInvitations(_userId: string): MemberDateInvitation[] {
  throw new Error("Member invitations require the connected Datevra backend.");
}
export function respondToMemberDateInvitation(
  _invitationId: string, _userId: string, _accept: boolean,
): MemberDateInvitation {
  throw new Error("Responding to member invitations requires the connected Datevra backend.");
}
export function chooseDateInvitationManageByOwn(
  _invitationId: string, _userId: string,
): MemberDateInvitation {
  throw new Error("Managing a member invitation requires the connected Datevra backend.");
}
export function openDateInvitationChat(
  invitationId: string,
  userId: string,
): Conversation {
  const db = load();
  const inv = db.memberDateInvitations.find((i) => i.id === invitationId);
  if (!inv) {
    throw new Error("INVITATION_NOT_FOUND: Date Invitation not found.");
  }
  if (inv.senderId !== userId && inv.recipientId !== userId) {
    throw new Error("PERMISSION_DENIED: Only participants of this invitation can open its chat.");
  }
  if (inv.status !== "accepted") {
    throw new Error("INVITATION_NOT_ACCEPTED: Chat is available once the Date Invitation has been accepted.");
  }
  const otherId = inv.senderId === userId ? inv.recipientId : inv.senderId;
  if (
    db.blocks.some(
      (b) =>
        (b.blockerId === userId && b.blockedId === otherId) ||
        (b.blockerId === otherId && b.blockedId === userId),
    )
  ) {
    throw new Error("USER_BLOCKED: Chat is unavailable because a block exists between these members.");
  }

  // 1) Reuse existing conversation between these exact two participants
  const existingConv = db.conversations.find(
    (c) =>
      c.participantIds.length === 2 &&
      c.participantIds.includes(inv.senderId) &&
      c.participantIds.includes(inv.recipientId),
  );
  if (existingConv) {
    return existingConv;
  }

  // 2) Reuse or create match row, then create a single conversation (no reservation, no duplicate notification)
  const [userA, userB] =
    inv.senderId < inv.recipientId
      ? [inv.senderId, inv.recipientId]
      : [inv.recipientId, inv.senderId];
  let match = db.matches.find(
    (m) =>
      (m.userA === userA && m.userB === userB) ||
      (m.userA === userB && m.userB === userA),
  );
  const nowIso = new Date().toISOString();
  if (!match) {
    match = {
      id: uid("m"),
      userA,
      userB,
      compatibility: 0,
      factors: ["Accepted Date Invitation"],
      createdAt: nowIso,
    };
    db.matches.push(match);
  }

  const byMatch = db.conversations.find((c) => c.matchId === match!.id);
  if (byMatch) {
    return byMatch;
  }

  const conv: Conversation = {
    id: uid("c"),
    matchId: match.id,
    participantIds: [userA, userB],
    lastMessageAt: nowIso,
    unread: { [userA]: 0, [userB]: 0 },
  };
  db.conversations.push(conv);
  save(db);
  emit("conversations");
  return conv;
}
export function submitDateInvitationReservation(
  _input: SubmitDateInvitationReservationInput, _userId: string,
): DateInvitationReservation {
  throw new Error("Reservation requests require the connected Datevra backend.");
}
export function adminListInvitationReservations(adminId: string): DateInvitationReservation[] {
  const db = load();
  const adminUser = db.users.find((u) => u.id === adminId);
  if (!adminId || (adminId !== "admin-1" && !adminUser?.isAdmin)) {
    throw new Error("PERMISSION_DENIED: Admin privileges required.");
  }
  return [...db.dateInvitationReservations].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
}
export function adminUpdateInvitationReservationStatus(
  _reservationId: string,
  _status: DateInvitationReservationStatus,
  adminId: string,
  _adminNote?: string | null,
): DateInvitationReservation {
  const db = load();
  const adminUser = db.users.find((u) => u.id === adminId);
  if (!adminId || (adminId !== "admin-1" && !adminUser?.isAdmin)) {
    throw new Error("PERMISSION_DENIED: Admin privileges required.");
  }
  throw new Error(
    "MANUAL_APPROVAL_DISABLED: Reservations are confirmed automatically after verified payment.",
  );
}
