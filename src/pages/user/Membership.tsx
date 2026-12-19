import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import { RefreshCw, ExternalLink, ShieldCheck, AlertCircle, Clock } from "lucide-react";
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
  describeYoupiPaymentStatus,
  extractYoupiReturnOrderId,
  sanitizeLaunchUrl,
} from "../../lib/youpiCheckout";
import { fmtDate, fmtExpiry, timeAgo, useDbRefresh } from "./shared";
import type {
  CreateYoupiOrderResult,
  MembershipPlan,
  Payment,
  PlanId,
  Subscription,
  YoupiPaymentStatusResult,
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

  // YOUPI-PG UPI Checkout Modal & Return Tracking State
  const [checkoutPlan, setCheckoutPlan] = useState<MembershipPlan | null>(null);
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [activeOrder, setActiveOrder] = useState<CreateYoupiOrderResult | null>(null);
  const [trackedStatus, setTrackedStatus] = useState<YoupiPaymentStatusResult | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [pollingStatus, setPollingStatus] = useState(false);

  const [celebrationState, setCelebrationState] = useState<{
    ownerUserId: string;
    payload: PassCelebrationPayload;
  } | null>(null);
  // Strictly separate session controllers for Pass Purchase vs Pass Redemption
  const purchaseCelebrationControllerRef = useRef(createCelebrationSessionController());
  const redemptionCelebrationControllerRef = useRef(createCelebrationSessionController());
  const mountedRef = useRef(true);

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

  // Return-URL tracking: reads `?youpi_order=` purely to query backend status — NEVER activates client-side!
  const fetchYoupiStatus = useCallback(
    async (lookup: { paymentId?: string; datevraOrderId?: string }, silent = false) => {
      if (!user) return;
      if (!silent) setPollingStatus(true);
      setStatusError(null);
      try {
        const res = await db.getYoupiPaymentStatus(lookup, user.id);
        if (!mountedRef.current) return;
        setTrackedStatus(res);
        if (res.status === "verified") {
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
    const returnOrderId = extractYoupiReturnOrderId(location.search);
    if (!returnOrderId) return;
    void fetchYoupiStatus({ datevraOrderId: returnOrderId });
  }, [user, location.search, fetchYoupiStatus]);

  // Auto-poll pending UPI payment every 5s while user is inspecting a live order
  useEffect(() => {
    if (!user || !trackedStatus) return;
    const presentation = describeYoupiPaymentStatus(trackedStatus);
    if (presentation.isFinal) return;
    const timer = window.setInterval(() => {
      void fetchYoupiStatus({ paymentId: trackedStatus.paymentId }, true);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [user, trackedStatus, fetchYoupiStatus]);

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

  const openUpiCheckoutModal = (targetPlan: MembershipPlan) => {
    setCheckoutPlan(targetPlan);
    setActiveOrder(null);
    setStatusError(null);
  };

  const handleCreateYoupiOrder = async () => {
    if (!checkoutPlan || creatingOrder) return;
    setCreatingOrder(true);
    setStatusError(null);
    try {
      const order = await db.createYoupiMembershipOrder(me.id, checkoutPlan.id);
      if (!mountedRef.current) return;
      setActiveOrder(order);
      setTrackedStatus({
        paymentId: order.paymentId,
        datevraOrderId: order.datevraOrderId,
        gatewayPaymentId: order.gatewayPaymentId,
        planId: order.planId,
        amount: order.amount,
        amountPaise: order.amountPaise,
        currency: order.currency,
        status: "pending",
        gatewayStatus: order.gatewayStatus,
        reconciliationStatus: order.reconciliationStatus,
        utr: null,
        checkoutUrl: order.checkoutUrl,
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

  const latestYoupiPayment = data?.payments.find((p) => p.gateway === "youpi_pg");
  const bannerStatus = trackedStatus
    ? trackedStatus
    : latestYoupiPayment && latestYoupiPayment.status === "pending"
      ? {
          paymentId: latestYoupiPayment.id,
          datevraOrderId: latestYoupiPayment.datevraOrderId ?? latestYoupiPayment.razorpayOrderId,
          gatewayPaymentId: latestYoupiPayment.gatewayPaymentId ?? null,
          planId: latestYoupiPayment.planId,
          amount: latestYoupiPayment.amount,
          amountPaise: latestYoupiPayment.amountPaise ?? null,
          currency: latestYoupiPayment.currency ?? "INR",
          status: latestYoupiPayment.status,
          gatewayStatus: latestYoupiPayment.gatewayStatus ?? null,
          reconciliationStatus: latestYoupiPayment.reconciliationStatus ?? "unreconciled",
          utr: latestYoupiPayment.utr ?? null,
          checkoutUrl: latestYoupiPayment.checkoutUrl ?? null,
          observedAt: latestYoupiPayment.observedAt ?? null,
          reconciledAt: latestYoupiPayment.reconciledAt ?? null,
          verifiedAt: latestYoupiPayment.verifiedAt ?? null,
          manualReviewReason: latestYoupiPayment.manualReviewReason ?? null,
        }
      : null;
  const bannerPresentation = bannerStatus ? describeYoupiPaymentStatus(bannerStatus) : null;
  const safeLaunchUrl = sanitizeLaunchUrl(activeOrder?.checkoutUrl ?? trackedStatus?.checkoutUrl);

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
                        onClick={() => void fetchYoupiStatus({ paymentId: bannerStatus.paymentId })}
                        className="btn-ghost rounded-full px-4 py-2.5 min-h-[44px] text-xs font-medium inline-flex items-center gap-1.5"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${pollingStatus ? "animate-spin" : ""}`} />
                        <span>{pollingStatus ? "Checking…" : "Refresh Status"}</span>
                      </button>
                    )}
                    {!bannerPresentation.isFinal && sanitizeLaunchUrl(bannerStatus.checkoutUrl) && (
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

          {/* Plans */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-y-7 md:gap-5 mb-12 items-stretch">
            {PLANS.map((p, i) => {
              const isCurrent = data?.sub?.planId === p.id;
              const isDowngrade = Boolean(data?.sub && p.priority < activeRank);
              const featured = p.id === "elite";
              const actionLabel = isCurrent
                ? "Current plan"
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
                        <span className="font-display text-4xl text-gradient-gold font-semibold">{formatInrPaise(getMembershipPriceBreakdown(p.price).totalPaise)}</span>
                        <span className="text-sm text-mist"> /month incl. GST</span>
                      </p>
                      <div className="mt-2 space-y-1 text-xs text-mist">
                        <p className="flex justify-between gap-2"><span>Plan price (excl. GST)</span><span>{formatInrPaise(getMembershipPriceBreakdown(p.price).basePaise)}</span></p>
                        <p className="flex justify-between gap-2"><span>GST (18%)</span><span>{formatInrPaise(getMembershipPriceBreakdown(p.price).gstPaise)}</span></p>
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
                        disabled={isCurrent || isDowngrade}
                        onClick={() => openUpiCheckoutModal(p)}
                        className={`w-full mt-7 rounded-full py-3 px-4 min-h-[44px] text-sm font-medium transition-all ${
                          isCurrent || isDowngrade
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
                        p.gateway === "youpi_pg" ? describeYoupiPaymentStatus(p) : null;
                      return (
                        <div key={p.id} className="flex items-center gap-3 hairline pb-3 last:border-0 last:pb-0 min-w-0">
                          <div className="flex-1 min-w-0">
                            <p className="text-ivory text-sm font-medium break-words [overflow-wrap:anywhere]">
                              {p.planId ? PLANS.find((x) => x.id === p.planId)?.name : "Payment"} · {formatInrPaise(p.gateway === "youpi_pg" ? (p.amountPaise ?? p.amount * 100) : p.amount * 100)}
                            </p>
                            <p className="text-xs text-mist break-words [overflow-wrap:anywhere]">
                              {timeAgo(p.createdAt)} · {p.gateway === "youpi_pg" ? "UPI" : p.method}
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
      >
        {checkoutPlan && (
          <div className="space-y-5">
            <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-2.5 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="text-mist">Membership Tier</span>
                <span className="font-display text-lg text-gradient-gold">{checkoutPlan.name}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-mist">{data?.sub && checkoutPlan.priority > activeRank ? "Upgrade difference (excl. GST)" : "Plan price (excl. GST)"}</span>
                <span className="text-ivory font-semibold">{formatInrPaise(checkoutPrice.basePaise)}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-mist">GST (18%)</span>
                <span className="text-ivory-dim">{formatInrPaise(checkoutPrice.gstPaise)}</span>
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-white/10 pt-2">
                <span className="text-mist font-medium">Total payable</span>
                <span className="text-ivory font-semibold">{formatInrPaise(checkoutPrice.totalPaise)}</span>
              </div>
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-mist">Billing Cycle</span>
                <span className="text-ivory-dim">30 days · no automatic card charge</span>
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
                    You&apos;ll be directed to Datevra&apos;s UPI QR checkout page. Your membership activates automatically once the settled bank transaction is reconciled (`RECONCILED`).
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
                    onClick={() => void handleCreateYoupiOrder()}
                    className="btn-gold rounded-full px-6 py-2.5 min-h-[44px] text-sm font-medium disabled:opacity-50"
                  >
                    {creatingOrder ? "Creating UPI Order…" : `Proceed to Pay ${formatInrPaise(checkoutPrice.totalPaise)} using UPI`}
                  </button>
                </div>
              </>
            ) : (
              <div className="space-y-4">
                <div className="p-4 rounded-2xl bg-black/40 border border-white/10 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-mist">Datevra Order ID</span>
                    <span className="font-mono text-ivory">{activeOrder.datevraOrderId}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-mist">Gateway Session</span>
                    <span className="font-mono text-ivory-dim">{activeOrder.gatewayPaymentId}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-mist">Total payable</span>
                    <span className="font-semibold text-ivory">{formatInrPaise(activeOrder.amountPaise)}</span>
                  </div>
                  {trackedStatus && (
                    <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/10">
                      <span className="text-mist">Verification Status</span>
                      <Badge tone={describeYoupiPaymentStatus(trackedStatus).tone}>
                        {describeYoupiPaymentStatus(trackedStatus).label}
                      </Badge>
                    </div>
                  )}
                </div>

                <div className="p-3.5 rounded-xl bg-white/[0.02] border border-white/10 text-xs text-mist leading-relaxed flex gap-2.5">
                  <Clock className="w-4 h-4 text-rosegold shrink-0 mt-0.5" />
                  <span>
                    {trackedStatus
                      ? describeYoupiPaymentStatus(trackedStatus).detail
                      : "Complete your UPI scan or intent on the checkout page, then return here. Verification status updates automatically."}
                  </span>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-3">
                  <button
                    type="button"
                    disabled={pollingStatus}
                    onClick={() => void fetchYoupiStatus({ paymentId: activeOrder.paymentId })}
                    className="btn-ghost rounded-full px-4 py-2.5 min-h-[44px] text-xs inline-flex items-center gap-1.5"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${pollingStatus ? "animate-spin" : ""}`} />
                    <span>{pollingStatus ? "Checking…" : "Check Status"}</span>
                  </button>
                  {safeLaunchUrl && (
                    <a
                      href={safeLaunchUrl}
                      rel="noopener noreferrer"
                      className="btn-gold rounded-full px-6 py-2.5 min-h-[44px] text-sm font-medium inline-flex items-center gap-2"
                    >
                      <span>Pay using UPI</span>
                      <ExternalLink className="w-4 h-4" />
                    </a>
                  )}
                </div>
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
