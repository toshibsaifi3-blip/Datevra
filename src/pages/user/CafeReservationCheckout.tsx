import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {ArrowLeft, CheckCircle2, ShieldCheck, Upload} from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { useBackend } from "../../lib/data";
import { getSupabase } from "../../lib/supabase";
import { UpiQrCode } from "../../components/UpiQrCode";
import { UpiAppLaunchers } from "../../components/UpiAppLaunchers";
import {
  DATEVRA_UPI_BANK, DATEVRA_UPI_PAYEE_NAME,
  ALLOWED_SCREENSHOT_MIME_TYPES, MAX_SCREENSHOT_BYTES,
  resolveDirectUpiIntentUri, validateAndNormalizeUtr,
} from "../../lib/upiDirect";

type CafeOrder = {
  paymentId: string; datevraOrderId: string; amount: number; amountPaise: number;
  upiIntentUri?: string | null; upiId?: string; payeeName?: string; bankName?: string;
};
type CafeRecord = { id: string; name: string; city?: string; address?: string; reservationFee?: number };
type Confirmation = { booking_id?: string; confirmation_message?: string; reservation_status?: string; date?: string; time?: string; guest_count?: number };

function todayLocal() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
function formatInr(value: number) {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(value);
}

export default function CafeReservationCheckout() {
  const { user } = useAuth();
  const db = useBackend();
  const location = useLocation();
  const navigate = useNavigate();
  const cafeId = (location.state as { cafeId?: string } | null)?.cafeId ?? new URLSearchParams(location.search).get("cafeId") ?? "";
  const [cafe, setCafe] = useState<CafeRecord | null>(null);
  const [date, setDate] = useState(todayLocal());
  const [time, setTime] = useState("7:30 PM");
  const [guests, setGuests] = useState(2);
  const [contactName, setContactName] = useState(user?.firstName ?? "");
  const [contactEmail, setContactEmail] = useState(user?.email ?? "");
  const [note, setNote] = useState("");
  const [order, setOrder] = useState<CafeOrder | null>(null);
  const [utr, setUtr] = useState("");
  const [paidAt, setPaidAt] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [confirmedPaid, setConfirmedPaid] = useState(false);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);

  useEffect(() => {
    if (!cafeId) return;
    let cancelled = false;
    db.getCafe(cafeId).then((value) => {
      if (!cancelled && value) setCafe(value as CafeRecord);
    }).catch((err) => {
      if (!cancelled) setError(err instanceof Error ? err.message : "Could not load this café.");
    });
    return () => { cancelled = true; };
  }, [cafeId, db]);

  useEffect(() => {
    if (user?.firstName && !contactName) setContactName(user.firstName);
    if (user?.email && !contactEmail) setContactEmail(user.email);
  }, [user?.id]);

  const resolvedOrderPaise = order
    ? Number.isSafeInteger(Number(order.amountPaise)) && Number(order.amountPaise) > 0
      ? Number(order.amountPaise)
      : Math.round(Number(order.amount) * 100)
    : null;
  const upiUri = useMemo(
    () =>
      order
        ? resolveDirectUpiIntentUri({
            intentUri: order.upiIntentUri,
            amountPaise: resolvedOrderPaise,
            orderRef: order.datevraOrderId,
            note: "Datevra Cafe Reservation",
          })
        : null,
    [order, resolvedOrderPaise],
  );

  const createOrder = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    if (!user || !cafe) return;
    if (date < todayLocal()) { setError("Choose today or a future date."); return; }
    const client = getSupabase();
    if (!client) { setError("Secure payment is unavailable. Please try again later."); return; }
    setLoading(true);
    try {
      const { data, error: invokeError } = await client.functions.invoke("cafe-upi-create-order", {
        body: { cafeId, reservationDate: date, preferredTime: time, guestCount: guests, contactName, contactEmail, note },
      });
      if (invokeError) {
        let message = invokeError.message || "Could not prepare payment.";
        try {
          const ctx = (invokeError as { context?: Response }).context;
          if (ctx && typeof ctx.json === "function") {
            const body = (await ctx.clone().json()) as { message?: unknown };
            if (typeof body?.message === "string" && body.message.trim()) message = body.message.trim();
          }
        } catch {
          // Keep fallback message when body is not JSON.
        }
        throw new Error(message);
      }
      const serverPaise = Number(data?.amountPaise ?? 0);
      const serverAmount = Number(data?.amount ?? 0);
      const resolvedPaise =
        Number.isSafeInteger(serverPaise) && serverPaise > 0
          ? serverPaise
          : Number.isFinite(serverAmount) && serverAmount > 0
            ? Math.round(serverAmount * 100)
            : 0;
      if (!data?.paymentId || !data?.datevraOrderId || resolvedPaise <= 0) {
        throw new Error(data?.message || "Could not prepare the UPI payment.");
      }
      setOrder({
        ...(data as CafeOrder),
        amountPaise: resolvedPaise,
        amount: resolvedPaise / 100,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the reservation order.");
    } finally { setLoading(false); }
  };

  const submitProof = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    if (!order || !file || !paidAt || !confirmedPaid) return;
    const checked = validateAndNormalizeUtr(utr);
    if (!checked.valid) { setError(checked.error ?? "Enter a valid UTR."); return; }
    const client = getSupabase();
    if (!client) { setError("Secure payment verification is unavailable."); return; }
    setSubmitting(true);
    try {
      const form = new FormData();
      form.set("paymentId", order.paymentId);
      form.set("datevraOrderId", order.datevraOrderId);
      form.set("utr", checked.normalized);
      form.set("paidAt", new Date(paidAt).toISOString());
      form.set("confirmedPaid", "true");
      form.set("screenshot", file);
      const { data, error: invokeError } = await client.functions.invoke("upi-submit-proof", { body: form });
      if (invokeError) {
        let message = invokeError.message || "Could not verify the payment proof.";
        try {
          const ctx = (invokeError as { context?: Response }).context;
          if (ctx && typeof ctx.json === "function") {
            const body = (await ctx.clone().json()) as { message?: unknown };
            if (typeof body?.message === "string" && body.message.trim()) message = body.message.trim();
          }
        } catch {
          // Keep fallback message when body is not JSON.
        }
        throw new Error(message);
      }
      if (data?.reservation_status !== "CONFIRMED" || !data?.booking_id) {
        throw new Error(data?.message || "Payment proof was not accepted. Please check the UTR, date and screenshot.");
      }
      setConfirmation(data as Confirmation);
      setFile(null);
      setUtr("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not submit payment proof.");
    } finally { setSubmitting(false); }
  };

  if (!user) return null;
  if (!cafeId) return <main className="max-w-3xl mx-auto p-6 text-ivory">Choose a café first. <button onClick={() => navigate("/experiences")} className="underline">Back to cafés</button></main>;

  return <main className="max-w-4xl mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-6">
    <button onClick={() => navigate("/experiences")} className="inline-flex items-center gap-2 text-sm text-mist hover:text-champagne"><ArrowLeft size={16}/>Back to cafés</button>
    <header>
      <p className="text-xs uppercase tracking-[.25em] text-rosegold">Direct UPI table reservation</p>
      <h1 className="font-display text-3xl sm:text-4xl text-gradient-dream mt-2">Reserve {cafe?.name ?? "your café table"}</h1>
      <p className="text-sm text-mist mt-2">Choose your date and time, pay the exact reservation fee, and submit your UPI receipt for automatic checks.</p>
    </header>

    {confirmation ? <section className="glass-strong rounded-3xl p-8 text-center space-y-4">
      <CheckCircle2 size={54} className="mx-auto text-emerald-300"/>
      <h2 className="font-display text-3xl text-ivory">Your table is booked.</h2>
      <p className="text-sm text-mist">{cafe?.name} · {confirmation.date ?? date} · {confirmation.time ?? time} · {confirmation.guest_count ?? guests} guests</p>
      <p className="text-xs text-mist">Booking reference: <span className="font-mono text-champagne">{confirmation.booking_id}</span></p>
      <button onClick={() => navigate("/bookings")} className="btn-gold rounded-full px-6 py-3 text-sm font-semibold">View my bookings</button>
    </section> : <>
      {!order ? <form onSubmit={createOrder} className="glass-strong rounded-3xl p-5 sm:p-7 space-y-4">
        <div className="flex justify-between items-center gap-3"><h2 className="font-display text-xl text-ivory">Reservation details</h2>{cafe && <b className="text-champagne">{formatInr(cafe.reservationFee ?? 499)}</b>}</div>
        {cafe?.address && <p className="text-xs text-mist">{cafe.address}</p>}
        <div className="grid sm:grid-cols-2 gap-4">
          <label className="text-sm text-ivory-dim">Date<input required type="date" min={todayLocal()} value={date} onChange={e=>setDate(e.target.value)} className="mt-1 w-full input-lux rounded-xl px-3 py-3"/></label>
          <label className="text-sm text-ivory-dim">Time<select value={time} onChange={e=>setTime(e.target.value)} className="mt-1 w-full input-lux rounded-xl px-3 py-3">{["12:00 PM","1:00 PM","2:00 PM","6:30 PM","7:30 PM","8:30 PM","9:30 PM"].map(t=><option key={t}>{t}</option>)}</select></label>
          <label className="text-sm text-ivory-dim">Guests<select value={guests} onChange={e=>setGuests(Number(e.target.value))} className="mt-1 w-full input-lux rounded-xl px-3 py-3">{Array.from({length:12},(_,i)=>i+1).map(n=><option key={n} value={n}>{n}</option>)}</select></label>
          <label className="text-sm text-ivory-dim">Name<input required value={contactName} onChange={e=>setContactName(e.target.value)} className="mt-1 w-full input-lux rounded-xl px-3 py-3"/></label>
          <label className="text-sm text-ivory-dim sm:col-span-2">Email<input type="email" value={contactEmail} onChange={e=>setContactEmail(e.target.value)} className="mt-1 w-full input-lux rounded-xl px-3 py-3"/></label>
          <label className="text-sm text-ivory-dim sm:col-span-2">Special requests (optional)<textarea value={note} onChange={e=>setNote(e.target.value)} maxLength={1000} className="mt-1 w-full input-lux rounded-xl px-3 py-3 min-h-20"/></label>
        </div>
        <button disabled={loading||!cafe} className="w-full btn-gold rounded-full py-3 font-semibold disabled:opacity-50">{loading?"Preparing secure UPI order…":"Continue to payment"}</button>
      </form> : <section className="grid md:grid-cols-2 gap-5">
        <div className="glass rounded-3xl p-5 flex flex-col items-center gap-3 min-w-0">
          {upiUri ? <UpiQrCode intentUri={upiUri} downloadFileName={`datevra-cafe-${order.datevraOrderId}.png`} size={250}/> : <p className="text-sm text-mist">UPI QR is unavailable.</p>}
          <p className="text-2xl font-display text-gradient-gold">{formatInr(order.amount)}</p>
          <UpiAppLaunchers intentUri={order.upiIntentUri} amountPaise={resolvedOrderPaise} orderRef={order.datevraOrderId} note="Datevra Cafe Reservation"/>
          <div className="w-full text-xs space-y-2 border-t border-white/10 pt-3">
            <p className="flex justify-between gap-2"><span className="text-mist">Payee</span><b className="text-ivory">{order.payeeName ?? DATEVRA_UPI_PAYEE_NAME}</b></p>
            <p className="flex justify-between gap-2"><span className="text-mist">Bank</span><b className="text-ivory">{order.bankName ?? DATEVRA_UPI_BANK}</b></p>
            <p className="flex justify-between gap-2"><span className="text-mist">Order reference</span><b className="font-mono text-ivory break-all">{order.datevraOrderId}</b></p>
          </div>
        </div>
        <form onSubmit={submitProof} className="glass rounded-3xl p-5 space-y-4">
          <div className="flex items-center gap-2"><ShieldCheck className="text-champagne"/><h2 className="font-display text-xl text-ivory">Verify your payment</h2></div>
          <label className="block text-sm text-ivory-dim">UPI UTR / reference number<input required value={utr} onChange={e=>setUtr(e.target.value)} className="mt-1 w-full input-lux rounded-xl px-3 py-3" maxLength={40}/></label>
          <label className="block text-sm text-ivory-dim">Payment date and time<input required type="datetime-local" value={paidAt} onChange={e=>setPaidAt(e.target.value)} className="mt-1 w-full input-lux rounded-xl px-3 py-3"/></label>
          <label className="block text-sm text-ivory-dim">UPI payment screenshot<input required type="file" accept={ALLOWED_SCREENSHOT_MIME_TYPES.join(",")} onChange={e=>{const f=e.target.files?.[0]??null;if(f&&(!ALLOWED_SCREENSHOT_MIME_TYPES.includes(f.type as typeof ALLOWED_SCREENSHOT_MIME_TYPES[number])||f.size>MAX_SCREENSHOT_BYTES)){setError("Use a PNG, JPEG or WebP screenshot under 5 MB.");setFile(null);return;}setFile(f);}} className="mt-1 block w-full text-xs text-mist"/></label>
          <label className="flex gap-2 text-xs text-mist"><input type="checkbox" checked={confirmedPaid} onChange={e=>setConfirmedPaid(e.target.checked)}/>I confirm I completed this UPI transfer.</label>
          <button disabled={submitting||!file||!utr.trim()||!confirmedPaid||!paidAt} className="w-full btn-gold rounded-full py-3 font-semibold disabled:opacity-50"><Upload size={16} className="inline mr-2"/>{submitting?"Checking receipt…":"Submit payment proof"}</button>
        </form>
      </section>}
    </>}

    {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
  </main>;
}
