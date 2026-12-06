import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import type { PlanId, Subscription } from "../lib/types";
import { MembershipTierBadge } from "./MembershipTierBadge";

/* ============================== Logo ============================== */

/** Delicate outlined romantic heart motif with subtle pink/lavender neon glow. */
export function OutlinedHeart({
  size = 14,
  className = "",
}: {
  size?: number;
  className?: string;
}) {
  const gradId = useId();
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 18"
      fill="none"
      aria-hidden="true"
      className={`neon-heart-glow shrink-0 ${className}`}
    >
      <defs>
        <linearGradient id={gradId} x1="2" y1="2" x2="18" y2="16" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#f7a9da" />
          <stop offset="52%" stopColor="#e84aa8" />
          <stop offset="100%" stopColor="#c68adb" />
        </linearGradient>
      </defs>
      <path
        d="M10 16.2C9.7 16 2 11.2 2 5.9C2 3.3 4 1.5 6.4 1.5C7.9 1.5 9.2 2.3 10 3.5C10.8 2.3 12.1 1.5 13.6 1.5C16 1.5 18 3.3 18 5.9C18 11.2 10.3 16 10 16.2Z"
        stroke={`url(#${gradId})`}
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Shared Datevra wordmark featuring the delicate glowing outlined heart
 * positioned above and slightly to the right of the wordmark.
 */
export function BrandWordmark({
  text = "DATEVRA",
  className = "font-display text-[1.55rem] leading-none tracking-[0.22em] text-gradient-gold font-semibold",
  heartSize = 13,
}: {
  text?: string;
  className?: string;
  heartSize?: number;
}) {
  return (
    <span className="relative inline-flex items-baseline pr-3.5 pt-1.5 select-none">
      <span className={className}>{text}</span>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -top-0.5 right-0 rotate-[10deg]"
      >
        <OutlinedHeart size={heartSize} />
      </span>
    </span>
  );
}

export function Logo({ size = 38, withWordmark = true }: { size?: number; withWordmark?: boolean }) {
  const goldId = useId();
  const glowId = useId();
  const heartSize = size <= 30 ? 11 : size >= 48 ? 15 : 13;
  return (
    <span className="inline-flex items-center gap-2.5 select-none">
      <svg
        width={size}
        height={size}
        viewBox="0 0 48 48"
        fill="none"
        aria-hidden="true"
        className="shrink-0 drop-shadow-[0_0_10px_rgba(232,74,168,0.38)]"
      >
        <defs>
          <linearGradient id={goldId} x1="0" y1="0" x2="48" y2="48">
            <stop offset="0%" stopColor="#f7a9da" />
            <stop offset="52%" stopColor="#e84aa8" />
            <stop offset="100%" stopColor="#c68adb" />
          </linearGradient>
          <radialGradient id={glowId} cx="50%" cy="40%" r="62%">
            <stop offset="0%" stopColor="#28112f" stopOpacity="0.98" />
            <stop offset="100%" stopColor="#0b0612" stopOpacity="0.98" />
          </radialGradient>
        </defs>
        <circle cx="24" cy="24" r="22" fill={`url(#${glowId})`} stroke={`url(#${goldId})`} strokeWidth="1.6" />
        <circle cx="24" cy="24" r="18.5" stroke={`url(#${goldId})`} strokeWidth="0.7" opacity="0.48" />
        {/* Interlocking D + V monogram */}
        <path
          d="M15 14h6.2c5.4 0 9.3 4.4 9.3 10s-3.9 10-9.3 10H15V14z"
          stroke={`url(#${goldId})`}
          strokeWidth="2.2"
          strokeLinejoin="round"
        />
        <path
          d="M27 15l4.6 9.4L36.5 15"
          stroke={`url(#${goldId})`}
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="31.6" cy="31.5" r="1.7" fill={`url(#${goldId})`} />
      </svg>
      {withWordmark && <BrandWordmark text="DATEVRA" heartSize={heartSize} />}
    </span>
  );
}

/** Restrained glowing outlined-heart divider for major romantic/editorial sections. */
export function HeartDivider({
  className = "my-7",
  heartSize = 15,
  "data-testid": testId,
}: {
  className?: string;
  heartSize?: number;
  "data-testid"?: string;
}) {
  return (
    <div className={`ornament-divider w-full ${className}`} data-testid={testId} aria-hidden="true">
      <OutlinedHeart size={heartSize} />
    </div>
  );
}

/* ============================== Ambient ============================== */

export function PetalField({ count = 14 }: { count?: number }) {
  const reducedMotion = useReducedMotion();
  const isMobile =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(max-width: 767px)").matches;
  const effectiveCount = reducedMotion ? 0 : isMobile ? Math.min(count, 5) : count;

  const petals = useMemo(
    () =>
      Array.from({ length: effectiveCount }, (_, i) => ({
        id: i,
        left: (i * 97) % 100,
        delay: -((i * 37) % 140) / 10,
        duration: 11 + ((i * 53) % 70) / 10,
        size: 7 + ((i * 29) % 8),
        hue: i % 3,
      })),
    [effectiveCount],
  );
  if (effectiveCount === 0) return null;
  return (
    <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden>
      {petals.map((p) => (
        <span
          key={p.id}
          className="absolute top-0 animate-petal-fall"
          style={{
            left: `${p.left}%`,
            animationDelay: `${p.delay}s`,
            animationDuration: `${p.duration}s`,
          }}
        >
          <svg
            width={p.size}
            height={p.size}
            viewBox="0 0 10 10"
            style={{ opacity: 0.5 }}
            aria-hidden
          >
            <path
              d="M5 0C7.5 2.5 8.5 6 5 10 1.5 6 2.5 2.5 5 0z"
              fill={p.hue === 0 ? "#e2a183" : p.hue === 1 ? "#8f2c42" : "#f0dcae"}
            />
          </svg>
        </span>
      ))}
    </div>
  );
}

export function GlowOrbs() {
  return (
    <div
      className="pointer-events-none fixed inset-0 overflow-hidden"
      aria-hidden
      style={{
        background:
          "radial-gradient(540px 440px at 94% 4%, rgba(68, 22, 92, 0.18), transparent 70%), radial-gradient(500px 420px at 4% 96%, rgba(40, 17, 47, 0.34), transparent 72%), radial-gradient(360px 300px at 64% 38%, rgba(232, 74, 168, 0.065), transparent 72%), radial-gradient(300px 260px at 4% 22%, rgba(232, 74, 168, 0.055), transparent 70%)",
      }}
    />
  );
}

/* ============================== Typography ============================== */

export function SectionHead({
  kicker,
  title,
  sub,
  align = "center",
}: {
  kicker: string;
  title: string;
  sub?: string;
  align?: "center" | "left";
}) {
  const alignCls = align === "center" ? "text-center mx-auto" : "text-left";
  return (
    <motion.div
      initial={{ opacity: 0, y: 28 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "-80px" }}
      transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}
      className={`max-w-2xl ${alignCls}`}
    >
      <p className="text-[0.72rem] uppercase tracking-[0.32em] text-rosegold/90">{kicker}</p>
      <h2 className="font-display text-3xl sm:text-4xl md:text-5xl mt-3 text-ivory leading-tight">{title}</h2>
      {sub && <p className="mt-4 text-ivory-dim/90 leading-relaxed">{sub}</p>}
      <HeartDivider className={`mt-6 ${align === "center" ? "max-w-xs mx-auto" : "max-w-xs"}`} />
    </motion.div>
  );
}

export function PageHero({
  kicker,
  title,
  sub,
  children,
}: {
  kicker: string;
  title: string;
  sub?: string;
  children?: ReactNode;
}) {
  return (
    <div className="relative overflow-hidden">
      <div className="absolute inset-0 bg-gradient-to-b from-burgundy-deep/50 via-transparent to-transparent" />
      <div className="relative max-w-6xl mx-auto px-4 sm:px-5 pt-24 pb-10 md:pt-36 md:pb-20 text-center">
        <motion.p
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          className="text-[0.72rem] uppercase tracking-[0.32em] text-rosegold/90"
        >
          {kicker}
        </motion.p>
        <motion.h1
          initial={{ opacity: 0, y: 26 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.1, duration: 0.8, ease: [0.22, 1, 0.36, 1] }}
          className="font-display text-3xl sm:text-5xl md:text-6xl mt-4 text-ivory leading-tight"
        >
          {title}
        </motion.h1>
        {sub && (
          <motion.p
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.22, duration: 0.7 }}
            className="mt-5 max-w-2xl mx-auto text-ivory-dim/90 leading-relaxed"
          >
            {sub}
          </motion.p>
        )}
        {children && <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.35 }}>{children}</motion.div>}
      </div>
    </div>
  );
}

/* ============================== Primitives ============================== */

export function Avatar({
  name,
  size = 64,
  ring = false,
  ringClassName,
  photo,
}: {
  name: string;
  size?: number;
  ring?: boolean;
  /** Optional custom ring styling (e.g. tier-matched avatar accent) */
  ringClassName?: string;
  /** Optional profile photo URL — falls back to initials when absent or broken. */
  photo?: string;
}) {
  const [imgOk, setImgOk] = useState(true);
  useEffect(() => setImgOk(true), [photo]);
  const initials = name
    .split(" ")
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
  const hues = [
    "from-burgundy to-burgundy-deep",
    "from-[#7a3b2e] to-[#3d1a12]",
    "from-[#5c2540] to-[#2c1020]",
    "from-[#6e4a1b] to-[#3a2410]",
  ];
  const hue = useMemo(() => {
    let h = 0;
    for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 997;
    return hues[h % hues.length];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name]);
  const resolvedRing =
    ringClassName ??
    (ring ? "ring-2 ring-rosegold/60 ring-offset-2 ring-offset-midnight" : "");
  return (
    <div
      className={`relative shrink-0 rounded-full bg-gradient-to-br ${hue} flex items-center justify-center font-display font-semibold text-champagne ${resolvedRing}`}
      style={{ width: size, height: size, fontSize: size * 0.38 }}
      aria-hidden
    >
      {photo && imgOk ? (
        <img
          src={photo}
          alt=""
          width={size}
          height={size}
          className="h-full w-full rounded-full object-cover"
          loading="lazy"
          decoding="async"
          onError={() => setImgOk(false)}
        />
      ) : (
        initials
      )}
      <span className="absolute inset-0 rounded-full border border-white/10" />
    </div>
  );
}

export function Badge({
  children,
  tone = "gold",
}: {
  children: ReactNode;
  tone?: "gold" | "rose" | "muted" | "green";
}) {
  const tones: Record<string, string> = {
    gold: "border-champagne/40 text-champagne bg-champagne/10",
    rose: "border-rosegold/40 text-rosegold bg-rosegold/10",
    muted: "border-white/15 text-ivory-dim bg-white/5",
    green: "border-emerald-300/40 text-emerald-200 bg-emerald-400/10",
  };
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 text-[0.72rem] tracking-wide ${tones[tone]}`}
    >
      {children}
    </span>
  );
}

export function PlanBadge({
  plan,
  planExpiresAt,
  subscription,
  size = "md",
}: {
  plan: PlanId | null;
  planExpiresAt?: string | null;
  subscription?: Subscription | null;
  size?: "xs" | "sm" | "md";
}) {
  return (
    <MembershipTierBadge
      plan={plan}
      planExpiresAt={planExpiresAt}
      subscription={subscription}
      size={size}
    />
  );
}

export function EmptyState({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      className="glass glow-border rounded-3xl px-5 sm:px-8 py-10 sm:py-14 text-center max-w-md mx-auto"
    >
      <div className="mx-auto mb-5 h-16 w-16 rounded-full bg-gradient-to-br from-burgundy/80 to-burgundy-deep flex items-center justify-center border border-rosegold/40 shadow-[0_0_24px_-4px_rgba(255,61,154,0.45)]">
        <OutlinedHeart size={24} />
      </div>
      <h3 className="font-display text-2xl text-ivory">{title}</h3>
      <p className="mt-2 text-sm text-ivory-dim/85 leading-relaxed">{body}</p>
      {action && <div className="mt-6">{action}</div>}
    </motion.div>
  );
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`skeleton rounded-2xl ${className}`} />;
}

export function Stat({
  label,
  value,
  sub,
  valueClassName = "text-2xl sm:text-4xl",
}: {
  label: string;
  value: string | number;
  sub?: string;
  valueClassName?: string;
}) {
  return (
    <div className="glass rounded-2xl p-4 sm:p-5 card-hover min-w-0">
      <p className="text-[0.7rem] uppercase tracking-[0.24em] text-mist">{label}</p>
      <p className={`font-display ${valueClassName} mt-2 text-gradient-gold font-semibold break-words`}>{value}</p>
      {sub && <p className="text-xs text-ivory-dim/80 mt-1">{sub}</p>}
    </div>
  );
}

/* ============================== Modal ============================== */

export function Modal({
  open,
  onClose,
  title,
  children,
  wide = false,
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  wide?: boolean;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    const fn = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    if (open) window.addEventListener("keydown", fn);
    return () => window.removeEventListener("keydown", fn);
  }, [open, onClose]);

  useEffect(() => {
    if (open) {
      previousFocusRef.current = document.activeElement as HTMLElement | null;
      const frame = requestAnimationFrame(() => {
        panelRef.current?.focus({ preventScroll: true });
      });
      return () => cancelAnimationFrame(frame);
    } else if (previousFocusRef.current) {
      previousFocusRef.current.focus?.({ preventScroll: true });
      previousFocusRef.current = null;
    }
  }, [open]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-[90] flex items-center justify-center p-3 sm:p-4 bg-[#050209]/80 backdrop-blur-sm"
          onClick={onClose}
          role="dialog"
          aria-modal="true"
          aria-labelledby={title ? titleId : undefined}
        >
          <motion.div
            ref={panelRef}
            tabIndex={-1}
            initial={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.94, y: 24 }}
            animate={reducedMotion ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.95, y: 12 }}
            transition={reducedMotion ? { duration: 0.1 } : { type: "spring", damping: 26, stiffness: 300 }}
            className={`glass-strong glow-border rounded-3xl p-5 sm:p-6 md:p-8 w-full ${wide ? "max-w-2xl" : "max-w-md"} max-h-[90dvh] overflow-y-auto focus:outline-none`}
            onClick={(e) => e.stopPropagation()}
          >
            {title && (
              <div className="flex items-start justify-between gap-3 mb-5">
                <h3 id={titleId} className="font-display text-xl sm:text-2xl text-ivory min-w-0 break-words">{title}</h3>
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[44px] min-w-[44px] shrink-0 -mr-2 -mt-2 flex items-center justify-center rounded-xl text-mist hover:text-ivory active:bg-white/10 transition-colors text-2xl leading-none touch-manipulation"
                  aria-label="Close"
                >
                  ×
                </button>
              </div>
            )}
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/* ============================== Toast ============================== */

interface Toast {
  id: number;
  message: string;
  tone: "gold" | "rose";
}

const ToastContext = createContext<{ toast: (message: string, tone?: Toast["tone"]) => void }>({
  toast: () => {},
});

export function useToast() {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const idRef = useRef(0);

  const toast = useCallback((message: string, tone: Toast["tone"] = "gold") => {
    const id = ++idRef.current;
    setToasts((t) => [...t, { id, message, tone }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3600);
  }, []);

  const value = useMemo(() => ({ toast }), [toast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="fixed bottom-[calc(5.25rem+env(safe-area-inset-bottom))] lg:bottom-6 left-1/2 -translate-x-1/2 z-[100] flex flex-col items-center gap-2 pointer-events-none px-4 w-full max-w-md">
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div
              key={t.id}
              initial={{ opacity: 0, y: 24, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: 0.96 }}
              className={`glass-strong rounded-full px-5 py-3 text-sm border ${
                t.tone === "gold"
                  ? "border-rosegold/45 text-ivory shadow-[0_0_26px_-6px_rgba(255,61,154,0.45)]"
                  : "border-burgundy-soft/65 text-ivory shadow-[0_0_26px_-6px_rgba(157,91,214,0.45)]"
              }`}
            >
              {t.message}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  );
}

/* ============================== Form bits ============================== */

export function Field({
  label,
  children,
  hint,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
}) {
  return (
    <label className="block">
      <span className="text-[0.72rem] uppercase tracking-[0.2em] text-ivory-dim/80">{label}</span>
      <div className="mt-1.5">{children}</div>
      {hint && <span className="block mt-1 text-xs text-mist/85">{hint}</span>}
    </label>
  );
}

export const inputCls =
  "input-lux w-full rounded-xl px-4 py-3 min-h-[44px] text-base touch-manipulation";

export function Reveal({
  children,
  delay = 0,
  className = "",
}: {
  children: ReactNode;
  delay?: number;
  className?: string;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 32 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "-60px" }}
      transition={{ duration: 0.7, delay, ease: [0.22, 1, 0.36, 1] }}
      className={`min-w-0 ${className}`}
    >
      {children}
    </motion.div>
  );
}