import { useState } from "react";
import { ExternalLink, Copy, Check } from "lucide-react";

/** Opens the same merchant/order/amount in the UPI app selected by the customer. */
export function UpiAppLaunchers({ intentUri }: { intentUri: string }) {
  const [copied, setCopied] = useState(false);
  const apps = [
    { name: "Google Pay", scheme: "gpay://upi/pay" },
    { name: "PhonePe", scheme: "phonepe://pay" },
    { name: "Paytm", scheme: "paytmmp://upi/pay" },
    { name: "Navi", scheme: "navi://upi/pay" },
    { name: "BHIM", scheme: "bhim://upi/pay" },
    { name: "Amazon Pay", scheme: "amazonpay://upi/pay" },
    { name: "CRED", scheme: "credpay://upi/pay" },
    { name: "super.money", scheme: "super://pay" },
  ];
  const query = intentUri.slice("upi://pay".length);
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const openApp = (scheme: string) => {
    // Keep navigation synchronous in the tap handler so Safari permits app switching.
    window.location.href = scheme + query;
  };
  const copyVpa = async () => {
    const vpa = new URLSearchParams(intentUri.split("?")[1] ?? "").get("pa") ?? "";
    try {
      await navigator.clipboard.writeText(vpa);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="w-full space-y-3">
      <p className="text-xs text-mist text-center">
        {isIOS
          ? "On iPhone, tap your installed UPI app below. The amount and Datevra details stay pre-filled."
          : "Choose any UPI app. The amount and Datevra payment details stay pre-filled."}
      </p>
      <div className="grid grid-cols-2 gap-2">
        {apps.map((app) => (
          <button key={app.name} type="button" onClick={() => openApp(app.scheme)}
            className="btn-ghost rounded-xl px-3 py-3 min-h-11 text-sm inline-flex items-center justify-center gap-2">
            {app.name}<ExternalLink size={14}/>
          </button>
        ))}
      </div>
      {!isIOS && (
        <a href={intentUri} className="w-full btn-gold rounded-full px-5 py-3 text-sm inline-flex items-center justify-center gap-2">
          Pay with any UPI app<ExternalLink size={15}/>
        </a>
      )}
      {isIOS && <p className="text-xs text-mist text-center">If an app does not open, use the QR code with another device or copy the UPI ID below.</p>}
      <button type="button" onClick={copyVpa} className="w-full text-xs text-champagne underline inline-flex justify-center items-center gap-2">
        {copied ? <Check size={14}/> : <Copy size={14}/>}
        {copied ? "UPI ID copied" : "Copy UPI ID"}
      </button>
    </div>
  );
}
