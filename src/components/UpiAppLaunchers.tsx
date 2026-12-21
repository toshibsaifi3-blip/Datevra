import { ExternalLink } from "lucide-react";
import { resolveDirectUpiIntentUri, sanitizeUpiIntentUri } from "../lib/upiDirect";

export interface UpiAppLaunchersProps {
  intentUri?: string | null;
  amountPaise?: number | null;
  orderRef?: string | null;
  note?: string | null;
  isLoading?: boolean;
}

const IOS_UPI_APPS = [
  { name: "Google Pay", scheme: "gpay://upi/pay" },
  { name: "PhonePe", scheme: "phonepe://upi/pay" },
  { name: "Paytm", scheme: "paytm://upi/pay" },
  { name: "Navi", scheme: "navi://upi/pay" },
  { name: "BHIM", scheme: "bhim://upi/pay" },
  { name: "Amazon Pay", scheme: "amazonpay://upi/pay" },
  { name: "CRED", scheme: "credpay://upi/pay" },
  { name: "super.money", scheme: "super://pay" },
] as const;

const ANDROID_UPI_APPS = [
  { name: "Google Pay", scheme: "tez://upi/pay" },
  { name: "PhonePe", scheme: "phonepe://pay" },
  { name: "Paytm", scheme: "paytmmp://pay" },
  { name: "Navi", scheme: "navi://pay" },
  { name: "BHIM", scheme: "bhim://upi/pay" },
  { name: "Amazon Pay", scheme: "amazonpay://upi/pay" },
  { name: "CRED", scheme: "credpay://upi/pay" },
  { name: "super.money", scheme: "super://pay" },
] as const;

function detectIOS(): boolean {
  if (typeof navigator === "undefined") return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

/**
 * Renders all 8 supported UPI app buttons visibly in every checkout payment state.
 * Falls back safely to reconstructing the URI from the authoritative order amount in paise
 * and order reference when a server-generated `intentUri` is missing or malformed.
 */
export function UpiAppLaunchers({
  intentUri,
  amountPaise,
  orderRef,
  note,
  isLoading = false,
}: UpiAppLaunchersProps) {
  const effectiveUri =
    sanitizeUpiIntentUri(intentUri) ??
    resolveDirectUpiIntentUri({
      intentUri,
      amountPaise,
      orderRef,
      note,
    });
  const queryIndex = effectiveUri ? effectiveUri.indexOf("?") : -1;
  const query = effectiveUri && queryIndex >= 0 ? effectiveUri.slice(queryIndex) : "";
  const isIOS = detectIOS();
  const apps = isIOS ? IOS_UPI_APPS : ANDROID_UPI_APPS;
  const canLaunch = Boolean(effectiveUri && query) && !isLoading;

  const openApp = (scheme: string) => {
    if (!canLaunch) return;
    // Keep navigation synchronous inside the tap handler so mobile Safari allows app switching.
    window.location.href = scheme + query;
  };

  return (
    <section
      aria-label="Choose a UPI payment app"
      data-testid="upi-app-launchers"
      className="w-full space-y-3"
    >
      <p className="text-xs font-medium text-mist text-center">
        {!canLaunch
          ? "Preparing your exact order payment link…"
          : isIOS
            ? "On iPhone, tap your installed UPI app below. The amount and Datevra details stay pre-filled."
            : "Choose any UPI app. The amount and Datevra payment details stay pre-filled."}
      </p>
      {!isIOS && effectiveUri && !isLoading && (
        <a
          href={effectiveUri}
          className="w-full btn-gold rounded-full px-5 py-3 min-h-[48px] text-sm font-semibold inline-flex items-center justify-center gap-2"
        >
          <span>Pay with any UPI app</span>
          <ExternalLink size={15} aria-hidden />
        </a>
      )}
      <div className="grid grid-cols-2 gap-2.5 w-full">
        {apps.map((app) => (
          <button
            key={app.name}
            type="button"
            disabled={!canLaunch}
            aria-disabled={!canLaunch}
            onClick={() => openApp(app.scheme)}
            className="btn-ghost rounded-xl px-3 py-3 min-h-[48px] w-full min-w-0 text-sm font-semibold text-ivory border border-white/20 inline-flex items-center justify-center gap-1.5 text-center leading-tight disabled:opacity-60 disabled:cursor-wait"
          >
            <span className="truncate">{app.name}</span>
            <ExternalLink size={14} className="shrink-0" aria-hidden />
          </button>
        ))}
      </div>
      {isIOS && (
        <p className="text-xs text-mist text-center">
          If an app does not open, scan the QR code above with another device.
        </p>
      )}
    </section>
  );
}
