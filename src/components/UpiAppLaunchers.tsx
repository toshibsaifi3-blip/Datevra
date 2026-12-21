import { ExternalLink } from "lucide-react";
import {
  DATEVRA_UPI_CURRENCY,
  DATEVRA_UPI_ID,
  DATEVRA_UPI_PAYEE_NAME,
  sanitizeUpiIntentUri,
} from "../lib/upiDirect";

/**
 * Always renders the app choices when an order exists. If the server URI is
 * absent or malformed, rebuild the intent from the server-authoritative
 * amount and order reference using Datevra's fixed VPA.
 */
export function UpiAppLaunchers({
  intentUri,
  amountPaise,
  orderRef,
}: {
  intentUri?: string | null;
  amountPaise: number;
  orderRef: string;
}) {
  const fallbackRef = orderRef.replace(/[^A-Za-z0-9]/g, "").slice(0, 35);
  const fallbackUri =
    Number.isSafeInteger(amountPaise) && amountPaise > 0 && fallbackRef
      ? `upi://pay?${new URLSearchParams({
          pa: DATEVRA_UPI_ID,
          pn: DATEVRA_UPI_PAYEE_NAME,
          tr: fallbackRef,
          am: (amountPaise / 100).toFixed(2),
          cu: DATEVRA_UPI_CURRENCY,
          tn: `Datevra payment ${orderRef}`,
        }).toString()}`
      : null;
  const safeUri = sanitizeUpiIntentUri(intentUri) ?? sanitizeUpiIntentUri(fallbackUri);
  const isIOS =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

  if (!safeUri) {
    return (
      <div role="alert" className="w-full rounded-xl border border-rose-400/30 bg-rose-950/20 p-3 text-sm text-rose-200">
        Payment app links are temporarily unavailable for this order. Refresh checkout to try again.
      </div>
    );
  }

  const query = safeUri.slice("upi://pay".length);
  const apps = isIOS
    ? [
        { name: "Google Pay", scheme: "gpay://upi/pay" },
        { name: "PhonePe", scheme: "phonepe://upi/pay" },
        { name: "Paytm", scheme: "paytm://upi/pay" },
        { name: "Navi", scheme: "navi://upi/pay" },
        { name: "BHIM", scheme: "bhim://upi/pay" },
        { name: "Amazon Pay", scheme: "amazonpay://upi/pay" },
        { name: "CRED", scheme: "credpay://upi/pay" },
        { name: "super.money", scheme: "super://pay" },
      ]
    : [
        { name: "Google Pay", scheme: "tez://upi/pay" },
        { name: "PhonePe", scheme: "phonepe://pay" },
        { name: "Paytm", scheme: "paytmmp://pay" },
        { name: "Navi", scheme: "navi://pay" },
        { name: "BHIM", scheme: "bhim://upi/pay" },
        { name: "Amazon Pay", scheme: "amazonpay://upi/pay" },
        { name: "CRED", scheme: "credpay://upi/pay" },
        { name: "super.money", scheme: "super://pay" },
      ];

  const openApp = (scheme: string) => {
    window.location.href = scheme + query;
  };

  return (
    <section aria-label="Choose a UPI payment app" className="w-full space-y-3">
      <h3 className="text-sm font-semibold text-ivory text-center">Pay using your preferred UPI app</h3>
      {!isIOS && (
        <a
          href={safeUri}
          className="w-full btn-gold rounded-full px-5 py-3 text-sm font-semibold inline-flex items-center justify-center gap-2"
        >
          Pay with any UPI app <ExternalLink size={15} />
        </a>
      )}
      <div className="grid grid-cols-2 sm:grid-cols-2 gap-2">
        {apps.map((app) => (
          <button
            key={app.name}
            type="button"
            onClick={() => openApp(app.scheme)}
            className="btn-ghost rounded-xl px-3 py-3 min-h-12 w-full text-sm font-semibold inline-flex items-center justify-center gap-2"
          >
            {app.name} <ExternalLink size={14} />
          </button>
        ))}
      </div>
      <p className="text-xs text-mist text-center">
        The exact Datevra payee and order amount are pre-filled. Confirm both in your UPI app before paying.
      </p>
    </section>
  );
}
