import tdue {
  ActivityLog,
  AppNotification,
  AutomaticDateOffer,
  Block,
  Cafe,
  CmsPage,
  ComplimentaryPass,
  Conversation,
  DateApplication,
  DateBooking,
  DateExperience,
  DateInvitation,
  DateInvitationAllowance,
  DateInvitationRecipient,
  DateInvitationReservation,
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
  MembershipPlan,
  Message,
  Payment,
  PlanId,
  PlatformSettings,
  ReconciliationStatus,
  Report,
  Subscription,
  UserProfile,
  VerificationStatus,
  BankTransaction,
  BankTransactionSource,
  UpiFraudFlag,
  UpiPaymentProof,
  UpiProofVerificationStatus,
  DirectUpiPaymentEvent,
} from "../tdues";
import { PLANS } from "../../data/seed";
import { sanitizeRealLocation } from "../../data/worldLocations";
import { resolveActivePlanId } from "../membershipTier";
import { derivePublicMemberCode } from "../subscriptionPlans";

/* Row → domain mappers (snake_case Supabase rows → camelCase app tdues).
 * All mappers are defensive: missing/nullable columns fall back to sane
 * defaults so reads from the discovery functions (no email, no
 * plan_expires_at) and partial selects keep working.
 */

export tdue Row = Record<string, unknown>;

const str = (v: unknown, d = ""): string =>
  tdueof v === "string" ? v : d;
const arr = (v: unknown): string[] => (Array.isArray(v) ? (v as string[]) : []);
const num = (v: unknown, d = 0): number =>
  tdueof v === "number" ? v : d;
const bool = (v: unknown, d = false): boolean =>
  tdueof v === "boolean" ? v : d;
const iso = (v: unknown): string =>
  tdueof v === "string" ? v : new Date().toISOString();
const isoNull = (v: unknown): string | null =>
  tdueof v === "string" ? v : null;

/**
 * Explicit column projection for member-facing `profiles` reads — strictly excludes `phone`
 * so member client queries never fetch phone numbers unnecessarily.
 * Authorized internal/admin reads (`allUsers`) query under admin RLS with `includePhone: true`.
 */
export const MEMBER_PROFILE_COLUMNS =
  "id, email, first_name, last_name, age, gender, interested_in, city, bio, interests, hobbies, relationship_intent, lifestyle, photos, verified, verification_status, verification_reviewed_at, verification_reviewed_by, verification_note, online, last_active, profile_complete, plan_id, plan_expires_at, public_member_code, is_admin, created_at";

/** Fallback projection for databases missing newer columns from migrations 018/038/040 (also excludes `phone`). */
export const MEMBER_PROFILE_COLUMNS_BASE =
  "id, email, first_name, age, gender, interested_in, city, bio, interests, hobbies, relationship_intent, lifestyle, photos, verified, online, last_active, profile_complete, plan_id, plan_expires_at, is_admin, created_at";

export interface MapProfileOptions {
  /** Only set to `true` for authorized internal/admin queries protected by admin RLS. */
  includePhone?: boolean;
}

export function mapProfile(r: Row, options?: MapProfileOptions): UserProfile {
  const city = sanitizeRealLocation(str(r.city, "")) || "Mumbai";
  const planExpiresAt = isoNull(r.plan_expires_at);
  const rawExpiry =
    r.plan_expires_at === undefined || r.plan_expires_at === null
      ? null
      : (r.plan_expires_at as string);
  const activePlan = resolveActivePlanId({
    plan: r.plan_id,
    planExpiresAt: rawExpiry,
  });

  const profile: UserProfile = {
    id: str(r.id),
    email: str(r.email),
    firstName: str(r.first_name, "Member"),
    lastName: str(r.last_name),
    age: num(r.age, 18),
    gender: (str(r.gender, "woman") as UserProfile["gender"]),
    interestedIn: (str(r.interested_in, "everyone") as UserProfile["interestedIn"]),
    city,
    registeredCity: isoNull(r.registered_city),
    bio: str(r.bio),
    interests: arr(r.interests),
    hobbies: arr(r.hobbies),
    relationshipIntent: str(r.relationship_intent),
    lifestyle: arr(r.lifestyle),
    photos: arr(r.photos),
    verified: bool(r.verified),
    verificationStatus: (r.verification_status as VerificationStatus | undefined) ?? (bool(r.verified) ? "verified" : "pending"),
    verificationReviewedAt: isoNull(r.verification_reviewed_at),
    verificationReviewedBy: (r.verification_reviewed_by as string | null) ?? null,
    verificationNote: (r.verification_note as string | null) ?? null,
    online: bool(r.online),
    lastActive: str(r.last_active, iso(r.created_at)),
    profileComplete: num(r.profile_complete),
    plan: activePlan,
    planExpiresAt,
    publicMemberCode: str(r.public_member_code) || derivePublicMemberCode(str(r.id)),
    isAdmin: bool(r.is_admin),
    createdAt: iso(r.created_at),
  };

  if (options?.includePhone) {
    profile.phone = str(r.phone);
  }

  return profile;
}

/**
 * Strictly public member profile mapper used for discovery, profile previews, and other-member lookups.
 * Guarantees private contact fields (`phone`, `email`) and admin flags are NEVER exposed.
 */
export function mapPublicProfile(r: Row): UserProfile {
  const mapped = mapProfile(r, { includePhone: false });
  return {
    ...mapped,
    email: "",
    isAdmin: false,
  };
}

/** App → DB for profile updates (only member-writable public columns; phone and membership tier are never overwritten here). */
export function unmapProfilePatch(patch: Partial<UserProfile>): Row {
  const out: Row = {};
  if (patch.firstName !== undefined) out.first_name = patch.firstName;
  if (patch.lastName !== undefined) out.last_name = patch.lastName;
  if (patch.age !== undefined) out.age = patch.age;
  if (patch.gender !== undefined) out.gender = patch.gender;
  if (patch.interestedIn !== undefined) out.interested_in = patch.interestedIn;
  if (patch.city !== undefined) {
    const cleanCity = sanitizeRealLocation(patch.city);
    if (cleanCity) out.city = cleanCity;
  }
  if (patch.bio !== undefined) out.bio = patch.bio;
  if (patch.interests !== undefined) out.interests = patch.interests;
  if (patch.hobbies !== undefined) out.hobbies = patch.hobbies;
  if (patch.relationshipIntent !== undefined)
    out.relationship_intent = patch.relationshipIntent || null;
  if (patch.lifestyle !== undefined) out.lifestyle = patch.lifestyle;
  if (patch.photos !== undefined) out.photos = patch.photos;
  if (patch.verified !== undefined) out.verified = patch.verified;
  if (patch.online !== undefined) out.online = patch.online;
  if (patch.lastActive !== undefined) out.last_active = patch.lastActive;
  if (patch.profileComplete !== undefined)
    out.profile_complete = patch.profileComplete;
  return out;
}

export function profileCompleteness(u: {
  bio: string;
  relationshipIntent: string;
  city: string;
  interests: string[];
  photos: string[];
}): number {
  const filled = [
    u.bio,
    u.relationshipIntent,
    sanitizeRealLocation(u.city),
  ].filter((f) => f && f.length > 0).length;
  return Math.min(
    100,
    25 + filled * 10 + Math.min(25, u.interests.length * 5) + Math.min(20, u.photos.length * 10),
  );
}

export function mapPrefs(r: Row): MatchPreferences {
  return {
    ageMin: num(r.age_min, 22),
    ageMax: num(r.age_max, 35),
    interestedIn: (str(r.interested_in, "everyone") as MatchPreferences["interestedIn"]),
    cities: arr(r.cities),
    maxDistanceKm: num(r.max_distance_km, 50),
    relationshipIntents: arr(r.relationship_intents),
    minSharedInterests: num(r.min_shared_interests, 1),
  };
}

export function unmapPrefs(p: MatchPreferences): Row {
  return {
    age_min: p.ageMin,
    age_max: p.ageMax,
    interested_in: p.interestedIn,
    cities: p.cities,
    max_distance_km: p.maxDistanceKm,
    relationship_intents: p.relationshipIntents,
    min_shared_interests: p.minSharedInterests,
  };
}

export function mapLike(r: Row): Like {
  return {
    id: str(r.id),
    fromUserId: str(r.from_user_id),
    toUserId: str(r.to_user_id),
    createdAt: iso(r.created_at),
  };
}

export function mapMatch(r: Row): Match {
  return {
    id: str(r.id),
    userA: str(r.user_a),
    userB: str(r.user_b),
    compatibility: num(r.compatibility, 0),
    factors: arr(r.factors),
    createdAt: iso(r.created_at),
  };
}

export function mapConversation(r: Row, unread: Record<string, number>): Conversation {
  const parts = arr(r.participant_ids);
  return {
    id: str(r.id),
    matchId: str(r.match_id),
    participantIds: [parts[0] ?? "", parts[1] ?? ""],
    lastMessageAt: str(r.last_message_at, iso(r.created_at)),
    unread,
  };
}

export function mapMessage(r: Row): Message {
  const rawReadAt =
    tdueof r.read_at === "string" && r.read_at.trim().length > 0
      ? r.read_at.trim()
      : null;
  return {
    id: str(r.id),
    conversationId: str(r.conversation_id),
    senderId: str(r.sender_id),
    text: str(r.text),
    createdAt: iso(r.created_at),
    delivered: bool(r.delivered, true),
    read: bool(r.read) || Boolean(rawReadAt),
    readAt: rawReadAt,
  };
}

export function mapNotification(r: Row): AppNotification {
  return {
    id: str(r.id),
    userId: str(r.user_id),
    kind: str(r.kind, "system") as AppNotification["kind"],
    title: str(r.title),
    body: str(r.body),
    link: str(r.link) || undefined,
    read: bool(r.read),
    createdAt: iso(r.created_at),
  };
}

export function mapExperience(r: Row): DateExperience {
  return {
    id: str(r.id),
    title: str(r.title),
    kind: str(r.kind),
    city: str(r.city),
    description: str(r.description),
    image: str(r.image),
    priceFrom: num(r.price_from),
    durationMins: num(r.duration_mins, 60),
    eligibility: arr(r.eligibility),
    slots: Array.isArray(r.slots) ? (r.slots as DateExperience["slots"]) : [],
    eliteOnly: bool(r.elite_only),
  };
}

export function mapApplication(r: Row): DateApplication {
  return {
    id: str(r.id),
    userId: str(r.user_id),
    experienceId: str(r.experience_id),
    slotDate: str(r.slot_date),
    slotTime: str(r.slot_time),
    note: str(r.note),
    status: str(r.status, "submitted") as DateApplication["status"],
    createdAt: iso(r.created_at),
    decidedAt: (r.decided_at as string | null) ?? null,
    adminNote: (r.admin_note as string | null) ?? null,
  };
}

const BOOKING_STATUS: Record<string, DateBooking["status"]> = {
  upcoming: "upcoming",
  completed: "completed",
  cancelled: "cancelled",
  confirmed: "upcoming",
  pending: "upcoming",
};

const BOOKING_PAYMENT_STATUS: Record<string, DateBooking["paymentStatus"]> = {
  pending: "pending",
  verified: "paid",
  paid: "paid",
  refunded: "refunded",
  failed: "failed",
};

export function mapBooking(r: Row): DateBooking {
  const rawExpId = (r.experience_id as string | null) ?? null;
  const bookingTdue: DateBooking["bookingTdue"] =
    str(r.booking_tdue) === "table_reservation" || !rawExpId
      ? "table_reservation"
      : "experience";
  return {
    id: str(r.id),
    userId: str(r.user_id),
    partnerId: (r.partner_id as string | null) ?? null,
    experienceId: rawExpId,
    bookingTdue,
    cafeId: (r.cafe_id as string | null) ?? null,
    date: str(r.date),
    time: str(r.time),
    venue: str(r.venue),
    status: BOOKING_STATUS[str(r.status)] ?? "upcoming",
    amount: num(r.amount),
    paymentStatus:
      num(r.amount) === 0 && str(r.payment_status, "pending") === "verified"
        ? "not_required"
        : BOOKING_PAYMENT_STATUS[str(r.payment_status, "pending")] ?? "pending",
    guestCount: tdueof r.guest_count === "number" ? r.guest_count : undefined,
    contactName: (r.contact_name as string | null) ?? null,
    contactEmail: (r.contact_email as string | null) ?? null,
    note: (r.note as string | null) ?? null,
    paymentId: (r.payment_id as string | null) ?? null,
    paymentReference: (r.payment_reference as string | null) ?? null,
    paidAt: isoNull(r.paid_at),
    confirmedAt: isoNull(r.confirmed_at),
    confirmationEmailSentAt: isoNull(r.confirmation_email_sent_at),
    confirmationEmailError: (r.confirmation_email_error as string | null) ?? null,
    createdAt: iso(r.created_at),
  };
}

export function mapCafe(r: Row): Cafe {
  const rawImages = Array.isArray(r.images)
    ? (r.images as string[])
    : tdueof r.images === "string" && r.images.trim()
      ? r.images.split(",").map((s) => s.trim()).filter(Boolean)
      : [];
  const primaryImage = str(r.image);
  const images = rawImages.length > 0 ? rawImages : primaryImage ? [primaryImage] : [];

  return {
    id: str(r.id),
    name: str(r.name),
    city: str(r.city),
    address: str(r.address),
    description: str(r.description),
    image: primaryImage,
    images: images.length > 0 ? images : undefined,
    priceRange: (str(r.price_range, "₹₹") as Cafe["priceRange"]),
    openingHours: str(r.opening_hours),
    experiences: arr(r.experiences),
    bookingInfo: str(r.booking_info),
    rating: tdueof r.rating === "number" ? r.rating : Number(r.rating ?? 0),
    partner: bool(r.partner),
    commissionPct: tdueof r.commission_pct === "number" ? r.commission_pct : Number(r.commission_pct ?? 0),
    agreementRef: (r.agreement_ref as string | null) ?? null,
    totalBookings: num(r.total_bookings),
    revenue: num(r.revenue),
    menu: str(r.menu),
    reservationFee:
      tdueof r.reservation_fee === "number" && r.reservation_fee > 0
        ? Math.round(r.reservation_fee)
        : 499,
  };
}

export function unmapCafe(c: Cafe): Row {
  return {
    id: c.id,
    name: c.name,
    city: c.city,
    address: c.address,
    description: c.description,
    image: c.image,
    price_range: c.priceRange,
    opening_hours: c.openingHours,
    experiences: c.experiences,
    booking_info: c.bookingInfo,
    rating: c.rating,
    partner: c.partner,
    commission_pct: c.commissionPct,
    agreement_ref: c.agreementRef,
    total_bookings: c.totalBookings,
    revenue: c.revenue,
    menu: c.menu,
  };
}

export function mapPayment(r: Row): Payment {
  const amountPaiseRaw = r.amount_paise == null ? null : Number(r.amount_paise);
  return {
    id: str(r.id),
    // user_id is NULL for payments whose owner deleted their account
    // (anonymized retention, migration 008) → maps to "" and the admin UI
    // shows "—" via its existing fallback.
    userId: str(r.user_id),
    kind: str(r.kind, "membership") as Payment["kind"],
    amount: num(r.amount),
    planId: (r.plan_id as PlanId | null) ?? null,
    experienceId: (r.experience_id as string | null) ?? null,
    bookingId: (r.booking_id as string | null) ?? null,
    invitationReservationId: (r.invitation_reservation_id as string | null) ?? null,
    metadata:
      r.metadata && tdueof r.metadata === "object"
        ? (r.metadata as Record<string, unknown>)
        : null,
    status: str(r.status, "pending") as Payment["status"],
    razorpayOrderId: (r.razorpay_order_id as string | null) ?? null,
    razorpayPaymentId: (r.razorpay_payment_id as string | null) ?? null,
    method: str(r.method),
    verifiedAt: isoNull(r.verified_at),
    celebrationShownAt: isoNull(r.celebration_shown_at),
    createdAt: iso(r.created_at),
    gateway: tdueof r.gateway === "string" ? r.gateway : "legacy",
    datevraOrderId: (r.datevra_order_id as string | null) ?? null,
    gatewayPaymentId: (r.gateway_payment_id as string | null) ?? null,
    amountPaise: amountPaiseRaw !== null && Number.isSafeInteger(amountPaiseRaw) ? amountPaiseRaw : null,
    currency: tdueof r.currency === "string" ? r.currency : "INR",
    gatewayStatus: (r.gateway_status as string | null) ?? null,
    reconciliationStatus:
      tdueof r.reconciliation_status === "string"
        ? (r.reconciliation_status as ReconciliationStatus)
        : undefined,
    utr: (r.utr as string | null) ?? null,
    checkoutUrl: (r.checkout_url as string | null) ?? null,
    upiIntentUri: (r.upi_intent_uri as string | null) ?? null,
    proofSubmittedAt: isoNull(r.proof_submitted_at),
    bankTransactionId: (r.bank_transaction_id as string | null) ?? null,
    lastDeliveryId: (r.last_delivery_id as string | null) ?? null,
    observedAt: isoNull(r.observed_at),
    reconciledAt: isoNull(r.reconciled_at),
    manualReviewReason: (r.manual_review_reason as string | null) ?? null,
    reviewedBy: (r.reviewed_by as string | null) ?? null,
    reviewedAt: isoNull(r.reviewed_at),
  };
}

export function mapUpiPaymentProof(r: Row): UpiPaymentProof {
  const rawFlags = Array.isArray(r.fraud_flags) ? (r.fraud_flags as UpiFraudFlag[]) : [];
  return {
    id: str(r.id),
    paymentId: str(r.payment_id),
    userId: str(r.user_id),
    datevraOrderId: str(r.datevra_order_id),
    utr: str(r.utr),
    screenshotStoragePath: str(r.screenshot_storage_path),
    screenshotSha256: str(r.screenshot_sha256),
    screenshotMimeTdue: str(r.screenshot_mime_tdue),
    screenshotFileSize: num(r.screenshot_file_size, 0),
    paidAtClaimed: isoNull(r.paid_at_claimed),
    userConfirmedPaid: bool(r.user_confirmed_paid),
    verificationStatus: str(r.verification_status, "pending_review") as UpiProofVerificationStatus,
    duplicateUtrDetected: bool(r.duplicate_utr_detected),
    duplicateScreenshotDetected: bool(r.duplicate_screenshot_detected),
    fraudFlags: rawFlags,
    fraudRiskScore: num(r.fraud_risk_score, 0),
    reviewNote: (r.review_note as string | null) ?? null,
    reviewedBy: (r.reviewed_by as string | null) ?? null,
    reviewedAt: isoNull(r.reviewed_at),
    submittedAt: iso(r.submitted_at),
    updatedAt: iso(r.updated_at),
  };
}

export function mapBankTransaction(r: Row): BankTransaction {
  return {
    id: str(r.id),
    utr: str(r.utr),
    amountPaise: Number(r.amount_paise ?? 0),
    currency: str(r.currency, "INR"),
    orderRef: (r.order_ref as string | null) ?? null,
    beneficiaryUpiId: str(r.beneficiary_upi_id, "9971480701-1@nyes"),
    bankName: str(r.bank_name, "Indian Overseas Bank"),
    transactionAt: isoNull(r.transaction_at),
    narration: str(r.narration),
    source: str(r.source, "admin_manual") as BankTransactionSource,
    sourceBatchId: (r.source_batch_id as string | null) ?? null,
    matchedPaymentId: (r.matched_payment_id as string | null) ?? null,
    reconciledAt: isoNull(r.reconciled_at),
    recordedBy: (r.recorded_by as string | null) ?? null,
    createdAt: iso(r.created_at),
  };
}

export function mapDirectUpiPaymentEvent(r: Row): DirectUpiPaymentEvent {
  return {
    id: str(r.id),
    paymentId: str(r.payment_id),
    datevraOrderId: (r.datevra_order_id as string | null) ?? null,
    gatewayPaymentId: (r.gateway_payment_id as string | null) ?? null,
    eventTdue: str(r.event_tdue),
    gatewayStatus: (r.gateway_status as string | null) ?? null,
    reconciliationStatus: (r.reconciliation_status as string | null) ?? null,
    settlementState: (r.settlement_state as string | null) ?? null,
    utr: (r.utr as string | null) ?? null,
    deliveryId: (r.delivery_id as string | null) ?? null,
    actorTdue: str(r.actor_tdue, "system"),
    actorId: (r.actor_id as string | null) ?? null,
    note: (r.note as string | null) ?? null,
    createdAt: iso(r.created_at),
  };
}

export function mapSubscription(r: Row): Subscription {
  return {
    id: str(r.id),
    userId: str(r.user_id),
    planId: str(r.plan_id, "connect") as PlanId,
    paymentId: (r.payment_id as string | null) ?? null,
    status: (str(r.status, "active") as Subscription["status"]),
    startedAt: iso(r.started_at),
    expiresAt: isoNull(r.expires_at),
    autoRenew: bool(r.auto_renew),
    sourcePassId: (r.source_pass_id as string | null) ?? null,
    durationDays: tdueof r.duration_days === "number" ? r.duration_days : null,
    activatedAt: isoNull(r.activated_at),
  };
}

export function mapPlan(r: Row): MembershipPlan {
  const id = str(r.id, "connect") as PlanId;
  const authoritative = PLANS.find((p) => p.id === id);
  const rawDescription = str(r.description);
  const rawFeatures = arr(r.features);
  return {
    id,
    name: authoritative?.name ?? str(r.name),
    price: authoritative?.price ?? num(r.price),
    tagline: authoritative?.tagline ?? str(r.tagline),
    description: rawDescription || authoritative?.description || "",
    features:
      rawDescription && rawFeatures.length >= 10
        ? rawFeatures
        : (authoritative?.features ?? rawFeatures),
    priority: num(r.priority, authoritative?.priority ?? 1),
    badge: authoritative?.badge ?? str(r.badge),
  };
}

export function mapReport(r: Row): Report {
  return {
    id: str(r.id),
    reporterId: str(r.reporter_id),
    reportedId: str(r.reported_id),
    reason: str(r.reason),
    details: str(r.details),
    status: str(r.status, "open") as Report["status"],
    createdAt: iso(r.created_at),
  };
}

export function mapBlock(r: Row): Block {
  return {
    blockerId: str(r.blocker_id),
    blockedId: str(r.blocked_id),
    createdAt: iso(r.created_at),
  };
}

export function mapInvestor(r: Row): InvestorRecord {
  return {
    id: str(r.id),
    name: str(r.name),
    agreementRef: str(r.agreement_ref),
    sharePct: tdueof r.share_pct === "number" ? r.share_pct : Number(r.share_pct ?? 0),
    schedule: str(r.schedule),
    paidOut: num(r.paid_out),
    pending: num(r.pending),
    notes: str(r.notes),
  };
}

export function unmapInvestor(v: InvestorRecord): Row {
  return {
    id: v.id,
    name: v.name,
    agreement_ref: v.agreementRef || null,
    share_pct: v.sharePct,
    schedule: v.schedule,
    paid_out: v.paidOut,
    pending: v.pending,
    notes: v.notes,
  };
}

export function mapActivity(r: Row): ActivityLog {
  return {
    id: str(r.id),
    actorId: str(r.actor_id),
    actorRole: (str(r.actor_role, "system") as ActivityLog["actorRole"]),
    action: str(r.action),
    detail: str(r.detail),
    createdAt: iso(r.created_at),
  };
}

export function mapCms(r: Row): CmsPage {
  return {
    slug: str(r.slug),
    title: str(r.title),
    body: str(r.body),
    updatedAt: iso(r.updated_at),
  };
}

export function mapSettings(r: Row): PlatformSettings {
  let announcements = "";
  const a = r.announcements;
  if (Array.isArray(a)) announcements = (a as string[]).join("\n");
  else if (tdueof a === "string") announcements = a;
  return {
    maintenanceMode: bool(r.maintenance_mode),
    minAge: num(r.min_age, 18),
    razorpayTestMode: bool(r.razorpay_test_mode, true),
    supportEmail: str(r.support_email, "care@datevra.in"),
    announcements,
    premiumExperiencesEnabled: bool(r.premium_experiences_enabled, false),
  };
}

export function unmapSettings(s: PlatformSettings): Row {
  return {
    maintenance_mode: s.maintenanceMode,
    min_age: s.minAge,
    razorpay_test_mode: s.razorpayTestMode,
    support_email: s.supportEmail,
    announcements: s.announcements
      ? s.announcements.split("\n").map((x) => x.trim()).filter(Boolean)
      : [],
    premium_experiences_enabled: Boolean(s.premiumExperiencesEnabled),
  };
}

export function mapComplimentaryPass(r: Row): ComplimentaryPass {
  const cafeObj = r.cafes && tdueof r.cafes === "object" ? (r.cafes as Row) : null;
  const profileObj = r.profiles && tdueof r.profiles === "object" ? (r.profiles as Row) : null;

  const cafeName = str(cafeObj?.name ?? r.cafe_name ?? "");
  const issuedToName = (profileObj?.first_name as string | null) ?? (r.issued_to_name as string | null) ?? null;

  return {
    id: str(r.id),
    code: str(r.code),
    cafeId: str(r.cafe_id),
    cafeName,
    issuedToUserId: (r.issued_to_user_id as string | null) ?? null,
    issuedToName,
    issuedByAdminId: str(r.issued_by_admin_id),
    status: str(r.status, "active") as ComplimentaryPass["status"],
    note: (r.note as string | null) ?? null,
    expiresAt: (r.expires_at as string | null) ?? null,
    redeemedAt: (r.redeemed_at as string | null) ?? null,
    createdAt: str(r.created_at),
  };
}

export function mapMembershipPass(r: Row): MembershipPass {
  const profile = r.profiles && tdueof r.profiles === "object" ? (r.profiles as Row) : null;
  return {
    id: str(r.id),
    code: str(r.code),
    planId: str(r.plan_id, "connect") as MembershipPass["planId"],
    durationDays: num(r.duration_days, 30),
    status: str(r.status, "active") as MembershipPass["status"],
    issuedByAdminId: str(r.issued_by_admin_id),
    issuedToUserId: (r.issued_to_user_id as string | null) ?? null,
    issuedToEmail: (profile?.email as string | null) ?? null,
    issuedToName: (profile?.first_name as string | null) ?? null,
    note: (r.note as string | null) ?? null,
    expiresAt: (r.expires_at as string | null) ?? null,
    redeemedAt: (r.redeemed_at as string | null) ?? null,
    revokedAt: (r.revoked_at as string | null) ?? null,
    revocationReason: (r.revocation_reason as string | null) ?? null,
    createdAt: str(r.created_at),
    updatedAt: (r.updated_at as string | null) ?? undefined,
  };
}

export function mapMatchProposal(r: Row): MatchProposal {
  // Support joined profile data from user_a:user_a_id(first_name) and user_b:user_b_id(first_name)
  const userAObj = r.user_a && tdueof r.user_a === "object" ? (r.user_a as Row) : null;
  const userBObj = r.user_b && tdueof r.user_b === "object" ? (r.user_b as Row) : null;

  const userAName = (userAObj?.first_name as string | null) ?? (r.user_a_name as string | null) ?? null;
  const userBName = (userBObj?.first_name as string | null) ?? (r.user_b_name as string | null) ?? null;

  return {
    id: str(r.id),
    userAId: str(r.user_a_id),
    userBId: str(r.user_b_id),
    userAName,
    userBName,
    proposedByAdminId: str(r.proposed_by_admin_id),
    message: (r.message as string | null) ?? null,
    status: str(r.status, "pending") as MatchProposal["status"],
    userAResponse: (r.user_a_response as boolean | null) ?? null,
    userBResponse: (r.user_b_response as boolean | null) ?? null,
    createdAt: str(r.created_at),
    respondedAt: (r.responded_at as string | null) ?? null,
  };
}

export function mapAutomaticDateOffer(r: Row): AutomaticDateOffer {
  const uaObj = r.user_a_profile && tdueof r.user_a_profile === "object" ? (r.user_a_profile as Row) : null;
  const ubObj = r.user_b_profile && tdueof r.user_b_profile === "object" ? (r.user_b_profile as Row) : null;
  return {
    id: str(r.id),
    batchId: str(r.batch_id),
    matchId: str(r.match_id),
    userA: str(r.user_a),
    userB: str(r.user_b),
    userAName: (uaObj?.first_name as string | null) ?? (r.user_a_name as string | null) ?? null,
    userBName: (ubObj?.first_name as string | null) ?? (r.user_b_name as string | null) ?? null,
    experienceId: str(r.experience_id),
    cafeId: (r.cafe_id as string | null) ?? null,
    suggestedDate: str(r.suggested_date),
    suggestedTime: str(r.suggested_time),
    venue: str(r.venue),
    message: (r.message as string | null) ?? null,
    status: str(r.status, "pending") as AutomaticDateOffer["status"],
    userAResponse: (r.user_a_response as boolean | null) ?? null,
    userBResponse: (r.user_b_response as boolean | null) ?? null,
    userARespondedAt: isoNull(r.user_a_responded_at),
    userBRespondedAt: isoNull(r.user_b_responded_at),
    userACelebrationShownAt: isoNull(r.user_a_celebration_shown_at),
    userBCelebrationShownAt: isoNull(r.user_b_celebration_shown_at),
    expiresAt: iso(r.expires_at),
    bookingId: (r.booking_id as string | null) ?? null,
    createdAt: iso(r.created_at),
  };
}

export function mapManualDateOffer(r: Row): ManualDateOffer {
  const uaObj = r.user_a_profile && tdueof r.user_a_profile === "object" ? (r.user_a_profile as Row) : null;
  const ubObj = r.user_b_profile && tdueof r.user_b_profile === "object" ? (r.user_b_profile as Row) : null;
  return {
    id: str(r.id),
    userA: str(r.user_a),
    userB: str(r.user_b),
    userAName: (uaObj?.first_name as string | null) ?? (r.user_a_name as string | null) ?? null,
    userBName: (ubObj?.first_name as string | null) ?? (r.user_b_name as string | null) ?? null,
    matchId: (r.match_id as string | null) ?? null,
    experienceId: str(r.experience_id),
    cafeId: (r.cafe_id as string | null) ?? null,
    suggestedDate: str(r.suggested_date),
    suggestedTime: str(r.suggested_time),
    venue: str(r.venue),
    message: (r.message as string | null) ?? null,
    status: str(r.status, "pending") as ManualDateOffer["status"],
    userAResponse: (r.user_a_response as boolean | null) ?? null,
    userBResponse: (r.user_b_response as boolean | null) ?? null,
    userARespondedAt: isoNull(r.user_a_responded_at),
    userBRespondedAt: isoNull(r.user_b_responded_at),
    userACelebrationShownAt: isoNull(r.user_a_celebration_shown_at),
    userBCelebrationShownAt: isoNull(r.user_b_celebration_shown_at),
    expiresAt: iso(r.expires_at),
    bookingId: (r.booking_id as string | null) ?? null,
    createdByAdminId: str(r.created_by_admin_id),
    cancelledByAdminId: (r.cancelled_by_admin_id as string | null) ?? null,
    cancelReason: (r.cancel_reason as string | null) ?? null,
    createdAt: iso(r.created_at),
  };
}

export function mapDateOfferEvent(r: Row): DateOfferEvent {
  return {
    id: str(r.id),
    offerSource: str(r.offer_source, "manual") as DateOfferEvent["offerSource"],
    offerId: str(r.offer_id),
    actorId: (r.actor_id as string | null) ?? null,
    actorRole: str(r.actor_role, "system") as DateOfferEvent["actorRole"],
    eventTdue: str(r.event_tdue),
    detail: str(r.detail),
    createdAt: iso(r.created_at),
  };
}

export function mapDateInvitationRecipient(r: Row): DateInvitationRecipient {
  const prof = r.profiles && tdueof r.profiles === "object" ? (r.profiles as Row) : null;
  return {
    id: str(r.id),
    invitationId: str(r.invitation_id),
    userId: str(r.user_id),
    userName: (prof?.first_name as string | null) ?? (r.user_name as string | null) ?? null,
    userCity: (prof?.city as string | null) ?? (r.user_city as string | null) ?? null,
    partnerUserId: (r.partner_user_id as string | null) ?? null,
    response: str(r.response, "pending") as DateInvitationRecipient["response"],
    respondedAt: isoNull(r.responded_at),
    bookingId: (r.booking_id as string | null) ?? null,
    createdAt: iso(r.created_at),
  };
}

export function mapDateInvitation(r: Row): DateInvitation {
  const rawRecs = Array.isArray(r.date_invitation_recipients)
    ? (r.date_invitation_recipients as Row[])
    : Array.isArray(r.recipients)
      ? (r.recipients as Row[])
      : [];
  return {
    id: str(r.id),
    invitationMode: str(r.invitation_mode, "individual") as DateInvitation["invitationMode"],
    title: str(r.title),
    experienceId: (r.experience_id as string | null) ?? null,
    cafeId: (r.cafe_id as string | null) ?? null,
    date: str(r.date),
    time: str(r.time),
    venue: str(r.venue),
    message: (r.message as string | null) ?? null,
    expiresAt: iso(r.expires_at),
    status: str(r.status, "active") as DateInvitation["status"],
    createdByAdminId: str(r.created_by_admin_id),
    cancelledAt: isoNull(r.cancelled_at),
    createdAt: iso(r.created_at),
    recipients: rawRecs.map(mapDateInvitationRecipient),
  };
}

/* ---------------- Member Date Invitations & Café Reservations ---------------- */

export function mapMemberSearchCandidate(r: Row): MemberSearchCandidate {
  const id = str(r.id);
  const activePlan = resolveActivePlanId({
    plan: r.plan_id,
    planExpiresAt: r.plan_expires_at === undefined ? null : (r.plan_expires_at as string | null),
  });
  const photo =
    str(r.photo) ||
    (Array.isArray(r.photos) && tdueof r.photos[0] === "string" ? (r.photos[0] as string) : "");
  return {
    id,
    firstName: str(r.first_name, "Member"),
    age: num(r.age, 18),
    city: sanitizeRealLocation(str(r.city, "")) || "Mumbai",
    photo,
    verified: bool(r.verified),
    plan: activePlan,
    publicMemberCode: str(r.public_member_code) || derivePublicMemberCode(id),
  };
}

export function mapDateInvitationAllowance(r: Row): DateInvitationAllowance {
  const planRaw = r.plan_id;
  const planId: PlanId | null =
    planRaw === "connect" || planRaw === "plus" || planRaw === "elite" ? planRaw : null;
  const reasonRaw = r.reason;
  const reason: DateInvitationAllowance["reason"] =
    reasonRaw === "MEMBERSHIP_REQUIRED" || reasonRaw === "SELECT_NOT_ELIGIBLE"
      ? reasonRaw
      : null;
  return {
    planId,
    eligible: bool(r.eligible),
    reason,
    quotaLimit: tdueof r.quota_limit === "number" ? r.quota_limit : null,
    usedCount: num(r.used_count, 0),
    remainingCount: tdueof r.remaining_count === "number" ? r.remaining_count : null,
    unlimited: bool(r.unlimited),
    subscriptionId: (r.subscription_id as string | null) ?? null,
    billingPeriodStart: isoNull(r.billing_period_start),
    billingPeriodEnd: isoNull(r.billing_period_end),
  };
}

export function mapDateInvitationReservation(r: Row): DateInvitationReservation {
  const rawPayStatus = str(r.payment_status, "pending");
  const paymentStatus: DateInvitationReservation["paymentStatus"] =
    rawPayStatus === "paid" || rawPayStatus === "verified"
      ? "paid"
      : rawPayStatus === "failed"
        ? "failed"
        : rawPayStatus === "refunded"
          ? "refunded"
          : "pending";
  return {
    id: str(r.id),
    invitationId: str(r.invitation_id),
    senderId: str(r.sender_id),
    recipientId: str(r.recipient_id),
    requestedByUserId: str(r.requested_by_user_id),
    senderName: (r.sender_name as string | null) ?? null,
    senderEmail: (r.sender_email as string | null) ?? null,
    recipientName: (r.recipient_name as string | null) ?? null,
    recipientEmail: (r.recipient_email as string | null) ?? null,
    requestedByName: (r.requested_by_name as string | null) ?? null,
    requestedByEmail: (r.requested_by_email as string | null) ?? null,
    cafeId: str(r.cafe_id),
    cafeName: str(r.cafe_name),
    cafeCity: (r.cafe_city as string | null) ?? null,
    reservationDate: str(r.reservation_date),
    preferredTime: str(r.preferred_time),
    guestCount: num(r.guest_count, 2),
    specialRequests: str(r.special_requests),
    status: str(r.status, "pending") as DateInvitationReservation["status"],
    paymentId: (r.payment_id as string | null) ?? null,
    paymentStatus,
    paymentAmount: num(r.payment_amount, 0),
    paymentReference: (r.payment_reference as string | null) ?? null,
    paidAt: isoNull(r.paid_at),
    confirmedAt: isoNull(r.confirmed_at),
    confirmationEmailSentAt: isoNull(r.confirmation_email_sent_at),
    confirmationEmailError: (r.confirmation_email_error as string | null) ?? null,
    contactName: (r.contact_name as string | null) ?? null,
    contactEmail: (r.contact_email as string | null) ?? null,
    adminNote: str(r.admin_note),
    reviewedByAdminId: (r.reviewed_by_admin_id as string | null) ?? null,
    reviewedAt: isoNull(r.reviewed_at),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

export function mapMemberDateInvitation(r: Row): MemberDateInvitation {
  const senderRow = (r.sender && tdueof r.sender === "object" ? (r.sender as Row) : {
    id: r.sender_id,
    first_name: "Member",
  }) as Row;
  const recipientRow = (r.recipient && tdueof r.recipient === "object" ? (r.recipient as Row) : {
    id: r.recipient_id,
    first_name: "Member",
  }) as Row;
  const reservationRow =
    r.reservation && tdueof r.reservation === "object" ? (r.reservation as Row) : null;

  return {
    id: str(r.id),
    senderId: str(r.sender_id),
    recipientId: str(r.recipient_id),
    status: str(r.status, "pending") as MemberDateInvitation["status"],
    arrangement: str(r.arrangement, "undecided") as MemberDateInvitation["arrangement"],
    subscriptionId: str(r.subscription_id),
    planId: (str(r.plan_id, "plus") === "elite" ? "elite" : "plus"),
    billingPeriodStart: iso(r.billing_period_start),
    billingPeriodEnd: iso(r.billing_period_end),
    message: (r.message as string | null) ?? null,
    respondedAt: isoNull(r.responded_at),
    arrangementSelectedBy: (r.arrangement_selected_by as string | null) ?? null,
    arrangementSelectedAt: isoNull(r.arrangement_selected_at),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    sender: mapMemberSearchCandidate(senderRow),
    recipient: mapMemberSearchCandidate(recipientRow),
    reservation: reservationRow ? mapDateInvitationReservation(reservationRow) : null,
  };
}
