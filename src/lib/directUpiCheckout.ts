import type { Payment, PaymentStatus, ReconciliationStatus } from "./types";

export interface DirectUpiStatusPresentation {
  label: string;
  tone: "gold" | "green" | "rose" | "muted";
  headline: string;
  detail: string;
  isActivated: boolean;
  isFinal: boolean;
  canRetry: boolean;
  isObservedPendingReconciliation: boolean;
  needsManualReview: boolean;
}

export function describeDirectUpiPaymentStatus(input: {
  status: PaymentStatus;
  gatewayStatus?: string | null;
  reconciliationStatus?: ReconciliationStatus | string | null;
  manualReviewReason?: string | null;
}): DirectUpiStatusPresentation {
  const gw = (input.gatewayStatus ?? "").trim().toUpperCase();
  const rec = (input.reconciliationStatus ?? "").trim().toLowerCase();

  if (input.status === "verified" && (rec === "reconciled" || gw === "RECONCILED" || !rec)) {
    return {
      label: "Pass Ready",
      tone: "green",
      headline: "Payment Verified — Membership Pass Ready",
      detail: "Your one-time membership passcode is ready. Redeem it to start your membership.",
      isActivated: false,
      isFinal: true,
      canRetry: false,
      isObservedPendingReconciliation: false,
      needsManualReview: false,
    };
  }

  if (input.status === "refunded") {
    return {
      label: "Refunded",
      tone: "muted",
      headline: "Payment Refunded",
      detail: "This payment has been marked refunded in the Datevra ledger.",
      isActivated: false,
      isFinal: true,
      canRetry: false,
      isObservedPendingReconciliation: false,
      needsManualReview: false,
    };
  }

  if (rec === "manual_review_required" || gw === "MANUAL_REVIEW") {
    return {
      label: "Manual Review",
      tone: "gold",
      headline: "Verification Under Review",
      detail:
        input.manualReviewReason?.trim() ||
        "This transaction is held for bank-statement reconciliation by our billing team before activation.",
      isActivated: false,
      isFinal: false,
      canRetry: false,
      isObservedPendingReconciliation: false,
      needsManualReview: true,
    };
  }

  if (rec === "observed_not_reconciled" || gw === "OBSERVED_SUCCESS") {
    return {
      label: "Awaiting Settlement",
      tone: "gold",
      headline: "UPI Alert Received — Awaiting Bank Reconciliation",
      detail:
        "We noticed your payment attempt, and membership activates automatically once bank statement reconciliation confirms settlement.",
      isActivated: false,
      isFinal: false,
      canRetry: false,
      isObservedPendingReconciliation: true,
      needsManualReview: false,
    };
  }

  if (input.status === "failed" || rec === "rejected" || rec === "failed" || gw === "FAILED") {
    return {
      label: rec === "rejected" ? "Rejected" : "Failed",
      tone: "rose",
      headline: rec === "rejected" ? "Payment Not Reconciled" : "UPI Payment Failed",
      detail:
        input.manualReviewReason?.trim() ||
        "The UPI payment did not settle. No membership was activated — you can start a fresh UPI order anytime.",
      isActivated: false,
      isFinal: true,
      canRetry: true,
      isObservedPendingReconciliation: false,
      needsManualReview: false,
    };
  }

  if (rec === "expired" || gw === "EXPIRED") {
    return {
      label: "Expired",
      tone: "rose",
      headline: "Checkout Session Expired",
      detail: "The QR payment window timed out before completion. Start a fresh UPI checkout order to pay.",
      isActivated: false,
      isFinal: true,
      canRetry: true,
      isObservedPendingReconciliation: false,
      needsManualReview: false,
    };
  }

  if (rec === "cancelled" || gw === "CANCELLED") {
    return {
      label: "Cancelled",
      tone: "muted",
      headline: "Checkout Cancelled",
      detail: "You cancelled the UPI payment session before completion. You can try again whenever ready.",
      isActivated: false,
      isFinal: true,
      canRetry: true,
      isObservedPendingReconciliation: false,
      needsManualReview: false,
    };
  }

  return {
    label: "Pending UPI Payment",
    tone: "gold",
    headline: "Complete Payment on the UPI Checkout Page",
    detail:
      "After you submit your UTR and screenshot, Datevra checks the payment proof and issues a one-time membership passcode. Redeem it to start your membership.",
    isActivated: false,
    isFinal: false,
    canRetry: false,
    isObservedPendingReconciliation: false,
    needsManualReview: false,
  };
}

/**
 * Extracts `?direct_upi_order=` purely to poll Datevra's authenticated backend status endpoint.
 * NEVER trusts return URL query parameters as proof of payment.
 */
export function extractDirectUpiReturnOrderId(search: string): string | null {
  if (!search) return null;
  try {
    const params = new URLSearchParams(search);
    const val = params.get("direct_upi_order")?.trim() ?? "";
    if (!val || !/^DVR_MEM_[A-Z0-9_]+$/i.test(val)) return null;
    return val;
  } catch {
    return null;
  }
}

/**
 * Ensures checkout redirect URLs are valid http(s) URLs before navigating.
 */
export function sanitizeLaunchUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:") return parsed.toString();
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export interface DuplicateAuditSummary {
  utrCounts: Map<string, number>;
  duplicateUtrPaymentIds: Set<string>;
}

export function analyzeDuplicatePaymentsAndUtrs(
  payments: readonly Payment[],
): DuplicateAuditSummary {
  const byUtr = new Map<string, string[]>();
  for (const p of payments) {
    const cleanUtr = (p.utr ?? "").trim().toUpperCase();
    if (!cleanUtr) continue;
    const list = byUtr.get(cleanUtr) ?? [];
    list.push(p.id);
    byUtr.set(cleanUtr, list);
  }
  const utrCounts = new Map<string, number>();
  const duplicateUtrPaymentIds = new Set<string>();
  for (const [utr, ids] of byUtr.entries()) {
    utrCounts.set(utr, ids.length);
    if (ids.length > 1) {
      for (const id of ids) duplicateUtrPaymentIds.add(id);
    }
  }
  return { utrCounts, duplicateUtrPaymentIds };
}

export function isDirectUpiObservedPayment(p: Payment): boolean {
  return (
    p.gateway === "direct_upi" &&
    p.status === "pending" &&
    (p.reconciliationStatus === "observed_not_reconciled" ||
      (p.gatewayStatus ?? "").toUpperCase() === "OBSERVED_SUCCESS")
  );
}

export function isDirectUpiManualReviewPayment(p: Payment): boolean {
  return (
    p.gateway === "direct_upi" &&
    (p.reconciliationStatus === "manual_review_required" ||
      (p.gatewayStatus ?? "").toUpperCase() === "MANUAL_REVIEW")
  );
}
