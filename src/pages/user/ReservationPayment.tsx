import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  AlertCircle,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Clock,
  CreditCard,
  Mail,
  MapPin,
  RefreshCw,
  ShieldCheck,
  Users,
} from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { useBackend } from "../../lib/data";
import { Badge, HeartDivider, Reveal, useToast } from "../../components/ui";
import { openRazorpayCheckout, RazorpayCheckoutError } from "../../lib/razorpay";
import {
  clearPendingReservationCheckout,
  formatPaymentStatusLabel,
  loadPendingReservationCheckout,
  paymentStatusTone,
  RESERVATION_CONFIRMED_MESSAGE,
  savePendingReservationCheckout,
  type NormalizedPaymentStatus,
  type ReservationCheckoutPayload,
} from "../../lib/reservationCheckout";

interface ConfirmedDetails {
  reservationId: string;
  paymentReference: string;
  amountInr: number;
  confirmedAt: string;
  emailSent: boolean;
  emailReason?: string;
  message: string;
}

function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "Just now";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export default function ReservationPayment() {
  const { user } = useAuth();
  const db = useBackend();
  const { toast } = useToast();
  const location = useLocation();
  const navigate = useNavigate();

  const [payload, setPayload] = useState<ReservationCheckoutPayload | null>(() => {
    const statePayload = location.state as ReservationCheckoutPayload | null;
    if (statePayload && statePayload.paymentId && statePayload.kind) {
      return statePayload;
    }
    return loadPendingReservationCheckout();
  });

  const [paymentStatus, setPaymentStatus] = useState<NormalizedPaymentStatus>("pending");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<ConfirmedDetails | null>(null);

  useEffect(() => {
    const statePayload = location.state as ReservationCheckoutPayload | null;
    if (statePayload && statePayload.paymentId && statePayload.kind) {
      savePendingReservationCheckout(statePayload);
      setPayload(statePayload);
      setPaymentStatus("pending");
      setErrorMsg(null);
      setConfirmed(null);
    }
  }, [location.state]);

  if (!user) return null;

  const handlePayNow = async () => {
    if (!payload || busy) return;
    setBusy(true);
    setErrorMsg(null);

    try {
      let proof:
        | {
            razorpayOrderId: string;
            razorpayPaymentId: string;
            razorpaySignature: string;
          }
        | undefined;

      if (db.mode === "supabase") {
        if (!payload.orderId || !payload.razorpayKeyId) {
          throw new Error(
            "Payment gateway is not configured yet. Please try again later or contact Datevra support.",
          );
        }

        const checkout = await openRazorpayCheckout({
          keyId: payload.razorpayKeyId,
          orderId: payload.orderId,
          amount: Math.round(payload.amountInr * 100),
          currency: payload.currency,
          name:
            payload.kind === "table_reservation"
              ? "Datevra Table Reservations"
              : payload.kind === "experience"
                ? "Datevra Experiences"
                : "Datevra Reservations",
          description: `${payload.title} · ${payload.venue}`,
          prefill: {
            name: payload.contactName,
            email: payload.contactEmail,
          },
          notes: {
            kind: payload.kind,
            payment_id: payload.paymentId,
            ...(payload.reservationId ? { reservation_id: payload.reservationId } : {}),
          },
        });

        proof = {
          razorpayOrderId: checkout.razorpay_order_id,
          razorpayPaymentId: checkout.razorpay_payment_id,
          razorpaySignature: checkout.razorpay_signature,
        };
      }

      if (payload.kind === "table_reservation") {
        const res = await db.verifyTableReservationPayment(payload.paymentId, user.id, proof);
        setPaymentStatus("paid");
        clearPendingReservationCheckout();
        setConfirmed({
          reservationId: res.bookingId ?? payload.paymentId,
          paymentReference: res.paymentReference || res.payment.razorpayPaymentId || res.payment.id,
          amountInr: res.payment.amount,
          confirmedAt: res.confirmedAt ?? new Date().toISOString(),
          emailSent: res.emailSent,
          emailReason: res.emailReason,
          message: res.confirmationMessage || RESERVATION_CONFIRMED_MESSAGE,
        });
        toast(RESERVATION_CONFIRMED_MESSAGE, "gold");
      } else if (payload.kind === "experience") {
        const res = await db.verifyExperiencePayment(payload.paymentId, user.id, proof);
        setPaymentStatus("paid");
        clearPendingReservationCheckout();
        setConfirmed({
          reservationId: res.bookingId ?? payload.paymentId,
          paymentReference: res.paymentReference || res.payment.razorpayPaymentId || res.payment.id,
          amountInr: res.payment.amount,
          confirmedAt: res.confirmedAt ?? new Date().toISOString(),
          emailSent: res.emailSent,
          emailReason: res.emailReason,
          message: res.confirmationMessage || RESERVATION_CONFIRMED_MESSAGE,
        });
        toast(RESERVATION_CONFIRMED_MESSAGE, "gold");
      } else {
        const res = await db.verifyDateInvitationReservationPayment(
          payload.paymentId,
          user.id,
          proof,
        );
        setPaymentStatus("paid");
        clearPendingReservationCheckout();
        setConfirmed({
          reservationId: res.reservationId || payload.reservationId || payload.paymentId,
          paymentReference: res.paymentReference || res.payment.razorpayPaymentId || res.payment.id,
          amountInr: res.payment.amount,
          confirmedAt: res.confirmedAt ?? new Date().toISOString(),
          emailSent: res.emailSent,
          emailReason: res.emailReason,
          message: res.confirmationMessage || RESERVATION_CONFIRMED_MESSAGE,
        });
        toast(RESERVATION_CONFIRMED_MESSAGE, "gold");
      }
    } catch (e) {
      if (e instanceof RazorpayCheckoutError) {
        if (e.code === "DISMISSED") {
          setErrorMsg(
            "Payment window was closed before completing payment. Your reservation details are saved — retry whenever you are ready.",
          );
        } else if (e.code === "PAYMENT_FAILED") {
          setPaymentStatus("failed");
          setErrorMsg(
            `${e.message} Your reservation is not confirmed yet. You can retry payment safely below.`,
          );
          await db.failReservationPayment(payload.paymentId, user.id, e.message).catch(() => {});
        } else {
          setErrorMsg(e.message);
        }
      } else {
        const msg =
          e instanceof Error
            ? e.message
            : "Payment verification could not be completed. Your reservation details are preserved — please try again.";
        setPaymentStatus("failed");
        setErrorMsg(msg);
      }
      toast("Payment was not completed. Your reservation has not been confirmed.", "rose");
    } finally {
      setBusy(false);
    }
  };

  const handleSimulateFailure = async () => {
    if (!payload || busy || db.mode !== "demo") return;
    setBusy(true);
    try {
      await db.failReservationPayment(
        payload.paymentId,
        user.id,
        "Payment declined by issuing bank (preview simulation).",
      );
      setPaymentStatus("failed");
      setErrorMsg(
        "Payment failed: Payment declined by issuing bank. Your reservation is NOT confirmed. Click Retry Payment to try again.",
      );
      toast("Payment failed — reservation not confirmed.", "rose");
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "Could not record failed payment.");
    } finally {
      setBusy(false);
    }
  };

  if (!payload) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-12 text-center">
        <div className="glass-strong glow-border rounded-[2rem] p-8 sm:p-10 space-y-5">
          <p className="text-xs uppercase tracking-[0.26em] text-rosegold">
            Reservation Checkout
          </p>
          <h1 className="font-display text-3xl text-ivory">
            No Pending Reservation Payment
          </h1>
          <p className="text-sm text-mist leading-relaxed max-w-md mx-auto">
            Select a curated Datevra experience or an accepted date invitation reservation to proceed directly to instant payment confirmation.
          </p>
          <div className="flex flex-wrap justify-center gap-3 pt-2">
            <Link
              to="/experiences"
              className="btn-gold rounded-full px-6 py-3 text-sm font-semibold"
            >
              Explore Experiences
            </Link>
            <Link
              to="/bookings"
              className="btn-ghost rounded-full px-6 py-3 text-sm"
            >
              View My Reservations
            </Link>
          </div>
        </div>
      </div>
    );
  }

  /* ===================== CONFIRMED STATE ===================== */
  if (confirmed) {
    return (
      <div className="max-w-2xl mx-auto px-2 sm:px-4 py-6 sm:py-10">
        <Reveal>
          <div className="glass-strong glow-border rounded-[2rem] p-6 sm:p-9 relative overflow-hidden">
            <div
              aria-hidden
              className="pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 h-52 w-80 rounded-full bg-rosegold/20 blur-[90px]"
            />
            <div className="relative text-center space-y-4">
              <div className="w-16 h-16 rounded-full bg-emerald-500/15 border border-emerald-400/50 shadow-[0_0_26px_-4px_rgba(52,211,153,0.45)] flex items-center justify-center mx-auto text-emerald-300">
                <CheckCircle2 size={34} />
              </div>

              <div className="flex justify-center">
                <Badge tone="green">CONFIRMED</Badge>
              </div>

              <h1 className="font-display text-3xl sm:text-4xl text-ivory leading-tight">
                {confirmed.message}
              </h1>
              <p className="text-sm text-ivory-dim/85 max-w-md mx-auto leading-relaxed">
                Congratulations! Your payment has been received, and your Datevra reservation is automatically confirmed.
              </p>
            </div>

            <HeartDivider className="my-6" />

            <div className="rounded-2xl bg-black/30 border border-white/10 p-4 sm:p-6 space-y-3 text-sm">
              <p className="text-[0.68rem] uppercase tracking-[0.24em] text-rosegold font-semibold mb-2">
                Your Reservation Details
              </p>

              <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2.5">
                <span className="text-mist">Reservation ID</span>
                <span className="text-champagne font-mono text-xs break-all">
                  {confirmed.reservationId}
                </span>
              </div>

              <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2.5">
                <span className="text-mist">Reservation Type</span>
                <span className="text-ivory font-medium">
                  {payload.kind === "table_reservation"
                    ? "Table Reservation"
                    : payload.kind === "experience"
                      ? "Experience Reservation"
                      : "Date Invitation Reservation"}
                </span>
              </div>

              <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2.5">
                <span className="text-mist">Experience / Booking</span>
                <span className="text-ivory font-semibold text-right break-words">
                  {payload.title}
                </span>
              </div>

              <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2.5">
                <span className="text-mist">Venue</span>
                <span className="text-ivory text-right break-words">
                  {payload.venue}
                  {payload.city && !payload.venue.toLowerCase().includes(payload.city.toLowerCase())
                    ? `, ${payload.city}`
                    : ""}
                </span>
              </div>

              <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2.5">
                <span className="text-mist">Date &amp; Time</span>
                <span className="text-ivory font-medium">
                  {payload.date} · {payload.time}
                </span>
              </div>

              <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2.5">
                <span className="text-mist">Participants</span>
                <span className="text-ivory font-medium">
                  {payload.partnerName
                    ? `${payload.participants} participants (with ${payload.partnerName})`
                    : payload.participants === 1
                      ? "1 participant (Solo)"
                      : `${payload.participants} participants`}
                </span>
              </div>

              <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2.5">
                <span className="text-mist">Payment Amount</span>
                <span className="text-champagne font-semibold tabular-nums">
                  ₹{confirmed.amountInr.toLocaleString("en-IN")}
                </span>
              </div>

              <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2.5">
                <span className="text-mist">Payment Reference</span>
                <span className="text-ivory font-mono text-xs break-all">
                  {confirmed.paymentReference}
                </span>
              </div>

              <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2.5">
                <span className="text-mist">Reservation Status</span>
                <Badge tone="green">CONFIRMED</Badge>
              </div>

              <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2.5">
                <span className="text-mist">Confirmed At</span>
                <span className="text-ivory-dim text-xs">
                  {fmtDateTime(confirmed.confirmedAt)}
                </span>
              </div>

              <div className="flex flex-wrap justify-between items-center gap-2 pt-1">
                <span className="text-mist inline-flex items-center gap-1.5">
                  <Mail size={14} className="text-rosegold" />
                  Confirmation Email
                </span>
                {confirmed.emailSent ? (
                  <Badge tone="green">Sent to {payload.contactEmail}</Badge>
                ) : (
                  <Badge tone="gold">
                    {confirmed.emailReason === "DEMO_MODE"
                      ? `Preview mode (${payload.contactEmail})`
                      : "Confirmed · Email delivery logged"}
                  </Badge>
                )}
              </div>
            </div>

            <div className="mt-7 flex flex-col sm:flex-row justify-center gap-3">
              <Link
                to="/bookings"
                className="btn-gold rounded-full px-7 py-3 min-h-[46px] inline-flex items-center justify-center text-sm font-semibold"
              >
                View My Reservations
              </Link>
              <Link
                to="/experiences"
                className="btn-ghost rounded-full px-6 py-3 min-h-[46px] inline-flex items-center justify-center text-sm"
              >
                {payload.kind === "table_reservation"
                  ? "Explore Curated Venues"
                  : "Explore More Experiences"}
              </Link>
            </div>
          </div>
        </Reveal>
      </div>
    );
  }

  /* ===================== PAYMENT CHECKOUT STATE ===================== */
  return (
    <div className="max-w-2xl mx-auto px-2 sm:px-4 py-4 sm:py-8">
      <button
        type="button"
        onClick={() => navigate(payload.returnTo || "/experiences")}
        className="inline-flex items-center gap-1.5 text-xs text-mist hover:text-ivory mb-5 transition-colors"
      >
        <ArrowLeft size={14} />
        Back to reservation details
      </button>

      <Reveal>
        <div className="glass-strong glow-border rounded-[2rem] p-5 sm:p-8 relative overflow-hidden">
          <div
            aria-hidden
            className="pointer-events-none absolute -top-20 right-0 h-48 w-64 rounded-full bg-rosegold/15 blur-[90px]"
          />

          <div className="relative flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-[0.7rem] uppercase tracking-[0.26em] text-rosegold">
                {payload.kind === "table_reservation"
                  ? "Table Reservation Payment"
                  : payload.kind === "experience"
                    ? "Experience Reservation Payment"
                    : "Date Invitation Reservation Payment"}
              </p>
              <h1 className="font-display text-2xl sm:text-3xl text-ivory mt-1.5 leading-tight">
                Complete Payment to Confirm
              </h1>
            </div>
            <Badge tone={paymentStatusTone(paymentStatus)}>
              {formatPaymentStatusLabel(paymentStatus)}
            </Badge>
          </div>

          <p className="relative text-sm text-mist mt-2 leading-relaxed">
            Once your payment is verified, your Datevra reservation is confirmed automatically and a confirmation email is sent immediately.
          </p>

          <HeartDivider className="my-5" />

          {/* Reservation Summary */}
          <div className="relative rounded-2xl bg-black/30 border border-white/10 p-4 sm:p-5 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <p className="text-[0.65rem] uppercase tracking-[0.2em] text-mist">
                  Experience / Booking
                </p>
                <p className="font-display text-xl text-ivory mt-0.5 break-words">
                  {payload.title}
                </p>
              </div>
              <div className="text-right shrink-0">
                <p className="text-[0.65rem] uppercase tracking-[0.2em] text-mist">
                  Total Payable
                </p>
                <p className="font-display text-2xl text-champagne font-semibold tabular-nums">
                  ₹{payload.amountInr.toLocaleString("en-IN")}
                </p>
              </div>
            </div>

            <div className="pt-3 border-t border-white/10 space-y-2 text-sm text-ivory-dim">
              <p className="flex items-start gap-2">
                <MapPin size={15} className="text-rosegold shrink-0 mt-0.5" />
                <span className="break-words">
                  {payload.venue}
                  {payload.city && !payload.venue.toLowerCase().includes(payload.city.toLowerCase())
                    ? `, ${payload.city}`
                    : ""}
                </span>
              </p>
              <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
                <span className="inline-flex items-center gap-1.5">
                  <Calendar size={14} className="text-champagne shrink-0" />
                  {payload.date}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Clock size={14} className="text-champagne shrink-0" />
                  {payload.time}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Users size={14} className="text-rosegold shrink-0" />
                  {payload.partnerName
                    ? `${payload.participants} participants (with ${payload.partnerName})`
                    : payload.participants === 1
                      ? "1 participant (Solo)"
                      : `${payload.participants} participants`}
                </span>
              </div>
              <p className="flex items-center gap-2 text-xs text-mist pt-1">
                <Mail size={13} className="text-champagne/80 shrink-0" />
                <span className="break-all">
                  Confirmation email: <strong className="text-ivory">{payload.contactEmail}</strong>
                </span>
              </p>
              {payload.note && (
                <p className="text-xs text-ivory-dim/80 italic bg-white/[0.03] border border-white/5 rounded-xl px-3 py-2 break-words">
                  Special requests: &ldquo;{payload.note}&rdquo;
                </p>
              )}
            </div>
          </div>

          {/* Error / Failed Payment Banner */}
          {errorMsg && (
            <div
              role="alert"
              className="mt-5 rounded-2xl bg-rose-500/10 border border-rose-400/40 p-4 flex items-start gap-3 text-sm text-rose-200"
            >
              <AlertCircle size={18} className="text-rose-300 shrink-0 mt-0.5" />
              <div className="space-y-1 min-w-0">
                <p className="font-medium text-ivory">Payment not completed</p>
                <p className="text-xs text-rose-200/90 leading-relaxed">{errorMsg}</p>
              </div>
            </div>
          )}

          {/* Security & Instant Confirmation Note */}
          <div className="mt-5 rounded-2xl bg-white/[0.03] border border-white/10 p-3.5 flex items-start gap-3 text-xs text-mist">
            <ShieldCheck size={16} className="text-champagne shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              Secured by Razorpay. Your reservation is confirmed only after server-side signature verification — never prematurely. If payment fails, your details stay preserved so you can retry without duplicates.
            </p>
          </div>

          {/* Primary Pay / Retry Button */}
          <div className="mt-6 space-y-3">
            <button
              type="button"
              disabled={busy}
              onClick={handlePayNow}
              className="btn-gold w-full rounded-full px-6 py-3.5 min-h-[50px] text-sm sm:text-base font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60 touch-manipulation"
            >
              {paymentStatus === "failed" ? (
                <>
                  <RefreshCw size={16} className={busy ? "animate-spin" : ""} />
                  {busy
                    ? "Verifying Payment…"
                    : `Retry Payment · ₹${payload.amountInr.toLocaleString("en-IN")}`}
                </>
              ) : (
                <>
                  <CreditCard size={17} />
                  {busy
                    ? "Processing & Verifying…"
                    : `Pay ₹${payload.amountInr.toLocaleString("en-IN")} & Confirm Reservation`}
                </>
              )}
            </button>

            {db.mode === "demo" && paymentStatus !== "failed" && (
              <button
                type="button"
                disabled={busy}
                onClick={handleSimulateFailure}
                className="btn-ghost w-full rounded-full px-5 py-2.5 min-h-[42px] text-xs text-mist hover:text-rosegold disabled:opacity-50"
              >
                Simulate Failed Payment (Preview Test)
              </button>
            )}
          </div>
        </div>
      </Reveal>
    </div>
  );
}
