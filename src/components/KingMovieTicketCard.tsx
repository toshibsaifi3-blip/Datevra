import { useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import QRCode from "qrcode";
import {
  Check,
  Copy,
  Crown,
  Download,
  ExternalLink,
  Heart,
  Mail,
  RotateCcw,
  ShieldCheck,
} from "lucide-react";
import kingKeyArt from "../assets/images/king_movie_keyart_1797889951943.jpg";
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
  /** Optional callback to replay the full-screen cinematic reveal animation. */
  onReplayReveal?: () => void;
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
  /** Enables progressive cinematic reveal choreography inside the full-screen overlay. */
  animated?: boolean;
  reducedMotion?: boolean;
}

/**
 * Blush-champagne / rose-gold foil horizontal ticket pass modeled after the
 * Datevra KING reference pass: movie poster left, booking details center,
 * vertical dashed perforation, and high-contrast scannable E-Ticket QR stub right.
 */
export function KingMovieTicketFoilPass({
  request,
  qrPayload,
  qrDataUrl,
  qrError,
  notchBgClassName = "bg-[#160b14]",
  animated = false,
  reducedMotion = false,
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

  const shouldStagger = animated && !reducedMotion;

  const revealItem = (delay: number) =>
    shouldStagger
      ? {
          initial: { opacity: 0, y: 10 },
          animate: { opacity: 1, y: 0 },
          transition: { duration: 0.55, delay, ease: [0.22, 1, 0.36, 1] as const },
        }
      : { initial: false };

  return (
    <div
      className="relative w-full overflow-hidden rounded-[1.15rem] border border-[#f5d5cf]/55 text-[#1b1016] bg-[linear-gradient(118deg,#d7aba3_0%,#f3dad4_24%,#e8c3bd_48%,#f8e5df_72%,#d8ada6_100%)] shadow-[0_22px_50px_-20px_rgba(0,0,0,0.9),0_0_28px_-10px_rgba(232,140,174,0.45)]"
    >
      {/* Subtle animated rose-gold foil sheen sweep across completed pass */}
      {!reducedMotion && (
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 -left-1/2 w-1/2 bg-gradient-to-r from-transparent via-white/50 to-transparent -skew-x-12 z-20"
          initial={{ x: "0%" }}
          animate={{ x: "420%" }}
          transition={
            animated
              ? { duration: 1.25, delay: 3.75, ease: [0.22, 1, 0.36, 1] }
              : { duration: 1.8, delay: 0.25, ease: [0.22, 1, 0.36, 1] }
          }
        />
      )}

      {/* Scalloped left/right edge notches matching physical reference pass */}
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

      {/* Main ticket body: horizontal stub on sm+, clean stacked card on narrow mobile */}
      <div className="relative z-[1] grid grid-cols-1 sm:grid-cols-[185px_minmax(0,1fr)_150px] md:grid-cols-[210px_minmax(0,1fr)_165px] items-stretch [perspective:900px]">
        {/* Left: Movie poster */}
        <motion.div
          className="relative p-3 sm:py-3.5 sm:pl-5 sm:pr-3 flex items-stretch"
          initial={shouldStagger ? { opacity: 0, scale: 0.94 } : false}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.65, delay: 1.55, ease: [0.22, 1, 0.36, 1] }}
        >
          <div className="relative w-full h-44 sm:h-auto sm:min-h-[146px] overflow-hidden rounded-xl border border-[#1b1016]/15 bg-[#120816] shadow-[0_10px_22px_-12px_rgba(18,8,22,0.75)]">
            {!artFailed ? (
              <img
                src={kingKeyArt}
                alt={`${movieTitle} movie key art`}
                onError={() => setArtFailed(true)}
                className="h-full w-full object-cover object-[50%_42%]"
              />
            ) : (
              <div className="h-full w-full bg-[radial-gradient(ellipse_at_center,rgba(198,138,219,0.3),rgba(18,8,22,1)_72%)]" />
            )}
            <div
              aria-hidden="true"
              className="absolute inset-0 bg-gradient-to-t from-[#120816]/90 via-[#120816]/20 to-transparent"
            />
            <div className="absolute inset-x-0 bottom-0 px-3 pb-2.5 text-center">
              <p className="font-display text-2xl sm:text-[1.65rem] leading-none font-bold tracking-[0.2em] text-[#f9e7e1] drop-shadow-[0_2px_10px_rgba(0,0,0,0.9)] truncate">
                {movieTitle}
              </p>
            </div>
          </div>
        </motion.div>

        {/* Center: Dynamic booking fields */}
        <div className="px-4 pb-4 sm:py-4 sm:px-4 md:px-5 flex flex-col justify-between gap-3 min-w-0">
          <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2 pb-2.5 border-b border-[#1b1016]/15">
            <motion.div className="min-w-0" {...revealItem(2.05)}>
              <p className="text-[11px] font-medium text-[#5d3d43]">Movie</p>
              <p className="text-xl sm:text-[1.35rem] leading-tight font-bold tracking-wide text-[#180d12] truncate">
                {movieTitle}
              </p>
            </motion.div>
            <motion.div className="text-right shrink-0" {...revealItem(2.35)}>
              <p className="text-[11px] font-medium text-[#5d3d43]">Seats</p>
              <p className="text-xl sm:text-[1.35rem] leading-tight font-bold text-[#180d12]">
                {seatCountDisplay}
              </p>
            </motion.div>
          </div>

          <div className="grid grid-cols-2 gap-x-4 gap-y-2">
            <motion.div className="min-w-0" {...revealItem(2.6)}>
              <p className="text-[11px] font-medium text-[#5d3d43]">Date</p>
              <p className="text-xs sm:text-[13px] font-semibold text-[#180d12] leading-snug break-words">
                {formattedDate}
              </p>
              {formattedTime && (
                <p className="text-[11px] font-medium text-[#4f3238] leading-tight mt-0.5">
                  {formattedTime}
                </p>
              )}
            </motion.div>
            <motion.div className="min-w-0" {...revealItem(2.85)}>
              <p className="text-[11px] font-medium text-[#5d3d43]">Venue</p>
              <p className="text-xs sm:text-[13px] font-semibold text-[#180d12] leading-snug break-words">
                {venueLabel}
              </p>
            </motion.div>
          </div>
        </div>

        {/* Right stub: Perforation divider + scannable E-Ticket QR */}
        <motion.div
          className="relative flex flex-col items-center justify-center px-5 py-4 sm:py-3.5 sm:pl-4 sm:pr-6 border-t-2 sm:border-t-0 sm:border-l-2 border-dashed border-[#4e3138]/40 origin-left"
          initial={shouldStagger ? { opacity: 0, rotateY: -70 } : false}
          animate={{ opacity: 1, rotateY: 0 }}
          transition={{ duration: 0.85, delay: 3.05, ease: [0.22, 1, 0.36, 1] }}
        >
          {/* Perforation edge notches on mobile horizontal seam */}
          <span
            aria-hidden="true"
            className={`sm:hidden absolute -top-2.5 -left-2.5 h-5 w-5 rounded-full ${notchBgClassName}`}
          />
          <span
            aria-hidden="true"
            className={`sm:hidden absolute -top-2.5 -right-2.5 h-5 w-5 rounded-full ${notchBgClassName}`}
          />
          {/* Perforation top/bottom notches on desktop vertical seam */}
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
              <motion.div
                className="relative rounded-xl bg-white p-2 shadow-[0_8px_20px_-10px_rgba(27,16,22,0.5)] ring-1 ring-[#1b1016]/10"
                animate={
                  shouldStagger
                    ? {
                        boxShadow: [
                          "0 8px 20px -10px rgba(27,16,22,0.5), 0 0 0 0 rgba(232,74,168,0)",
                          "0 8px 24px -8px rgba(27,16,22,0.45), 0 0 26px 4px rgba(232,126,158,0.55)",
                          "0 8px 20px -10px rgba(27,16,22,0.5), 0 0 14px 1px rgba(232,126,158,0.28)",
                        ],
                      }
                    : undefined
                }
                transition={
                  shouldStagger
                    ? { duration: 1.4, delay: 3.45, ease: "easeInOut" }
                    : undefined
                }
              >
                <img
                  src={qrDataUrl}
                  alt={`Scannable E-Ticket QR code for ${movieTitle} (${ticketRef})`}
                  className="h-36 w-36 sm:h-[104px] sm:w-[104px] md:h-[112px] md:w-[112px] object-contain block"
                />
              </motion.div>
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
            <div className="flex flex-col items-center text-center px-2 py-3 rounded-xl bg-white/45 border border-[#1b1016]/15 w-full">
              <ShieldCheck size={20} className="text-[#5d3d43] mb-1" aria-hidden="true" />
              <p className="text-[11px] font-bold text-[#180d12]">E-Ticket</p>
              <p className="text-[10px] leading-tight text-[#4f3238] mt-1">
                {qrError ? "QR unavailable" : "QR pending issuance"}
              </p>
            </div>
          )}
        </motion.div>
      </div>
    </div>
  );
}

export default function KingMovieTicketCard({
  request,
  notchBgClassName = "bg-[#160b14]",
  onReplayReveal,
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
      className="relative w-full overflow-hidden rounded-[1.75rem] border border-[#e3a39a]/35 bg-gradient-to-b from-[#1e0f1a] via-[#160b14] to-[#110812] p-5 sm:p-6 shadow-[0_24px_60px_-20px_rgba(4,1,10,0.95),0_0_32px_-14px_rgba(232,120,152,0.34)] space-y-5"
    >
      {/* Subtle burgundy-rose ambient vignette */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top_left,rgba(232,120,152,0.16),transparent_55%),radial-gradient(ellipse_at_bottom_right,rgba(198,138,219,0.12),transparent_60%)]"
      />

      {/* Confirmation Header matching reference image */}
      <header className="relative flex items-start gap-3.5">
        <div className="shrink-0 mt-0.5 flex h-11 w-11 items-center justify-center rounded-2xl border border-[#f0aba1]/45 bg-[#f0aba1]/10 text-[#f3b5ac] shadow-[0_0_24px_-6px_rgba(240,171,161,0.75)]">
          <Mail size={22} aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <h3 className="flex flex-wrap items-center gap-2 font-display text-2xl sm:text-[1.85rem] leading-tight font-semibold text-ivory tracking-wide">
            <span>Ticket Confirmed!</span>
            <Crown
              size={20}
              className="text-[#f3b5ac] drop-shadow-[0_0_12px_rgba(243,181,172,0.7)] shrink-0"
              aria-hidden="true"
            />
          </h3>
          <p className="text-sm text-ivory-dim mt-1 leading-relaxed">
            Hi <span className="text-ivory font-medium">{firstName}</span>, here&apos;s your{" "}
            <strong className="text-ivory font-semibold">free movie ticket</strong> for{" "}
            <strong className="text-ivory font-semibold">{movieTitle}</strong>, exclusively from Datevra.{" "}
            <Heart
              size={13}
              className="inline-block text-[#f3b5ac] align-[-2px]"
              aria-hidden="true"
            />
          </p>
        </div>
      </header>

      {/* Centerpiece horizontal foil ticket pass */}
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
        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[#f0aba1]/25 bg-black/30 px-3.5 py-2.5">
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
              className="shrink-0 inline-flex items-center gap-1.5 rounded-full border border-[#f0aba1]/35 bg-[#20111c] px-3 py-1.5 text-[11px] font-medium text-[#f4d4ce] hover:border-rosegold/60 hover:text-ivory transition"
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
          <p className="rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-xs leading-relaxed text-ivory-dim">
            {request.admin_note.trim()}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-mist">
          <span className="truncate">
            Guest: <strong className="text-ivory">{request.full_name}</strong>
          </span>
          {request.ticket_qr_token && (
            <span className="font-mono text-[10px] text-[#d9b8b2]">
              {isCheckedIn
                ? `Validated ${new Date(request.ticket_validated_at!).toLocaleString("en-IN")}`
                : formatCompactToken(request.ticket_qr_token)}
            </span>
          )}
        </div>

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
          {onReplayReveal && (
            <button
              type="button"
              onClick={onReplayReveal}
              className="btn-ghost inline-flex items-center justify-center gap-2 rounded-full px-4 py-2.5 text-xs font-medium"
            >
              <RotateCcw size={13} aria-hidden="true" />
              Replay reveal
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
      </div>
    </article>
  );
}
