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

const APP_ICON_MARKS: Record<string, string> = {
  "Google Pay": "G",
  PhonePe: "P",
  Paytm: "pay",
  Navi: "N",
  BHIM: "B",
  "Amazon Pay": "a",
  CRED: "C",
  "super.money": "S",
};

const APP_ICON_STYLES: Record<string, string> = {
  "Google Pay": "bg-white text-[#4285F4]",
  PhonePe: "bg-[#5F259F] text-white",
  Paytm: "bg-[#00BAF2] text-white",
  Navi: "bg-[#5542C8] text-white",
  BHIM: "bg-[#F58220] text-white",
  "Amazon Pay": "bg-[#232F3E] text-white",
  CRED: "bg-black text-white border border-white/40",
  "super.money": "bg-[#00A7C4] text-white",
};

const ANDROID_UPI_APPS = [
  { name: "Google Pay", packageName: "com.google.android.apps.nbu.paisa.user" },
  { name: "PhonePe", packageName: "com.phonepe.app" },
  { name: "Paytm", packageName: "net.one97.paytm" },
  { name: "Navi", packageName: "com.naviapp" },
  { name: "BHIM", packageName: "in.org.npci.upiapp" },
  { name: "Amazon Pay", packageName: "in.amazon.mShop.android.shopping" },
  { name: "CRED", packageName: "com.dreamplug.androidapp" },
  { name: "super.money", packageName: "in.super.money" },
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
  const isAndroid = typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);
  const apps = isIOS ? IOS_UPI_APPS : ANDROID_UPI_APPS;
  const canLaunch = Boolean(effectiveUri && query) && !isLoading;

  const openApp = (app: (typeof ANDROID_UPI_APPS)[number] | (typeof IOS_UPI_APPS)[number]) => {
    if (!canLaunch || !effectiveUri) return;
    // Android Chrome supports package-targeted intent URLs. This avoids app-specific
    // non-standard schemes that frequently fail to resolve from mobile browsers.
    if (isAndroid && "packageName" in app) {
      const intentUrl = `intent://pay${query}#Intent;scheme=upi;package=${app.packageName};end`;
      window.location.href = intentUrl;
      return;
    }
    // iOS uses each installed app's registered UPI URL scheme.
    if ("scheme" in app) window.location.href = app.scheme + query;
    else window.location.href = effectiveUri;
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
            : "Choose your installed UPI app. Android opens the selected app directly when supported; otherwise use the universal UPI option."}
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
            onClick={() => openApp(app)}
            className="btn-ghost rounded-xl px-3 py-3 min-h-[48px] w-full min-w-0 text-sm font-semibold text-ivory border border-white/20 inline-flex items-center justify-center gap-1.5 text-center leading-tight disabled:opacity-60 disabled:cursor-wait"
          >
            <span
              aria-hidden="true"
              className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-[0.62rem] font-extrabold leading-none ${APP_ICON_STYLES[app.name] ?? "bg-white/15 text-ivory"}`}
            >
              {APP_ICON_MARKS[app.name] ?? app.name.slice(0, 1)}
            </span>
            <span className="truncate">{app.name}</span>
            <ExternalLink size={14} className="shrink-0" aria-hidden />
          </button>
        ))}
      </div>
      <p className="text-xs text-mist text-center">
        If a selected app is not installed or cannot open, use “Pay with any UPI app” or scan the QR code.
      </p>
    </section>
  );
}
