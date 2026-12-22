import { useEffect, useState } from "react";
import QRCode from "qrcode";

export function MembershipPassQrCode({ passCode }: { passCode: string }) {
  const [dataUrl, setDataUrl] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const clean = passCode.trim();
    if (!clean) {
      setDataUrl(null);
      return;
    }
    QRCode.toDataURL(clean, {
      errorCorrectionLevel: "M",
      margin: 2,
      width: 220,
      color: { dark: "#140D11", light: "#FFFFFF" },
    }).then((url) => {
      if (!cancelled) setDataUrl(url);
    }).catch(() => {
      if (!cancelled) setDataUrl(null);
    });
    return () => { cancelled = true; };
  }, [passCode]);

  if (!dataUrl) return null;

  return (
    <div className="flex flex-col items-center gap-1.5 rounded-xl bg-white p-2 w-fit">
      <img src={dataUrl} alt="QR code for your Datevra membership passcode" width={148} height={148} className="block h-36 w-36 object-contain" />
      <span className="text-[10px] font-semibold tracking-wide text-[#140D11]">SCAN MEMBERSHIP PASS</span>
    </div>
  );
}
