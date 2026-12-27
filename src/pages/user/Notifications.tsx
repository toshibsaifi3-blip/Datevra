import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { LockKeyhole, MessageCircle, X } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { useAsync, useBackend } from "../../lib/data";
import { EmptyState, Modal, Reveal, Skeleton, useToast } from "../../components/ui";
import { timeAgo, useDbRefresh } from "./shared";
import type { AppNotification, NotificationKind } from "../../lib/types";

const KIND_ICON: Record<NotificationKind, string> = {
  match: "♥",
  like: "✦",
  message: "✉",
  membership: "❖",
  payment: "₹",
  experience: "☕",
  booking: "◈",
  safety: "⚠",
  system: "✦",
  match_proposal: "💌",
  pass: "🎟",
  date_offer: "🥂",
  date_invitation: "✉",
};

/** Extract invitation ID for accepted member Date Invitation notifications. */
function extractAcceptedDateInviteId(n: AppNotification): string | null {
  if (n.kind !== "date_invitation" || !n.link) return null;
  if (!/accepted your date invitation/i.test(n.title)) return null;
  try {
    const parsed = new URL(n.link, "https://datevra.local");
    if (parsed.pathname !== "/bookings") return null;
    const id = parsed.searchParams.get("memberInvite")?.trim();
    return id || null;
  } catch {
    return null;
  }
}

// A walkthrough lives outside the notification feed and never affects unread counts.
function LikePreview({ userId }: { userId: string }) {
  const storageKey = `datevra:like-preview-dismissed:${userId}`;
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(storageKey) === "yes"; } catch { return false; }
  });
  const tick = useDbRefresh("likes", "subscriptions");
  const { data: eligible, loading, error } = useAsync(async (backend) => {
    if (dismissed) return false;
    const summary = await backend.getReceivedLikesSummary(userId);
    return !summary.isPaid && summary.totalCount === 0;
  }, [userId, tick, dismissed], false);

  if (dismissed || loading || error || !eligible) return null;
  const dismiss = () => {
    setDismissed(true);
    try { localStorage.setItem(storageKey, "yes"); } catch { /* Dismiss for this visit. */ }
  };

  return (
    <>
      <aside aria-label="Likes preview" className="mb-5 glass rounded-2xl border border-rosegold/25 flex items-start">
        <button type="button" onClick={() => setOpen(true)} className="flex-1 min-w-0 flex items-start gap-3 p-4 pr-0 text-left">
          <span aria-hidden="true" className="grid place-items-center shrink-0 w-11 h-11 rounded-full border border-rosegold/30 bg-gradient-to-br from-burgundy to-burgundy-deep text-champagne text-lg">
            *
          </span>
          <span>
            <span className="block text-xs uppercase tracking-[0.13em] font-semibold text-champagne">Likes preview</span>
            <span className="block mt-1.5 text-ivory font-medium">Someone liked your profile</span>
            <span className="block mt-2 text-sm font-medium text-rosegold">Upgrade to see who likes you →</span>
          </span>
        </button>
        <button type="button" aria-label="Dismiss Likes preview" onClick={dismiss} className="grid place-items-center w-11 h-11 text-mist hover:text-ivory">
          <X size={16} aria-hidden="true" />
        </button>
      </aside>
      <Modal open={open} onClose={() => setOpen(false)} title="Likes preview">
        <div className="text-center space-y-5">
          <div className="w-20 h-20 mx-auto rounded-full bg-gradient-to-br from-rosegold/40 to-burgundy border border-rosegold/30 grid place-items-center">
            <LockKeyhole size={30} className="text-champagne" aria-hidden="true" />
          </div>
          <p className="text-ivory-dim leading-relaxed">
            You have no pending likes right now. When someone likes your profile, a membership lets you see who it is.
          </p>
          <Link to="/membership" className="btn-gold rounded-full px-6 py-3 min-h-[46px] inline-flex items-center justify-center text-sm font-semibold">
            Upgrade to see who likes you
          </Link>
        </div>
      </Modal>
    </>
  );
}

export default function Notifications() {
  const { user } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const db = useBackend();
  const tick = useDbRefresh("notifications", "matches", "blocks", "likes", "subscriptions");
  const [openingChatNotifId, setOpeningChatNotifId] = useState<string | null>(null);

  const {
    data: notifs,
    loading,
    error,
    refresh,
  } = useAsync(
    (b) =>
      user
        ? b.notificationsFor(user.id)
        : Promise.resolve([] as AppNotification[]),
    [user?.id, tick],
    [] as AppNotification[],
  );
  const unread = notifs.filter((n) => !n.read).length;

  if (!user) return null;

  const markReadSilently = async (id: string) => {
    try {
      await db.markNotificationRead(id);
      refresh();
    } catch {
      /* non-fatal — still navigate */
    }
  };

  const open = async (id: string, link?: string) => {
    await markReadSilently(id);
    if (link) navigate(link);
  };

  const openInviteAction = async (
    notifId: string,
    inviteId: string,
    action: "reserve" | "manage",
  ) => {
    await markReadSilently(notifId);
    navigate(`/bookings?memberInvite=${encodeURIComponent(inviteId)}&action=${action}`);
  };

  const openInviteChat = async (notifId: string, inviteId: string) => {
    if (openingChatNotifId) return;
    setOpeningChatNotifId(notifId);
    try {
      await markReadSilently(notifId);
      const conv = await db.openDateInvitationChat(inviteId, user.id);
      navigate(`/chat?c=${encodeURIComponent(conv.id)}`);
    } catch (e) {
      toast(
        e instanceof Error ? e.message : "Could not open chat for this invitation.",
        "rose",
      );
    } finally {
      setOpeningChatNotifId(null);
    }
  };

  const markAll = async () => {
    try {
      await db.markAllNotificationsRead(user.id);
      refresh();
      toast("All notifications marked as read.");
    } catch (e) {
      toast(
        e instanceof Error ? e.message : "Couldn't update notifications.",
        "rose",
      );
    }
  };

  return (
    <div className="max-w-3xl mx-auto px-0 sm:px-4 py-2 sm:py-6">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <div>
          <p className="text-[0.72rem] uppercase tracking-[0.28em] text-rosegold">Notifications</p>
          <h1 className="font-display text-3xl text-ivory mt-1">
            {unread > 0 ? `${unread} unread` : "All caught up"}
          </h1>
        </div>
        {unread > 0 && (
          <button onClick={markAll} className="btn-ghost rounded-full px-5 min-h-[44px] text-sm shrink-0">
            Mark all read
          </button>
        )}
      </div>

      {!loading && !error && !notifs.some(n => n.kind === "like" && !n.read) && (
        <LikePreview key={user.id} userId={user.id} />
      )}

      {loading ? (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-20" />
          ))}
        </div>
      ) : error ? (
        <p className="text-sm text-rosegold">
          Couldn't load notifications: {error}
        </p>
      ) : notifs.length === 0 ? (
        <EmptyState
          title="Nothing here yet"
          body="Matches, likes, messages and booking updates will appear in your notification centre."
        />
      ) : (
        <div className="space-y-3">
          {notifs.map((n) => {
            if (n.kind === "like" && n.link === "/likes?reminder=pending") {
              return (
                <Reveal key={n.id}>
                  <article className="glass border border-rosegold/30 rounded-2xl p-4">
                    <button type="button" onClick={() => open(n.id, n.link)} className="w-full text-left">
                      <span className="flex items-center gap-2 text-xs font-medium text-champagne">
                        Like reminder · {timeAgo(n.createdAt)}
                        {!n.read && <span className="h-2 w-2 rounded-full bg-rosegold" />}
                      </span>
                      <span className="block mt-1 text-ivory font-medium">{n.title}</span>
                      <span className="block mt-1 text-sm text-ivory-dim">Upgrade to see who liked you.</span>
                    </button>
                    <button
                      type="button"
                      className="btn-gold mt-3 rounded-full px-5 min-h-[44px] text-sm font-semibold"
                      onClick={() => open(n.id, "/membership")}
                    >
                      Upgrade to unlock
                    </button>
                  </article>
                </Reveal>
              );
            }
            const acceptedInviteId = extractAcceptedDateInviteId(n);
            if (acceptedInviteId) {
              const isChatBusy = openingChatNotifId === n.id;
              return (
                <Reveal key={n.id}>
                  <div
                    className={`w-full text-left glass rounded-2xl p-4 border border-rosegold/25 transition-colors hover:border-rosegold/45 ${
                      n.read ? "opacity-85" : ""
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => open(n.id, n.link)}
                      className="w-full text-left flex gap-4 items-start"
                    >
                      <span className="shrink-0 h-11 w-11 rounded-full bg-gradient-to-br from-burgundy to-burgundy-deep border border-rosegold/30 flex items-center justify-center text-champagne text-lg">
                        {KIND_ICON[n.kind]}
                      </span>
                      <span className="flex-1 min-w-0">
                        <span className="flex items-center gap-2">
                          <span className="text-ivory font-medium text-[0.95rem]">{n.title}</span>
                          {!n.read && <span className="h-2 w-2 rounded-full bg-rosegold shrink-0" />}
                        </span>
                        <span className="block text-sm text-ivory-dim/90 mt-0.5">
                          Choose Make a Reservation, Manage by Own, or Chat to plan your date.
                        </span>
                        <span className="block text-xs text-mist/70 mt-1">{timeAgo(n.createdAt)}</span>
                      </span>
                      <span className="text-rosegold shrink-0 self-center">→</span>
                    </button>

                    <div className="mt-3.5 pt-3.5 border-t border-white/10 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <button
                        type="button"
                        disabled={isChatBusy}
                        onClick={() => openInviteAction(n.id, acceptedInviteId, "reserve")}
                        className="btn-gold rounded-full px-3.5 py-2.5 min-h-[42px] text-xs font-semibold tracking-wide disabled:opacity-50"
                      >
                        MAKE A RESERVATION
                      </button>
                      <button
                        type="button"
                        disabled={isChatBusy}
                        onClick={() => openInviteAction(n.id, acceptedInviteId, "manage")}
                        className="btn-ghost rounded-full px-3.5 py-2.5 min-h-[42px] text-xs font-semibold tracking-wide disabled:opacity-50"
                      >
                        MANAGE BY OWN
                      </button>
                      <button
                        type="button"
                        disabled={isChatBusy}
                        onClick={() => openInviteChat(n.id, acceptedInviteId)}
                        className="inline-flex items-center justify-center gap-1.5 rounded-full px-3.5 py-2.5 min-h-[42px] text-xs font-semibold tracking-wide text-ivory border border-[#ec4899]/55 bg-gradient-to-r from-[#2c103b]/95 via-[#3d1247]/95 to-[#2c103b]/95 shadow-[0_0_20px_-6px_rgba(236,72,153,0.5)] hover:border-[#f472b6]/80 hover:shadow-[0_0_26px_-4px_rgba(236,72,153,0.68)] transition-all disabled:opacity-50"
                      >
                        <MessageCircle size={14} aria-hidden="true" className="text-[#f472b6] shrink-0" />
                        <span>{isChatBusy ? "OPENING CHAT…" : "CHAT"}</span>
                      </button>
                    </div>
                  </div>
                </Reveal>
              );
            }

            return (
              <Reveal key={n.id}>
                <button
                  onClick={() => open(n.id, n.link)}
                  className={`w-full text-left glass rounded-2xl p-4 flex gap-4 items-start transition-colors hover:border-rosegold/30 ${
                    n.read ? "opacity-70" : ""
                  }`}
                >
                  <span className="shrink-0 h-11 w-11 rounded-full bg-gradient-to-br from-burgundy to-burgundy-deep border border-rosegold/30 flex items-center justify-center text-champagne text-lg">
                    {KIND_ICON[n.kind]}
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="flex items-center gap-2">
                      <span className="text-ivory font-medium text-[0.95rem]">{n.title}</span>
                      {!n.read && <span className="h-2 w-2 rounded-full bg-rosegold shrink-0" />}
                    </span>
                    <span className="block text-sm text-ivory-dim/90 mt-0.5">{n.body}</span>
                    <span className="block text-xs text-mist/70 mt-1">{timeAgo(n.createdAt)}</span>
                  </span>
                  {n.link && <span className="text-rosegold shrink-0 self-center">→</span>}
                </button>
              </Reveal>
            );
          })}
        </div>
      )}
    </div>
  );
}
