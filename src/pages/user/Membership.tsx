import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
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
import { fmtDate, fmtExpiry, inr, timeAgo, useDbRefresh } from "./shared";
import type { Payment, PlanId, Subscription } from "../../lib/types";

function loadRazorpayCheckout(): Promise<boolean> {
  if (window.Razorpay) return Promise.resolve(true);
  const existing = document.querySelector<HTMLScriptElement>("script[data-datevra-razorpay]");
  if (existing) {
    return new Promise((resolve) => {
      existing.addEventListener("load", () => resolve(true), { once: true });
      existing.addEventListener("error", () => resolve(false), { once: true });
    });
  }
  return new Promise((resolve) => {
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.dataset.datevraRazorpay = "true";
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });
}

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
  const tick = useDbRefresh("payments", "subscriptions", "profiles");

  const [termsFor, setTermsFor] = useState<PlanId | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [pending, setPending] = useState<Payment | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [passCode, setPassCode] = useState("");
  const [redeeming, setRedeeming] = useState(false);
  const passInputRef = useRef<HTMLInputElement | null>(null);
  const pendingPassCursorRef = useRef<number | null>(null);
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

  // Event 1 — Pass Purchase Celebration (server-synced verification / Razorpay webhook / admin verify):
  // Triggers ONLY for genuinely verified paid purchase payments owned by the signed-in member
  // with an active subscription, using server-side `payments.celebration_shown_at` as durable idempotency.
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
        // Queue the Select mug animation for webhook/reload verification paths too.
        // The direct checkout callback also queues it; this helper is idempotent.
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

  // Event 2 — Pass Redemption Celebration (server-synced safety net for MEM-XXXX-XXXX-XXXX redemptions):
  // Strictly independent of Pass Purchase; handles confirmed membership_pass ledger records if
  // acknowledged after reload/re-sync, while deduplicating against direct redemption triggers.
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
        // Restore the Select mug animation if a verified redemption is first
        // observed after a refresh or delayed backend synchronization.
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
  const termsPlan = termsFor ? PLANS.find((p) => p.id === termsFor) : undefined;

  const startCheckout = (planId: PlanId) => {
    setTermsFor(planId);
    setAgreed(false);
  };

  const handleVerifiedPayment = async (result: Payment | undefined) => {
    if (!result || result.status !== "verified") {
      toast("Payment could not be verified. Please try again.", "rose");
      return;
    }
    const verifiedPlan = result.planId ? PLANS.find((x) => x.id === result.planId) : undefined;
    setPending(null);
    if (result.planId === "connect") {
      markSelectKeychainPending(me.id, result.id);
    }
    refreshData();
    await refresh();
    toast(`Payment verified — welcome to ${verifiedPlan?.name ?? "your plan"}.`, "gold");

    if (isVerifiedPassPurchasePayment(result) && !result.celebrationShownAt) {
      void purchaseCelebrationControllerRef.current.triggerDirectAndAcknowledge({
        paymentId: result.id,
        userId: me.id,
        acknowledge: (paymentId, uid) => db.acknowledgeMembershipCelebration(paymentId, uid),
        onShow: () => {
          if (!mountedRef.current) return;
          setCelebrationState({
            ownerUserId: me.id,
            payload: {
              eventType: "purchase",
              eventId: result.id,
              detailLabel: verifiedPlan?.name ?? "Datevra Membership",
              detailSubtext: verifiedPlan?.tagline,
              destinationPath: "/membership",
            },
          });
        },
        onAcknowledged: () => {
          if (mountedRef.current) refreshData();
        },
        onError: (_paymentId, err) => {
          console.warn(
            "Pass purchase celebration acknowledgement failed; will retry on dismiss:",
            err instanceof Error ? err.message : "unknown error",
          );
        },
      });
    }
  };

  const openRazorpayCheckout = async (payment: Payment) => {
    if (!payment.razorpayKeyId || !payment.razorpayOrderId) {
      throw new Error("This payment has no Razorpay order. Please start checkout again.");
    }
    const loaded = await loadRazorpayCheckout();
    if (!loaded || !window.Razorpay) {
      throw new Error("Razorpay Checkout could not load. Check your connection and try again.");
    }

    const checkout = new window.Razorpay({
      key: payment.razorpayKeyId,
      amount: payment.amount * 100,
      currency: "INR",
      name: "Datevra",
      description: `${PLANS.find((p) => p.id === payment.planId)?.name ?? "Membership"} membership`,
      order_id: payment.razorpayOrderId,
      handler: async (response) => {
        setVerifying(true);
        try {
          const result = await db.verifyPayment(payment.id, me.id, {
            razorpayOrderId: response.razorpay_order_id,
            razorpayPaymentId: response.razorpay_payment_id,
            razorpaySignature: response.razorpay_signature,
          });
          await handleVerifiedPayment(result);
        } catch (e) {
          toast(e instanceof Error ? e.message : "Payment verification failed. Please contact support.", "rose");
        } finally {
          setVerifying(false);
        }
      },
      modal: {
        ondismiss: () => toast("Checkout closed. Your pending order is available to resume.", "gold"),
      },
      theme: { color: "#C8A46B" },
    });
    checkout.on("payment.failed", (response) => {
      toast(response.error?.description || "Payment failed. You can try again.", "rose");
    });
    checkout.open();
  };

  const confirmPurchase = async () => {
    if (!termsPlan || !agreed) return;
    try {
      const payment = await db.purchaseMembership(me.id, termsPlan.id, termsPlan.price);
      setPending(payment);
      setTermsFor(null);
      setAgreed(false);
      refreshData();
      if (db.mode === "supabase") {
        toast("Secure Razorpay checkout is ready.", "gold");
        await openRazorpayCheckout(payment);
      } else {
        toast("Demo order created. Complete the test payment to activate.", "gold");
      }
    } catch (e) {
      toast(
        e instanceof Error ? e.message : "Payments aren't available right now.",
        "rose",
      );
    }
  };

  const completeTestPayment = async () => {
    if (!pending || db.mode !== "demo") return;
    setVerifying(true);
    try {
      const result = await db.verifyPayment(pending.id, me.id);
      await handleVerifiedPayment(result);
    } catch (e) {
      toast(
        e instanceof Error ? e.message : "Payment could not be verified.",
        "rose",
      );
    } finally {
      setVerifying(false);
    }
  };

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

        // Trigger Pass Redemption celebration immediately upon confirmed backend redemption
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

        // 1. Refresh local subscription/payment queries (synchronous state update)
        try {
          refreshData();
        } catch (refreshDataErr) {
          console.warn("Local membership refresh warning after activation:", refreshDataErr);
        }

        // 2. Refresh auth profile state (asynchronous promise)
        try {
          await refresh();
        } catch (authRefreshErr) {
          // Never misreport an already-confirmed database redemption as failed
          console.warn("Auth profile refresh warning after activation:", authRefreshErr);
        }
      } else {
        // Structured failure from Migration 011 RPC or invalid RPC response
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
                      {data.sub.autoRenew ? "auto-renews monthly" : "auto-renew off"}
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
            <div className="glass rounded-[2rem] p-5 md:p-6 mb-10 border border-white/10 relative overflow-hidden">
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

          {/* Pending payment */}
          {pending && (
            <motion.div
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              className="glass-strong rounded-[2rem] p-5 sm:p-6 mb-10 border border-champagne/40 shadow-[0_0_60px_rgba(197,164,255,0.12)]"
            >
              <div className="flex flex-wrap items-center gap-4">
                <div className="flex-1 min-w-0 sm:min-w-[220px]">
                  <p className="font-display text-xl text-ivory">Payment pending</p>
                  <p className="text-sm text-mist mt-1">
                    {inr(pending.amount)} · Order <span className="text-champagne break-all">{pending.razorpayOrderId}</span> ·
                    {db.mode === "supabase" ? "Razorpay secure checkout" : "Demo payment"}
                  </p>
                  <p className="text-xs text-mist/80 mt-1">
                    Your plan activates only after the payment is verified. Nothing is marked successful before then.
                  </p>
                </div>
                <div className="flex flex-wrap gap-3">
                  <button onClick={() => setPending(null)} className="btn-ghost rounded-full px-5 py-2.5 min-h-[44px] text-sm">
                    Dismiss
                  </button>
                  <button
                    onClick={() => {
                      if (db.mode === "supabase" && pending) {
                        void openRazorpayCheckout(pending).catch((e) =>
                          toast(e instanceof Error ? e.message : "Could not reopen checkout.", "rose"),
                        );
                      } else {
                        void completeTestPayment();
                      }
                    }}
                    disabled={verifying}
                    className="btn-gold rounded-full px-6 py-2.5 min-h-[44px] text-sm font-medium disabled:opacity-60"
                  >
                    {verifying ? "Verifying…" : db.mode === "supabase" ? "Continue to secure checkout" : "Complete test payment"}
                  </button>
                </div>
              </div>
            </motion.div>
          )}

          {/* Plans */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-y-7 md:gap-5 mb-12 items-stretch">
            {PLANS.map((p, i) => {
              const isCurrent = data?.sub?.planId === p.id;
              const featured = p.id === "elite";
              const action = isCurrent
                ? "Current plan"
                : data?.sub
                  ? p.price > (plan?.price ?? 0) ? `Upgrade to ${p.name}` : `Switch to ${p.name}`
                  : `Choose ${p.name}`;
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
                        <span className="font-display text-4xl text-gradient-gold font-semibold">{inr(p.price)}</span>
                        <span className="text-sm text-mist"> /month</span>
                      </p>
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
                        onClick={() => startCheckout(p.id)}
                        disabled={isCurrent}
                        className={`w-full mt-7 rounded-full py-3 min-h-[44px] text-sm font-medium transition-all ${
                          isCurrent
                            ? "btn-ghost opacity-60 cursor-default"
                            : featured
                              ? "btn-gold"
                              : "btn-ghost hover:text-ivory"
                        }`}
                      >
                        {action}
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
                    {data?.payments.map((p) => (
                      <div key={p.id} className="flex items-center gap-3 hairline pb-3 last:border-0 last:pb-0 min-w-0">
                        <div className="flex-1 min-w-0">
                          <p className="text-ivory text-sm font-medium break-words [overflow-wrap:anywhere]">
                            {p.planId ? PLANS.find((x) => x.id === p.planId)?.name : "Payment"} · {inr(p.amount)}
                          </p>
                          <p className="text-xs text-mist break-words [overflow-wrap:anywhere]">
                            {timeAgo(p.createdAt)} · {p.method}
                          </p>
                        </div>
                        <Badge tone={PAY_TONE[p.status]}>{p.status}</Badge>
                      </div>
                    ))}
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
            {MEMBERSHIP_DISCLAIMER} Payments are processed in Razorpay test mode until live credentials are configured.
          </p>
        </>
      )}

      {/* Terms popup — consent gate before any payment action */}
      <Modal open={!!termsFor} onClose={() => setTermsFor(null)} title={termsPlan ? `${termsPlan.name} · ${inr(termsPlan.price)}/month` : ""}>
        <div className="space-y-4">
          <div className="glass rounded-2xl p-4 border border-champagne/20">
            <p className="text-[0.72rem] uppercase tracking-[0.2em] text-rosegold mb-2">Please read</p>
            <p className="text-sm text-ivory-dim leading-relaxed">{MEMBERSHIP_DISCLAIMER}</p>
            <p className="text-sm text-ivory-dim leading-relaxed mt-2">
              Payment does not guarantee romantic commitment, matches, curated date selection, or any
              particular outcome. Billing is monthly and renews automatically until cancelled.
            </p>
          </div>
          <ul className="space-y-2">
            {(termsPlan?.features ?? []).map((f) => (
              <li key={f} className="text-sm text-ivory-dim flex gap-2">
                <span className="text-rosegold">✦</span>
                <span>{f}</span>
              </li>
            ))}
          </ul>
          <label className="flex items-start gap-3 cursor-pointer glass rounded-2xl p-4">
            <input
              type="checkbox"
              checked={agreed}
              onChange={(e) => setAgreed(e.target.checked)}
              className="mt-0.5 h-5 w-5 shrink-0 accent-[#FF3D9A]"
            />
            <span className="text-sm text-ivory-dim">
              I understand that membership enhances visibility and priority only, and does not
              guarantee matches, dates, or any romantic outcome.
            </span>
          </label>
          <div className="flex flex-wrap justify-end gap-3">
            <button onClick={() => setTermsFor(null)} className="btn-ghost rounded-full px-5 py-2.5 min-h-[44px] text-sm">
              Cancel
            </button>
            <button
              onClick={confirmPurchase}
              disabled={!agreed}
              className="btn-gold rounded-full px-6 py-2.5 min-h-[44px] text-sm font-medium disabled:opacity-40"
            >
              Agree & continue to payment
            </button>
          </div>
        </div>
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