/**
 * Pass Purchase & Pass Redemption Celebration Video helpers.
 *
 * Uses the exact existing approved Datevra couple-walking celebration video asset
 * and keeps Pass Purchase and Pass Redemption strictly independent.
 */

import type {
  ComplimentaryPass,
  Payment,
  RedeemMembershipPassResult,
} from "./types";

/**
 * Exact approved Datevra couple-walking celebration video stored in
 * `/public/assets/aistudio/DATEVRA-congratulations-no-watermark_aec64944.mp4`.
 */
export const PASS_CELEBRATION_VIDEO_SRC =
  "/assets/aistudio/DATEVRA-congratulations-no-watermark_aec64944.mp4";

export const PASS_CELEBRATION_VIDEO_WEBM_SRC =
  "/assets/aistudio/DATEVRA-congratulations-no-watermark_aec64944.webm";

export const PASS_CELEBRATION_POSTER_SRC =
  "/assets/aistudio/DATEVRA-congratulations-poster.jpg";

export type PassCelebrationEventType = "purchase" | "redemption";

export interface PassCelebrationCopy {
  kicker: string;
  headline: string;
  subtext: string;
  continueLabel: string;
  skipLabel: string;
  loadingLabel: string;
  fallbackLabel: string;
  fallbackBody: string;
  videoAriaLabel: string;
}

export const PASS_CELEBRATION_COPY: Record<
  PassCelebrationEventType,
  PassCelebrationCopy
> = {
  purchase: {
    kicker: "Pass Purchased",
    headline: "CONGRATULATIONS! YOUR PASS PURCHASE IS SUCCESSFUL!",
    subtext: "Your Datevra journey is ready to begin.",
    continueLabel: "Continue",
    skipLabel: "Skip",
    loadingLabel: "Preparing your Datevra celebration…",
    fallbackLabel: "Pass Purchase Confirmed",
    fallbackBody:
      "The celebration video could not load on this device, but your pass purchase is confirmed and active.",
    videoAriaLabel: "Datevra pass purchase celebration video",
  },
  redemption: {
    kicker: "Pass Redeemed",
    headline: "CONGRATULATIONS! YOUR PASS HAS BEEN REDEEMED!",
    subtext: "Your Datevra experience awaits you.",
    continueLabel: "Continue",
    skipLabel: "Skip",
    loadingLabel: "Preparing your Datevra celebration…",
    fallbackLabel: "Pass Redemption Confirmed",
    fallbackBody:
      "The celebration video could not load on this device, but your pass has been redeemed successfully.",
    videoAriaLabel: "Datevra pass redemption celebration video",
  },
};

export interface PassCelebrationPayload {
  /** Strictly separates Pass Purchase vs Pass Redemption celebration triggers */
  eventType: PassCelebrationEventType;
  /** Backend transaction / payment / pass reference ID for strict idempotency */
  eventId: string;
  /** Server-confirmed copy shown only after a successful redemption. */
  celebrationMessage?: string;
  /** Optional plan or venue name displayed as subtle supporting context */
  detailLabel?: string;
  /** Optional subtitle/tagline */
  detailSubtext?: string;
  /** Existing Datevra route destination after Continue or Skip */
  destinationPath: "/membership" | "/passes";
}

export function getPassCelebrationSubtext(payload: PassCelebrationPayload): string {
  const message = payload.eventType === "redemption" ? payload.celebrationMessage?.trim() : "";
  return message || PASS_CELEBRATION_COPY[payload.eventType].subtext;
}

/**
 * Identifies whether a `payments` record originates from a Membership Pass
 * (`MEM-XXXX-XXXX-XXXX`) redemption rather than a paid checkout purchase.
 *
 * Matches both Supabase Migration 024 (`method = 'membership_pass'`,
 * `razorpay_order_id = 'pass_ord_...'`, `razorpay_payment_id = 'pass_pay_...'`)
 * and `mockDb.redeemMembershipPass`.
 */
export function isPassRedemptionPayment(
  payment: Pick<Payment, "method" | "razorpayOrderId" | "razorpayPaymentId">,
): boolean {
  const method = (payment.method ?? "").trim().toLowerCase();
  if (method === "membership_pass") return true;
  if (
    typeof payment.razorpayOrderId === "string" &&
    payment.razorpayOrderId.startsWith("pass_ord_")
  ) {
    return true;
  }
  if (
    typeof payment.razorpayPaymentId === "string" &&
    payment.razorpayPaymentId.startsWith("pass_pay_")
  ) {
    return true;
  }
  return false;
}

/**
 * Returns true ONLY for genuinely verified paid pass/membership purchases.
 * Strictly excludes pending, failed, refunded, non-membership, and pass-redemption records.
 */
export function isVerifiedPassPurchasePayment(
  payment: Payment | null | undefined,
): payment is Payment {
  if (!payment) return false;
  return (
    typeof payment.id === "string" &&
    payment.id.trim().length > 0 &&
    payment.kind === "membership" &&
    payment.status === "verified" &&
    !isPassRedemptionPayment(payment)
  );
}

/**
 * Returns true ONLY for genuinely verified membership pass redemption ledger records.
 * Strictly excludes paid purchases and any non-verified statuses.
 */
export function isVerifiedMembershipPassRedemptionPayment(
  payment: Payment | null | undefined,
): payment is Payment {
  if (!payment) return false;
  return (
    typeof payment.id === "string" &&
    payment.id.trim().length > 0 &&
    payment.kind === "membership" &&
    payment.status === "verified" &&
    isPassRedemptionPayment(payment)
  );
}

/**
 * Validates that a `redeemMembershipPass` backend response represents a genuine,
 * server-confirmed redemption with real backend reference IDs.
 */
export function isConfirmedMembershipPassRedemption(
  result: RedeemMembershipPassResult | null | undefined,
): result is RedeemMembershipPassResult & {
  success: true;
  paymentId: string;
  subscriptionId: string;
} {
  if (!result || result.success !== true) return false;
  return (
    typeof result.paymentId === "string" &&
    result.paymentId.trim().length > 0 &&
    typeof result.subscriptionId === "string" &&
    result.subscriptionId.trim().length > 0
  );
}

/**
 * Validates that a `redeemComplimentaryPass` backend response represents a genuine,
 * server-confirmed venue pass redemption with a real backend pass ID.
 */
export function isConfirmedComplimentaryPassRedemption(
  pass: ComplimentaryPass | null | undefined,
): pass is ComplimentaryPass {
  if (!pass) return false;
  return (
    typeof pass.id === "string" &&
    pass.id.trim().length > 0 &&
    pass.status === "redeemed"
  );
}

/**
 * Lightweight in-memory + session deduplication guard for direct backend-confirmed
 * redemption events (such as complimentary venue pass redemptions where the DB RPC
 * itself enforces single-use atomically).
 */
export interface PassEventDedupeGuard {
  claim(userId: string, eventId: string): boolean;
  hasClaimed(userId: string, eventId: string): boolean;
  reset(): void;
}

const SESSION_GUARD_PREFIX = "datevra_pass_redemption_celebration_v1:";

export function createPassEventDedupeGuard(options?: {
  useSessionStorage?: boolean;
}): PassEventDedupeGuard {
  const claimed = new Set<string>();
  const useSessionStorage = options?.useSessionStorage ?? true;

  const makeKey = (userId: string, eventId: string) =>
    `${userId.trim()}:${eventId.trim()}`;

  const readPersisted = (userId: string): Set<string> => {
    if (!useSessionStorage) return new Set();
    try {
      if (typeof sessionStorage === "undefined") return new Set();
      const raw = sessionStorage.getItem(`${SESSION_GUARD_PREFIX}${userId}`);
      if (!raw) return new Set();
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? new Set(parsed.filter((v): v is string => typeof v === "string"))
        : new Set();
    } catch {
      return new Set();
    }
  };

  const writePersisted = (userId: string, ids: Set<string>) => {
    if (!useSessionStorage) return;
    try {
      if (typeof sessionStorage === "undefined") return;
      const trimmed = Array.from(ids).slice(-50);
      sessionStorage.setItem(
        `${SESSION_GUARD_PREFIX}${userId}`,
        JSON.stringify(trimmed),
      );
    } catch {
      // Ignore restricted storage environments; in-memory set still protects session.
    }
  };

  return {
    hasClaimed(userId: string, eventId: string): boolean {
      const cleanUser = userId.trim();
      const cleanEvent = eventId.trim();
      if (!cleanUser || !cleanEvent) return false;
      const key = makeKey(cleanUser, cleanEvent);
      if (claimed.has(key)) return true;
      return readPersisted(cleanUser).has(cleanEvent);
    },

    claim(userId: string, eventId: string): boolean {
      const cleanUser = userId.trim();
      const cleanEvent = eventId.trim();
      if (!cleanUser || !cleanEvent) return false;
      const key = makeKey(cleanUser, cleanEvent);
      const persisted = readPersisted(cleanUser);
      if (claimed.has(key) || persisted.has(cleanEvent)) {
        claimed.add(key);
        return false;
      }
      claimed.add(key);
      persisted.add(cleanEvent);
      writePersisted(cleanUser, persisted);
      return true;
    },

    reset(): void {
      claimed.clear();
    },
  };
}