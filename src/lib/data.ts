import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as mock from "./mockDb";
import { supabaseBackend } from "./supabase/db";
import { isSupabaseConfigured } from "./supabase";
import { PLANS } from "../data/seed";
import type { LiveVisitorStats } from "./presence";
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
  DateOfferSource,
  InvestorRecord,
  Like,
  ManualDateOffer,
  Match,
  MatchPreferences,
  MatchProposal,
  MemberDateInvitation,
  MemberSearchCandidate,
  MembershipPlan,
  MembershipPass,
  CreateMembershipPassInput,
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
} from "./types";

/* =====================================================================
 * Unified data layer.
 *
 * Every screen talks to `Backend` — never to mockDb or Supabase directly.
 * - Demo mode (no env vars):   async wrappers around the local mockDb.
 * - Supabase mode (env vars):   the real Supabase backend (RLS-enforced).
 *
 * useBackend() picks the implementation; useAsync() is the standard
 * read pattern: const { data, loading, error, refresh } =
 *   useAsync((b) => b.notificationsFor(user.id), [user?.id], []).
 * ===================================================================== */

export interface Session {
  userId: string;
  role: "user" | "admin";
}

export type BackendEvent =
  | "profiles" | "likes" | "matches" | "notifications" | "applications"
  | "bookings" | "cafes" | "payments" | "subscriptions" | "reports"
  | "blocks" | "conversations" | "settings" | "cms" | "investors" | "activity"
  | "passes" | "membership_passes" | "proposals"
  | "date_offers" | "invitations"
  | "member_invitations" | "invitation_reservations";

export interface Backend {
  readonly mode: "demo" | "supabase";
  getUser(id: string): Promise<UserProfile | undefined>;
  listProfiles(): Promise<UserProfile[]>;
  updateUser(id: string, patch: Partial<UserProfile>): Promise<UserProfile | undefined>;
  /**
   * Upload a profile photo. Returns the displayable photo URL to store on
   * the profile. `onProgress` receives 0–100 during upload (Supabase mode
   * reports real progress; demo mode simulates it).
   */
  uploadPhoto(userId: string, file: File, onProgress?: (pct: number) => void): Promise<string>;
  /** Remove a profile photo from storage (profile array update is the caller's job). */
  deletePhoto(userId: string, photoUrl: string): Promise<void>;
  /**
   * Permanently delete the member's own account and personal data
   * (profile, photos, likes, matches, messages, notifications,
   * applications, bookings, blocks, reports).
   * Payment and subscription rows are RETAINED with the user link
   * anonymized, for accounting/audit purposes (disclosed in the UI).
   * Must only ever be called for the signed-in user's own id.
   */
  deleteAccount(userId: string): Promise<void>;
  getPrefs(userId: string): Promise<MatchPreferences>;
  savePrefs(userId: string, prefs: MatchPreferences): Promise<void>;
  hasLiked(from: string, to: string): Promise<boolean>;
  hasPassed(from: string, to: string): Promise<boolean>;
  sendLike(from: string, to: string): Promise<SendLikeResult>;
  sendPass(from: string, to: string): Promise<void>;
  /** Today's like/interest usage for the free-tier daily caps. */
  getDailyUsage(userId: string): Promise<DailyUsage>;
  /** Record one profile-interest view; throws DAILY_INTEREST_LIMIT_REACHED when capped. */
  recordProfileInterest(viewerId: string, viewedId: string): Promise<{ used: number; limit: number }>;
  likesReceived(userId: string): Promise<Like[]>;
  getReceivedLikesSummary(userId: string): Promise<ReceivedLikesSummary>;
  likesSent(userId: string): Promise<Like[]>;
  matchesFor(userId: string): Promise<Match[]>;
  allMatches(): Promise<Match[]>;
  unmatch(matchId: string, byUserId: string): Promise<void>;
  saveProfile(userId: string, profileId: string): Promise<void>;
  unsaveProfile(userId: string, profileId: string): Promise<void>;
  savedProfiles(userId: string): Promise<string[]>;
  blockUser(blockerId: string, blockedId: string): Promise<void>;
  unblockUser(blockerId: string, blockedId: string): Promise<void>;
  blockedBy(userId: string): Promise<Block[]>;
  getBlockedUsers(userId: string): Promise<BlockedUserEntry[]>;
  isBlocked(a: string, b: string): Promise<boolean>;
  fileReport(r: Omit<Report, "id" | "status" | "createdAt">): Promise<Report>;
  listReports(): Promise<Report[]>;
  setReportStatus(id: string, status: Report["status"], actorId?: string): Promise<void>;
  conversationsFor(userId: string): Promise<Conversation[]>;
  messagesFor(conversationId: string): Promise<Message[]>;
  sendMessage(conversationId: string, senderId: string, text: string): Promise<Message | null>;
  markConversationRead(conversationId: string, userId: string): Promise<void>;
  setTyping(conversationId: string, userId: string, isTyping: boolean): void;
  subscribeMessages(conversationId: string, cb: (m: Message) => void, onSync?: () => void): () => void;
  subscribeTyping(conversationId: string, cb: (userId: string, isTyping: boolean) => void): () => void;
  notificationsFor(userId: string): Promise<AppNotification[]>;
  unreadCount(userId: string): Promise<number>;
  markNotificationRead(id: string): Promise<void>;
  markAllNotificationsRead(userId: string): Promise<void>;
  pushNotification(n: Omit<AppNotification, "id" | "createdAt" | "read">): Promise<void>;
  listExperiences(): Promise<DateExperience[]>;
  getExperience(id: string): Promise<DateExperience | undefined>;
  experienceById(id: string): Promise<DateExperience | undefined>;
  applyForExperience(input: {
    userId: string; experienceId: string; slotDate: string; slotTime: string; note: string;
  }): Promise<DateApplication>;
  applicationsFor(userId: string): Promise<DateApplication[]>;
  allApplications(): Promise<DateApplication[]>;
  setApplicationStatus(id: string, status: DateApplication["status"], adminNote: string | null, actorId: string): Promise<void>;
  cancelApplication(id: string, userId: string): Promise<void>;
  bookingsFor(userId: string): Promise<DateBooking[]>;
  allBookings(): Promise<DateBooking[]>;
  createBooking(input: Omit<DateBooking, "id" | "createdAt">, actorId: string): Promise<DateBooking>;
  setBookingStatus(id: string, status: DateBooking["status"], actorId: string): Promise<void>;
  listCafes(): Promise<Cafe[]>;
  getCafe(id: string): Promise<Cafe | undefined>;
  upsertCafe(cafe: Cafe, actorId: string): Promise<void>;
  saveCafe(userId: string, cafeId: string): Promise<void>;
  unsaveCafe(userId: string, cafeId: string): Promise<void>;
  savedCafeIds(userId: string): Promise<string[]>;
  isCafeSaved(userId: string, cafeId: string): Promise<boolean>;
  listPlans(): Promise<MembershipPlan[]>;
  activeSubscription(userId: string): Promise<Subscription | undefined>;
  subscriptionsFor(userId: string): Promise<Subscription[]>;
  allSubscriptions(): Promise<Subscription[]>;
  cancelSubscription(subscriptionId: string, actorId: string, reason?: string): Promise<void>;
  extendSubscription(subscriptionId: string, extensionDays: number, actorId: string, reason?: string): Promise<Subscription>;
  purchaseMembership(userId: string, planId: PlanId, amount: number): Promise<Payment>;
  verifyPayment(paymentId: string, actorId: string): Promise<Payment | undefined>;
  createExperienceOrder(userId: string, input: CreateExperienceOrderInput): Promise<Payment>;
  verifyExperiencePayment(
    paymentId: string,
    userId: string,
  ): Promise<VerifyExperiencePaymentResult>;
  createTableReservationOrder(
    userId: string,
    input: CreateTableReservationOrderInput,
  ): Promise<Payment>;
  verifyTableReservationPayment(
    paymentId: string,
    userId: string,
  ): Promise<VerifyTableReservationPaymentResult>;
  createDateInvitationReservationOrder(
    userId: string,
    input: CreateDateInvitationReservationOrderInput,
  ): Promise<CreateDateInvitationReservationOrderResult>;
  verifyDateInvitationReservationPayment(
    paymentId: string,
    userId: string,
  ): Promise<VerifyDateInvitationReservationPaymentResult>;
  failReservationPayment(paymentId: string, userId: string, reason?: string): Promise<void>;
  recordCashPayment(userId: string, amount: number, note: string, actorId: string): Promise<Payment>;
  refundPayment(paymentId: string, actorId: string, reason?: string): Promise<void>;
  createDirectUpiMembershipOrder(userId: string, planId: PlanId): Promise<CreateDirectUpiOrderResult>;
  getDirectUpiPaymentStatus(
    lookup: { paymentId?: string; datevraOrderId?: string },
    userId: string,
  ): Promise<DirectUpiPaymentStatusResult>;
  adminReviewDirectUpiPayment(
    paymentId: string,
    decision: AdminReviewDirectUpiDecision,
    actorId: string,
    options: { utr?: string; reason: string },
  ): Promise<Payment>;
  directUpiPaymentEventsFor(paymentId: string): Promise<DirectUpiPaymentEvent[]>;
  submitUpiPaymentProof(input: SubmitUpiProofInput, userId: string): Promise<SubmitUpiProofResult>;
  getPaymentProofsFor(paymentId: string): Promise<UpiPaymentProof[]>;
  allUpiPaymentProofs(): Promise<UpiPaymentProof[]>;
  getUpiProofSignedUrl(proofId: string, userId: string): Promise<{ signedUrl: string; expiresInSeconds: number }>;
  adminReviewUpiProof(
    proofId: string,
    decision: AdminReviewUpiProofDecision,
    reason: string,
    actorId: string,
  ): Promise<UpiPaymentProof>;
  adminReconcileBankTransaction(
    input: BankReconcileInput,
    actorId: string,
  ): Promise<BankReconcileResult>;
  listBankTransactions(): Promise<BankTransaction[]>;
  paymentsFor(userId: string): Promise<Payment[]>;
  allPayments(): Promise<Payment[]>;
  listInvestors(): Promise<InvestorRecord[]>;
  upsertInvestor(rec: InvestorRecord, actorId: string): Promise<void>;
  recordInvestorPayout(id: string, amount: number, actorId: string): Promise<void>;
  listActivity(): Promise<ActivityLog[]>;
  logActivity(actorId: string, action: string, detail: string): Promise<void>;
  getCmsPage(slug: string): Promise<CmsPage | undefined>;
  saveCmsPage(page: CmsPage, actorId: string): Promise<void>;
  getSettings(): Promise<PlatformSettings>;
  saveSettings(s: PlatformSettings, actorId: string): Promise<void>;
  allUsers(): Promise<UserProfile[]>;
  searchAdminUsers?(query: string): Promise<UserProfile[]>;
  setUserVerified(id: string, verified: boolean, actorId: string, note?: string): Promise<void>;
  revenueSummary(): Promise<{
    membership: number; experience: number; cash: number; refunded: number;
    cafeCommissions: number; total: number; payments: number;
    activeSubscriptions: number; totalUsers: number; totalMatches: number;
    pendingApplications: number;
  }>;
  /* ---------------- complimentary passes ---------------- */
  listComplimentaryPasses(): Promise<ComplimentaryPass[]>;
  createComplimentaryPass(input: {
    cafeId: string; issuedToUserId?: string | null; note?: string | null;
    expiresAt?: string | null;
  }, adminId: string): Promise<ComplimentaryPass>;
  redeemComplimentaryPass(code: string, userId: string): Promise<ComplimentaryPass>;
  revokeComplimentaryPass(id: string, adminId: string, reason?: string | null): Promise<RevokeComplimentaryPassResult>;
  myComplimentaryPasses(userId: string): Promise<ComplimentaryPass[]>;
  /* ---------------- membership passes ---------------- */
  listMembershipPasses(): Promise<MembershipPass[]>;
  createMembershipPass(input: CreateMembershipPassInput, adminId: string): Promise<MembershipPass>;
  revokeMembershipPass(passId: string, reason: string | null, adminId: string): Promise<MembershipPass>;
  redeemMembershipPass(code: string, userId?: string): Promise<RedeemMembershipPassResult>;
  /* ---------------- curated match proposals ---------------- */
  listMatchProposals(): Promise<MatchProposal[]>;
  createMatchProposal(userAId: string, userBId: string, message: string | null, adminId: string): Promise<MatchProposal>;
  respondToMatchProposal(proposalId: string, userId: string, accept: boolean): Promise<MatchProposal>;
  myMatchProposals(userId: string): Promise<MatchProposal[]>;
  /* ---------------- automatic date offers (Req 3) ---------------- */
  getAutoDateOfferSummary(): Promise<AutoDateOfferSummary>;
  evaluateInitialAutoDateOffers(): Promise<Record<string, unknown>>;
  listAutomaticDateOffers(): Promise<AutomaticDateOffer[]>;
  myAutomaticDateOffers(userId: string): Promise<AutomaticDateOffer[]>;
  respondToAutomaticDateOffer(offerId: string, userId: string, accept: boolean): Promise<AutomaticDateOffer>;
  /* ---------------- manual date offers (Req 4) ---------------- */
  listManualDateOffers(): Promise<ManualDateOffer[]>;
  myManualDateOffers(userId: string): Promise<ManualDateOffer[]>;
  createManualDateOffer(input: CreateManualDateOfferInput, adminId: string): Promise<ManualDateOffer>;
  cancelManualDateOffer(offerId: string, reason: string | null, adminId: string): Promise<ManualDateOffer>;
  respondToManualDateOffer(offerId: string, userId: string, accept: boolean): Promise<ManualDateOffer>;
  listDateOfferEvents(offerId?: string): Promise<DateOfferEvent[]>;
  /* ---------------- invitation dates (Req 5) ---------------- */
  listDateInvitations(): Promise<DateInvitation[]>;
  myDateInvitations(userId: string): Promise<DateInvitation[]>;
  createDateInvitation(input: CreateDateInvitationInput, adminId: string): Promise<DateInvitation>;
  cancelDateInvitation(invitationId: string, adminId: string): Promise<DateInvitation>;
  respondToDateInvitation(invitationId: string, userId: string, accept: boolean): Promise<DateInvitationRecipient>;
  /* ---------------- verified membership celebration (Req 7) ---------------- */
  acknowledgeMembershipCelebration(paymentId: string, userId: string): Promise<string>;
  /* ---------------- date offer received celebration ---------------- */
  acknowledgeDateOfferCelebration(source: DateOfferSource, offerId: string, userId: string): Promise<string>;
  /* ---------------- member date invitations & café reservations ---------------- */
  searchMembersForDateInvitation(callerId: string, query: string, limit?: number): Promise<MemberSearchCandidate[]>;
  getMyDateInvitationAllowance(userId: string): Promise<DateInvitationAllowance>;
  sendMemberDateInvitation(senderId: string, recipientId: string, message?: string | null): Promise<MemberDateInvitation>;
  listMyMemberDateInvitations(userId: string): Promise<MemberDateInvitation[]>;
  respondToMemberDateInvitation(invitationId: string, userId: string, accept: boolean): Promise<MemberDateInvitation>;
  chooseDateInvitationManageByOwn(invitationId: string, userId: string): Promise<MemberDateInvitation>;
  openDateInvitationChat(invitationId: string, userId: string): Promise<Conversation>;
  submitDateInvitationReservation(input: SubmitDateInvitationReservationInput, userId: string): Promise<DateInvitationReservation>;
  adminListInvitationReservations(adminId: string): Promise<DateInvitationReservation[]>;
  adminUpdateInvitationReservationStatus(
    reservationId: string,
    status: DateInvitationReservationStatus,
    adminId: string,
    adminNote?: string | null,
  ): Promise<DateInvitationReservation>;
  /** Coarse invalidation subscription (realtime in Supabase mode). */
  subscribe(evt: BackendEvent, cb: () => void): () => void;
  /** Record an active presence heartbeat for the authenticated user's current tab/device session. */
  heartbeatPresence(
    userId: string,
    sessionId: string,
    options?: { trackOnline?: boolean },
  ): Promise<void>;
  /** Release the current tab/device presence session and mark offline if no active sessions remain. */
  leavePresence(
    userId: string,
    sessionId: string,
    options?: { keepalive?: boolean; hasOtherActiveSessions?: boolean },
  ): Promise<void>;
  /** Subscribe to near-instant realtime presence join/leave signals (optional changed userIds). */
  subscribePresence(cb: (changedUserIds: string[]) => void): () => void;
  /** Record an anonymous website visitor heartbeat for the current browser/tab (zero PII). */
  heartbeatVisitor(visitorId: string, sessionId: string): Promise<void>;
  /** Release the current website visitor tab session. */
  leaveVisitor(visitorId: string, sessionId: string, options?: { keepalive?: boolean }): Promise<void>;
  /** Admin-only: read aggregate live website visitor counts (returns null if migration not applied). */
  getLiveVisitorStats(adminId?: string): Promise<LiveVisitorStats | null>;
  /** Admin-only: subscribe to real-time aggregate live website visitor counter updates. */
  subscribeLiveVisitors(cb: (stats?: LiveVisitorStats) => void): () => void;
  /** Demo-mode only: wipes local data. No-op in Supabase mode. */
  resetDemo?(): void;
}

/* ---------------- demo backend: async wrappers around mockDb ---------------- */

const DEMO_EVENT_MAP: Record<BackendEvent, string | null> = {
  profiles: "profile",
  likes: "likes",
  matches: "matches",
  notifications: "notifications",
  applications: null,
  bookings: "bookings",
  cafes: null,
  payments: "payments",
  subscriptions: "payments",
  reports: null,
  blocks: "blocks",
  conversations: "conversations",
  settings: null,
  cms: null,
  investors: null,
  activity: null,
  passes: "passes",
  membership_passes: "membership_passes",
  proposals: "proposals",
  date_offers: "date_offers",
  invitations: "invitations",
  member_invitations: "member_invitations",
  invitation_reservations: "invitation_reservations",
};

export const demoBackend: Backend = {
  mode: "demo",
  getUser: (id) => Promise.resolve(mock.getUser(id)),
  listProfiles: () => Promise.resolve(mock.listProfiles()),
  updateUser: (id, patch) => Promise.resolve(mock.updateUser(id, patch)),
  uploadPhoto: (userId, file, onProgress) => mock.uploadPhoto(userId, file, onProgress),
  deletePhoto: (userId, photoUrl) => Promise.resolve(mock.deletePhoto(userId, photoUrl)),
  deleteAccount: (userId) => Promise.resolve(mock.deleteAccount(userId)),
  getPrefs: (u) => Promise.resolve(mock.getPrefs(u)),
  savePrefs: (u, p) => Promise.resolve(mock.savePrefs(u, p)),
  hasLiked: (a, b) => Promise.resolve(mock.hasLiked(a, b)),
  hasPassed: (a, b) => Promise.resolve(mock.hasPassed(a, b)),
  sendLike: (a, b) => Promise.resolve(mock.sendLike(a, b)),
  sendPass: (a, b) => Promise.resolve(mock.sendPass(a, b)),
  getDailyUsage: (u) => Promise.resolve(mock.getDailyUsage(u)),
  recordProfileInterest: (a, b) => Promise.resolve(mock.recordProfileInterest(a, b)),
  likesReceived: (u) => Promise.resolve(mock.likesReceived(u)),
  getReceivedLikesSummary: (u) => Promise.resolve(mock.getReceivedLikesSummary(u)),
  likesSent: (u) => Promise.resolve(mock.likesSent(u)),
  matchesFor: (u) => Promise.resolve(mock.matchesFor(u)),
  allMatches: () => Promise.resolve(mock.allMatches()),
  unmatch: (m, b) => Promise.resolve(mock.unmatch(m, b)),
  saveProfile: (u, p) => Promise.resolve(mock.saveProfile(u, p)),
  unsaveProfile: (u, p) => Promise.resolve(mock.unsaveProfile(u, p)),
  savedProfiles: (u) => Promise.resolve(mock.savedProfiles(u)),
  blockUser: (a, b) => Promise.resolve(mock.blockUser(a, b)),
  unblockUser: (a, b) => Promise.resolve(mock.unblockUser(a, b)),
  blockedBy: (u) => Promise.resolve(mock.blockedBy(u)),
  getBlockedUsers: (u) => Promise.resolve(mock.getBlockedUsers(u)),
  isBlocked: (a, b) => Promise.resolve(mock.isBlocked(a, b)),
  fileReport: (r) => Promise.resolve(mock.fileReport(r)),
  listReports: () => Promise.resolve(mock.listReports()),
  setReportStatus: (id, s, a) => Promise.resolve(mock.setReportStatus(id, s, a)),
  conversationsFor: (u) => Promise.resolve(mock.conversationsFor(u)),
  messagesFor: (c) => Promise.resolve(mock.messagesFor(c)),
  sendMessage: (c, s, t) => Promise.resolve(mock.sendMessage(c, s, t)),
  markConversationRead: (c, u) => Promise.resolve(mock.markConversationRead(c, u)),
  setTyping: (c, u, t) => mock.setTyping(c, u, t),
  subscribeMessages: (c, cb, onSync) => mock.onMessage(c, cb, onSync),
  subscribeTyping: (c, cb) => mock.onTyping(c, cb),
  notificationsFor: (u) => Promise.resolve(mock.notificationsFor(u)),
  unreadCount: (u) => Promise.resolve(mock.unreadCount(u)),
  markNotificationRead: (id) => Promise.resolve(mock.markNotificationRead(id)),
  markAllNotificationsRead: (u) => Promise.resolve(mock.markAllNotificationsRead(u)),
  pushNotification: (n) => Promise.resolve(mock.pushNotification(n)),
  listExperiences: () => Promise.resolve(mock.listExperiences()),
  getExperience: (id) => Promise.resolve(mock.getExperience(id)),
  experienceById: (id) => Promise.resolve(mock.experienceById(id)),
  applyForExperience: (i) => Promise.resolve(mock.applyForExperience(i)),
  applicationsFor: (u) => Promise.resolve(mock.applicationsFor(u)),
  allApplications: () => Promise.resolve(mock.allApplications()),
  setApplicationStatus: (id, s, n, a) => Promise.resolve(mock.setApplicationStatus(id, s, n, a)),
  cancelApplication: (id, u) => Promise.resolve(mock.cancelApplication(id, u)),
  bookingsFor: (u) => Promise.resolve(mock.bookingsFor(u)),
  allBookings: () => Promise.resolve(mock.allBookings()),
  createBooking: (i, a) => Promise.resolve(mock.createBooking(i, a)),
  setBookingStatus: (id, s, a) => Promise.resolve(mock.setBookingStatus(id, s, a)),
  listCafes: () => Promise.resolve(mock.listCafes()),
  getCafe: (id) => Promise.resolve(mock.getCafe(id)),
  upsertCafe: (c, a) => Promise.resolve(mock.upsertCafe(c, a)),
  saveCafe: (u, c) => Promise.resolve(mock.saveCafe(u, c)),
  unsaveCafe: (u, c) => Promise.resolve(mock.unsaveCafe(u, c)),
  savedCafeIds: (u) => Promise.resolve(mock.savedCafeIds(u)),
  isCafeSaved: (u, c) => Promise.resolve(mock.isCafeSaved(u, c)),
  listPlans: () => Promise.resolve(PLANS),
  activeSubscription: (u) => Promise.resolve(mock.activeSubscription(u)),
  subscriptionsFor: (u) => Promise.resolve(mock.subscriptionsFor(u)),
  allSubscriptions: () => Promise.resolve(mock.allSubscriptions()),
  cancelSubscription: (id, a, r) => Promise.resolve(mock.cancelSubscription(id, a, r)),
  extendSubscription: (id, d, a, r) => Promise.resolve(mock.extendSubscription(id, d, a, r)),
  purchaseMembership: (u, p, a) => Promise.resolve(mock.purchaseMembership(u, p, a)),
  verifyPayment: (id, a) => Promise.resolve(mock.verifyPayment(id, a)),
  createExperienceOrder: (u, i) => Promise.resolve(mock.createExperienceOrder(u, i)),
  verifyExperiencePayment: (pid, uid) => Promise.resolve(mock.verifyExperiencePayment(pid, uid)),
  createTableReservationOrder: (u, i) => Promise.resolve(mock.createTableReservationOrder(u, i)),
  verifyTableReservationPayment: (pid, uid) => Promise.resolve(mock.verifyTableReservationPayment(pid, uid)),
  createDateInvitationReservationOrder: (u, i) =>
    Promise.resolve(mock.createDateInvitationReservationOrder(u, i)),
  verifyDateInvitationReservationPayment: (pid, uid) =>
    Promise.resolve(mock.verifyDateInvitationReservationPayment(pid, uid)),
  failReservationPayment: (pid, uid, reason) =>
    Promise.resolve(mock.failReservationPayment(pid, uid, reason)),
  recordCashPayment: (u, a, n, ac) => Promise.resolve(mock.recordCashPayment(u, a, n, ac)),
  refundPayment: (id, a, r) => Promise.resolve(mock.refundPayment(id, a, r)),
  createDirectUpiMembershipOrder: (u, p) => Promise.resolve(mock.createDirectUpiMembershipOrder(u, p)),
  getDirectUpiPaymentStatus: (lookup, u) => Promise.resolve(mock.getDirectUpiPaymentStatus(lookup, u)),
  adminReviewDirectUpiPayment: (id, d, a, o) => Promise.resolve(mock.adminReviewDirectUpiPayment(id, d, a, o)),
  directUpiPaymentEventsFor: (id) => Promise.resolve(mock.directUpiPaymentEventsFor(id)),
  submitUpiPaymentProof: (input, userId) => mock.submitUpiPaymentProof(input, userId),
  getPaymentProofsFor: (paymentId) => Promise.resolve(mock.getPaymentProofsFor(paymentId)),
  allUpiPaymentProofs: () => Promise.resolve(mock.allUpiPaymentProofs()),
  getUpiProofSignedUrl: (proofId, userId) => Promise.resolve(mock.getUpiProofSignedUrl(proofId, userId)),
  adminReviewUpiProof: (proofId, decision, reason, actorId) =>
    Promise.resolve(mock.adminReviewUpiProof(proofId, decision, reason, actorId)),
  adminReconcileBankTransaction: (input, actorId) =>
    Promise.resolve(mock.adminReconcileBankTransaction(input, actorId)),
  listBankTransactions: () => Promise.resolve(mock.listBankTransactions()),
  paymentsFor: (u) => Promise.resolve(mock.paymentsFor(u)),
  allPayments: () => Promise.resolve(mock.allPayments()),
  listInvestors: () => Promise.resolve(mock.listInvestors()),
  upsertInvestor: (r, a) => Promise.resolve(mock.upsertInvestor(r, a)),
  recordInvestorPayout: (id, a, ac) => Promise.resolve(mock.recordInvestorPayout(id, a, ac)),
  listActivity: () => Promise.resolve(mock.listActivity()),
  logActivity: (actorId, action, detail) => Promise.resolve(mock.logActivity(actorId, action, detail)),
  getCmsPage: (s) => Promise.resolve(mock.getCmsPage(s)),
  saveCmsPage: (p, a) => Promise.resolve(mock.saveCmsPage(p, a)),
  getSettings: () => Promise.resolve(mock.getSettings()),
  saveSettings: (s, a) => Promise.resolve(mock.saveSettings(s, a)),
  allUsers: () => Promise.resolve(mock.allUsers()),
  searchAdminUsers: (query) => {
    const q = query.trim().toLowerCase();
    const list = mock.allUsers().filter((u) => !u.isAdmin && u.id !== "admin-1");
    if (!q) return Promise.resolve(list.slice(0, 50));
    return Promise.resolve(
      list
        .filter((u) => {
          const full = `${u.firstName} ${u.lastName ?? ""}`.toLowerCase();
          return (
            full.includes(q) ||
            (u.email ?? "").toLowerCase().includes(q) ||
            (u.publicMemberCode ?? "").toLowerCase().includes(q) ||
            u.id.toLowerCase().includes(q) ||
            (u.city ?? "").toLowerCase().includes(q)
          );
        })
        .slice(0, 50),
    );
  },
  setUserVerified: (id, v, a, n) => Promise.resolve(mock.setUserVerified(id, v, a, n)),
  revenueSummary: () => Promise.resolve(mock.revenueSummary()),
  listComplimentaryPasses: () => Promise.resolve(mock.listComplimentaryPasses()),
  createComplimentaryPass: (input, a) => Promise.resolve(mock.createComplimentaryPass(input, a)),
  redeemComplimentaryPass: (code, u) => Promise.resolve(mock.redeemComplimentaryPass(code, u)),
  revokeComplimentaryPass: (id, a, r) => Promise.resolve(mock.revokeComplimentaryPass(id, a, r)),
  myComplimentaryPasses: (u) => Promise.resolve(mock.myComplimentaryPasses(u)),
  listMembershipPasses: () => Promise.resolve(mock.listMembershipPasses()),
  createMembershipPass: (i, a) => Promise.resolve(mock.createMembershipPass(i, a)),
  revokeMembershipPass: (id, r, a) => Promise.resolve(mock.revokeMembershipPass(id, r, a)),
  redeemMembershipPass: (code, userId) => Promise.resolve(mock.redeemMembershipPass(code, userId)),
  listMatchProposals: () => Promise.resolve(mock.listMatchProposals()),
  createMatchProposal: (a, b, m, ad) => Promise.resolve(mock.createMatchProposal(a, b, m, ad)),
  respondToMatchProposal: (id, u, ac) => Promise.resolve(mock.respondToMatchProposal(id, u, ac)),
  myMatchProposals: (u) => Promise.resolve(mock.myMatchProposals(u)),
  getAutoDateOfferSummary: () => Promise.resolve(mock.getAutoDateOfferSummary()),
  evaluateInitialAutoDateOffers: () => Promise.resolve(mock.evaluateInitialAutoDateOffers()),
  listAutomaticDateOffers: () => Promise.resolve(mock.listAutomaticDateOffers()),
  myAutomaticDateOffers: (u) => Promise.resolve(mock.myAutomaticDateOffers(u)),
  respondToAutomaticDateOffer: (id, u, ac) => Promise.resolve(mock.respondToAutomaticDateOffer(id, u, ac)),
  listManualDateOffers: () => Promise.resolve(mock.listManualDateOffers()),
  myManualDateOffers: (u) => Promise.resolve(mock.myManualDateOffers(u)),
  createManualDateOffer: (i, a) => Promise.resolve(mock.createManualDateOffer(i, a)),
  cancelManualDateOffer: (id, r, a) => Promise.resolve(mock.cancelManualDateOffer(id, r, a)),
  respondToManualDateOffer: (id, u, ac) => Promise.resolve(mock.respondToManualDateOffer(id, u, ac)),
  listDateOfferEvents: (id) => Promise.resolve(mock.listDateOfferEvents(id)),
  listDateInvitations: () => Promise.resolve(mock.listDateInvitations()),
  myDateInvitations: (u) => Promise.resolve(mock.myDateInvitations(u)),
  createDateInvitation: (i, a) => Promise.resolve(mock.createDateInvitation(i, a)),
  cancelDateInvitation: (id, a) => Promise.resolve(mock.cancelDateInvitation(id, a)),
  respondToDateInvitation: (id, u, ac) => Promise.resolve(mock.respondToDateInvitation(id, u, ac)),
  acknowledgeMembershipCelebration: (pid, uid) => Promise.resolve(mock.acknowledgeMembershipCelebration(pid, uid)),
  acknowledgeDateOfferCelebration: (src, oid, uid) => Promise.resolve(mock.acknowledgeDateOfferCelebration(src, oid, uid)),
  searchMembersForDateInvitation: (c, q, l) => Promise.resolve(mock.searchMembersForDateInvitation(c, q, l)),
  getMyDateInvitationAllowance: (u) => Promise.resolve(mock.getMyDateInvitationAllowance(u)),
  sendMemberDateInvitation: (s, r, m) => Promise.resolve(mock.sendMemberDateInvitation(s, r, m)),
  listMyMemberDateInvitations: (u) => Promise.resolve(mock.listMyMemberDateInvitations(u)),
  respondToMemberDateInvitation: (id, u, a) => Promise.resolve(mock.respondToMemberDateInvitation(id, u, a)),
  chooseDateInvitationManageByOwn: (id, u) => Promise.resolve(mock.chooseDateInvitationManageByOwn(id, u)),
  openDateInvitationChat: (id, u) => Promise.resolve(mock.openDateInvitationChat(id, u)),
  submitDateInvitationReservation: (i, u) => Promise.resolve(mock.submitDateInvitationReservation(i, u)),
  adminListInvitationReservations: (a) => Promise.resolve(mock.adminListInvitationReservations(a)),
  adminUpdateInvitationReservationStatus: (id, st, a, n) =>
    Promise.resolve(mock.adminUpdateInvitationReservationStatus(id, st, a, n)),
  subscribe: (evt, cb) => {
    const name = DEMO_EVENT_MAP[evt];
    return name ? mock.onEvent(name, () => cb()) : () => undefined;
  },
  heartbeatPresence: (userId, sessionId, options) =>
    Promise.resolve(mock.heartbeatPresence(userId, sessionId, options)),
  leavePresence: (userId, sessionId, options) =>
    Promise.resolve(mock.leavePresence(userId, sessionId, options)),
  subscribePresence: (cb) =>
    mock.onEvent("profile", (payload) => {
      const uid =
        payload && typeof payload === "object" && "id" in payload && typeof (payload as { id?: unknown }).id === "string"
          ? [(payload as { id: string }).id]
          : [];
      cb(uid);
    }),
  heartbeatVisitor: (visitorId, sessionId) =>
    Promise.resolve(mock.heartbeatVisitor(visitorId, sessionId)),
  leaveVisitor: (visitorId, sessionId) =>
    Promise.resolve(mock.leaveVisitor(visitorId, sessionId)),
  getLiveVisitorStats: (adminId) =>
    Promise.resolve(mock.getLiveVisitorStats(adminId)),
  subscribeLiveVisitors: (cb) => mock.subscribeLiveVisitors(cb),
  resetDemo: () => mock.resetDemo(),
};

/* ---------------- selection + hooks ---------------- */

export function getBackend(): Backend {
  return isSupabaseConfigured ? supabaseBackend : demoBackend;
}

export function backendMode(): "demo" | "supabase" {
  return isSupabaseConfigured ? "supabase" : "demo";
}

export function useBackend(): Backend {
  return useMemo(() => getBackend(), []);
}

interface AsyncState<T> {
  data: T;
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

/**
 * Standard read pattern. `initial` avoids null checks at call sites.
 * Automatically re-runs when deps change; call refresh() after mutations.
 *
 * Pass `cacheKey` + `cacheTtlMs` to serve repeat reads from a short-lived
 * in-memory cache (avoids redundant Supabase round-trips when navigating
 * between pages). refresh() always bypasses the cache.
 */
const asyncCache = new Map<string, { at: number; value: unknown }>();
const inFlightCache = new Map<string, Promise<unknown>>();

export function useAsync<T>(
  fn: (db: Backend) => Promise<T>,
  deps: unknown[],
  initial: T,
  opts?: { cacheKey?: string; cacheTtlMs?: number },
): AsyncState<T> {
  const db = useBackend();
  const [data, setData] = useState<T>(initial);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const cacheKey = opts?.cacheKey;
  const cacheTtlMs = opts?.cacheTtlMs ?? 30_000;

  const refresh = useCallback(() => {
    if (cacheKey) {
      asyncCache.delete(cacheKey);
      inFlightCache.delete(cacheKey);
    }
    setTick((t) => t + 1);
  }, [cacheKey]);

  useEffect(() => {
    let cancelled = false;
    // Serve from cache when fresh (skip on manual refresh ticks).
    if (cacheKey && tick === 0) {
      const hit = asyncCache.get(cacheKey);
      if (hit && Date.now() - hit.at < cacheTtlMs) {
        setData(hit.value as T);
        setLoading(false);
        return;
      }
    }
    setLoading(true);
    setError(null);

    let promise: Promise<T>;
    if (cacheKey && tick === 0 && inFlightCache.has(cacheKey)) {
      promise = inFlightCache.get(cacheKey) as Promise<T>;
    } else {
      promise = fnRef.current(db);
      if (cacheKey) {
        inFlightCache.set(cacheKey, promise);
        promise.finally(() => {
          if (inFlightCache.get(cacheKey) === promise) {
            inFlightCache.delete(cacheKey);
          }
        });
      }
    }

    promise
      .then((d) => {
        if (!cancelled) {
          if (cacheKey) asyncCache.set(cacheKey, { at: Date.now(), value: d });
          setData(d);
          setLoading(false);
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : "Something went wrong.");
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, tick, ...deps]);

  return { data, loading, error, refresh };
}