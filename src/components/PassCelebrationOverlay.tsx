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
  PASS_CELEBRATION_COPY,
  PASS_CELEBRATION_VIDEO_SRC,
  type PassCelebrationPayload,
} from "../lib/passCelebration";

export interface PassCelebrationOverlayProps {
  celebration: PassCelebrationPayload | null;
  onContinue: (payload: PassCelebrationPayload) => void;
  onSkip: (payload: PassCelebrationPayload) => void;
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
  const backdropVideoRef = useRef<HTMLVideoElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const [isLoading, setIsLoading] = useState(true);
  const [hasError, setHasError] = useState(false);
  const [needsPlayPrompt, setNeedsPlayPrompt] = useState(false);
  const [isEnded, setIsEnded] = useState(false);
  const [isMuted, setIsMuted] = useState(false);

  const activeEventId = celebration?.eventId ?? null;
  const activeEventType = celebration?.eventType ?? null;
  const isPurchase = activeEventType === "purchase";
  const autoDismissedRef = useRef(false);

  // Reset media state whenever a new celebration event opens
  useEffect(() => {
    if (!activeEventId || !activeEventType) return;
    autoDismissedRef.current = false;
    setIsLoading(true);
    setHasError(false);
    setIsEnded(false);
    setNeedsPlayPrompt(reducedMotion && activeEventType !== "purchase");
    setIsMuted(false);
  }, [activeEventId, activeEventType, reducedMotion]);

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

  // Autoplay with graceful browser policy & prefers-reduced-motion fallback
  useEffect(() => {
    if (!celebration) return;
    const video = videoRef.current;
    if (!video) return;

    if (reducedMotion) {
      video.pause();
      if (!isPurchase) {
        setNeedsPlayPrompt(true);
      }
      return;
    }

    let cancelled = false;

    const startPlayback = async () => {
      try {
        // The approved source clip is 7.93s; speed purchase playback to ~5.7s
        // while preserving the full clip and keeping redemption at normal speed.
        video.playbackRate = isPurchase ? 1.4 : 1;
        if (backdropVideoRef.current) {
          backdropVideoRef.current.playbackRate = video.playbackRate;
        }
        video.muted = false;
        setIsMuted(false);
        await video.play();
        if (!cancelled) {
          setNeedsPlayPrompt(false);
          backdropVideoRef.current?.play().catch(() => undefined);
        }
      } catch {
        // Browser blocked unmuted autoplay: retry muted with accessible unmute toggle
        try {
          video.muted = true;
          setIsMuted(true);
          await video.play();
          if (!cancelled) {
            setNeedsPlayPrompt(false);
            backdropVideoRef.current?.play().catch(() => undefined);
          }
        } catch {
          // Strict autoplay block: display explicit accessible Play control
          if (!cancelled) {
            setNeedsPlayPrompt(true);
          }
        }
      }
    };

    void startPlayback();

    return () => {
      cancelled = true;
      video.pause();
      backdropVideoRef.current?.pause();
    };
  }, [celebration, isPurchase, reducedMotion]);

  const handleManualPlay = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    // Purchase celebration never allows replaying after completion
    if (isPurchase && (video.ended || isEnded)) return;
    setIsEnded(false);
    video.playbackRate = isPurchase ? 1.4 : 1;
    if (backdropVideoRef.current) {
      backdropVideoRef.current.playbackRate = video.playbackRate;
    }
    if (video.ended) {
      video.currentTime = 0;
      if (backdropVideoRef.current) {
        backdropVideoRef.current.currentTime = 0;
      }
    }
    try {
      await video.play();
      setNeedsPlayPrompt(false);
      backdropVideoRef.current?.play().catch(() => undefined);
    } catch {
      try {
        video.muted = true;
        setIsMuted(true);
        await video.play();
        setNeedsPlayPrompt(false);
        backdropVideoRef.current?.play().catch(() => undefined);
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
    setHasError(false);
  }, []);

  const handleVideoError = useCallback(() => {
    setIsLoading(false);
    setHasError(true);
    setNeedsPlayPrompt(false);
  }, []);

  const handleVideoEnded = useCallback(() => {
    setIsEnded(true);
    backdropVideoRef.current?.pause();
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
          className="fixed inset-0 z-[97] flex items-center justify-center overflow-hidden bg-midnight/95 backdrop-blur-2xl pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))] px-3 sm:px-6"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{
            opacity: 0,
            transition: { duration: reducedMotion ? 0.12 : 0.28 },
          }}
        >
          {/* Ambient blurred backdrop extension for laptop/desktop */}
          {!hasError && (
            <div
              aria-hidden="true"
              className="hidden md:block absolute inset-0 overflow-hidden pointer-events-none"
            >
              <video
                ref={backdropVideoRef}
                src={PASS_CELEBRATION_VIDEO_SRC}
                muted
                playsInline
                preload="metadata"
                tabIndex={-1}
                aria-hidden="true"
                className="w-full h-full object-cover scale-110 blur-3xl opacity-30 saturate-125"
              />
              <div className="absolute inset-0 bg-gradient-to-b from-midnight/75 via-burgundy-deep/45 to-midnight/90" />
            </div>
          )}

          {/* Ambient Datevra champagne / rose-gold / burgundy radial glows */}
          <div
            aria-hidden="true"
            className="absolute -top-24 left-1/2 -translate-x-1/2 h-96 w-96 rounded-full bg-champagne/20 blur-[130px] pointer-events-none"
          />
          <div
            aria-hidden="true"
            className="absolute bottom-0 left-1/4 h-80 w-80 rounded-full bg-burgundy/50 blur-[120px] pointer-events-none"
          />
          <div
            aria-hidden="true"
            className="absolute top-1/3 right-[12%] h-64 w-64 rounded-full bg-rosegold/20 blur-[110px] pointer-events-none"
          />

          {/* Centered vertical 9:16 cinema frame on desktop & natural vertical fit on mobile */}
          <motion.div
            className="relative z-10 flex flex-col w-full max-w-[440px] max-h-[calc(100dvh-1.5rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] md:max-h-[90vh] rounded-[2rem] glass-strong glow-border overflow-hidden shadow-[0_28px_90px_rgba(0,0,0,0.65)]"
            initial={
              reducedMotion ? { opacity: 0 } : { scale: 0.94, y: 18, opacity: 0 }
            }
            animate={
              reducedMotion ? { opacity: 1 } : { scale: 1, y: 0, opacity: 1 }
            }
            exit={
              reducedMotion ? { opacity: 0 } : { scale: 0.96, y: 12, opacity: 0 }
            }
            transition={
              reducedMotion
                ? { duration: 0.15 }
                : { type: "spring", damping: 24, stiffness: 230 }
            }
          >
            {/* Top floating utility bar: audio toggle only for purchase; audio + skip for redemption */}
            <div className="absolute top-3 left-3 right-3 z-20 flex items-center justify-between pointer-events-none">
              {!hasError ? (
                <button
                  type="button"
                  onClick={handleToggleMute}
                  aria-label={isMuted ? "Unmute celebration video" : "Mute celebration video"}
                  className="pointer-events-auto h-10 w-10 rounded-full bg-midnight/70 hover:bg-midnight/90 border border-champagne/30 text-ivory flex items-center justify-center backdrop-blur-md transition-colors"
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
                  className="pointer-events-auto h-10 w-10 rounded-full bg-midnight/70 hover:bg-midnight/90 border border-white/20 text-ivory-dim hover:text-ivory flex items-center justify-center backdrop-blur-md transition-colors"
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
                    src={PASS_CELEBRATION_VIDEO_SRC}
                    playsInline
                    autoPlay
                    preload="auto"
                    muted={isMuted}
                    onLoadedData={handleCanPlay}
                    onCanPlay={handleCanPlay}
                    onError={handleVideoError}
                    onEnded={handleVideoEnded}
                    aria-label={copy.videoAriaLabel}
                    data-testid="pass-celebration-video"
                    className="w-full h-full object-contain select-none"
                  />

                  {/* Loading indicator */}
                  {isLoading && (
                    <div
                      aria-live="polite"
                      className="absolute inset-0 flex flex-col items-center justify-center bg-midnight/80 backdrop-blur-sm gap-3 px-6 text-center"
                    >
                      <div className="h-10 w-10 rounded-full border-2 border-champagne/30 border-t-champagne animate-spin" />
                      <p className="text-xs uppercase tracking-[0.24em] text-champagne">
                        {copy.loadingLabel}
                      </p>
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
                      className="absolute bottom-3 right-3 h-10 px-3.5 rounded-full bg-midnight/75 hover:bg-midnight/90 border border-champagne/35 text-xs text-champagne flex items-center gap-1.5 backdrop-blur-md transition-colors"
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
                {copy.subtext}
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