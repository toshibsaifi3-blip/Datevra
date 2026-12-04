import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import type { MembershipTierKey } from "../lib/membershipTier";

const SEEN_PREFIX = "datevra_select_mug_seen_v1:";
const PENDING_PREFIX = "datevra_select_mug_pending_v1:";

function safeGet(key: string): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, value);
    }
  } catch {
    /* ignore storage quota / privacy errors */
  }
}

function safeRemove(key: string): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(key);
    }
  } catch {
    /* ignore */
  }
}

/**
 * Returns whether the Select coffee-mug keychain landing animation has already
 * been played for this user + activation key.
 */
export function hasSeenSelectKeychain(userId: string, activationKey: string): boolean {
  if (!userId || !activationKey) return false;
  return safeGet(`${SEEN_PREFIX}${userId}:${activationKey}`) === "1";
}

/**
 * Marks a Select activation's keychain animation as shown so it never replays
 * on subsequent visits or reloads.
 */
export function markSelectKeychainSeen(userId: string, activationKey: string): void {
  if (!userId || !activationKey) return;
  safeSet(`${SEEN_PREFIX}${userId}:${activationKey}`, "1");
  const pending = safeGet(`${PENDING_PREFIX}${userId}`);
  if (pending === activationKey) {
    safeRemove(`${PENDING_PREFIX}${userId}`);
  }
}

/**
 * Queues the Select coffee-mug keychain animation for a newly verified Select
 * membership purchase or pass redemption (idempotent per activationKey).
 */
export function markSelectKeychainPending(userId: string, activationKey: string): void {
  if (!userId || !activationKey) return;
  if (hasSeenSelectKeychain(userId, activationKey)) return;
  safeSet(`${PENDING_PREFIX}${userId}`, activationKey);
}

/**
 * Reads any pending (unplayed) Select activation key for a user.
 */
export function getPendingSelectKeychain(userId: string): string | null {
  if (!userId) return null;
  const key = safeGet(`${PENDING_PREFIX}${userId}`);
  if (!key) return null;
  if (hasSeenSelectKeychain(userId, key)) {
    safeRemove(`${PENDING_PREFIX}${userId}`);
    return null;
  }
  return key;
}

/**
 * Pure helper to determine whether the Select coffee-mug animation should play
 * right now (used by both the component and unit tests).
 */
export function shouldTriggerSelectMugAnimation(params: {
  userId: string;
  activeTierKey: MembershipTierKey;
  activationKey: string | null | undefined;
}): { shouldShowCharm: boolean; shouldAnimate: boolean; resolvedKey: string | null } {
  const { userId, activeTierKey, activationKey } = params;
  if (activeTierKey !== "select" || !userId) {
    return { shouldShowCharm: false, shouldAnimate: false, resolvedKey: null };
  }
  const pendingKey = getPendingSelectKeychain(userId);
  const resolvedKey = pendingKey || (activationKey ? String(activationKey).trim() : null);
  if (!resolvedKey) {
    return { shouldShowCharm: true, shouldAnimate: false, resolvedKey: null };
  }
  // Animate ONLY when freshly pending (new Select purchase/redemption) and not yet seen.
  const shouldAnimate = Boolean(pendingKey && !hasSeenSelectKeychain(userId, pendingKey));
  return { shouldShowCharm: true, shouldAnimate, resolvedKey };
}

/**
 * Datevra-styled luxury coffee mug SVG artwork.
 * When `showKeychainRing` is true, renders the rose-gold clasp & split ring on top.
 */
function DatevraCoffeeMugSvg({
  showKeychainRing,
  size,
  showSteam = false,
  idPrefix,
}: {
  showKeychainRing: boolean;
  size: number;
  showSteam?: boolean;
  idPrefix: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 80 88"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className="overflow-visible select-none"
    >
      <defs>
        <linearGradient id={`${idPrefix}-ring`} x1="24" y1="2" x2="54" y2="24" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFE5C2" />
          <stop offset="50%" stopColor="#C5A4FF" />
          <stop offset="100%" stopColor="#FF3D9A" />
        </linearGradient>
        <linearGradient id={`${idPrefix}-cup`} x1="16" y1="30" x2="58" y2="76" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3B1A6A" />
          <stop offset="52%" stopColor="#241044" />
          <stop offset="100%" stopColor="#140928" />
        </linearGradient>
        <linearGradient id={`${idPrefix}-rim`} x1="16" y1="30" x2="58" y2="38" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFB5D5" />
          <stop offset="50%" stopColor="#C5A4FF" />
          <stop offset="100%" stopColor="#FF3D9A" />
        </linearGradient>
        <linearGradient id={`${idPrefix}-coffee`} x1="20" y1="31" x2="54" y2="39" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#8E563B" />
          <stop offset="60%" stopColor="#5C3323" />
          <stop offset="100%" stopColor="#3E1F16" />
        </linearGradient>
      </defs>

      {/* Delicate aromatic steam wisps for the large mug phase */}
      {showSteam && (
        <g opacity="0.82">
          <path
            d="M30 24C28 19 32 16 30 10"
            stroke={`url(#${idPrefix}-rim)`}
            strokeWidth="2.1"
            strokeLinecap="round"
          />
          <path
            d="M38 22C36 16 41 12 38 6"
            stroke="#FFE5C2"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          <path
            d="M46 24C44 19 48 16 46 11"
            stroke={`url(#${idPrefix}-rim)`}
            strokeWidth="2"
            strokeLinecap="round"
          />
        </g>
      )}

      {/* Keychain split-ring + jump link */}
      {showKeychainRing && (
        <g>
          <circle
            cx="38"
            cy="11"
            r="8"
            stroke={`url(#${idPrefix}-ring)`}
            strokeWidth="2.6"
            fill="none"
          />
          <circle
            cx="38"
            cy="11"
            r="5.6"
            stroke="rgba(255,255,255,0.35)"
            strokeWidth="0.9"
            fill="none"
          />
          <path
            d="M38 19V28"
            stroke={`url(#${idPrefix}-ring)`}
            strokeWidth="2.4"
            strokeLinecap="round"
          />
          <circle cx="38" cy="27.5" r="2.6" fill="#FFB5D5" stroke="#241044" strokeWidth="1" />
        </g>
      )}

      {/* Cup handle */}
      <path
        d="M55 41H61.5C66.2 41 69.5 44.6 69.5 49.5C69.5 54.4 66.2 58.2 61.5 58.2H54.5"
        stroke={`url(#${idPrefix}-rim)`}
        strokeWidth="4.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />

      {/* Cup body */}
      <path
        d="M18 35C18 33.3 19.3 32 21 32H55C56.7 32 58 33.3 58 35V55C58 66 49.5 74 38 74C26.5 74 18 66 18 55V35Z"
        fill={`url(#${idPrefix}-cup)`}
        stroke={`url(#${idPrefix}-rim)`}
        strokeWidth="2.4"
      />

      {/* Rim & espresso surface */}
      <ellipse
        cx="38"
        cy="34.5"
        rx="18.5"
        ry="4.8"
        fill={`url(#${idPrefix}-coffee)`}
        stroke={`url(#${idPrefix}-rim)`}
        strokeWidth="1.6"
      />
      {/* Latte heart art */}
      <path
        d="M38 36.7C38 36.7 33.8 34.4 33.8 33C33.8 32.1 34.6 31.6 35.5 31.8C36.3 31.9 37.2 32.5 38 33.2C38.8 32.5 39.7 31.9 40.5 31.8C41.4 31.6 42.2 32.1 42.2 33C42.2 34.4 38 36.7 38 36.7Z"
        fill="#FFE5C2"
        opacity="0.9"
      />

      {/* Subtle Select emblem star on mug front */}
      <path
        d="M38 47L39.6 51.4L44 53L39.6 54.6L38 59L36.4 54.6L32 53L36.4 51.4L38 47Z"
        fill="#FFB5D5"
        opacity="0.92"
      />

      {/* Glass highlight arc */}
      <path
        d="M23.5 41.5V54C23.5 60 26.5 64.5 31 67"
        stroke="rgba(255,255,255,0.22)"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
    </svg>
  );
}

export interface SelectMugKeychainProps {
  userId: string;
  activeTierKey: MembershipTierKey;
  activationKey?: string | null;
  className?: string;
}

/**
 * Select Pass Coffee Mug Keychain Animation & Hanging Charm.
 *
 * Mounts immediately beside the final letter of the member's displayed name.
 * - Renders ONLY when activeTierKey === "select" (Select Pass / connect).
 * - On fresh Select activation (idempotent per userId + activationKey),
 *   plays a smooth Datevra-styled sequence:
 *     1. Large luminous coffee mug center-stage
 *     2. Shrinks and transforms into a miniature coffee-mug keychain
 *     3. Glides to land and hang gently beside the final letter of the name
 * - On subsequent visits, skips the flight and displays the subtle hanging
 *   miniature coffee-mug keychain charm without replaying.
 */
export default function SelectMugKeychain({
  userId,
  activeTierKey,
  activationKey,
  className = "",
}: SelectMugKeychainProps) {
  const reducedMotion = Boolean(useReducedMotion());
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const [phase, setPhase] = useState<"idle" | "large" | "flying" | "settled">("idle");
  const [targetPoint, setTargetPoint] = useState<{ x: number; y: number } | null>(null);
  const [justLanded, setJustLanded] = useState(false);

  const decision = shouldTriggerSelectMugAnimation({
    userId,
    activeTierKey,
    activationKey,
  });

  useEffect(() => {
    if (!decision.shouldShowCharm) {
      setPhase("idle");
      return;
    }

    if (!decision.shouldAnimate || !decision.resolvedKey) {
      setPhase("settled");
      return;
    }

    const activeKey = decision.resolvedKey;

    if (reducedMotion) {
      markSelectKeychainSeen(userId, activeKey);
      setPhase("settled");
      return;
    }

    setPhase("large");

    const t1 = window.setTimeout(() => {
      if (anchorRef.current) {
        const rect = anchorRef.current.getBoundingClientRect();
        setTargetPoint({
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
        });
      }
      setPhase("flying");
    }, 950);

    const t2 = window.setTimeout(() => {
      markSelectKeychainSeen(userId, activeKey);
      setPhase("settled");
      setJustLanded(true);
    }, 2050);

    const t3 = window.setTimeout(() => {
      setJustLanded(false);
    }, 3400);

    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
    };
  }, [decision.shouldShowCharm, decision.shouldAnimate, decision.resolvedKey, reducedMotion, userId]);

  useLayoutEffect(() => {
    if (phase !== "flying") return;
    const updateRect = () => {
      if (!anchorRef.current) return;
      const rect = anchorRef.current.getBoundingClientRect();
      setTargetPoint({
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      });
    };
    updateRect();
    window.addEventListener("resize", updateRect);
    return () => window.removeEventListener("resize", updateRect);
  }, [phase]);

  if (!decision.shouldShowCharm) return null;

  const viewportCenterX = typeof window !== "undefined" ? window.innerWidth / 2 : 0;
  const viewportCenterY = typeof window !== "undefined" ? window.innerHeight / 2 : 0;
  const deltaX = targetPoint ? targetPoint.x - viewportCenterX : 0;
  const deltaY = targetPoint ? targetPoint.y - viewportCenterY : 0;

  return (
    <>
      {/* Inline hanging miniature keychain anchor right beside the final letter of the name */}
      <span
        ref={anchorRef}
        data-testid="select-mug-keychain"
        data-tier="select"
        title="Select Pass Member"
        aria-label="Select Pass coffee mug keychain"
        className={`inline-flex items-center align-baseline ml-1 translate-y-[0.12em] select-none ${className}`}
      >
        <motion.span
          style={{ transformOrigin: "50% 10%" }}
          initial={false}
          animate={
            phase === "settled"
              ? justLanded
                ? {
                    opacity: 1,
                    scale: 1,
                    rotate: [18, -13, 8, -4, 0],
                  }
                : { opacity: 1, scale: 1, rotate: 0 }
              : { opacity: 0, scale: 0.4 }
          }
          whileHover={reducedMotion ? undefined : { rotate: [0, 12, -9, 4, 0] }}
          transition={
            justLanded
              ? { duration: 1.15, ease: "easeOut" }
              : { duration: 0.35, ease: "easeOut" }
          }
          className="inline-flex items-center justify-center drop-shadow-[0_4px_10px_rgba(255,61,154,0.42)]"
        >
          <DatevraCoffeeMugSvg
            showKeychainRing={true}
            size={26}
            showSteam={false}
            idPrefix={`charm-${userId.slice(0, 6)}`}
          />
        </motion.span>
      </span>

      {/* Non-blocking celebratory transformation sequence on first Select activation */}
      <AnimatePresence>
        {(phase === "large" || phase === "flying") && (
          <motion.div
            key="select-mug-stage"
            data-testid="select-mug-animation-stage"
            aria-hidden="true"
            className="fixed inset-0 z-[85] pointer-events-none flex items-center justify-center"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.25 } }}
          >
            {/* Soft radial champagne/rose glow during large-mug intro */}
            <motion.div
              className="absolute h-64 w-64 rounded-full bg-rosegold/20 blur-[90px]"
              initial={{ opacity: 0, scale: 0.7 }}
              animate={
                phase === "large"
                  ? { opacity: 0.9, scale: 1.1 }
                  : { opacity: 0, scale: 0.4 }
              }
              transition={{ duration: 0.7, ease: "easeOut" }}
            />

            <motion.div
              initial={{ scale: 0.55, opacity: 0, x: 0, y: 18, rotate: -6 }}
              animate={
                phase === "large"
                  ? { scale: 1, opacity: 1, x: 0, y: 0, rotate: 0 }
                  : {
                      scale: 0.18,
                      opacity: 0.95,
                      x: deltaX,
                      y: deltaY,
                      rotate: 12,
                    }
              }
              exit={{ opacity: 0, scale: 0.14 }}
              transition={
                phase === "large"
                  ? { type: "spring", stiffness: 180, damping: 18 }
                  : { duration: 1.05, ease: [0.22, 1, 0.36, 1] }
              }
              className="relative flex flex-col items-center drop-shadow-[0_24px_60px_rgba(255,61,154,0.45)]"
            >
              <DatevraCoffeeMugSvg
                showKeychainRing={phase === "flying"}
                size={156}
                showSteam={phase === "large"}
                idPrefix={`hero-${userId.slice(0, 6)}`}
              />
              {phase === "large" && (
                <motion.span
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ delay: 0.2, duration: 0.4 }}
                  className="mt-2 rounded-full border border-champagne/40 bg-midnight/85 px-4 py-1 text-[0.68rem] uppercase tracking-[0.26em] text-champagne backdrop-blur-md"
                >
                  Select Pass Active
                </motion.span>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
