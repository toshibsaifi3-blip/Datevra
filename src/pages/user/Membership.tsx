import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import {
  RefreshCw,
  ExternalLink,
  ShieldCheck,
  AlertCircle,
  Clock,
  Copy,
  Check,
  Upload,
  Smartphone,
  CheckCircle2,
  AlertTriangle,
} from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { useAsync, useBackend } from "../../lib/data";
import { MEMBERSHIP_DISCLAIMER, PLANS } from "../../data/seed";
import {
  Badge,
  Modal,
  PlanBadge,
  Reveal,
  Skeleton,
  useToast,
} from "../../components/ui";
import { markSelectKeychainPending } from "../../components/SelectMugKeychain";
import { UpiQrCode } from "../../components/UpiQrCode";
import { UpiAppLaunchers } from "../../components/UpiAppLaunchers";

const PassCelebrationOverlay = lazy(() => import("../../components/PassCelebrationOverlay"));
import { SubscriptionComparisonTable } from "../../components/SubscriptionComparisonTable";
import { createCelebrationSessionController } from "../../lib/membershipCelebration";
import { formatInrPaise, getMembershipPriceBreakdown } from "../../lib/membershipPricing";
import {
  isConfirmedMembershipPassRedemption,
  isVerifiedMembershipPassRedemptionPayment,
  isVerifiedPassPurchasePayment,
  type PassCelebrationPayload,
} from "../../lib/passCelebration";
import {
  applyMembershipPassPaste,
  sanitizeMembershipPassInput,
  validateMembershipPassCode,
} from "../../lib/membershipPassCode";
import {
  ALLOWED_SCREENSHOT_MIME_TYPES,
  DATEVRA_UPI_BANK,
  DATEVRA_UPI_PAYEE_NAME,
  MAX_SCREENSHOT_BYTES,
  resolveDirectUpiIntentUri,
  sanitizeUpiIntentUri,
  validateAndNormalizeUtr,
} from "../../lib/upiDirect";
import {
  describeDirectUpiPaymentStatus,
  extractDirectUpiReturnOrderId,
  sanitizeLaunchUrl,
} from "../../lib/directUpiCheckout";
import { fmtDate, fmtExpiry, timeAgo, useDbRefresh } from "./shared";
import type {
  CreateDirectUpiOrderResult,
  DirectUpiPaymentStatusResult,
  MembershipPlan,
  Payment,
  PlanId,
  Subscription,
  UpiPaymentProof,
} from "../../lib/types";

const PAY_TONE: Record<Payment["status"], "gold" | "rose" | "muted" | "green"> = {
  pending: "gold",
  verified: "green",
  failed: "rose",
  refunded: "muted",
};

const PLAN_ACCENTS: Record<PlanId, string> = {
  connect: "from-celestial/20 via-transparent to-transparent",
  plus: "from-rosegold/20 via-transparent to-transparent",
  elite: "from-champagne/25 via-rosegold/10 to-transparent",
};

interface MembershipData {
  sub: Subscription | undefined;
  payments: Payment[];
  subs: Subscription[];
}

export default function Membership() {
  const { user, refresh } = useAuth();
  const { toast } = useToast();
  const db = useBackend();
  const navigate = useNavigate();
  const location = useLocation();
  const tick = useDbRefresh("payments", "subscriptions", "profiles");

  const [passCode, setPassCode] = useState("");
  const [redeeming, setRedeeming] = useState(false);
  const passInputRef = useRef<HTMLInputElement | null>(null);
  const pendingPassCursorRef = useRef<number | null>(null);

  // Direct Amount-Prefilled UPI Checkout Modal & Return Tracking State
  const [checkoutPlan, setCheckoutPlan] = useState<MembershipPlan | null>(null);
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [activeOrder, setActiveOrder] = useState<CreateDirectUpiOrderResult | null>(null);
  const [trackedStatus, setTrackedStatus] = useState<DirectUpiPaymentStatusResult | null>(null);
  const [issuedPassCode, setIssuedPassCode] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [pollingStatus, setPollingStatus] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  // Payment proof submission form (UTR + screenshot)
  const [proofUtr, setProofUtr] = useState("");
  const [proofPaidAt, setProofPaidAt] = useState("");
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [proofConfirmed, setProofConfirmed] = useState(false);
  const [proofSubmitting, setProofSubmitting] = useState(false);
  const [proofError, setProofError] = useState<string | null>(null);
  const [submittedProof, setSubmittedProof] = useState<UpiPaymentProof | null>(null);
  const [existingProofs, setExistingProofs] = useState<UpiPaymentProof[]>([]);

  const [celebrationState, setCelebrationState] = useState<{
    ownerUserId: string;
    payload: PassCelebrationPayload;
  } | null>(null);
  // Strictly separate session controllers for Pass Purchase vs Pass Redemption
  const purchaseCelebrationControllerRef = useRef(createCelebrationSessionController());
  const redemptionCelebrationControllerRef = useRef(createCelebrationSessionController());
  const mountedRef = useRef(true);
  const restoredPaymentIdsRef = useRef<Set<string>>(new Set());
  const verifiedRefreshPaymentIdsRef = useRef<Set<string>>(new Set());

  useLayoutEffect(() => {
    const nextCursor = pendingPassCursorRef.current;
    if (nextCursor === null) return;
    pendingPassCursorRef.current = null;
    const inputEl = passInputRef.current;
    if (inputEl && document.activeElement === inputEl) {
      inputEl.setSelectionRange(nextCursor, nextCursor);
    }
  }, [passCode]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    purchaseCelebrationControllerRef.current.reset();
    redemptionCelebrationControllerRef.current.reset();
  }, [user?.id]);

  const {
    data,
    loading,
    error,
    refresh: refreshData,
  } = useAsync(
    async (b): Promise<MembershipData | null> => {
      if (!user) return null;
      const [sub, payments, subs] = await Promise.all([
        b.activeSubscription(user.id),
        b.paymentsFor(user.id),
        b.subscriptionsFor(user.id),
      ]);
      return {
        sub,
        payments: payments.slice().reverse(),
        subs: subs.slice().reverse(),
      };
    },
    [user?.id, tick],
    null as MembershipData | null,
  );

  // Return-URL tracking: reads `?direct_upi_order=` purely to query backend status — NEVER activates client-side!
  const fetchDirectUpiStatus = useCallback(
    async (lookup: { paymentId?: string; datevraOrderId?: string }, silent = false) => {
      if (!user) return;
      if (!silent) setPollingStatus(true);
      setStatusError(null);
      try {
        const res = await db.getDirectUpiPaymentStatus(lookup, user.id);
        if (!mountedRef.current) return;
        setTrackedStatus((previous) => {
          if (
            previous &&
            previous.paymentId === res.paymentId &&
            previous.status === res.status &&
            previous.membershipPassCode === res.membershipPassCode &&
            previous.reconciliationStatus === res.reconciliationStatus
          ) return previous;
          return res;
        });
        if (res.membershipPassCode) setIssuedPassCode(res.membershipPassCode);
        if (
          res.status === "verified" &&
          !verifiedRefreshPaymentIdsRef.current.has(res.paymentId)
        ) {
          verifiedRefreshPaymentIdsRef.current.add(res.paymentId);
          refreshData();
          await refresh().catch(() => undefined);
        }
      } catch (err) {
        if (!mountedRef.current) return;
        setStatusError(err instanceof Error ? err.message : "Could not check UPI payment status.");
      } finally {
        if (mountedRef.current && !silent) setPollingStatus(false);
      }
    },
    [user, db, refreshData, refresh],
  );

  useEffect(() => {
    if (!user) return;
    const returnOrderId = extractDirectUpiReturnOrderId(location.search);
    if (!returnOrderId) return;
    void fetchDirectUpiStatus({ datevraOrderId: returnOrderId });
  }, [user, location.search, fetchDirectUpiStatus]);

  // Restore the passcode after a refresh or a later visit to Membership.
  // A verified payment remains linked to its issued pass in membership_passes.
  useEffect(() => {
    if (!user || !data?.payments?.length) return;
    const latestDirectUpiPayment = data.payments.find(
      (payment) =>
        payment.gateway === "direct_upi" &&
        payment.kind === "membership" &&
        (payment.status === "pending" || payment.status === "verified"),
    );
    if (!latestDirectUpiPayment) return;
    if (restoredPaymentIdsRef.current.has(latestDirectUpiPayment.id)) return;
    restoredPaymentIdsRef.current.add(latestDirectUpiPayment.id);
    void fetchDirectUpiStatus({ paymentId: latestDirectUpiPayment.id }, true);
  }, [user?.id, data?.payments, fetchDirectUpiStatus]);

  // Auto-poll pending UPI payment every 5s while user is inspecting a live order
  useEffect(() => {
    // Poll only while the checkout modal is open. Closing it must stop background
    // status requests so the Membership page remains stable.
    if (!checkoutPlan || !user || !trackedStatus) return;
    const presentation = describeDirectUpiPaymentStatus(trackedStatus);
    if (presentation.isFinal) return;
    const timer = window.setInterval(() => {
      void fetchDirectUpiStatus({ paymentId: trackedStatus.paymentId }, true);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [checkoutPlan, user, trackedStatus, fetchDirectUpiStatus]);

  // Event 1 — Pass Purchase Celebration (server-synced verification / reconciled UPI / admin verify):
  useEffect(() => {
    if (!user || !data?.sub || data.sub.status !== "active") return;
    const verifiedPurchasePayments = data.payments.filter(
      (p) =>
        p.userId === user.id &&
        p.status === "verified" &&
        p.kind === "membership" &&
        isVerifiedPassPurchasePayment(p),
    );
    if (verifiedPurchasePayments.length === 0) return;

    void purchaseCelebrationControllerRef.current.evaluateAndAcknowledge({
      userId: user.id,
      sub: data.sub,
      payments: verifiedPurchasePayments,
      filter: isVerifiedPassPurchasePayment,
      acknowledge: (paymentId, uid) => db.acknowledgeMembershipCelebration(paymentId, uid),
      onShow: (unshownVerified) => {
        if (!mountedRef.current) return;
        if (unshownVerified.planId === "connect") {
          markSelectKeychainPending(user.id, unshownVerified.id);
        }
        const matchedPlan = PLANS.find((x) => x.id === (unshownVerified.planId ?? data.sub?.planId));
        setCelebrationState((prev) =>
          prev && prev.ownerUserId === user.id
            ? prev
            : {
                ownerUserId: user.id,
                payload: {
                  eventType: "purchase",
                  eventId: unshownVerified.id,
                  detailLabel: matchedPlan?.name ?? "Datevra Membership",
                  detailSubtext: matchedPlan?.tagline,
                  destinationPath: "/membership",
                },
              },
        );
      },
      onAcknowledged: () => {
        if (mountedRef.current) refreshData();
      },
      onError: (_paymentId, err) => {
        console.warn(
          "Pass purchase celebration acknowledgement failed; will retry on next eligible trigger:",
          err instanceof Error ? err.message : "unknown error",
        );
      },
    });
  }, [user, data, db, refreshData]);

  // Event 2 — Pass Redemption Celebration (MEM-XXXX-XXXX-XXXX redemptions):
  useEffect(() => {
    if (!user || !data?.sub || data.sub.status !== "active") return;
    const verifiedRedemptionPayments = data.payments.filter(
      (p) => p.userId === user.id && isVerifiedMembershipPassRedemptionPayment(p),
    );
    if (verifiedRedemptionPayments.length === 0) return;

    void redemptionCelebrationControllerRef.current.evaluateAndAcknowledge({
      userId: user.id,
      sub: data.sub,
      payments: verifiedRedemptionPayments,
      filter: isVerifiedMembershipPassRedemptionPayment,
      acknowledge: (paymentId, uid) => db.acknowledgeMembershipCelebration(paymentId, uid),
      onShow: (unshownRedemption) => {
        if (!mountedRef.current) return;
        if (unshownRedemption.planId === "connect") {
          markSelectKeychainPending(user.id, unshownRedemption.id);
        }
        const matchedPlan = PLANS.find((x) => x.id === (unshownRedemption.planId ?? data.sub?.planId));
        setCelebrationState((prev) =>
          prev && prev.ownerUserId === user.id
            ? prev
            : {
                ownerUserId: user.id,
                payload: {
                  eventType: "redemption",
                  eventId: unshownRedemption.id,
                  detailLabel: matchedPlan?.name ?? "Datevra Pass",
                  detailSubtext: matchedPlan?.tagline,
                  destinationPath: "/membership",
                },
              },
        );
      },
      onAcknowledged: () => {
        if (mountedRef.current) refreshData();
      },
      onError: (_paymentId, err) => {
        console.warn(
          "Pass redemption celebration acknowledgement failed; will retry on next eligible trigger:",
          err instanceof Error ? err.message : "unknown error",
        );
      },
    });
  }, [user, data, db, refreshData]);

  const celebration =
    user && celebrationState?.ownerUserId === user.id ? celebrationState.payload : null;

  const dismissCelebration = useCallback(
    (payload: PassCelebrationPayload) => {
      setCelebrationState(null);
      if (payload.eventId && user) {
        const controller =
          payload.eventType === "purchase"
            ? purchaseCelebrationControllerRef.current
            : redemptionCelebrationControllerRef.current;
        void controller.retryAcknowledgeIfPending({
          paymentId: payload.eventId,
          userId: user.id,
          acknowledge: (paymentId, uid) => db.acknowledgeMembershipCelebration(paymentId, uid),
          onAcknowledged: () => {
            if (mountedRef.current) refreshData();
          },
          onError: (_paymentId, err) => {
            console.warn(
              "Pass celebration acknowledgement retry failed:",
              err instanceof Error ? err.message : "unknown error",
            );
          },
        });
      }
      navigate(payload.destinationPath);
      window.scrollTo({ top: 0, behavior: "smooth" });
    },
    [user, db, refreshData, navigate],
  );

  if (!user) return null;
  const me = user;

  const plan = data?.sub ? PLANS.find((p) => p.id === data.sub?.planId) : undefined;
  const activeRank = plan?.priority ?? 0;
  // A verified future subscription is already a committed entitlement. Never
  // offer a lower tier that the server correctly rejects as a downgrade.
  const scheduledSubscription = data?.subs
    .filter((subscription) => subscription.status === "scheduled" && new Date(subscription.startedAt).getTime() > Date.now())
    .sort((a, b) => new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime())[0];
  const scheduledPlan = scheduledSubscription
    ? PLANS.find((p) => p.id === scheduledSubscription.planId)
    : undefined;
  const scheduledStartsLabel = scheduledSubscription
    ? new Date(scheduledSubscription.startedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })
    : "";
  const checkoutBaseAmountInr = checkoutPlan
    ? checkoutPlan.price - (data?.sub && checkoutPlan.priority > activeRank ? (plan?.price ?? 0) : 0)
    : 0;
  const checkoutPrice = getMembershipPriceBreakdown(checkoutBaseAmountInr);

  const restorePassCursor = (cursor: number) => {
    requestAnimationFrame(() => {
      if (passInputRef.current && document.activeElement === passInputRef.current) {
        passInputRef.current.setSelectionRange(cursor, cursor);
      }
    });
  };

  const handlePassCodeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = sanitizeMembershipPassInput(e.target.value, e.target.selectionStart);
    if (next.value === passCode) {
      restorePassCursor(next.cursor);
    } else {
      pendingPassCursorRef.current = next.cursor;
      setPassCode(next.value);
    }
  };

  const handlePassCodePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pastedText = e.clipboardData?.getData("text");
    if (typeof pastedText !== "string") return;
    e.preventDefault();
    const input = e.currentTarget;
    const next = applyMembershipPassPaste(
      passCode,
      pastedText,
      input.selectionStart,
      input.selectionEnd,
    );
    if (next.value === passCode) {
      restorePassCursor(next.cursor);
    } else {
      pendingPassCursorRef.current = next.cursor;
      setPassCode(next.value);
    }
  };

  const handleRedeemPass = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (redeeming) return;

    const validation = validateMembershipPassCode(passCode);
    if (!validation.valid) {
      toast(validation.error, "rose");
      return;
    }

    const normalized = validation.code;

    setRedeeming(true);
    try {
      const res = await db.redeemMembershipPass(normalized);
      if (res.success) {
        const planObj = PLANS.find((p) => p.id === res.planId);
        const planName =
          planObj?.name ??
          (res.planId === "elite" ? "Privé" : res.planId === "plus" ? "Signature" : "Select");
        if (res.planId === "connect" && !res.queued) {
          markSelectKeychainPending(me.id, res.paymentId);
        }
        toast(
          res.queued && res.startsAt
            ? `Membership pass redeemed — ${planName} is scheduled to start on ${new Date(res.startsAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}.`
            : `Membership pass activated — welcome to ${planName}.`,
          "gold",
        );
        setPassCode("");

        if (isConfirmedMembershipPassRedemption(res)) {
          void redemptionCelebrationControllerRef.current.triggerDirectAndAcknowledge({
            paymentId: res.paymentId,
            userId: me.id,
            acknowledge: (paymentId, uid) => db.acknowledgeMembershipCelebration(paymentId, uid),
            onShow: () => {
              if (!mountedRef.current) return;
              setCelebrationState({
                ownerUserId: me.id,
                payload: {
                  eventType: "redemption",
                  eventId: res.paymentId,
                  detailLabel: planName,
                  detailSubtext: planObj?.tagline,
                  destinationPath: "/membership",
                },
              });
            },
            onAcknowledged: () => {
              if (mountedRef.current) refreshData();
            },
            onError: (_paymentId, err) => {
              console.warn(
                "Pass redemption celebration acknowledgement failed; will retry on dismiss:",
                err instanceof Error ? err.message : "unknown error",
              );
            },
          });
        }

        try {
          refreshData();
        } catch (refreshDataErr) {
          console.warn("Local membership refresh warning after activation:", refreshDataErr);
        }

        try {
          await refresh();
        } catch (authRefreshErr) {
          console.warn("Auth profile refresh warning after activation:", authRefreshErr);
        }
      } else {
        toast(res.message || "Membership pass could not be redeemed.", "rose");
      }
    } catch (err) {
      toast(
        err instanceof Error ? err.message : "Membership pass could not be redeemed.",
        "rose",
      );
    } finally {
      setRedeeming(false);
    }
  };

  const resetProofForm = () => {
    setProofUtr("");
    setProofPaidAt("");
    setProofFile(null);
    setProofConfirmed(false);
    setProofError(null);
    setSubmittedProof(null);
    setExistingProofs([]);
  };

  const openUpiCheckoutModal = (targetPlan: MembershipPlan) => {
    const futureHigherTier = data?.subs
      .filter((subscription) => subscription.status === "scheduled" && new Date(subscription.startedAt).getTime() > Date.now())
      .map((subscription) => PLANS.find((candidate) => candidate.id === subscription.planId))
      .filter((candidate): candidate is MembershipPlan => Boolean(candidate))
      .sort((a, b) => b.priority - a.priority)[0];
    if (futureHigherTier && targetPlan.priority < futureHigherTier.priority) {
      toast(`${futureHigherTier.name} is already scheduled. A lower-tier upgrade is unavailable.`, "rose");
      return;
    }
    setCheckoutPlan(targetPlan);
    setActiveOrder(null);
    setTrackedStatus(null);
    setIssuedPassCode(null);
    setStatusError(null);
    resetProofForm();
  };

  const resumePendingUpiOrder = (pending: DirectUpiPaymentStatusResult) => {
    const targetPlan = pending.planId ? PLANS.find((p) => p.id === pending.planId) : undefined;
    if (!targetPlan) return;
    const inferredBreakdown =
      pending.baseAmountPaise != null && pending.gstAmountPaise != null
        ? {
            basePaise: pending.baseAmountPaise,
            gstPaise: pending.gstAmountPaise,
            totalPaise: pending.amountPaise ?? Math.round(pending.amount * 100),
          }
        : getMembershipPriceBreakdown(pending.amount);
    setCheckoutPlan(targetPlan);
    setStatusError(null);
    resetProofForm();
    setActiveOrder({
      paymentId: pending.paymentId,
      datevraOrderId: pending.datevraOrderId ?? "",
      gatewayPaymentId: pending.gatewayPaymentId ?? "",
      checkoutUrl: pending.checkoutUrl ?? "",
      upiIntentUri: pending.upiIntentUri ?? null,
      payeeName: DATEVRA_UPI_PAYEE_NAME,
      bankName: DATEVRA_UPI_BANK,
      checkoutMode: "direct_upi",
      gatewayStatus: pending.gatewayStatus ?? "CREATED",
      reconciliationStatus: pending.reconciliationStatus,
      baseAmountPaise: inferredBreakdown.basePaise,
      gstRateBps: pending.gstRateBps ?? 1800,
      gstAmountPaise: inferredBreakdown.gstPaise,
      amount: pending.amount,
      amountPaise: pending.amountPaise ?? inferredBreakdown.totalPaise,
      currency: pending.currency,
      planId: targetPlan.id,
      planName: targetPlan.name,
    });
    setTrackedStatus(pending);
    void db
      .getPaymentProofsFor(pending.paymentId)
      .then((rows) => {
        if (mountedRef.current) setExistingProofs(rows);
      })
      .catch(() => undefined);
  };

  const copyText = (value: string, fieldKey: string, label: string) => {
    if (!value) return;
    void navigator.clipboard?.writeText(value);
    setCopiedField(fieldKey);
    toast(`${label} copied`, "gold");
    window.setTimeout(() => {
      if (mountedRef.current) setCopiedField((prev) => (prev === fieldKey ? null : prev));
    }, 2000);
  };

  const handleCreateDirectUpiOrder = async () => {
    if (!checkoutPlan || creatingOrder) return;
    setCreatingOrder(true);
    setStatusError(null);
    resetProofForm();
    try {
      const order = await db.createDirectUpiMembershipOrder(me.id, checkoutPlan.id);
      if (!mountedRef.current) return;
      setActiveOrder(order);
      setTrackedStatus({
        paymentId: order.paymentId,
        datevraOrderId: order.datevraOrderId,
        gatewayPaymentId: order.gatewayPaymentId,
        planId: order.planId,
        baseAmountPaise: order.baseAmountPaise,
        gstRateBps: order.gstRateBps,
        gstAmountPaise: order.gstAmountPaise,
        amount: order.amount,
        amountPaise: order.amountPaise,
        currency: order.currency,
        status: "pending",
        gatewayStatus: order.gatewayStatus,
        reconciliationStatus: order.reconciliationStatus,
        utr: null,
        checkoutUrl: order.checkoutUrl,
        upiIntentUri: order.upiIntentUri ?? null,
        proofSubmittedAt: null,
        observedAt: null,
        reconciledAt: null,
        verifiedAt: null,
        manualReviewReason: null,
      });
      refreshData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not initialize UPI checkout.";
      setStatusError(msg);
      toast(msg, "rose");
    } finally {
      if (mountedRef.current) setCreatingOrder(false);
    }
  };

  const handleProofFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setProofError(null);
    const file = e.target.files?.[0] ?? null;
    if (!file) {
      setProofFile(null);
      return;
    }
    if (
      !ALLOWED_SCREENSHOT_MIME_TYPES.includes(
        file.type as (typeof ALLOWED_SCREENSHOT_MIME_TYPES)[number],
      )
    ) {
      setProofFile(null);
      setProofError("Upload a PNG, JPEG, or WebP screenshot only.");
      return;
    }
    if (file.size <= 0 || file.size > MAX_SCREENSHOT_BYTES) {
      setProofFile(null);
      setProofError("Screenshot must be non-empty and under 5 MB.");
      return;
    }
    setProofFile(file);
  };

  const handleSubmitProof = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrder || proofSubmitting) return;
    setProofError(null);

    const utrCheck = validateAndNormalizeUtr(proofUtr);
    if (!utrCheck.valid) {
      setProofError(utrCheck.error ?? "Enter a valid UPI UTR / reference number.");
      return;
    }
    if (!proofPaidAt) {
      setProofError("Please enter the payment date and time from today's UPI receipt.");
      return;
    }
    if (!proofFile) {
      setProofError("Please upload your payment screenshot (PNG, JPEG, or WebP).");
      return;
    }
    if (!proofConfirmed) {
      setProofError("Please confirm that you have completed this UPI transfer.");
      return;
    }

    setProofSubmitting(true);
    try {
      const result = await db.submitUpiPaymentProof(
        {
          paymentId: activeOrder.paymentId,
          datevraOrderId: activeOrder.datevraOrderId,
          utr: utrCheck.normalized,
          confirmedPaid: true,
          paidAt: proofPaidAt ? new Date(proofPaidAt).toISOString() : null,
          file: proofFile,
        },
        me.id,
      );
      if (!mountedRef.current) return;
      setSubmittedProof(result.proof);
      // The proof RPC can issue the pass before a status lookup has populated trackedStatus.
      // Store it independently so the member sees it immediately, even if the follow-up read is slow.
      if (result.passCode) setIssuedPassCode(result.passCode);
      setExistingProofs((prev) => [result.proof, ...prev.filter((p) => p.id !== result.proof.id)]);
      setProofFile(null);
      setProofUtr("");
      setProofPaidAt("");
      setProofConfirmed(false);
      await fetchDirectUpiStatus({ paymentId: activeOrder.paymentId }, true);
      refreshData();

      if (result.passIssued || result.passCode) {
        toast("Payment verified. Your membership passcode is ready to copy and redeem.", "gold");
      } else if (result.autoReconciled) {
        toast("Payment verified. Check your membership page for the passcode and redeem it to activate your membership.", "gold");
      } else if (result.proof.duplicateScreenshotDetected || result.proof.verificationStatus === "flagged") {
        toast("Proof received and flagged for additional verification review.", "rose");
      } else {
        toast("UTR and payment date did not produce a passcode. Please check the receipt details and try again.", "rose");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not submit payment proof.";
      setProofError(msg);
      toast(msg, "rose");
    } finally {
      if (mountedRef.current) setProofSubmitting(false);
    }
  };

  const latestDirectUpiPayment = data?.payments.find((p) => p.gateway === "direct_upi");
  const bannerStatus = trackedStatus
    ? trackedStatus
    : latestDirectUpiPayment && latestDirectUpiPayment.status === "pending"
      ? {
          paymentId: latestDirectUpiPayment.id,
          datevraOrderId: latestDirectUpiPayment.datevraOrderId ?? latestDirectUpiPayment.razorpayOrderId,
          gatewayPaymentId: latestDirectUpiPayment.gatewayPaymentId ?? null,
          planId: latestDirectUpiPayment.planId,
          amount: latestDirectUpiPayment.amount,
          amountPaise: latestDirectUpiPayment.amountPaise ?? null,
          currency: latestDirectUpiPayment.currency ?? "INR",
          status: latestDirectUpiPayment.status,
          gatewayStatus: latestDirectUpiPayment.gatewayStatus ?? null,
          reconciliationStatus: latestDirectUpiPayment.reconciliationStatus ?? "unreconciled",
          utr: latestDirectUpiPayment.utr ?? null,
          checkoutUrl: latestDirectUpiPayment.checkoutUrl ?? null,
          upiIntentUri: latestDirectUpiPayment.upiIntentUri ?? null,
          proofSubmittedAt: latestDirectUpiPayment.proofSubmittedAt ?? null,
          observedAt: latestDirectUpiPayment.observedAt ?? null,
          reconciledAt: latestDirectUpiPayment.reconciledAt ?? null,
          verifiedAt: latestDirectUpiPayment.verifiedAt ?? null,
          manualReviewReason: latestDirectUpiPayment.manualReviewReason ?? null,
        }
      : null;
  const bannerPresentation = bannerStatus ? describeDirectUpiPaymentStatus(bannerStatus) : null;
  // Keep the issued passcode visible on the Membership page after checkout closes
  // or the user returns later; status lookup restores it from the server.
  const visibleMembershipPassCode = trackedStatus?.membershipPassCode || issuedPassCode;
  const safeLaunchUrl = sanitizeLaunchUrl(activeOrder?.checkoutUrl ?? trackedStatus?.checkoutUrl);
  const safeUpiUri = sanitizeUpiIntentUri(
    activeOrder?.upiIntentUri ?? trackedStatus?.upiIntentUri,
  );
  const activeOrderBreakdown = activeOrder
    ? {
        basePaise: activeOrder.baseAmountPaise ?? checkoutPrice.basePaise,
        gstPaise: activeOrder.gstAmountPaise ?? checkoutPrice.gstPaise,
        totalPaise: activeOrder.amountPaise,
      }
    : checkoutPrice;
  const effectiveUpiUri = resolveDirectUpiIntentUri({
    intentUri: activeOrder?.upiIntentUri ?? trackedStatus?.upiIntentUri,
    amountPaise: activeOrder?.amountPaise ?? activeOrderBreakdown.totalPaise,
    orderRef: activeOrder?.datevraOrderId ?? trackedStatus?.datevraOrderId,
    note: checkoutPlan ? `Datevra ${checkoutPlan.name}` : "Datevra Membership",
  });
  const displayUpiUri = safeUpiUri ?? effectiveUpiUri;

  return (
    <div className="relative max-w-6xl mx-auto px-4 sm:px-5 py-8 sm:py-10 overflow-x-clip">
      {/* dreamy ambience */}
      <div className="pointer-events-none absolute -top-32 left-1/4 h-96 w-96 rounded-full bg-burgundy/30 blur-[130px] animate-aura-shift" />
      <div className="pointer-events-none absolute top-64 -right-32 h-80 w-80 rounded-full bg-rosegold/10 blur-[120px]" />
      {[8, 26, 55, 74, 90].map((left, i) => (
        <span
          key={i}
          aria-hidden
          className="pointer-events-none absolute text-champagne/25 animate-twinkle"
          style={{ left: `${left}%`, top: `${40 + i * 90}px`, animationDelay: `${i * 0.7}s`, fontSize: `${9 + (i % 3) * 3}px` }}
        >
          ✦
        </span>
      ))}

      <Reveal>
        <p className="text-[0.72rem] uppercase tracking-[0.28em] text-rosegold">Membership</p>
        <h1 className="font-display text-3xl md:text-4xl text-gradient-dream mt-1 mb-8">Choose how you're seen</h1>
      </Reveal>

      {loading ? (
        <div className="space-y-6">
          <Skeleton className="h-44 rounded-3xl" />
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-96 rounded-3xl" />
            ))}
          </div>
        </div>
      ) : error ? (
        <p className="text-sm text-rosegold">Couldn't load membership: {error}</p>
      ) : (
        <>
          {/* Current status */}
          <Reveal>
            <div className="glass-strong glow-border rounded-[2rem] p-5 sm:p-6 md:p-8 mb-6 relative overflow-hidden">
              <div className="absolute -top-24 -right-24 h-64 w-64 rounded-full bg-burgundy/40 blur-[100px] animate-aura-shift" />
              <div className="relative flex flex-wrap items-center gap-5 sm:gap-6">
                <div className="flex-1 min-w-0 sm:min-w-[220px]">
                  <p className="text-[0.72rem] uppercase tracking-[0.24em] text-mist mb-2">Current plan</p>
                  {data?.sub && (
                    <div className="flex items-center gap-3 flex-wrap">
                      <PlanBadge plan={data.sub.planId} />
                      {plan && <span className="text-ivory-dim text-sm italic">{plan.tagline}</span>}
                    </div>
                  )}
                  {data?.sub ? (
                    <p className="text-sm text-mist mt-3">
                      Active {data.sub.expiresAt ? "until" : ""} <span className="text-champagne">{fmtExpiry(data.sub.expiresAt)}</span>
                      {" · "}
                      {data.sub.autoRenew ? "auto-renews monthly" : "30-day cycle"}
                    </p>
                  ) : (
                    <p className="text-sm text-mist mt-3">
                      You're on the Free plan — visible in discovery with standard matching.
                    </p>
                  )}
                </div>
                <div className="text-sm text-mist max-w-xs leading-relaxed">
                  {MEMBERSHIP_DISCLAIMER}
                </div>
              </div>
            </div>
          </Reveal>

          {/* Redeem a Membership Pass */}
          <Reveal delay={0.06}>
            <div className="glass rounded-[2rem] p-5 md:p-6 mb-8 border border-white/10 relative overflow-hidden">
              <div className="absolute -top-16 -right-16 h-40 w-40 rounded-full bg-champagne/10 blur-[70px] pointer-events-none" />
              <div className="relative flex flex-col lg:flex-row lg:items-center justify-between gap-5">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-rosegold text-xs">✦</span>
                    <p className="text-[0.72rem] uppercase tracking-[0.24em] text-rosegold">Privilege Pass</p>
                  </div>
                  <h3 className="font-display text-lg text-ivory mt-0.5">Have a membership pass?</h3>
                  <p className="text-xs text-mist mt-1 leading-relaxed">
                    Enter your complimentary code to unlock Select, Signature, or Privé membership privileges.
                  </p>
                </div>
                <form
                  onSubmit={handleRedeemPass}
                  className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full lg:w-auto lg:shrink-0"
                >
                  <div className="relative flex-1 min-w-0 sm:min-w-[20.5rem] lg:flex-none lg:w-[22.5rem] xl:w-[24rem]">
                    <input
                      ref={passInputRef}
                      type="text"
                      inputMode="text"
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="characters"
                      spellCheck={false}
                      size={22}
                      maxLength={24}
                      value={passCode}
                      onChange={handlePassCodeChange}
                      onPaste={handlePassCodePaste}
                      placeholder="MEM-XXXX-XXXX-XXXX"
                      disabled={redeeming}
                      className="bg-black/40 border border-white/15 focus:border-champagne/60 rounded-full px-4 py-2.5 min-h-[44px] text-base font-mono tracking-[0.04em] text-ivory placeholder:text-mist/40 outline-none w-full min-w-0 box-border transition-all uppercase"
                      aria-label="Membership pass code"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={redeeming || !passCode.trim()}
                    className="btn-gold rounded-full px-6 py-2.5 min-h-[44px] text-sm font-medium whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
                  >
                    {redeeming ? "Activating…" : "Redeem Pass"}
                  </button>
                </form>
              </div>
            </div>
          </Reveal>

          {/* Active UPI Checkout Status Return Tracker (never auto-activates from query params) */}
          {bannerStatus && bannerPresentation && (
            <Reveal delay={0.08}>
              <div className="glass rounded-[2rem] p-5 sm:p-6 mb-8 border border-champagne/30 relative overflow-hidden">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Badge tone={bannerPresentation.tone}>{bannerPresentation.label}</Badge>
                      {bannerStatus.datevraOrderId && (
                        <span className="text-xs font-mono text-mist">
                          Order {bannerStatus.datevraOrderId}
                        </span>
                      )}
                      {bannerStatus.utr && (
                        <span className="text-xs font-mono text-champagne">
                          UTR {bannerStatus.utr}
                        </span>
                      )}
                    </div>
                    <p className="text-sm text-ivory font-medium">{bannerPresentation.headline}</p>
                    <p className="text-xs text-mist leading-relaxed">{bannerPresentation.detail}</p>
                    {trackedStatus?.status === "verified" && visibleMembershipPassCode && (
                      <div className="mt-3 rounded-xl border border-emerald-300/25 bg-emerald-500/10 p-3 space-y-2">
                        <p className="text-[0.68rem] uppercase tracking-[0.18em] text-emerald-200/80 font-semibold">
                          Your one-time membership pass
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                          <code className="min-w-0 flex-1 whitespace-nowrap rounded-lg bg-black/35 px-3 py-2 text-sm sm:text-base tracking-wider text-ivory overflow-x-auto">
                            {visibleMembershipPassCode}
                          </code>
                          <button
                            type="button"
                            onClick={() => copyText(visibleMembershipPassCode!, "membership_pass", "Membership passcode")}
                            aria-label="Copy membership passcode"
                            className="btn-gold rounded-full p-2.5 min-h-[38px] min-w-[38px] text-xs font-semibold inline-flex items-center justify-center"
                          >
                            {copiedField === "membership_pass" ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                          </button>
                        </div>
                        <p className="text-xs text-emerald-100/75">
                          Redeem this passcode in the Membership Pass section to activate your membership.
                        </p>
                      </div>
                    )}
                    {statusError && (
                      <p className="text-xs text-rose-300 flex items-center gap-1.5 pt-1">
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        <span>{statusError}</span>
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                    {!bannerPresentation.isFinal && (
                      <button
                        type="button"
                        disabled={pollingStatus}
                        onClick={() => void fetchDirectUpiStatus({ paymentId: bannerStatus.paymentId })}
                        className="btn-ghost rounded-full px-4 py-2.5 min-h-[44px] text-xs font-medium inline-flex items-center gap-1.5"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${pollingStatus ? "animate-spin" : ""}`} />
                        <span>{pollingStatus ? "Checking…" : "Refresh Status"}</span>
                      </button>
                    )}
                    {!bannerPresentation.isFinal && bannerStatus.upiIntentUri && (
                      <button
                        type="button"
                        onClick={() => resumePendingUpiOrder(bannerStatus)}
                        className="btn-gold rounded-full px-5 py-2.5 min-h-[44px] text-xs font-medium inline-flex items-center gap-1.5"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        <span>
                          {bannerStatus.proofSubmittedAt ? "View Proof / QR" : "Open QR & Submit Proof"}
                        </span>
                      </button>
                    )}
                    {!bannerPresentation.isFinal &&
                      !bannerStatus.upiIntentUri &&
                      sanitizeLaunchUrl(bannerStatus.checkoutUrl) && (
                        <a
                          href={sanitizeLaunchUrl(bannerStatus.checkoutUrl)!}
                          rel="noopener noreferrer"
                          className="btn-gold rounded-full px-5 py-2.5 min-h-[44px] text-xs font-medium inline-flex items-center gap-1.5"
                        >
                          <span>Open UPI Checkout</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                    {bannerPresentation.canRetry && bannerStatus.planId && (
                      <button
                        type="button"
                        onClick={() => {
                          const target = PLANS.find((p) => p.id === bannerStatus.planId);
                          if (target) openUpiCheckoutModal(target);
                        }}
                        className="btn-gold rounded-full px-5 py-2.5 min-h-[44px] text-xs font-medium"
                      >
                        Try Again with UPI
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </Reveal>
          )}

          {scheduledPlan && (
            <div className="mb-6 rounded-2xl border border-champagne/25 bg-champagne/5 px-4 py-3 text-sm text-mist">
              <span className="font-medium text-champagne">{scheduledPlan.name} is already scheduled</span>
              {scheduledStartsLabel ? ` to begin on ${scheduledStartsLabel}.` : "."}
              {" "}Your current membership remains active until then; a lower-tier upgrade is unavailable.
            </div>
          )}

          {/* Plans */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-y-7 md:gap-5 mb-12 items-stretch">
            {PLANS.map((p, i) => {
              const isCurrent = data?.sub?.planId === p.id;
              const isScheduled = scheduledPlan?.id === p.id;
              const isDowngrade = Boolean(data?.sub && p.priority < activeRank);
              const blockedByScheduled = Boolean(scheduledPlan && p.priority < scheduledPlan.priority && !isCurrent);
              const featured = p.id === "elite";
              const actionLabel = isCurrent
                ? "Current plan"
                : isScheduled
                  ? `Already scheduled · ${scheduledStartsLabel}`
                  : blockedByScheduled
                    ? `${scheduledPlan?.name ?? "Higher tier"} already scheduled`
                    : isDowngrade
                      ? `Active on ${plan?.name ?? "higher tier"}`
                      : data?.sub
                        ? `Upgrade to ${p.name} · Pay using UPI`
                        : `Pay using UPI · ${formatInrPaise(getMembershipPriceBreakdown(p.price).totalPaise)}`;

              return (
                <Reveal key={p.id} delay={i * 0.08} className="h-full">
                  <motion.div
                    whileHover={{ y: -8 }}
                    transition={{ type: "spring", stiffness: 240, damping: 22 }}
                    className={`relative rounded-[2rem] p-5 sm:p-7 h-full flex flex-col ${
                      featured
                        ? "glass-strong glow-border card-hover"
                        : "glass card-hover"
                    } ${isCurrent ? "ring-1 ring-rosegold/60" : ""}`}
                  >
                    <div className="absolute inset-0 rounded-[2rem] overflow-hidden pointer-events-none">
                      <div className={`absolute inset-0 bg-gradient-to-b ${PLAN_ACCENTS[p.id]}`} />
                    </div>
                    {featured && (
                      <div className="absolute -top-3.5 left-1/2 -translate-x-1/2 z-10 whitespace-nowrap">
                        <Badge tone="gold">✦ Most coveted</Badge>
                      </div>
                    )}
                    <div className="relative flex-1 flex flex-col">
                      <p className="text-[0.68rem] uppercase tracking-[0.26em] text-rosegold">
                        {p.tagline}
                      </p>
                      <p className="font-display text-3xl text-gradient-gold mt-1">{p.name}</p>
                      <p className="text-sm text-mist mt-1.5 leading-relaxed">{p.description}</p>
                      <p className="mt-4">
                        <span className="font-display text-4xl text-gradient-gold font-semibold">
                          {formatInrPaise(getMembershipPriceBreakdown(p.price).basePaise)}
                        </span>
                        <span className="text-sm text-mist"> /month excl. GST</span>
                      </p>
                      <p className="mt-1 text-xs text-champagne/90">+ 18% GST at checkout</p>
                      <div className="mt-2 space-y-1 text-xs text-mist">
                        <p className="flex justify-between gap-2">
                          <span>Plan price (excl. GST)</span>
                          <span>{formatInrPaise(getMembershipPriceBreakdown(p.price).basePaise)}</span>
                        </p>
                        <p className="flex justify-between gap-2">
                          <span>GST (18%)</span>
                          <span>{formatInrPaise(getMembershipPriceBreakdown(p.price).gstPaise)}</span>
                        </p>
                        <p className="flex justify-between gap-2 border-t border-white/10 pt-1 text-ivory">
                          <span>Total payable</span>
                          <span className="font-medium">
                            {formatInrPaise(getMembershipPriceBreakdown(p.price).totalPaise)}
                          </span>
                        </p>
                      </div>
                      <div className="ornament-divider my-6 max-w-[9rem]">
                        <span className="text-sm">✦</span>
                      </div>
                      <ul className="space-y-2.5 flex-1">
                        {p.features.map((f) => {
                          const isLeadIn = f.startsWith("Everything in ");
                          return isLeadIn ? (
                            <li key={f} className="text-xs uppercase tracking-[0.16em] text-champagne font-medium pt-0.5 pb-1">
                              {f}
                            </li>
                          ) : (
                            <li key={f} className="text-sm text-ivory-dim flex gap-2">
                              <span className="text-rosegold shrink-0">✦</span>
                              <span className="min-w-0 break-words">{f}</span>
                            </li>
                          );
                        })}
                      </ul>
                      <button
                        type="button"
                        disabled={isCurrent || isScheduled || isDowngrade || blockedByScheduled}
                        onClick={() => openUpiCheckoutModal(p)}
                        className={`w-full mt-7 rounded-full py-3 px-4 min-h-[44px] text-sm font-medium transition-all ${
                          isCurrent || isScheduled || isDowngrade || blockedByScheduled
                            ? "btn-ghost opacity-55 cursor-not-allowed"
                            : featured
                              ? "btn-gold"
                              : "btn-ghost hover:border-champagne/60 hover:text-champagne"
                        }`}
                      >
                        {actionLabel}
                      </button>
                    </div>
                  </motion.div>
                </Reveal>
              );
            })}
          </div>

          {/* Side-by-side plan comparison */}
          <Reveal className="mb-12">
            <div className="mb-5">
              <p className="text-[0.7rem] uppercase tracking-[0.28em] text-rosegold">Compare plans</p>
              <h2 className="font-display text-2xl sm:text-3xl text-ivory mt-1">
                Every tier, side by side
              </h2>
            </div>
            <SubscriptionComparisonTable />
          </Reveal>

          {/* History */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <Reveal>
              <div className="glass rounded-[2rem] p-5 sm:p-6 relative overflow-hidden">
                <div className="absolute -bottom-16 -left-16 h-48 w-48 rounded-full bg-champagne/10 blur-[80px]" />
                <h2 className="font-display text-xl text-ivory mb-4 relative">Purchase history</h2>
                {(data?.payments.length ?? 0) === 0 ? (
                  <p className="text-sm text-mist relative">No payments yet.</p>
                ) : (
                  <div className="space-y-3 relative">
                    {data?.payments.map((p) => {
                      const statusMeta =
                        p.gateway === "direct_upi" ? describeDirectUpiPaymentStatus(p) : null;
                      return (
                        <div key={p.id} className="flex items-center gap-3 hairline pb-3 last:border-0 last:pb-0 min-w-0">
                          <div className="flex-1 min-w-0">
                            <p className="text-ivory text-sm font-medium break-words [overflow-wrap:anywhere]">
                              {p.planId ? PLANS.find((x) => x.id === p.planId)?.name : "Payment"} · {formatInrPaise(p.gateway === "direct_upi" ? (p.amountPaise ?? p.amount * 100) : p.amount * 100)}
                            </p>
                            <p className="text-xs text-mist break-words [overflow-wrap:anywhere]">
                              {timeAgo(p.createdAt)} · {p.gateway === "direct_upi" ? "UPI" : p.method}
                              {p.utr ? ` · UTR ${p.utr}` : ""}
                            </p>
                          </div>
                          <Badge tone={statusMeta ? statusMeta.tone : PAY_TONE[p.status]}>
                            {statusMeta ? statusMeta.label : p.status}
                          </Badge>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </Reveal>
            <Reveal delay={0.08}>
              <div className="glass rounded-[2rem] p-5 sm:p-6 relative overflow-hidden">
                <div className="absolute -bottom-16 -right-16 h-48 w-48 rounded-full bg-rosegold/10 blur-[80px]" />
                <h2 className="font-display text-xl text-ivory mb-4 relative">Subscription history</h2>
                {(data?.subs.length ?? 0) === 0 ? (
                  <p className="text-sm text-mist relative">No subscriptions yet.</p>
                ) : (
                  <div className="space-y-3 relative">
                    {data?.subs.map((s) => (
                      <div key={s.id} className="flex items-center gap-3 hairline pb-3 last:border-0 last:pb-0 min-w-0">
                        <div className="flex-1 min-w-0">
                          <p className="text-ivory text-sm font-medium break-words [overflow-wrap:anywhere]">
                            {PLANS.find((x) => x.id === s.planId)?.name}
                          </p>
                          <p className="text-xs text-mist break-words [overflow-wrap:anywhere]">
                            {fmtDate(s.startedAt)} → {fmtExpiry(s.expiresAt)}
                            {s.autoRenew ? " · auto-renew" : ""}
                          </p>
                        </div>
                        <Badge tone={s.status === "active" ? "green" : "muted"}>{s.status}</Badge>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </Reveal>
          </div>

          <p className="text-xs text-mist/80 mt-10 max-w-3xl leading-relaxed">
            {MEMBERSHIP_DISCLAIMER} Paid memberships activate after verified bank settlement reconciliation.
          </p>
        </>
      )}

      {/* Pay using UPI Checkout Modal */}
      <Modal
        open={Boolean(checkoutPlan)}
        onClose={() => {
          setCheckoutPlan(null);
          setStatusError(null);
        }}
        title={checkoutPlan ? `Pay using UPI · ${checkoutPlan.name}` : "Pay using UPI"}
        wide={Boolean(activeOrder)}
      >
        {checkoutPlan && (
          <div className="space-y-5">
            {/* Exact Pricing & GST Summary */}
            <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-2.5 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="text-mist">Membership Tier</span>
                <span className="font-display text-lg text-gradient-gold">{checkoutPlan.name}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-mist">
                  {data?.sub && checkoutPlan.priority > activeRank
                    ? "Upgrade difference (excl. GST)"
                    : "Membership price (excl. GST)"}
                </span>
                <span className="text-ivory font-semibold">
                  {formatInrPaise(activeOrderBreakdown.basePaise)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-mist">GST (18%)</span>
                <span className="text-ivory-dim">
                  {formatInrPaise(activeOrderBreakdown.gstPaise)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-white/10 pt-2">
                <span className="text-mist font-medium">Final payable amount</span>
                <span className="text-champagne font-semibold text-base">
                  {formatInrPaise(activeOrderBreakdown.totalPaise)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-mist">Billing Cycle</span>
                <span className="text-ivory-dim">30 days · one-time UPI transfer</span>
              </div>
              {data?.sub && checkoutPlan.priority > activeRank && (
                <p className="text-xs text-champagne pt-1 border-t border-white/10">
                  Your {plan?.name} membership upgrades to {checkoutPlan.name} after payment is verified. You pay only the price difference, and your existing expiry date stays unchanged.
                </p>
              )}
            </div>

            {!activeOrder ? (
              <>
                <div className="p-3.5 rounded-xl bg-champagne/5 border border-champagne/20 text-xs text-mist leading-relaxed flex gap-2.5">
                  <ShieldCheck className="w-4 h-4 text-champagne shrink-0 mt-0.5" />
                  <span>
                    Generate your exact amount-prefilled UPI QR code &amp; payment link for{" "}
                    <strong className="text-ivory">{DATEVRA_UPI_PAYEE_NAME}</strong>. Your membership
                    activates only after bank credit verification.
                  </span>
                </div>

                {statusError && (
                  <p className="text-xs text-rose-300 flex items-center gap-1.5">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{statusError}</span>
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => setCheckoutPlan(null)}
                    className="btn-ghost rounded-full px-5 py-2.5 min-h-[44px] text-xs"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={creatingOrder}
                    onClick={() => void handleCreateDirectUpiOrder()}
                    className="btn-gold rounded-full px-6 py-2.5 min-h-[44px] text-sm font-medium disabled:opacity-50"
                  >
                    {creatingOrder
                      ? "Generating UPI QR…"
                      : `Generate UPI QR · ${formatInrPaise(checkoutPrice.totalPaise)}`}
                  </button>
                </div>
              </>
            ) : (
              <div className="space-y-5">
                {/* QR + Payee Info Grid */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-start">
                  <div className="flex flex-col items-center justify-center p-4 rounded-2xl bg-black/35 border border-white/10">
                    {displayUpiUri ? (
                      <UpiQrCode
                        intentUri={displayUpiUri}
                        downloadFileName={`datevra-${checkoutPlan.id}-${activeOrder.datevraOrderId}.png`}
                        size={260}
                      />
                    ) : (
                      <p className="text-xs text-mist text-center py-8">
                        UPI QR is available on direct UPI orders. Use the payment apps below to pay.
                      </p>
                    )}
                    <p className="text-[0.7rem] text-mist text-center mt-2">
                      Scan with PhonePe, Google Pay, Paytm, BHIM, or any UPI app
                    </p>
                  </div>

                  <div className="space-y-3">
                    <div className="p-4 rounded-2xl bg-black/40 border border-white/10 space-y-2.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-mist">Beneficiary</span>
                        <span className="text-ivory font-medium text-right">
                          {activeOrder.payeeName ?? DATEVRA_UPI_PAYEE_NAME}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-mist">Bank</span>
                        <span className="text-ivory-dim text-right">
                          {activeOrder.bankName ?? DATEVRA_UPI_BANK}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-mist">Payment Reference</span>
                        <button
                          type="button"
                          onClick={() =>
                            copyText(activeOrder.datevraOrderId, "order_ref", "Payment reference")
                          }
                          className="font-mono text-ivory inline-flex items-center gap-1.5 hover:text-champagne"
                        >
                          <span>{activeOrder.datevraOrderId}</span>
                          {copiedField === "order_ref" ? (
                            <Check className="w-3.5 h-3.5 text-champagne" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/10">
                        <span className="text-mist">Exact Amount</span>
                        <span className="font-semibold text-ivory">
                          {formatInrPaise(activeOrder.amountPaise)}
                        </span>
                      </div>
                      {trackedStatus && (
                        <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/10">
                          <span className="text-mist">Verification Status</span>
                          <Badge tone={describeDirectUpiPaymentStatus(trackedStatus).tone}>
                            {describeDirectUpiPaymentStatus(trackedStatus).label}
                          </Badge>
                        </div>
                      )}
                    </div>

                    {/* Action buttons */}
                    <div className="flex flex-wrap items-center gap-2">
                      {displayUpiUri ? (
                        <a
                          href={displayUpiUri}
                          className="btn-gold rounded-full px-5 py-2.5 min-h-[44px] text-sm font-medium inline-flex items-center justify-center gap-2 flex-1"
                        >
                          <Smartphone className="w-4 h-4" />
                          <span>Pay using UPI</span>
                        </a>
                      ) : safeLaunchUrl ? (
                        <a
                          href={safeLaunchUrl}
                          rel="noopener noreferrer"
                          className="btn-gold rounded-full px-5 py-2.5 min-h-[44px] text-sm font-medium inline-flex items-center justify-center gap-2 flex-1"
                        >
                          <span>Pay using UPI</span>
                          <ExternalLink className="w-4 h-4" />
                        </a>
                      ) : null}
                      <button
                        type="button"
                        onClick={() =>
                          copyText(activeOrder.datevraOrderId, "ref_btn", "Payment reference")
                        }
                        className="btn-ghost rounded-full px-4 py-2.5 min-h-[44px] text-xs inline-flex items-center gap-1.5"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy Ref</span>
                      </button>
                    </div>

                    <UpiAppLaunchers
                      intentUri={activeOrder.upiIntentUri}
                      amountPaise={activeOrder.amountPaise}
                      orderRef={activeOrder.datevraOrderId}
                      note={`Datevra ${checkoutPlan.name}`}
                    />

                    <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-[0.72rem] text-amber-100/90 leading-relaxed flex gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                      <span>
                        <strong>Important:</strong> Opening the UPI app or scanning this QR does{" "}
                        <strong>not</strong> confirm payment. Complete the exact transfer, then
                        submit your UTR and screenshot below. Membership activates only after bank
                        verification.
                      </span>
                    </div>
                  </div>
                </div>

                {/* Clear Instructions */}
                <div className="p-3.5 rounded-2xl bg-white/[0.02] border border-white/10 text-xs text-mist space-y-1.5">
                  <p className="text-[0.68rem] uppercase tracking-wider text-champagne font-semibold">
                    How to complete your payment
                  </p>
                  <ol className="list-decimal list-inside space-y-1 leading-relaxed">
                    <li>
                      Tap <strong className="text-ivory">Pay using UPI</strong> or scan the QR code
                      to pay <strong className="text-ivory">{formatInrPaise(activeOrder.amountPaise)}</strong>{" "}
                      to <strong className="text-ivory">{DATEVRA_UPI_PAYEE_NAME}</strong>.
                    </li>
                    <li>Confirm the payment note includes your reference ({activeOrder.datevraOrderId}).</li>
                    <li>Copy the 12-digit UTR / UPI reference number from your payment receipt.</li>
                    <li>Submit your UTR and screenshot below for verification.</li>
                  </ol>
                </div>

                {/* UTR + Screenshot Submission Form */}
                {trackedStatus?.status === "verified" || Boolean(issuedPassCode) ? (
                  <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-sm text-emerald-200 space-y-3">
                    <div className="flex items-start gap-2.5">
                      <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                      <span>
                        Bank payment verified. Your {checkoutPlan.name} membership pass is ready.
                        Copy the passcode below and redeem it in the Membership Pass section to activate your membership.
                      </span>
                    </div>
                    {(trackedStatus?.membershipPassCode || issuedPassCode) ? (
                      <div className="rounded-xl border border-emerald-300/25 bg-black/25 p-3 space-y-2">
                        <p className="text-[0.68rem] uppercase tracking-[0.18em] text-emerald-200/80 font-semibold">
                          Your one-time membership passcode
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                          <code className="min-w-0 flex-1 whitespace-nowrap rounded-lg bg-black/35 px-3 py-2 text-sm sm:text-base tracking-wider text-ivory overflow-x-auto">
                            {trackedStatus?.membershipPassCode || issuedPassCode}
                          </code>
                          <button
                            type="button"
                            onClick={() =>
                              copyText((trackedStatus?.membershipPassCode || issuedPassCode)!, "membership_pass", "Membership passcode")
                            }
                            aria-label="Copy membership passcode"
                            className="btn-gold rounded-full p-2.5 min-h-[38px] min-w-[38px] text-xs font-semibold inline-flex items-center justify-center"
                          >
                            {copiedField === "membership_pass" ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                          </button>
                        </div>
                        <p className="text-xs text-emerald-100/75">
                          Paste this code into the Redeem Membership Pass field above. Your membership starts after successful redemption.
                        </p>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs text-amber-200">
                          Payment is verified. The passcode has not appeared yet.
                        </span>
                        <button
                          type="button"
                          disabled={pollingStatus}
                          onClick={() => void fetchDirectUpiStatus({ paymentId: activeOrder.paymentId })}
                          className="btn-ghost rounded-full px-3.5 py-1.5 text-xs inline-flex items-center gap-1.5"
                        >
                          <RefreshCw className={`w-3 h-3 ${pollingStatus ? "animate-spin" : ""}`} />
                          {pollingStatus ? "Checking…" : "Refresh Passcode"}
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <form
                    onSubmit={(e) => void handleSubmitProof(e)}
                    className="p-4 rounded-2xl bg-black/45 border border-champagne/25 space-y-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-[0.7rem] uppercase tracking-[0.2em] text-rosegold font-semibold">
                          Submit Payment Proof
                        </p>
                        <p className="text-xs text-mist mt-0.5">
                          Upload your UPI receipt screenshot and UTR after completing the transfer.
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={pollingStatus}
                        onClick={() => void fetchDirectUpiStatus({ paymentId: activeOrder.paymentId })}
                        className="btn-ghost rounded-full px-3.5 py-1.5 text-[0.72rem] inline-flex items-center gap-1.5"
                      >
                        <RefreshCw className={`w-3 h-3 ${pollingStatus ? "animate-spin" : ""}`} />
                        <span>{pollingStatus ? "Checking…" : "Refresh Status"}</span>
                      </button>
                    </div>

                    {submittedProof && (
                      <div
                        className={`p-3 rounded-xl text-xs border flex gap-2 ${
                          submittedProof.verificationStatus === "verified"
                            ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-200"
                            : submittedProof.verificationStatus === "flagged"
                              ? "bg-amber-500/10 border-amber-500/30 text-amber-200"
                              : "bg-champagne/10 border-champagne/30 text-ivory"
                        }`}
                      >
                        <Clock className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>
                          Proof submitted for UTR <strong className="font-mono">{submittedProof.utr}</strong>.{" "}
                          {submittedProof.verificationStatus === "verified"
                            ? "Your UTR and payment date matched automatically. Your passcode is ready."
                            : submittedProof.duplicateScreenshotDetected
                              ? "This screenshot was already submitted. Upload the receipt for this payment."
                              : "Checking the UTR and payment date from your receipt."}
                        </span>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="block space-y-1.5 text-xs">
                        <span className="text-mist">UTR / UPI Reference Number *</span>
                        <input
                          type="text"
                          value={proofUtr}
                          onChange={(e) => setProofUtr(e.target.value.toUpperCase())}
                          placeholder="e.g. 412345678901"
                          maxLength={32}
                          className="w-full rounded-xl bg-black/50 border border-white/15 focus:border-champagne/60 px-3.5 py-2.5 text-sm font-mono text-ivory outline-none"
                        />
                      </label>

                      <label className="block space-y-1.5 text-xs">
                        <span className="text-mist">Payment date and time (today) *</span>
                        <input
                          required
                          type="datetime-local"
                          value={proofPaidAt}
                          onChange={(e) => setProofPaidAt(e.target.value)}
                          className="w-full rounded-xl bg-black/50 border border-white/15 focus:border-champagne/60 px-3.5 py-2.5 text-sm text-ivory outline-none"
                        />
                      </label>
                    </div>

                    <label className="block space-y-1.5 text-xs">
                      <span className="text-mist">Payment Screenshot (PNG, JPEG, WebP · max 5 MB) *</span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        onChange={handleProofFileChange}
                        className="w-full rounded-xl bg-black/50 border border-white/15 px-3 py-2 text-xs text-ivory file:mr-3 file:rounded-full file:border-0 file:bg-champagne/20 file:px-3 file:py-1 file:text-xs file:font-medium file:text-champagne hover:file:bg-champagne/30"
                      />
                      {proofFile && (
                        <span className="text-[0.7rem] text-emerald-300 block">
                          Selected: {proofFile.name} ({Math.round(proofFile.size / 1024)} KB)
                        </span>
                      )}
                    </label>

                    <label className="flex items-start gap-2.5 text-xs text-ivory-dim cursor-pointer">
                      <input
                        type="checkbox"
                        checked={proofConfirmed}
                        onChange={(e) => setProofConfirmed(e.target.checked)}
                        className="mt-0.5 accent-champagne"
                      />
                      <span>
                        I confirm I transferred exactly{" "}
                        <strong className="text-ivory">
                          {formatInrPaise(activeOrder.amountPaise)}
                        </strong>{" "}
                        to <strong className="text-ivory">{DATEVRA_UPI_PAYEE_NAME}</strong> Your passcode appears after the UTR and payment date match; membership activates when you redeem it.
                      </span>
                    </label>

                    {proofError && (
                      <p className="text-xs text-rose-300 flex items-center gap-1.5">
                        <AlertCircle className="w-4 h-4 shrink-0" />
                        <span>{proofError}</span>
                      </p>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <span className="text-[0.7rem] text-mist">
                        AI checks only the UTR and payment date shown on your receipt.
                      </span>
                      <button
                        type="submit"
                        disabled={proofSubmitting}
                        className="btn-gold rounded-full px-6 py-2.5 min-h-[42px] text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-50"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        <span>{proofSubmitting ? "Submitting Proof…" : "Submit Payment Proof"}</span>
                      </button>
                    </div>

                    {existingProofs.length > 0 && (
                      <div className="pt-3 border-t border-white/10 space-y-1.5 text-xs">
                        <p className="text-[0.68rem] uppercase tracking-wider text-mist font-semibold">
                          Submitted proofs for this order
                        </p>
                        {existingProofs.map((pr) => (
                          <div
                            key={pr.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-black/40 border border-white/5 px-3 py-2"
                          >
                            <span className="font-mono text-ivory">UTR {pr.utr}</span>
                            <Badge
                              tone={
                                pr.verificationStatus === "verified"
                                  ? "green"
                                  : pr.verificationStatus === "rejected"
                                    ? "rose"
                                    : "gold"
                              }
                            >
                              {pr.verificationStatus.replace("_", " ")}
                            </Badge>
                          </div>
                        ))}
                      </div>
                    )}
                  </form>
                )}
              </div>
            )}
          </div>
        )}
      </Modal>

      {celebration && (
        <Suspense fallback={null}>
          <PassCelebrationOverlay
            celebration={celebration}
            onContinue={dismissCelebration}
            onSkip={dismissCelebration}
          />
        </Suspense>
      )}
    </div>
  );
}
