import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {ArrowLeft, ShieldCheck, Upload, AlertCircle, CheckCircle2} from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { useBackend } from "../../lib/data";
import { PLANS } from "../../data/seed";
import { formatInrPaise, getMembershipPriceBreakdown } from "../../lib/membershipPricing";
import { UpiQrCode } from "../../components/UpiQrCode";
import { UpiAppLaunchers } from "../../components/UpiAppLaunchers";
import { DATEVRA_UPI_PAYEE_NAME, DATEVRA_UPI_BANK, ALLOWED_SCREENSHOT_MIME_TYPES, MAX_SCREENSHOT_BYTES, resolveDirectUpiIntentUri, validateAndNormalizeUtr } from "../../lib/upiDirect";
import type { CreateDirectUpiOrderResult } from "../../lib/types";

export default function MembershipCheckout() {
  const { user } = useAuth();
  const db = useBackend();
  const location = useLocation();
  const navigate = useNavigate();
  const planId = (location.state as { planId?: string } | null)?.planId;
  const plan = PLANS.find((p) => p.id === planId);
  const [order, setOrder] = useState<CreateDirectUpiOrderResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [utr, setUtr] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [paidAt, setPaidAt] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState("");
  const [passCode, setPassCode] = useState("");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!user || !plan) return;
    let cancelled = false;
    setLoading(true);
    db.createDirectUpiMembershipOrder(user.id, plan.id)
      .then((result) => { if (!cancelled) setOrder(result); })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : "Could not create payment order."); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [user?.id, plan?.id, db]);

  useEffect(() => {
    if (!user || !order) return;
    let cancelled = false;
    const refreshPaymentStatus = async () => {
      try {
        const status = await db.getDirectUpiPaymentStatus({ paymentId: order.paymentId }, user.id);
        if (!cancelled && status.status === "verified" && status.membershipPassCode) {
          setPassCode(status.membershipPassCode);
          setMessage("Payment verified. Your membership pass is ready to redeem.");
        }
      } catch {
        // Keep polling until the verified membership pass is available.
      }
    };
    const unsubscribe = db.subscribe("payments", () => { void refreshPaymentStatus(); });
    void refreshPaymentStatus();
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [db, order?.paymentId, user?.id]);

  if (!user) return null;
  if (!plan) return <div className="max-w-3xl mx-auto p-6 text-ivory">Choose a membership plan first. <button className="underline" onClick={() => navigate("/membership")}>Back to membership</button></div>;

  const basePaise = order?.baseAmountPaise ?? getMembershipPriceBreakdown(plan.price).basePaise;
  const gstPaise = order?.gstAmountPaise ?? getMembershipPriceBreakdown(plan.price).gstPaise;
  const totalPaise = order?.amountPaise ?? basePaise + gstPaise;
  const upiUri = resolveDirectUpiIntentUri({
    intentUri: order?.upiIntentUri,
    amountPaise: totalPaise,
    orderRef: order?.datevraOrderId,
    note: `Datevra ${plan.name}`,
  });

  const submitProof = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(""); setMessage("");
    if (!order) return;
    const checkedUtr = validateAndNormalizeUtr(utr);
    if (!checkedUtr.valid) { setError(checkedUtr.error ?? "Enter a valid UPI reference number."); return; }
    if (!file) { setError("Upload your UPI payment screenshot."); return; }
    if (!confirmed) { setError("Confirm that you completed the UPI transfer."); return; }
    setSubmitting(true);
    try {
      const result = await db.submitUpiPaymentProof({ paymentId: order.paymentId, datevraOrderId: order.datevraOrderId, utr: checkedUtr.normalized, confirmedPaid: true, paidAt: paidAt ? new Date(paidAt).toISOString() : null, file }, user.id);
      setFile(null); setUtr(""); setPaidAt(""); setConfirmed(false);
      if (result.passCode) setPassCode(result.passCode);
      setMessage(result.passCode ? "Payment verified. Your one-time membership pass is ready." : "Payment proof submitted. Verification is in progress.");
    } catch (err) { setError(err instanceof Error ? err.message : "Could not submit payment proof."); }
    finally { setSubmitting(false); }
  };

  return <main className="max-w-4xl mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-6">
    <button onClick={() => navigate("/membership")} className="inline-flex items-center gap-2 text-sm text-mist hover:text-champagne"><ArrowLeft size={16}/>Back to membership</button>
    <header><p className="text-xs uppercase tracking-[.25em] text-rosegold">Secure UPI checkout</p><h1 className="font-display text-3xl sm:text-4xl text-gradient-dream mt-2">Complete your {plan.name} membership</h1><p className="text-sm text-mist mt-2">Review your bill before paying.</p></header>
    <section className="glass-strong rounded-3xl p-5 sm:p-7 space-y-3">
      <div className="flex justify-between gap-3 text-sm"><span className="text-mist">{plan.name} · monthly plan</span><span className="text-ivory">{formatInrPaise(basePaise)}</span></div>
      <div className="flex justify-between gap-3 text-sm"><span className="text-mist">GST (18%)</span><span className="text-ivory">{formatInrPaise(gstPaise)}</span></div>
      <div className="border-t border-white/10 pt-4 flex justify-between items-center gap-3"><span className="text-ivory font-semibold">Total payable</span><span className="font-display text-3xl text-gradient-gold">{formatInrPaise(totalPaise)}</span></div>
    </section>
    {loading && !order && (
      <section className="glass rounded-3xl p-5 sm:p-6 space-y-4">
        <p className="text-sm text-mist text-center">Preparing your exact UPI payment…</p>
        <UpiAppLaunchers amountPaise={totalPaise} note={`Datevra ${plan.name}`} isLoading />
      </section>
    )}
    {error && <p role="alert" className="text-sm text-rose-300 flex gap-2"><AlertCircle size={17}/>{error}</p>}
    {order && <section className="grid md:grid-cols-2 gap-5">
      <div className="glass rounded-3xl p-5 flex flex-col items-center gap-3 min-w-0">
        {upiUri ? <UpiQrCode intentUri={upiUri} downloadFileName={`datevra-${plan.id}-${order.datevraOrderId}.png`} size={250}/> : <p className="text-sm text-mist">UPI QR is unavailable for this order. Use the payment apps below.</p>}
        <p className="text-xs text-mist text-center">Scan using any supported UPI app. Confirm the amount before paying.</p>
        <UpiAppLaunchers intentUri={order.upiIntentUri} amountPaise={totalPaise} orderRef={order.datevraOrderId} note={`Datevra ${plan.name}`}/>
        <div className="w-full text-xs space-y-2 border-t border-white/10 pt-3"><p className="flex justify-between gap-2"><span className="text-mist">Payee</span><b className="text-ivory">{order.payeeName ?? DATEVRA_UPI_PAYEE_NAME}</b></p><p className="flex justify-between gap-2"><span className="text-mist">Bank</span><b className="text-ivory">{order.bankName ?? DATEVRA_UPI_BANK}</b></p><p className="flex justify-between gap-2"><span className="text-mist">Order reference</span><b className="text-ivory font-mono break-all">{order.datevraOrderId}</b></p></div>
      </div>
      <form onSubmit={submitProof} className="glass rounded-3xl p-5 space-y-4">
        <div className="flex items-center gap-2"><ShieldCheck className="text-champagne"/><h2 className="font-display text-xl text-ivory">Submit payment proof</h2></div>
        <label className="block text-sm text-ivory-dim">UPI UTR / reference number<input required value={utr} onChange={e=>setUtr(e.target.value)} className="mt-1 w-full input-lux rounded-xl px-3 py-3" maxLength={32}/></label>
        <label className="block text-sm text-ivory-dim">Payment date and time<input required type="datetime-local" value={paidAt} onChange={e=>setPaidAt(e.target.value)} className="mt-1 w-full input-lux rounded-xl px-3 py-3"/></label>
        <label className="block text-sm text-ivory-dim">Payment screenshot<input type="file" accept={ALLOWED_SCREENSHOT_MIME_TYPES.join(",")} onChange={e=>{const f=e.target.files?.[0]??null;if(f&&(!ALLOWED_SCREENSHOT_MIME_TYPES.includes(f.type as typeof ALLOWED_SCREENSHOT_MIME_TYPES[number])||f.size>MAX_SCREENSHOT_BYTES)){setError("Use a PNG, JPEG or WebP screenshot under 5 MB.");setFile(null);return;}setFile(f);}} className="mt-1 block w-full text-xs text-mist"/></label>
        <label className="flex gap-2 text-xs text-mist"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>I confirm that I have completed this UPI transfer.</label>
        <button disabled={submitting||!file||!utr.trim()||!confirmed} className="w-full btn-gold rounded-full py-3 font-semibold disabled:opacity-50"><Upload size={16} className="inline mr-2"/>{submitting?"Submitting…":"Submit payment proof"}</button>
        {message&&<p className="text-sm text-emerald-300 flex gap-2"><CheckCircle2 size={17}/>{message}</p>}
        {passCode && <div className="rounded-2xl border border-champagne/30 bg-champagne/5 p-4 space-y-3"><p className="text-sm text-ivory font-semibold">Your membership passcode</p><p className="font-mono text-lg sm:text-xl tracking-wider text-champagne break-all">{passCode}</p><button type="button" onClick={async()=>{await navigator.clipboard.writeText(passCode);setCopied(true);}} className="btn-gold rounded-full px-5 py-2 text-sm font-semibold">{copied ? "Copied" : "Copy passcode"}</button><p className="text-xs text-mist">Redeem this code in Membership to start your plan. It can be redeemed once and has no expiry date.</p></div>}
        <p className="text-xs text-mist">Your membership starts when you redeem the passcode. Keep the code safe until then.</p>
      </form>
    </section>}
  </main>;
}
