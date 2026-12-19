import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Download } from "lucide-react";
import { sanitizeUpiIntentUri } from "../lib/upiDirect";

export interface UpiQrCodeProps {
  /** Exact `upi://pay?...` intent URI for this specific order & payable amount. */
  intentUri: string;
  /** File name used when the user clicks Download QR. */
  downloadFileName?: string;
  /** Pixel width of generated QR PNG (rendered responsively). */
  size?: number;
}

/**
 * Generates a scannable UPI QR code locally in the browser using `qrcode`
 * directly from the validated `upi://pay` intent URI. Zero third-party QR APIs.
 */
export function UpiQrCode({
  intentUri,
  downloadFileName = "datevra-upi-payment-qr.png",
  size = 260,
}: UpiQrCodeProps) {
  const safeUri = sanitizeUpiIntentUri(intentUri);
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!safeUri) {
      setDataUrl(null);
      setError("Invalid UPI payment URI.");
      return;
    }
    setError(null);
    QRCode.toDataURL(safeUri, {
      errorCorrectionLevel: "H",
      margin: 2,
      width: size,
      color: {
        dark: "#140D11",
        light: "#FFFFFF",
      },
    })
      .then((url) => {
        if (!cancelled) setDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setError("Could not generate QR code.");
      });
    return () => {
      cancelled = true;
    };
  }, [safeUri, size]);

  const handleDownload = () => {
    if (!dataUrl) return;
    const link = document.createElement("a");
    link.href = dataUrl;
    link.download = downloadFileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="flex flex-col items-center gap-3">
      <div className="rounded-2xl bg-white p-3 shadow-lg ring-1 ring-champagne/30">
        {dataUrl ? (
          <img
            src={dataUrl}
            alt="Scan to pay exact amount with UPI"
            width={size}
            height={size}
            className="w-52 h-52 sm:w-56 sm:h-56 object-contain block"
          />
        ) : (
          <div className="w-52 h-52 sm:w-56 sm:h-56 flex items-center justify-center text-xs text-neutral-600 text-center px-4">
            {error ?? "Generating QR…"}
          </div>
        )}
      </div>

      <button
        type="button"
        disabled={!dataUrl}
        onClick={handleDownload}
        className="btn-ghost rounded-full px-4 py-2 min-h-[38px] text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
      >
        <Download className="w-3.5 h-3.5" />
        <span>Download QR</span>
      </button>
    </div>
  );
}
