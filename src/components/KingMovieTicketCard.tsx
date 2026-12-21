import { useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import {
  Check,
  Copy,
  Crown,
  Download,
  ExternalLink,
  Heart,
  Mail,
  ShieldCheck,
} from "lucide-react";
import kingPosterAvif from "../assets/images/king_official_poster.avif";
import kingPosterJpg from "../assets/images/king_official_poster.jpg";
import {
  buildTicketQrPayload,
  formatTicketDate,
  formatTicketTime,
  getTicketGreetingFirstName,
  sanitizeExternalTicketUrl,
  type MovieTicketRequestRecord,
} from "../lib/movieTicket";

interface KingMovieTicketCardProps {
  request: MovieTicketRequestRecord;
  /** Optional override matching the surface behind the ticket pass cutouts. */
  notchBgClassName?: string;
}

export function useTicketQrDataUrl(qrToken: string | null | undefined) {
  const qrPayload = useMemo(() => buildTicketQrPayload(qrToken), [qrToken]);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [qrError, setQrError] = useState(false);

  useEffect(() => {
    let active = true;
    setQrError(false);

    if (!qrPayload) {
      setQrDataUrl(null);
      return;
    }

    QRCode.toDataURL(qrPayload, {
      errorCorrectionLevel: "H",
      margin: 1,
      width: 280,
      color: {
        dark: "#1B1016",
        light: "#FFFFFF",
      },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) {
          setQrDataUrl(null);
          setQrError(true);
        }
      });

    return () => {
      active = false;
    };
  }, [qrPayload]);

  return { qrPayload, qrDataUrl, qrError };
}

function formatCompactToken(token: string): string {
  const clean = token.trim().toUpperCase();
  if (clean.length <= 16) return clean;
  return `${clean.slice(0, 9)}…${clean.slice(-6)}`;
}

function formatSeatCountNumber(seatCount: number | null | undefined): string {
  const n = Number(seatCount);
  if (!Number.isFinite(n) || n < 1) return "1";
  return String(Math.min(10, Math.floor(n)));
}

export interface KingMovieTicketFoilPassProps {
  request: MovieTicketRequestRecord;
  qrPayload: string | null;
  qrDataUrl: string | null;
  qrError: boolean;
  notchBgClassName?: string;
}

/**
 * Exact static blush-champagne / rose-gold horizontal ticket pass matching the
 * supplied Ticket Confirmed! reference image: scalloped left/right edge notches,
 * official KING movie poster at 100% opacity without cropping, 2x2 booking grid,
 * vertical dashed perforation divider, and scannable E-Ticket QR stub.
 */
export function KingMovieTicketFoilPass({
  request,
  qrPayload,
  qrDataUrl,
  qrError,
  notchBgClassName = "bg-[#150a13]",
}: KingMovieTicketFoilPassProps) {
  const [artFailed, setArtFailed] = useState(false);

  const movieTitle = request.event_title?.trim() || "KING";
  const seatCountDisplay = formatSeatCountNumber(request.seat_count);
  const formattedDate = request.show_date?.trim()
    ? formatTicketDate(request.show_date)
    : "—";
  const formattedTime = formatTicketTime(request.show_time);
  const venueLabel = request.venue?.trim() || "To be confirmed";
  const ticketRef = request.ticket_reference?.trim() || "Pending";
  const isCheckedIn = Boolean(request.ticket_validated_at);

  return (
    <div className="relative w-full overflow-hidden rounded-[1.15rem] border border-[#f5d5cf]/65 text-[#1b1016] opacity-100 bg-[linear-gradient(118deg,#d7aba3_0%,#f3dad4_24%,#e8c3bd_48%,#f8e5df_72%,#d8ada6_100%)] shadow-[0_18px_40px_-20px_rgba(0,0,0,0.92)]">
      {/* Scalloped left/right edge notches matching the reference ticket */}
      <div
        aria-hidden="true"
        className="pointer-events-none hidden sm:flex flex-col justify-between py-5 absolute inset-y-0 -left-2.5 z-10"
      >
        <span className={`h-5 w-5 rounded-full ${notchBgClassName}`} />
        <span className={`h-5 w-5 rounded-full ${notchBgClassName}`} />
        <span className={`h-5 w-5 rounded-full ${notchBgClassName}`} />
      </div>
      <div
        aria-hidden="true"
        className="pointer-events-none hidden sm:flex flex-col justify-between py-5 absolute inset-y-0 -right-2.5 z-10"
      >
        <span className={`h-5 w-5 rounded-full ${notchBgClassName}`} />
        <span className={`h-5 w-5 rounded-full ${notchBgClassName}`} />
        <span className={`h-5 w-5 rounded-full ${notchBgClassName}`} />
      </div>

      {/* Main ticket body: poster | details | dashed perforation | E-Ticket QR */}
      <div className="relative z-[1] grid grid-cols-1 sm:grid-cols-[clamp(142px,24vw,176px)_minmax(0,1fr)_clamp(132px,20vw,156px)] items-stretch">
        {/* Left: Official KING movie poster (full opacity, object-contain, zero cropping, zero overlays) */}
        <div className="relative p-3.5 sm:py-3.5 sm:pl-5 sm:pr-3 flex items-center justify-center">
          <div className="w-full max-w-[200px] sm:max-w-none aspect-[661/805] overflow-hidden rounded-xl border border-[#1b1016]/25 bg-[#0b0612] flex items-center justify-center">
            {!artFailed ? (
              <picture className="block h-full w-full">
                <source srcSet={kingPosterAvif} type="image/avif" />
                <img
                  src={kingPosterJpg}
                  alt={`${movieTitle} official movie poster`}
                  width={661}
                  height={805}
                  decoding="async"
                  onError={() => setArtFailed(true)}
                  className="h-full w-full object-contain opacity-100 block"
                />
              </picture>
            ) : (
              <div className="h-full w-full flex items-center justify-center bg-[#0b0612] p-3 text-center">
                <p className="font-display text-2xl font-bold tracking-[0.2em] text-[#f9e7e1]">
                  {movieTitle}
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Center: Exact 2x2 booking grid */}
        <div className="px-4 pb-4 sm:py-5 sm:px-4 md:px-5 flex flex-col justify-center gap-4 min-w-0">
          <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1.5 pb-3 border-b border-[#1b1016]/18">
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-[#5d3d43]">Movie</p>
              <p className="text-xl sm:text-[1.4rem] leading-tight font-bold tracking-wide text-[#180d12] break-words">
                {movieTitle}
              </p>
            </div>
            <div className="text-right shrink-0">
              <p className="text-[11px] font-medium text-[#5d3d43]">Seats</p>
              <p className="text-xl sm:text-[1.4rem] leading-tight font-bold text-[#180d12]">
                {seatCountDisplay}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-[#5d3d43]">Date</p>
              <p className="text-xs sm:text-[13px] font-semibold text-[#180d12] leading-snug break-words">
                {formattedDate}
              </p>
              {formattedTime && (
                <p className="text-[11px] font-medium text-[#4f3238] leading-tight mt-0.5">
                  {formattedTime}
                </p>
              )}
            </div>
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-[#5d3d43]">Venue</p>
              <p className="text-xs sm:text-[13px] font-semibold text-[#180d12] leading-snug break-words">
                {venueLabel}
              </p>
            </div>
          </div>
        </div>

        {/* Right stub: Perforation divider + scannable E-Ticket QR */}
        <div className="relative flex flex-col items-center justify-center px-5 py-4 sm:py-4 sm:pl-4 sm:pr-6 border-t-2 sm:border-t-0 sm:border-l-2 border-dashed border-[#4e3138]/40">
          {/* Mobile horizontal perforation seam notches */}
          <span
            aria-hidden="true"
            className={`sm:hidden absolute -top-2.5 -left-2.5 h-5 w-5 rounded-full ${notchBgClassName}`}
          />
          <span
            aria-hidden="true"
            className={`sm:hidden absolute -top-2.5 -right-2.5 h-5 w-5 rounded-full ${notchBgClassName}`}
          />
          {/* Desktop vertical perforation seam notches */}
          <span
            aria-hidden="true"
            className={`hidden sm:block absolute -top-3 -left-3 h-6 w-6 rounded-full ${notchBgClassName}`}
          />
          <span
            aria-hidden="true"
            className={`hidden sm:block absolute -bottom-3 -left-3 h-6 w-6 rounded-full ${notchBgClassName}`}
          />

          {qrPayload && qrDataUrl ? (
            <>
              <div className="relative rounded-xl bg-white p-2 shadow-[0_6px_16px_-10px_rgba(27,16,22,0.5)] ring-1 ring-[#1b1016]/10">
                <img
                  src={qrDataUrl}
                  alt={`Scannable E-Ticket QR code for ${movieTitle} (${ticketRef})`}
                  width={112}
                  height={112}
                  className="h-32 w-32 sm:h-[100px] sm:w-[100px] md:h-[112px] md:w-[112px] object-contain opacity-100 block"
                />
              </div>
              <p className="mt-2 text-xs font-bold tracking-[0.06em] text-[#180d12]">
                E-Ticket
              </p>
              {isCheckedIn && (
                <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-emerald-800/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-900">
                  <ShieldCheck size={11} aria-hidden="true" />
                  Checked In
                </span>
              )}
            </>
          ) : (
            <div className="flex flex-col items-center text-center px-2 py-3 rounded-xl bg-white/60 border border-[#1b1016]/15 w-full">
              <ShieldCheck size={20} className="text-[#5d3d43] mb-1" aria-hidden="true" />
              <p className="text-[11px] font-bold text-[#180d12]">E-Ticket</p>
              <p className="text-[10px] leading-tight text-[#4f3238] mt-1">
                {qrError ? "QR unavailable" : "QR pending issuance"}
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function KingMovieTicketCard({
  request,
  notchBgClassName = "bg-[#150a13]",
}: KingMovieTicketCardProps) {
  const [copiedRef, setCopiedRef] = useState(false);
  const { qrPayload, qrDataUrl, qrError } = useTicketQrDataUrl(request.ticket_qr_token);

  const safeExternalUrl = useMemo(
    () => sanitizeExternalTicketUrl(request.ticket_url),
    [request.ticket_url],
  );
  const movieTitle = request.event_title?.trim() || "KING";
  const ticketRef = request.ticket_reference?.trim() || "Pending";
  const firstName = getTicketGreetingFirstName(request.full_name);
  const isCheckedIn = Boolean(request.ticket_validated_at);

  const handleCopyReference = async () => {
    if (!request.ticket_reference?.trim()) return;
    try {
      await navigator.clipboard.writeText(request.ticket_reference.trim());
      setCopiedRef(true);
      window.setTimeout(() => setCopiedRef(false), 2000);
    } catch {
      setCopiedRef(false);
    }
  };

  const handleDownloadQr = () => {
    if (!qrDataUrl) return;
    const safeName = (request.ticket_reference || movieTitle)
      .replace(/[^a-zA-Z0-9_-]/g, "-")
      .toLowerCase();
    const link = document.createElement("a");
    link.href = qrDataUrl;
    link.download = `datevra-eticket-${safeName}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <article
      aria-label={`${movieTitle} digital movie ticket`}
      className="relative w-full overflow-hidden rounded-[1.75rem] border border-[#e3a39a]/45 bg-[#150a13] opacity-100 p-4 sm:p-6 shadow-[0_20px_52px_-22px_rgba(4,1,10,0.96)] space-y-5"
    >
      {/* Subtle static burgundy corner warmth matching the reference card frame */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top_left,rgba(196,104,128,0.14),transparent_52%),radial-gradient(ellipse_at_bottom_right,rgba(156,92,158,0.12),transparent_58%)]"
      />

      {/* Exact confirmation header from the supplied reference image */}
      <header className="relative flex items-start gap-3.5">
        <div className="shrink-0 mt-0.5 flex h-11 w-11 items-center justify-center rounded-2xl border border-[#f0aba1]/55 bg-[#2a131c] text-[#f4b8af] shadow-[0_0_20px_-6px_rgba(240,171,161,0.55)]">
          <Mail size={22} aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <h3 className="flex flex-wrap items-center gap-2 font-display text-[1.5rem] sm:text-[1.85rem] leading-tight font-semibold text-ivory tracking-wide">
            <span>Ticket Confirmed!</span>
            <Crown
              size={20}
              className="text-[#f4b8af] shrink-0"
              aria-hidden="true"
            />
          </h3>
          <p className="text-sm text-ivory mt-1 leading-relaxed">
            Hi <span className="font-semibold text-ivory">{firstName}</span>,
            <br className="hidden sm:block" />{" "}
            <span className="text-ivory-dim">Here&apos;s your </span>
            <strong className="font-semibold text-ivory">free movie ticket</strong>
            <span className="text-ivory-dim"> for </span>
            <strong className="font-semibold text-ivory">{movieTitle}</strong>
            <span className="text-ivory-dim">, exclusively from Datevra. </span>
            <Heart
              size={13}
              className="inline-block text-[#f4b8af] align-[-2px]"
              aria-hidden="true"
            />
          </p>
        </div>
      </header>

      {/* Centerpiece static horizontal foil ticket pass */}
      <div className="relative">
        <KingMovieTicketFoilPass
          request={request}
          qrPayload={qrPayload}
          qrDataUrl={qrDataUrl}
          qrError={qrError}
          notchBgClassName={notchBgClassName}
        />
      </div>

      {/* Reference, member info, and utility actions */}
      <div className="relative space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[#f0aba1]/30 bg-black/35 px-3.5 py-2.5">
          <div className="min-w-0">
            <p className="text-[10px] uppercase tracking-[0.18em] text-[#e7bcb5]">
              Ticket Reference
            </p>
            <p className="font-mono text-sm font-semibold text-ivory break-all">
              {ticketRef}
            </p>
          </div>
          {request.ticket_reference?.trim() && (
            <button
              type="button"
              onClick={() => void handleCopyReference()}
              aria-label="Copy ticket reference"
              className="shrink-0 inline-flex items-center gap-1.5 rounded-full border border-[#f0aba1]/40 bg-[#23121e] px-3 py-1.5 text-[11px] font-medium text-[#f4d4ce] hover:border-rosegold/70 hover:text-ivory transition-colors"
            >
              {copiedRef ? (
                <>
                  <Check size={13} className="text-emerald-300" aria-hidden="true" />
                  Copied
                </>
              ) : (
                <>
                  <Copy size={13} aria-hidden="true" />
                  Copy Ref
                </>
              )}
            </button>
          )}
        </div>

        {request.admin_note?.trim() && (
          <p className="rounded-xl border border-white/12 bg-white/[0.04] px-3.5 py-2.5 text-xs leading-relaxed text-ivory-dim">
            {request.admin_note.trim()}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-mist">
          <span className="truncate">
            Guest: <strong className="text-ivory">{request.full_name}</strong>
          </span>
          {request.ticket_qr_token && (
            <span className="font-mono text-[10px] text-[#e3c3bd]">
              {isCheckedIn
                ? `Validated ${new Date(request.ticket_validated_at!).toLocaleString("en-IN")}`
                : formatCompactToken(request.ticket_qr_token)}
            </span>
          )}
        </div>

        {(qrPayload && qrDataUrl) || safeExternalUrl ? (
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            {qrPayload && qrDataUrl && (
              <button
                type="button"
                onClick={handleDownloadQr}
                className="btn-gold inline-flex items-center justify-center gap-2 rounded-full px-5 py-2.5 text-xs font-semibold"
              >
                <Download size={14} aria-hidden="true" />
                Save QR Pass
              </button>
            )}
            {safeExternalUrl && (
              <a
                href={safeExternalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-ghost inline-flex items-center justify-center gap-2 rounded-full px-4 py-2.5 text-xs font-medium"
              >
                <ExternalLink size={14} aria-hidden="true" />
                Original Ticket
              </a>
            )}
          </div>
        ) : null}
      </div>
    </article>
  );
}
