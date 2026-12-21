import { useCallback, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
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

const REDUCED_MOTION_AUTO_CLOSE_MS = 2600;

/**
 * Full-screen ~5.6s cinematic reveal for a newly issued KING movie ticket.
 * Portaled directly into `document.body` so ancestor overflow/transform rules
 * on iPhone Safari, Android, and desktop never clip or trap the overlay.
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

    const focusTimer = window.setTimeout(() => {
      viewTicketBtnRef.current?.focus({ preventScroll: true });
    }, 140);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.clearTimeout(finishTimer);
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, request, reducedMotion, handleClose]);

  if (typeof document === "undefined") return null;

  const movieTitle = request?.event_title?.trim() || "KING";
  const firstName = getTicketGreetingFirstName(request?.full_name);

  return createPortal(
    <AnimatePresence>
      {open && request && (
        <motion.div
          key={`king-ticket-reveal-${request.id}-${request.ticket_qr_token ?? request.ticket_reference ?? "issued"}`}
          role="dialog"
          aria-modal="true"
          aria-label={`${movieTitle} movie ticket confirmation`}
          data-testid="king-ticket-reveal-overlay"
          className="fixed inset-0 z-[9999] flex h-[100dvh] w-full items-center justify-center overflow-y-auto bg-[#08030c] px-4 py-8 text-ivory sm:px-6"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reducedMotion ? 0.2 : 0.45, ease: [0.22, 1, 0.36, 1] }}
        >
          {/* Ambient dark burgundy / rose-gold / champagne stage glow */}
          <motion.div
            aria-hidden="true"
            className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_62%_48%_at_50%_46%,rgba(226,136,160,0.28),transparent_68%),radial-gradient(ellipse_48%_42%_at_18%_18%,rgba(140,44,96,0.3),transparent_72%),radial-gradient(ellipse_50%_46%_at_82%_82%,rgba(198,138,219,0.18),transparent_74%)]"
            initial={{ opacity: reducedMotion ? 0.9 : 0 }}
            animate={{ opacity: reducedMotion ? 0.9 : [0, 0.95, 1, 0.88] }}
            transition={{ duration: reducedMotion ? 0.1 : 5.4, ease: "easeInOut" }}
          />

          {/* Primary full-viewport diagonal rose-gold opening light sweep */}
          {!reducedMotion && (
            <motion.div
              aria-hidden="true"
              className="pointer-events-none fixed inset-y-0 -left-1/2 w-1/2 -skew-x-12 bg-gradient-to-r from-transparent via-[#f5cdc6]/32 to-transparent"
              initial={{ x: "0%" }}
              animate={{ x: "420%" }}
              transition={{ duration: 1.45, delay: 0.12, ease: [0.22, 1, 0.36, 1] }}
            />
          )}

          {/* Skip control — immediate zero-delay access to the live ticket */}
          <button
            type="button"
            onClick={handleClose}
            aria-label="Skip ticket animation"
            className="fixed right-4 top-[max(1rem,env(safe-area-inset-top))] z-30 inline-flex items-center gap-1.5 rounded-full border border-[#f0aba1]/35 bg-black/60 px-3.5 py-2 text-xs font-medium text-[#f4d4ce] backdrop-blur-md transition hover:border-[#f0aba1]/70 hover:text-ivory sm:right-6 sm:top-6"
          >
            <span>Skip</span>
            <X size={14} aria-hidden="true" />
          </button>

          {/* Centerpiece reveal stage */}
          <div className="relative z-10 my-auto flex w-full max-w-[700px] flex-col items-center gap-6">
            <motion.div
              className="relative w-full overflow-hidden rounded-[2rem] border border-[#e6aba2]/40 bg-gradient-to-b from-[#1f0f1b]/95 via-[#140913]/95 to-[#0e0610]/95 p-5 shadow-[0_36px_96px_-22px_rgba(0,0,0,0.95),0_0_54px_-16px_rgba(232,126,158,0.48)] sm:p-8"
              initial={reducedMotion ? { opacity: 1 } : { opacity: 0, scale: 0.92, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: 12 }}
              transition={{
                duration: reducedMotion ? 0.2 : 0.75,
                delay: reducedMotion ? 0 : 0.32,
                ease: [0.22, 1, 0.36, 1],
              }}
            >
              {/* Soft breathing rose-gold edge glow */}
              {!reducedMotion && (
                <motion.div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 rounded-[2rem] ring-1 ring-[#f3c4bc]/40"
                  animate={{ opacity: [0.2, 0.85, 0.35, 0.75] }}
                  transition={{ duration: 4.2, delay: 1.0, ease: "easeInOut" }}
                />
              )}

              {/* Header: glowing envelope + "TICKET CONFIRMED!" + crown + greeting */}
              <div className="mb-5 flex items-start gap-3.5 sm:mb-6 sm:gap-4">
                <motion.div
                  className="mt-0.5 flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-[#f0aba1]/50 bg-[#f0aba1]/12 text-[#f3b5ac] shadow-[0_0_28px_-4px_rgba(240,171,161,0.9)]"
                  initial={reducedMotion ? false : { opacity: 0, scale: 0.7, rotate: -10 }}
                  animate={{ opacity: 1, scale: 1, rotate: 0 }}
                  transition={{ duration: 0.65, delay: 0.48, ease: [0.22, 1, 0.36, 1] }}
                >
                  <Mail size={24} aria-hidden="true" />
                </motion.div>

                <div className="min-w-0">
                  <motion.h2
                    className="flex flex-wrap items-center gap-2.5 font-display text-[1.7rem] font-semibold uppercase leading-tight tracking-[0.06em] text-ivory sm:text-[2.25rem]"
                    initial={reducedMotion ? false : { opacity: 0, y: 12, letterSpacing: "0.16em" }}
                    animate={{ opacity: 1, y: 0, letterSpacing: "0.06em" }}
                    transition={{ duration: 0.8, delay: 0.65, ease: [0.22, 1, 0.36, 1] }}
                  >
                    <span>Ticket Confirmed!</span>
                    <Crown
                      size={22}
                      className="shrink-0 text-[#f3b5ac] drop-shadow-[0_0_16px_rgba(243,181,172,0.9)]"
                      aria-hidden="true"
                    />
                  </motion.h2>

                  <motion.p
                    className="mt-1.5 text-sm leading-relaxed text-ivory-dim sm:text-[0.95rem]"
                    initial={reducedMotion ? false : { opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.6, delay: 0.98, ease: [0.22, 1, 0.36, 1] }}
                  >
                    Hi <span className="font-medium text-ivory">{firstName}</span>, here&apos;s your{" "}
                    <strong className="font-semibold text-ivory">free movie ticket</strong> for{" "}
                    <strong className="font-semibold text-ivory">{movieTitle}</strong>, exclusively from Datevra.{" "}
                    <Heart
                      size={14}
                      className="inline-block align-[-2px] text-[#f3b5ac]"
                      aria-hidden="true"
                    />
                  </motion.p>
                </div>
              </div>

              {/* Dramatic 3D Ticket Flip + Unfold Stage */}
              <div className="w-full [perspective:1400px]">
                <motion.div
                  className="w-full origin-center [transform-style:preserve-3d]"
                  initial={
                    reducedMotion
                      ? { opacity: 1 }
                      : { opacity: 0, rotateY: -102, rotateX: 12, scale: 0.72, y: 24 }
                  }
                  animate={
                    reducedMotion
                      ? { opacity: 1 }
                      : {
                          opacity: [0, 1, 1],
                          rotateY: [-102, 7, 0],
                          rotateX: [12, -2, 0],
                          scale: [0.72, 1.03, 1],
                          y: [24, -4, 0],
                        }
                  }
                  transition={{
                    duration: reducedMotion ? 0.15 : 1.3,
                    delay: reducedMotion ? 0 : 0.85,
                    times: [0, 0.72, 1],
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

              {/* Subtle 5.6s cinematic progress hairline */}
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
              className="flex flex-wrap items-center justify-center gap-3 pb-[env(safe-area-inset-bottom)]"
              initial={reducedMotion ? false : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, delay: reducedMotion ? 0 : 1.2 }}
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
    </AnimatePresence>,
    document.body,
  );
}
