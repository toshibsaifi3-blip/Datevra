import { Link } from "react-router-dom";
import { Modal } from "./ui";

interface Props {
  open: boolean;
  kind: "likes" | "interests";
  likeLimit?: number;
  interestLimit?: number;
  isFirst24h?: boolean;
  resetsAt?: string;
  onClose: () => void;
}

function formatResetCountdown(iso?: string): string | null {
  if (!iso) return null;
  const targetMs = Date.parse(iso);
  if (!Number.isFinite(targetMs)) return null;
  const diffMs = targetMs - Date.now();
  if (diffMs <= 0) return "shortly";
  const totalMins = Math.ceil(diffMs / 60000);
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours > 0 && mins > 0) return `in ${hours}h ${mins}m`;
  if (hours > 0) return `in ${hours}h`;
  return `in ${mins}m`;
}

/**
 * Shown when a free-tier member hits their like quota (25 in first 24 hours
 * from account creation, then 5 per subsequent 24-hour cycle) or daily
 * profile-interest cap. Paid members are exempt and never see this modal.
 */
export function LimitReachedModal({
  open,
  kind,
  likeLimit,
  interestLimit = 5,
  isFirst24h,
  resetsAt,
  onClose,
}: Props) {
  const isLikes = kind === "likes";
  const resolvedLimit = likeLimit ?? (isFirst24h ? 25 : 5);
  const countdown = formatResetCountdown(resetsAt);

  return (
    <Modal open={open} onClose={onClose} title="Upgrade your membership">
      <div className="space-y-5">
        <div className="rounded-2xl border border-champagne/25 bg-gradient-to-br from-burgundy/40 via-plum/30 to-midnight/80 p-5 text-center">
          <div className="mx-auto mb-3 h-12 w-12 rounded-full border border-champagne/40 bg-champagne/10 flex items-center justify-center text-champagne text-xl">
            ✦
          </div>
          <p className="font-display text-xl text-ivory">
            {isLikes
              ? "You've reached your free like limit"
              : "You've reached today's profile view limit"}
          </p>
          <p className="text-sm text-mist mt-2 leading-relaxed">
            {isLikes ? (
              <>
                Free accounts receive{" "}
                <span className="text-ivory font-medium">25 likes in the first 24 hours</span> and{" "}
                <span className="text-ivory font-medium">5 likes every 24 hours</span> after that.
                You&apos;ve used all{" "}
                <span className="text-ivory font-medium">{resolvedLimit}</span> likes for this
                24-hour cycle
                {countdown ? (
                  <>
                    {" "}
                    — your next 5 free likes unlock{" "}
                    <span className="text-champagne font-medium">{countdown}</span>
                  </>
                ) : null}
                .
              </>
            ) : (
              <>
                Free members can see <span className="text-ivory font-medium">{interestLimit} profiles</span>{" "}
                per day.
              </>
            )}{" "}
            Upgrade to a Datevra membership for unlimited likes, unlimited browsing, and curated
            matchmaking.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            className="btn-ghost rounded-full px-5 min-h-[44px] text-sm"
          >
            Maybe later
          </button>
          <Link
            to="/membership"
            onClick={onClose}
            className="btn-gold rounded-full px-6 min-h-[44px] text-sm font-medium inline-flex items-center justify-center"
          >
            View Membership Plans →
          </Link>
        </div>
      </div>
    </Modal>
  );
}

/**
 * Compact remaining-quota indicator for free members on Discover.
 * Hidden for paid members (unlimited).
 */
export function DailyLimitCounters({
  likesUsed,
  interestsUsed,
  likeLimit,
  interestLimit,
  isFirst24h,
  resetsAt,
  isPaid,
  compact = false,
}: {
  likesUsed: number;
  interestsUsed: number;
  likeLimit: number;
  interestLimit: number;
  isFirst24h?: boolean;
  resetsAt?: string;
  isPaid: boolean;
  compact?: boolean;
}) {
  if (isPaid) return null;
  const likesLeft = Math.max(0, likeLimit - likesUsed);
  const interestsLeft = Math.max(0, interestLimit - interestsUsed);
  const countdown = formatResetCountdown(resetsAt);

  return (
    <div
      className={
        compact
          ? "flex items-center gap-1.5 overflow-x-auto no-scrollbar sm:flex-wrap sm:gap-2 text-[11px] sm:text-xs"
          : "flex flex-wrap items-center gap-2 text-xs"
      }
    >
      <span
        className={`rounded-full border whitespace-nowrap shrink-0 ${
          compact ? "px-2.5 py-0.5 sm:px-3 sm:py-1" : "px-3 py-1"
        } ${
          likesLeft === 0
            ? "border-rosegold/50 bg-rosegold/10 text-rosegold"
            : "border-white/15 bg-white/5 text-ivory-dim"
        }`}
      >
        ♥ {likesLeft}/{likeLimit} likes left
        {isFirst24h ? " (first 24h)" : ""}
        {likesLeft === 0 && countdown ? ` · resets ${countdown}` : ""}
      </span>
      <span
        className={`rounded-full border whitespace-nowrap shrink-0 ${
          compact ? "px-2.5 py-0.5 sm:px-3 sm:py-1" : "px-3 py-1"
        } ${
          interestsLeft === 0
            ? "border-rosegold/50 bg-rosegold/10 text-rosegold"
            : "border-white/15 bg-white/5 text-ivory-dim"
        }`}
      >
        ✦ {interestsLeft}/{interestLimit} profile views left
      </span>
      <Link
        to="/membership"
        className="text-champagne hover:text-ivory underline underline-offset-4 px-1 whitespace-nowrap shrink-0"
      >
        Go unlimited
      </Link>
    </div>
  );
}
