import { useCallback, useEffect, useRef } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Crown, Heart, Mail, X } from "lucide-react";
import {
  TICKET_REVEAL_DURATION_MS,
  getTicketGreetingFirstName,
  type MovieTicketRequestRecord,
} from "../lib/movieTicket";
import { KingMovieTicketFoilPass, useTicketQrDataUrl } from "./KingMovieTicketCard";

export interface KingMovieTicketRevealOverlayProps {
  open: boolean;
  request: MovieTicketRequestRecord | null;
  onComplete: () => void;
}

const REDUCED_MOTION_AUTO_CLOSE_MS = 2400;

/**
 * Full-screen ~5.6s cinematic reveal for a newly issued KING movie ticket.
 * Uses GPU-composited Framer Motion transforms/opacity for smooth playback
 * on iPhone Safari, Android Chrome, and desktop browsers.
 */
export default function KingMovieTicketRevealOverlay({
  open,
  request,
  onComplete,
}: KingMovieTicketRevealOverlayProps) {
  const reducedMotion = Boolean(useReducedMotion());
  const finishedRef = useRef(false);
  const viewTicketBtnRef = useRef<HTMLButtonElement | null>(null);
  const { qrPayload, qrDataUrl, qrError } = useTicketQrDataUrl(
    open ? request?.ticket_qr_token : null,
  );

  const handleClose = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    onComplete();
  }, [onComplete]);

  // Reset guard whenever overlay opens for a presentation/replay
  useEffect(() => {
    if (!open || !request) return;
    finishedRef.current = false;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const duration = reducedMotion ? REDUCED_MOTION_AUTO_CLOSE_MS : TICKET_REVEAL_DURATION_MS;
    const finishTimer = window.setTimeout(handleClose, duration);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleClose();
    };
    window.addEventListener("keydown", onKeyDown);

    // Move focus to the non-blocking CTA for keyboard accessibility
    const focusTimer = window.setTimeout(() => {
      viewTicketBtnRef.current?.focus({ preventScroll: true });
    }, 120);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.clearTimeout(finishTimer);
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, request, reducedMotion, handleClose]);

  const movieTitle = request?.event_title?.trim() || "KING";
  const firstName = getTicketGreetingFirstName(request?.full_name);

  return (
    <AnimatePresence>
      {open && request && (
        <motion.div
          key={`king-ticket-reveal-${request.id}`}
          role="dialog"
          aria-modal="true"
          aria-label={`${movieTitle} movie ticket confirmation`}
          className="fixed inset-0 z-[100] flex items-center justify-center bg-[#09040e] text-ivory px-4 py-8 sm:px-6 overflow-y-auto"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reducedMotion ? 0.2 : 0.45, ease: [0.22, 1, 0.36, 1] }}
        >
          {/* Ambient dark burgundy / rose-gold radial stage lighting */}
          <motion.div
            aria-hidden="true"
            className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_60%_45%_at_50%_46%,rgba(218,128,154,0.22),transparent_70%),radial-gradient(ellipse_45%_40%_at_20%_20%,rgba(130,42,88,0.26),transparent_72%),radial-gradient(ellipse_50%_45%_at_80%_80%,rgba(198,138,219,0.14),transparent_74%)]"
            initial={{ opacity: reducedMotion ? 0.9 : 0 }}
            animate={{ opacity: reducedMotion ? 0.9 : [0, 0.85, 1] }}
            transition={{ duration: reducedMotion ? 0.1 : 1.4, ease: "easeOut" }}
          />

          {/* Elegant diagonal rose-gold opening light sweep */}
          {!reducedMotion && (
            <motion.div
              aria-hidden="true"
              className="pointer-events-none fixed inset-y-0 -left-1/3 w-1/3 -skew-x-12 bg-gradient-to-r from-transparent via-[#f3c4bc]/25 to-transparent"
              initial={{ x: "0%" }}
              animate={{ x: "480%" }}
              transition={{ duration: 1.55, delay: 0.15, ease: [0.22, 1, 0.36, 1] }}
            />
          )}

          {/* Skip control — immediate zero-delay access to the live ticket */}
          <button
            type="button"
            onClick={handleClose}
            aria-label="Skip ticket animation"
            className="fixed top-4 right-4 sm:top-6 sm:right-6 z-20 inline-flex items-center gap-1.5 rounded-full border border-[#f0aba1]/30 bg-black/50 px-3.5 py-2 text-xs font-medium text-[#f4d4ce] backdrop-blur-md hover:border-[#f0aba1]/65 hover:text-ivory transition"
          >
            <span>Skip</span>
            <X size={14} aria-hidden="true" />
          </button>

          {/* Centerpiece reveal stage */}
          <div className="relative z-10 w-full max-w-[680px] flex flex-col items-center gap-6 my-auto">
            {/* Dark Datevra luxury reveal frame */}
            <motion.div
              className="relative w-full rounded-[2rem] border border-[#e3a39a]/35 bg-gradient-to-b from-[#1d0e1a]/95 via-[#140913]/95 to-[#0e0610]/95 p-5 sm:p-8 shadow-[0_32px_90px_-24px_rgba(0,0,0,0.95),0_0_48px_-18px_rgba(232,126,158,0.42)] overflow-hidden"
              initial={reducedMotion ? { opacity: 1 } : { opacity: 0, scale: 0.94, y: 18 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: 12 }}
              transition={{ duration: reducedMotion ? 0.2 : 0.75, delay: reducedMotion ? 0 : 0.35, ease: [0.22, 1, 0.36, 1] }}
            >
              {/* Soft breathing edge aura */}
              {!reducedMotion && (
                <motion.div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 rounded-[2rem] ring-1 ring-[#f3c4bc]/30"
                  animate={{ opacity: [0.25, 0.75, 0.35] }}
                  transition={{ duration: 2.8, delay: 1.4, ease: "easeInOut" }}
                />
              )}

              {/* Header: Envelope + "TICKET CONFIRMED!" + Crown + Personalized Greeting */}
              <div className="flex items-start gap-3.5 sm:gap-4 mb-5 sm:mb-6">
                <motion.div
                  className="shrink-0 mt-0.5 flex h-12 w-12 items-center justify-center rounded-2xl border border-[#f0aba1]/45 bg-[#f0aba1]/12 text-[#f3b5ac] shadow-[0_0_28px_-4px_rgba(240,171,161,0.85)]"
                  initial={reducedMotion ? false : { opacity: 0, scale: 0.75, rotate: -8 }}
                  animate={{ opacity: 1, scale: 1, rotate: 0 }}
                  transition={{ duration: 0.65, delay: 0.55, ease: [0.22, 1, 0.36, 1] }}
                >
                  <Mail size={24} aria-hidden="true" />
                </motion.div>

                <div className="min-w-0">
                  <motion.h2
                    className="flex flex-wrap items-center gap-2.5 font-display text-[1.75rem] sm:text-[2.25rem] leading-tight font-semibold uppercase tracking-[0.06em] text-ivory"
                    initial={reducedMotion ? false : { opacity: 0, y: 10, letterSpacing: "0.14em" }}
                    animate={{ opacity: 1, y: 0, letterSpacing: "0.06em" }}
                    transition={{ duration: 0.75, delay: 0.7, ease: [0.22, 1, 0.36, 1] }}
                  >
                    <span>Ticket Confirmed!</span>
                    <Crown
                      size={22}
                      className="text-[#f3b5ac] drop-shadow-[0_0_14px_rgba(243,181,172,0.85)] shrink-0"
                      aria-hidden="true"
                    />
                  </motion.h2>

                  <motion.p
                    className="text-sm sm:text-[0.95rem] text-ivory-dim mt-1.5 leading-relaxed"
                    initial={reducedMotion ? false : { opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.6, delay: 1.05, ease: [0.22, 1, 0.36, 1] }}
                  >
                    Hi <span className="text-ivory font-medium">{firstName}</span>, here&apos;s your{" "}
                    <strong className="text-ivory font-semibold">free movie ticket</strong> for{" "}
                    <strong className="text-ivory font-semibold">{movieTitle}</strong>, exclusively from Datevra.{" "}
                    <Heart
                      size={14}
                      className="inline-block text-[#f3b5ac] align-[-2px]"
                      aria-hidden="true"
                    />
                  </motion.p>
                </div>
              </div>

              {/* 3D Flip + Unfold Ticket Stage */}
              <div className="w-full [perspective:1400px]">
                <motion.div
                  className="w-full origin-center [transform-style:preserve-3d]"
                  initial={
                    reducedMotion
                      ? { opacity: 1 }
                      : { opacity: 0, rotateY: -62, rotateX: 9, scale: 0.86, y: 18 }
                  }
                  animate={{ opacity: 1, rotateY: 0, rotateX: 0, scale: 1, y: 0 }}
                  transition={{
                    duration: reducedMotion ? 0.15 : 1.15,
                    delay: reducedMotion ? 0 : 0.95,
                    ease: [0.16, 1, 0.3, 1],
                  }}
                >
                  <KingMovieTicketFoilPass
                    request={request}
                    qrPayload={qrPayload}
                    qrDataUrl={qrDataUrl}
                    qrError={qrError}
                    notchBgClassName="bg-[#140913]"
                    animated
                    reducedMotion={reducedMotion}
                  />
                </motion.div>
              </div>

              {/* Subtle progress hairline matching the 5.6s timeline */}
              {!reducedMotion && (
                <div
                  aria-hidden="true"
                  className="mt-6 h-[2px] w-full overflow-hidden rounded-full bg-white/10"
                >
                  <motion.div
                    className="h-full origin-left bg-gradient-to-r from-[#d89aa6] via-[#f5d5cf] to-[#c68adb]"
                    initial={{ scaleX: 0 }}
                    animate={{ scaleX: 1 }}
                    transition={{
                      duration: TICKET_REVEAL_DURATION_MS / 1000,
                      ease: "linear",
                    }}
                  />
                </div>
              )}
            </motion.div>

            {/* Immediate CTA to transition into the interactive digital ticket view */}
            <motion.div
              className="flex flex-wrap items-center justify-center gap-3"
              initial={reducedMotion ? false : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, delay: reducedMotion ? 0 : 1.25 }}
            >
              <button
                ref={viewTicketBtnRef}
                type="button"
                onClick={handleClose}
                className="btn-gold rounded-full px-6 py-2.5 text-sm font-semibold shadow-[0_10px_28px_-8px_rgba(232,74,168,0.65)]"
              >
                View My Ticket
              </button>
            </motion.div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
