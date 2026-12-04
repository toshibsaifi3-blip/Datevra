import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  Play,
  RotateCcw,
  Sparkles,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  DATE_OFFER_HEADLINE,
  DATE_OFFER_POSTER_SRC,
  DATE_OFFER_PRIMARY_CTA,
  DATE_OFFER_SKIP_CTA,
  DATE_OFFER_SUBTEXT,
  DATE_OFFER_VIDEO_SRC,
  DATE_OFFER_VIDEO_WEBM_SRC,
  type DateOfferCelebrationPayload,
} from "../lib/dateOfferCelebration";

export interface DateOfferCelebrationOverlayProps {
  celebration: DateOfferCelebrationPayload | null;
  onViewOffer: (payload: DateOfferCelebrationPayload) => void;
  onSkip: (payload: DateOfferCelebrationPayload) => void;
}

function prefersMutedAutoplay(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(pointer: coarse)").matches;
}

export default function DateOfferCelebrationOverlay({
  celebration,
  onViewOffer,
  onSkip,
}: DateOfferCelebrationOverlayProps) {
  const reducedMotion = Boolean(useReducedMotion());
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const primaryBtnRef = useRef<HTMLButtonElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const [isLoading, setIsLoading] = useState(true);
  const [showBufferHint, setShowBufferHint] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [needsPlayPrompt, setNeedsPlayPrompt] = useState(false);
  const [isEnded, setIsEnded] = useState(false);
  const [isMuted, setIsMuted] = useState(() => prefersMutedAutoplay());

  const activeOfferId = celebration?.offerId ?? null;
  const activeSource = celebration?.source ?? null;

  // Reset media UI state whenever a new celebration payload opens
  useEffect(() => {
    if (!activeOfferId) return;
    setIsLoading(true);
    setShowBufferHint(false);
    setHasError(false);
    setIsEnded(false);
    setNeedsPlayPrompt(reducedMotion);
    setIsMuted(prefersMutedAutoplay());
  }, [activeOfferId, activeSource, reducedMotion]);

  // Show a subtle non-blocking buffering indicator only if first frame takes >350ms,
  // and gracefully fall back if the network stalls beyond 4.8s.
  useEffect(() => {
    if (!celebration || !isLoading || hasError || reducedMotion) return;
    const hintTimer = window.setTimeout(() => {
      setShowBufferHint(true);
    }, 350);
    const stallTimer = window.setTimeout(() => {
      const video = videoRef.current;
      if (video && video.readyState >= 2) {
        setIsLoading(false);
        return;
      }
      setIsLoading(false);
      setHasError(true);
      setNeedsPlayPrompt(false);
    }, 4800);
    return () => {
      window.clearTimeout(hintTimer);
      window.clearTimeout(stallTimer);
    };
  }, [celebration, isLoading, hasError, reducedMotion]);

  // Body scroll lock + focus management + Escape & Tab trap
  useEffect(() => {
    if (!celebration) return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const focusTimer = window.setTimeout(() => {
      primaryBtnRef.current?.focus();
    }, 30);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onSkip(celebration);
        return;
      }

      if (e.key === "Tab" && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = prevOverflow;
      previousFocusRef.current?.focus?.();
    };
  }, [celebration, onSkip]);

  // Single-instance playback with fast muted-first mobile policy and decoder cleanup
  useEffect(() => {
    if (!celebration) return;
    const video = videoRef.current;
    if (!video) return;

    if (reducedMotion) {
      video.pause();
      setIsLoading(false);
      setNeedsPlayPrompt(true);
      return;
    }

    let cancelled = false;
    let started = false;

    const startPlayback = async () => {
      if (cancelled || started) return;
      started = true;
      const startMuted = prefersMutedAutoplay();
      try {
        video.muted = startMuted;
        setIsMuted(startMuted);
        await video.play();
        if (!cancelled) {
          setNeedsPlayPrompt(false);
        }
      } catch {
        // Browser blocked unmuted autoplay: gracefully retry muted
        try {
          video.muted = true;
          setIsMuted(true);
          await video.play();
          if (!cancelled) {
            setNeedsPlayPrompt(false);
          }
        } catch {
          // Strict autoplay block: show explicit accessible Play button
          if (!cancelled) {
            started = false;
            setNeedsPlayPrompt(true);
          }
        }
      }
    };

    if (video.readyState >= 2) {
      setIsLoading(false);
      void startPlayback();
    } else {
      const onReady = () => {
        if (!cancelled) {
          setIsLoading(false);
          void startPlayback();
        }
      };
      video.addEventListener("canplay", onReady, { once: true });
      video.addEventListener("loadeddata", onReady, { once: true });
      void startPlayback();
      return () => {
        cancelled = true;
        video.removeEventListener("canplay", onReady);
        video.removeEventListener("loadeddata", onReady);
        video.pause();
      };
    }

    return () => {
      cancelled = true;
      video.pause();
    };
  }, [celebration, reducedMotion]);

  const handleManualPlay = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    setIsEnded(false);
    if (video.ended) {
      video.currentTime = 0;
    }
    try {
      await video.play();
      setNeedsPlayPrompt(false);
    } catch {
      try {
        video.muted = true;
        setIsMuted(true);
        await video.play();
        setNeedsPlayPrompt(false);
      } catch {
        setNeedsPlayPrompt(true);
      }
    }
  }, []);

  const handleToggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const nextMuted = !video.muted;
    video.muted = nextMuted;
    setIsMuted(nextMuted);
  }, []);

  const handleCanPlay = useCallback(() => {
    setIsLoading(false);
    setShowBufferHint(false);
    setHasError(false);
  }, []);

  const handleVideoError = useCallback(() => {
    setIsLoading(false);
    setShowBufferHint(false);
    setHasError(true);
    setNeedsPlayPrompt(false);
  }, []);

  const handleVideoEnded = useCallback(() => {
    setIsEnded(true);
  }, []);

  return (
    <AnimatePresence>
      {celebration && (
        <motion.div
          ref={dialogRef}
          key={`date-offer-celebration-${celebration.source}-${celebration.offerId}`}
          role="dialog"
          aria-modal="true"
          aria-labelledby="date-offer-celebration-title"
          aria-describedby="date-offer-celebration-desc"
          data-testid="date-offer-celebration-overlay"
          data-offer-id={celebration.offerId}
          data-offer-source={celebration.source}
          className="fixed inset-0 z-[98] flex items-center justify-center overflow-hidden bg-midnight/95 md:backdrop-blur-md pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))] px-3 sm:px-6"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{
            opacity: 0,
            transition: { duration: reducedMotion ? 0.12 : 0.24 },
          }}
        >
          {/* Lightweight blurred poster ambient backdrop on laptop/desktop (single video decoder only) */}
          {!hasError && (
            <div
              aria-hidden="true"
              className="hidden md:block absolute inset-0 overflow-hidden pointer-events-none"
            >
              <img
                src={DATE_OFFER_POSTER_SRC}
                alt=""
                aria-hidden="true"
                decoding="async"
                className="w-full h-full object-cover scale-110 blur-3xl opacity-30 saturate-125"
              />
              <div className="absolute inset-0 bg-gradient-to-b from-midnight/75 via-burgundy-deep/45 to-midnight/90" />
            </div>
          )}

          {/* Zero-blur radial ambient glows matching Datevra palette */}
          <div
            aria-hidden="true"
            className="absolute inset-0 pointer-events-none"
            style={{
              background:
                "radial-gradient(460px 360px at 50% 4%, rgba(197,164,255,0.2), transparent 70%), radial-gradient(420px 340px at 26% 96%, rgba(119,56,184,0.34), transparent 72%), radial-gradient(340px 280px at 84% 36%, rgba(255,61,154,0.16), transparent 70%)",
            }}
          />

          {/* Centered vertical celebration stage: natural vertical fit on mobile, centered 9:16 cinema frame on desktop */}
          <motion.div
            className="relative z-10 flex flex-col w-full max-w-[440px] max-h-[calc(100dvh-1.5rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] md:max-h-[90vh] rounded-[2rem] glass-strong glow-border overflow-hidden shadow-[0_28px_90px_rgba(0,0,0,0.65)]"
            initial={
              reducedMotion ? { opacity: 0 } : { scale: 0.96, y: 14, opacity: 0 }
            }
            animate={
              reducedMotion ? { opacity: 1 } : { scale: 1, y: 0, opacity: 1 }
            }
            exit={
              reducedMotion ? { opacity: 0 } : { scale: 0.97, y: 10, opacity: 0 }
            }
            transition={
              reducedMotion
                ? { duration: 0.14 }
                : { duration: 0.24, ease: [0.22, 1, 0.36, 1] }
            }
          >
            {/* Top floating utility bar (audio toggle & dismiss — always immediately usable) */}
            <div className="absolute top-3 left-3 right-3 z-20 flex items-center justify-between pointer-events-none">
              {!hasError ? (
                <button
                  type="button"
                  onClick={handleToggleMute}
                  aria-label={isMuted ? "Unmute celebration video" : "Mute celebration video"}
                  className="pointer-events-auto h-10 w-10 rounded-full bg-midnight/75 hover:bg-midnight/90 border border-champagne/30 text-ivory flex items-center justify-center transition-colors"
                >
                  {isMuted ? (
                    <VolumeX className="w-4 h-4 text-champagne" />
                  ) : (
                    <Volume2 className="w-4 h-4 text-champagne" />
                  )}
                </button>
              ) : (
                <span />
              )}

              <button
                type="button"
                onClick={() => onSkip(celebration)}
                aria-label="Skip celebration"
                className="pointer-events-auto h-10 w-10 rounded-full bg-midnight/75 hover:bg-midnight/90 border border-white/20 text-ivory-dim hover:text-ivory flex items-center justify-center transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Original vertical video container preserving exact aspect ratio without stretching or cropping */}
            <div className="relative flex-1 min-h-0 w-full flex items-center justify-center bg-midnight/95 overflow-hidden">
              {!hasError ? (
                <div className="relative w-full h-full max-h-[58dvh] md:max-h-[60vh] aspect-[9/16] mx-auto flex items-center justify-center">
                  <video
                    ref={videoRef}
                    poster={DATE_OFFER_POSTER_SRC}
                    playsInline
                    autoPlay
                    preload="auto"
                    muted={isMuted}
                    onLoadedData={handleCanPlay}
                    onCanPlay={handleCanPlay}
                    onPlaying={handleCanPlay}
                    onError={handleVideoError}
                    onEnded={handleVideoEnded}
                    aria-label="Date Offer Received celebration video"
                    data-testid="date-offer-celebration-video"
                    className="w-full h-full object-contain select-none"
                  >
                    <source src={DATE_OFFER_VIDEO_WEBM_SRC} type="video/webm" />
                    <source src={DATE_OFFER_VIDEO_SRC} type="video/mp4" />
                  </video>

                  {/* Non-blocking subtle buffering indicator (poster preview remains visible immediately) */}
                  {isLoading && showBufferHint && (
                    <div
                      aria-live="polite"
                      className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-2 rounded-full bg-midnight/80 border border-champagne/30 px-3.5 py-1.5"
                    >
                      <span className="h-3.5 w-3.5 rounded-full border-2 border-champagne/30 border-t-champagne animate-spin" />
                      <span className="text-[0.65rem] uppercase tracking-[0.18em] text-champagne whitespace-nowrap">
                        Loading video…
                      </span>
                    </div>
                  )}

                  {/* Explicit Play control when autoplay is blocked or reduced-motion is enabled */}
                  {!isLoading && needsPlayPrompt && (
                    <button
                      type="button"
                      onClick={() => void handleManualPlay()}
                      aria-label="Play celebration video"
                      className="absolute inset-0 flex flex-col items-center justify-center bg-midnight/45 hover:bg-midnight/35 transition-colors gap-3"
                    >
                      <span className="h-16 w-16 rounded-full bg-gradient-to-br from-champagne via-champagne-light to-rosegold text-midnight flex items-center justify-center shadow-[0_0_40px_rgba(245,213,160,0.5)]">
                        <Play className="w-7 h-7 ml-1 fill-current" />
                      </span>
                      <span className="text-xs uppercase tracking-[0.24em] text-ivory bg-midnight/75 px-3.5 py-1.5 rounded-full border border-champagne/30">
                        Play celebration
                      </span>
                    </button>
                  )}

                  {/* Subtle replay trigger once video finishes */}
                  {!isLoading && !needsPlayPrompt && isEnded && (
                    <button
                      type="button"
                      onClick={() => void handleManualPlay()}
                      aria-label="Replay celebration video"
                      className="absolute bottom-3 right-3 h-10 px-3.5 rounded-full bg-midnight/80 hover:bg-midnight/95 border border-champagne/35 text-xs text-champagne flex items-center gap-1.5 transition-colors"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Replay
                    </button>
                  )}
                </div>
              ) : (
                /* Graceful playback error fallback preserving full celebration copy and CTAs */
                <div
                  data-testid="date-offer-video-fallback"
                  className="w-full py-12 px-6 flex flex-col items-center justify-center text-center bg-gradient-to-b from-burgundy-deep/60 via-midnight to-midnight"
                >
                  <div className="h-20 w-20 rounded-full bg-gradient-to-br from-champagne/30 via-rosegold/25 to-burgundy border border-champagne/60 flex items-center justify-center shadow-[0_0_48px_rgba(245,213,160,0.4)] mb-4">
                    <Sparkles className="w-9 h-9 text-champagne" />
                  </div>
                  <p className="text-xs uppercase tracking-[0.26em] text-champagne">
                    Datevra Date Offer
                  </p>
                  <p className="text-xs text-mist mt-2 max-w-xs">
                    The celebration video could not play on this device, but your new date offer is ready to view below.
                  </p>
                </div>
              )}
            </div>

            {/* Bottom celebration copy & action bar (kept separate from video so content is never cropped) */}
            <div className="relative z-10 px-5 sm:px-7 pt-5 pb-5 sm:pb-6 bg-gradient-to-t from-midnight via-midnight/98 to-midnight/90 border-t border-champagne/20 text-center">
              <p className="text-[0.68rem] uppercase tracking-[0.28em] text-champagne flex items-center justify-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" />
                New Date Offer
              </p>

              <h2
                id="date-offer-celebration-title"
                className="font-display text-lg sm:text-xl leading-snug text-gradient-gold mt-2 tracking-wide"
              >
                {DATE_OFFER_HEADLINE}
              </h2>

              <p
                id="date-offer-celebration-desc"
                className="text-sm text-ivory-dim mt-2 leading-relaxed"
              >
                {DATE_OFFER_SUBTEXT}
              </p>

              <div className="mt-5 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <button
                  ref={primaryBtnRef}
                  type="button"
                  onClick={() => onViewOffer(celebration)}
                  className="btn-gold rounded-full px-6 py-3 min-h-[46px] text-xs sm:text-sm font-semibold tracking-[0.12em] uppercase flex-1"
                >
                  {DATE_OFFER_PRIMARY_CTA}
                </button>
                <button
                  type="button"
                  onClick={() => onSkip(celebration)}
                  className="btn-ghost rounded-full px-5 py-3 min-h-[44px] text-xs sm:text-sm font-medium tracking-[0.14em] uppercase text-mist hover:text-ivory sm:w-auto"
                >
                  {DATE_OFFER_SKIP_CTA}
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
