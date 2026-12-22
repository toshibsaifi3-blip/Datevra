/* Datevra domain types.
 * NOTE (TS strictness): this project uses verbatimModuleSyntax + erasableSyntaxOnly.
 * - Always `import type { ... } from "./types"` for type-only imports.
 * - No enums: use string union types.
 */

export type PlanId = "connect" | "plus" | "elite";

export interface MembershipPlan {
  id: PlanId;
  name: string;
  price: number; // INR
  tagline: string;
  description: string;
  features: string[];
  priority: number; // matchmaking priority weight
  badge: string;
}

export type Gender = "woman" | "man" | "nonbinary";
export type InterestedIn = "women" | "men" | "everyone";

export type VerificationStatus = "pending" | "verified" | "declined";

export interface UserProfile {
  id: string;
  email: string;
  firstName: string;
  lastName?: string;
  phone?: string;
  age: number;
  gender: Gender;
  interestedIn: InterestedIn;
  city: string;
  registeredCity?: string | null;
  bio: string;
  interests: string[];
  hobbies: string[];
  relationshipIntent: string;
  lifestyle: string[];
  photos: string[];
  verified: boolean;
  verificationStatus?: VerificationStatus;
  verificationReviewedAt?: string | null;
  verificationReviewedBy?: string | null;
  verificationNote?: string | null;
  online: boolean;
  lastActive: string; // ISO
  profileComplete: number; // 0-100
  plan: PlanId | null;
  planExpiresAt: string | null;
  publicMemberCode?: string;
  isAdmin?: boolean;
  createdAt: string;
}

export interface MatchPreferences {
  ageMin: number;
  ageMax: number;
  interestedIn: InterestedIn;
  cities: string[];
  maxDistanceKm: number;
  relationshipIntents: string[];
  minSharedInterests: number;
}

export interface Like {
  id: string;
  fromUserId: string;
  toUserId: string;
  createdAt: string;
}

export interface RedactedLikeSlot {
  slotId: string;
  createdAt: string;
}

export interface ReceivedLikesSummary {
  isPaid: boolean;
  totalCount: number;
  likes: Like[];
  redactedSlots: RedactedLikeSlot[];
}

export interface BlockedUserEntry {
  blockId?: string;
  blockedId: string;
  firstName: string;
  photo: string | null;
  createdAt: string;
}

/** Free-tier like quota (25 first 24h from signup, then 5 per subsequent 24h) + daily interest cap. */
export interface DailyUsage {
  likesUsed: number;
  likesRemaining?: number;
  interestsUsed: number;
  likeLimit: number;
  interestLimit: number;
  isFirst24h?: boolean;
  isPaid: boolean;
  resetsAt: string;
  likesResetsAt?: string;
  interestsResetsAt?: string;
}

export interface Match {
  id: string;
  userA: string;
  userB: string;
  compatibility: number; // 0-100, computed from real factors
  factors: string[]; // human-readable reasons
  createdAt: string;
}

export interface SendLikeResult {
  match: Match | null;
  compatibilityBlocked?: boolean;
  compatibility?: number | null;
  minCompatibility?: number;
}

export interface Message {
  id: string;
  conversationId: string;
  senderId: string;
  text: string;
  createdAt: string;
  delivered: boolean;
  read: boolean;
  readAt?: string | null;
}

export interface Conversation {
  id: string;
  matchId: string;
  participantIds: [string, string];
  lastMessageAt: string;
  unread: Record<string, number>;
}

export type NotificationKind =
  | "match"
  | "like"
  | "message"
  | "membership"
  | "payment"
  | "experience"
  | "booking"
  | "safety"
  | "system"
  | "match_proposal"
  | "pass"
  | "date_offer"
  | "date_invitation";

export interface AppNotification {
  id: string;
  userId: string;
  kind: NotificationKind;
  title: string;
  body: string;
  link?: string;
  read: boolean;
  createdAt: string;
}

export type ApplicationStatus =
  | "submitted"
  | "under_review"
  | "eligible"
  | "selected"
  | "confirmed"
  | "completed"
  | "declined"
  | "cancelled";

export interface DateExperience {
  id: string;
  title: string;
  kind: string; // "Romantic Café", "Coffee Date", "Premium Dining", "Casual First Date" ...
  city: string;
  description: string;
  image: string;
  priceFrom: number;
  durationMins: number;
  eligibility: string[];
  slots: { date: string; time: string; seats: number }[];
  eliteOnly: boolean;
}

export interface DateApplication {
  id: string;
  userId: string;
  experienceId: string;
  slotDate: string;
  slotTime: string;
  note: string;
  status: ApplicationStatus;
  createdAt: string;
  decidedAt: string | null;
  adminNote: string | null;
}

export type BookingStatus = "upcoming" | "completed" | "cancelled";

export interface DateBooking {
  id: string;
  userId: string;
  partnerId: string | null;
  experienceId: string | null;
  bookingType?: "experience" | "table_reservation";
  cafeId: string | null;
  date: string;
  time: string;
  venue: string;
  status: BookingStatus;
  amount: number;
  paymentStatus: "pending" | "paid" | "failed" | "refunded" | "not_required";
  guestCount?: number;
  contactName?: string | null;
  contactEmail?: string | null;
  note?: string | null;
  paymentId?: string | null;
  paymentReference?: string | null;
  paidAt?: string | null;
  confirmedAt?: string | null;
  confirmationEmailSentAt?: string | null;
  confirmationEmailError?: string | null;
  createdAt: string;
}

export interface CreateExperienceOrderInput {
  experienceId: string;
  slotDate: string;
  slotTime: string;
  cafeId?: string | null;
  venue?: string | null;
  guestCount?: number;
  contactName?: string;
  contactEmail?: string;
  note?: string;
}

export interface VerifyExperiencePaymentResult {
  payment: Payment;
  bookingId: string | null;
  paymentReference?: string | null;
  confirmedAt?: string | null;
  reservationStatus?: "CONFIRMED";
  confirmationMessage?: string;
  emailSent: boolean;
  emailReason?: string;
}

export interface CreateTableReservationOrderInput {
  cafeId: string;
  reservationDate: string;
  preferredTime: string;
  guestCount?: number;
  contactName?: string;
  contactEmail?: string;
  note?: string;
}

export interface VerifyTableReservationPaymentResult {
  payment: Payment;
  bookingId: string | null;
  cafeId?: string | null;
  cafeName?: string | null;
  venue?: string | null;
  date?: string | null;
  time?: string | null;
  guestCount?: number;
  paymentReference?: string | null;
  confirmedAt?: string | null;
  reservationStatus: "CONFIRMED";
  confirmationMessage: string;
  emailSent: boolean;
  emailReason?: string;
}

export interface CreateDateInvitationReservationOrderInput {
  invitationId: string;
  cafeId: string;
  reservationDate: string;
  preferredTime: string;
  guestCount: number;
  specialRequests?: string;
  contactName?: string;
  contactEmail?: string;
}

export interface CreateDateInvitationReservationOrderResult {
  payment: Payment;
  reservationId: string;
  invitationId: string;
  cafeName: string;
  cafeCity?: string | null;
  amountInr: number;
}

export interface VerifyDateInvitationReservationPaymentResult {
  payment: Payment;
  reservationId: string;
  invitationId: string | null;
  cafeName?: string | null;
  date?: string | null;
  time?: string | null;
  guestCount?: number;
  paymentReference?: string | null;
  confirmedAt?: string | null;
  reservationStatus: "CONFIRMED";
  confirmationMessage: string;
  emailSent: boolean;
  emailReason?: string;
}

export interface Cafe {
  id: string;
  name: string;
  city: string;
  address: string;
  description: string;
  image: string;
  images?: string[];
  priceRange: "₹" | "₹₹" | "₹₹₹";
  openingHours: string;
  experiences: string[];
  bookingInfo: string;
  rating: number;
  partner: boolean;
  commissionPct: number;
  agreementRef: string | null;
  totalBookings: number;
  revenue: number;
  menu: string;
  googleRating?: number | null;
  googleReviewCount?: number | null;
  ratingVerified?: boolean;
  ratingStatusLabel?: string;
  ratingSource?: string;
  weeklyHours?: Readonly<Record<string, string>> | null;
  hoursVerified?: boolean;
  priceVerified?: boolean;
  priceStatusLabel?: string;
  infoSource?: string;
  infoCheckedAt?: string;
  /** Authoritative server-side table reservation fee in INR (defaults to ₹499). */
  reservationFee?: number;
}

export type PaymentStatus = "pending" | "verified" | "failed" | "refunded";
export type PaymentKind =
  | "membership"
  | "experience"
  | "date_invitation_reservation"
  | "table_reservation"
  | "cash";

export type GatewayKind = "legacy" | "direct_upi" | "pass";

export type ReconciliationStatus =
  | "unreconciled"
  | "observed_not_reconciled"
  | "reconciled"
  | "manual_review_required"
  | "rejected"
  | "failed"
  | "expired"
  | "cancelled";

export type DirectUpiGatewayStatus =
  | "INITIATED"
  | "QUEUED"
  | "ACTIVE"
  | "PROCESSING"
  | "OBSERVED_SUCCESS"
  | "RECONCILED"
  | "MANUAL_REVIEW"
  | "SUCCESS"
  | "FAILED"
  | "EXPIRED"
  | "CANCELLED";

export type AdminReviewDirectUpiDecision = "approve" | "hold" | "reject";

export interface DirectUpiPaymentEvent {
  id: string;
  paymentId: string;
  datevraOrderId: string | null;
  gatewayPaymentId: string | null;
  eventType: string;
  gatewayStatus: string | null;
  reconciliationStatus: string | null;
  settlementState: string | null;
  utr: string | null;
  deliveryId: string | null;
  actorType: string;
  actorId: string | null;
  note: string | null;
  createdAt: string;
}

export interface CreateDirectUpiOrderResult {
  paymentId: string;
  datevraOrderId: string;
  gatewayPaymentId: string;
  checkoutUrl: string;
  upiIntentUri?: string | null;
  upiId?: string;
  payeeName?: string;
  bankName?: string;
  checkoutMode?: "direct_upi" | "direct_upi";
  gatewayStatus: string;
  reconciliationStatus: ReconciliationStatus;
  baseAmountPaise?: number;
  gstRateBps?: number;
  gstAmountPaise?: number;
  /** Complete member payable amount in INR, including GST. */
  amount: number;
  amountPaise: number;
  currency: string;
  planId: PlanId;
  planName: string;
  isUpgrade?: boolean;
  upgradeCreditInr?: number;
}

export interface DirectUpiPaymentStatusResult {
  paymentId: string;
  datevraOrderId: string | null;
  gatewayPaymentId: string | null;
  planId: PlanId | null;
  baseAmountPaise?: number;
  gstRateBps?: number;
  gstAmountPaise?: number;
  /** Complete member payable amount in INR, including GST for new orders. */
  amount: number;
  amountPaise: number | null;
  currency: string;
  status: PaymentStatus;
  gatewayStatus: string | null;
  reconciliationStatus: ReconciliationStatus;
  utr: string | null;
  checkoutUrl: string | null;
  upiIntentUri?: string | null;
  proofSubmittedAt?: string | null;
  observedAt: string | null;
  reconciledAt: string | null;
  verifiedAt: string | null;
  manualReviewReason: string | null;
  membershipPassCode?: string | null;
}

export type UpiProofVerificationStatus = "pending_review" | "flagged" | "verified" | "rejected";
export type AdminReviewUpiProofDecision = "flag" | "reject";
export type BankTransactionSource = "admin_manual" | "bank_csv_import" | "trusted_webhook";

export interface UpiFraudFlag {
  code: string;
  severity: "low" | "medium" | "high" | "critical";
  message: string;
}

export interface UpiPaymentProof {
  id: string;
  paymentId: string;
  userId: string;
  datevraOrderId: string;
  utr: string;
  screenshotStoragePath: string;
  screenshotSha256: string;
  screenshotMimeType: string;
  screenshotFileSize: number;
  paidAtClaimed: string | null;
  userConfirmedPaid: boolean;
  verificationStatus: UpiProofVerificationStatus;
  duplicateUtrDetected: boolean;
  duplicateScreenshotDetected: boolean;
  fraudFlags: UpiFraudFlag[];
  fraudRiskScore: number;
  reviewNote: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  submittedAt: string;
  updatedAt: string;
  /** Demo/offline preview URL (never persisted to Supabase). */
  localPreviewDataUrl?: string | null;
}

export interface BankTransaction {
  id: string;
  utr: string;
  amountPaise: number;
  currency: string;
  orderRef: string | null;
  beneficiaryUpiId: string;
  bankName: string;
  transactionAt: string | null;
  narration: string;
  source: BankTransactionSource;
  sourceBatchId: string | null;
  matchedPaymentId: string | null;
  reconciledAt: string | null;
  recordedBy: string | null;
  createdAt: string;
}

export interface SubmitUpiProofInput {
  paymentId: string;
  datevraOrderId: string;
  utr: string;
  confirmedPaid: boolean;
  paidAt?: string | null;
  file: File;
}

export interface SubmitUpiProofResult {
  proof: UpiPaymentProof;
  autoReconciled: boolean;
  bankTransactionId?: string | null;
  passCode?: string | null;
  passIssued?: boolean;
  membershipActivated?: boolean;
}

export interface BankReconcileInput {
  utr: string;
  amountPaise: number;
  orderRef?: string | null;
  transactionAt?: string | null;
  narration?: string;
  source?: BankTransactionSource;
  sourceBatchId?: string | null;
}

export interface BankReconcileResult {
  alreadyReconciled: boolean;
  matched: boolean;
  bankTransactionId: string;
  paymentId?: string | null;
  utr: string;
  message?: string;
}

export interface Payment {
  id: string;
  userId: string;
  kind: PaymentKind;
  /** Ledger amount in INR; new Datevra direct UPI membership rows keep the pre-GST amount here. */
  amount: number;
  planId: PlanId | null;
  experienceId?: string | null;
  bookingId?: string | null;
  invitationReservationId?: string | null;
  metadata?: Record<string, unknown> | null;
  status: PaymentStatus;
  /** Legacy gateway / pass order reference (including pass_ord_* pass redemptions). */
  razorpayOrderId: string | null;
  /** Legacy gateway / pass payment reference (including pass_pay_* pass redemptions). */
  razorpayPaymentId: string | null;
  method: string;
  verifiedAt?: string | null;
  celebrationShownAt?: string | null;
  createdAt: string;
  /** Self-hosted Datevra direct UPI / isolated provider fields (additive; null/legacy on older rows). */
  gateway?: GatewayKind | string;
  datevraOrderId?: string | null;
  gatewayPaymentId?: string | null;
  /** Exact charged total in paise for Datevra direct UPI orders, including GST. */
  amountPaise?: number | null;
  currency?: string;
  gatewayStatus?: string | null;
  reconciliationStatus?: ReconciliationStatus;
  utr?: string | null;
  checkoutUrl?: string | null;
  upiIntentUri?: string | null;
  proofSubmittedAt?: string | null;
  bankTransactionId?: string | null;
  lastDeliveryId?: string | null;
  observedAt?: string | null;
  reconciledAt?: string | null;
  manualReviewReason?: string | null;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
}

export type SubscriptionStatus = "pending" | "active" | "scheduled" | "expired" | "cancelled";

export interface Subscription {
  id: string;
  userId: string;
  planId: PlanId;
  paymentId?: string | null;
  status: SubscriptionStatus;
  startedAt: string;
  /** Null = lifetime / no expiry — always treated as an active membership. */
  expiresAt: string | null;
  autoRenew: boolean;
  /** Membership pass that created this subscription, if any. */
  sourcePassId?: string | null;
  /** Original duration in days for scheduled/pass subscriptions. */
  durationDays?: number | null;
  /** Timestamp when a scheduled subscription became active. */
  activatedAt?: string | null;
}

export interface Report {
  id: string;
  reporterId: string;
  reportedId: string;
  reason: string;
  details: string;
  status: "open" | "reviewing" | "resolved" | "dismissed";
  createdAt: string;
}

export interface Block {
  blockerId: string;
  blockedId: string;
  createdAt: string;
}

export interface InvestorRecord {
  id: string;
  name: string;
  agreementRef: string;
  sharePct: number;
  schedule: string;
  paidOut: number;
  pending: number;
  notes: string;
}

export interface ActivityLog {
  id: string;
  actorId: string;
  actorRole: "admin" | "system";
  action: string;
  detail: string;
  createdAt: string;
}

export interface CmsPage {
  slug: string;
  title: string;
  body: string;
  updatedAt: string;
}

export interface PlatformSettings {
  maintenanceMode: boolean;
  minAge: number;
  razorpayTestMode: boolean;
  supportEmail: string;
  announcements: string;
  premiumExperiencesEnabled?: boolean;
}

/* ---------------- Complimentary passes ---------------- */

export type ComplimentaryPassStatus = "active" | "redeemed" | "expired" | "revoked";

export interface ComplimentaryPass {
  id: string;
  code: string;
  cafeId: string;
  cafeName: string;
  issuedToUserId: string | null;
  issuedToName: string | null;
  issuedByAdminId: string;
  status: ComplimentaryPassStatus;
  note: string | null;
  expiresAt: string | null;
  redeemedAt: string | null;
  createdAt: string;
}

export interface RevokeComplimentaryPassResult {
  success: boolean;
  code?: string;
  warning?: string;
}

/* ---------------- Membership passes ---------------- */

export type MembershipPassStatus = "active" | "redeemed" | "expired" | "revoked";

export interface MembershipPass {
  id: string;
  code: string;
  planId: PlanId;
  durationDays: number;
  issuedToUserId: string | null;
  issuedToName?: string | null;
  issuedToEmail?: string | null;
  issuedByAdminId: string | null;
  status: MembershipPassStatus;
  note: string | null;
  expiresAt: string | null;
  redeemedAt: string | null;
  revokedAt?: string | null;
  revocationReason?: string | null;
  createdAt: string;
  updatedAt?: string;
}

export interface CreateMembershipPassInput {
  planId: PlanId;
  durationDays: number;
  expiresAt?: string | null;
  issuedToUserId?: string | null;
  note?: string | null;
}

export type MembershipPassErrorCode =
  | "UNAUTHORIZED"
  | "MISSING_CODE"
  | "RATE_LIMITED"
  | "INVALID_CODE"
  | "ALREADY_REDEEMED"
  | "PASS_REVOKED"
  | "PASS_EXPIRED"
  | "NOT_ASSIGNED_TO_CALLER"
  | "LIFETIME_ACTIVE"
  | "DOWNGRADE_NOT_PERMITTED"
  | "INVALID_RPC_RESPONSE"
  | "UNEXPECTED_ERROR"
  | "UNSUPPORTED_BACKEND";

export interface RedeemMembershipPassSuccess {
  success: true;
  code: string;
  planId: PlanId;
  durationDays: number;
  expiresAt: string;
  paymentId: string;
  subscriptionId: string;
  /** True when a higher-tier pass is queued to start after an existing active membership ends. */
  queued?: boolean;
  /** ISO start timestamp (equals existing chain expiry when queued, or redemption time when immediate). */
  startsAt?: string;
  /** The currently active membership tier on the member's profile (stays on lower tier while higher tier is queued). */
  activePlanId?: PlanId;
  /** Expiry of the currently active membership tier on the member's profile. */
  activeExpiresAt?: string | null;
}

export interface RedeemMembershipPassFailure {
  success: false;
  error: MembershipPassErrorCode | string;
  message: string;
}

export type RedeemMembershipPassResult =
  | RedeemMembershipPassSuccess
  | RedeemMembershipPassFailure;

/* ---------------- Curated match proposals ---------------- */

export type MatchProposalStatus = "pending" | "accepted" | "declined" | "expired";

export interface MatchProposal {
  id: string;
  userAId: string;
  userBId: string;
  userAName: string | null;
  userBName: string | null;
  proposedByAdminId: string;
  message: string | null;
  status: MatchProposalStatus;
  userAResponse: boolean | null;
  userBResponse: boolean | null;
  createdAt: string;
  respondedAt: string | null;
}

/* ---------------- Automatic Date Offers (Requirement 3) ---------------- */

export type DateOfferStatus = "pending" | "accepted" | "declined" | "expired" | "cancelled";
export type DateOfferSource = "automatic" | "manual";

export interface AutoDateOfferSummary {
  thresholdTarget: number;
  targetOfferCount: number;
  totalEligibleMatches: number;
  remainingEligiblePairs: number;
  batchStatus: "not_triggered" | "processing" | "completed" | "failed";
  batchId: string | null;
  batchCompletedAt: string | null;
  shortfallCount: number;
  offersCreated: number;
  offersPending: number;
  offersAccepted: number;
  offersDeclined: number;
  offersExpired: number;
}

export interface AutomaticDateOffer {
  id: string;
  batchId: string;
  matchId: string;
  userA: string;
  userB: string;
  userAName?: string | null;
  userBName?: string | null;
  experienceId: string;
  cafeId: string | null;
  suggestedDate: string;
  suggestedTime: string;
  venue: string;
  message: string | null;
  status: DateOfferStatus;
  userAResponse: boolean | null;
  userBResponse: boolean | null;
  userARespondedAt?: string | null;
  userBRespondedAt?: string | null;
  userACelebrationShownAt?: string | null;
  userBCelebrationShownAt?: string | null;
  expiresAt: string;
  bookingId: string | null;
  createdAt: string;
}

/* ---------------- Manual Date Offers (Requirement 4) ---------------- */

export interface ManualDateOffer {
  id: string;
  userA: string;
  userB: string;
  userAName?: string | null;
  userBName?: string | null;
  matchId: string | null;
  experienceId: string;
  cafeId: string | null;
  suggestedDate: string;
  suggestedTime: string;
  venue: string;
  message: string | null;
  status: DateOfferStatus;
  userAResponse: boolean | null;
  userBResponse: boolean | null;
  userARespondedAt?: string | null;
  userBRespondedAt?: string | null;
  userACelebrationShownAt?: string | null;
  userBCelebrationShownAt?: string | null;
  expiresAt: string;
  bookingId: string | null;
  createdByAdminId: string;
  cancelledByAdminId?: string | null;
  cancelReason?: string | null;
  createdAt: string;
}

export interface CreateManualDateOfferInput {
  userAId: string;
  userBId: string;
  experienceId: string;
  cafeId?: string | null;
  date: string;
  time: string;
  venue: string;
  message?: string | null;
  expiresAt?: string | null;
}

export interface DateOfferEvent {
  id: string;
  offerSource: "automatic" | "manual";
  offerId: string;
  actorId: string | null;
  actorRole: "system" | "admin" | "user";
  eventType: string;
  detail: string;
  createdAt: string;
}

/* ---------------- Invitation Dates (Requirement 5) ---------------- */

export type DateInvitationMode = "individual" | "group" | "pair";
export type DateInvitationStatus = "active" | "cancelled" | "expired" | "completed";
export type DateInvitationResponse = "pending" | "accepted" | "declined" | "expired";

export interface DateInvitationRecipient {
  id: string;
  invitationId: string;
  userId: string;
  userName?: string | null;
  userCity?: string | null;
  partnerUserId: string | null;
  response: DateInvitationResponse;
  respondedAt: string | null;
  bookingId: string | null;
  createdAt: string;
}

export interface DateInvitation {
  id: string;
  invitationMode: DateInvitationMode;
  title: string;
  experienceId: string | null;
  cafeId: string | null;
  date: string;
  time: string;
  venue: string;
  message: string | null;
  expiresAt: string;
  status: DateInvitationStatus;
  createdByAdminId: string;
  cancelledAt?: string | null;
  createdAt: string;
  /** Admin view includes per-recipient rows; member view includes ONLY the member's own row. */
  recipients: DateInvitationRecipient[];
}

export interface CreateDateInvitationInput {
  title: string;
  invitationMode: DateInvitationMode;
  userIds: string[];
  experienceId?: string | null;
  cafeId?: string | null;
  date: string;
  time: string;
  venue: string;
  message?: string | null;
  expiresAt?: string | null;
}

/* ---------------- Member-to-Member Date Invitations & Café Reservations ---------------- */

export type MemberDateInvitationStatus =
  | "pending"
  | "accepted"
  | "declined"
  | "cancelled"
  | "expired";

export type MemberDateInvitationArrangement =
  | "undecided"
  | "reservation_requested"
  | "manage_by_own";

export type DateInvitationReservationStatus =
  | "pending"
  | "approved"
  | "confirmed"
  | "rejected"
  | "cancelled";

/** Strictly safe public profile fields exposed in Date Invitation member search and invitation cards. Never includes email, phone, or private metadata. */
export interface MemberSearchCandidate {
  id: string;
  firstName: string;
  age: number;
  city: string;
  photo: string;
  verified: boolean;
  plan: PlanId | null;
  publicMemberCode: string;
}

export interface DateInvitationAllowance {
  planId: PlanId | null;
  eligible: boolean;
  reason: "MEMBERSHIP_REQUIRED" | "SELECT_NOT_ELIGIBLE" | null;
  /** 0 for Free/Select, 50 for Signature, null for Privé (unlimited). */
  quotaLimit: number | null;
  usedCount: number;
  /** null for Privé (unlimited). */
  remainingCount: number | null;
  unlimited: boolean;
  subscriptionId: string | null;
  billingPeriodStart: string | null;
  billingPeriodEnd: string | null;
}

export interface DateInvitationReservation {
  id: string;
  invitationId: string;
  senderId: string;
  recipientId: string;
  requestedByUserId: string;
  senderName?: string | null;
  senderEmail?: string | null;
  recipientName?: string | null;
  recipientEmail?: string | null;
  requestedByName?: string | null;
  requestedByEmail?: string | null;
  cafeId: string;
  cafeName: string;
  cafeCity?: string | null;
  reservationDate: string; // YYYY-MM-DD
  preferredTime: string;
  guestCount: number;
  specialRequests: string;
  status: DateInvitationReservationStatus;
  paymentId?: string | null;
  paymentStatus?: "pending" | "paid" | "failed" | "refunded";
  paymentAmount?: number;
  paymentReference?: string | null;
  paidAt?: string | null;
  confirmedAt?: string | null;
  confirmationEmailSentAt?: string | null;
  confirmationEmailError?: string | null;
  contactName?: string | null;
  contactEmail?: string | null;
  adminNote: string;
  reviewedByAdminId: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MemberDateInvitation {
  id: string;
  senderId: string;
  recipientId: string;
  status: MemberDateInvitationStatus;
  arrangement: MemberDateInvitationArrangement;
  subscriptionId: string;
  planId: "plus" | "elite";
  billingPeriodStart: string;
  billingPeriodEnd: string;
  message: string | null;
  respondedAt: string | null;
  arrangementSelectedBy: string | null;
  arrangementSelectedAt: string | null;
  createdAt: string;
  updatedAt: string;
  sender: MemberSearchCandidate;
  recipient: MemberSearchCandidate;
  reservation: DateInvitationReservation | null;
}

export interface SubmitDateInvitationReservationInput {
  invitationId: string;
  cafeId: string;
  reservationDate: string;
  preferredTime: string;
  guestCount: number;
  specialRequests?: string;
}

