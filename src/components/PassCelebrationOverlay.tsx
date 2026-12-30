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
  getPassCelebrationSubtext,
  PASS_CELEBRATION_COPY,
  PASS_CELEBRATION_POSTER_SRC,
  PASS_CELEBRATION_VIDEO_SRC,
  PASS_CELEBRATION_VIDEO_WEBM_SRC,
  type PassCelebrationPayload,
} from "../lib/passCelebration";

export interface PassCelebrationOverlayProps {
  celebration: PassCelebrationPayload | null;
  onContinue: (payload: PassCelebrationPayload) => void;
  onSkip: (payload: PassCelebrationPayload) => void;
}

function prefersMutedAutoplay(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(pointer: coarse)").matches;
}

export default function PassCelebrationOverlay({
  celebration,
  onContinue,
  onSkip,
}: PassCelebrationOverlayProps) {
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

  const activeEventId = celebration?.eventId ?? null;
  const activeEventType = celebration?.eventType ?? null;
  const isPurchase = activeEventType === "purchase";
  const autoDismissedRef = useRef(false);

  // Reset media state whenever a new celebration event opens
  useEffect(() => {
    if (!activeEventId || !activeEventType) return;
    autoDismissedRef.current = false;
    setIsLoading(true);
    setShowBufferHint(false);
    setHasError(false);
    setIsEnded(false);
    setNeedsPlayPrompt(reducedMotion && activeEventType !== "purchase");
    setIsMuted(prefersMutedAutoplay());
  }, [activeEventId, activeEventType, reducedMotion]);

  // Only reveal a subtle non-blocking buffering indicator if first frame takes >350ms,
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

  const finishPurchaseAuto = useCallback(
    (payload: PassCelebrationPayload) => {
      if (autoDismissedRef.current) return;
      autoDismissedRef.current = true;
      onContinue(payload);
    },
    [onContinue],
  );

  // Safe non-trapping auto-dismiss for purchase celebrations if video errors,
  // reduced-motion is enabled, or strict autoplay prevents playback.
  useEffect(() => {
    if (!celebration || !isPurchase) return;
    if (hasError || reducedMotion) {
      const timer = window.setTimeout(() => {
        finishPurchaseAuto(celebration);
      }, 5700);
      return () => window.clearTimeout(timer);
    }
    if (needsPlayPrompt) {
      const timer = window.setTimeout(() => {
        finishPurchaseAuto(celebration);
      }, 5700);
      return () => window.clearTimeout(timer);
    }
  }, [celebration, isPurchase, hasError, reducedMotion, needsPlayPrompt, finishPurchaseAuto]);

  // Hard failsafe: a stalled media request or a browser that never emits
  // canplay/ended must never leave a purchase celebration blocking the member.
  // Normal playback finishes earlier through onEnded (~5.7s at 1.4x).
  useEffect(() => {
    if (!celebration || !isPurchase) return;
    const timer = window.setTimeout(() => {
      finishPurchaseAuto(celebration);
    }, 7200);
    return () => window.clearTimeout(timer);
  }, [celebration, isPurchase, finishPurchaseAuto]);

  // Body scroll lock, focus trap, Escape key dismissal (redemption only), and focus restoration
  useEffect(() => {
    if (!celebration) return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const focusTimer = window.setTimeout(() => {
      if (!isPurchase) {
        primaryBtnRef.current?.focus();
      }
    }, 30);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (isPurchase) {
          e.preventDefault();
          return;
        }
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
  }, [celebration, isPurchase, onSkip]);

  // Autoplay with single video instance, fast muted-first mobile policy, and clean decoder release
  useEffect(() => {
    if (!celebration) return;
    const video = videoRef.current;
    if (!video) return;

    if (reducedMotion) {
      video.pause();
      setIsLoading(false);
      if (!isPurchase) {
        setNeedsPlayPrompt(true);
      }
      return;
    }

    let cancelled = false;
    let started = false;

    const startPlayback = async () => {
      if (cancelled || started) return;
      started = true;
      // The approved source clip is 7.93s; speed purchase playback to ~5.7s
      // while preserving the full clip and keeping redemption at normal speed.
      video.playbackRate = isPurchase ? 1.4 : 1;

      const startMuted = prefersMutedAutoplay();
      try {
        video.muted = startMuted;
        setIsMuted(startMuted);
        await video.play();
        if (!cancelled) {
          setNeedsPlayPrompt(false);
        }
      } catch {
        // Browser blocked unmuted autoplay: retry muted with accessible unmute toggle
        try {
          video.muted = true;
          setIsMuted(true);
          await video.play();
          if (!cancelled) {
            setNeedsPlayPrompt(false);
          }
        } catch {
          // Strict autoplay block: display explicit accessible Play control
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
      // Also kick off play immediately so browsers with buffered cache start without waiting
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
  }, [celebration, isPurchase, reducedMotion]);

  const handleManualPlay = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    // Purchase celebration never allows replaying after completion
    if (isPurchase && (video.ended || isEnded)) return;
    setIsEnded(false);
    video.playbackRate = isPurchase ? 1.4 : 1;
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
  }, [isPurchase, isEnded]);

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
    if (celebration && celebration.eventType === "purchase") {
      finishPurchaseAuto(celebration);
    }
  }, [celebration, finishPurchaseAuto]);

  const copy = celebration ? PASS_CELEBRATION_COPY[celebration.eventType] : null;

  return (
    <AnimatePresence>
      {celebration && copy && (
        <motion.div
          ref={dialogRef}
          key={`pass-celebration-${celebration.eventType}-${celebration.eventId}`}
          role="dialog"
          aria-modal="true"
          aria-labelledby="pass-celebration-title"
          aria-describedby="pass-celebration-desc"
          data-testid="pass-celebration-overlay"
          data-event-type={celebration.eventType}
          data-event-id={celebration.eventId}
          className="fixed inset-0 z-[97] flex items-center justify-center overflow-hidden bg-midnight/95 md:backdrop-blur-md pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))] px-3 sm:px-6"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{
            opacity: 0,
            transition: { duration: reducedMotion ? 0.12 : 0.24 },
          }}
        >
          {/* Lightweight poster-based ambient backdrop on laptop/desktop (single video decoder only) */}
          {!hasError && (
            <div
              aria-hidden="true"
              className="hidden md:block absolute inset-0 overflow-hidden pointer-events-none"
            >
              <img
                src={PASS_CELEBRATION_POSTER_SRC}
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

          {/* Centered vertical 9:16 cinema frame on desktop & natural vertical fit on mobile */}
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
            {/* Top floating utility bar: audio toggle only for purchase; audio + skip for redemption */}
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

              {!isPurchase && (
                <button
                  type="button"
                  onClick={() => onSkip(celebration)}
                  aria-label="Skip celebration"
                  className="pointer-events-auto h-10 w-10 rounded-full bg-midnight/75 hover:bg-midnight/90 border border-white/20 text-ivory-dim hover:text-ivory flex items-center justify-center transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Vertical 9:16 video stage preserving original content without stretching or cropping */}
            <div className="relative flex-1 min-h-0 w-full flex items-center justify-center bg-midnight/95 overflow-hidden">
              {!hasError ? (
                <div className="relative w-full h-full max-h-[58dvh] md:max-h-[60vh] aspect-[9/16] mx-auto flex items-center justify-center">
                  <video
                    ref={videoRef}
                    poster={PASS_CELEBRATION_POSTER_SRC}
                    playsInline
                    autoPlay
                    preload="auto"
                    muted={isMuted}
                    onLoadedData={handleCanPlay}
                    onCanPlay={handleCanPlay}
                    onPlaying={handleCanPlay}
                    onError={handleVideoError}
                    onEnded={handleVideoEnded}
                    aria-label={copy.videoAriaLabel}
                    data-testid="pass-celebration-video"
                    className="w-full h-full object-contain select-none"
                  >
                    <source src={PASS_CELEBRATION_VIDEO_WEBM_SRC} type="video/webm" />
                    <source src={PASS_CELEBRATION_VIDEO_SRC} type="video/mp4" />
                  </video>

                  {/* Non-blocking subtle buffering indicator (poster frame stays immediately visible) */}
                  {isLoading && showBufferHint && (
                    <div
                      aria-live="polite"
                      className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-2 rounded-full bg-midnight/80 border border-champagne/30 px-3.5 py-1.5"
                    >
                      <span className="h-3.5 w-3.5 rounded-full border-2 border-champagne/30 border-t-champagne animate-spin" />
                      <span className="text-[0.65rem] uppercase tracking-[0.18em] text-champagne whitespace-nowrap">
                        {copy.loadingLabel}
                      </span>
                    </div>
                  )}

                  {/* Explicit Play control ONLY if browser hard-blocks autoplay */}
                  {!isPurchase && !isLoading && needsPlayPrompt && (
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

                  {/* Replay control ONLY for redemption (strictly absent for purchase) */}
                  {!isPurchase && !isLoading && !needsPlayPrompt && isEnded && (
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
                /* Graceful non-blocking error fallback */
                <div
                  data-testid="pass-celebration-video-fallback"
                  className="w-full py-12 px-6 flex flex-col items-center justify-center text-center bg-gradient-to-b from-burgundy-deep/60 via-midnight to-midnight"
                >
                  <div className="h-20 w-20 rounded-full bg-gradient-to-br from-champagne/30 via-rosegold/25 to-burgundy border border-champagne/60 flex items-center justify-center shadow-[0_0_48px_rgba(245,213,160,0.4)] mb-4">
                    <Sparkles className="w-9 h-9 text-champagne" />
                  </div>
                  <p className="text-xs uppercase tracking-[0.26em] text-champagne">
                    {copy.fallbackLabel}
                  </p>
                  <p className="text-xs text-mist mt-2 max-w-xs leading-relaxed">
                    {copy.fallbackBody}
                  </p>
                </div>
              )}
            </div>

            {/* Bottom celebration copy & action bar (purchase auto-dismisses on video end with zero Skip/Continue buttons) */}
            <div className="relative z-10 px-5 sm:px-7 pt-5 pb-5 sm:pb-6 bg-gradient-to-t from-midnight via-midnight/98 to-midnight/90 border-t border-champagne/20 text-center">
              <p className="text-[0.68rem] uppercase tracking-[0.28em] text-champagne flex items-center justify-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" />
                {copy.kicker}
                {celebration.detailLabel ? ` · ${celebration.detailLabel}` : ""}
              </p>

              <h2
                id="pass-celebration-title"
                className="font-display text-lg sm:text-xl leading-snug text-gradient-gold mt-2 tracking-wide"
              >
                {copy.headline}
              </h2>

              <p
                id="pass-celebration-desc"
                className="text-sm text-ivory-dim mt-2 leading-relaxed"
              >
                {getPassCelebrationSubtext(celebration)}
              </p>

              {celebration.detailSubtext && (
                <p className="text-xs text-mist mt-1.5 italic">
                  {celebration.detailSubtext}
                </p>
              )}

              {!isPurchase && (
                <div className="mt-5 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                  <button
                    ref={primaryBtnRef}
                    type="button"
                    onClick={() => onContinue(celebration)}
                    className="btn-gold rounded-full px-6 py-3 min-h-[46px] text-xs sm:text-sm font-semibold tracking-[0.12em] uppercase flex-1"
                  >
                    {copy.continueLabel}
                  </button>
                  <button
                    type="button"
                    onClick={() => onSkip(celebration)}
                    className="btn-ghost rounded-full px-5 py-3 min-h-[44px] text-xs sm:text-sm font-medium tracking-[0.14em] uppercase text-mist hover:text-ivory sm:w-auto"
                  >
                    {copy.skipLabel}
                  </button>
                </div>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}