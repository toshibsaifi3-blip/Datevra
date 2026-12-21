import { ExternalLink } from "lucide-react";
import { sanitizeUpiIntentUri } from "../lib/upiDirect";

/**
 * Launches a UPI app with the same validated payee, amount and reference.
 * App-specific URL paths differ between Android and iOS; Android also gets
 * the standard UPI chooser as the first, prominent option.
 */
export function UpiAppLaunchers({ intentUri }: { intentUri: string }) {
  const safeUri = sanitizeUpiIntentUri(intentUri);
  const isIOS =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

  if (!safeUri) {
    return (
      <div role="alert" className="w-full rounded-xl border border-rose-400/30 bg-rose-950/20 p-3 text-sm text-rose-200">
        The secure UPI payment link is invalid. Refresh checkout to generate a new payment link.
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
    // Direct location assignment must happen synchronously inside the tap.
    window.location.href = scheme + query;
  };

  return (
    <div className="w-full space-y-3">
      {!isIOS && (
        <a
          href={safeUri}
          className="w-full btn-gold rounded-full px-5 py-3 text-sm font-semibold inline-flex items-center justify-center gap-2"
        >
          Pay with any UPI app <ExternalLink size={15} />
        </a>
      )}
      <p className="text-xs text-mist text-center">
        {isIOS
          ? "Choose an installed UPI app. Your Datevra payee and exact amount will be pre-filled."
          : "Or choose a specific UPI app. Your Datevra payee and exact amount will be pre-filled."}
      </p>
      <div className="grid grid-cols-2 gap-2">
        {apps.map((app) => (
          <button
            key={app.name}
            type="button"
            onClick={() => openApp(app.scheme)}
            className="btn-ghost rounded-xl px-3 py-3 min-h-11 text-sm inline-flex items-center justify-center gap-2"
          >
            {app.name} <ExternalLink size={14} />
          </button>
        ))}
      </div>
      {isIOS && (
        <p className="text-xs text-mist text-center">
          If an app does not open, use the QR code with another device or select another installed UPI app.
        </p>
      )}
    </div>
  );
}
